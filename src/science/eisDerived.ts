import { linearRegression } from './math/statistics';

export const FARADAY_C_PER_MOL = 96485.33212;
export const GAS_CONSTANT_J_PER_MOL_K = 8.314462618;
export const CELSIUS_TO_KELVIN_OFFSET = 273.15;
const TWO_PI = 2 * Math.PI;
const MIN_IMPEDANCE_MOD_SQ_OHM2 = 1e-24;

export type LengthUnit = 'um' | 'mm' | 'cm' | 'm';
export type AreaUnit = 'mm2' | 'cm2' | 'm2';
export type ConcentrationUnit = 'mol_L' | 'mol_cm3' | 'mol_m3';
export type DerivedQcStatus = 'pass' | 'review' | 'rejected';

const LENGTH_TO_M: Record<LengthUnit, number> = { um: 1e-6, mm: 1e-3, cm: 1e-2, m: 1 };
const AREA_TO_M2: Record<AreaUnit, number> = { mm2: 1e-6, cm2: 1e-4, m2: 1 };
const CONC_TO_MOL_M3: Record<ConcentrationUnit, number> = { mol_L: 1e3, mol_cm3: 1e6, mol_m3: 1 };

export const lengthToMeters = (value: number, unit: LengthUnit): number => value * LENGTH_TO_M[unit];
export const lengthToCm = (value: number, unit: LengthUnit): number => lengthToMeters(value, unit) * 100;
export const areaToSquareMeters = (value: number, unit: AreaUnit): number => value * AREA_TO_M2[unit];
export const areaToCm2 = (value: number, unit: AreaUnit): number => areaToSquareMeters(value, unit) * 1e4;
export const concentrationToMolPerM3 = (value: number, unit: ConcentrationUnit): number =>
  value * CONC_TO_MOL_M3[unit];
export const celsiusToKelvin = (temperatureC: number): number => temperatureC + CELSIUS_TO_KELVIN_OFFSET;
export const diffusivityM2sToCm2s = (dM2PerS: number): number => dM2PerS * 1e4;
export const conductivitySmToMsCm = (sigmaSPerM: number): number => sigmaSPerM * 10;
export const conductivitySmToSCm = (sigmaSPerM: number): number => sigmaSPerM * 0.01;

function toIndexSet(indices?: ReadonlySet<number> | readonly number[] | null): ReadonlySet<number> {
  if (!indices) return new Set<number>();
  return indices instanceof Set ? indices : new Set<number>(indices as readonly number[]);
}

const finiteOrNull = (v: number | null | undefined): number | null =>
  v !== null && v !== undefined && Number.isFinite(v) ? v : null;

export type WarburgDiffusivityMode = 'thermodynamic_slope' | 'ideal_dilute';
export type WarburgApproximationTag = 'general_host_thermodynamic' | 'ideal_nernstian' | 'none';
export type WarburgQcCode =
  | 'insufficient_points'
  | 'degenerate_frequency_span'
  | 'insufficient_frequency_span'
  | 'non_positive_real_slope'
  | 'low_real_r_squared'
  | 'low_imag_r_squared'
  | 'non_warburg_phase_dispersion'
  | 'non_stationary_warburg_slope'
  | 'unphysical_real_intercept'
  | 'excessive_imag_intercept'
  | 'blocking_capacitive_tail'
  | 'semicircle_overlap_tail'
  | 'missing_electrode_area'
  | 'missing_electron_count'
  | 'missing_thermodynamic_slope'
  | 'missing_concentration'
  | 'missing_temperature'
  | 'moderate_slope_asymmetry'
  | 'moderate_linearity'
  | 'high_endpoint_sensitivity';

export interface WarburgDiffusionInput {
  freqHz: readonly number[];
  zRealOhm: readonly number[];
  zImagOhm: readonly number[];
  fMinHz?: number | null;
  fMaxHz?: number | null;
  excludedIndices?: ReadonlySet<number> | readonly number[] | null;
  mode?: WarburgDiffusivityMode;
  areaM2?: number | null;
  areaCm2?: number | null;
  electronCount?: number | null;
  absDeDcVm3PerMol?: number | null;
  temperatureK?: number | null;
  concentrationMolPerM3?: number | null;
}

export interface WarburgRegressionPoint {
  specIndex: number;
  freqHz: number;
  omegaRadPerS: number;
  invSqrtOmegaS05: number;
  zRealOhm: number;
  negZImagOhm: number;
  fittedZRealOhm: number | null;
  fittedNegZImagOhm: number | null;
  residualRealOhm: number | null;
  residualImagOhm: number | null;
}

export interface WarburgDiffusionResult {
  mode: WarburgDiffusivityMode;
  approximation: WarburgApproximationTag;
  points: WarburgRegressionPoint[];
  effectiveFMinHz: number | null;
  effectiveFMaxHz: number | null;
  sigmaRealOhmS05: number | null;
  sigmaImagOhmS05: number | null;
  interceptRealOhm: number | null;
  interceptImagOhm: number | null;
  rSquaredReal: number | null;
  rSquaredImag: number | null;
  slopeSeRealOhmS05: number | null;
  slopeSeImagOhmS05: number | null;
  slopeRatio: number | null;
  warburgAngleDeg: number | null;
  meanPhaseDeviationDeg: number | null;
  endpointSensitivityRel: number | null;
  diffusivityM2PerS: number | null;
  diffusivityCm2PerS: number | null;
  qcStatus: DerivedQcStatus;
  qcCodes: WarburgQcCode[];
  qcMessages: string[];
}

