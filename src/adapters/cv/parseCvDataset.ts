import type {
  CvCycleData, CvDetectedSignConvention, CvParsedCurve, CvScanRateSource, CvSweepBranch,
} from '../../science/cv';
import { sha256Hex } from '../../science/hash';
import { appendItems, median } from '../../science/math/statistics';
import { createWallClockSecondParser } from '../../science/time';
import { isBiologicMptBytes } from '../biologic/mpt';
import { normalizeDecimalToken, parseLocalizedNumber } from '../shared';

export const CHI_BIN_CV_UNSUPPORTED_MESSAGE =
  'CHI 二进制 .bin 暂仅验证阻抗/恒流脉冲格式，请在 CHI 软件中另存为 .txt 或 .csv 文本导入 CV 曲线';
export const CYCLING_STEP_TABLE_UNSUPPORTED_MESSAGE =
  '检测到充放电/脉冲工步表头（Step_Type / 容量列），请切至循环充放电或脉冲工作台导入';

export const normalizeCvSourcePath = (rawPath: string): string =>
  (rawPath.trim() || 'unnamed_cv.txt').replace(/\\/g, '/').replace(/\/+/g, '/');

export function extractCvBaseName(rawPath: string): string {
  const norm = normalizeCvSourcePath(rawPath);
  const slashIdx = norm.lastIndexOf('/');
  return slashIdx >= 0 ? norm.slice(slashIdx + 1) || 'unnamed_cv.txt' : norm;
}

export const normalizeCvFileKey = (input: string | Pick<CvParsedCurve, 'fileName' | 'sourcePath'>): string =>
  normalizeCvSourcePath(typeof input === 'string' ? input : (input.sourcePath ?? input.fileName)).toLowerCase();

export const computeExpectedCvCurveId = (input: string | Pick<CvParsedCurve, 'fileName' | 'sourcePath'>, ordinal = 0): string =>
  `cv-${sha256Hex(normalizeCvFileKey(input)).slice(0, 16)}-${ordinal}`;

interface RawCvPoint {
  potentialV: number; currentA: number; timeS: number | null;
  cycleHint: number | null; segmentHint: number | null; scanRateHintMvPerS: number | null;
}

const rawPt = (
  potentialV: number, currentA: number, timeS: number | null = null,
  cycleHint: number | null = null, segmentHint: number | null = null, scanRateHintMvPerS: number | null = null,
): RawCvPoint => ({ potentialV, currentA, timeS, cycleHint, segmentHint, scanRateHintMvPerS });

interface FileParseMeta {
  fileName: string; sourcePath: string; fileHash: string;
  sourceFormat: CvParsedCurve['sourceFormat']; activeMassMg: number | null;
  electrodeAreaCm2: number | null; detectedSignConvention: CvDetectedSignConvention;
}

function decodeCvText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  const clean = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(clean);
  } catch {
    const latin = new TextDecoder('windows-1252').decode(clean);
    const gb = new TextDecoder('gb18030').decode(clean);
    if (/(?:电位|电压|电流|时间|循环|扫速|质量|活性|面积|段)/.test(gb)) return gb;
    return latin.includes('EC-Lab ASCII FILE') || latin.includes('°') || latin.includes('µ') ? latin : gb;
  }
}

function hasBinaryNullBytes(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) return false;
  let nulCount = 0;
  for (let i = 0; i < Math.min(bytes.length, 512); i += 1) if (bytes[i] === 0) nulCount += 1;
  return nulCount >= 2;
}

/**
 * Quote-aware RFC-4180 logical line splitter preserving `\r\n` / `\n` / `\r` inside `"..."` fields
 * and handling `""` escaped quotes.
 */
export function splitLogicalCsvLines(rawText: string): string[] {
  const lines: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i];
    if (ch === '"') {
      cur += ch;
      if (inQuotes && rawText[i + 1] === '"') { cur += '"'; i += 1; }
      else inQuotes = !inQuotes;
    } else if (!inQuotes && (ch === '\r' || ch === '\n')) {
      if (ch === '\r' && rawText[i + 1] === '\n') i += 1;
      lines.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.length > 0 || rawText.endsWith('\n') || rawText.endsWith('\r')) lines.push(cur);
  return lines;
}

/**
 * RFC-4180 compliant delimited line splitter supporting `"..."` quoted fields,
 * `""` escaped double quotes, and delimiters inside quoted strings.
 */
export function splitDelimitedLine(line: string, delimiter: '\t' | ';' | ',' | ' '): string[] {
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
      } else if (ch === '"') {
        inQuotes = true;
      } else if (/\s/.test(ch)) {
        if (cur.length > 0) { tokens.push(cur); cur = ''; }
      } else {
        cur += ch;
      }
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
      } else {
        cur += ch;
      }
    } else if (ch === '"' && cur.trim().length === 0) {
      cur = '';
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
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

/**
 * Strict scan-rate unit resolver to mV/s supporting ASCII `u`, Latin-1 `µ` (U+00B5), and Greek `μ` (U+03BC).
 * Precedence: uV/µV/μV (1e-3) -> mV (1) -> standalone V (1000) -> fallback.
 */
function resolveScanRateUnitScaleToMvPerS(unitText: string, fallbackScale: number | null = null): number | null {
  const s = unitText.trim().toLowerCase();
  if (!s) return fallbackScale;
  if (
    /(?<![a-zµμ])(?:uv|µv|μv)\s*(?:\/|_|-|p|⋅|·|\.)?\s*s(?:\s*\^?\s*-1|⁻¹)?/i.test(s) ||
    /^(?:uv|µv|μv)$/i.test(s)
  ) {
    return 1e-3;
  }
  if (/(?<![a-zµμ])mv\s*(?:\/|_|-|p|⋅|·|\.)?\s*s(?:\s*\^?\s*-1|⁻¹)?/i.test(s) || /^mv$/i.test(s)) {
    return 1;
  }
  if (
    /(?<![a-zµμ])v\s*(?:\/|_|-|p|⋅|·|\.)\s*s(?:\s*\^?\s*-1|⁻¹)?/i.test(s) ||
    /(?<![a-zµμ])v\s*s\s*(?:\^?\s*-1|⁻¹)/i.test(s) ||
    /^(?:v\/s|vs|v)$/i.test(s)
  ) {
    return 1000;
  }
  return fallbackScale;
}

function convertRateToMvPerS(value: number, unitRaw: string): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const scale = resolveScanRateUnitScaleToMvPerS(unitRaw, null);
  return scale !== null ? value * scale : null;
}

