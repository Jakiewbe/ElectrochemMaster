import {
  FARADAY_C_PER_MOL, GAS_CONSTANT_J_PER_MOL_K, areaToCm2, areaToSquareMeters,
  celsiusToKelvin, concentrationToMolPerM3, diffusivityM2sToCm2s,
} from '../eisDerived';
import { linearRegression, median } from '../math/statistics';
import {
  DEFAULT_CV_SUITE_CONFIG, DUNN_CONTRIBUTION_LABEL, RANDLES_SEVCIK_COEFF, REVERSIBLE_DELTA_EP_FACTOR,
  type CvBValueSuiteResult, type CvBaselineMode, type CvCurveAnalysisEntry, type CvCycleData,
  type CvDetectedSignConvention, type CvDunnDeconvolutionResult, type CvDunnGridPoint, type CvParsedCurve,
  type CvPeakFitDetail, type CvPowerLawBranchResult, type CvPowerLawPoint, type CvQcStatus,
  type CvRandlesSevcikBranchResult, type CvRandlesSevcikPoint, type CvRandlesSevcikSuiteResult,
  type CvSignConventionMode, type CvSuiteAnalysisInput, type CvSuiteAnalysisResult, type CvSuiteConfig,
} from './types';

/** Exact two-sided 95% Student-t critical values t_{0.975, dof} for dof = 1..30. */
const STUDENT_T_975_TABLE = [
  'NaN,12.706204736432095,4.302652729911275,3.182446305284263,2.7764451051977987,2.5705818366147395',
  '2.4469118511449692,2.3646242515927844,2.306004135204166,2.2621571628540993,2.2281388519649385',
  '2.200985160082949,2.1788128296634177,2.1603686564610127,2.1447866879169273,2.131449545559323',
  '2.1199052992210112,2.1098155778331806,2.10092204024096,2.093024054408263,2.0859634472658364',
  '2.079613844727662,2.0738730679040147,2.0686576104190406,2.0638985616280105,2.059538552753294',
  '2.055529438642871,2.0518305164802833,2.048407141795244,2.045229642132703,2.0422724563012373',
].join(',').split(',').map(Number);

const Z_975 = 1.959963984540054;
const MIN_SCAN_RATE_TIER_REL_DIFF = 0.02;
const MIN_REGRESSION_DECADE_SPAN = 0.3;

export function studentT975(dof: number): number {
  if (!Number.isFinite(dof)) return Z_975;
  const nu = Math.trunc(dof);
  if (nu < 1) return Number.NaN;
  if (nu < STUDENT_T_975_TABLE.length) return STUDENT_T_975_TABLE[nu];
  const z = Z_975;
  const z2 = z * z;
  const z3 = z2 * z;
  const z5 = z3 * z2;
  const z7 = z5 * z2;
  const z9 = z7 * z2;
  return z + (z3 + z) / (4 * nu) + (5 * z5 + 16 * z3 + 3 * z) / (96 * nu * nu) +
    (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / (384 * nu ** 3) +
    (79 * z9 + 776 * z7 + 1482 * z5 - 1920 * z3 - 945 * z) / (92160 * nu ** 4);
}

const mergeQc = (a: CvQcStatus, b: CvQcStatus): CvQcStatus =>
  a === 'rejected' || b === 'rejected' ? 'rejected' : a === 'review' || b === 'review' ? 'review' : 'pass';

const combineBranchSuiteQc = (a: CvQcStatus, b: CvQcStatus): CvQcStatus =>
  a === 'rejected' && b === 'rejected' ? 'rejected' : a === 'review' || b === 'review' ? 'review' : 'pass';

function maxOfArray(values: readonly number[]): number | null {
  let best = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < values.length; i += 1) {
    if (Number.isFinite(values[i]) && values[i] > best) best = values[i];
  }
  return Number.isFinite(best) ? best : null;
}

/**
 * Group scan rates within 2% relative difference (`MIN_SCAN_RATE_TIER_REL_DIFF = 0.02`)
 * as the same nominal scan-rate tier so near-coincident replicates cannot masquerade as independent tiers.
 */
function uniqueSortedScanRates(ratesMvPerS: readonly number[]): number[] {
  const valid = ratesMvPerS.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  const out: number[] = [];
  for (let i = 0; i < valid.length; i += 1) {
    const v = valid[i];
    if (
      out.length === 0 ||
      Math.abs(v - out[out.length - 1]) / Math.max(v, out[out.length - 1]) > MIN_SCAN_RATE_TIER_REL_DIFF
    ) {
      out.push(v);
    }
  }
  return out;
}

const countDistinctScanRates = (ratesMvPerS: readonly number[]): number =>
  uniqueSortedScanRates(ratesMvPerS).length;

const computeDecadeSpan = (ratesMvPerS: readonly number[]): number => {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < ratesMvPerS.length; i += 1) {
    const v = ratesMvPerS[i];
    if (Number.isFinite(v) && v > 0) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? Math.log10(hi / lo) : 0;
};

export function resolveCurveSignMultiplier(
  curve: Pick<CvParsedCurve, 'detectedSignConvention' | 'normalizedToIupac'>,
  globalMode: CvSignConventionMode,
  perCurveOverride?: CvSignConventionMode,
): { signMultiplier: 1 | -1; effectiveSignConvention: CvDetectedSignConvention } {
  const effectiveSignConvention: CvDetectedSignConvention =
    perCurveOverride && perCurveOverride !== 'auto'
      ? perCurveOverride
      : globalMode !== 'auto'
        ? globalMode
        : curve.detectedSignConvention;
  const desired: 1 | -1 = effectiveSignConvention === 'polarographic_cathodic_pos' ? -1 : 1;
  const stored: 1 | -1 =
    curve.normalizedToIupac && curve.detectedSignConvention === 'polarographic_cathodic_pos' ? -1 : 1;
  return { signMultiplier: desired * stored === -1 ? -1 : 1, effectiveSignConvention };
}

function selectTargetCycleWithMeta(
  cycles: readonly CvCycleData[],
  mode: CvSuiteConfig['targetCycleMode'],
  customCycleNumber: number,
  perCurveCycle?: number | null,
): { cycle: CvCycleData | null; fallbackWarning: string | null } {
  if (cycles.length === 0) return { cycle: null, fallbackWarning: null };
  if (perCurveCycle !== null && perCurveCycle !== undefined && Number.isInteger(perCurveCycle)) {
    const exact = cycles.find((c) => c.cycleNumber === perCurveCycle);
    if (exact) return { cycle: exact, fallbackWarning: null };
    const fallback = cycles[Math.max(0, Math.min(cycles.length - 1, Math.trunc(perCurveCycle) - 1))];
    return {
      cycle: fallback,
      fallbackWarning: `cycle_fallback: 指定单曲线圈号 #${perCurveCycle} 不存在，已回退使用圈号 #${fallback.cycleNumber}。`,
    };
  }
  if (mode === 'cycle_1') {
    return { cycle: cycles[0], fallbackWarning: null };
  }
  if (mode === 'custom') {
    const exact = cycles.find((c) => c.cycleNumber === customCycleNumber);
    if (exact) return { cycle: exact, fallbackWarning: null };
    const fallback = cycles[Math.max(0, Math.min(cycles.length - 1, Math.trunc(customCycleNumber) - 1))];
    return {
      cycle: fallback,
      fallbackWarning: `cycle_fallback: 目标圈号 #${customCycleNumber} 不存在，已回退使用圈号 #${fallback.cycleNumber}。`,
    };
  }
  for (let i = cycles.length - 1; i >= 0; i -= 1) {
    if (cycles[i].isComplete) return { cycle: cycles[i], fallbackWarning: null };
  }
  for (let i = cycles.length - 1; i >= 0; i -= 1) {
    if (cycles[i].anodic.potentialV.length >= 2 && cycles[i].cathodic.potentialV.length >= 2) {
      return {
        cycle: cycles[i],
        fallbackWarning: `cycle_fallback: 未找到完整闭合 CV 循环，已回退使用非完整双向扫描圈 #${cycles[i].cycleNumber}。`,
      };
    }
  }
  return {
    cycle: cycles[0],
    fallbackWarning: `cycle_fallback: 未找到完整双向 CV 循环，已回退使用首段扫描圈 #${cycles[0].cycleNumber}。`,
  };
}