export function computeWarburgDiffusion(input: WarburgDiffusionInput): WarburgDiffusionResult {
  const mode: WarburgDiffusivityMode = input.mode ?? 'ideal_dilute';
  const excluded = toIndexSet(input.excludedIndices);
  const fMin = finiteOrNull(input.fMinHz);
  const fMax = finiteOrNull(input.fMaxHz);
  const nTotal = Math.min(input.freqHz.length, input.zRealOhm.length, input.zImagOhm.length);

  const rawPts: Array<{ specIndex: number; freqHz: number; omegaRadPerS: number; invSqrtOmegaS05: number; zRealOhm: number; negZImagOhm: number }> = [];
  for (let i = 0; i < nTotal; i += 1) {
    const f = input.freqHz[i];
    const zr = input.zRealOhm[i];
    const zi = input.zImagOhm[i];
    if (excluded.has(i) || !Number.isFinite(f) || f <= 0 || !Number.isFinite(zr) || !Number.isFinite(zi)) continue;
    if ((fMin !== null && f < fMin) || (fMax !== null && f > fMax)) continue;
    const omega = TWO_PI * f;
    rawPts.push({ specIndex: i, freqHz: f, omegaRadPerS: omega, invSqrtOmegaS05: 1 / Math.sqrt(omega), zRealOhm: zr, negZImagOhm: -zi });
  }
  rawPts.sort((a, b) => a.invSqrtOmegaS05 - b.invSqrtOmegaS05);

  const xs = rawPts.map((p) => p.invSqrtOmegaS05);
  const ysReal = rawPts.map((p) => p.zRealOhm);
  const ysImag = rawPts.map((p) => p.negZImagOhm);
  const regReal = rawPts.length >= 2 ? linearRegression(xs, ysReal) : null;
  const regImag = rawPts.length >= 2 ? linearRegression(xs, ysImag) : null;

  const points: WarburgRegressionPoint[] = rawPts.map((p, idx) => ({
    ...p,
    fittedZRealOhm: regReal ? regReal.predicted[idx] : null,
    fittedNegZImagOhm: regImag ? regImag.predicted[idx] : null,
    residualRealOhm: regReal ? regReal.residuals[idx] : null,
    residualImagOhm: regImag ? regImag.residuals[idx] : null,
  }));

  const sigmaReal = regReal ? regReal.slope : null;
  const sigmaImag = regImag ? regImag.slope : null;
  const rSquaredReal = regReal ? Math.max(0, Math.min(1, regReal.rSquared)) : null;
  const rSquaredImag = regImag ? Math.max(0, Math.min(1, regImag.rSquared)) : null;
  const slopeRatio =
    sigmaReal !== null && sigmaImag !== null && sigmaReal > 0
      ? sigmaImag / sigmaReal
      : sigmaReal === 0 && sigmaImag !== null && sigmaImag > 0
        ? Number.POSITIVE_INFINITY
        : null;
  const warburgAngleDeg =
    sigmaReal !== null && sigmaImag !== null ? (Math.atan2(sigmaImag, sigmaReal) * 180) / Math.PI : null;

  let meanPhaseDeviationDeg: number | null = null;
  let maxSegPhaseDevDeg = 0;
  let segAngleSpreadDeg = 0;
  let hasNonMonotoneStep = false;
  if (rawPts.length >= 2) {
    let devSum = 0;
    let devCount = 0;
    let minSegAng = Number.POSITIVE_INFINITY;
    let maxSegAng = Number.NEGATIVE_INFINITY;
    for (let k = 0; k < rawPts.length - 1; k += 1) {
      const dZr = rawPts[k + 1].zRealOhm - rawPts[k].zRealOhm;
      const dNegZi = rawPts[k + 1].negZImagOhm - rawPts[k].negZImagOhm;
      if (dZr <= 0 || dNegZi <= 0) {
        hasNonMonotoneStep = true;
      }
      if (Math.hypot(dZr, dNegZi) > 1e-15) {
        const segAng = (Math.atan2(dNegZi, dZr) * 180) / Math.PI;
        if (segAng < minSegAng) minSegAng = segAng;
        if (segAng > maxSegAng) maxSegAng = segAng;
        const segDev = Math.abs(segAng - 45);
        devSum += segDev;
        if (segDev > maxSegPhaseDevDeg) maxSegPhaseDevDeg = segDev;
        devCount += 1;
      }
    }
    if (devCount > 0) {
      meanPhaseDeviationDeg = devSum / devCount;
      segAngleSpreadDeg = devCount >= 2 ? maxSegAng - minSegAng : 0;
    }
  }

  const effFMax = rawPts.length > 0 ? rawPts[0].freqHz : null;
  const effFMin = rawPts.length > 0 ? rawPts[rawPts.length - 1].freqHz : null;
  const freqSpanDecades =
    effFMin !== null && effFMax !== null && effFMin > 0 && effFMax > effFMin
      ? Math.log10(effFMax / effFMin)
      : 0;

  let endpointSensitivityRel: number | null = null;
  if (rawPts.length >= 4 && sigmaReal !== null && sigmaReal > 0 && sigmaImag !== null && sigmaImag > 0) {
    const dropHighRe = linearRegression(xs.slice(1), ysReal.slice(1));
    const dropLowRe = linearRegression(xs.slice(0, -1), ysReal.slice(0, -1));
    const dropHighIm = linearRegression(xs.slice(1), ysImag.slice(1));
    const dropLowIm = linearRegression(xs.slice(0, -1), ysImag.slice(0, -1));
    if (dropHighRe && dropLowRe && dropHighIm && dropLowIm) {
      endpointSensitivityRel = Math.max(
        Math.abs(dropHighRe.slope - sigmaReal) / sigmaReal,
        Math.abs(dropLowRe.slope - sigmaReal) / sigmaReal,
        Math.abs(dropHighIm.slope - sigmaImag) / sigmaImag,
        Math.abs(dropLowIm.slope - sigmaImag) / sigmaImag,
      );
    }
  }

  const qcCodes: WarburgQcCode[] = [];
  const qcMessages: string[] = [];
  let hardRejected = false;
  const reject = (c: WarburgQcCode, m: string) => {
    hardRejected = true;
    qcCodes.push(c);
    qcMessages.push(m);
  };
  const warn = (c: WarburgQcCode, m: string) => {
    qcCodes.push(c);
    qcMessages.push(m);
  };

  if (rawPts.length < 4) {
    reject('insufficient_points', '低频窗口有效频点数少于 4 个，已拒算扩散系数。');
  } else if (!regReal || !regImag) {
    reject('degenerate_frequency_span', '低频窗口频点重合，无法执行线性回归。');
  } else {
    const minRequiredR2 = rawPts.length <= 5 ? 0.995 : 0.985;
    const dxSpan = xs[xs.length - 1] - xs[0];
    if (freqSpanDecades < 0.5) {
      reject(
        'insufficient_frequency_span',
        `低频窗口频率跨度仅 ${freqSpanDecades.toFixed(2)} decades (< 0.50 decades)，无法排除 RC 半圆局部弦线或阻塞电容过渡段，已拒算扩散系数。`,
      );
    }
    if (sigmaReal === null || sigmaReal <= 0 || sigmaImag === null || sigmaImag <= 0) {
      reject('non_positive_real_slope', '实部或负虚部 Warburg 斜率 ≤ 0，不满足半无限扩散单调递增特征，已拒算。');
    }
    if (rSquaredReal !== null && rSquaredReal < minRequiredR2) {
      reject('low_real_r_squared', `Z′ 对 ω^(-1/2) 线性度不足 (R² = ${rSquaredReal.toFixed(4)} < ${minRequiredR2})。`);
    }
    if (rSquaredImag !== null && rSquaredImag < minRequiredR2) {
      reject('low_imag_r_squared', `−Z″ 对 ω^(-1/2) 线性度不足 (R² = ${rSquaredImag.toFixed(4)} < ${minRequiredR2})。`);
    }
    if (slopeRatio !== null && slopeRatio > 1.22) {
      reject(
        'blocking_capacitive_tail',
        `虚实斜率比 σ_imag/σ_real = ${Number.isFinite(slopeRatio) ? slopeRatio.toFixed(2) : '∞'} > 1.22，呈阻塞电容尾特征，已拒算扩散系数。`,
      );
    } else if (slopeRatio !== null && slopeRatio < 0.82) {
      reject(
        'semicircle_overlap_tail',
        `虚实斜率比 σ_imag/σ_real = ${slopeRatio.toFixed(2)} < 0.82，呈 RC 半圆重叠主导，已拒算扩散系数。`,
      );
    }
    if (hasNonMonotoneStep || maxSegPhaseDevDeg > 10 || segAngleSpreadDeg > 8) {
      reject(
        'non_warburg_phase_dispersion',
        `窗口内相邻频点微分阻抗角偏离 45° 达 ${maxSegPhaseDevDeg.toFixed(1)}° 或弯曲漂移 ${segAngleSpreadDeg.toFixed(1)}° (> 8°)，不符合恒斜率 Warburg 扩散，已拒算。`,
      );
    }
    if (endpointSensitivityRel !== null && endpointSensitivityRel > 0.12) {
      reject(
        'non_stationary_warburg_slope',
        `剔除窗口端点后 Warburg 斜率波动 ${(endpointSensitivityRel * 100).toFixed(1)}% (> 12%)，曲线存在显著非扩散曲率，已拒算。`,
      );
    }
    if (sigmaReal !== null && sigmaReal > 0 && dxSpan > 0 && regReal.intercept < -0.05 * sigmaReal * dxSpan) {
      reject(
        'unphysical_real_intercept',
        `实轴回归截距为显著负值 (${regReal.intercept.toFixed(2)} Ω)，系 RC 半圆陡弦投影伪影而非欧姆+电荷转移截距，已拒算。`,
      );
    }
    if (sigmaImag !== null && sigmaImag > 0 && dxSpan > 0 && Math.abs(regImag.intercept) > 0.2 * sigmaImag * dxSpan) {
      reject(
        'excessive_imag_intercept',
        `负虚部回归截距偏离零点过大 (${regImag.intercept.toFixed(2)} Ω)，不符合 −Z″ = σ_W·ω^(-1/2) 渐近律，已拒算。`,
      );
    }
  }

  const areaM2In = finiteOrNull(input.areaM2);
  const areaCm2In = finiteOrNull(input.areaCm2);
  const resolvedAreaM2 =
    areaM2In !== null ? areaM2In : areaCm2In !== null ? areaToSquareMeters(areaCm2In, 'cm2') : null;
  const resolvedN = finiteOrNull(input.electronCount);
  const absDeDc = finiteOrNull(input.absDeDcVm3PerMol);
  const conc = finiteOrNull(input.concentrationMolPerM3);
  const tempK = finiteOrNull(input.temperatureK);

  let missingParam = false;
  if (resolvedAreaM2 === null || resolvedAreaM2 <= 0) {
    missingParam = true;
    warn('missing_electrode_area', '缺少有效电极面积 A (> 0)，仅保留 Warburg 斜率 σ_W。');
  }
  if (resolvedN === null || resolvedN <= 0) {
    missingParam = true;
    warn('missing_electron_count', '缺少转移电子数 n (> 0)，暂不换算扩散系数 D。');
  }
  if (mode === 'thermodynamic_slope') {
    if (absDeDc === null || absDeDc <= 0) {
      missingParam = true;
      warn('missing_thermodynamic_slope', '缺少热力学斜率 |dE_eq/dc| (> 0)，仅保留 Warburg 斜率 σ_W。');
    }
  } else {
    if (conc === null || conc <= 0) {
      missingParam = true;
      warn('missing_concentration', '缺少体相活性浓度 c (> 0)，仅保留 Warburg 斜率 σ_W。');
    }
    if (tempK === null || tempK <= 0) {
      missingParam = true;
      warn('missing_temperature', '缺少绝对温度 T (> 0 K)，仅保留 Warburg 斜率 σ_W。');
    }
  }

  if (!hardRejected) {
    if (slopeRatio !== null && (slopeRatio < 0.85 || slopeRatio > 1.18)) {
      warn('moderate_slope_asymmetry', `虚实斜率比 σ_imag/σ_real = ${slopeRatio.toFixed(2)} 偏离理想 1.00。`);
    }
    if ((rSquaredReal !== null && rSquaredReal < 0.99) || (rSquaredImag !== null && rSquaredImag < 0.99) || maxSegPhaseDevDeg > 8) {
      warn('moderate_linearity', '实部/虚部线性拟合 R² 或局部微分相位角存在轻度偏离，建议复核低频窗口。');
    }
    if (endpointSensitivityRel !== null && endpointSensitivityRel > 0.12) {
      warn('high_endpoint_sensitivity', `剔除窗口端点后 σ_W 波动 ${(endpointSensitivityRel * 100).toFixed(1)}%。`);
    }
  }

  let diffusivityM2PerS: number | null = null;
  let diffusivityCm2PerS: number | null = null;
  let approximation: WarburgApproximationTag = 'none';

  if (!hardRejected && !missingParam && sigmaReal !== null && sigmaReal > 0) {
    const area = resolvedAreaM2 as number;
    const nEl = resolvedN as number;
    if (mode === 'thermodynamic_slope') {
      const ratio = (absDeDc as number) / (nEl * FARADAY_C_PER_MOL * area * sigmaReal);
      diffusivityM2PerS = 0.5 * ratio * ratio;
      approximation = 'general_host_thermodynamic';
    } else {
      const denom = area * nEl * nEl * FARADAY_C_PER_MOL * FARADAY_C_PER_MOL * (conc as number) * sigmaReal;
      const ratio = (GAS_CONSTANT_J_PER_MOL_K * (tempK as number)) / denom;
      diffusivityM2PerS = 0.5 * ratio * ratio;
      approximation = 'ideal_nernstian';
    }
    if (Number.isFinite(diffusivityM2PerS) && diffusivityM2PerS > 0) {
      diffusivityCm2PerS = diffusivityM2sToCm2s(diffusivityM2PerS);
    } else {
      diffusivityM2PerS = null;
    }
  }

  return {
    mode, approximation, points,
    effectiveFMinHz: rawPts.length > 0 ? rawPts[rawPts.length - 1].freqHz : null,
    effectiveFMaxHz: rawPts.length > 0 ? rawPts[0].freqHz : null,
    sigmaRealOhmS05: sigmaReal, sigmaImagOhmS05: sigmaImag,
    interceptRealOhm: regReal ? regReal.intercept : null,
    interceptImagOhm: regImag ? regImag.intercept : null,
    rSquaredReal, rSquaredImag,
    slopeSeRealOhmS05: regReal && Number.isFinite(regReal.slopeStandardError) ? regReal.slopeStandardError : null,
    slopeSeImagOhmS05: regImag && Number.isFinite(regImag.slopeStandardError) ? regImag.slopeStandardError : null,
    slopeRatio, warburgAngleDeg, meanPhaseDeviationDeg, endpointSensitivityRel,
    diffusivityM2PerS, diffusivityCm2PerS,
    qcStatus: hardRejected ? 'rejected' : qcCodes.length > 0 ? 'review' : 'pass',
    qcCodes, qcMessages,
  };
}

