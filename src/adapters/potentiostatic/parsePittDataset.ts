import { sha256Hex } from '../../science/hash';
import type { PittDataset } from '../../science/pitt';
import { createWallClockSecondParser } from '../../science/time';
import { isBiologicMptBytes } from '../biologic/mpt';
import { normalizeDecimalToken, parseLocalizedNumber } from '../shared';
import {
  decodePittText,
  detectDelimiter,
  downsampleFullTrace,
  findExactHeaderCol,
  hasBinaryNullBytes,
  isPittCurrentDensityHeader,
  isRestModeToken,
  isStepIndexHeader,
  normalizeHeaderCell,
  parseHeaderMetadata,
  resolvePittCurrentUnitScale,
  resolvePittPotentialUnitScale,
  resolvePittTimeUnitScale,
  segmentPittBuffers,
  splitLogicalPittLines,
  splitPittDelimitedLine,
  throwCurrentDensityRejected,
} from './pittTabularHelpers';

export {
  isPittCurrentDensityHeader,
  resolvePittCurrentUnitScale,
  resolvePittPotentialUnitScale,
  resolvePittTimeUnitScale,
  splitLogicalPittLines,
  splitPittDelimitedLine,
};

export const CHI_BIN_PITT_UNSUPPORTED_MESSAGE =
  '二进制文件暂不支持直接作为 PITT 阶跃导入，请在仪器软件中导出为 .mpt / .txt / .csv / .tsv 文本格式';

export interface ParsePittOptions {
  stepThresholdV?: number;
}

export const normalizePittSourcePath = (rawPath: string): string =>
  (rawPath.trim() || 'unnamed_pitt.csv').replace(/\\/g, '/').replace(/\/+/g, '/');

export function extractPittBaseName(rawPath: string): string {
  const norm = normalizePittSourcePath(rawPath);
  const slashIdx = norm.lastIndexOf('/');
  return slashIdx >= 0 ? norm.slice(slashIdx + 1) || 'unnamed_pitt.csv' : norm;
}

export const normalizePittFileKey = (
  input: string | Pick<PittDataset, 'fileName' | 'sourcePath'>,
): string =>
  normalizePittSourcePath(
    typeof input === 'string' ? input : (input.sourcePath ?? input.fileName),
  ).toLowerCase();

export const derivePittDatasetId = (
  input: string | Pick<PittDataset, 'fileName' | 'sourcePath'>,
): string => `pitt-${sha256Hex(normalizePittFileKey(input)).slice(0, 16)}`;

