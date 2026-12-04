import {
  computeIonicConductivity,
  type BulkResistanceSource,
  type ConductivityGeometryInput,
} from '../science/eisDerived';

const GAS_CONSTANT_J_PER_MOL_K = 8.314462618;
const BOLTZMANN_EV_PER_K = 8.617333262e-5;

export type ArrheniusForm = 'standard' | 'modified';

export interface ArrheniusSample {
  key: string;
  label: string;
  temperatureC: number;
  resistanceOhm: number;
}

export interface ArrheniusPoint {
  key: string;
  label: string;
  temperatureC: number;
  temperatureK: number;
  inv1000TK: number;
  resistanceOhm: number;
  lnConductance: number;
  fittedLnConductance: number;
}

export interface ArrheniusFitResult {
  form: ArrheniusForm;
  points: ArrheniusPoint[];
  slope: number;
  intercept: number;
  rSquared: number;
  activationEnergyKjPerMol: number;
  activationEnergyEv: number;
  uncertaintyKjPerMol: number | null;
  uncertaintyEv: number | null;
}

function fitOlsArrheniusStats(xs: readonly number[], ys: readonly number[]) {
  const n = xs.length;
  if (n < 2) return null;
  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < n; i += 1) {
    meanX += xs[i];
    meanY += ys[i];
  }
  meanX /= n;
  meanY /= n;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx < 1e-12) return null;

  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  let sse = 0;
  const fitted = xs.map((x, idx) => {
    const yHat = intercept + slope * x;
    const res = ys[idx] - yHat;
    sse += res * res;
    return yHat;
  });

  const rSquared = syy > 0 ? Math.max(0, 1 - sse / syy) : sse === 0 ? 1 : 0;
  const slopeSe = n >= 3 ? Math.sqrt(Math.max(0, sse / (n - 2)) / sxx) : null;
  return {
    slope,
    intercept,
    fitted,
    rSquared,
    activationEnergyKjPerMol: -slope * GAS_CONSTANT_J_PER_MOL_K,
    activationEnergyEv: -slope * 1000 * BOLTZMANN_EV_PER_K,
    uncertaintyKjPerMol: slopeSe !== null ? slopeSe * GAS_CONSTANT_J_PER_MOL_K : null,
    uncertaintyEv: slopeSe !== null ? slopeSe * 1000 * BOLTZMANN_EV_PER_K : null,
  };
}

export function fitArrheniusActivationEnergy(
  samples: readonly ArrheniusSample[],
  form: ArrheniusForm = 'standard',
): ArrheniusFitResult | null {
  const valid = samples
    .filter(
      (s) =>
        Number.isFinite(s.temperatureC) &&
        s.temperatureC > -220 &&
        s.temperatureC < 1000 &&
        Number.isFinite(s.resistanceOhm) &&
        s.resistanceOhm > 0,
    )
    .map((s) => {
      const temperatureK = s.temperatureC + 273.15;
      const inv1000TK = 1000 / temperatureK;
      const lnConductance =
        form === 'modified'
          ? Math.log(temperatureK) - Math.log(s.resistanceOhm)
          : -Math.log(s.resistanceOhm);
      return { ...s, temperatureK, inv1000TK, lnConductance };
    })
    .sort((a, b) => a.inv1000TK - b.inv1000TK);

  const stats = fitOlsArrheniusStats(valid.map((p) => p.inv1000TK), valid.map((p) => p.lnConductance));
  if (!stats) return null;

  return {
    form,
    points: valid.map((pt, idx) => ({ ...pt, fittedLnConductance: stats.fitted[idx] })),
    slope: stats.slope,
    intercept: stats.intercept,
    rSquared: stats.rSquared,
    activationEnergyKjPerMol: stats.activationEnergyKjPerMol,
    activationEnergyEv: stats.activationEnergyEv,
    uncertaintyKjPerMol: stats.uncertaintyKjPerMol,
    uncertaintyEv: stats.uncertaintyEv,
  };
}