export type BrugUnavailableReason = 'missing_series_resistance' | 'invalid_branch_parameters';

export interface BranchEffectiveCapacitanceInput {
  branchId?: string; branchLabel?: string; rsEffOhm?: number | null; rsEffSource?: string;
  rpOhm: number; qValue: number; alpha: number; areaCm2?: number | null;
}

export interface BranchEffectiveCapacitanceResult {
  branchId: string; branchLabel: string; rsEffOhm: number | null; rsEffSource: string;
  rpOhm: number; qValue: number; alpha: number;
  cHsuMansfeldF: number | null; cHsuMansfeldUfPerCm2: number | null;
  tauHsuMansfeldS: number | null; characteristicFreqHz: number | null;
  cBrugF: number | null; cBrugUfPerCm2: number | null; tauBrugS: number | null;
  brugUnavailableReason: BrugUnavailableReason | null;
  strongDispersionWarning: boolean; qcStatus: DerivedQcStatus; qcMessage: string | null;
}

export function extractBranchEffectiveCapacitance(
  input: BranchEffectiveCapacitanceInput,
): BranchEffectiveCapacitanceResult {
  const branchId = input.branchId ?? 'custom';
  const branchLabel = input.branchLabel ?? 'R∥CPE 支路';
  const rsEffSource = input.rsEffSource ?? 'manual';
  const { rpOhm, qValue, alpha } = input;
  if (!(Number.isFinite(rpOhm) && rpOhm > 0 && Number.isFinite(qValue) && qValue > 0 && Number.isFinite(alpha) && alpha > 0 && alpha <= 1)) {
    return {
      branchId, branchLabel, rsEffOhm: null, rsEffSource, rpOhm, qValue, alpha,
      cHsuMansfeldF: null, cHsuMansfeldUfPerCm2: null, tauHsuMansfeldS: null, characteristicFreqHz: null,
      cBrugF: null, cBrugUfPerCm2: null, tauBrugS: null,
      brugUnavailableReason: 'invalid_branch_parameters',
      strongDispersionWarning: false, qcStatus: 'rejected',
      qcMessage: '支路参数不满足 Rp > 0、Q > 0 且 0 < α ≤ 1。',
    };
  }

  const cHsuMansfeldF = alpha === 1 ? qValue : Math.pow(qValue * Math.pow(rpOhm, 1 - alpha), 1 / alpha);
  const tauHsuMansfeldS = rpOhm * cHsuMansfeldF;
  const characteristicFreqHz = tauHsuMansfeldS > 0 ? 1 / (TWO_PI * tauHsuMansfeldS) : null;
  const rsIn = finiteOrNull(input.rsEffOhm);
  const resolvedRs = rsIn !== null && rsIn > 0 ? rsIn : null;
  const cBrugF =
    resolvedRs !== null
      ? alpha === 1
        ? qValue
        : Math.pow(qValue, 1 / alpha) * Math.pow(1 / resolvedRs + 1 / rpOhm, (alpha - 1) / alpha)
      : null;
  const tauBrugS = cBrugF !== null ? rpOhm * cBrugF : null;
  const brugUnavailableReason: BrugUnavailableReason | null = resolvedRs === null ? 'missing_series_resistance' : null;

  const areaIn = finiteOrNull(input.areaCm2);
  const validArea = areaIn !== null && areaIn > 0 ? areaIn : null;
  const strongDispersionWarning = alpha < 0.65;
  const qcStatus: DerivedQcStatus = strongDispersionWarning || brugUnavailableReason !== null ? 'review' : 'pass';
  const qcMessage = strongDispersionWarning
    ? 'CPE 指数 α < 0.65，界面呈强频散或多孔电极特征，等效集总电容近似仅供参考。'
    : brugUnavailableReason === 'missing_series_resistance'
      ? '缺少正值有效串联电阻 Rs_eff，已仅输出 Hsu–Mansfeld 有效电容。'
      : null;

  return {
    branchId, branchLabel, rsEffOhm: resolvedRs, rsEffSource, rpOhm, qValue, alpha,
    cHsuMansfeldF,
    cHsuMansfeldUfPerCm2: validArea !== null ? (cHsuMansfeldF * 1e6) / validArea : null,
    tauHsuMansfeldS, characteristicFreqHz, cBrugF,
    cBrugUfPerCm2: cBrugF !== null && validArea !== null ? (cBrugF * 1e6) / validArea : null,
    tauBrugS, brugUnavailableReason, strongDispersionWarning, qcStatus, qcMessage,
  };
}