function buildMonotoneAscendingProfile(
  potentials: readonly number[],
  currents: readonly number[],
): { potentialV: number[]; currentA: number[] } {
  const n = Math.min(potentials.length, currents.length);
  const pairs: Array<{ e: number; i: number }> = [];
  for (let k = 0; k < n; k += 1) {
    if (Number.isFinite(potentials[k]) && Number.isFinite(currents[k])) {
      pairs.push({ e: potentials[k], i: currents[k] });
    }
  }
  if (pairs.length === 0) return { potentialV: [], currentA: [] };
  pairs.sort((a, b) => a.e - b.e);
  const outE: number[] = [];
  const outI: number[] = [];
  for (let idx = 0; idx < pairs.length; ) {
    let eSum = pairs[idx].e;
    let iSum = pairs[idx].i;
    let count = 1;
    while (idx + count < pairs.length && Math.abs(pairs[idx + count].e - pairs[idx].e) <= 1e-8) {
      eSum += pairs[idx + count].e;
      iSum += pairs[idx + count].i;
      count += 1;
    }
    outE.push(eSum / count);
    outI.push(iSum / count);
    idx += count;
  }
  return { potentialV: outE, currentA: outI };
}

function interpolateMonotone(xs: readonly number[], ys: readonly number[], targetX: number): number {
  const n = xs.length;
  if (n === 0) return Number.NaN;
  if (n === 1 || targetX <= xs[0]) return ys[0];
  if (targetX >= xs[n - 1]) return ys[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (xs[mid] <= targetX) lo = mid;
    else hi = mid;
  }
  const span = xs[hi] - xs[lo];
  return span <= 0 ? ys[lo] : ys[lo] + ((targetX - xs[lo]) / span) * (ys[hi] - ys[lo]);
}

function makePeakDetail(
  ep: number,
  ipRaw: number,
  corrected: number,
  baseAtPeak: number,
  isBoundaryFallback: boolean,
  slope: number | null = null,
  intercept: number | null = null,
  winMin: number | null = null,
  winMax: number | null = null,
  ptCount = 0,
  fallbackReason: string | null = null,
): CvPeakFitDetail {
  return {
    potentialV: ep,
    rawCurrentA: ipRaw,
    correctedCurrentA: corrected,
    baselineAtPeakA: baseAtPeak,
    baselineSlopeA_V: slope,
    baselineInterceptA: intercept,
    baselineWindowMinV: winMin,
    baselineWindowMaxV: winMax,
    baselinePointCount: ptCount,
    baselineFallbackReason: fallbackReason,
    isBoundaryFallback,
  };
}

/**
 * Locate a genuine redox peak strictly interior to the eligible search window with
 * non-degenerate positive prominence above both the window endpoint chord and flanking valleys.
 * Flat capacitive boxes or monotonic ramps are flagged `isBoundaryFallback = true` and withheld
 * from peak-based regressions (`b-value` and `Randles–Ševčík`).
 */
