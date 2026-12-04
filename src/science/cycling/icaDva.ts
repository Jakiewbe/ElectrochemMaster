import { median } from '../math/statistics';
import type {
  BranchIcaDvaCurve,
  CycleBranchTrace,
  CyclePolarity,
  IcaPeakRow,
  IcaQcFlag,
  SavitzkyGolayWindow,
} from './types';

function solveLinear3x3(
  matrix: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ],
  rhs: [number, number, number],
): [number, number, number] | null {
  const aug = [
    [matrix[0][0], matrix[0][1], matrix[0][2], rhs[0]],
    [matrix[1][0], matrix[1][1], matrix[1][2], rhs[1]],
    [matrix[2][0], matrix[2][1], matrix[2][2], rhs[2]],
  ];

  for (let col = 0; col < 3; col += 1) {
    let pivotRow = col;
    let pivotAbs = Math.abs(aug[col][col]);
    for (let r = col + 1; r < 3; r += 1) {
      const cand = Math.abs(aug[r][col]);
      if (cand > pivotAbs) {
        pivotAbs = cand;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }
    const pivot = aug[col][col];
    for (let c = col; c < 4; c += 1) {
      aug[col][c] /= pivot;
    }
    for (let r = 0; r < 3; r += 1) {
      if (r === col) continue;
      const factor = aug[r][col];
      for (let c = col; c < 4; c += 1) {
        aug[r][c] -= factor * aug[col][c];
      }
    }
  }

  return [aug[0][3], aug[1][3], aug[2][3]];
}

const ALLOWED_SG_WINDOWS: readonly SavitzkyGolayWindow[] = [5, 7, 9, 11, 15, 21];

export interface BranchIcaDvaOptions {
  activeMassMg?: number | null;
  requestedBinMv?: number;
  dvaBinMah?: number | null;
  sgWindow?: SavitzkyGolayWindow;
  magnitudeMode?: boolean;
  peakProminenceRatio?: number;
}

export interface CvHoldDetectionResult {
  hasCvHoldTail: boolean;
  cvTailStartIndex: number | null;
  cvTailStartIsExclusive?: boolean;
  deltaVQuantV: number;
}

export function resolveBranchCvTailCutExclusive(branch: CycleBranchTrace): number | null {
  const rawN = Math.min(branch.voltageV.length, branch.capacityMah.length, branch.currentMa.length);
  if (!branch.hasCvHoldTail || branch.cvTailStartIndex === null) return null;
  const k = branch.cvTailStartIndex;
  if (!Number.isInteger(k) || k < 1 || k >= rawN) return null;
  if (branch.cvTailStartIsExclusive === true) return k;
  if (branch.cvTailStartIsExclusive === false) return Math.min(rawN, k + 1);

  // Legacy persisted archive without `cvTailStartIsExclusive`:
  // Distinguish inclusive last-CC index (`68cb1a2`: V still ramping into k and |I[k]| un-decayed)
  // vs exclusive first-CV index (`59b04aa`: V already holding at k or |I[k]| already decayed).
  if (k + 1 >= rawN) return k;
  const dvBefore = Math.abs(branch.voltageV[k] - branch.voltageV[k - 1]);
  const dvAfter = Math.abs(branch.voltageV[k + 1] - branch.voltageV[k]);
  const iPrev = Math.abs(branch.currentMa[k - 1]);
  const iAtK = Math.abs(branch.currentMa[k]);
  const quantV = estimateVoltageQuantizationV(branch.voltageV.slice(0, k + 1));
  const isInclusiveLastCc =
    (iPrev <= 1e-9 || iAtK >= 0.92 * iPrev) &&
    dvBefore > Math.max(2 * dvAfter, 0.5 * quantV, 1e-4);
  return isInclusiveLastCc ? k + 1 : k;
}

export function estimateVoltageQuantizationV(voltageV: readonly number[]): number {
  const diffs: number[] = [];
  for (let i = 1; i < voltageV.length; i += 1) {
    const dv = Math.abs(voltageV[i] - voltageV[i - 1]);
    if (Number.isFinite(dv) && dv > 1e-8) {
      diffs.push(dv);
    }
  }
  return diffs.length > 0 ? median(diffs) : 0;
}

/**
 * Detects a constant-voltage (CV) hold tail at the end of a half-cycle branch:
 * |ΔV| stays within quantization tolerance near the cutoff potential while |I| decays.
 */
export function detectBranchCvHoldTail(
  voltageV: readonly number[],
  currentMa: readonly number[],
): CvHoldDetectionResult {
  const n = Math.min(voltageV.length, currentMa.length);
  const deltaVQuantV = estimateVoltageQuantizationV(voltageV);
  if (n < 6) {
    return { hasCvHoldTail: false, cvTailStartIndex: null, cvTailStartIsExclusive: true, deltaVQuantV };
  }

  const vEnd = voltageV[n - 1];
  const holdBandTol = Math.max(2.5 * deltaVQuantV, 0.0018);
  const stepTol = Math.max(1.8 * deltaVQuantV, 0.0012);

  let tailStart = n - 1;
  while (tailStart > 3) {
    const withinBand = Math.abs(voltageV[tailStart - 1] - vEnd) <= holdBandTol;
    const withinStep = Math.abs(voltageV[tailStart] - voltageV[tailStart - 1]) <= stepTol;
    if (!withinBand || !withinStep) break;
    tailStart -= 1;
  }

  const tailCount = n - 1 - tailStart;
  if (tailCount < 3) {
    return { hasCvHoldTail: false, cvTailStartIndex: null, cvTailStartIsExclusive: true, deltaVQuantV };
  }

  const ccCurrents: number[] = [];
  for (let i = 0; i <= tailStart; i += 1) {
    const absI = Math.abs(currentMa[i]);
    if (Number.isFinite(absI) && absI > 1e-9) ccCurrents.push(absI);
  }
  const ccMedianI = ccCurrents.length > 0 ? median(ccCurrents) : 0;
  const endAbsI = Math.abs(currentMa[n - 1]);
  const startTailAbsI = Math.abs(currentMa[tailStart]);

  let nonIncreasingSteps = 0;
  for (let i = tailStart + 1; i < n; i += 1) {
    if (Math.abs(currentMa[i]) <= Math.abs(currentMa[i - 1]) * 1.03 + 1e-6) {
      nonIncreasingSteps += 1;
    }
  }
  const decayFraction = nonIncreasingSteps / tailCount;
  const currentDecayed =
    ccMedianI > 0 &&
    endAbsI < 0.85 * ccMedianI &&
    endAbsI < 0.92 * Math.max(startTailAbsI, ccMedianI) &&
    decayFraction >= 0.6;

  if (!currentDecayed) {
    return { hasCvHoldTail: false, cvTailStartIndex: null, cvTailStartIsExclusive: true, deltaVQuantV };
  }

  return {
    hasCvHoldTail: true,
    cvTailStartIndex: tailStart + 1,
    cvTailStartIsExclusive: true,
    deltaVQuantV,
  };
}

/**
 * Exact analytical Savitzky–Golay 1st-derivative filter using quadratic (degree 2)
 * polynomial least-squares over an odd window `windowSize`, with exact asymmetric
 * Vandermonde polynomial derivatives at both boundaries (zero boundary spike, exact on quadratics).
 */
export function savitzkyGolayFirstDerivativeUniform(
  y: readonly number[],
  step: number,
  requestedWindow: number,
): { derivative: number[]; effectiveWindow: number; wasClamped: boolean } {
  const n = y.length;
  if (n < 2 || !Number.isFinite(step) || step <= 0) {
    return { derivative: new Array<number>(n).fill(0), effectiveWindow: 0, wasClamped: true };
  }
  if (n === 2) {
    const slope = (y[1] - y[0]) / step;
    return { derivative: [slope, slope], effectiveWindow: 2, wasClamped: true };
  }

  const normalizedReq = ALLOWED_SG_WINDOWS.includes(requestedWindow as SavitzkyGolayWindow)
    ? requestedWindow
    : 9;
  const maxOdd = n % 2 === 1 ? n : n - 1;
  const effectiveWindow = Math.max(3, Math.min(normalizedReq, maxOdd));
  const wasClamped = effectiveWindow !== normalizedReq;
  const half = (effectiveWindow - 1) >> 1;

  // Interior symmetric quadratic SG 1st derivative: w_u = u / (S2 * step)
  const s2 = (half * (half + 1) * (2 * half + 1)) / 3;
  const invDenom = 1 / (s2 * step);

  const out = new Array<number>(n);
  for (let i = half; i < n - half; i += 1) {
    let acc = 0;
    for (let u = -half; u <= half; u += 1) {
      acc += u * y[i + u];
    }
    out[i] = acc * invDenom;
  }

  // Exact asymmetric quadratic polynomial derivative at left [0 .. half-1] and right [n-half .. n-1]
  const computeAsymmetricBoundaryDerivative = (evalIdx: number, winStart: number): number => {
    let m0 = 0;
    let m1 = 0;
    let m2 = 0;
    let m3 = 0;
    let m4 = 0;
    let rhs0 = 0;
    let rhs1 = 0;
    let rhs2 = 0;
    for (let k = 0; k < effectiveWindow; k += 1) {
      const idx = winStart + k;
      const u = idx - evalIdx;
      const u2 = u * u;
      const yVal = y[idx];
      m0 += 1;
      m1 += u;
      m2 += u2;
      m3 += u2 * u;
      m4 += u2 * u2;
      rhs0 += yVal;
      rhs1 += u * yVal;
      rhs2 += u2 * yVal;
    }
    const coeffs = solveLinear3x3(
      [
        [m0, m1, m2],
        [m1, m2, m3],
        [m2, m3, m4],
      ],
      [rhs0, rhs1, rhs2],
    );
    if (!coeffs) {
      const left = Math.max(0, evalIdx - 1);
      const right = Math.min(n - 1, evalIdx + 1);
      return (y[right] - y[left]) / ((right - left) * step);
    }
    return coeffs[1] / step;
  };

  for (let i = 0; i < half; i += 1) {
    out[i] = computeAsymmetricBoundaryDerivative(i, 0);
  }
  for (let i = n - half; i < n; i += 1) {
    out[i] = computeAsymmetricBoundaryDerivative(i, n - effectiveWindow);
  }

  return { derivative: out, effectiveWindow, wasClamped };
}

function interpolateMonotoneGrid(
  xMono: readonly number[],
  yMono: readonly number[],
  xGrid: readonly number[],
): number[] {
  const m = xMono.length;
  const out = new Array<number>(xGrid.length);
  let cursor = 0;
  for (let j = 0; j < xGrid.length; j += 1) {
    const x = xGrid[j];
    if (x <= xMono[0]) {
      out[j] = yMono[0];
      continue;
    }
    if (x >= xMono[m - 1]) {
      out[j] = yMono[m - 1];
      continue;
    }
    while (cursor + 1 < m - 1 && xMono[cursor + 1] < x) {
      cursor += 1;
    }
    const x0 = xMono[cursor];
    const x1 = xMono[cursor + 1];
    const span = x1 - x0;
    const t = span > 1e-15 ? (x - x0) / span : 0;
    out[j] = yMono[cursor] + t * (yMono[cursor + 1] - yMono[cursor]);
  }
  return out;
}

function buildMonotoneEnvelope(
  orientedX: readonly number[],
  yValues: readonly number[],
  tieTol: number,
  reversalThreshold: number,
): { xMono: number[]; yMono: number[]; hadReversal: boolean } {
  const n = orientedX.length;
  if (n === 0) return { xMono: [], yMono: [], hadReversal: false };

  let hadReversal = false;
  let maxSeen = orientedX[0];
  const xMono: number[] = [orientedX[0]];
  const yMono: number[] = [yValues[0]];

  let i = 1;
  while (i < n - 1) {
    const x = orientedX[i];
    if (x < maxSeen - reversalThreshold) {
      hadReversal = true;
    }
    if (x <= maxSeen + tieTol) {
      i += 1;
      continue;
    }
    // Collapse exact/quantized flat tread around this new level
    let sumX = x;
    let sumY = yValues[i];
    let count = 1;
    let k = i + 1;
    while (k < n - 1 && Math.abs(orientedX[k] - x) <= tieTol) {
      sumX += orientedX[k];
      sumY += yValues[k];
      count += 1;
      k += 1;
    }
    const meanX = sumX / count;
    if (meanX > xMono[xMono.length - 1] + 1e-12) {
      xMono.push(meanX);
      yMono.push(sumY / count);
      maxSeen = Math.max(maxSeen, meanX);
    }
    i = k;
  }

  if (n > 1) {
    const lastX = orientedX[n - 1];
    const lastY = yValues[n - 1];
    if (lastX < maxSeen - reversalThreshold) {
      hadReversal = true;
    }
    if (lastX > xMono[xMono.length - 1] + 1e-12) {
      xMono.push(lastX);
      yMono.push(lastY);
    } else if (xMono.length >= 2) {
      // Preserve exact cumulative end capacity at the monotone upper bound
      yMono[yMono.length - 1] = lastY;
    }
  }

  return { xMono, yMono, hadReversal };
}

function detectIcaPeaksOnCurve(params: {
  cycleNumber: number;
  polarity: CyclePolarity;
  voltageGridV: readonly number[];
  signedOrDisplayDqDv: readonly number[];
  stepV: number;
  effectiveBinMv: number;
  prominenceRatio: number;
  heightUnit: 'mAh/(g·V)' | 'mAh/V';
  areaUnit: 'mAh/g' | 'mAh';
}): IcaPeakRow[] {
  const {
    cycleNumber,
    polarity,
    voltageGridV,
    signedOrDisplayDqDv,
    stepV,
    effectiveBinMv,
    prominenceRatio,
    heightUnit,
    areaUnit,
  } = params;
  const n = voltageGridV.length;
  if (n < 5) return [];

  const mag = signedOrDisplayDqDv.map((v) => Math.abs(v));
  let maxMag = 0;
  for (let i = 0; i < n; i += 1) {
    if (mag[i] > maxMag) maxMag = mag[i];
  }
  if (maxMag <= 1e-12) return [];

  const minProminence = Math.max(maxMag * Math.max(0.01, prominenceRatio), 1e-9);
  const candidates: Array<{ idx: number; prominence: number; baseLevel: number }> = [];

  for (let i = 1; i < n - 1; i += 1) {
    if (mag[i] < mag[i - 1]) continue;
    let rightSame = i;
    while (rightSame + 1 < n - 1 && Math.abs(mag[rightSame + 1] - mag[i]) <= 1e-12) {
      rightSame += 1;
    }
    if (mag[rightSame] <= mag[rightSame + 1]) {
      i = rightSame;
      continue;
    }
    const peakIdx = (i + rightSame) >> 1;
    const peakVal = mag[peakIdx];

    let leftMin = peakVal;
    for (let l = peakIdx - 1; l >= 0; l -= 1) {
      if (mag[l] > peakVal) break;
      if (mag[l] < leftMin) leftMin = mag[l];
    }
    let rightMin = peakVal;
    for (let r = peakIdx + 1; r < n; r += 1) {
      if (mag[r] > peakVal) break;
      if (mag[r] < rightMin) rightMin = mag[r];
    }
    const baseLevel = Math.max(leftMin, rightMin);
    const prominence = peakVal - baseLevel;
    if (prominence >= minProminence) {
      candidates.push({ idx: peakIdx, prominence, baseLevel });
    }
    i = rightSame;
  }

  // Merge peaks closer than max(8 mV, 2 * effectiveBinMv) keeping the taller one
  const minSepV = Math.max(0.008, 2 * (effectiveBinMv / 1000));
  candidates.sort((a, b) => mag[b.idx] - mag[a.idx]);
  const kept: Array<{ idx: number; prominence: number; baseLevel: number }> = [];
  for (const cand of candidates) {
    const tooClose = kept.some(
      (existing) => Math.abs(voltageGridV[existing.idx] - voltageGridV[cand.idx]) < minSepV,
    );
    if (!tooClose) kept.push(cand);
  }
  kept.sort((a, b) => voltageGridV[a.idx] - voltageGridV[b.idx]);

  // Valley boundaries between consecutive sorted peaks for peak area integration
  const valleyIndices: number[] = [0];
  for (let p = 0; p < kept.length - 1; p += 1) {
    let minIdx = kept[p].idx;
    let minVal = mag[minIdx];
    for (let k = kept[p].idx + 1; k <= kept[p + 1].idx; k += 1) {
      if (mag[k] < minVal) {
        minVal = mag[k];
        minIdx = k;
      }
    }
    valleyIndices.push(minIdx);
  }
  valleyIndices.push(n - 1);

  return kept.map((cand, orderIdx) => {
    const p = cand.idx;
    let refinedV = voltageGridV[p];
    let refinedMag = mag[p];
    if (p > 0 && p < n - 1) {
      const gL = mag[p - 1];
      const gC = mag[p];
      const gR = mag[p + 1];
      const denom = gL - 2 * gC + gR;
      if (denom < -1e-12) {
        const delta = Math.max(-0.5, Math.min(0.5, (gL - gR) / (2 * denom)));
        refinedV = voltageGridV[p] + delta * stepV;
        refinedMag = gC - 0.25 * (gL - gR) * delta;
      }
    }

    const halfTarget = cand.baseLevel < 0.5 * refinedMag ? 0.5 * refinedMag : cand.baseLevel + 0.5 * cand.prominence;
    let leftV = voltageGridV[valleyIndices[orderIdx]];
    for (let l = p; l > 0; l -= 1) {
      if (mag[l - 1] <= halfTarget && mag[l] >= halfTarget) {
        const denom = mag[l] - mag[l - 1];
        const frac = denom > 1e-12 ? (halfTarget - mag[l - 1]) / denom : 0;
        leftV = voltageGridV[l - 1] + frac * (voltageGridV[l] - voltageGridV[l - 1]);
        break;
      }
    }
    let rightV = voltageGridV[valleyIndices[orderIdx + 1]];
    for (let r = p; r < n - 1; r += 1) {
      if (mag[r + 1] <= halfTarget && mag[r] >= halfTarget) {
        const denom = mag[r] - mag[r + 1];
        const frac = denom > 1e-12 ? (mag[r] - halfTarget) / denom : 1;
        rightV = voltageGridV[r] + frac * (voltageGridV[r + 1] - voltageGridV[r]);
        break;
      }
    }

    let area = 0;
    const iStart = valleyIndices[orderIdx];
    const iEnd = valleyIndices[orderIdx + 1];
    for (let k = iStart + 1; k <= iEnd; k += 1) {
      area += 0.5 * (mag[k] + mag[k - 1]) * (voltageGridV[k] - voltageGridV[k - 1]);
    }

    const sign = signedOrDisplayDqDv[p] < 0 ? -1 : 1;
    return {
      cycleNumber,
      polarity,
      peakOrder: orderIdx + 1,
      peakVoltageV: refinedV,
      peakHeight: sign * refinedMag,
      peakMagnitude: refinedMag,
      heightUnit,
      fwhmMv: Math.max(0, (rightV - leftV) * 1000),
      area,
      areaUnit,
      shiftMvVsRefCycle: null,
    };
  });
}

export function computeBranchIcaDva(
  branch: CycleBranchTrace,
  options: BranchIcaDvaOptions = {},
): BranchIcaDvaCurve {
  const activeMassMg =
    options.activeMassMg !== undefined &&
    options.activeMassMg !== null &&
    Number.isFinite(options.activeMassMg) &&
    options.activeMassMg > 0
      ? options.activeMassMg
      : null;
  const massScaleToSpecific = activeMassMg !== null ? 1000 / activeMassMg : 1;
  const icaUnit: 'mAh/(g·V)' | 'mAh/V' = activeMassMg !== null ? 'mAh/(g·V)' : 'mAh/V';
  const capacityUnit: 'mAh/g' | 'mAh' = activeMassMg !== null ? 'mAh/g' : 'mAh';
  const dvaUnit: 'V·g/mAh' | 'V/mAh' = activeMassMg !== null ? 'V·g/mAh' : 'V/mAh';

  const requestedBinMv = Math.max(0.5, Math.min(50, Number.isFinite(options.requestedBinMv) ? options.requestedBinMv! : 4));
  const sgWindow: SavitzkyGolayWindow = options.sgWindow ?? 9;
  const magnitudeMode = options.magnitudeMode ?? false;
  const peakProminenceRatio = options.peakProminenceRatio ?? 0.04;

  const qcFlags: IcaQcFlag[] = [];
  const rawN = Math.min(branch.voltageV.length, branch.capacityMah.length, branch.currentMa.length);

  let ccEndExclusive = rawN;
  const resolvedCut = resolveBranchCvTailCutExclusive(branch);
  if (resolvedCut !== null && resolvedCut >= 2 && resolvedCut < rawN) {
    ccEndExclusive = resolvedCut;
  } else if (!branch.hasCvHoldTail) {
    const detectedCv = detectBranchCvHoldTail(
      branch.voltageV.slice(0, rawN),
      branch.currentMa.slice(0, rawN),
    );
    if (
      detectedCv.hasCvHoldTail &&
      detectedCv.cvTailStartIndex !== null &&
      detectedCv.cvTailStartIndex >= 2 &&
      detectedCv.cvTailStartIndex < rawN
    ) {
      ccEndExclusive = detectedCv.cvTailStartIndex;
    }
  }
  const strippedCvPoints = Math.max(0, rawN - ccEndExclusive);
  if (strippedCvPoints > 0) {
    qcFlags.push('cv_hold_stripped');
  }

  const ccVoltages = branch.voltageV.slice(0, ccEndExclusive);
  const ccCapScaled = branch.capacityMah.slice(0, ccEndExclusive).map((q) => q * massScaleToSpecific);

  const deltaVQuantV = estimateVoltageQuantizationV(ccVoltages);
  const deltaVQuantMv = deltaVQuantV * 1000;
  let ccMinV = Infinity;
  let ccMaxV = -Infinity;
  for (let i = 0; i < ccVoltages.length; i += 1) {
    if (ccVoltages[i] < ccMinV) ccMinV = ccVoltages[i];
    if (ccVoltages[i] > ccMaxV) ccMaxV = ccVoltages[i];
  }
  const ccSpanMv = Number.isFinite(ccMaxV - ccMinV) ? Math.max(0, (ccMaxV - ccMinV) * 1000) : 0;
  const maxGridSafeBinMv = ccSpanMv > 0 ? ccSpanMv / 4 : requestedBinMv;
  const minSafeBinMv =
    ccVoltages.length >= 12 && deltaVQuantMv > 0
      ? Math.min(2.5 * deltaVQuantMv, maxGridSafeBinMv)
      : requestedBinMv;
  const effectiveBinMv =
    maxGridSafeBinMv > 0
      ? Math.min(maxGridSafeBinMv, Math.max(requestedBinMv, minSafeBinMv))
      : requestedBinMv;
  if (effectiveBinMv > requestedBinMv + 1e-6) {
    qcFlags.push('voltage_quantization_widened');
  }

  if (ccVoltages.length < 3) {
    qcFlags.push('insufficient_points_for_derivative');
    return {
      cycleNumber: branch.cycleNumber,
      polarity: branch.polarity,
      requestedBinMv,
      effectiveBinMv,
      deltaVQuantMv,
      effectiveSgWindow: 0,
      strippedCvPoints,
      voltageGridV: [],
      dQdV: [],
      icaUnit,
      capacityGridQ: [],
      capacityUnit,
      dVdQ: [],
      dvaUnit,
      peaks: [],
      qcFlags,
    };
  }

  // Oriented voltage increases along the half-cycle progression
  const isIncreasingV = ccVoltages[ccVoltages.length - 1] >= ccVoltages[0];
  const dir = isIncreasingV ? 1 : -1;
  const orientedV = ccVoltages.map((v) => dir * v);
  const tieTolV = Math.max(0.25 * deltaVQuantV, 1e-7);
  const reversalTolV = Math.max(5 * deltaVQuantV, 0.005);

  const { xMono: uMono, yMono: qOnU, hadReversal } = buildMonotoneEnvelope(
    orientedV,
    ccCapScaled,
    tieTolV,
    reversalTolV,
  );
  if (hadReversal) {
    qcFlags.push('non_monotone_voltage_reversal');
  }

  // Convert monotone envelope onto strictly increasing physical voltage [vMin .. vMax]
  let vAsc: number[];
  let qAtVAsc: number[];
  if (isIncreasingV) {
    vAsc = uMono;
    qAtVAsc = qOnU;
  } else {
    // Discharge: u = -V increased from -vMax to -vMin while q_dchg increased from 0 to Q_tot.
    // Reversing gives strictly increasing V from vMin to vMax while q_dchg decreases from Q_tot to 0,
    // so d(q_dchg)/dV <= 0 naturally!
    vAsc = new Array<number>(uMono.length);
    qAtVAsc = new Array<number>(qOnU.length);
    for (let i = 0; i < uMono.length; i += 1) {
      const rev = uMono.length - 1 - i;
      vAsc[i] = -uMono[rev];
      qAtVAsc[i] = qOnU[rev];
    }
  }

  const vMin = vAsc[0];
  const vMax = vAsc[vAsc.length - 1];
  const spanV = vMax - vMin;
  const binV = effectiveBinMv / 1000;

  if (vAsc.length < 2 || !Number.isFinite(spanV) || spanV < Math.max(2 * binV, 1e-4)) {
    qcFlags.push('insufficient_points_for_derivative');
    return {
      cycleNumber: branch.cycleNumber,
      polarity: branch.polarity,
      requestedBinMv,
      effectiveBinMv,
      deltaVQuantMv,
      effectiveSgWindow: 0,
      strippedCvPoints,
      voltageGridV: [],
      dQdV: [],
      icaUnit,
      capacityGridQ: [],
      capacityUnit,
      dVdQ: [],
      dvaUnit,
      peaks: [],
      qcFlags,
    };
  }

  const nGridV = Math.max(5, Math.min(4000, Math.round(spanV / binV) + 1));
  const stepV = spanV / (nGridV - 1);
  const voltageGridV = Array.from({ length: nGridV }, (_, idx) =>
    idx === nGridV - 1 ? vMax : vMin + idx * stepV,
  );
  const qGrid = interpolateMonotoneGrid(vAsc, qAtVAsc, voltageGridV);
  const sgIca = savitzkyGolayFirstDerivativeUniform(qGrid, stepV, sgWindow);
  if (sgIca.wasClamped && !qcFlags.includes('sg_window_clamped')) {
    qcFlags.push('sg_window_clamped');
  }

  // Strictly preserve true mathematical derivative sign dQ_branch/dV unless magnitudeMode is enabled
  const dQdV = magnitudeMode
    ? sgIca.derivative.map((val) => Math.abs(val))
    : sgIca.derivative;

  // DVA: dV/dQ on uniform branch-capacity grid
  const { xMono: qMono, yMono: vOnQ } = buildMonotoneEnvelope(ccCapScaled, ccVoltages, 1e-9, Infinity);
  let capacityGridQ: number[] = [];
  let dVdQ: number[] = [];
  const qSpan = qMono.length >= 2 ? qMono[qMono.length - 1] - qMono[0] : 0;
  if (qMono.length >= 3 && qSpan > 1e-9) {
    let nGridQ: number;
    if (options.dvaBinMah !== undefined && options.dvaBinMah !== null && options.dvaBinMah > 0) {
      const requestedStepQ = options.dvaBinMah * massScaleToSpecific;
      nGridQ = Math.max(7, Math.min(800, Math.round(qSpan / requestedStepQ) + 1));
    } else {
      nGridQ = Math.max(15, Math.min(241, qMono.length));
    }
    const qMin = qMono[0];
    const qMax = qMono[qMono.length - 1];
    const stepQ = (qMax - qMin) / (nGridQ - 1);
    capacityGridQ = Array.from({ length: nGridQ }, (_, idx) =>
      idx === nGridQ - 1 ? qMax : qMin + idx * stepQ,
    );
    const vGridOnQ = interpolateMonotoneGrid(qMono, vOnQ, capacityGridQ);
    const sgDva = savitzkyGolayFirstDerivativeUniform(vGridOnQ, stepQ, sgWindow);
    dVdQ = sgDva.derivative.map((val) => (magnitudeMode ? Math.abs(val) : val));
  }

  const peaks = detectIcaPeaksOnCurve({
    cycleNumber: branch.cycleNumber,
    polarity: branch.polarity,
    voltageGridV,
    signedOrDisplayDqDv: dQdV,
    stepV,
    effectiveBinMv,
    prominenceRatio: peakProminenceRatio,
    heightUnit: icaUnit,
    areaUnit: capacityUnit,
  });

  return {
    cycleNumber: branch.cycleNumber,
    polarity: branch.polarity,
    requestedBinMv,
    effectiveBinMv,
    deltaVQuantMv,
    effectiveSgWindow: sgIca.effectiveWindow,
    strippedCvPoints,
    voltageGridV,
    dQdV,
    icaUnit,
    capacityGridQ,
    capacityUnit,
    dVdQ,
    dvaUnit,
    peaks,
    qcFlags,
  };
}

/**
 * Annotates peak voltage shift (mV) across cycles relative to the earliest selected cycle
 * that contains peaks of the same polarity.
 */
export function attachMultiCyclePeakShifts(curves: BranchIcaDvaCurve[]): IcaPeakRow[] {
  const refPeaksByPolarity = new Map<CyclePolarity, IcaPeakRow[]>();
  const sortedCurves = [...curves].sort((a, b) =>
    a.cycleNumber !== b.cycleNumber
      ? a.cycleNumber - b.cycleNumber
      : a.polarity.localeCompare(b.polarity),
  );

  for (const curve of sortedCurves) {
    if (curve.peaks.length > 0 && !refPeaksByPolarity.has(curve.polarity)) {
      refPeaksByPolarity.set(curve.polarity, curve.peaks);
    }
  }

  const allPeaks: IcaPeakRow[] = [];
  for (const curve of sortedCurves) {
    const refPeaks = refPeaksByPolarity.get(curve.polarity) ?? [];
    const updatedPeaks = curve.peaks.map((peak) => {
      if (refPeaks.length === 0) return peak;
      if (refPeaks[0].cycleNumber === peak.cycleNumber) {
        return { ...peak, shiftMvVsRefCycle: 0 };
      }
      // Prefer same peakOrder when peak counts match and stay within 350 mV; otherwise nearest peak within 350 mV
      const byOrder = refPeaks.find((r) => r.peakOrder === peak.peakOrder);
      if (byOrder && Math.abs(peak.peakVoltageV - byOrder.peakVoltageV) <= 0.35) {
        return {
          ...peak,
          shiftMvVsRefCycle: (peak.peakVoltageV - byOrder.peakVoltageV) * 1000,
        };
      }
      let nearest: IcaPeakRow | null = null;
      let bestDist = Infinity;
      for (const r of refPeaks) {
        const d = Math.abs(peak.peakVoltageV - r.peakVoltageV);
        if (d < bestDist) {
          bestDist = d;
          nearest = r;
        }
      }
      return {
        ...peak,
        shiftMvVsRefCycle:
          nearest && bestDist <= 0.35 ? (peak.peakVoltageV - nearest.peakVoltageV) * 1000 : null,
      };
    });
    curve.peaks = updatedPeaks;
    for (let k = 0; k < updatedPeaks.length; k += 1) {
      allPeaks.push(updatedPeaks[k]);
    }
  }
  return allPeaks;
}