function parseBiologicMptPitt(
  fileName: string,
  sourcePath: string,
  contentSignature: string,
  rawLines: readonly string[],
  stepThresholdV: number,
): PittDataset {
  let headerLineCount: number | null = null;
  for (let i = 1; i < Math.min(rawLines.length, 25); i += 1) {
    const m = /^Nb header lines\s*:\s*(\d+)/i.exec(rawLines[i].trim());
    if (m) {
      headerLineCount = Number(m[1]);
      break;
    }
  }

  let headerIdx = -1;
  if (headerLineCount !== null && headerLineCount >= 2 && headerLineCount - 1 < rawLines.length) {
    headerIdx = headerLineCount - 1;
    while (headerIdx < rawLines.length && rawLines[headerIdx].trim() === '') headerIdx += 1;
  } else {
    headerIdx = rawLines.findIndex(
      (l) => /(?:ewe\/|ecell\/)/i.test(l) && /(?:<i|i\/|j\/)/i.test(l),
    );
  }
  if (headerIdx < 0 || headerIdx >= rawLines.length) {
    throw new Error(`BioLogic .mpt 缺少有效数据表头行: ${fileName}`);
  }

  const headerRow = rawLines[headerIdx];
  if (/freq\/hz/i.test(headerRow) && !/(?:<i|i\/)/i.test(headerRow)) {
    throw new Error(`该 BioLogic .mpt 为交流阻抗谱 (EIS)，请切至阻抗工作台导入: ${fileName}`);
  }

  const delim: '\t' | ' ' = headerRow.includes('\t') ? '\t' : ' ';
  const headers = splitPittDelimitedLine(headerRow, delim);

  let eCol = findExactHeaderCol(headers, ['ewe/v', 'ecell/v', '<ewe>/v', 'ewe-ece/v']);
  let eScale = 1;
  if (eCol === -1) {
    eCol = findExactHeaderCol(headers, ['ewe/mv', 'ecell/mv', '<ewe>/mv']);
    eScale = 1e-3;
  }
  if (eCol === -1) {
    throw new Error(`BioLogic .mpt 未找到电位列 (Ewe/V 或 Ecell/V): ${fileName}`);
  }

  const curCandidates: Array<[readonly string[], number]> = [
    [['<i>/ma', '<i/ma>', '<i >/ma', 'i/ma'], 1e-3],
    [['<i>/a', '<i/a>', 'i/a'], 1],
    [
      [
        '<i>/ua',
        '<i/ua>',
        '<i>/\u00b5a',
        '<i/\u00b5a>',
        '<i>/\u03bca',
        '<i/\u03bca>',
        'i/ua',
        'i/\u00b5a',
        'i/\u03bca',
      ],
      1e-6,
    ],
    [['<i>/na', '<i/na>', 'i/na'], 1e-9],
  ];
  let iCol = -1;
  let iScale = 1;
  for (let c = 0; c < curCandidates.length; c += 1) {
    const [names, sc] = curCandidates[c];
    const found = findExactHeaderCol(headers, names);
    if (found !== -1) {
      iCol = found;
      iScale = sc;
      break;
    }
  }
  if (iCol === -1) {
    const densityCols = headers.filter((h) => isPittCurrentDensityHeader(h));
    if (densityCols.length > 0) throwCurrentDensityRejected(densityCols, fileName);
    throw new Error(`BioLogic .mpt 未找到绝对电流列 (<I>/mA 或 I/mA): ${fileName}`);
  }

  let tCol = findExactHeaderCol(headers, ['time/s']);
  let tScale = 1;
  if (tCol === -1) {
    tCol = findExactHeaderCol(headers, ['time/ms']);
    tScale = 1e-3;
  }
  if (tCol === -1) {
    tCol = findExactHeaderCol(headers, ['time/min']);
    tScale = 60;
  }
  if (tCol === -1) {
    tCol = findExactHeaderCol(headers, ['time/h']);
    tScale = 3600;
  }
  if (tCol === -1) {
    throw new Error(`BioLogic .mpt 未找到时间列 (time/s): ${fileName}`);
  }

  const stepTimeCol = findExactHeaderCol(headers, ['step time/s', 'step_time/s']);
  const nsCol = findExactHeaderCol(headers, ['ns']);
  const modeCol = findExactHeaderCol(headers, ['mode']);

  const metaLines = rawLines.slice(0, headerIdx);
  const meta = parseHeaderMetadata(metaLines);

  const timeS: number[] = [];
  const stepTimeS: number[] = [];
  const potentialV: number[] = [];
  const currentA: number[] = [];
  const stepHint: number[] = [];
  const restFlags: number[] = [];

  for (let r = headerIdx + 1; r < rawLines.length; r += 1) {
    const line = rawLines[r];
    if (!line || !line.trim()) continue;
    const cells = delim === '\t' ? line.split('\t') : splitPittDelimitedLine(line, ' ');
    const tVal = parseLocalizedNumber(cells[tCol]);
    const eVal = parseLocalizedNumber(cells[eCol]);
    const iVal = parseLocalizedNumber(cells[iCol]);
    if (!Number.isFinite(tVal) || !Number.isFinite(eVal) || !Number.isFinite(iVal)) continue;

    const stVal = stepTimeCol !== -1 ? parseLocalizedNumber(cells[stepTimeCol]) : Number.NaN;
    const nsVal = nsCol !== -1 ? parseLocalizedNumber(cells[nsCol]) : Number.NaN;
    const modeVal = modeCol !== -1 ? parseLocalizedNumber(cells[modeCol]) : Number.NaN;

    timeS.push(tVal * tScale);
    stepTimeS.push(Number.isFinite(stVal) ? stVal : Number.NaN);
    potentialV.push(eVal * eScale);
    currentA.push(iVal * iScale);
    stepHint.push(Number.isFinite(nsVal) ? Math.round(nsVal) : Number.NaN);
    restFlags.push(Number.isFinite(modeVal) && Math.round(modeVal) === 3 ? 1 : 0);
  }

  const restFlagArr = new Uint8Array(restFlags.length);
  for (let i = 0; i < restFlags.length; i += 1) restFlagArr[i] = restFlags[i];

  const steps = segmentPittBuffers(
    { timeS, stepTimeS, potentialV, currentA, stepHint, restFlag: restFlagArr },
    stepThresholdV,
    meta.initPotentialV,
    fileName,
  );
  const { fullTimeS, fullPotentialV, fullCurrentA } = downsampleFullTrace(
    timeS,
    potentialV,
    currentA,
  );

  return {
    datasetId: derivePittDatasetId({ fileName, sourcePath }),
    fileName,
    sourcePath,
    contentSignature,
    sourceFormat: 'biologic_mpt',
    steps,
    fullTimeS,
    fullPotentialV,
    fullCurrentA,
    headerElectrodeAreaCm2: meta.electrodeAreaCm2,
    headerActiveMassMg: meta.activeMassMg,
    headerThicknessUm: meta.thicknessUm,
    warnings: [],
  };
}