function extractBranchPeak(
  potentialsAsc: readonly number[],
  currentsAsc: readonly number[],
  branch: 'anodic' | 'cathodic',
  baselineMode: CvBaselineMode,
  vertexExcludeV: number,
  winMinV: number | null,
  winMaxV: number | null,
): CvPeakFitDetail | null {
  const n = potentialsAsc.length;
  if (n < 3) return null;
  const eMin = potentialsAsc[0];
  const eMax = potentialsAsc[n - 1];
  const effExcl = eMax - eMin > 3 * vertexExcludeV ? vertexExcludeV : 0;
  const searchLo = Math.max(eMin + effExcl, winMinV ?? Number.NEGATIVE_INFINITY);
  const searchHi = Math.min(eMax - effExcl, winMaxV ?? Number.POSITIVE_INFINITY);
  if (!(searchHi > searchLo)) return null;

  const eligible: number[] = [];
  for (let k = 0; k < n; k += 1) {
    if (potentialsAsc[k] >= searchLo - 1e-9 && potentialsAsc[k] <= searchHi + 1e-9) eligible.push(k);
  }
  if (eligible.length < 3) return null;

  const sign = branch === 'anodic' ? 1 : -1;
  const m = eligible.length;
  const yElig = new Float64Array(m);
  let scaleY = 0;
  let minYElig = Number.POSITIVE_INFINITY;
  let maxYElig = Number.NEGATIVE_INFINITY;
  let maxAnyPos = -1;
  let maxAnyVal = Number.NEGATIVE_INFINITY;
  for (let p = 0; p < m; p += 1) {
    const v = sign * currentsAsc[eligible[p]];
    yElig[p] = v;
    const av = Math.abs(v);
    if (av > scaleY) scaleY = av;
    if (v < minYElig) minYElig = v;
    if (v > maxYElig) maxYElig = v;
    if (v > 0 && v > maxAnyVal) {
      maxAnyVal = v;
      maxAnyPos = p;
    }
  }
  const yDynamicSpan = Number.isFinite(maxYElig - minYElig) ? Math.max(0, maxYElig - minYElig) : 0;
  if (!(scaleY > 0) || (maxAnyPos === -1 && baselineMode !== 'linear_prepeak')) return null;

  const minLeftArr = new Float64Array(m);
  minLeftArr[0] = yElig[0];
  for (let p = 1; p < m; p += 1) minLeftArr[p] = Math.min(minLeftArr[p - 1], yElig[p]);

  const minRightArr = new Float64Array(m);
  minRightArr[m - 1] = yElig[m - 1];
  for (let p = m - 2; p >= 0; p -= 1) minRightArr[p] = Math.min(minRightArr[p + 1], yElig[p]);

  const eFirst = potentialsAsc[eligible[0]];
  const eLast = potentialsAsc[eligible[m - 1]];
  const eWinSpan = Math.max(1e-12, eLast - eFirst);
  const yFirst = yElig[0];
  const yLast = yElig[m - 1];
  const minChordProm = Math.max(1e-12, 1e-4 * scaleY, 0.02 * yDynamicSpan);
  const minTopoProm = Math.max(1e-12, 1e-4 * scaleY, 0.01 * yDynamicSpan);
  const tieTol = Math.max(1e-15, 1e-9 * Math.max(scaleY, yDynamicSpan));

  let peakIdx = -1;
  let bestVal = Number.NEGATIVE_INFINITY;
  let pos = 1;
  while (pos < m - 1) {
    let posEnd = pos;
    while (posEnd + 1 < m - 1 && Math.abs(yElig[posEnd + 1] - yElig[pos]) <= tieTol) {
      posEnd += 1;
    }
    const midPos = (pos + posEnd) >>> 1;
    const k = eligible[midPos];
    const val = yElig[midPos];
    if (k > 0 && k < n - 1 && val > 0 && val > yElig[pos - 1] + tieTol && val > yElig[posEnd + 1] + tieTol) {
      const yChord = yFirst + ((potentialsAsc[k] - eFirst) / eWinSpan) * (yLast - yFirst);
      const chordProm = val - yChord;
      const topoProm = val - Math.max(minLeftArr[pos - 1], minRightArr[posEnd + 1]);
      if (chordProm >= minChordProm && topoProm >= minTopoProm && val > bestVal) {
        bestVal = val;
        peakIdx = k;
      }
    }
    pos = posEnd + 1;
  }

  if (peakIdx === -1) {
    const fbK = eligible[maxAnyPos !== -1 ? maxAnyPos : 0];
    return makePeakDetail(
      potentialsAsc[fbK], currentsAsc[fbK], currentsAsc[fbK], 0, true, null, null, null, null, 0,
      `no_prominent_interior_${branch}_peak: ${branch === 'anodic' ? '阳极' : '阴极'}扫描窗口内未检出具有正突出度的严格局部极值峰（呈双电层框形或单调背景），已拒作伪峰定值。`,
    );
  }

  let ep = potentialsAsc[peakIdx];
  let ipRaw = currentsAsc[peakIdx];
  if (baselineMode === 'raw_zero') return makePeakDetail(ep, ipRaw, ipRaw, 0, false);

  const preIndices: number[] = [];
  const footBound =
    branch === 'anodic'
      ? ep - Math.max(0.035, 0.35 * (ep - (eMin + effExcl)))
      : ep + Math.max(0.035, 0.35 * (eMax - effExcl - ep));
  if (branch === 'anodic') {
    const footStart = eMin + effExcl;
    for (let k = 0; k < peakIdx; k += 1) {
      if (potentialsAsc[k] >= footStart - 1e-9 && potentialsAsc[k] <= footBound + 1e-9) preIndices.push(k);
    }
  } else {
    const footEnd = eMax - effExcl;
    for (let k = peakIdx + 1; k < n; k += 1) {
      if (potentialsAsc[k] >= footBound - 1e-9 && potentialsAsc[k] <= footEnd + 1e-9) preIndices.push(k);
    }
  }

  if (preIndices.length < 4) {
    const wLo = preIndices.length > 0 ? potentialsAsc[preIndices[0]] : null;
    const wHi = preIndices.length > 0 ? potentialsAsc[preIndices[preIndices.length - 1]] : null;
    return makePeakDetail(
      ep, ipRaw, ipRaw, 0, false, null, null, wLo, wHi, preIndices.length,
      `pre_onset_points_insufficient: 峰前基线区有效采样点仅 ${preIndices.length} 个 (< 4)，未伪造切线，已回退零基线并标记复核。`,
    );
  }

  const seg =
    preIndices.length >= 10
      ? branch === 'anodic'
        ? preIndices.slice(0, Math.max(4, Math.floor(preIndices.length * 0.6)))
        : preIndices.slice(Math.floor(preIndices.length * 0.4))
      : preIndices;
  const bx = seg.map((idx) => potentialsAsc[idx]);
  const reg = linearRegression(bx, seg.map((idx) => currentsAsc[idx]));
  if (!reg) {
    return makePeakDetail(
      ep, ipRaw, ipRaw, 0, false, null, null, bx[0], bx[bx.length - 1], seg.length,
      'pre_onset_degenerate: 峰前基线区电位跨度退化，已回退零基线并标记复核。',
    );
  }

  // Refine peak potential across the full post-foot eligible trace on the baseline-subtracted signal
  const corrAt = (idx: number) =>
    sign * (currentsAsc[idx] - (reg.intercept + reg.slope * potentialsAsc[idx]));
  let refinedIdx = -1;
  let bestCorr = Number.NEGATIVE_INFINITY;
  for (let p = 1; p < m - 1; p += 1) {
    const k = eligible[p];
    const ek = potentialsAsc[k];
    const afterFoot = branch === 'anodic' ? ek > footBound : ek < footBound;
    if (!afterFoot) continue;
    const cMid = corrAt(k);
    const cLeft = corrAt(eligible[p - 1]);
    const cRight = corrAt(eligible[p + 1]);
    if (
      cMid > 0 &&
      cMid >= cLeft - tieTol &&
      cMid >= cRight - tieTol &&
      (cMid > cLeft + tieTol || cMid > cRight + tieTol) &&
      cMid > bestCorr
    ) {
      bestCorr = cMid;
      refinedIdx = k;
    }
  }
  if (refinedIdx < 0) {
    const corrEndpoint = corrAt(peakIdx);
    return makePeakDetail(
      ep,
      ipRaw,
      corrEndpoint,
      reg.intercept + reg.slope * ep,
      true,
      reg.slope,
      reg.intercept,
      bx[0],
      bx[bx.length - 1],
      seg.length,
      'prepeak_no_corrected_interior_peak: 扣除峰前线性基线后未检出内部局部极值峰，已作为边界单调曲线排除出峰值回归。',
    );
  }
  ep = potentialsAsc[refinedIdx];
  ipRaw = currentsAsc[refinedIdx];

  const baseAtPeak = reg.intercept + reg.slope * ep;
  const corrected = ipRaw - baseAtPeak;
  if (sign * corrected <= 0) {
    return makePeakDetail(
      ep, ipRaw, ipRaw, 0, false, reg.slope, reg.intercept, bx[0], bx[bx.length - 1], seg.length,
      'prepeak_baseline_overshoot: 峰前线性外推切线越过峰电流极性，已回退零基线并标记复核。',
    );
  }
  return makePeakDetail(ep, ipRaw, corrected, baseAtPeak, false, reg.slope, reg.intercept, bx[0], bx[bx.length - 1], seg.length);
}

function selectBranchEntries(entries: readonly CvCurveAnalysisEntry[], branch: 'anodic' | 'cathodic') {
  return entries
    .filter((c) => {
      const pk = branch === 'anodic' ? c.anodicPeak : c.cathodicPeak;
      const ip = branch === 'anodic' ? c.ipaA : c.ipcA;
      return (
        c.includedInFit &&
        pk !== null &&
        !pk.isBoundaryFallback &&
        c.effectiveScanRateVs !== null &&
        c.effectiveScanRateVs > 0 &&
        ip !== null &&
        (branch === 'anodic' ? ip > 0 : ip < 0)
      );
    })
    .sort((a, b) => (a.effectiveScanRateVs ?? 0) - (b.effectiveScanRateVs ?? 0));
}