type SimpleCustomAst =
  | { kind: 'elem'; elemKind: string; id: string }
  | { kind: 'series'; items: SimpleCustomAst[] }
  | { kind: 'parallel'; branches: SimpleCustomAst[] };

function flattenCustomAst(node: SimpleCustomAst): SimpleCustomAst {
  if (node.kind === 'elem') return node;
  if (node.kind === 'series') {
    const flat: SimpleCustomAst[] = [];
    for (const item of node.items) {
      const f = flattenCustomAst(item);
      if (f.kind === 'series') flat.push(...f.items);
      else flat.push(f);
    }
    return flat.length === 1 ? flat[0] : { kind: 'series', items: flat };
  }
  const flat: SimpleCustomAst[] = [];
  for (const br of node.branches) {
    const f = flattenCustomAst(br);
    if (f.kind === 'parallel') flat.push(...f.branches);
    else flat.push(f);
  }
  return flat.length === 1 ? flat[0] : { kind: 'parallel', branches: flat };
}

function classifyCustomElementToken(tok: string): string | null {
  const m = /^(tlmsf|tlmf|tlms|tlm|wo|ws|r|c|l|q|w)([A-Za-z0-9_]*)$/i.exec(tok);
  if (!m) return null;
  const pfx = m[1].toLowerCase();
  const map: Record<string, string> = {
    tlmsf: 'Tlmsf', tlmf: 'Tlmf', tlms: 'Tlms', tlm: 'Tlm',
    wo: 'Wo', ws: 'Ws', r: 'R', c: 'C', l: 'L', q: 'Q', w: 'W',
  };
  return map[pfx] ?? null;
}

