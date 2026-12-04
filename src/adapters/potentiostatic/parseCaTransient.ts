import { sha256Hex } from '../../science/hash';
import { median } from '../../science/math/statistics';
import type { CaSourceFormat, CaTransientDataset } from '../../science/transference';
import { isBiologicMptBytes } from '../biologic/mpt';
import { parseLocalizedNumber } from '../shared';

export interface ParseCaTransientOptions {
  fileName: string;
  sourcePath?: string;
  signal?: AbortSignal;
}

export const CHI_BIN_CA_UNSUPPORTED_MESSAGE =
  'CHI 二进制 .bin 文件暂不支持直接解析恒电位极化，请在 CHI 软件中另存为 .txt 或 .csv 文本后导入';

export const CYCLING_STEP_CA_REJECTED_MESSAGE =
  '检测到充放电工步/容量表头（如 Charge_Cap / Discharge_Cap），请切换至循环充放电或脉冲工作台导入';

export function normalizeCaSourcePath(rawPath: string): string {
  return (rawPath.trim() || 'unnamed_ca.csv').replace(/\\/g, '/').replace(/\/+/g, '/');
}

export function extractCaBaseName(rawPath: string): string {
  const norm = normalizeCaSourcePath(rawPath);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) || 'unnamed_ca.csv' : norm;
}

export function normalizeCaFileKey(
  input: string | Pick<CaTransientDataset, 'fileName' | 'sourcePath'>,
): string {
  const raw = typeof input === 'string' ? input : (input.sourcePath ?? input.fileName);
  return normalizeCaSourcePath(raw).toLowerCase();
}

export function deriveCaDatasetId(
  input: string | Pick<CaTransientDataset, 'fileName' | 'sourcePath'>,
): string {
  return `ca-${sha256Hex(normalizeCaFileKey(input)).slice(0, 16)}`;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('导入已取消');
    err.name = 'AbortError';
    throw err;
  }
}

function hasBinarySignature(bytes: Uint8Array): boolean {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return true;
  }
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    return false;
  }
  let nulCount = 0;
  const checkLen = Math.min(bytes.length, 512);
  for (let i = 0; i < checkLen; i += 1) {
    if (bytes[i] === 0) nulCount += 1;
  }
  return nulCount >= 2;
}

function decodeCaText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  const clean =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(clean);
  } catch {
    const latin = new TextDecoder('windows-1252').decode(clean);
    const gb = new TextDecoder('gb18030').decode(clean);
    if (/(?:时间|电流|电位|电压|极化|恒电位|采样)/.test(gb)) return gb;
    if (latin.includes('EC-Lab ASCII FILE') || latin.includes('µ') || latin.includes('°')) return latin;
    return gb;
  }
}

/**
 * Zero-per-char-allocation RFC-4180 quote-aware logical line splitter:
 * preserves `\r\n`, `\n`, `\r`, and commas inside `"..."` quoted cells and handles `""` escapes.
 */
export function splitLogicalCsvLines(rawText: string): string[] {
  const lines: string[] = [];
  const len = rawText.length;
  let lineStart = 0;
  let inQuotes = false;

  for (let i = 0; i < len; i += 1) {
    const code = rawText.charCodeAt(i);
    if (code === 34) {
      if (inQuotes && i + 1 < len && rawText.charCodeAt(i + 1) === 34) i += 1;
      else inQuotes = !inQuotes;
    } else if (!inQuotes && (code === 13 || code === 10)) {
      lines.push(rawText.slice(lineStart, i));
      if (code === 13 && i + 1 < len && rawText.charCodeAt(i + 1) === 10) i += 1;
      lineStart = i + 1;
    }
  }

  if (lineStart < len || (len > 0 && (rawText.charCodeAt(len - 1) === 10 || rawText.charCodeAt(len - 1) === 13))) {
    lines.push(rawText.slice(lineStart));
  }
  return lines;
}

/**
 * RFC-4180 delimited row splitter with fast unquoted path for 150,000+ point tables.
 */
export function splitDelimitedLine(line: string, delimiter: '\t' | ';' | ',' | ' '): string[] {
  if (line.indexOf('"') === -1) {
    if (delimiter === ' ') {
      const trimmed = line.trim();
      return trimmed ? trimmed.split(/\s+/) : [];
    }
    const rawCells = line.split(delimiter);
    for (let i = 0; i < rawCells.length; i += 1) rawCells[i] = rawCells[i].trim();
    return rawCells;
  }

  if (delimiter === ' ') {
    const tokens: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i += 1; }
          else inQuotes = false;
        } else cur += ch;
      } else if (ch === '"') inQuotes = true;
      else if (/\s/.test(ch)) {
        if (cur.length > 0) { tokens.push(cur); cur = ''; }
      } else cur += ch;
    }
    if (cur.length > 0) tokens.push(cur);
    return tokens;
  }

  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 1; }
        else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"' && cur.trim().length === 0) {
      cur = '';
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function detectCsvDelimiter(line: string): '\t' | ';' | ',' | ' ' {
  let tabs = 0;
  let semis = 0;
  let commas = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') i += 1;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '\t') tabs += 1;
      else if (ch === ';') semis += 1;
      else if (ch === ',') commas += 1;
    }
  }
  if (tabs > 0) return '\t';
  if (commas > 0 && commas >= semis) return ',';
  if (semis > 0) return ';';
  return ' ';
}