function fitPowerLawBranch(
  branch: 'anodic' | 'cathodic',
  entries: readonly CvCurveAnalysisEntry[],
  peakShiftDeltaEpV: number | null,
  branchPeakShiftV: number | null,
): CvPowerLawBranchResult {
  const validEntries = selectBranchEntries(entries, branch);
  const ratesMv = validEntries.map((c) => c.effectiveScanRateMvPerS as number);
  const distinctScanRates = countDistinctScanRates(ratesMv);
  const decadeSpan = computeDecadeSpan(ratesMv);

  const rawPoints: CvPowerLawPoint[] = validEntries.map((c) => {
    const vVs = c.effectiveScanRateVs as number;
    const absIp = Math.abs((branch === 'anodic' ? c.ipaA : c.ipcA) as number);
    return {
      curveId: c.curveId, label: c.label, scanRateMvPerS: c.effectiveScanRateMvPerS as number, scanRateVs: vVs,
      lnScanRateVs: Math.log(vVs), absPeakCurrentA: absIp, lnAbsPeakCurrentA: Math.log(absIp),
      fittedLnCurrent: null, residualLnCurrent: null,
    };
  });

  const reject = (code: string, msg: string): CvPowerLawBranchResult => ({
    branch, distinctScanRates, decadeSpan, points: rawPoints, bValue: null, lnA: null, prefactorA: null,
    slopeSe: null, dof: Math.max(0, rawPoints.length - 2), tCritical975: null, ci95HalfWidth: null,
    rSquared: null, looMaxAbsDeltaB: null, regimeLabel: '未判定', qcStatus: 'rejected', qcCodes: [code], qcMessages: [msg],
  });

  const brLabel = branch === 'anodic' ? '阳极' : '阴极';
  if (validEntries.length < 3 || distinctScanRates < 3) {
    return reject(
      'insufficient_scan_rates',
      `${brLabel}检出有效内部氧化还原峰的独立扫速档位仅 ${distinctScanRates} 个 (< 3)，已拒算幂律 b 值。`,
    );
  }
  if (decadeSpan < MIN_REGRESSION_DECADE_SPAN) {
    return reject(
      'insufficient_scan_rate_span',
      `${brLabel}扫速对数跨度仅 ${decadeSpan.toFixed(3)} decades (< 0.30 decades，最大/最小扫速比不足 2 倍)，已拒算幂律 b 值。`,
    );
  }

  const xs = rawPoints.map((p) => p.lnScanRateVs);
  const ys = rawPoints.map((p) => p.lnAbsPeakCurrentA);
  const reg = linearRegression(xs, ys);
  if (!reg) return reject('degenerate_regression', 'ln|i_p| 对 ln(v) 回归矩阵奇异，已拒算。');

  const points = rawPoints.map((p, idx) => ({ ...p, fittedLnCurrent: reg.predicted[idx], residualLnCurrent: reg.residuals[idx] }));
  const dof = xs.length - 2;
  const tCrit = studentT975(dof);
  const ci95HalfWidth = Number.isFinite(reg.slopeStandardError) && Number.isFinite(tCrit) ? tCrit * reg.slopeStandardError : null;

  let looMaxAbsDeltaB: number | null = null;
  for (let omit = 0; omit < xs.length; omit += 1) {
    const subReg = linearRegression(xs.filter((_, i) => i !== omit), ys.filter((_, i) => i !== omit));
    if (subReg && Number.isFinite(subReg.slope)) {
      const diff = Math.abs(subReg.slope - reg.slope);
      looMaxAbsDeltaB = looMaxAbsDeltaB === null ? diff : Math.max(looMaxAbsDeltaB, diff);
    }
  }

  let qcStatus: CvQcStatus = 'pass';
  const qcCodes: string[] = [];
  const qcMessages: string[] = [];
  const flag = (code: string, msg: string) => { qcStatus = mergeQc(qcStatus, 'review'); qcCodes.push(code); qcMessages.push(msg); };

  if (peakShiftDeltaEpV !== null && peakShiftDeltaEpV > 0.06) {
    flag('peak_shift_distortion', `峰电位差 ΔE_p 随扫速漂移 ${(peakShiftDeltaEpV * 1000).toFixed(1)} mV (> 60 mV)，欧姆压降 iR 或准可逆极化可能压低表观 b 值。`);
  } else if (branchPeakShiftV !== null && branchPeakShiftV > 0.06) {
    flag('peak_shift_distortion', `${brLabel}峰位随扫速漂移 ${(branchPeakShiftV * 1000).toFixed(1)} mV (> 60 mV)。`);
  }
  if (reg.rSquared < 0.95) flag('low_power_law_linearity', `ln|i_p|–ln(v) 线性度偏低 (R² = ${reg.rSquared.toFixed(4)} < 0.95)。`);
  if (reg.slope < 0.42 || reg.slope > 1.12) flag('b_value_outside_canonical_bounds', `拟合 b = ${reg.slope.toFixed(3)} 超出常规 [0.5, 1.0] 理想区间。`);
  if (validEntries.some((c) => Boolean((branch === 'anodic' ? c.anodicPeak : c.cathodicPeak)?.baselineFallbackReason))) {
    flag('prepeak_baseline_fallback', '部分曲线峰前基线采样点不足或切线越界，已回退零基线。');
  }

  const regimeLabel =
    reg.slope < 0.58 ? '半无限扩散受限主导 (b ≈ 0.5)' : reg.slope <= 0.85 ? '扩散-电容混合动力学 (0.5 < b < 1.0)' : '表面电容/赝电容受限主导 (b ≈ 1.0)';

  return {
    branch, distinctScanRates, decadeSpan, points, bValue: reg.slope, lnA: reg.intercept, prefactorA: Math.exp(reg.intercept),
    slopeSe: Number.isFinite(reg.slopeStandardError) ? reg.slopeStandardError : null, dof,
    tCritical975: Number.isFinite(tCrit) ? tCrit : null, ci95HalfWidth,
    rSquared: Math.max(0, Math.min(1, reg.rSquared)), looMaxAbsDeltaB, regimeLabel, qcStatus, qcCodes, qcMessages,
  };
}