export function extractScanRateMvPerSFromName(rawName: string): number | null {
  const stem = rawName.replace(/^.*[\\/]/, '').replace(/\.[a-zA-Z0-9]+$/, '');
  const mSub = /(?:^|[^a-zA-Z0-9.])(\d+(?:(?:\.|p|P)\d+)?)(?:[\s_-]*)(mV|uV|µV|μV)(?:\s*(?:\/|_|-|p|P|⋅|·|\.)\s*|\s*)s(?:\^-?1|⁻¹|-1)?(?=$|[^a-zA-Z0-9])/i.exec(stem);
  if (mSub) return convertRateToMvPerS(Number(mSub[1].replace(/[pP]/g, '.')), mSub[2]);

  const mVoltSep = /(?:^|[^a-zA-Z0-9.])(\d+(?:(?:\.|p|P)\d+)?)(?:[\s_-]*)V(?:\s*(?:\/|_|-|p|P|⋅|·|\.)\s*)s(?:\^-?1|⁻¹|-1)?(?=$|[^a-zA-Z0-9])/i.exec(stem);
  if (mVoltSep) return convertRateToMvPerS(Number(mVoltSep[1].replace(/[pP]/g, '.')), 'V');

  const mVoltDirect = /(?:^|[^a-zA-Z0-9.])(\d+(?:(?:\.|p|P)\d+)?)Vs(?:\^-?1|⁻¹|-1)?(?=$|[^a-zA-Z0-9])/.exec(stem);
  return mVoltDirect ? convertRateToMvPerS(Number(mVoltDirect[1].replace(/[pP]/g, '.')), 'V') : null;
}

function detectExplicitHeaderSignConvention(metaLines: readonly string[]): CvDetectedSignConvention {
  for (let i = 0; i < metaLines.length; i += 1) {
    const line = metaLines[i].trim();
    if (!line) continue;
    if (
      /(?:Current\s*Polarity|Sign\s*Convention|Polarity|Convention|Note|Comments?|极性|电流约定|符号约定)\s*[:=]\s*.*(?:\bpolarographic\b|\btexas\b|cathodic\s*positive|极谱)/i.test(
        line,
      ) ||
      /\bpolarographic\s+convention\b/i.test(line)
    ) {
      return 'polarographic_cathodic_pos';
    }
  }
  return 'iupac_anodic_pos';
}

function computeEmpiricalScanRateMvPerS(points: readonly RawCvPoint[]): number | null {
  const timed = points.filter((p): p is RawCvPoint & { timeS: number } => p.timeS !== null && Number.isFinite(p.timeS) && Number.isFinite(p.potentialV));
  if (timed.length < 6) return null;
  let eMin = Number.POSITIVE_INFINITY;
  let eMax = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < timed.length; i += 1) {
    if (timed[i].potentialV < eMin) eMin = timed[i].potentialV;
    if (timed[i].potentialV > eMax) eMax = timed[i].potentialV;
  }
  const eSpan = eMax - eMin;
  if (!(eSpan > 1e-5)) return null;

  const vertexGuard = Math.min(0.05 * eSpan, 0.025);
  const loBound = eMin + vertexGuard;
  const hiBound = eMax - vertexGuard;
  const minWindowDe = Math.max(1e-4, Math.min(0.01, 0.03 * eSpan));

  const windowedRates: number[] = [];
  let anchorIdx = 0;
  let dir = 0;
  for (let i = 1; i < timed.length; i += 1) {
    const dtStep = timed[i].timeS - timed[i - 1].timeS;
    const deStep = timed[i].potentialV - timed[i - 1].potentialV;
    if (!(dtStep > 1e-9)) { anchorIdx = i; dir = 0; continue; }
    const stepDir = deStep > 1e-7 ? 1 : deStep < -1e-7 ? -1 : dir;
    if (dir !== 0 && stepDir !== 0 && stepDir !== dir) { anchorIdx = i - 1; dir = stepDir; continue; }
    if (stepDir !== 0) dir = stepDir;

    const anchor = timed[anchorIdx];
    const cur = timed[i];
    if (anchor.potentialV < loBound || anchor.potentialV > hiBound || cur.potentialV < loBound || cur.potentialV > hiBound) {
      if (cur.potentialV < loBound || cur.potentialV > hiBound) anchorIdx = i;
      continue;
    }
    const deWin = Math.abs(cur.potentialV - anchor.potentialV);
    const dtWin = cur.timeS - anchor.timeS;
    if (deWin >= minWindowDe && dtWin > 1e-9) {
      windowedRates.push((deWin / dtWin) * 1000);
      anchorIdx = i;
    }
  }
  if (windowedRates.length >= 3) return median(windowedRates);

  const fallbackRates: number[] = [];
  for (let i = 1; i < timed.length; i += 1) {
    const dt = timed[i].timeS - timed[i - 1].timeS;
    const de = Math.abs(timed[i].potentialV - timed[i - 1].potentialV);
    if (dt > 1e-9 && de > 1e-6) fallbackRates.push((de / dt) * 1000);
  }
  return fallbackRates.length >= 3 ? median(fallbackRates) : null;
}

interface HalfSweep { direction: 'anodic' | 'cathodic'; points: RawCvPoint[] }

function splitIntoHalfSweeps(points: readonly RawCvPoint[]): HalfSweep[] {
  if (points.length < 2) return [];
  let eMin = Number.POSITIVE_INFINITY;
  let eMax = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    if (points[i].potentialV < eMin) eMin = points[i].potentialV;
    if (points[i].potentialV > eMax) eMax = points[i].potentialV;
  }
  const span = Math.max(0, eMax - eMin);
  const turnTol = Math.max(1e-4, Math.min(0.004, 0.008 * span));

  let dir: 'anodic' | 'cathodic' | null = null;
  let startIdx = 0;
  let extVal = points[0].potentialV;
  let extIdx = 0;
  const sweeps: HalfSweep[] = [];

  for (let i = 1; i < points.length; i += 1) {
    const e = points[i].potentialV;
    if (dir === null) {
      const diff = e - points[startIdx].potentialV;
      if (Math.abs(diff) >= Math.min(turnTol, Math.max(1e-5, 0.002 * span))) {
        dir = diff > 0 ? 'anodic' : 'cathodic';
        extVal = e;
        extIdx = i;
      }
      continue;
    }
    if (dir === 'anodic') {
      if (e >= extVal) { extVal = e; extIdx = i; }
      else if (extVal - e >= turnTol) {
        if (extIdx > startIdx) sweeps.push({ direction: 'anodic', points: points.slice(startIdx, extIdx + 1) });
        startIdx = extIdx; dir = 'cathodic'; extVal = e; extIdx = i;
      }
    } else if (e <= extVal) { extVal = e; extIdx = i; }
    else if (e - extVal >= turnTol) {
      if (extIdx > startIdx) sweeps.push({ direction: 'cathodic', points: points.slice(startIdx, extIdx + 1) });
      startIdx = extIdx; dir = 'anodic'; extVal = e; extIdx = i;
    }
  }
  if (dir !== null && points.length - 1 > startIdx) sweeps.push({ direction: dir, points: points.slice(startIdx) });
  else if (sweeps.length === 0 && points.length >= 2) {
    sweeps.push({ direction: points[points.length - 1].potentialV >= points[0].potentialV ? 'anodic' : 'cathodic', points: [...points] });
  }
  return sweeps;
}

