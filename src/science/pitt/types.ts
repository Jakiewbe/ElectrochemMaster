export const PITT_ALGORITHM_VERSION = 'pitt-wbhw1979-planar-v1' as const;
export const FARADAY_CONSTANT_C_PER_MOL = 96485.33212;

export type PittThicknessUnit = 'nm' | 'um' | 'mm' | 'cm';
export type PittAreaUnit = 'cm2' | 'mm2' | 'm2';
export type PittConcentrationUnit = 'mol/cm3' | 'mol/L' | 'mol/m3';
export type PittQcStatus = 'pass' | 'review' | 'rejected';
export type PittBackgroundMode = 'none' | 'auto_tail_steady' | 'manual';
export type PittShortTimeChargeMode = 'integrated_charge' | 'concentration_increment';
export type PittCottrellEstimator = 'plateau_mean' | 'ols_inv_sqrt_tau';

export type PittQcFlag =
  | 'invalid_or_missing_thickness'
  | 'insufficient_step_points'
  | 'non_positive_faradaic_charge'
  | 'incomplete_step_relaxation'
  | 'tail_not_steady_background_skipped'
  | 'rc_spike_skipped'
  | 'ohmic_rise_skipped'
  | 'short_time_exceeds_cottrell_regime'
  | 'low_cottrell_plateau_stability'
  | 'missing_concentration_increment_params'
  | 'step_truncated_before_eigenmode'
  | 'low_eigenmode_linearity'
  | 'eigenmode_transition_regime'
  | 'short_long_diffusivity_mismatch';

export interface PittStepWindowOverride {
  shortTauMinS?: number | null;
  shortTauMaxS?: number | null;
  longTauMinS?: number | null;
  longTauMaxS?: number | null;
  deltaConcentrationValue?: number | null;
  manualBackgroundCurrentA?: number | null;
}

export interface PittAnalysisConfig {
  thicknessValue: number | null;
  thicknessUnit: PittThicknessUnit;
  shortTimeChargeMode: PittShortTimeChargeMode;
  cottrellEstimator: PittCottrellEstimator;
  electrodeAreaValue: number | null;
  electrodeAreaUnit: PittAreaUnit;
  electronCountN: number;
  deltaConcentrationValue: number | null;
  concentrationUnit: PittConcentrationUnit;
  backgroundMode: PittBackgroundMode;
  manualBackgroundCurrentA: number | null;
  globalShortTauMinS: number | null;
  globalShortTauMaxS: number | null;
  globalLongTauMinS: number | null;
  globalLongTauMaxS: number | null;
  stepOverrides: Record<number, PittStepWindowOverride>;
}

export const DEFAULT_PITT_ANALYSIS_CONFIG: PittAnalysisConfig = {
  thicknessValue: null,
  thicknessUnit: 'um',
  shortTimeChargeMode: 'integrated_charge',
  cottrellEstimator: 'plateau_mean',
  electrodeAreaValue: null,
  electrodeAreaUnit: 'cm2',
  electronCountN: 1,
  deltaConcentrationValue: null,
  concentrationUnit: 'mol/cm3',
  backgroundMode: 'none',
  manualBackgroundCurrentA: null,
  globalShortTauMinS: null,
  globalShortTauMaxS: null,
  globalLongTauMinS: null,
  globalLongTauMaxS: null,
  stepOverrides: {},
};

export interface PittStepData {
  stepNumber: number;
  startPotentialV: number;
  targetPotentialV: number;
  equilibriumPotentialV: number;
  deltaPotentialV: number;
  midPotentialV: number;
  stepStartTimeS: number;
  stepDurationS: number;
  hasFollowingRest: boolean;
  restDurationS: number | null;
  timeS: number[];
  tauS: number[];
  potentialV: number[];
  currentA: number[];
}

export interface PittDataset {
  datasetId: string;
  fileName: string;
  sourcePath?: string;
  contentSignature: string;
  sourceFormat: 'biologic_mpt' | 'chi_txt' | 'tabular' | 'synthetic_demo';
  steps: PittStepData[];
  fullTimeS: number[];
  fullPotentialV: number[];
  fullCurrentA: number[];
  headerElectrodeAreaCm2: number | null;
  headerActiveMassMg: number | null;
  headerThicknessUm: number | null;
  warnings: string[];
}

export interface PittBackgroundAudit {
  mode: PittBackgroundMode;
  appliedBackgroundCurrentA: number;
  subtractionApplied: boolean;
  iPeakAbsA: number;
  iEndSignedA: number;
  iEndAbsA: number;
  endToPeakRatio: number;
  tailSlopeAPerS: number | null;
  tailIsSteady: boolean;
  incompleteRelaxation: boolean;
}