function stripCustomPrefix(modelKey: string): string | null {
  if (modelKey.startsWith('custom:')) return modelKey.slice('custom:'.length).trim();
  if (modelKey.startsWith('CUSTOM:')) return modelKey.slice('CUSTOM:'.length).trim();
  return null;
}

const MAX_CUSTOM_AST_DEPTH = 32;
const MAX_CUSTOM_AST_NODES = 64;

function parseSimpleCustomAst(rawBody: string): SimpleCustomAst | null {
  const tokens = rawBody.match(/parallel|shared|\|\||[@+\-(),]|[A-Za-z][A-Za-z0-9_]*/gi);
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;
  let depth = 0;
  let nodeCount = 0;
  const bumpNode = (): boolean => {
    nodeCount += 1;
    return nodeCount <= MAX_CUSTOM_AST_NODES;
  };
  const parseSeries = (): SimpleCustomAst | null => {
    if (depth > MAX_CUSTOM_AST_DEPTH) return null;
    const first = parseParallel();
    if (!first) return null;
    const items = [first];
    while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
      pos += 1;
      const next = parseParallel();
      if (!next) return null;
      items.push(next);
    }
    if (items.length === 1) return items[0];
    if (!bumpNode()) return null;
    return { kind: 'series', items };
  };
  const parseParallel = (): SimpleCustomAst | null => {
    const first = parsePrimary();
    if (!first) return null;
    const branches = [first];
    while (pos < tokens.length && tokens[pos] === '||') {
      pos += 1;
      const next = parsePrimary();
      if (!next) return null;
      branches.push(next);
    }
    if (branches.length === 1) return branches[0];
    if (!bumpNode()) return null;
    return { kind: 'parallel', branches };
  };
  const parsePrimary = (): SimpleCustomAst | null => {
    const tok = tokens[pos];
    if (!tok) return null;
    if (tok.toLowerCase() === 'parallel' && tokens[pos + 1] === '(') {
      pos += 2;
      depth += 1;
      if (depth > MAX_CUSTOM_AST_DEPTH) return null;
      const branches: SimpleCustomAst[] = [];
      const b0 = parseSeries();
      if (!b0) return null;
      branches.push(b0);
      while (tokens[pos] === ',') {
        pos += 1;
        const bi = parseSeries();
        if (!bi) return null;
        branches.push(bi);
      }
      depth -= 1;
      if (tokens[pos] !== ')' || branches.length < 2 || !bumpNode()) return null;
      pos += 1;
      return { kind: 'parallel', branches };
    }
    if (tok.toLowerCase() === 'shared' && tokens[pos + 1] === '(') {
      const id = tokens[pos + 2];
      const kind = id ? classifyCustomElementToken(id) : null;
      if (!id || !kind || tokens[pos + 3] !== ')' || !bumpNode()) return null;
      pos += 4;
      return { kind: 'elem', elemKind: kind, id };
    }
    if (tok === '@') {
      const id = tokens[pos + 1];
      const kind = id ? classifyCustomElementToken(id) : null;
      if (!id || !kind || !bumpNode()) return null;
      pos += 2;
      return { kind: 'elem', elemKind: kind, id };
    }
    if (tok === '(') {
      pos += 1;
      depth += 1;
      if (depth > MAX_CUSTOM_AST_DEPTH) return null;
      const inner = parseSeries();
      depth -= 1;
      if (!inner || tokens[pos] !== ')') return null;
      pos += 1;
      return inner;
    }
    const kind = classifyCustomElementToken(tok);
    if (!kind || !bumpNode()) return null;
    pos += 1;
    return { kind: 'elem', elemKind: kind, id: tok };
  };
  const ast = parseSeries();
  return ast && pos === tokens.length ? flattenCustomAst(ast) : null;
}

export function resolveTopSeriesRsFromFit(
  modelKey: string,
  parameters: Readonly<Record<string, number>>,
): number | null {
  const customBody = stripCustomPrefix(modelKey);
  if (customBody === null) {
    return Number.isFinite(parameters.Rs) && parameters.Rs > 0 ? parameters.Rs : null;
  }
  const ast = parseSimpleCustomAst(customBody);
  if (!ast) return Number.isFinite(parameters.Rs) && parameters.Rs > 0 ? parameters.Rs : null;
  const items = ast.kind === 'series' ? ast.items : [ast];
  let sum = 0;
  let found = false;
  for (const it of items) {
    if (it.kind === 'elem' && it.elemKind === 'R') {
      const v = parameters[it.id];
      if (Number.isFinite(v) && v > 0) {
        sum += v;
        found = true;
      }
    }
  }
  return found && sum > 0 ? sum : null;
}

export function resolveTopSeriesInductanceFromFit(
  modelKey: string,
  parameters: Readonly<Record<string, number>>,
): number | null {
  const customBody = stripCustomPrefix(modelKey);
  if (customBody === null) {
    return Number.isFinite(parameters.L) && parameters.L > 0 ? parameters.L : null;
  }
  const ast = parseSimpleCustomAst(customBody);
  if (!ast) return Number.isFinite(parameters.L) && parameters.L > 0 ? parameters.L : null;
  const items = ast.kind === 'series' ? ast.items : [ast];
  let sum = 0;
  let found = false;
  for (const it of items) {
    if (it.kind === 'elem' && it.elemKind === 'L') {
      const v = parameters[it.id];
      if (Number.isFinite(v) && v > 0) {
        sum += v;
        found = true;
      }
    }
  }
  return found && sum > 0 ? sum : null;
}