const toBranch = (pts: readonly RawCvPoint[]): CvSweepBranch => ({
  potentialV: pts.map((p) => p.potentialV), currentA: pts.map((p) => p.currentA), timeS: pts.map((p) => p.timeS),
});

function mergeBranchSweeps(sweeps: readonly HalfSweep[], direction: 'anodic' | 'cathodic'): CvSweepBranch {
  if (sweeps.length === 0) return { potentialV: [], currentA: [], timeS: [] };
  if (sweeps.length === 1) return toBranch(sweeps[0].points);

  const ordered = [...sweeps].sort((a, b) => {
    const aMean = 0.5 * (a.points[0].potentialV + a.points[a.points.length - 1].potentialV);
    const bMean = 0.5 * (b.points[0].potentialV + b.points[b.points.length - 1].potentialV);
    return direction === 'anodic' ? aMean - bMean : bMean - aMean;
  });
  const first = ordered[0].points;
  const last = ordered[ordered.length - 1].points;
  const fMin = Math.min(first[0].potentialV, first[first.length - 1].potentialV);
  const fMax = Math.max(first[0].potentialV, first[first.length - 1].potentialV);
  const sMin = Math.min(last[0].potentialV, last[last.length - 1].potentialV);
  const sMax = Math.max(last[0].potentialV, last[last.length - 1].potentialV);
  const combinedSpan = Math.max(fMax, sMax) - Math.min(fMin, sMin);

  if (combinedSpan > 0 && Math.max(0, Math.min(fMax, sMax) - Math.max(fMin, sMin)) <= 0.15 * combinedSpan) {
    const merged: RawCvPoint[] = [];
    for (const sw of ordered) {
      for (const pt of sw.points) {
        if (merged.length > 0 && Math.abs(merged[merged.length - 1].potentialV - pt.potentialV) <= 1e-6) continue;
        merged.push(pt);
      }
    }
    return toBranch(merged);
  }
  const best = sweeps.reduce((acc, sw) =>
    Math.abs(sw.points[sw.points.length - 1].potentialV - sw.points[0].potentialV) >
    Math.abs(acc.points[acc.points.length - 1].potentialV - acc.points[0].potentialV)
      ? sw
      : acc,
  );
  return toBranch(best.points);
}

function buildCycleFromPoints(cycleNumber: number, points: readonly RawCvPoint[], overallSpan: number): CvCycleData {
  const sweeps = splitIntoHalfSweeps(points);
  const anodic = mergeBranchSweeps(sweeps.filter((s) => s.direction === 'anodic'), 'anodic');
  const cathodic = mergeBranchSweeps(sweeps.filter((s) => s.direction === 'cathodic'), 'cathodic');
  const bSpan = (b: CvSweepBranch) => (b.potentialV.length >= 2 ? Math.abs(b.potentialV[b.potentialV.length - 1] - b.potentialV[0]) : 0);
  const refSpan = Math.max(overallSpan, bSpan(anodic), bSpan(cathodic), 1e-9);
  const isComplete = anodic.potentialV.length >= 4 && cathodic.potentialV.length >= 4 && bSpan(anodic) >= 0.65 * refSpan && bSpan(cathodic) >= 0.65 * refSpan;
  return { cycleNumber, isComplete, potentialV: points.map((p) => p.potentialV), currentA: points.map((p) => p.currentA), timeS: points.map((p) => p.timeS), anodic, cathodic };
}

function segmentCycles(points: readonly RawCvPoint[]): CvCycleData[] {
  if (points.length === 0) return [];
  let eMin = Number.POSITIVE_INFINITY;
  let eMax = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    if (points[i].potentialV < eMin) eMin = points[i].potentialV;
    if (points[i].potentialV > eMax) eMax = points[i].potentialV;
  }
  const overallSpan = Math.max(0, eMax - eMin);

  if (points.some((p) => p.cycleHint !== null && Number.isFinite(p.cycleHint))) {
    const groups: Array<{ cycleNumber: number; pts: RawCvPoint[] }> = [];
    let currentKey: number | null = null;
    for (let i = 0; i < points.length; i += 1) {
      const pt = points[i];
      const nextKey: number = pt.cycleHint ?? currentKey ?? 1;
      if (groups.length === 0 || nextKey !== currentKey) {
        groups.push({ cycleNumber: Math.max(0, Math.trunc(nextKey)), pts: [pt] });
        currentKey = nextKey;
      } else {
        groups[groups.length - 1].pts.push(pt);
      }
    }
    const validGroups = groups.filter((g) => g.pts.length >= 3);
    if (validGroups.length > 0) {
      const usedNums = new Set<number>();
      return validGroups.map((g) => {
        let cycNum = g.cycleNumber;
        while (usedNums.has(cycNum)) cycNum += 1;
        usedNums.add(cycNum);
        return buildCycleFromPoints(cycNum, g.pts, overallSpan);
      });
    }
  }

  const sweeps = splitIntoHalfSweeps(points);
  if (sweeps.length <= 2) return [buildCycleFromPoints(1, points, overallSpan)];
  const firstSpan = Math.abs(sweeps[0].points[sweeps[0].points.length - 1].potentialV - sweeps[0].points[0].potentialV);
  if (sweeps.length === 3 && overallSpan > 0 && firstSpan < 0.78 * overallSpan && sweeps[0].direction === sweeps[2].direction) {
    return [buildCycleFromPoints(1, points, overallSpan)];
  }

  const cycles: CvCycleData[] = [];
  for (let i = 0; i < sweeps.length; i += 2) {
    const pairPts: RawCvPoint[] = [...sweeps[i].points];
    if (i + 1 < sweeps.length) {
      const nextPts = sweeps[i + 1].points;
      for (let k = 0; k < nextPts.length; k += 1) {
        if (k === 0 && pairPts.length > 0 && Math.abs(pairPts[pairPts.length - 1].potentialV - nextPts[0].potentialV) <= 1e-9 && pairPts[pairPts.length - 1].currentA === nextPts[0].currentA) continue;
        pairPts.push(nextPts[k]);
      }
    }
    cycles.push(buildCycleFromPoints(cycles.length + 1, pairPts, overallSpan));
  }
  return cycles;
}