function computeDunnDeconvolution(
  entries: readonly CvCurveAnalysisEntry[],
  config: CvSuiteConfig,
  maxPeakShiftMv: number | null,
): CvDunnDeconvolutionResult {
  const valid = entries
    .filter((c) => c.includedInFit && c.effectiveScanRateVs !== null && c.effectiveScanRateVs > 0 && c.anodicLoop.potentialV.length >= 4 && c.cathodicLoop.potentialV.length >= 4)
    .sort((a, b) => (a.effectiveScanRateVs ?? 0) - (b.effectiveScanRateVs ?? 0));

  const ratesMv = valid.map((c) => c.effectiveScanRateMvPerS as number);
  const distinctScanRates = countDistinctScanRates(ratesMv);
  const decadeSpan = computeDecadeSpan(ratesMv);

  const reject = (win: [number, number] | null, rawSpan: number, effSpan: number, code: string, msg: string): CvDunnDeconvolutionResult => ({
    label: DUNN_CONTRIBUTION_LABEL, distinctScanRates, potentialWindowV: win, rawOverlapSpanV: rawSpan, effectiveSpanV: effSpan,
    referenceScanRateMvPerS: null, referenceScanRateVs: null, referenceCurveId: null, gridPoints: [],
    totalLoopChargeC: null, rawAlgebraicCapChargeC: null, boundedEnvelopeCapChargeC: null,
    rawAlgebraicCapPct: null, boundedEnvelopeCapPct: null, boundedDiffPct: null,
    overshootGridFraction: null, medianR2: null, maxPeakShiftMv, qcStatus: 'rejected', qcCodes: [code], qcMessages: [msg],
  });

  if (distinctScanRates < 3) {
    return reject(null, 0, 0, 'insufficient_scan_rates', `双支路完整 CV 曲线的有效独立扫速档位仅 ${distinctScanRates} 个 (< 3，2% 内视为同档)，已拒算 Trasatti–Dunn 解卷积。`);
  }
  if (decadeSpan < MIN_REGRESSION_DECADE_SPAN) {
    return reject(
      null, 0, 0, 'insufficient_scan_rate_span',
      `扫速对数跨度仅 ${decadeSpan.toFixed(3)} decades (< 0.30 decades，最大/最小扫速比不足 2 倍)，等电位回归病态放大微扰，已拒算 Trasatti–Dunn 解卷积。`,
    );
  }

  const profiles = valid.map((c) => ({
    entry: c,
    sqrtV: Math.sqrt(c.effectiveScanRateVs as number),
    anodic: buildMonotoneAscendingProfile(c.anodicLoop.potentialV, c.anodicLoop.currentA),
    cathodic: buildMonotoneAscendingProfile(c.cathodicLoop.potentialV, c.cathodicLoop.currentA),
  }));

  let rawLo = Number.NEGATIVE_INFINITY;
  let rawHi = Number.POSITIVE_INFINITY;
  for (let i = 0; i < profiles.length; i += 1) {
    const p = profiles[i];
    rawLo = Math.max(rawLo, p.anodic.potentialV[0], p.cathodic.potentialV[0]);
    rawHi = Math.min(rawHi, p.anodic.potentialV[p.anodic.potentialV.length - 1], p.cathodic.potentialV[p.cathodic.potentialV.length - 1]);
  }
  const rawOverlapSpanV = Number.isFinite(rawHi - rawLo) ? Math.max(0, rawHi - rawLo) : 0;
  const gridStepV = Math.max(0.0005, config.gridStepMv * 1e-3);
  const effLo = rawLo + Math.max(0, config.vertexMarginV);
  const effHi = rawHi - Math.max(0, config.vertexMarginV);
  const effectiveSpanV = Math.max(0, effHi - effLo);

  if (rawOverlapSpanV < 0.15 || effectiveSpanV < Math.max(0.05, 3 * gridStepV)) {
    return reject(
      rawOverlapSpanV > 0 ? [rawLo, rawHi] : null, rawOverlapSpanV, effectiveSpanV, 'insufficient_potential_overlap',
      `各扫速阴阳极公共重叠电位窗口仅 ${rawOverlapSpanV.toFixed(3)} V (< 0.15 V)，无法执行全窗口 Dunn 积分。`,
    );
  }

  const refMv =
    config.referenceScanRateMvPerS !== null && config.referenceScanRateMvPerS > 0
      ? config.referenceScanRateMvPerS
      : ratesMv[Math.floor(ratesMv.length / 2)];
  const refVs = refMv * 1e-3;
  const refSqrtV = Math.sqrt(refVs);
  const matchedProfile = profiles.find((p) => Math.abs(p.entry.effectiveScanRateMvPerS! - refMv) / Math.max(refMv, 1e-12) <= 1e-3) ?? null;

  const gridPotentials: number[] = [];
  const stepCount = Math.floor((effHi - effLo) / gridStepV + 1e-9);
  for (let s = 0; s <= stepCount; s += 1) gridPotentials.push(Number((effLo + s * gridStepV).toFixed(8)));
  if (effHi - gridPotentials[gridPotentials.length - 1] > 1e-7) gridPotentials.push(Number(effHi.toFixed(8)));

  const sqrtVs = profiles.map((p) => p.sqrtV);
  const evalAtGrid = (eg: number, key: 'anodic' | 'cathodic') => {
    const reg = linearRegression(sqrtVs, profiles.map((p) => interpolateMonotone(p[key].potentialV, p[key].currentA, eg) / p.sqrtV));
    const k1 = reg ? reg.slope : 0;
    const k2 = reg ? reg.intercept : 0;
    const r2 = reg ? Math.max(0, Math.min(1, reg.rSquared)) : 0;
    const iCap = k1 * refVs;
    const iDiff = k2 * refSqrtV;
    const iTotal = matchedProfile ? interpolateMonotone(matchedProfile[key].potentialV, matchedProfile[key].currentA, eg) : iCap + iDiff;
    const iEnv = key === 'anodic' ? Math.min(Math.max(iCap, 0), Math.max(0, iTotal)) : Math.max(Math.min(iCap, 0), Math.min(0, iTotal));
    return { k1, k2, r2, iCap, iDiff, iTotal, iEnv };
  };

  const allR2: number[] = [];
  let maxAbsTotal = 0;
  const rawGrid = gridPotentials.map((eg) => {
    const a = evalAtGrid(eg, 'anodic');
    const c = evalAtGrid(eg, 'cathodic');
    allR2.push(a.r2, c.r2);
    maxAbsTotal = Math.max(maxAbsTotal, Math.abs(a.iTotal), Math.abs(c.iTotal));
    return { eg, a, c };
  });

  const epsI = Math.max(1e-15, maxAbsTotal * 1e-8);
  const isOver = (iCap: number, iTot: number) =>
    Math.abs(iTot) > epsI && (Math.abs(iCap) > Math.abs(iTot) + epsI || iCap * iTot < -(epsI * epsI));

  let overshootCount = 0;
  const gridPoints: CvDunnGridPoint[] = rawGrid.map(({ eg, a, c }) => {
    const anodicOvershoot = isOver(a.iCap, a.iTotal);
    const cathodicOvershoot = isOver(c.iCap, c.iTotal);
    if (anodicOvershoot) overshootCount += 1;
    if (cathodicOvershoot) overshootCount += 1;
    return {
      potentialV: eg,
      k1AnodicF: a.k1, k2AnodicAmpSqrtSPerSqrtV: a.k2, r2Anodic: a.r2,
      iTotalAnodicA: a.iTotal, iCapAnodicA: a.iCap, iCapEnvAnodicA: a.iEnv, iDiffAnodicA: a.iDiff, anodicOvershoot,
      k1CathodicF: c.k1, k2CathodicAmpSqrtSPerSqrtV: c.k2, r2Cathodic: c.r2,
      iTotalCathodicA: c.iTotal, iCapCathodicA: c.iCap, iCapEnvCathodicA: c.iEnv, iDiffCathodicA: c.iDiff, cathodicOvershoot,
    };
  });

  let totalLoopChargeC = 0;
  let rawAlgebraicCapChargeC = 0;
  let boundedEnvelopeCapChargeC = 0;
  for (let g = 0; g < gridPoints.length - 1; g += 1) {
    const p0 = gridPoints[g];
    const p1 = gridPoints[g + 1];
    const dt = Math.abs(p1.potentialV - p0.potentialV) / refVs;
    totalLoopChargeC += 0.5 * (Math.abs(p0.iTotalAnodicA) + Math.abs(p1.iTotalAnodicA) + Math.abs(p0.iTotalCathodicA) + Math.abs(p1.iTotalCathodicA)) * dt;
    rawAlgebraicCapChargeC += 0.5 * (p0.iCapAnodicA + p1.iCapAnodicA - p0.iCapCathodicA - p1.iCapCathodicA) * dt;
    boundedEnvelopeCapChargeC += 0.5 * (p0.iCapEnvAnodicA + p1.iCapEnvAnodicA - p0.iCapEnvCathodicA - p1.iCapEnvCathodicA) * dt;
  }

  const rawAlgebraicCapPct = totalLoopChargeC > 0 ? (rawAlgebraicCapChargeC / totalLoopChargeC) * 100 : null;
  const boundedEnvelopeCapPct = totalLoopChargeC > 0 ? Math.min(100, Math.max(0, (boundedEnvelopeCapChargeC / totalLoopChargeC) * 100)) : null;
  const overshootGridFraction = gridPoints.length > 0 ? overshootCount / (2 * gridPoints.length) : 0;
  const medianR2 = allR2.length > 0 ? median(allR2) : null;

  let qcStatus: CvQcStatus = 'pass';
  const qcCodes: string[] = [];
  const qcMessages: string[] = [];
  if (decadeSpan < 0.6) {
    qcStatus = mergeQc(qcStatus, 'review');
    qcCodes.push('narrow_scan_rate_span');
    qcMessages.push(`扫速对数跨度为 ${decadeSpan.toFixed(2)} decades (< 0.60 decades)，跨度偏窄可能增大 k₁/k₂ 协方差不确定度。`);
  }
  if (overshootGridFraction > 0.25) {
    qcStatus = mergeQc(qcStatus, 'review');
    qcCodes.push('excessive_k1v_overshoot');
    qcMessages.push(`${(overshootGridFraction * 100).toFixed(1)}% 电位网格点出现 |k₁v| > |i_total| 或极性反转 (> 25%)，请以包络截断占比为准。`);
  }
  if (medianR2 !== null && medianR2 < 0.8) {
    qcStatus = mergeQc(qcStatus, 'review');
    qcCodes.push('low_grid_median_r2');
    qcMessages.push(`等电位回归中位 R² = ${medianR2.toFixed(3)} (< 0.80)，存在非理想赝电容或欧姆耦合。`);
  }
  if (maxPeakShiftMv !== null && maxPeakShiftMv > 80) {
    qcStatus = mergeQc(qcStatus, 'review');
    qcCodes.push('severe_peak_shift_dunn_bias');
    qcMessages.push(`氧化还原峰随扫速偏移达 ${maxPeakShiftMv.toFixed(1)} mV (> 80 mV)，固定电位回归会产生导数型伪峰失真。`);
  }

  return {
    label: DUNN_CONTRIBUTION_LABEL, distinctScanRates,
    potentialWindowV: [gridPoints[0].potentialV, gridPoints[gridPoints.length - 1].potentialV],
    rawOverlapSpanV, effectiveSpanV, referenceScanRateMvPerS: refMv, referenceScanRateVs: refVs,
    referenceCurveId: matchedProfile?.entry.curveId ?? null, gridPoints, totalLoopChargeC,
    rawAlgebraicCapChargeC, boundedEnvelopeCapChargeC, rawAlgebraicCapPct, boundedEnvelopeCapPct,
    boundedDiffPct: boundedEnvelopeCapPct !== null ? 100 - boundedEnvelopeCapPct : null,
    overshootGridFraction, medianR2, maxPeakShiftMv, qcStatus, qcCodes, qcMessages,
  };
}