export function extractModelBranchesFromFit(
  modelKey: string,
  parameters: Readonly<Record<string, number>>,
  areaCm2?: number | null,
): BranchEffectiveCapacitanceResult[] {
  const rs = Number.isFinite(parameters.Rs) ? parameters.Rs : null;
  const out: BranchEffectiveCapacitanceResult[] = [];
  const customBody = stripCustomPrefix(modelKey);
  if (modelKey === 'zview_segmented_rq_rwo' && parameters.Rct !== undefined && parameters.CPE_T !== undefined && parameters.CPE_P !== undefined) {
    out.push(extractBranchEffectiveCapacitance({ branchId: 'ct', branchLabel: '电荷转移支路 (Rct∥CPE)', rsEffOhm: rs, rsEffSource: 'fit_Rs', rpOhm: parameters.Rct, qValue: parameters.CPE_T, alpha: parameters.CPE_P, areaCm2 }));
  } else if (modelKey === 'zview_blocking_rq_q' && parameters.Rct !== undefined && parameters.Q1 !== undefined && parameters.n1 !== undefined) {
    out.push(extractBranchEffectiveCapacitance({ branchId: 'ct', branchLabel: '主极化支路 (Rct∥Q1)', rsEffOhm: rs, rsEffSource: 'fit_Rs', rpOhm: parameters.Rct, qValue: parameters.Q1, alpha: parameters.n1, areaCm2 }));
  } else if (modelKey === 'zview_tlm_faradaic') {
    const rctVal = parameters.Rct ?? parameters.R_ct;
    if (rctVal !== undefined && parameters.Q_dl !== undefined && parameters.n_dl !== undefined) {
      out.push(extractBranchEffectiveCapacitance({ branchId: 'ct', branchLabel: '孔壁法拉第支路 (R_ct∥Q_dl)', rsEffOhm: rs, rsEffSource: 'fit_Rs', rpOhm: rctVal, qValue: parameters.Q_dl, alpha: parameters.n_dl, areaCm2 }));
    }
  } else if (modelKey === 'zview_double_rq_qrwo' || modelKey === 'zview_inductive_double_lrqqrwo') {
    if (parameters.Rsei !== undefined && parameters.Q1 !== undefined && parameters.n1 !== undefined) {
      out.push(extractBranchEffectiveCapacitance({ branchId: 'sei', branchLabel: '高频界面膜支路 (Rsei∥Q1)', rsEffOhm: rs, rsEffSource: 'fit_Rs', rpOhm: parameters.Rsei, qValue: parameters.Q1, alpha: parameters.n1, areaCm2 }));
    }
    const rctDbl = parameters.Rct ?? parameters.R_ct;
    if (rctDbl !== undefined && parameters.Q2 !== undefined && parameters.n2 !== undefined) {
      const rsPlusRsei = rs !== null && rs > 0 && Number.isFinite(parameters.Rsei) && parameters.Rsei >= 0 ? rs + parameters.Rsei : rs;
      out.push(extractBranchEffectiveCapacitance({ branchId: 'ct', branchLabel: '中频电荷转移支路 (Rct∥Q2)', rsEffOhm: rsPlusRsei, rsEffSource: rs !== null && Number.isFinite(parameters.Rsei) ? 'fit_Rs+Rsei' : 'fit_Rs', rpOhm: rctDbl, qValue: parameters.Q2, alpha: parameters.n2, areaCm2 }));
    }
  } else if (customBody !== null) {
    const ast = parseSimpleCustomAst(customBody);
    if (!ast) return out;
    const baseRs = resolveTopSeriesRsFromFit(modelKey, parameters);
    const pureDcResistance = (node: SimpleCustomAst): number | null => {
      if (node.kind === 'elem') {
        if (node.elemKind === 'R') {
          const r = parameters[node.id];
          return Number.isFinite(r) && r > 0 ? r : null;
        }
        if (node.elemKind === 'Ws') {
          const r = parameters[`${node.id}_R`];
          return Number.isFinite(r) && r > 0 ? r : null;
        }
        return null;
      }
      if (node.kind === 'series') {
        let rSum = 0;
        for (const ch of node.items) {
          const sub = pureDcResistance(ch);
          if (sub === null) return null;
          rSum += sub;
        }
        return Number.isFinite(rSum) && rSum > 0 ? rSum : null;
      }
      let gSum = 0;
      for (const b of node.branches) {
        const sub = pureDcResistance(b);
        if (sub === null || sub <= 0) return null;
        gSum += 1 / sub;
      }
      return gSum > 0 && Number.isFinite(gSum) ? 1 / gSum : null;
    };
    const randlesBlockingCtResistance = (node: SimpleCustomAst): number | null => {
      if (node.kind !== 'series') return null;
      let rSum = 0;
      let hasR = false;
      let blockingDiff = 0;
      for (const ch of node.items) {
        if (ch.kind === 'elem' && (ch.elemKind === 'W' || ch.elemKind === 'Wo')) {
          blockingDiff += 1;
        } else {
          const sub = pureDcResistance(ch);
          if (sub === null) return null;
          rSum += sub;
          hasR = true;
        }
      }
      return hasR && blockingDiff === 1 && rSum > 0 && Number.isFinite(rSum) ? rSum : null;
    };
    const items = ast.kind === 'series' ? ast.items : [ast];
    let rsAcc = baseRs;
    let arcIdx = 0;
    for (const it of items) {
      if (it.kind !== 'parallel') continue;
      const qIds: string[] = [];
      const nonQ: SimpleCustomAst[] = [];
      for (const br of it.branches) {
        if (br.kind === 'elem' && br.elemKind === 'Q') qIds.push(br.id);
        else nonQ.push(br);
      }
      if (qIds.length !== 1 || nonQ.length === 0) continue;
      let gSum = 0;
      let allDc = true;
      for (const br of nonQ) {
        const r = pureDcResistance(br);
        if (r === null) {
          allDc = false;
          break;
        }
        gSum += 1 / r;
      }
      const rEq =
        allDc && gSum > 0 && Number.isFinite(gSum)
          ? 1 / gSum
          : nonQ.length === 1
            ? randlesBlockingCtResistance(nonQ[0])
            : null;
      if (rEq !== null && Number.isFinite(rEq) && rEq > 0) {
        const qId = qIds[0];
        const qVal = parameters[`${qId}_T`];
        const alpha = parameters[`${qId}_P`];
        if (Number.isFinite(qVal) && Number.isFinite(alpha)) {
          arcIdx += 1;
          out.push(
            extractBranchEffectiveCapacitance({
              branchId: `custom_${arcIdx}`,
              branchLabel: `自定义并联支路 #${arcIdx} (R_eq∥${qId})`,
              rsEffOhm: rsAcc,
              rsEffSource: rsAcc !== null ? 'custom_series_R' : 'none',
              rpOhm: rEq,
              qValue: qVal,
              alpha,
              areaCm2,
            }),
          );
          if (rsAcc !== null) rsAcc += rEq;
        }
      }
    }
  }
  return out;
}

export type ComplexCapacitanceMode = 'raw_cell' | 'interfacial_sub_rs_l';

export interface ComplexCapacitanceInput {
  freqHz: readonly number[];
  zRealOhm: readonly number[];
  zImagOhm: readonly number[];
  mode?: ComplexCapacitanceMode;
  subtractedRsOhm?: number | null;
  subtractedInductanceH?: number | null;
  excludedIndices?: ReadonlySet<number> | readonly number[] | null;
  areaCm2?: number | null;
  massG?: number | null;
}