function normalizeHeaderCell(cell: string): string {
  return cell.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function findHeaderCol(headers: readonly string[], candidates: readonly string[]): number {
  const norm = headers.map(normalizeHeaderCell);
  for (let c = 0; c < candidates.length; c += 1) {
    const idx = norm.indexOf(candidates[c]);
    if (idx !== -1) return idx;
  }
  return -1;
}

export function isCurrentDensityOrSpecificHeader(header: string, unitHint = ''): boolean {
  const combined = `${header} ${unitHint}`.replace(/\s+/g, ' ').trim();
  const lower = combined.toLowerCase();
  if (/(?:current[\s_]*density|specific[\s_]*current|电流密度|比电流)/i.test(combined)) return true;
  const looksCurrentOrJ =
    /(?:^|[^a-z])(?:current|i_total|itotal|i_pol|ipol|density)(?:$|[^a-z])/i.test(combined) ||
    /^<?(?:i|j)>?(?:_[a-z0-9._-]+)?(?:\s*[/([]|$)/i.test(header.trim()) ||
    /(?:电流)/.test(combined);
  if (!looksCurrentOrJ) return false;
  return (
    /(?:\/|·|\u22c5|\u2219|×|\.|\s|_|\()(?:(?:cm|mm|dm|um|\u00b5m|\u03bcm|nm|m)\s*(?:\^?\s*-?2|²|⁻²)|(?:(?:m|k|u|\u00b5|\u03bc)?g|mol|l|ml)\s*(?:\^?\s*-1|⁻¹))/i.test(lower) ||
    /(?:ma|ua|\u00b5a|\u03bca|na|pa|ka|(?<![a-z\u00b5\u03bc])a)\s*(?:\/|_per_|\s+per\s+)\s*(?:cm2|cm\^2|cm²|mm2|mm\^2|mm²|m2|m\^2|m²|(?:m|k|u|\u00b5|\u03bc)?g\b|mol\b|l\b|ml\b)/i.test(combined)
  );
}

function throwCurrentDensityRejected(cols: readonly string[], fileName: string): never {
  throw new Error(
    `检测到电流密度或比电流表头 (${cols.join(', ')})；Bruce–Vincent 迁移数需使用绝对电流 (A / mA / µA / nA) 与绝对界面电阻 (Ω) 配对: ${fileName}`,
  );
}

export function isCyclingChargeDischargeHeader(cell: string): boolean {
  const norm = normalizeHeaderCell(cell);
  return (
    /(?:^|[^a-z])(?:charge_cap(?:acity)?|discharge_cap(?:acity)?|chg_cap(?:acity)?|dchg_cap(?:acity)?|charge\s+capacity|discharge\s+capacity|specific\s+capacity|areal\s+capacity|coulombic\s+efficiency)(?:$|[^a-z])/.test(norm) ||
    /(?:^|[^a-z])(?:step_type|steptype|step\s+type|step_index|stepindex|step\s+index)(?:$|[^a-z])/.test(norm) ||
    /(?:充电容量|放电容量|比容量|库伦效率|工步类型|工步序号)/.test(norm)
  );
}

function parseStrictAbsoluteCurrentUnitToken(rawUnit: string): number | null {
  const token = rawUnit
    .trim()
    .replace(/^[\s/(:=_\[,-]+/, '')
    .replace(/[\s)\],-]+$/, '')
    .trim()
    .toLowerCase();
  if (!token) return null;
  if (/^(?:na|纳安)$/.test(token)) return 1e-9;
  if (/^(?:ua|\u00b5a|\u03bca|微安)$/.test(token)) return 1e-6;
  if (/^(?:ma|毫安)$/.test(token)) return 1e-3;
  if (/^(?:a|amp|amps|ampere|amperes|安|安培)$/.test(token)) return 1;
  return null;
}

export function resolveCurrentUnitScaleToAmp(header: string, unitHint = ''): number | null {
  if (isCurrentDensityOrSpecificHeader(header, unitHint)) return null;
  const combined = `${header} ${unitHint}`.replace(/\s+/g, ' ').trim();
  const hasCurrentName =
    /(?:^|[^a-z])(?:current|i_pol|ipol|i_ca|ica|i_total|itotal|ampere|amps?)(?:$|[^a-z])/i.test(combined) ||
    /^<?i>?(?:_[a-z0-9.\u00b5\u03bc_-]+)?(?:\s*[/([]|$)/i.test(header.trim()) ||
    /(?:电流|极化电流)/.test(combined);
  if (!hasCurrentName) return null;
  const strippedHeader = header
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^<?(?:current|i_pol|ipol|i_ca|ica|i_total|itotal|极化电流|电流|i)>?/i, '');
  const inlineToken = strippedHeader
    .trim()
    .replace(/^[\s/(:=_\[,-]+/, '')
    .replace(/[\s)\],-]+$/, '')
    .trim();
  if (inlineToken) {
    const inlineScale = parseStrictAbsoluteCurrentUnitToken(inlineToken);
    if (inlineScale === null) return null;
    if (unitHint.trim()) {
      const hintScale = parseStrictAbsoluteCurrentUnitToken(unitHint);
      if (hintScale !== null && hintScale !== inlineScale) return null;
      if (hintScale === null && isCurrentDensityOrSpecificHeader('current', unitHint)) return null;
    }
    return inlineScale;
  }
  if (unitHint.trim()) {
    return parseStrictAbsoluteCurrentUnitToken(unitHint);
  }
  if (/^(?:amp|amps|ampere|amperes)$/i.test(header.trim())) return 1;
  return null;
}

export function resolveTimeUnitScaleToSec(header: string, unitHint = ''): number | null {
  const combined = `${header} ${unitHint}`.replace(/\s+/g, ' ').trim();
  const hasTimeName =
    /(?:^|[^a-z])(?:time|elapsed|duration|t_pol|tpol|test_time)(?:$|[^a-z])/i.test(combined) ||
    /^t(?:_[a-z0-9._-]+)?(?:\s*[/([]|$)/i.test(header.trim()) ||
    /(?:时间|时长)/.test(combined);
  if (!hasTimeName) return null;
  const unitZone = unitHint.trim()
    ? unitHint.trim()
    : header.trim().replace(/^(?:elapsed[\s_]*time|test_time|t_pol|tpol|duration|elapsed|time|时间|时长|t)/i, '');
  if (/(?:\/|\(|\[|\s|^|_)(?:ms|msec|millisecond|milliseconds|毫秒)(?:\)|\]|\s|_|$)/i.test(unitZone)) return 1e-3;
  if (/(?:\/|\(|\[|\s|^|_)(?:min|mins|minute|minutes|分钟|分)(?:\)|\]|\s|_|$)/i.test(unitZone)) return 60;
  if (/(?:\/|\(|\[|\s|^|_)(?:h|hr|hrs|hour|hours|小时|时)(?:\)|\]|\s|_|$)/i.test(unitZone)) return 3600;
  return 1;
}

export function resolvePotentialUnitScaleToVolt(header: string, unitHint = ''): number | null {
  const combined = `${header} ${unitHint}`.replace(/\s+/g, ' ').trim();
  const hasPotentialName =
    /(?:^|[^a-z])(?:potential|voltage|ewe|ecell|bias|overpotential)(?:$|[^a-z])/i.test(combined) ||
    /^(?:e|v|u)(?:_[a-z0-9._-]+)?(?:\s*[/([]|$)/i.test(header.trim()) ||
    /(?:电位|电压|偏压)/.test(combined);
  if (!hasPotentialName) return null;
  if (/(?:\/|\(|\[|\s|^|_)mv(?:\)|\]|\s|_|$)/i.test(combined)) return 1e-3;
  return 1;
}

function matchHeaderColumns(cells: readonly string[], unitCells: readonly string[] | null = null) {
  let tCol = -1;
  let tScale = 1;
  let iCol = -1;
  let iScale = 1;
  let eCol = -1;
  let eScale = 1;
  for (let c = 0; c < cells.length; c += 1) {
    const h = cells[c];
    const u = unitCells?.[c] ?? '';
    if (tCol === -1) {
      const ts = resolveTimeUnitScaleToSec(h, u);
      if (ts !== null) { tCol = c; tScale = ts; continue; }
    }
    if (iCol === -1) {
      const is = resolveCurrentUnitScaleToAmp(h, u);
      if (is !== null) { iCol = c; iScale = is; continue; }
    }
    if (eCol === -1) {
      const es = resolvePotentialUnitScaleToVolt(h, u);
      if (es !== null) { eCol = c; eScale = es; }
    }
  }
  return { tCol, tScale, iCol, iScale, eCol, eScale };
}

function estimatePositiveMedianDt(timeS: readonly number[]): number | null {
  const dts: number[] = [];
  const cap = Math.min(timeS.length - 1, 2000);
  for (let i = 0; i < cap; i += 1) {
    const dt = timeS[i + 1] - timeS[i];
    if (Number.isFinite(dt) && dt > 0) dts.push(dt);
  }
  return dts.length > 0 ? median(dts) : null;
}

function inferBiasFromConstantPotentialMv(potentialV: readonly number[] | null): number | null {
  if (!potentialV || potentialV.length < 3) return null;
  const step = Math.max(1, Math.floor(potentialV.length / 2000));
  const sub: number[] = [];
  for (let i = 0; i < potentialV.length; i += step) {
    if (Number.isFinite(potentialV[i])) sub.push(potentialV[i]);
  }
  if (sub.length < 3) return null;
  const medV = median(sub);
  let maxDev = 0;
  for (let i = 0; i < sub.length; i += 1) {
    const d = Math.abs(sub[i] - medV);
    if (d > maxDev) maxDev = d;
  }
  if (Math.abs(medV) >= 5e-4 && Math.abs(medV) <= 0.2 && maxDev <= 0.003) {
    return Number((medV * 1000).toFixed(6));
  }
  return null;
}

function finalizeCaDataset(params: {
  fileName: string;
  sourcePath: string;
  contentSignature: string;
  sourceFormat: CaSourceFormat;
  rawTimeS: number[];
  rawCurrentA: number[];
  rawPotentialV: number[] | null;
  explicitStepOnsetRawS: number | null;
  detectedDeltaVMv: number | null;
  headerInitialCurrentA: number | null;
  headerSampleIntervalS: number | null;
  warnings: string[];
}): CaTransientDataset {
  const n = Math.min(params.rawTimeS.length, params.rawCurrentA.length);
  if (n < 5) throw new Error(`恒电位极化有效数据点不足 (${n} < 5): ${params.fileName}`);

  let needsSort = false;
  for (let i = 1; i < n; i += 1) {
    if (params.rawTimeS[i] < params.rawTimeS[i - 1] - 1e-12) { needsSort = true; break; }
  }

  let timeS = params.rawTimeS;
  let currentA = params.rawCurrentA;
  let potentialV = params.rawPotentialV;
  if (needsSort) {
    const order = new Array<number>(n);
    for (let i = 0; i < n; i += 1) order[i] = i;
    order.sort((a, b) => params.rawTimeS[a] - params.rawTimeS[b]);
    const st = new Array<number>(n);
    const si = new Array<number>(n);
    const sp = potentialV ? new Array<number>(n) : null;
    for (let i = 0; i < n; i += 1) {
      const idx = order[i];
      st[i] = params.rawTimeS[idx];
      si[i] = params.rawCurrentA[idx];
      if (sp && potentialV) sp[i] = potentialV[idx];
    }
    timeS = st;
    currentA = si;
    potentialV = sp;
  }

  const medianDt = estimatePositiveMedianDt(timeS);
  let rawTimeOffsetS = 0;
  if (params.explicitStepOnsetRawS !== null && Number.isFinite(params.explicitStepOnsetRawS)) {
    rawTimeOffsetS = params.explicitStepOnsetRawS;
  } else if (timeS[0] > 60 && medianDt !== null && medianDt > 0 && timeS[0] > 20 * medianDt) {
    rawTimeOffsetS = timeS[0];
  }

  let normalizedTimeS = timeS;
  let normalizedCurrent = currentA;
  let normalizedPotential = potentialV;
  if (rawTimeOffsetS > 0 || timeS[0] < -1e-9) {
    const tOut: number[] = [];
    const iOut: number[] = [];
    const pOut: number[] | null = potentialV ? [] : null;
    for (let k = 0; k < n; k += 1) {
      const tRel = timeS[k] - rawTimeOffsetS;
      if (tRel >= -1e-9) {
        tOut.push(Math.max(0, tRel));
        iOut.push(currentA[k]);
        if (pOut && potentialV) pOut.push(potentialV[k]);
      }
    }
    if (tOut.length >= 5) {
      normalizedTimeS = tOut;
      normalizedCurrent = iOut;
      normalizedPotential = pOut;
    }
  }

  const resolvedDeltaVMv =
    params.detectedDeltaVMv !== null && Number.isFinite(params.detectedDeltaVMv) && Math.abs(params.detectedDeltaVMv) > 0
      ? params.detectedDeltaVMv
      : inferBiasFromConstantPotentialMv(normalizedPotential);

  return {
    datasetId: deriveCaDatasetId({ fileName: params.fileName, sourcePath: params.sourcePath }),
    fileName: params.fileName,
    sourcePath: params.sourcePath,
    contentSignature: params.contentSignature,
    sourceFormat: params.sourceFormat,
    timeS: normalizedTimeS,
    currentA: normalizedCurrent,
    potentialV: normalizedPotential,
    stepOnsetTimeS: 0,
    rawTimeOffsetS,
    detectedDeltaVMv: resolvedDeltaVMv,
    headerInitialCurrentA: params.headerInitialCurrentA,
    headerSampleIntervalS: params.headerSampleIntervalS ?? medianDt,
    defaultPairedResistances: null,
    warnings: params.warnings,
  };
}

function parseBiologicHeaderBiasMv(metaLines: readonly string[]) {
  let deltaVMv: number | null = null;
  let sampleIntervalS: number | null = null;
  let isRelativeToOcv = false;
  for (let i = 0; i < metaLines.length; i += 1) {
    const trimmed = metaLines[i].trim();
    if (!trimmed) continue;
    if (/Cyclic Voltammetry|Linear Sweep Voltammetry/i.test(trimmed)) {
      throw new Error('该 BioLogic .mpt 为循环/线性扫描伏安曲线，请切换至多扫速 CV 子页导入');
    }
    const mEi = /^(?:Ei|E1|E)\s*\(\s*(mV|V)\s*\)\s*:?\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)(.*)$/i.exec(trimmed);
    if (mEi && deltaVMv === null) {
      const unit = mEi[1].toLowerCase();
      const val = parseLocalizedNumber(mEi[2]);
      const tail = (mEi[3] || '').toLowerCase();
      if (Number.isFinite(val) && Math.abs(val) > 0) {
        deltaVMv = unit === 'mv' ? val : val * 1000;
        if (tail.includes('eoc') || tail.includes('ocv')) isRelativeToOcv = true;
      }
    }
    const mDt = /^(?:dta|dt|dt1)\s*\(\s*(ms|s|min)\s*\)\s*:?\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(trimmed);
    if (mDt && sampleIntervalS === null) {
      const u = mDt[1].toLowerCase();
      const v = parseLocalizedNumber(mDt[2]);
      if (Number.isFinite(v) && v > 0) sampleIntervalS = u === 'ms' ? v * 1e-3 : u === 'min' ? v * 60 : v;
    }
  }
  return { deltaVMv, sampleIntervalS, isRelativeToOcv };
}

function parseBiologicCaMpt(
  fileName: string,
  sourcePath: string,
  contentSignature: string,
  rawLines: readonly string[],
  signal?: AbortSignal,
): CaTransientDataset {
  let headerLineCount: number | null = null;
  for (let i = 1; i < Math.min(rawLines.length, 25); i += 1) {
    const m = /^Nb header lines\s*:\s*(\d+)/i.exec(rawLines[i].trim());
    if (m) { headerLineCount = Number(m[1]); break; }
  }
  let headerIdx = -1;
  if (headerLineCount !== null && headerLineCount >= 2 && headerLineCount - 1 < rawLines.length) {
    headerIdx = headerLineCount - 1;
    while (headerIdx < rawLines.length && rawLines[headerIdx].trim() === '') headerIdx += 1;
  } else {
    headerIdx = rawLines.findIndex((l) => /time\/(?:s|ms|min)/i.test(l) && /(?:<i>|i\/|j\/)/i.test(l));
  }
  if (headerIdx < 0 || headerIdx >= rawLines.length) {
    throw new Error(`BioLogic .mpt 缺少有效数据表头行: ${fileName}`);
  }

  const headerMeta = parseBiologicHeaderBiasMv(rawLines.slice(0, headerIdx));
  const headerRow = rawLines[headerIdx];
  if (/freq\/hz/i.test(headerRow) && !/time\/(?:s|ms|min)/i.test(headerRow)) {
    throw new Error(`该 BioLogic .mpt 为交流阻抗谱 (EIS)，请切换至阻抗工作台导入: ${fileName}`);
  }

  const delim: '\t' | ' ' = headerRow.includes('\t') ? '\t' : ' ';
  const headers = splitDelimitedLine(headerRow, delim);

  let tCol = findHeaderCol(headers, ['time/s']);
  let tScale = 1;
  if (tCol === -1) { tCol = findHeaderCol(headers, ['time/ms']); tScale = 1e-3; }
  if (tCol === -1) { tCol = findHeaderCol(headers, ['time/min']); tScale = 60; }
  if (tCol === -1) { tCol = findHeaderCol(headers, ['time/h']); tScale = 3600; }
  if (tCol === -1) throw new Error(`BioLogic .mpt 未找到时间列 (time/s): ${fileName}`);

  const curCandidates: Array<[readonly string[], number]> = [
    [['<i>/ma', '<i/ma>', '<i >/ma', 'i/ma'], 1e-3],
    [['<i>/ua', '<i/ua>', '<i>/\u00b5a', '<i/\u00b5a>', '<i>/\u03bca', '<i/\u03bca>', 'i/ua', 'i/\u00b5a', 'i/\u03bca'], 1e-6],
    [['<i>/a', '<i/a>', 'i/a'], 1],
    [['<i>/na', '<i/na>', 'i/na'], 1e-9],
  ];
  let iCol = -1;
  let iScale = 1;
  for (let c = 0; c < curCandidates.length; c += 1) {
    const found = findHeaderCol(headers, curCandidates[c][0]);
    if (found !== -1) { iCol = found; iScale = curCandidates[c][1]; break; }
  }
  if (iCol === -1) {
    const densityCols = headers.filter((h) => isCurrentDensityOrSpecificHeader(h));
    if (densityCols.length > 0) throwCurrentDensityRejected(densityCols, fileName);
    throw new Error(`BioLogic .mpt 未找到绝对电流列 (<I>/mA 或 I/uA): ${fileName}`);
  }

  let eCol = findHeaderCol(headers, ['ewe/v', 'ecell/v', '<ewe>/v', 'ewe-ece/v']);
  let eScale = 1;
  if (eCol === -1) { eCol = findHeaderCol(headers, ['ewe/mv', 'ecell/mv', '<ewe>/mv']); eScale = 1e-3; }
  const modeCol = findHeaderCol(headers, ['mode']);

  const allT: number[] = [];
  const allI: number[] = [];
  const allE: number[] = [];
  const allMode: number[] = [];
  for (let r = headerIdx + 1; r < rawLines.length; r += 1) {
    if ((r & 4095) === 0) throwIfAborted(signal);
    const line = rawLines[r];
    if (!line || !line.trim()) continue;
    const cells = splitDelimitedLine(line, delim);
    const tVal = parseLocalizedNumber(cells[tCol]);
    const iVal = parseLocalizedNumber(cells[iCol]);
    if (!Number.isFinite(tVal) || !Number.isFinite(iVal)) continue;
    allT.push(tVal * tScale);
    allI.push(iVal * iScale);
    if (eCol !== -1) {
      const eVal = parseLocalizedNumber(cells[eCol]);
      allE.push(Number.isFinite(eVal) ? eVal * eScale : Number.NaN);
    }
    if (modeCol !== -1) {
      const mVal = parseLocalizedNumber(cells[modeCol]);
      allMode.push(Number.isFinite(mVal) ? Math.round(mVal) : -1);
    }
  }
  if (allT.length < 5) throw new Error(`BioLogic .mpt 有效恒电位采样点不足 (< 5): ${fileName}`);

  const warnings: string[] = [];
  let selectedT = allT;
  let selectedI = allI;
  let selectedE: number[] | null = eCol !== -1 ? allE : null;
  let explicitStepOnsetRawS: number | null = null;
  let inferredDeltaVMv = headerMeta.deltaVMv;

  if (modeCol !== -1) {
    const blocks: Array<{ mode: number; start: number; end: number }> = [];
    for (let i = 0; i < allMode.length; i += 1) {
      const m = allMode[i];
      if (blocks.length === 0 || blocks[blocks.length - 1].mode !== m) {
        blocks.push({ mode: m, start: i, end: i });
      } else blocks[blocks.length - 1].end = i;
    }
    let bestPotBlockIdx = -1;
    let bestPotDuration = -1;
    for (let b = 0; b < blocks.length; b += 1) {
      const blk = blocks[b];
      if (blk.mode === 2 && blk.end - blk.start + 1 >= 5) {
        const dur = allT[blk.end] - allT[blk.start];
        if (dur > bestPotDuration) { bestPotDuration = dur; bestPotBlockIdx = b; }
      }
    }
    if (bestPotBlockIdx >= 0) {
      const potBlk = blocks[bestPotBlockIdx];
      selectedT = allT.slice(potBlk.start, potBlk.end + 1);
      selectedI = allI.slice(potBlk.start, potBlk.end + 1);
      selectedE = eCol !== -1 ? allE.slice(potBlk.start, potBlk.end + 1) : null;
      if (bestPotBlockIdx > 0 && blocks[bestPotBlockIdx - 1].mode === 3) {
        const restBlk = blocks[bestPotBlockIdx - 1];
        const lastRestT = allT[restBlk.end];
        explicitStepOnsetRawS =
          selectedT[0] - lastRestT >= 0 && selectedT[0] - lastRestT <= 30 ? lastRestT : selectedT[0];
        if (!headerMeta.isRelativeToOcv && eCol !== -1 && selectedE) {
          const restEs: number[] = [];
          for (let k = restBlk.start; k <= restBlk.end; k += 1) {
            if (Number.isFinite(allE[k])) restEs.push(allE[k]);
          }
          const holdEs: number[] = [];
          for (let k = 0; k < selectedE.length; k += 1) {
            if (Number.isFinite(selectedE[k])) holdEs.push(selectedE[k]);
          }
          if (restEs.length > 0 && holdEs.length > 0) {
            const diffMv = (median(holdEs) - median(restEs)) * 1000;
            if (Math.abs(diffMv) >= 0.2) inferredDeltaVMv = Number(diffMv.toFixed(4));
          }
        }
      } else {
        explicitStepOnsetRawS = potBlk.start > 0 ? selectedT[0] : null;
      }
      if (blocks.length > 1) {
        warnings.push(
          `已从 Modulo Bat 多工步记录中提取最长恒电位极化段 (${selectedT.length} 点，时长 ${(selectedT[selectedT.length - 1] - selectedT[0]).toFixed(1)} s)。`,
        );
      }
    }
  }

  return finalizeCaDataset({
    fileName,
    sourcePath,
    contentSignature,
    sourceFormat: 'biologic_mpt',
    rawTimeS: selectedT,
    rawCurrentA: selectedI,
    rawPotentialV: selectedE,
    explicitStepOnsetRawS,
    detectedDeltaVMv: inferredDeltaVMv,
    headerInitialCurrentA: null,
    headerSampleIntervalS: headerMeta.sampleIntervalS,
    warnings,
  });
}

function isChiCaText(lines: readonly string[]): boolean {
  const head = lines.slice(0, 45).join('\n');
  if (/(?:Cyclic Voltammetry|Linear Sweep Voltammetry|A\.C\.\s*Impedance)/i.test(head)) return false;
  if (/(?:Chronoamperometry|Amperometric\s+i-t\s+Curve|Multi-Potential\s+Steps)/i.test(head)) return true;
  return (
    /Init\s+E\s*\(\s*m?V\s*\)\s*=/i.test(head) &&
    /Sample\s+Interval\s*\(\s*m?s\s*\)\s*=/i.test(head) &&
    /Time\s*\/\s*(?:sec|s|ms)/i.test(head)
  );
}

function parseChiCaText(
  fileName: string,
  sourcePath: string,
  contentSignature: string,
  rawLines: readonly string[],
  signal?: AbortSignal,
): CaTransientDataset {
  let initEV: number | null = null;
  let highEV: number | null = null;
  let lowEV: number | null = null;
  let finalEV: number | null = null;
  let stepEV: number | null = null;
  let sampleIntervalS: number | null = null;
  let dataHeaderIdx = -1;

  const parseChiVolt = (m: RegExpExecArray | null): number | null => {
    if (!m) return null;
    const v = parseLocalizedNumber(m[2]);
    if (!Number.isFinite(v)) return null;
    return (m[1] || 'V').toLowerCase() === 'mv' ? v * 1e-3 : v;
  };

  for (let i = 0; i < Math.min(rawLines.length, 90); i += 1) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) continue;
    if (initEV === null) initEV = parseChiVolt(/^Init\s+E\s*(?:\(\s*(mV|V)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(trimmed));
    if (stepEV === null) stepEV = parseChiVolt(/^Step(?:\s*1)?\s+E\s*(?:\(\s*(mV|V)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(trimmed));
    if (highEV === null) highEV = parseChiVolt(/^High\s+E\s*(?:\(\s*(mV|V)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(trimmed));
    if (lowEV === null) lowEV = parseChiVolt(/^Low\s+E\s*(?:\(\s*(mV|V)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(trimmed));
    if (finalEV === null) finalEV = parseChiVolt(/^Final\s+E\s*(?:\(\s*(mV|V)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(trimmed));

    const mInterval = /^Sample\s+Interval\s*(?:\(\s*(ms|s|sec)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(trimmed);
    if (mInterval && sampleIntervalS === null) {
      const val = parseLocalizedNumber(mInterval[2]);
      if (Number.isFinite(val) && val > 0) {
        sampleIntervalS = (mInterval[1] || 's').toLowerCase() === 'ms' ? val * 1e-3 : val;
      }
    }
    if (/^"?Time\s*\/\s*(?:sec|s|ms|min)\b/i.test(trimmed) && /\bCurrent\b/i.test(trimmed)) {
      dataHeaderIdx = i;
      break;
    }
  }
  if (dataHeaderIdx === -1) throw new Error(`CHI 文本未找到 Time/sec, Current/A 数据表头: ${fileName}`);

  let detectedDeltaVMv: number | null = null;
  if (stepEV !== null && initEV !== null && Math.abs(stepEV - initEV) > 1e-9) {
    detectedDeltaVMv = Number(((stepEV - initEV) * 1000).toFixed(6));
  } else if (stepEV !== null && Math.abs(stepEV) > 1e-9) {
    detectedDeltaVMv = Number((stepEV * 1000).toFixed(6));
  } else if (highEV !== null && initEV !== null && Math.abs(highEV - initEV) > 1e-9) {
    detectedDeltaVMv = Number(((highEV - initEV) * 1000).toFixed(6));
  } else if (finalEV !== null && initEV !== null && Math.abs(finalEV - initEV) > 1e-9) {
    detectedDeltaVMv = Number(((finalEV - initEV) * 1000).toFixed(6));
  } else if (initEV !== null && Math.abs(initEV) > 1e-9) {
    detectedDeltaVMv = Number((initEV * 1000).toFixed(6));
  } else if (lowEV !== null && initEV !== null && Math.abs(lowEV - initEV) > 1e-9) {
    detectedDeltaVMv = Number(((lowEV - initEV) * 1000).toFixed(6));
  }

  const headerLine = rawLines[dataHeaderIdx];
  const delimiter = detectCsvDelimiter(headerLine);
  const rawHeaders = splitDelimitedLine(headerLine, delimiter);
  const { tCol, tScale, iCol, iScale, eCol, eScale } = matchHeaderColumns(rawHeaders);

  if (iCol === -1) {
    const densityCols = rawHeaders.filter((h) => isCurrentDensityOrSpecificHeader(h));
    if (densityCols.length > 0) throwCurrentDensityRejected(densityCols, fileName);
    throw new Error(`CHI 恒电位文件未找到绝对电流列 (Current/A|mA|uA): ${fileName}`);
  }
  if (tCol === -1) throw new Error(`CHI 恒电位文件未找到时间列 (Time/sec): ${fileName}`);

  const parseNum = (raw: string | undefined): number =>
    raw === undefined ? Number.NaN : delimiter === ',' ? Number(raw.trim()) : parseLocalizedNumber(raw);

  const rawTimeS: number[] = [];
  const rawCurrentA: number[] = [];
  const rawPotentialV: number[] | null = eCol >= 0 ? [] : null;
  for (let r = dataHeaderIdx + 1; r < rawLines.length; r += 1) {
    if ((r & 4095) === 0) throwIfAborted(signal);
    const line = rawLines[r];
    if (!line || !line.trim()) continue;
    const cells = splitDelimitedLine(line, delimiter);
    const tVal = parseNum(cells[tCol]);
    const iVal = parseNum(cells[iCol]);
    if (!Number.isFinite(tVal) || !Number.isFinite(iVal)) continue;
    rawTimeS.push(tVal * tScale);
    rawCurrentA.push(iVal * iScale);
    if (rawPotentialV && eCol >= 0) {
      const eVal = parseNum(cells[eCol]);
      rawPotentialV.push(Number.isFinite(eVal) ? eVal * eScale : Number.NaN);
    }
  }

  return finalizeCaDataset({
    fileName,
    sourcePath,
    contentSignature,
    sourceFormat: 'chi_txt',
    rawTimeS,
    rawCurrentA,
    rawPotentialV,
    explicitStepOnsetRawS: 0,
    detectedDeltaVMv,
    headerInitialCurrentA: null,
    headerSampleIntervalS: sampleIntervalS,
    warnings: [],
  });
}

function parseStrictBiasUnitScaleToMv(rawUnit: string): number | null {
  const token = rawUnit
    .trim()
    .replace(/^[\s/(:=_\[,-]+/, '')
    .replace(/[\s)\],-]+$/, '')
    .trim()
    .toLowerCase();
  if (!token) return null;
  if (/^(?:v|volt|volts|伏|伏特)$/.test(token)) return 1000;
  if (/^(?:mv|millivolt|millivolts|毫伏)$/.test(token)) return 1;
  if (/^(?:uv|\u00b5v|\u03bcv|microvolt|microvolts|微伏)$/.test(token)) return 1e-3;
  return null;
}

function parseMetaBiasAndInitialCurrent(metaLines: readonly string[]) {
  let deltaVMv: number | null = null;
  let headerI0A: number | null = null;
  let sampleIntervalS: number | null = null;
  let hasExplicitCaMarker = false;

  for (let i = 0; i < metaLines.length; i += 1) {
    const rawTrimmed = metaLines[i].trim();
    if (
      !rawTrimmed ||
      rawTrimmed.startsWith('#') ||
      rawTrimmed.startsWith('//') ||
      rawTrimmed.startsWith(';')
    ) {
      continue;
    }
    const line = rawTrimmed.replace(/\s*(?:#|\/\/|;).*$/, '').trim();
    if (!line) continue;
    if (/(?:chronoamperometry|potentiostatic|bruce[-\s]*vincent|transference|恒电位极化|迁移数)/i.test(line)) {
      hasExplicitCaMarker = true;
    }
    if (deltaVMv === null) {
      const mBias = /^(?:delta\s*_?v|Δv|polarization\s*(?:voltage|bias)|step\s*e|applied\s*bias|极化偏压|偏压)\s*(?:\(\s*([^)]*?)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(.*)$/i.exec(line);
      if (mBias) {
        const parenUnit = (mBias[1] ?? '').trim();
        const trailUnit = (mBias[3] ?? '').trim();
        const v = parseLocalizedNumber(mBias[2]);
        const chosenBiasUnit = trailUnit || parenUnit;
        if (chosenBiasUnit) {
          const biasScaleMv = parseStrictBiasUnitScaleToMv(chosenBiasUnit);
          if (biasScaleMv === null) {
            throw new Error(
              `表头极化偏压单位不受支持 (${chosenBiasUnit})；仅支持 V / mV / uV / µV`,
            );
          }
          if (parenUnit && trailUnit) {
            const pScale = parseStrictBiasUnitScaleToMv(parenUnit);
            if (pScale === null || pScale !== biasScaleMv) {
              throw new Error(`表头极化偏压单位冲突 (${parenUnit} vs ${trailUnit})`);
            }
          }
          if (Number.isFinite(v) && Math.abs(v) > 0) {
            deltaVMv = v * biasScaleMv;
          }
        }
      }
    }
    if (headerI0A === null) {
      const mI0 = /^(?:initial\s*current|i_?0|初始电流)\s*(?:\(\s*([^)]*?)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(.*)$/i.exec(line);
      if (mI0) {
        const parenUnit = (mI0[1] ?? '').trim();
        const trailUnit = (mI0[3] ?? '').trim();
        const v = parseLocalizedNumber(mI0[2]);
        if (isCurrentDensityOrSpecificHeader('current', `${parenUnit} ${trailUnit}`)) {
          throw new Error(
            `表头初始电流包含电流密度或比电流单位 (${line})；Bruce–Vincent 迁移数需使用绝对电流 (A / mA / µA / nA)`,
          );
        }
        const chosenUnit = trailUnit || parenUnit;
        if (chosenUnit) {
          const sc = parseStrictAbsoluteCurrentUnitToken(chosenUnit);
          if (sc === null) {
            throw new Error(
              `表头初始电流单位不受支持 (${chosenUnit})；仅支持 A / mA / uA / µA / nA`,
            );
          }
          if (parenUnit && trailUnit) {
            const pSc = parseStrictAbsoluteCurrentUnitToken(parenUnit);
            if (pSc === null || pSc !== sc) {
              throw new Error(`表头初始电流单位冲突 (${parenUnit} vs ${trailUnit})`);
            }
          }
          if (Number.isFinite(v) && Math.abs(v) > 0) {
            headerI0A = v * sc;
          }
        }
      }
    }
    if (sampleIntervalS === null) {
      const mDt = /(?:sample\s*interval|sampling\s*interval|dt|采样间隔)\s*(?:\(\s*(ms|s|sec)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(ms|s|sec)?/i.exec(line);
      if (mDt) {
        const u = (mDt[3] || mDt[1] || 's').toLowerCase();
        const v = parseLocalizedNumber(mDt[2]);
        if (Number.isFinite(v) && v > 0) sampleIntervalS = u === 'ms' ? v * 1e-3 : v;
      }
    }
  }
  return { deltaVMv, headerI0A, sampleIntervalS, hasExplicitCaMarker };
}

function isStandaloneUnitToken(cell: string): boolean {
  const c = cell.trim();
  return Boolean(c) && /^(?:s|sec|secs|ms|min|mins|h|hr|a|ma|ua|\u00b5a|\u03bca|na|v|mv|%|°c)$/i.test(c);
}

function parseGenericTabularCa(
  fileName: string,
  sourcePath: string,
  contentSignature: string,
  rawLines: readonly string[],
  signal?: AbortSignal,
): CaTransientDataset {
  const headJoined = rawLines.slice(0, 40).join('\n');
  if (/(?:Cyclic Voltammetry|Linear Sweep Voltammetry)/i.test(headJoined)) {
    throw new Error(`检测到循环伏安 (CV) 文件头部，请切换至多扫速 CV 子页导入: ${fileName}`);
  }

  let headerIdx = -1;
  let delimiter: '\t' | ';' | ',' | ' ' = ',';
  let unitRowOffset = 0;
  let cols = { tCol: -1, tScale: 1, iCol: -1, iScale: 1, eCol: -1, eScale: 1 };
  let sawCyclingHeader = false;
  let sawDensityCols: string[] = [];

  const scanLimit = Math.min(rawLines.length, 65);
  for (let i = 0; i < scanLimit; i += 1) {
    const raw = rawLines[i];
    if (!raw || !raw.trim()) continue;
    const candDelim = detectCsvDelimiter(raw);
    const cells = splitDelimitedLine(raw, candDelim);
    if (cells.length < 2) continue;

    if (cells.some((c) => /^(?:freq|frequency)(?:\/|\s|\(|$)/i.test(c.trim()))) {
      throw new Error(`检测到交流阻抗频率表头 (Frequency/Hz)，请切换至阻抗工作台导入: ${fileName}`);
    }
    if (cells.some((c) => isCyclingChargeDischargeHeader(c))) sawCyclingHeader = true;

    let unitCells: string[] | null = null;
    if (i + 1 < rawLines.length && rawLines[i + 1].trim().length > 0) {
      const nextCells = splitDelimitedLine(rawLines[i + 1], candDelim);
      if (
        nextCells.length === cells.length &&
        nextCells.some((u) => isStandaloneUnitToken(u)) &&
        nextCells.every((u) => !u.trim() || Number.isNaN(Number(u.trim())))
      ) {
        unitCells = nextCells;
      }
    }

    const rowDensity = cells.filter((c, idx) => isCurrentDensityOrSpecificHeader(c, unitCells?.[idx] ?? ''));
    if (rowDensity.length > 0 && sawDensityCols.length === 0) sawDensityCols = rowDensity;

    const matched = matchHeaderColumns(cells, unitCells);
    if (matched.tCol !== -1 && matched.iCol !== -1) {
      headerIdx = i;
      delimiter = candDelim;
      unitRowOffset = unitCells ? 1 : 0;
      cols = matched;
      break;
    }
  }

  const metaInfo = parseMetaBiasAndInitialCurrent(
    headerIdx > 0 ? rawLines.slice(0, headerIdx) : rawLines.slice(0, Math.min(rawLines.length, 20)),
  );
  if (sawCyclingHeader && !metaInfo.hasExplicitCaMarker) {
    throw new Error(`${CYCLING_STEP_CA_REJECTED_MESSAGE}: ${fileName}`);
  }
  if (headerIdx === -1) {
    if (sawDensityCols.length > 0) throwCurrentDensityRejected(sawDensityCols, fileName);
    throw new Error(`未能识别恒电位极化表头（需包含时间列 Time/s 与绝对电流列 Current/A|mA|uA|µA|nA）: ${fileName}`);
  }

  const headerCells = splitDelimitedLine(rawLines[headerIdx], delimiter);
  if (headerCells.some((c) => isCyclingChargeDischargeHeader(c)) && !metaInfo.hasExplicitCaMarker) {
    throw new Error(`${CYCLING_STEP_CA_REJECTED_MESSAGE}: ${fileName}`);
  }

  const parseNum = (raw: string | undefined): number =>
    raw === undefined ? Number.NaN : delimiter === ',' ? Number(raw.trim()) : parseLocalizedNumber(raw);

  const rawTimeS: number[] = [];
  const rawCurrentA: number[] = [];
  const rawPotentialV: number[] | null = cols.eCol >= 0 ? [] : null;
  for (let r = headerIdx + 1 + unitRowOffset; r < rawLines.length; r += 1) {
    if ((r & 4095) === 0) throwIfAborted(signal);
    const line = rawLines[r];
    if (!line || !line.trim()) continue;
    const cells = splitDelimitedLine(line, delimiter);
    const tVal = parseNum(cells[cols.tCol]);
    const iVal = parseNum(cells[cols.iCol]);
    if (!Number.isFinite(tVal) || !Number.isFinite(iVal)) continue;
    rawTimeS.push(tVal * cols.tScale);
    rawCurrentA.push(iVal * cols.iScale);
    if (rawPotentialV && cols.eCol >= 0) {
      const eVal = parseNum(cells[cols.eCol]);
      rawPotentialV.push(Number.isFinite(eVal) ? eVal * cols.eScale : Number.NaN);
    }
  }

  return finalizeCaDataset({
    fileName,
    sourcePath,
    contentSignature,
    sourceFormat: 'tabular_csv',
    rawTimeS,
    rawCurrentA,
    rawPotentialV,
    explicitStepOnsetRawS: null,
    detectedDeltaVMv: metaInfo.deltaVMv,
    headerInitialCurrentA: metaInfo.headerI0A,
    headerSampleIntervalS: metaInfo.sampleIntervalS,
    warnings: [],
  });
}

export function parseCaTransientBytes(
  bytes: Uint8Array,
  options: ParseCaTransientOptions,
): CaTransientDataset {
  throwIfAborted(options.signal);
  const rawPath = options.sourcePath && options.sourcePath.trim() ? options.sourcePath : options.fileName;
  const sourcePath = normalizeCaSourcePath(rawPath);
  const fileName = extractCaBaseName(options.fileName || sourcePath);

  if (/\.bin$/i.test(fileName)) throw new Error(`${CHI_BIN_CA_UNSUPPORTED_MESSAGE}: ${fileName}`);
  if (bytes.length === 0) throw new Error(`文件内容为空: ${fileName}`);
  if (hasBinarySignature(bytes)) {
    throw new Error(`不支持二进制格式文件 (${fileName})；请导出为 BioLogic .mpt、CHI .txt 或通用 .csv/.tsv/.txt 文本`);
  }

  const contentSignature = sha256Hex(bytes);
  const decoded = decodeCaText(bytes);
  throwIfAborted(options.signal);
  const logicalLines = splitLogicalCsvLines(decoded);

  if (isBiologicMptBytes(bytes) || /\.mpt$/i.test(fileName)) {
    return parseBiologicCaMpt(fileName, sourcePath, contentSignature, logicalLines, options.signal);
  }
  if (isChiCaText(logicalLines)) {
    return parseChiCaText(fileName, sourcePath, contentSignature, logicalLines, options.signal);
  }
  return parseGenericTabularCa(fileName, sourcePath, contentSignature, logicalLines, options.signal);
}