function fitRandlesSevcikBranch(
  branch: 'anodic' | 'cathodic',
  entries: readonly CvCurveAnalysisEntry[],
  areaM2: number | null,
  concMolPerM3: number | null,
  electronCount: number | null,
  temperatureK: number | null,
  maxObservedDeltaEpV: number | null,
  branchBValue: number | null,
): CvRandlesSevcikBranchResult {
  const valid = selectBranchEntries(entries, branch);
  const ratesMv = valid.map((c) => c.effectiveScanRateMvPerS as number);
  const distinctScanRates = countDistinctScanRates(ratesMv);
  const decadeSpan = computeDecadeSpan(ratesMv);

  const rawPoints: CvRandlesSevcikPoint[] = valid.map((c) => {
    const vVs = c.effectiveScanRateVs as number;
    return {
      curveId: c.curveId, label: c.label, scanRateMvPerS: c.effectiveScanRateMvPerS as number, scanRateVs: vVs,
      sqrtScanRateVs: Math.sqrt(vVs), absPeakCurrentA: Math.abs((branch === 'anodic' ? c.ipaA : c.ipcA) as number),
      fittedAbsPeakCurrentA: null, residualCurrentA: null,
    };
  });

  const revDeltaEpV =
    electronCount !== null && electronCount > 0 && temperatureK !== null && temperatureK > 0
      ? (REVERSIBLE_DELTA_EP_FACTOR * GAS_CONSTANT_J_PER_MOL_K * temperatureK) / (electronCount * FARADAY_C_PER_MOL)
      : null;

  const reject = (pts: CvRandlesSevcikPoint[], code: string, msg: string, slope: number | null = null, intercept: number | null = null, slopeSe: number | null = null, slopeCi: number | null = null, r2: number | null = null): CvRandlesSevcikBranchResult => ({
    branch, distinctScanRates, points: pts, slopeAmpPerSqrtVs: slope, interceptAmp: intercept,
    slopeSe, slopeCi95HalfWidth: slopeCi, rSquared: r2, dCvM2PerS: null, dCvCm2PerS: null,
    reversibleDeltaEpV: revDeltaEpV, maxObservedDeltaEpV, qcStatus: 'rejected', qcCodes: [code], qcMessages: [msg],
  });

  const brLabel = branch === 'anodic' ? '阳极' : '阴极';
  if (valid.length < 3 || distinctScanRates < 3) {
    return reject(rawPoints, 'insufficient_scan_rates', `${brLabel}检出有效内部氧化还原峰的独立扫速档位仅 ${distinctScanRates} 个 (< 3)，已拒算 Randles–Ševčík 扩散系数。`);
  }
  if (decadeSpan < MIN_REGRESSION_DECADE_SPAN) {
    return reject(rawPoints, 'insufficient_scan_rate_span', `${brLabel}扫速对数跨度仅 ${decadeSpan.toFixed(3)} decades (< 0.30 decades)，已拒算 Randles–Ševčík 扩散系数。`);
  }

  const reg = linearRegression(rawPoints.map((p) => p.sqrtScanRateVs), rawPoints.map((p) => p.absPeakCurrentA));
  if (!reg) return reject(rawPoints, 'degenerate_regression', '|i_p| 对 v^(1/2) 线性回归退化，已拒算。');

  const points = rawPoints.map((p, idx) => ({ ...p, fittedAbsPeakCurrentA: reg.predicted[idx], residualCurrentA: reg.residuals[idx] }));
  const slope = reg.slope;
  const r2 = Math.max(0, Math.min(1, reg.rSquared));
  const tCrit = studentT975(rawPoints.length - 2);
  const slopeSe = Number.isFinite(reg.slopeStandardError) ? reg.slopeStandardError : null;
  const slopeCi = slopeSe !== null && Number.isFinite(tCrit) ? tCrit * slopeSe : null;

  if (!(slope > 0)) return reject(points, 'non_positive_slope', `|i_p| 对 v^(1/2) 斜率 S = ${slope.toExponential(3)} ≤ 0，已拒算 D_CV。`, slope, reg.intercept, slopeSe, slopeCi, r2);
  if (branchBValue !== null && branchBValue >= 0.8) {
    return reject(
      points,
      'surface_capacitive_b_value',
      `${brLabel}幂律指数 b = ${branchBValue.toFixed(3)} ≥ 0.80 属表面电容/赝电容控制区间（非半无限扩散控制 b ≈ 0.5），Randles–Ševčík 扩散方程不适用，已拒算 D_CV。`,
      slope,
      reg.intercept,
      slopeSe,
      slopeCi,
      r2,
    );
  }
  if (r2 < 0.9) return reject(points, 'low_r_squared', `|i_p|–v^(1/2) 线性度不足 (R² = ${r2.toFixed(4)} < 0.90)，已拒算 D_CV。`, slope, reg.intercept, slopeSe, slopeCi, r2);

  let qcStatus: CvQcStatus = 'pass';
  const qcCodes: string[] = [];
  const qcMessages: string[] = [];
  if (branchBValue !== null && (branchBValue > 0.68 || branchBValue < 0.35)) {
    qcStatus = mergeQc(qcStatus, 'review');
    qcCodes.push('mixed_b_value_regime');
    qcMessages.push(`${brLabel}幂律指数 b = ${branchBValue.toFixed(3)} 显著偏离理想扩散 0.50，表观 D_CV 混有表面电容或欧姆极化贡献。`);
  }
  let missingPhysical = false;
  const checkPos = (val: number | null, code: string, msg: string) => {
    if (val === null || !(val > 0)) { missingPhysical = true; qcCodes.push(code); qcMessages.push(msg); }
  };
  checkPos(areaM2, 'missing_electrode_area', '缺少有效电极面积 A (> 0)，仅保留 Randles–Ševčík 斜率 S。');
  checkPos(concMolPerM3, 'missing_concentration', '缺少活性粒子体相浓度 c (> 0)，仅保留 Randles–Ševčík 斜率 S。');
  checkPos(electronCount, 'missing_electron_count', '缺少转移电子数 n (> 0)，仅保留 Randles–Ševčík 斜率 S。');
  checkPos(temperatureK, 'missing_temperature', '缺少绝对温度 T (> 0 K)，仅保留 Randles–Ševčík 斜率 S。');
  if (missingPhysical) qcStatus = mergeQc(qcStatus, 'review');

  const revThresholdV =
    revDeltaEpV !== null
      ? Math.max(1.75 * revDeltaEpV, 0.085 / Math.max(1, electronCount ?? 1))
      : electronCount !== null && electronCount > 0
        ? Math.max(0.1 / electronCount, 0.085 / electronCount)
        : 0.1;
  if (maxObservedDeltaEpV !== null && maxObservedDeltaEpV > revThresholdV) {
    qcStatus = mergeQc(qcStatus, 'review');
    qcCodes.push('quasi_or_irreversible_peak_separation');
    const revText = revDeltaEpV !== null ? `${(revDeltaEpV * 1000).toFixed(1)} mV` : '2.218RT/(nF)';
    qcMessages.push(`实测最大 ΔE_p = ${(maxObservedDeltaEpV * 1000).toFixed(1)} mV 显著大于当前温区可逆 Nernst 判据 (${revText})，表观 D_CV 含传递系数 α 及 iR 极化影响。`);
  }
  if (r2 < 0.96) {
    qcStatus = mergeQc(qcStatus, 'review');
    qcCodes.push('moderate_linearity');
    qcMessages.push(`|i_p|–v^(1/2) 呈现中等线性偏离 (R² = ${r2.toFixed(4)})，可能混入电容电流贡献。`);
  }

  let dCvM2PerS: number | null = null;
  let dCvCm2PerS: number | null = null;
  if (!missingPhysical && areaM2 !== null && concMolPerM3 !== null && electronCount !== null && temperatureK !== null) {
    const denom = RANDLES_SEVCIK_COEFF * electronCount * FARADAY_C_PER_MOL * areaM2 * concMolPerM3;
    dCvM2PerS = ((slope / denom) ** 2) * ((GAS_CONSTANT_J_PER_MOL_K * temperatureK) / (electronCount * FARADAY_C_PER_MOL));
    dCvCm2PerS = diffusivityM2sToCm2s(dCvM2PerS);
  }

  return {
    branch, distinctScanRates, points, slopeAmpPerSqrtVs: slope, interceptAmp: reg.intercept,
    slopeSe, slopeCi95HalfWidth: slopeCi, rSquared: r2, dCvM2PerS, dCvCm2PerS,
    reversibleDeltaEpV: revDeltaEpV, maxObservedDeltaEpV, qcStatus, qcCodes, qcMessages,
  };
}