export interface ComplexCapacitancePoint {
  specIndex: number;
  freqHz: number;
  omegaRadPerS: number;
  zRealRawOhm: number;
  zImagRawOhm: number;
  zRealUsedOhm: number;
  zImagUsedOhm: number;
  cRealF: number;
  cImagF: number;
  cRealUfPerCm2: number | null;
  cImagUfPerCm2: number | null;
  cRealMfPerG: number | null;
  cImagMfPerG: number | null;
}

export interface ComplexCapacitanceResult {
  mode: ComplexCapacitanceMode;
  appliedSubtractedRsOhm: number;
  appliedSubtractedInductanceH: number;
  points: ComplexCapacitancePoint[];
  skippedPointsCount: number;
  f0Hz: number | null;
  omega0RadPerS: number | null;
  tau0S: number | null;
  cImagPeakF: number | null;
  peakSpecIndex: number | null;
  peakStatus: 'resolved' | 'unresolved_boundary' | 'none';
}

export function computeComplexCapacitanceSpectrum(input: ComplexCapacitanceInput): ComplexCapacitanceResult {
  const mode: ComplexCapacitanceMode = input.mode ?? 'raw_cell';
  const excluded = toIndexSet(input.excludedIndices);
  const rsIn = finiteOrNull(input.subtractedRsOhm);
  const lIn = finiteOrNull(input.subtractedInductanceH);
  const subRs = mode === 'interfacial_sub_rs_l' && rsIn !== null && rsIn > 0 ? rsIn : 0;
  const subL = mode === 'interfacial_sub_rs_l' && lIn !== null && lIn > 0 ? lIn : 0;
  const areaIn = finiteOrNull(input.areaCm2);
  const massIn = finiteOrNull(input.massG);
  const validArea = areaIn !== null && areaIn > 0 ? areaIn : null;
  const validMass = massIn !== null && massIn > 0 ? massIn : null;

  const nTotal = Math.min(input.freqHz.length, input.zRealOhm.length, input.zImagOhm.length);
  const points: ComplexCapacitancePoint[] = [];
  let skippedPointsCount = 0;

  for (let i = 0; i < nTotal; i += 1) {
    const f = input.freqHz[i];
    const zrRaw = input.zRealOhm[i];
    const ziRaw = input.zImagOhm[i];
    if (excluded.has(i) || !Number.isFinite(f) || f <= 0 || !Number.isFinite(zrRaw) || !Number.isFinite(ziRaw)) {
      skippedPointsCount += 1;
      continue;
    }
    const omega = TWO_PI * f;
    const zrUsed = mode === 'interfacial_sub_rs_l' ? zrRaw - subRs : zrRaw;
    const ziUsed = mode === 'interfacial_sub_rs_l' ? ziRaw - omega * subL : ziRaw;
    const zModSq = zrUsed * zrUsed + ziUsed * ziUsed;
    if (!Number.isFinite(zModSq) || zModSq <= MIN_IMPEDANCE_MOD_SQ_OHM2) {
      skippedPointsCount += 1;
      continue;
    }
    const denom = omega * zModSq;
    const cRealF = -ziUsed / denom;
    const cImagF = zrUsed / denom;
    points.push({
      specIndex: i, freqHz: f, omegaRadPerS: omega, zRealRawOhm: zrRaw, zImagRawOhm: ziRaw, zRealUsedOhm: zrUsed, zImagUsedOhm: ziUsed,
      cRealF, cImagF,
      cRealUfPerCm2: validArea !== null ? (cRealF * 1e6) / validArea : null,
      cImagUfPerCm2: validArea !== null ? (cImagF * 1e6) / validArea : null,
      cRealMfPerG: validMass !== null ? (cRealF * 1e3) / validMass : null,
      cImagMfPerG: validMass !== null ? (cImagF * 1e3) / validMass : null,
    });
  }
  points.sort((a, b) => a.freqHz - b.freqHz);

  let bestIdx = -1;
  let bestVal = 0;
  for (let k = 1; k < points.length - 1; k += 1) {
    const prev = points[k - 1].cImagF;
    const cur = points[k].cImagF;
    const next = points[k + 1].cImagF;
    if (cur > 1e-18 && cur >= prev && cur >= next && (cur > prev || cur > next) && cur > bestVal) {
      bestVal = cur;
      bestIdx = k;
    }
  }

  if (bestIdx >= 1) {
    const p0 = points[bestIdx - 1];
    const p1 = points[bestIdx];
    const p2 = points[bestIdx + 1];
    let f0Hz = p1.freqHz;
    let cImagPeakF = p1.cImagF;
    if (p0.cImagF > 0 && p1.cImagF > 0 && p2.cImagF > 0) {
      const x0 = Math.log(p0.freqHz);
      const x1 = Math.log(p1.freqHz);
      const x2 = Math.log(p2.freqHz);
      const y0 = Math.log(p0.cImagF);
      const y1 = Math.log(p1.cImagF);
      const y2 = Math.log(p2.cImagF);
      const d01 = x0 - x1;
      const d02 = x0 - x2;
      const d12 = x1 - x2;
      if (Math.abs(d01 * d02 * d12) > 1e-18) {
        const a = y0 / (d01 * d02) - y1 / (d01 * d12) + y2 / (d02 * d12);
        const b = (-y0 * (x1 + x2)) / (d01 * d02) + (y1 * (x0 + x2)) / (d01 * d12) - (y2 * (x0 + x1)) / (d02 * d12);
        if (a < -1e-14) {
          const xVertex = Math.max(x0, Math.min(x2, -b / (2 * a)));
          f0Hz = Math.exp(xVertex);
          const cConst = (y0 * x1 * x2) / (d01 * d02) - (y1 * x0 * x2) / (d01 * d12) + (y2 * x0 * x1) / (d02 * d12);
          cImagPeakF = Math.max(p1.cImagF, Math.exp(a * xVertex * xVertex + b * xVertex + cConst));
        }
      }
    }
    const omega0RadPerS = TWO_PI * f0Hz;
    return {
      mode, appliedSubtractedRsOhm: subRs, appliedSubtractedInductanceH: subL, points, skippedPointsCount,
      f0Hz, omega0RadPerS, tau0S: 1 / omega0RadPerS, cImagPeakF, peakSpecIndex: p1.specIndex, peakStatus: 'resolved',
    };
  }

  const maxBoundaryVal = points.reduce((mx, pt) => (pt.cImagF > mx ? pt.cImagF : mx), 0);
  return {
    mode, appliedSubtractedRsOhm: subRs, appliedSubtractedInductanceH: subL, points, skippedPointsCount,
    f0Hz: null, omega0RadPerS: null, tau0S: null, cImagPeakF: null, peakSpecIndex: null,
    peakStatus: maxBoundaryVal > 1e-18 ? 'unresolved_boundary' : 'none',
  };
}