function isChiPotentiostaticText(lines: readonly string[]): boolean {
  const head = lines.slice(0, 45).join('\n');
  return (
    /(?:Multi-Potential Steps|Chronoamperometry|Amperometric i-t Curve)/i.test(head) ||
    (/Time\s*\/\s*(?:sec|s|ms)\b/i.test(head) &&
      /\bCurrent\s*\/\s*(?:A|mA|uA|\u00b5A|\u03bcA|nA)\b/i.test(head) &&
      /(?:Init\s*E|High\s*E|Pulse\s*Width|Step\s*1?\s*E)/i.test(head))
  );
}

interface ChiStepProgram {
  initEV: number | null;
  stepPotentialsV: number[];
  stepWidthsS: number[];
}

function parseChiStepProgram(metaLines: readonly string[]): ChiStepProgram {
  let initEV: number | null = null;
  let highEV: number | null = null;
  let lowEV: number | null = null;
  let finalEV: number | null = null;
  let pulseWidthS: number | null = null;
  let totalStepsCount: number | null = null;
  const numberedE = new Map<number, number>();
  const numberedW = new Map<number, number>();

  for (let i = 0; i < metaLines.length; i += 1) {
    const t = metaLines[i].trim();
    if (!t) continue;
    let m = /^Init\s*E\s*\(\s*(m?V)\s*\)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(t);
    if (m) {
      const v = parseLocalizedNumber(m[2]);
      if (Number.isFinite(v)) initEV = v * (m[1].toLowerCase() === 'mv' ? 1e-3 : 1);
      continue;
    }
    m = /^High\s*E\s*\(\s*(m?V)\s*\)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(t);
    if (m) {
      const v = parseLocalizedNumber(m[2]);
      if (Number.isFinite(v)) highEV = v * (m[1].toLowerCase() === 'mv' ? 1e-3 : 1);
      continue;
    }
    m = /^Low\s*E\s*\(\s*(m?V)\s*\)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(t);
    if (m) {
      const v = parseLocalizedNumber(m[2]);
      if (Number.isFinite(v)) lowEV = v * (m[1].toLowerCase() === 'mv' ? 1e-3 : 1);
      continue;
    }
    m = /^Final\s*E\s*\(\s*(m?V)\s*\)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(t);
    if (m) {
      const v = parseLocalizedNumber(m[2]);
      if (Number.isFinite(v)) finalEV = v * (m[1].toLowerCase() === 'mv' ? 1e-3 : 1);
      continue;
    }
    m =
      /^(?:Pulse\s*Width|Step\s*Width)\s*\(\s*(ms|sec|s|min)\s*\)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(
        t,
      );
    if (m) {
      const v = parseLocalizedNumber(m[2]);
      if (Number.isFinite(v) && v > 0) {
        const u = m[1].toLowerCase();
        pulseWidthS = u === 'ms' ? v * 1e-3 : u === 'min' ? v * 60 : v;
      }
      continue;
    }
    m = /^(?:Steps|Number\s*of\s*Steps)\s*[:=]\s*(\d+)/i.exec(t);
    if (m) {
      totalStepsCount = Number(m[1]);
      continue;
    }
    m =
      /^(?:Step\s*)?E\s*(\d+)\s*\(\s*(m?V)\s*\)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(
        t,
      ) ??
      /^Step\s*(\d+)\s*E\s*\(\s*(m?V)\s*\)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(t);
    if (m) {
      const idx = Number(m[1]);
      const v = parseLocalizedNumber(m[3]);
      if (idx >= 1 && Number.isFinite(v)) {
        numberedE.set(idx, v * (m[2].toLowerCase() === 'mv' ? 1e-3 : 1));
      }
      continue;
    }
    m =
      /^(?:Step\s*)?(?:t|Time|Width)\s*(\d+)\s*\(\s*(ms|sec|s|min)\s*\)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(
        t,
      ) ??
      /^Step\s*(\d+)\s*(?:t|Time|Width)\s*\(\s*(ms|sec|s|min)\s*\)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(
        t,
      );
    if (m) {
      const idx = Number(m[1]);
      const v = parseLocalizedNumber(m[3]);
      if (idx >= 1 && Number.isFinite(v) && v > 0) {
        const u = m[2].toLowerCase();
        numberedW.set(idx, u === 'ms' ? v * 1e-3 : u === 'min' ? v * 60 : v);
      }
    }
  }

  const stepPotentialsV: number[] = [];
  const stepWidthsS: number[] = [];
  if (numberedE.size > 0) {
    const sortedKeys = [...numberedE.keys()].sort((a, b) => a - b);
    for (let k = 0; k < sortedKeys.length; k += 1) {
      const key = sortedKeys[k];
      stepPotentialsV.push(numberedE.get(key)!);
      const w = numberedW.get(key) ?? pulseWidthS ?? 0;
      if (w > 0) stepWidthsS.push(w);
    }
  } else if (highEV !== null || lowEV !== null || finalEV !== null) {
    const firstStepE =
      finalEV !== null
        ? finalEV
        : highEV !== null && highEV !== initEV
          ? highEV
          : lowEV ?? highEV ?? initEV ?? 0;
    const secondStepE = lowEV !== null && lowEV !== firstStepE ? lowEV : highEV ?? firstStepE;
    const count = totalStepsCount && totalStepsCount >= 1 ? Math.min(64, totalStepsCount) : 1;
    for (let s = 0; s < count; s += 1) {
      stepPotentialsV.push(s % 2 === 0 ? firstStepE : secondStepE);
      if (pulseWidthS && pulseWidthS > 0) stepWidthsS.push(pulseWidthS);
    }
  } else if (initEV !== null) {
    stepPotentialsV.push(initEV);
  }

  return { initEV, stepPotentialsV, stepWidthsS };
}