export interface PittShortTimeFitDetail {
  qcStatus: PittQcStatus;
  pointCount: number;
  tauMinS: number | null;
  tauMaxS: number | null;
  cottrellSlopeM: number | null;
  plateauMeanAsSqrt: number | null;
  plateauRelRms: number | null;
  olsSlopeAsSqrt: number | null;
  olsInterceptA: number | null;
  olsRSquared: number | null;
  thetaMaxShort: number | null;
  skippedEarlyPoints: number;
  earlyArtifactKind: 'none' | 'rc_spike' | 'ohmic_rise';
  dShortM2PerS: number | null;
  dShortCm2PerS: number | null;
}

export interface PittLongTimeFitDetail {
  qcStatus: PittQcStatus;
  pointCount: number;
  tauMinS: number | null;
  tauMaxS: number | null;
  slopeMPerS: number | null;
  interceptB0: number | null;
  rSquared: number | null;
  effectiveLogLogAlpha: number | null;
  cottrellRollOffRatio: number | null;
  thetaMinLong: number | null;
  thetaMaxLong: number | null;
  trimmedTailNoisePoints: number;
  dLongM2PerS: number | null;
  dLongCm2PerS: number | null;
}

export interface PittStepTransientDiagnostics {
  tauS: number[];
  invSqrtTau: number[];
  faradaicCurrentA: number[];
  absFaradaicCurrentA: number[];
  iSqrtTau: number[];
  lnAbsFaradaicCurrent: Array<number | null>;
  inShortWindow: boolean[];
  inLongWindow: boolean[];
}

export interface PittStepAnalysisResult {
  stepNumber: number;
  polarity: 'anodic' | 'cathodic';
  startPotentialV: number;
  targetPotentialV: number;
  equilibriumPotentialV: number;
  deltaPotentialV: number;
  midPotentialV: number;
  stepDurationS: number;
  rawIntegratedChargeC: number;
  faradaicChargeC: number;
  effectiveDeltaQUsedC: number | null;
  chargeSourceUsed: PittShortTimeChargeMode;
  backgroundAudit: PittBackgroundAudit;
  shortTime: PittShortTimeFitDetail;
  longTime: PittLongTimeFitDetail;
  dShortM2PerS: number | null;
  dShortCm2PerS: number | null;
  dLongM2PerS: number | null;
  dLongCm2PerS: number | null;
  dLongOverDShortRatio: number | null;
  qcStatus: PittQcStatus;
  qcFlags: PittQcFlag[];
  qcMessages: string[];
  diagnostics: PittStepTransientDiagnostics;
}

export interface PittAnalysisResult {
  algorithmVersion: typeof PITT_ALGORITHM_VERSION;
  datasetId: string;
  thicknessM: number | null;
  thicknessUm: number | null;
  electrodeAreaM2: number | null;
  steps: PittStepAnalysisResult[];
  passedStepCount: number;
  reviewStepCount: number;
  rejectedStepCount: number;
  meanDShortCm2PerS: number | null;
  meanDLongCm2PerS: number | null;
  qcStatus: PittQcStatus;
  warnings: string[];
}

export interface PittCrossModalStepPoint {
  datasetId: string;
  fileName: string;
  stepNumber: number;
  polarity?: 'anodic' | 'cathodic';
  deltaPotentialV?: number;
  branchIndex?: number;
  branchId?: string;
  targetPotentialV: number;
  equilibriumPotentialV: number;
  dShortCm2PerS: number | null;
  dLongCm2PerS: number | null;
  qcStatus: PittQcStatus;
}

export function convertPittThicknessToMeters(
  value: number | null | undefined,
  unit: PittThicknessUnit,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  switch (unit) {
    case 'nm':
      return value * 1e-9;
    case 'um':
      return value * 1e-6;
    case 'mm':
      return value * 1e-3;
    case 'cm':
      return value * 1e-2;
    default:
      return null;
  }
}

export function convertPittAreaToM2(
  value: number | null | undefined,
  unit: PittAreaUnit,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  switch (unit) {
    case 'mm2':
      return value * 1e-6;
    case 'cm2':
      return value * 1e-4;
    case 'm2':
      return value;
    default:
      return null;
  }
}

export function convertPittConcentrationToMolPerM3(
  value: number | null | undefined,
  unit: PittConcentrationUnit,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || Math.abs(value) <= 0) {
    return null;
  }
  const absVal = Math.abs(value);
  switch (unit) {
    case 'mol/cm3':
      return absVal * 1e6;
    case 'mol/L':
      return absVal * 1e3;
    case 'mol/m3':
      return absVal;
    default:
      return null;
  }
}