export function analyzeCvSuite(input: CvSuiteAnalysisInput): CvSuiteAnalysisResult {
  const config: CvSuiteConfig = { ...DEFAULT_CV_SUITE_CONFIG, ...input.config };
  const overrides = input.scanRateOverrides ?? {};
  const vertexExcludeV = Math.max(0, config.vertexExcludeMv * 1e-3);

  const curveEntries: CvCurveAnalysisEntry[] = input.curves.map((curve, idx) => {
    const rawOv = overrides[curve.curveId];
    const validOv = rawOv && rawOv.contentSignature === curve.contentSignature ? rawOv : undefined;
    const ovParsed = validOv?.scanRateMvPerS?.trim() ? Number(validOv.scanRateMvPerS.trim()) : Number.NaN;
    const hasOverride = Number.isFinite(ovParsed) && ovParsed > 0;

    const effectiveScanRateMvPerS = hasOverride
      ? ovParsed
      : (curve.nominalScanRateMvPerS ?? 0) > 0
        ? curve.nominalScanRateMvPerS
        : (curve.empiricalScanRateMvPerS ?? 0) > 0
          ? curve.empiricalScanRateMvPerS
          : null;
    const effectiveScanRateVs = effectiveScanRateMvPerS !== null ? effectiveScanRateMvPerS * 1e-3 : null;
    const { signMultiplier, effectiveSignConvention } = resolveCurveSignMultiplier(
      curve,
      config.signConvention,
      validOv?.signConventionOverride,
    );
    const { cycle: targetCycle, fallbackWarning: cycleFallbackWarning } = selectTargetCycleWithMeta(
      curve.cycles,
      config.targetCycleMode,
      config.customCycleNumber,
      validOv?.customCycleNumber,
    );

    const scaleArr = (arr: readonly number[]) => (signMultiplier === 1 ? [...arr] : arr.map((v) => (v === 0 ? 0 : -v)));
    const trace = (src?: { potentialV: number[]; currentA: number[] }) =>
      src ? { potentialV: [...src.potentialV], currentA: scaleArr(src.currentA) } : { potentialV: [], currentA: [] };

    const fullLoop = trace(targetCycle ?? undefined);
    const anodicLoop = trace(targetCycle?.anodic);
    const cathodicLoop = trace(targetCycle?.cathodic);
    const anodicAsc = buildMonotoneAscendingProfile(anodicLoop.potentialV, anodicLoop.currentA);
    const cathodicAsc = buildMonotoneAscendingProfile(cathodicLoop.potentialV, cathodicLoop.currentA);

    const anodicPeak = extractBranchPeak(anodicAsc.potentialV, anodicAsc.currentA, 'anodic', config.baselineMode, vertexExcludeV, config.peakWindowMinV, config.peakWindowMaxV);
    const cathodicPeak = extractBranchPeak(cathodicAsc.potentialV, cathodicAsc.currentA, 'cathodic', config.baselineMode, vertexExcludeV, config.peakWindowMinV, config.peakWindowMaxV);

    const validAnodicPeak = anodicPeak && !anodicPeak.isBoundaryFallback ? anodicPeak : null;
    const validCathodicPeak = cathodicPeak && !cathodicPeak.isBoundaryFallback ? cathodicPeak : null;
    const epaV = validAnodicPeak?.potentialV ?? null;
    const epcV = validCathodicPeak?.potentialV ?? null;
    const ipaA = validAnodicPeak?.correctedCurrentA ?? null;
    const ipcA = validCathodicPeak?.correctedCurrentA ?? null;
    const deltaEpV = epaV !== null && epcV !== null ? epaV - epcV : null;

    const warnings = [...curve.warnings];
    let qcStatus: CvQcStatus = 'pass';
    if (effectiveScanRateMvPerS === null) {
      qcStatus = 'rejected';
      warnings.push('missing_scan_rate: 未检测到有效扫速 v (mV/s)，请在曲线列表中手动填写扫速后纳入拟合。');
    }
    if (warnings.some((w) => w.includes('scan_rate_mismatch'))) qcStatus = mergeQc(qcStatus, 'review');
    if (cycleFallbackWarning) {
      qcStatus = mergeQc(qcStatus, 'review');
      warnings.push(cycleFallbackWarning);
    }
    for (const pk of [anodicPeak, cathodicPeak]) {
      if (pk?.baselineFallbackReason) {
        qcStatus = mergeQc(qcStatus, 'review');
        warnings.push(pk.baselineFallbackReason);
      }
    }

    const label =
      curve.label ??
      (effectiveScanRateMvPerS !== null
        ? `${curve.fileName.replace(/\.[^.]+$/, '')} (${Number(effectiveScanRateMvPerS.toPrecision(4))} mV/s)`
        : curve.fileName || `CV #${idx + 1}`);

    return {
      curveId: curve.curveId, label, fileName: curve.fileName, contentSignature: curve.contentSignature,
      effectiveScanRateMvPerS, effectiveScanRateVs, scanRateSource: hasOverride ? 'override' : curve.scanRateSource,
      signMultiplier, effectiveSignConvention, selectedCycleNumber: targetCycle?.cycleNumber ?? null,
      availableCycleNumbers: curve.cycles.map((c) => c.cycleNumber),
      includedInFit: !validOv?.excluded && effectiveScanRateMvPerS !== null && effectiveScanRateMvPerS > 0,
      activeMassMg: curve.activeMassMg, fullLoop, anodicLoop, cathodicLoop, anodicPeak, cathodicPeak,
      epaV, epcV, ipaA, ipcA, eHalfV: epaV !== null && epcV !== null ? 0.5 * (epaV + epcV) : null,
      deltaEpV, deltaEpMv: deltaEpV !== null ? deltaEpV * 1000 : null,
      peakCurrentRatio: ipaA !== null && ipcA !== null && Math.abs(ipcA) > 0 ? Math.abs(ipaA / ipcA) : null,
      qcStatus, warnings,
    };
  });

  const activeByRate = curveEntries
    .filter((c) => c.includedInFit && c.effectiveScanRateMvPerS !== null && c.effectiveScanRateMvPerS > 0)
    .sort((a, b) => (a.effectiveScanRateMvPerS as number) - (b.effectiveScanRateMvPerS as number));
  const availableScanRatesMvPerS = uniqueSortedScanRates(activeByRate.map((c) => c.effectiveScanRateMvPerS as number));

  const endShift = (vals: Array<number | null>): number | null => {
    const clean = vals.filter((v): v is number => v !== null && Number.isFinite(v));
    return clean.length >= 2 ? Math.abs(clean[clean.length - 1] - clean[0]) : null;
  };
  const peakShiftDeltaEpV = endShift(activeByRate.map((c) => c.deltaEpV));
  const anodicPeakShiftV = endShift(activeByRate.map((c) => c.epaV));
  const cathodicPeakShiftV = endShift(activeByRate.map((c) => c.epcV));

  const bAnodic = fitPowerLawBranch('anodic', curveEntries, peakShiftDeltaEpV, anodicPeakShiftV);
  const bCathodic = fitPowerLawBranch('cathodic', curveEntries, peakShiftDeltaEpV, cathodicPeakShiftV);
  const bValue: CvBValueSuiteResult = {
    anodic: bAnodic, cathodic: bCathodic, peakShiftDeltaEpV, anodicPeakShiftV, cathodicPeakShiftV,
    qcStatus: combineBranchSuiteQc(bAnodic.qcStatus, bCathodic.qcStatus),
    qcCodes: [...new Set([...bAnodic.qcCodes, ...bCathodic.qcCodes])],
    qcMessages: [...new Set([...bAnodic.qcMessages, ...bCathodic.qcMessages])],
  };

  const shiftMvList = [peakShiftDeltaEpV, anodicPeakShiftV, cathodicPeakShiftV]
    .filter((v): v is number => v !== null && Number.isFinite(v))
    .map((v) => v * 1000);
  const maxPeakShiftMv = maxOfArray(shiftMvList);
  const dunn = computeDunnDeconvolution(curveEntries, config, maxPeakShiftMv);

  const posVal = (v: number | null) => (v !== null && Number.isFinite(v) && v > 0 ? v : null);
  const resolvedAreaM2 = posVal(config.electrodeAreaValue) !== null ? areaToSquareMeters(config.electrodeAreaValue as number, config.electrodeAreaUnit) : null;
  const resolvedAreaCm2 = posVal(config.electrodeAreaValue) !== null ? areaToCm2(config.electrodeAreaValue as number, config.electrodeAreaUnit) : null;
  const resolvedConcentrationMolPerM3 = posVal(config.concentrationValue) !== null ? concentrationToMolPerM3(config.concentrationValue as number, config.concentrationUnit) : null;
  const resolvedTemperatureK =
    config.temperatureC !== null && Number.isFinite(config.temperatureC)
      ? (() => {
          const tk = celsiusToKelvin(config.temperatureC as number);
          return tk > 0 ? tk : null;
        })()
      : null;
  const resolvedElectronCount = posVal(config.electronCount);

  const absDeltaEpList = activeByRate
    .map((c) => (c.deltaEpV !== null && Number.isFinite(c.deltaEpV) ? Math.abs(c.deltaEpV) : null))
    .filter((v): v is number => v !== null);
  const maxObservedDeltaEpV = maxOfArray(absDeltaEpList);

  const rsAnodic = fitRandlesSevcikBranch('anodic', curveEntries, resolvedAreaM2, resolvedConcentrationMolPerM3, resolvedElectronCount, resolvedTemperatureK, maxObservedDeltaEpV, bAnodic.bValue);
  const rsCathodic = fitRandlesSevcikBranch('cathodic', curveEntries, resolvedAreaM2, resolvedConcentrationMolPerM3, resolvedElectronCount, resolvedTemperatureK, maxObservedDeltaEpV, bCathodic.bValue);
  const dValsM2 = [rsAnodic.dCvM2PerS, rsCathodic.dCvM2PerS].filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
  const meanDCvM2PerS = dValsM2.length > 0 ? dValsM2.reduce((s, v) => s + v, 0) / dValsM2.length : null;

  const dynamicRevDeltaEpMv =
    resolvedElectronCount !== null && resolvedTemperatureK !== null
      ? ((REVERSIBLE_DELTA_EP_FACTOR * GAS_CONSTANT_J_PER_MOL_K * resolvedTemperatureK) /
          (resolvedElectronCount * FARADAY_C_PER_MOL)) *
        1000
      : null;

  const randlesSevcik: CvRandlesSevcikSuiteResult = {
    anodic: rsAnodic, cathodic: rsCathodic, meanDCvM2PerS,
    meanDCvCm2PerS: meanDCvM2PerS !== null ? diffusivityM2sToCm2s(meanDCvM2PerS) : null,
    resolvedAreaM2, resolvedAreaCm2, resolvedConcentrationMolPerM3, resolvedTemperatureK, resolvedElectronCount,
    reversibleDeltaEpMv: dynamicRevDeltaEpMv,
    maxObservedDeltaEpMv: maxObservedDeltaEpV !== null ? maxObservedDeltaEpV * 1000 : null,
    qcStatus: combineBranchSuiteQc(rsAnodic.qcStatus, rsCathodic.qcStatus),
    qcCodes: [...new Set([...rsAnodic.qcCodes, ...rsCathodic.qcCodes])],
    qcMessages: [...new Set([...rsAnodic.qcMessages, ...rsCathodic.qcMessages])],
  };

  return { curves: curveEntries, distinctScanRates: availableScanRatesMvPerS.length, availableScanRatesMvPerS, bValue, dunn, randlesSevcik };
}