function parseChiPittText(
  fileName: string,
  sourcePath: string,
  contentSignature: string,
  rawLines: readonly string[],
  stepThresholdV: number,
): PittDataset {
  let dataHeaderIdx = -1;
  for (let i = 0; i < Math.min(rawLines.length, 90); i += 1) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) continue;
    if (/^"?Time\s*\/\s*(?:sec|s|ms|min)\b/i.test(trimmed) && /\bCurrent\b/i.test(trimmed)) {
      dataHeaderIdx = i;
      break;
    }
  }
  if (dataHeaderIdx === -1) {
    throw new Error(`CHI 文本未找到 Time/sec, Current 数据表头: ${fileName}`);
  }

  const headerLine = rawLines[dataHeaderIdx];
  const delimiter = detectDelimiter(headerLine);
  const rawHeaders = splitPittDelimitedLine(headerLine, delimiter);

  let tCol = -1;
  let tScale = 1;
  let eCol = -1;
  let eScale = 1;
  let iCol = -1;
  let iScale = 1;
  let stepCol = -1;
  const densityCols: string[] = [];

  for (let c = 0; c < rawHeaders.length; c += 1) {
    const h = rawHeaders[c];
    const tInfo = resolvePittTimeUnitScale(h);
    if (tCol === -1 && tInfo) {
      tCol = c;
      tScale = tInfo.scale;
      continue;
    }
    const pScale = resolvePittPotentialUnitScale(h);
    if (eCol === -1 && pScale !== null) {
      eCol = c;
      eScale = pScale;
      continue;
    }
    if (isPittCurrentDensityHeader(h)) {
      densityCols.push(h);
      continue;
    }
    const cScale = resolvePittCurrentUnitScale(h);
    if (iCol === -1 && cScale !== null) {
      iCol = c;
      iScale = cScale;
      continue;
    }
    if (stepCol === -1 && isStepIndexHeader(h)) {
      stepCol = c;
    }
  }

  if (iCol === -1) {
    if (densityCols.length > 0) throwCurrentDensityRejected(densityCols, fileName);
    throw new Error(`CHI 文本未找到绝对电流列 (Current/A|mA|uA): ${fileName}`);
  }

  const metaLines = rawLines.slice(0, dataHeaderIdx);
  const meta = parseHeaderMetadata(metaLines);
  const prog = parseChiStepProgram(metaLines);

  const cumStepEndTimes: number[] = [];
  if (prog.stepWidthsS.length > 0 && prog.stepWidthsS.length === prog.stepPotentialsV.length) {
    let acc = 0;
    for (let k = 0; k < prog.stepWidthsS.length; k += 1) {
      acc += prog.stepWidthsS[k];
      cumStepEndTimes.push(acc);
    }
  }

  const parseNum = (raw: string | undefined): number => {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return Number.NaN;
    return delimiter === ',' ? Number(trimmed) : parseLocalizedNumber(trimmed);
  };

  const timeS: number[] = [];
  const stepTimeS: number[] = [];
  const potentialV: number[] = [];
  const currentA: number[] = [];
  const stepHint: number[] = [];
  const restFlags: number[] = [];

  for (let r = dataHeaderIdx + 1; r < rawLines.length; r += 1) {
    const line = rawLines[r];
    if (!line || !line.trim()) continue;
    const cells = splitPittDelimitedLine(line, delimiter);
    const tVal = parseNum(cells[tCol]);
    const iVal = parseNum(cells[iCol]);
    if (!Number.isFinite(tVal) || !Number.isFinite(iVal)) continue;

    const tSec = tVal * tScale;
    let eSecV: number;
    let inferredStep = Number.NaN;
    if (eCol !== -1) {
      const eRaw = parseNum(cells[eCol]);
      if (!Number.isFinite(eRaw)) continue;
      eSecV = eRaw * eScale;
    } else if (prog.stepPotentialsV.length > 0) {
      let idx = 0;
      if (cumStepEndTimes.length > 0) {
        idx = cumStepEndTimes.length - 1;
        for (let k = 0; k < cumStepEndTimes.length; k += 1) {
          if (tSec <= cumStepEndTimes[k] + 1e-9) {
            idx = k;
            break;
          }
        }
        inferredStep = idx + 1;
      }
      eSecV = prog.stepPotentialsV[idx];
    } else {
      eSecV = 0;
    }

    const stVal = stepCol !== -1 ? parseNum(cells[stepCol]) : inferredStep;
    timeS.push(tSec);
    stepTimeS.push(Number.NaN);
    potentialV.push(eSecV);
    currentA.push(iVal * iScale);
    stepHint.push(Number.isFinite(stVal) ? Math.round(stVal) : Number.NaN);
    restFlags.push(0);
  }

  const restFlagArr = new Uint8Array(restFlags.length);
  const steps = segmentPittBuffers(
    { timeS, stepTimeS, potentialV, currentA, stepHint, restFlag: restFlagArr },
    stepThresholdV,
    prog.initEV ?? meta.initPotentialV,
    fileName,
  );
  const { fullTimeS, fullPotentialV, fullCurrentA } = downsampleFullTrace(
    timeS,
    potentialV,
    currentA,
  );

  return {
    datasetId: derivePittDatasetId({ fileName, sourcePath }),
    fileName,
    sourcePath,
    contentSignature,
    sourceFormat: 'chi_txt',
    steps,
    fullTimeS,
    fullPotentialV,
    fullCurrentA,
    headerElectrodeAreaCm2: meta.electrodeAreaCm2,
    headerActiveMassMg: meta.activeMassMg,
    headerThicknessUm: meta.thicknessUm,
    warnings: [],
  };
}