export type ConductivityArrheniusForm = 'ln_sigma' | 'ln_sigma_t';
export type ConductivityExclusionReason =
  | 'deselected_key'
  | 'out_of_temperature_range'
  | 'fit_dirty'
  | 'invalid_temperature'
  | 'invalid_resistance'
  | 'invalid_geometry';

export interface ConductivityArrheniusSample {
  key: string;
  label: string;
  temperatureC: number | null;
  rbOhm: number | null;
  geometry: ConductivityGeometryInput;
  rbSource: BulkResistanceSource;
  isDirty?: boolean;
}

export interface ExcludedConductivitySample {
  key: string;
  label: string;
  reasonCode: ConductivityExclusionReason;
  message: string;
}

export interface ConductivityArrheniusPoint {
  key: string;
  label: string;
  temperatureC: number;
  temperatureK: number;
  inv1000TK: number;
  rbOhm: number;
  rbSource: BulkResistanceSource;
  cellConstantCmInv: number;
  sigmaSPerCm: number;
  sigmaSPerM: number;
  sigmaMsPerCm: number;
  ordinateY: number;
  fittedOrdinateY: number;
  residualY: number;
}

export interface ConductivityArrheniusOptions {
  form?: ConductivityArrheniusForm;
  selectedKeys?: ReadonlySet<string> | readonly string[] | null;
  minTemperatureC?: number | null;
  maxTemperatureC?: number | null;
}

export interface ConductivityArrheniusResult {
  form: ConductivityArrheniusForm;
  points: ConductivityArrheniusPoint[];
  excludedSamples: ExcludedConductivitySample[];
  distinctTemperatureCount: number;
  diagnosticEligible: boolean;
  diagnosticMessage: string | null;
  slope: number;
  intercept: number;
  rSquared: number | null;
  activationEnergyKjPerMol: number;
  activationEnergyEv: number;
  uncertaintyKjPerMol: number | null;
  uncertaintyEv: number | null;
}