function finalizeCurve(
  meta: FileParseMeta,
  points: RawCvPoint[],
  headerScanRateMvPerS: number | null,
  opts: { ordinal?: number; total?: number; filenameRate?: number | null; labelHint?: string } = {},
): CvParsedCurve {
  const ordinal = opts.ordinal ?? 0;
  const total = opts.total ?? 1;
  const filenameRate = opts.filenameRate ?? null;
  const empiricalScanRateMvPerS = computeEmpiricalScanRateMvPerS(points);
  let nominalScanRateMvPerS: number | null = null;
  let scanRateSource: CvScanRateSource = 'missing';

  if (headerScanRateMvPerS !== null && headerScanRateMvPerS > 0) {
    nominalScanRateMvPerS = headerScanRateMvPerS;
    scanRateSource = 'header';
  } else if (total === 1 && filenameRate !== null && filenameRate > 0) {
    nominalScanRateMvPerS = filenameRate;
    scanRateSource = 'filename';
  } else if (empiricalScanRateMvPerS !== null && empiricalScanRateMvPerS > 0) {
    scanRateSource = 'empirical_dt';
  }

  const warnings: string[] = [];
  if (nominalScanRateMvPerS !== null && empiricalScanRateMvPerS !== null && nominalScanRateMvPerS > 0) {
    const relDiff = Math.abs(empiricalScanRateMvPerS - nominalScanRateMvPerS) / nominalScanRateMvPerS;
    if (relDiff > 0.1) {
      warnings.push(`scan_rate_mismatch: 标称扫速 ${Number(nominalScanRateMvPerS.toPrecision(4))} mV/s 与实测 |dE/dt| ${Number(empiricalScanRateMvPerS.toPrecision(4))} mV/s 偏差 ${(relDiff * 100).toFixed(1)}% (> 10%)`);
    }
  }

  // Always preserve raw unflipped file currents (`normalizedToIupac: false`).
  const cycles = segmentCycles(points);
  const curveId = computeExpectedCvCurveId(meta.sourcePath, ordinal);
  const contentSignature = total === 1 ? meta.fileHash : sha256Hex(`${meta.fileHash}#curve-${ordinal}`);
  const effectiveRate = nominalScanRateMvPerS ?? empiricalScanRateMvPerS;
  const stem = meta.fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');

  return {
    curveId,
    label: opts.labelHint ?? (effectiveRate !== null ? `${stem} (${Number(effectiveRate.toPrecision(4))} mV/s)` : stem),
    fileName: meta.fileName,
    sourcePath: meta.sourcePath,
    contentSignature,
    sourceFormat: meta.sourceFormat,
    nominalScanRateMvPerS,
    empiricalScanRateMvPerS,
    scanRateSource,
    detectedSignConvention: meta.detectedSignConvention,
    normalizedToIupac: false,
    cycles,
    activeMassMg: meta.activeMassMg,
    electrodeAreaCm2: meta.electrodeAreaCm2,
    warnings,
  };
}

const normalizeHeaderCell = (cell: string): string => cell.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ' ');

function findHeaderCol(headers: readonly string[], candidates: readonly string[]): number {
  const norm = headers.map(normalizeHeaderCell);
  for (const cand of candidates) { const idx = norm.indexOf(cand); if (idx !== -1) return idx; }
  return -1;
}