function parseGenericTabularPitt(
  fileName: string,
  sourcePath: string,
  contentSignature: string,
  rawLines: readonly string[],
  stepThresholdV: number,
): PittDataset {
  let headerIdx = -1;
  let delimiter: '\t' | ';' | ',' | ' ' = ',';
  const scanLimit = Math.min(rawLines.length, 65);

  for (let i = 0; i < scanLimit; i += 1) {
    const trimmed = rawLines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const candDelim = detectDelimiter(trimmed);
    const cells = splitPittDelimitedLine(trimmed, candDelim);
    if (cells.length < 3) continue;

    let peekUnits: string[] = [];
    let nextIdx = i + 1;
    while (nextIdx < rawLines.length && rawLines[nextIdx].trim() === '') nextIdx += 1;
    if (nextIdx < rawLines.length) {
      const nextCells = splitPittDelimitedLine(rawLines[nextIdx], candDelim);
      if (
        nextCells.length > 0 &&
        nextCells.every((c) => c === '' || Number.isNaN(Number(normalizeDecimalToken(c))))
      ) {
        peekUnits = nextCells;
      }
    }

    if (
      cells.some((c, idx) => resolvePittTimeUnitScale(c, peekUnits[idx] ?? '') !== null) &&
      cells.some((c, idx) => resolvePittPotentialUnitScale(c, peekUnits[idx] ?? '') !== null) &&
      cells.some(
        (c, idx) =>
          resolvePittCurrentUnitScale(c, peekUnits[idx] ?? '') !== null ||
          isPittCurrentDensityHeader(c, peekUnits[idx] ?? ''),
      )
    ) {
      headerIdx = i;
      delimiter = candDelim;
      break;
    }
  }

  if (headerIdx === -1) {
    throw new Error(
      `未能识别 PITT 数据表头 (需包含时间 s/min/h/ms、电位 V/mV 与绝对电流 A/mA/uA/µA/μA/nA 列): ${sourcePath}`,
    );
  }

  const headers = splitPittDelimitedLine(rawLines[headerIdx], delimiter);
  const metaLines = rawLines.slice(0, headerIdx);
  const meta = parseHeaderMetadata(metaLines);

  let dataStartIdx = headerIdx + 1;
  let unitRow: string[] = [];
  while (dataStartIdx < rawLines.length && rawLines[dataStartIdx].trim() === '') dataStartIdx += 1;
  if (dataStartIdx < rawLines.length) {
    const peek = splitPittDelimitedLine(rawLines[dataStartIdx], delimiter);
    if (
      peek.length > 0 &&
      peek.every((c) => c === '' || Number.isNaN(Number(normalizeDecimalToken(c))))
    ) {
      unitRow = peek;
      dataStartIdx += 1;
    }
  }

  let timeCol = -1;
  let timeScale = 1;
  let stepTimeCol = -1;
  let stepTimeScale = 1;
  let potCol = -1;
  let potScale = 1;
  let curCol = -1;
  let curScale = 1;
  let stepCol = -1;
  let modeCol = -1;
  const densityCols: string[] = [];

  for (let idx = 0; idx < headers.length; idx += 1) {
    const h = headers[idx];
    const unitHint = unitRow[idx] ?? '';
    const normH = normalizeHeaderCell(h);

    if (
      modeCol === -1 &&
      /^(?:mode|step_type|steptype|step\s+type|phase|工步类型|模式)$/.test(normH)
    ) {
      modeCol = idx;
      continue;
    }
    if (stepCol === -1 && isStepIndexHeader(h)) {
      stepCol = idx;
      continue;
    }
    const tInfo = resolvePittTimeUnitScale(h, unitHint);
    if (tInfo !== null) {
      if (tInfo.isStepTime && stepTimeCol === -1) {
        stepTimeCol = idx;
        stepTimeScale = tInfo.scale;
      } else if (!tInfo.isStepTime && timeCol === -1) {
        timeCol = idx;
        timeScale = tInfo.scale;
      } else if (timeCol === -1) {
        timeCol = idx;
        timeScale = tInfo.scale;
      }
      continue;
    }
    const pScale = resolvePittPotentialUnitScale(h, unitHint);
    if (potCol === -1 && pScale !== null) {
      potCol = idx;
      potScale = pScale;
      continue;
    }
    if (isPittCurrentDensityHeader(h, unitHint)) {
      densityCols.push(unitHint ? `${h} (${unitHint})` : h);
      continue;
    }
    const cScale = resolvePittCurrentUnitScale(h, unitHint);
    if (curCol === -1 && cScale !== null) {
      curCol = idx;
      curScale = cScale;
    }
  }

  if (curCol === -1 && densityCols.length > 0) {
    throwCurrentDensityRejected(densityCols, fileName);
  }
  if (timeCol === -1 || potCol === -1 || curCol === -1) {
    throw new Error(`表格缺少有效的时间、电位或绝对电流列: ${fileName}`);
  }

  const parseNum = (raw: string | undefined): number => {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return Number.NaN;
    return delimiter === ',' ? Number(trimmed) : parseLocalizedNumber(trimmed);
  };
  const toRebasedTimeS = createWallClockSecondParser(timeScale);

  const timeS: number[] = [];
  const stepTimeS: number[] = [];
  const potentialV: number[] = [];
  const currentA: number[] = [];
  const stepHint: number[] = [];
  const restFlags: number[] = [];

  for (let r = dataStartIdx; r < rawLines.length; r += 1) {
    const line = rawLines[r];
    if (!line || !line.trim()) continue;
    const cells =
      delimiter === ',' && !line.includes('"')
        ? line.split(',')
        : delimiter === '\t' && !line.includes('"')
          ? line.split('\t')
          : splitPittDelimitedLine(line, delimiter);

    const tRaw = parseNum(cells[timeCol]);
    const eRaw = parseNum(cells[potCol]);
    const iRaw = parseNum(cells[curCol]);
    if (!Number.isFinite(tRaw) || !Number.isFinite(eRaw) || !Number.isFinite(iRaw)) continue;

    const stRaw = stepTimeCol !== -1 ? parseNum(cells[stepTimeCol]) : Number.NaN;
    const stepRaw = stepCol !== -1 ? parseNum(cells[stepCol]) : Number.NaN;
    const isRest = modeCol !== -1 && isRestModeToken(cells[modeCol]) ? 1 : 0;

    timeS.push(toRebasedTimeS(cells[timeCol], tRaw));
    stepTimeS.push(Number.isFinite(stRaw) ? stRaw * stepTimeScale : Number.NaN);
    potentialV.push(eRaw * potScale);
    currentA.push(iRaw * curScale);
    stepHint.push(Number.isFinite(stepRaw) ? Math.round(stepRaw) : Number.NaN);
    restFlags.push(isRest);
  }

  const restFlagArr = new Uint8Array(restFlags.length);
  for (let i = 0; i < restFlags.length; i += 1) restFlagArr[i] = restFlags[i];

  const steps = segmentPittBuffers(
    { timeS, stepTimeS, potentialV, currentA, stepHint, restFlag: restFlagArr },
    stepThresholdV,
    meta.initPotentialV,
    fileName,
  );
  const { fullTimeS, fullPotentialV, fullCurrentA } = downsampleFullTrace(
    timeS,
    potentialV,
    currentA,
  );

  return {
    datasetId: derivePittDatasetId({ fileName, sourcePath }),
    fileName,
    sourcePath,
    contentSignature,
    sourceFormat: 'tabular',
    steps,
    fullTimeS,
    fullPotentialV,
    fullCurrentA,
    headerElectrodeAreaCm2: meta.electrodeAreaCm2,
    headerActiveMassMg: meta.activeMassMg,
    headerThicknessUm: meta.thicknessUm,
    warnings: [],
  };
}