export function partitionConductivityArrheniusSamples(
  samples: readonly ConductivityArrheniusSample[],
  options: ConductivityArrheniusOptions = {},
): {
  validCandidates: Omit<ConductivityArrheniusPoint, 'fittedOrdinateY' | 'residualY'>[];
  excludedSamples: ExcludedConductivitySample[];
} {
  const form: ConductivityArrheniusForm = options.form ?? 'ln_sigma';
  const keyAllowlist =
    options.selectedKeys == null
      ? null
      : options.selectedKeys instanceof Set
        ? options.selectedKeys
        : new Set<string>(options.selectedKeys as readonly string[]);
  const minT = options.minTemperatureC != null && Number.isFinite(options.minTemperatureC) ? options.minTemperatureC : null;
  const maxT = options.maxTemperatureC != null && Number.isFinite(options.maxTemperatureC) ? options.maxTemperatureC : null;

  const validCandidates: Omit<ConductivityArrheniusPoint, 'fittedOrdinateY' | 'residualY'>[] = [];
  const excludedSamples: ExcludedConductivitySample[] = [];
  const exclude = (s: ConductivityArrheniusSample, reasonCode: ConductivityExclusionReason, message: string) =>
    excludedSamples.push({ key: s.key, label: s.label, reasonCode, message });

  for (const s of samples) {
    if (keyAllowlist !== null && !keyAllowlist.has(s.key)) {
      exclude(s, 'deselected_key', '未纳入当前温度选区子集。');
      continue;
    }
    if (s.isDirty) {
      exclude(s, 'fit_dirty', '阻抗拟合条件已变更待重算 (isDirty)，已从回归中剔除。');
      continue;
    }
    if (s.temperatureC === null || !Number.isFinite(s.temperatureC) || s.temperatureC <= -220 || s.temperatureC >= 1200) {
      exclude(s, 'invalid_temperature', '缺少有效实验温度 T (°C)。');
      continue;
    }
    if ((minT !== null && s.temperatureC < minT) || (maxT !== null && s.temperatureC > maxT)) {
      exclude(s, 'out_of_temperature_range', '温度位于选定拟合温区范围之外。');
      continue;
    }
    if (s.rbOhm === null || !Number.isFinite(s.rbOhm) || s.rbOhm <= 0) {
      exclude(s, 'invalid_resistance', '体相电阻 R_b 缺失或非正值。');
      continue;
    }
    const cond = computeIonicConductivity({ rbOhm: s.rbOhm, rbSource: s.rbSource, isFitDirty: false, geometry: s.geometry });
    if (
      cond.sigmaSPerCm === null ||
      !Number.isFinite(cond.sigmaSPerCm) ||
      cond.sigmaSPerCm <= 0 ||
      cond.sigmaSPerM === null ||
      !Number.isFinite(cond.sigmaSPerM) ||
      cond.sigmaMsPerCm === null ||
      !Number.isFinite(cond.sigmaMsPerCm) ||
      cond.cellConstantCmInv === null ||
      !Number.isFinite(cond.cellConstantCmInv)
    ) {
      exclude(s, 'invalid_geometry', cond.qcMessage ?? '样片几何或电导池常数无效。');
      continue;
    }
    const temperatureK = s.temperatureC + 273.15;
    const inv1000TK = 1000 / temperatureK;
    const ordinateY =
      form === 'ln_sigma_t'
        ? Math.log(cond.sigmaSPerCm) + Math.log(temperatureK)
        : Math.log(cond.sigmaSPerCm);
    validCandidates.push({
      key: s.key, label: s.label, temperatureC: s.temperatureC, temperatureK, inv1000TK,
      rbOhm: s.rbOhm, rbSource: s.rbSource, cellConstantCmInv: cond.cellConstantCmInv,
      sigmaSPerCm: cond.sigmaSPerCm, sigmaSPerM: cond.sigmaSPerM, sigmaMsPerCm: cond.sigmaMsPerCm, ordinateY,
    });
  }

  validCandidates.sort((a, b) => a.inv1000TK - b.inv1000TK);
  return { validCandidates, excludedSamples };
}

export function fitConductivityArrhenius(
  samples: readonly ConductivityArrheniusSample[],
  options: ConductivityArrheniusOptions = {},
): ConductivityArrheniusResult | null {
  const form: ConductivityArrheniusForm = options.form ?? 'ln_sigma';
  const { validCandidates, excludedSamples } = partitionConductivityArrheniusSamples(samples, options);
  if (validCandidates.length < 2) return null;

  const distinctTemperatureCount = new Set(validCandidates.map((pt) => Math.round(pt.temperatureK * 1e4))).size;
  if (distinctTemperatureCount < 2) return null;

  const stats = fitOlsArrheniusStats(validCandidates.map((p) => p.inv1000TK), validCandidates.map((p) => p.ordinateY));
  if (!stats) return null;

  const points: ConductivityArrheniusPoint[] = validCandidates.map((pt, idx) => ({
    ...pt, fittedOrdinateY: stats.fitted[idx], residualY: pt.ordinateY - stats.fitted[idx],
  }));
  const diagnosticEligible = distinctTemperatureCount >= 3;

  return {
    form, points, excludedSamples, distinctTemperatureCount, diagnosticEligible,
    diagnosticMessage: diagnosticEligible
      ? null
      : '仅含 2 个不同温度点，仅输出连线斜率估算值；至少需 3 个不同温度点才能评估 R² 与不确定度。',
    slope: stats.slope, intercept: stats.intercept,
    rSquared: diagnosticEligible ? stats.rSquared : null,
    activationEnergyKjPerMol: stats.activationEnergyKjPerMol,
    activationEnergyEv: stats.activationEnergyEv,
    uncertaintyKjPerMol: diagnosticEligible ? stats.uncertaintyKjPerMol : null,
    uncertaintyEv: diagnosticEligible ? stats.uncertaintyEv : null,
  };
}