function isCurrentDensityOrSpecificHeader(header: string, unitHint = ''): boolean {
  const combined = `${header} ${unitHint}`.toLowerCase();
  if (/(?:current\s*density|电流密度|比电流)/.test(combined)) return true;
  const looksCurrentOrJ =
    /\b(?:current|i_total|itotal|density)\b/.test(combined) ||
    /^<?(?:i|j)>?(?:_[a-z0-9._-]+)?(?:\s*[/([]|$)/.test(header.trim().toLowerCase()) ||
    /(?:电流)/.test(combined);
  if (!looksCurrentOrJ) return false;
  return (
    /(?:\/|·|\.|\s|\()(?:cm\s*(?:\^?\s*-?2|²|⁻²)|mm\s*(?:\^?\s*-?2|²|⁻²)|m\s*(?:\^?\s*-?2|²|⁻²)|(?:m?g)\s*(?:\^?\s*-1|⁻¹))/.test(combined) ||
    /(?:ma|ua|µa|μa|na|(?<![a-zµμ])a)\s*\/\s*(?:cm2|cm\^2|cm²|mm2|mm²|m2|m\^2|m²|g\b|mg\b)/.test(combined)
  );
}

function throwCurrentDensityRejected(cols: readonly string[], fileName: string): never {
  throw new Error(
    `检测到电流密度或比电流列 (${cols.join(', ')}) 且缺少绝对电流列；请导出绝对电流 (A / mA / µA) 数据列或换算为绝对电流后导入: ${fileName}`,
  );
}

function parseBiologicHeaderScanRatesMvPerS(metaLines: readonly string[]): number[] {
  let rawNums: number[] = [];
  let inlineUnit: string | null = null;
  let units: string[] = [];
  for (const line of metaLines) {
    const trimmed = line.trim();
    if (/^dE\/dt\s+unit\b/i.test(trimmed)) {
      const rest = trimmed.replace(/^dE\/dt\s+unit\s*:?\s*/i, '').trim();
      if (rest) units = rest.split(/\s+/).filter(Boolean);
    } else if (/^dE\/dt\b/i.test(trimmed)) {
      const rest = trimmed.replace(/^dE\/dt\s*:?\s*/i, '').trim();
      if (!rest) continue;
      const inlineMatch = /^([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(mV\/s|V\/s|uV\/s|µV\/s|μV\/s|mV\.s-1|V\.s-1|uV\.s-1|µV\.s-1|μV\.s-1)$/i.exec(rest);
      if (inlineMatch) {
        const val = parseLocalizedNumber(inlineMatch[1]);
        if (Number.isFinite(val) && val > 0) { rawNums = [val]; inlineUnit = inlineMatch[2]; }
      } else {
        const parsed = rest.split(/\s+/).map((t) => parseLocalizedNumber(t)).filter((n) => Number.isFinite(n) && n > 0);
        if (parsed.length > 0) rawNums = parsed;
      }
    }
  }
  return rawNums.map((val, idx) => convertRateToMvPerS(val, inlineUnit ?? units[idx] ?? units[0] ?? 'mV/s')).filter((v): v is number => v !== null && v > 0);
}

function parseHeaderMassAndArea(metaLines: readonly string[]): { activeMassMg: number | null; electrodeAreaCm2: number | null } {
  let activeMassMg: number | null = null;
  let electrodeAreaCm2: number | null = null;
  for (const line of metaLines) {
    if (activeMassMg === null) {
      const m = /(?:Mass of active material|Characteristic mass|Active mass|活性物质质量|活性质量)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(mg|g|ug|µg|μg)?/i.exec(line);
      if (m) {
        const v = parseLocalizedNumber(m[1]);
        if (Number.isFinite(v) && v > 0) {
          const u = (m[2] ?? 'mg').toLowerCase();
          activeMassMg = u === 'g' ? v * 1000 : u === 'ug' || u === 'µg' || u === 'μg' ? v * 1e-3 : v;
        }
      }
    }
    if (electrodeAreaCm2 === null) {
      const m = /(?:Electrode surface area|Area|电极面积)\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(cm²|cm2|mm²|mm2|m²|m2)?/i.exec(line);
      if (m) {
        const v = parseLocalizedNumber(m[1]);
        if (Number.isFinite(v) && v > 0) {
          const u = (m[2] ?? 'cm2').toLowerCase();
          electrodeAreaCm2 = u.startsWith('mm') ? v * 1e-2 : u.startsWith('m2') || u.startsWith('m²') ? v * 1e4 : v;
        }
      }
    }
  }
  return { activeMassMg, electrodeAreaCm2 };
}

function parseBiologicMptCv(fileName: string, sourcePath: string, fileHash: string, rawLines: readonly string[]): CvParsedCurve[] {
  let headerLineCount: number | null = null;
  for (let i = 1; i < Math.min(rawLines.length, 20); i += 1) {
    const m = /^Nb header lines\s*:\s*(\d+)/i.exec(rawLines[i].trim());
    if (m) { headerLineCount = Number(m[1]); break; }
  }
  let headerIdx = -1;
  if (headerLineCount !== null && headerLineCount >= 2 && headerLineCount - 1 < rawLines.length) {
    headerIdx = headerLineCount - 1;
    while (headerIdx < rawLines.length && rawLines[headerIdx].trim() === '') headerIdx += 1;
  } else {
    headerIdx = rawLines.findIndex((l) => /(?:ewe\/|ecell\/)/i.test(l) && /(?:<i>|i\/|j\/)/i.test(l));
  }
  if (headerIdx < 0 || headerIdx >= rawLines.length) throw new Error(`BioLogic .mpt 缺少有效数据表头行: ${fileName}`);

  const headerRow = rawLines[headerIdx];
  if (/freq\/hz/i.test(headerRow) && !/(?:<i|i\/)/i.test(headerRow)) {
    throw new Error(`该 BioLogic .mpt 为交流阻抗谱 (EIS)，请切换至阻抗工作台导入: ${fileName}`);
  }
  const delim: '\t' | ' ' = headerRow.includes('\t') ? '\t' : ' ';
  const splitRow = (line: string) => splitDelimitedLine(line, delim);
  const headers = splitRow(headerRow);

  let eCol = findHeaderCol(headers, ['ewe/v', 'ecell/v', '<ewe>/v', 'ewe-ece/v']);
  let eScale = 1;
  if (eCol === -1) { eCol = findHeaderCol(headers, ['ewe/mv', 'ecell/mv', '<ewe>/mv']); eScale = 1e-3; }
  if (eCol === -1) throw new Error(`BioLogic .mpt 未找到电位列 (Ewe/V 或 Ecell/V): ${fileName}`);

  const curCandidates: Array<[readonly string[], number]> = [
    [['<i>/ma', '<i/ma>', '<i >/ma', 'i/ma'], 1e-3],
    [['<i>/a', '<i/a>', 'i/a'], 1],
    [['<i>/ua', '<i/ua>', '<i>/µa', '<i/µa>', '<i>/μa', '<i/μa>', 'i/ua', 'i/µa', 'i/μa'], 1e-6],
    [['<i>/na', '<i/na>', 'i/na'], 1e-9],
  ];
  let iCol = -1;
  let iScale = 1;
  for (const [names, sc] of curCandidates) { const found = findHeaderCol(headers, names); if (found !== -1) { iCol = found; iScale = sc; break; } }
  if (iCol === -1) {
    const densityHeaders = headers.filter((h) => isCurrentDensityOrSpecificHeader(h));
    if (densityHeaders.length > 0) throwCurrentDensityRejected(densityHeaders, fileName);
    throw new Error(`BioLogic .mpt 未找到电流列 (<I>/mA 或 I/mA): ${fileName}`);
  }

  let tCol = findHeaderCol(headers, ['time/s']);
  let tScale = 1;
  if (tCol === -1) { tCol = findHeaderCol(headers, ['time/ms']); tScale = 1e-3; }
  if (tCol === -1) { tCol = findHeaderCol(headers, ['time/min']); tScale = 60; }

  const cycCol = findHeaderCol(headers, ['cycle number', 'cycle_number']);
  const halfCycCol = cycCol === -1 ? findHeaderCol(headers, ['half cycle', 'half_cycle']) : -1;
  const nsCol = findHeaderCol(headers, ['ns']);

  const metaLines = rawLines.slice(0, headerIdx);
  const headerScanRates = parseBiologicHeaderScanRatesMvPerS(metaLines);
  const { activeMassMg, electrodeAreaCm2 } = parseHeaderMassAndArea(metaLines);
  const meta: FileParseMeta = {
    fileName, sourcePath, fileHash, sourceFormat: 'biologic_mpt',
    activeMassMg, electrodeAreaCm2, detectedSignConvention: detectExplicitHeaderSignConvention(metaLines),
  };

  const points: RawCvPoint[] = [];
  for (let r = headerIdx + 1; r < rawLines.length; r += 1) {
    const line = rawLines[r];
    if (!line || !line.trim()) continue;
    const cells = splitRow(line);
    const eVal = parseLocalizedNumber(cells[eCol]);
    const iVal = parseLocalizedNumber(cells[iCol]);
    if (!Number.isFinite(eVal) || !Number.isFinite(iVal)) continue;
    const tRaw = tCol !== -1 ? parseLocalizedNumber(cells[tCol]) : Number.NaN;
    const cycRaw = cycCol !== -1 ? parseLocalizedNumber(cells[cycCol]) : halfCycCol !== -1 ? parseLocalizedNumber(cells[halfCycCol]) : Number.NaN;
    const nsRaw = nsCol !== -1 ? parseLocalizedNumber(cells[nsCol]) : Number.NaN;
    points.push(rawPt(
      eVal * eScale, iVal * iScale,
      Number.isFinite(tRaw) ? tRaw * tScale : null,
      Number.isFinite(cycRaw) ? (halfCycCol !== -1 ? Math.floor(cycRaw / 2) + 1 : Math.round(cycRaw)) : null,
      Number.isFinite(nsRaw) ? Math.round(nsRaw) : null,
    ));
  }
  if (points.length < 4) throw new Error(`BioLogic .mpt 未解析到足够的 CV 数据点 (< 4): ${fileName}`);

  if (nsCol !== -1) {
    const nsBlocks: Array<{ ns: number; pts: RawCvPoint[]; hdrRate: number | null; rateMvS: number | null }> = [];
    for (const pt of points) {
      const ns = pt.segmentHint ?? 0;
      if (nsBlocks.length === 0 || nsBlocks[nsBlocks.length - 1].ns !== ns) {
        const hdrRate = ns >= 0 && ns < headerScanRates.length ? headerScanRates[ns] : headerScanRates.length === 1 ? headerScanRates[0] : null;
        nsBlocks.push({ ns, pts: [pt], hdrRate, rateMvS: null });
      } else nsBlocks[nsBlocks.length - 1].pts.push(pt);
    }
    for (const blk of nsBlocks) blk.rateMvS = blk.hdrRate ?? computeEmpiricalScanRateMvPerS(blk.pts);

    const mergedGroups: Array<{ pts: RawCvPoint[]; headerRate: number | null }> = [];
    for (const blk of nsBlocks) {
      if (blk.pts.length < 2) continue;
      const prev = mergedGroups[mergedGroups.length - 1];
      const prevRate = prev ? prev.headerRate ?? computeEmpiricalScanRateMvPerS(prev.pts) : null;
      const sameRate = prev !== undefined && (prevRate === null || blk.rateMvS === null || Math.abs(blk.rateMvS - prevRate) / Math.max(blk.rateMvS, prevRate) <= 0.06);
      if (sameRate) {
        appendItems(prev.pts, blk.pts);
        if (prev.headerRate === null && blk.hdrRate !== null) prev.headerRate = blk.hdrRate;
      } else mergedGroups.push({ pts: [...blk.pts], headerRate: blk.hdrRate });
    }
    const validGroups = mergedGroups.filter((g) => g.pts.length >= 4);
    if (validGroups.length > 1) {
      return validGroups.map((g, idx) => finalizeCurve(meta, g.pts, g.headerRate, { ordinal: idx, total: validGroups.length }));
    }
  }
  return [finalizeCurve(meta, points, headerScanRates[0] ?? null, { filenameRate: extractScanRateMvPerSFromName(fileName) })];
}

const isChiCvText = (lines: readonly string[]): boolean => {
  const head = lines
    .slice(0, 35)
    .filter((line) => !/^\s*(?:note|remark|comment|备注|说明)\s*[:=]/i.test(line))
    .join('\n');
  const hasChiTableHeader = lines
    .slice(0, 80)
    .some((l) => /^"?Potential\s*\/\s*m?V\b/i.test(l.trim()) && /\bCurrent\b/i.test(l.trim()));
  return (
    hasChiTableHeader &&
    (/(?:Cyclic Voltammetry|Linear Sweep Voltammetry)/i.test(head) ||
      /Scan Rate\s*(?:\(\s*(?:(?:m|u|µ|μ)?V\/s)\s*\))?\s*=/i.test(head))
  );
};

function parseChiCvText(fileName: string, sourcePath: string, fileHash: string, rawLines: readonly string[]): CvParsedCurve[] {
  let headerRateMvPerS: number | null = null;
  let dataHeaderIdx = -1;
  for (let i = 0; i < Math.min(rawLines.length, 80); i += 1) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) continue;
    const mRate = /^Scan Rate(?:\s*\(\s*(mV\/s|uV\/s|µV\/s|μV\/s|V\/s)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)/i.exec(trimmed);
    if (mRate) {
      const scale = resolveScanRateUnitScaleToMvPerS(mRate[1] ?? 'V/s', 1000);
      const val = parseLocalizedNumber(mRate[2]);
      if (scale !== null && Number.isFinite(val) && val > 0) headerRateMvPerS = val * scale;
    }
    if (/^"?Potential\s*\/\s*m?V\b/i.test(trimmed) && /\bCurrent\b/i.test(trimmed)) {
      dataHeaderIdx = i;
      break;
    }
  }
  if (dataHeaderIdx === -1) throw new Error(`CHI 文本未找到 Potential/V, Current/A 数据表头: ${fileName}`);

  const headerLine = rawLines[dataHeaderIdx];
  const delimiter = detectCsvDelimiter(headerLine);
  const rawHeaders = splitDelimitedLine(headerLine, delimiter);
  if (rawHeaders.some((c) => isCyclingOrPulseStepHeader(c))) {
    throw new Error(
      `检测到充放电/脉冲工步表头 (${rawHeaders.filter((c) => isCyclingOrPulseStepHeader(c)).join(', ')})，非循环伏安曲线: ${fileName}`,
    );
  }
  const headers = rawHeaders.map(normalizeHeaderCell);

  const eCol = headers.findIndex((h) => h.startsWith('potential'));
  const eScale = eCol >= 0 && headers[eCol].includes('/mv') ? 1e-3 : 1;
  const iCol = headers.findIndex((h) => h.startsWith('current') && !isCurrentDensityOrSpecificHeader(h));
  if (iCol === -1) {
    const densityCols = rawHeaders.filter((h) => isCurrentDensityOrSpecificHeader(h));
    if (densityCols.length > 0) throwCurrentDensityRejected(densityCols, fileName);
    throw new Error(`CHI 文本未找到绝对电流列 (Current/A|mA|uA): ${fileName}`);
  }
  const iScale = classifyCurrentScale(rawHeaders[iCol]) ?? 1;
  const tCol = headers.findIndex((h) => h.startsWith('time'));
  const tScale = tCol >= 0 ? detectCvTimeScale(rawHeaders[tCol]) : 1;

  const metaLines = rawLines.slice(0, dataHeaderIdx);
  const { activeMassMg, electrodeAreaCm2 } = parseHeaderMassAndArea(metaLines);
  const parseNum = (raw: string | undefined): number => {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return Number.NaN;
    return delimiter === ',' ? Number(trimmed) : parseLocalizedNumber(trimmed);
  };
  const toRebasedTimeS = createWallClockSecondParser(tScale);

  const points: RawCvPoint[] = [];
  for (let r = dataHeaderIdx + 1; r < rawLines.length; r += 1) {
    const line = rawLines[r];
    if (!line || !line.trim()) continue;
    const cells = splitDelimitedLine(line, delimiter);
    const eVal = parseNum(cells[eCol]);
    const iVal = parseNum(cells[iCol]);
    if (!Number.isFinite(eVal) || !Number.isFinite(iVal)) continue;
    const tVal = tCol >= 0 ? parseNum(cells[tCol]) : Number.NaN;
    points.push(rawPt(eVal * eScale, iVal * iScale, Number.isFinite(tVal) ? toRebasedTimeS(cells[tCol], tVal) : null));
  }
  if (points.length < 4) throw new Error(`CHI CV 文件有效采样点不足 (< 4): ${fileName}`);

  return [finalizeCurve(
    { fileName, sourcePath, fileHash, sourceFormat: 'chi_txt', activeMassMg, electrodeAreaCm2, detectedSignConvention: detectExplicitHeaderSignConvention(metaLines) },
    points, headerRateMvPerS, { filenameRate: extractScanRateMvPerSFromName(fileName) },
  )];
}

function isCyclingOrPulseStepHeader(cell: string): boolean {
  const norm = normalizeHeaderCell(cell);
  return (
    /\b(?:step_type|steptype|step\s+type|step_index|stepindex|step\s+index|step_id|stepid|step\s+id|step_no|stepno|step\s+no|step_time|steptime|step\s+time)\b/.test(norm) ||
    /\b(?:charge_cap(?:acity)?|discharge_cap(?:acity)?|chg_cap(?:acity)?|dchg_cap(?:acity)?|charge\s+capacity|discharge\s+capacity|specific\s+capacity|areal\s+capacity)\b/.test(norm) ||
    /(?:工步类型|工步序号|工步号|工步时间|步次|充电容量|放电容量|比容量|库伦效率)/.test(norm)
  );
}

function hasExplicitCvMarker(metaLines: readonly string[], _headers: readonly string[]): boolean {
  const cleanMeta = metaLines
    .filter((line) => !/^\s*(?:note|remark|comment|备注|说明)\s*[:=]/i.test(line))
    .join('\n');
  return /(?:\bcyclic\s+voltammetry\b|\blinear\s+sweep\s+voltammetry\b|循环伏安)/i.test(cleanMeta);
}

function detectCvTimeScale(header: string, unitHint = ''): number {
  const h = `${header} ${unitHint}`.toLowerCase();
  if (/(?:\/|\(|\[|\s|_|-|^)(?:us|µs|μs|微秒)(?:\)|\]|\s|_|-|$)/.test(h)) return 1e-6;
  if (/(?:\/|\(|\[|\s|_|-|^)(?:ms|毫秒)(?:\)|\]|\s|_|-|$)/.test(h)) return 1e-3;
  if (/(?:\/|\(|\[|\s|_|-|^)(?:min|mins|minute|minutes|分钟|分)(?:\)|\]|\s|_|-|$)/.test(h)) return 60;
  if (/(?:\/|\(|\[|\s|_|-|^)(?:h|hr|hrs|hour|hours|小时)(?:\)|\]|\s|_|-|$)/.test(h)) return 3600;
  return 1;
}

function classifyPotentialScale(header: string, unitHint = ''): number | null {
  const h = `${header} ${unitHint}`.toLowerCase();
  const hTrim = header.trim().toLowerCase();
  if (
    !(
      /(?:^|[^a-z0-9])(?:potential|voltage|ewe|ecell)(?:$|[^a-z0-9])/.test(h) ||
      /^(?:e|v)(?:\s*[/([_-]|$)/.test(hTrim) ||
      /(?:电位|电压)/.test(h)
    )
  ) {
    return null;
  }
  if (/(?:\/|\(|\[|\s|_|-|^)(?:uv|µv|μv|微伏)(?:\)|\]|\s|_|-|$)/.test(h)) return 1e-6;
  return /(?:\/|\(|\[|\s|_|-|^)(?:mv|毫伏)(?:\)|\]|\s|_|-|$)/.test(h) ? 1e-3 : 1;
}

function classifyCurrentScale(header: string, unitHint = ''): number | null {
  if (isCurrentDensityOrSpecificHeader(header, unitHint)) return null;
  const h = `${header} ${unitHint}`.toLowerCase();
  const hTrim = header.trim().toLowerCase();
  if (
    !(
      /(?:^|[^a-z0-9])(?:current|i_total|itotal)(?:$|[^a-z0-9])/.test(h) ||
      /^<?i>?(?:_[a-z0-9._-]+)?(?:\s*[/([_-]|$)/.test(hTrim) ||
      /(?:电流)/.test(h)
    )
  ) {
    return null;
  }
  if (/(?:\/|\(|\[|\s|_|-|^)(?:ma|毫安)(?:\)|\]|\s|_|-|$)/.test(h)) return 1e-3;
  if (/(?:\/|\(|\[|\s|_|-|^)(?:ua|µa|μa|微安)(?:\)|\]|\s|_|-|$)/.test(h)) return 1e-6;
  return /(?:\/|\(|\[|\s|_|-|^)(?:na|纳安)(?:\)|\]|\s|_|-|$)/.test(h) ? 1e-9 : 1;
}

function parseGenericTabularCv(fileName: string, sourcePath: string, fileHash: string, rawLines: readonly string[]): CvParsedCurve[] {
  let headerIdx = -1;
  let delimiter: '\t' | ';' | ',' | ' ' = ',';
  let sawCyclingStepHeader = false;
  for (let i = 0; i < Math.min(rawLines.length, 60); i += 1) {
    const trimmed = rawLines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const candDelim = detectCsvDelimiter(trimmed);
    const cells = splitDelimitedLine(trimmed, candDelim);
    if (cells.length >= 2 && cells.some(isCyclingOrPulseStepHeader)) sawCyclingStepHeader = true;
    if (
      cells.length >= 2 &&
      cells.some((c) => classifyPotentialScale(c) !== null) &&
      cells.some((c) => classifyCurrentScale(c) !== null || isCurrentDensityOrSpecificHeader(c))
    ) {
      headerIdx = i; delimiter = candDelim; break;
    }
  }
  if (headerIdx === -1) {
    if (sawCyclingStepHeader) throw new Error(`${CYCLING_STEP_TABLE_UNSUPPORTED_MESSAGE}: ${sourcePath}`);
    throw new Error(`未能识别 CV 数据列 (需包含 Potential/V 与 Current/mA|A|uA 列): ${sourcePath}`);
  }

  const headers = splitDelimitedLine(rawLines[headerIdx], delimiter);
  const metaLines = rawLines.slice(0, headerIdx);
  if (headers.some(isCyclingOrPulseStepHeader) && !hasExplicitCvMarker(metaLines, headers)) {
    throw new Error(`${CYCLING_STEP_TABLE_UNSUPPORTED_MESSAGE}: ${sourcePath}`);
  }
  const { activeMassMg, electrodeAreaCm2 } = parseHeaderMassAndArea(metaLines);
  const meta: FileParseMeta = {
    fileName, sourcePath, fileHash, sourceFormat: 'tabular',
    activeMassMg, electrodeAreaCm2, detectedSignConvention: detectExplicitHeaderSignConvention(metaLines),
  };

  let dataStartIdx = headerIdx + 1;
  let unitRow: string[] = [];
  while (dataStartIdx < rawLines.length && rawLines[dataStartIdx].trim() === '') dataStartIdx += 1;
  if (dataStartIdx < rawLines.length) {
    const peek = splitDelimitedLine(rawLines[dataStartIdx], delimiter);
    if (peek.every((c) => c === '' || Number.isNaN(Number(normalizeDecimalToken(c))))) { unitRow = peek; dataStartIdx += 1; }
  }

  const parseNum = (raw: string | undefined): number => {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return Number.NaN;
    return delimiter === ',' ? Number(trimmed) : parseLocalizedNumber(trimmed);
  };
  const potCols: Array<{ col: number; scale: number; rawHeader: string }> = [];
  const curCols: Array<{ col: number; scale: number; rawHeader: string }> = [];
  const densityColNames: string[] = [];
  let timeCol = -1; let timeScale = 1; let cycleCol = -1; let scanRateCol = -1; let scanRateColScale = 1;

  headers.forEach((h, idx) => {
    const unitHint = unitRow[idx] ?? '';
    const combined = `${h} ${unitHint}`;
    const normH = normalizeHeaderCell(combined);
    if (scanRateCol === -1 && (/\b(?:scan\s*rate|scan_rate|scanrate|de\/dt)\b/.test(normH) || normH.includes('扫速'))) {
      scanRateCol = idx;
      scanRateColScale = resolveScanRateUnitScaleToMvPerS(combined, 1) ?? 1;
    } else if (cycleCol === -1 && (/\b(?:cycle|cyc)\b/.test(normH) || /(?:循环|圈数)/.test(normH))) cycleCol = idx;
    else if (
      timeCol === -1 &&
      (
        /(?:^|[^a-z0-9])(?:time|total_time|test_time|elapsed_time|t_s)(?:$|[^a-z0-9])/.test(normH) ||
        /^t(?:\s*[/([_-]|$)/.test(h.trim().toLowerCase()) ||
        normH.includes('时间')
      )
    ) {
      timeCol = idx;
      timeScale = detectCvTimeScale(h, unitHint);
    } else if (classifyPotentialScale(h, unitHint) !== null) {
      potCols.push({ col: idx, scale: classifyPotentialScale(h, unitHint) as number, rawHeader: h });
    } else if (isCurrentDensityOrSpecificHeader(h, unitHint)) {
      densityColNames.push(unitHint ? `${h} (${unitHint})` : h);
    } else if (classifyCurrentScale(h, unitHint) !== null) {
      curCols.push({ col: idx, scale: classifyCurrentScale(h, unitHint) as number, rawHeader: h });
    }
  });

  if (curCols.length === 0 && densityColNames.length > 0) {
    throwCurrentDensityRejected(densityColNames, fileName);
  }
  if (potCols.length === 0 || curCols.length === 0) throw new Error(`表格缺少有效电位或电流列: ${fileName}`);

  const readTablePoints = (pCol: number, pScale: number, cCol: number, cScale: number): RawCvPoint[] => {
    const pts: RawCvPoint[] = [];
    const toRebasedTimeS = createWallClockSecondParser(timeScale);
    for (let r = dataStartIdx; r < rawLines.length; r += 1) {
      const line = rawLines[r];
      if (!line || !line.trim()) continue;
      const cells = splitDelimitedLine(line, delimiter);
      const eVal = parseNum(cells[pCol]);
      const iVal = parseNum(cells[cCol]);
      if (!Number.isFinite(eVal) || !Number.isFinite(iVal)) continue;
      const tVal = timeCol !== -1 ? parseNum(cells[timeCol]) : Number.NaN;
      const cycVal = cycleCol !== -1 ? parseNum(cells[cycleCol]) : Number.NaN;
      const srVal = scanRateCol !== -1 ? parseNum(cells[scanRateCol]) : Number.NaN;
      pts.push(rawPt(
        eVal * pScale, iVal * cScale,
        Number.isFinite(tVal) ? toRebasedTimeS(cells[timeCol], tVal) : null,
        Number.isFinite(cycVal) ? Math.round(cycVal) : null,
        null,
        Number.isFinite(srVal) && srVal > 0 ? srVal * scanRateColScale : null,
      ));
    }
    return pts;
  };

  if (curCols.length >= 2 && scanRateCol === -1) {
    const curvesOut: CvParsedCurve[] = [];
    curCols.forEach((cSpec, k) => {
      const pSpec = potCols.length === curCols.length ? potCols[k] : potCols[0];
      const rateFromCol = extractScanRateMvPerSFromName(cSpec.rawHeader) ?? extractScanRateMvPerSFromName(pSpec.rawHeader);
      const pts = readTablePoints(pSpec.col, pSpec.scale, cSpec.col, cSpec.scale);
      if (pts.length >= 4) curvesOut.push(finalizeCurve(meta, pts, rateFromCol, { ordinal: k, total: curCols.length, labelHint: cSpec.rawHeader.trim() || undefined }));
    });
    if (curvesOut.length === 0) throw new Error(`多列 CV 表格未解析到有效曲线数据: ${fileName}`);
    return curvesOut;
  }

  const allPoints = readTablePoints(potCols[0].col, potCols[0].scale, curCols[0].col, curCols[0].scale);
  if (allPoints.length < 4) throw new Error(`表格文件有效采样点不足 (< 4): ${fileName}`);

  if (scanRateCol !== -1) {
    const rateGroups: Array<{ rate: number; pts: RawCvPoint[] }> = [];
    for (const pt of allPoints) {
      if (pt.scanRateHintMvPerS === null) continue;
      const existing = rateGroups.find((g) => Math.abs(g.rate - pt.scanRateHintMvPerS!) / Math.max(g.rate, pt.scanRateHintMvPerS!) <= 1e-3);
      if (existing) existing.pts.push(pt);
      else rateGroups.push({ rate: pt.scanRateHintMvPerS, pts: [pt] });
    }
    const validRateGroups = rateGroups.filter((g) => g.pts.length >= 4);
    if (validRateGroups.length >= 1) {
      return validRateGroups.map((g, idx) => finalizeCurve(meta, g.pts, g.rate, {
        ordinal: idx, total: validRateGroups.length,
        filenameRate: validRateGroups.length === 1 ? extractScanRateMvPerSFromName(fileName) : null,
      }));
    }
  }

  const headerRateFromMeta = metaLines
    .map((line) => {
      const m = /(?:Scan\s*Rate|dE\/dt|扫速)\s*(?:\(\s*(mV\/s|uV\/s|µV\/s|μV\/s|V\/s)\s*\))?\s*[:=]\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(mV\/s|uV\/s|µV\/s|μV\/s|V\/s)?/i.exec(line);
      if (!m) return null;
      const scale = resolveScanRateUnitScaleToMvPerS(m[1] ?? m[3] ?? 'mV/s', 1);
      const val = parseLocalizedNumber(m[2]);
      return scale !== null && Number.isFinite(val) && val > 0 ? val * scale : null;
    })
    .find((v): v is number => v !== null && v > 0) ?? null;

  return [finalizeCurve(meta, allPoints, headerRateFromMeta, { filenameRate: extractScanRateMvPerSFromName(fileName) ?? extractScanRateMvPerSFromName(curCols[0].rawHeader) })];
}

export function parseCvFileBytes(fileName: string, bytes: Uint8Array): CvParsedCurve[] {
  const sourcePath = normalizeCvSourcePath(fileName);
  const baseName = extractCvBaseName(sourcePath);
  if (/\.bin$/i.test(baseName)) throw new Error(CHI_BIN_CV_UNSUPPORTED_MESSAGE);
  if (bytes.byteLength === 0) throw new Error(`CV 文件为空 (0 字节): ${sourcePath}`);
  if (hasBinaryNullBytes(bytes)) throw new Error(CHI_BIN_CV_UNSUPPORTED_MESSAGE);

  const fileHash = sha256Hex(bytes);
  const decoded = decodeCvText(bytes);
  const physicalLines = decoded.split(/\r\n|\n|\r/);
  const firstNonEmpty = physicalLines.find((l) => l.trim() !== '')?.replace(/^\uFEFF/, '').trim() ?? '';

  if (isBiologicMptBytes(bytes) || firstNonEmpty.startsWith('EC-Lab ASCII FILE')) {
    return parseBiologicMptCv(baseName, sourcePath, fileHash, physicalLines);
  }
  const logicalLines = splitLogicalCsvLines(decoded);
  const tableLines = logicalLines.length < 2 && physicalLines.length >= 4 ? physicalLines : logicalLines;
  if (isChiCvText(tableLines)) return parseChiCvText(baseName, sourcePath, fileHash, tableLines);
  return parseGenericTabularCv(baseName, sourcePath, fileHash, tableLines);
}