export function parsePittDataset(
  fileNameOrPath: string,
  bytes: Uint8Array,
  options?: ParsePittOptions,
): PittDataset {
  const sourcePath = normalizePittSourcePath(fileNameOrPath);
  const fileName = extractPittBaseName(sourcePath);
  if (/\.bin$/i.test(fileName)) {
    throw new Error(CHI_BIN_PITT_UNSUPPORTED_MESSAGE);
  }
  if (bytes.byteLength === 0) {
    throw new Error(`PITT 文件为空 (0 字节): ${sourcePath}`);
  }
  if (hasBinaryNullBytes(bytes)) {
    throw new Error(CHI_BIN_PITT_UNSUPPORTED_MESSAGE);
  }

  const stepThresholdV =
    options?.stepThresholdV !== undefined &&
    Number.isFinite(options.stepThresholdV) &&
    options.stepThresholdV > 0
      ? options.stepThresholdV
      : 0.008;

  const contentSignature = sha256Hex(bytes);
  const decoded = decodePittText(bytes);
  const physicalLines = decoded.split(/\r\n|\n|\r/);
  const firstNonEmpty =
    physicalLines.find((l) => l.trim() !== '')?.replace(/^\uFEFF/, '').trim() ?? '';

  if (isBiologicMptBytes(bytes) || firstNonEmpty.startsWith('EC-Lab ASCII FILE')) {
    return parseBiologicMptPitt(fileName, sourcePath, contentSignature, physicalLines, stepThresholdV);
  }

  const logicalLines = splitLogicalPittLines(decoded);
  const tableLines =
    logicalLines.length < 2 && physicalLines.length >= 4 ? physicalLines : logicalLines;

  if (isChiPotentiostaticText(tableLines)) {
    return parseChiPittText(fileName, sourcePath, contentSignature, tableLines, stepThresholdV);
  }

  return parseGenericTabularPitt(fileName, sourcePath, contentSignature, tableLines, stepThresholdV);
}