export type BulkResistanceSource = 'fit_Rs' | 'fit_Rct' | 'fit_Rsei' | 'hf_real_intercept' | 'manual';
export type ConductivityGeometryInput =
  | { mode: 'pellet_area_thickness'; thicknessCm: number; areaCm2: number }
  | { mode: 'cell_constant'; cellConstantCmInv: number };

export interface IonicConductivityInput {
  rbOhm: number | null;
  rbSource: BulkResistanceSource;
  isFitDirty: boolean;
  geometry: ConductivityGeometryInput;
}

export interface IonicConductivityResult {
  rbOhm: number | null;
  rbSource: BulkResistanceSource;
  cellConstantCmInv: number | null;
  cellConstantMInv: number | null;
  sigmaSPerCm: number | null;
  sigmaSPerM: number | null;
  sigmaMsPerCm: number | null;
  stale: boolean;
  qcStatus: DerivedQcStatus;
  qcCode: 'invalid_geometry' | 'invalid_resistance' | 'fit_dirty_stale' | null;
  qcMessage: string | null;
}

export function resolveCellConstantCmInv(geometry: ConductivityGeometryInput): number | null {
  if (geometry.mode === 'pellet_area_thickness') {
    return Number.isFinite(geometry.thicknessCm) && geometry.thicknessCm > 0 && Number.isFinite(geometry.areaCm2) && geometry.areaCm2 > 0
      ? geometry.thicknessCm / geometry.areaCm2
      : null;
  }
  return Number.isFinite(geometry.cellConstantCmInv) && geometry.cellConstantCmInv > 0 ? geometry.cellConstantCmInv : null;
}

export function computeIonicConductivity(input: IonicConductivityInput): IonicConductivityResult {
  const stale = Boolean(input.isFitDirty);
  const cellConstantCmInv = resolveCellConstantCmInv(input.geometry);
  if (cellConstantCmInv === null) {
    return {
      rbOhm: input.rbOhm, rbSource: input.rbSource, cellConstantCmInv: null, cellConstantMInv: null,
      sigmaSPerCm: null, sigmaSPerM: null, sigmaMsPerCm: null, stale, qcStatus: 'rejected',
      qcCode: 'invalid_geometry',
      qcMessage: input.geometry.mode === 'pellet_area_thickness' ? '样片厚度 L 与有效面积 A 必须为正数。' : '电导池标定常数 K_cell 必须为正数。',
    };
  }
  if (input.rbOhm === null || !Number.isFinite(input.rbOhm) || input.rbOhm <= 0) {
    return {
      rbOhm: input.rbOhm, rbSource: input.rbSource, cellConstantCmInv, cellConstantMInv: cellConstantCmInv * 100,
      sigmaSPerCm: null, sigmaSPerM: null, sigmaMsPerCm: null, stale, qcStatus: 'rejected',
      qcCode: 'invalid_resistance', qcMessage: '体相电阻 R_b 必须为正数，无法计算离子电导率。',
    };
  }
  const cellConstantMInv = cellConstantCmInv * 100;
  const sigmaSPerCm = cellConstantCmInv / input.rbOhm;
  const sigmaSPerM = cellConstantMInv / input.rbOhm;
  const sigmaMsPerCm = conductivitySmToMsCm(sigmaSPerM);
  if (
    !Number.isFinite(cellConstantMInv) ||
    !Number.isFinite(sigmaSPerCm) ||
    sigmaSPerCm <= 0 ||
    !Number.isFinite(sigmaSPerM) ||
    sigmaSPerM <= 0 ||
    !Number.isFinite(sigmaMsPerCm)
  ) {
    return {
      rbOhm: input.rbOhm, rbSource: input.rbSource, cellConstantCmInv,
      cellConstantMInv: Number.isFinite(cellConstantMInv) ? cellConstantMInv : null,
      sigmaSPerCm: null, sigmaSPerM: null, sigmaMsPerCm: null, stale, qcStatus: 'rejected',
      qcCode: 'invalid_resistance', qcMessage: '离子电导率换算超出有效数值范围。',
    };
  }
  return {
    rbOhm: input.rbOhm, rbSource: input.rbSource, cellConstantCmInv, cellConstantMInv,
    sigmaSPerCm, sigmaSPerM, sigmaMsPerCm,
    stale, qcStatus: stale ? 'review' : 'pass',
    qcCode: stale ? 'fit_dirty_stale' : null,
    qcMessage: stale ? '拟合参数处于待重算状态，当前电导率基于旧拟合结果。' : null,
  };
}

export function estimateHfRealInterceptOhm(
  freqHz: readonly number[],
  zRealOhm: readonly number[],
  zImagOhm: readonly number[],
  excludedIndices?: ReadonlySet<number> | readonly number[] | null,
): number | null {
  const excluded = toIndexSet(excludedIndices);
  const nTotal = Math.min(freqHz.length, zRealOhm.length, zImagOhm.length);
  const valid: Array<{ f: number; zr: number; zi: number }> = [];
  for (let i = 0; i < nTotal; i += 1) {
    const f = freqHz[i];
    const zr = zRealOhm[i];
    const zi = zImagOhm[i];
    if (!excluded.has(i) && Number.isFinite(f) && f > 0 && Number.isFinite(zr) && Number.isFinite(zi)) {
      valid.push({ f, zr, zi });
    }
  }
  if (valid.length === 0) return null;
  valid.sort((a, b) => b.f - a.f);
  // Only interpolate an inductive-to-capacitive crossing when the high-frequency tail
  // actually begins in the inductive half-plane (`zi >= 0`), stopping once capacitive
  // so low-frequency inductive loops (`R_s + R_ct`) never masquerade as `R_b`.
  if (valid[0].zi >= 0) {
    for (let k = 0; k < valid.length - 1; k += 1) {
      const a = valid[k];
      const b = valid[k + 1];
      if (a.zi >= 0 && b.zi <= 0) {
        const denom = b.zi - a.zi;
        const zrZero = Math.abs(denom) > 1e-18 ? a.zr + ((0 - a.zi) / denom) * (b.zr - a.zr) : a.zr;
        if (zrZero > 0) return zrZero;
      }
      if (b.zi < 0) break;
    }
  }
  return valid[0].zr > 0 ? valid[0].zr : null;
}
