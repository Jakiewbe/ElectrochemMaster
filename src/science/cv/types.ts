import type { AreaUnit, ConcentrationUnit, DerivedQcStatus } from '../eisDerived';

export const RANDLES_SEVCIK_COEFF = 0.44629;
export const REVERSIBLE_DELTA_EP_FACTOR = 2.218;
export const DUNN_CONTRIBUTION_LABEL = '电容型电流贡献 (k₁v, Trasatti–Dunn 表观分离)' as const;

export type CvDetectedSignConvention = 'iupac_anodic_pos' | 'polarographic_cathodic_pos';
export type CvSignConventionMode = 'auto' | 'iupac_anodic_pos' | 'polarographic_cathodic_pos';
export type CvScanRateSource = 'header' | 'filename' | 'empirical_dt' | 'missing';
export type CvTargetCycleMode = 'last_complete' | 'cycle_1' | 'custom';
export type CvBaselineMode = 'raw_zero' | 'linear_prepeak';
export type CvQcStatus = DerivedQcStatus;

export interface CvSweepBranch {
  potentialV: number[];
  currentA: number[];
  timeS: Array<number | null>;
}

export interface CvCycleData {
  cycleNumber: number;
  isComplete: boolean;
  potentialV: number[];
  currentA: number[];
  timeS: Array<number | null>;
  anodic: CvSweepBranch;
  cathodic: CvSweepBranch;
}

export interface CvParsedCurve {
  curveId: string;
  label?: string;
  fileName: string;
  sourcePath?: string;
  contentSignature: string;
  sourceFormat?: 'biologic_mpt' | 'chi_txt' | 'tabular' | 'synthetic';
  nominalScanRateMvPerS: number | null;
  empiricalScanRateMvPerS: number | null;
  scanRateSource: CvScanRateSource;
  detectedSignConvention: CvDetectedSignConvention;
  /**
   * True when `cycles` currents were already sign-normalized to IUPAC (`anodic > 0`, `cathodic < 0`)
   * during parsing based on `detectedSignConvention`.
   */
  normalizedToIupac?: boolean;
  cycles: CvCycleData[];
  activeMassMg: number | null;
  electrodeAreaCm2?: number | null;
  warnings: string[];
}

export interface CvScanRateOverride {
  contentSignature: string;
  scanRateMvPerS?: string;
  customCycleNumber?: number | null;
  excluded?: boolean;
  signConventionOverride?: CvSignConventionMode;
}

export type CvScanRateOverrideMap = Record<string, CvScanRateOverride>;

export interface CvSuiteConfig {
  signConvention: CvSignConventionMode;
  targetCycleMode: CvTargetCycleMode;
  customCycleNumber: number;
  baselineMode: CvBaselineMode;
  peakWindowMinV: number | null;
  peakWindowMaxV: number | null;
  vertexExcludeMv: number;
  gridStepMv: number;
  vertexMarginV: number;
  referenceScanRateMvPerS: number | null;
  electronCount: number | null;
  electrodeAreaValue: number | null;
  electrodeAreaUnit: AreaUnit;
  concentrationValue: number | null;
  concentrationUnit: ConcentrationUnit;
  temperatureC: number | null;
}

export const DEFAULT_CV_SUITE_CONFIG: CvSuiteConfig = {
  signConvention: 'auto',
  targetCycleMode: 'last_complete',
  customCycleNumber: 1,
  baselineMode: 'raw_zero',
  peakWindowMinV: null,
  peakWindowMaxV: null,
  vertexExcludeMv: 15,
  gridStepMv: 5,
  vertexMarginV: 0.02,
  referenceScanRateMvPerS: null,
  electronCount: 1,
  electrodeAreaValue: null,
  electrodeAreaUnit: 'cm2',
  concentrationValue: null,
  concentrationUnit: 'mol_cm3',
  temperatureC: 25,
};

export interface CvPeakFitDetail {
  potentialV: number;
  rawCurrentA: number;
  correctedCurrentA: number;
  baselineAtPeakA: number;
  baselineSlopeA_V: number | null;
  baselineInterceptA: number | null;
  baselineWindowMinV: number | null;
  baselineWindowMaxV: number | null;
  baselinePointCount: number;
  baselineFallbackReason: string | null;
  isBoundaryFallback: boolean;
}

export interface CvPotentialCurrentTrace {
  potentialV: number[];
  currentA: number[];
}

export interface CvCurveAnalysisEntry {
  curveId: string;
  label: string;
  fileName: string;
  contentSignature: string;
  effectiveScanRateMvPerS: number | null;
  effectiveScanRateVs: number | null;
  scanRateSource: CvScanRateSource | 'override';
  signMultiplier: 1 | -1;
  effectiveSignConvention: CvDetectedSignConvention;
  selectedCycleNumber: number | null;
  availableCycleNumbers: number[];
  includedInFit: boolean;
  activeMassMg: number | null;
  fullLoop: CvPotentialCurrentTrace;
  anodicLoop: CvPotentialCurrentTrace;
  cathodicLoop: CvPotentialCurrentTrace;
  anodicPeak: CvPeakFitDetail | null;
  cathodicPeak: CvPeakFitDetail | null;
  epaV: number | null;
  epcV: number | null;
  ipaA: number | null;
  ipcA: number | null;
  eHalfV: number | null;
  deltaEpV: number | null;
  deltaEpMv: number | null;
  peakCurrentRatio: number | null;
  qcStatus: CvQcStatus;
  warnings: string[];
}

export interface CvPowerLawPoint {
  curveId: string;
  label: string;
  scanRateMvPerS: number;
  scanRateVs: number;
  lnScanRateVs: number;
  absPeakCurrentA: number;
  lnAbsPeakCurrentA: number;
  fittedLnCurrent: number | null;
  residualLnCurrent: number | null;
}

export interface CvPowerLawBranchResult {
  branch: 'anodic' | 'cathodic';
  distinctScanRates: number;
  decadeSpan: number;
  points: CvPowerLawPoint[];
  bValue: number | null;
  lnA: number | null;
  prefactorA: number | null;
  slopeSe: number | null;
  dof: number;
  tCritical975: number | null;
  ci95HalfWidth: number | null;
  rSquared: number | null;
  looMaxAbsDeltaB: number | null;
  regimeLabel: string;
  qcStatus: CvQcStatus;
  qcCodes: string[];
  qcMessages: string[];
}

export interface CvBValueSuiteResult {
  anodic: CvPowerLawBranchResult;
  cathodic: CvPowerLawBranchResult;
  peakShiftDeltaEpV: number | null;
  anodicPeakShiftV: number | null;
  cathodicPeakShiftV: number | null;
  qcStatus: CvQcStatus;
  qcCodes: string[];
  qcMessages: string[];
}

export interface CvDunnGridPoint {
  potentialV: number;
  k1AnodicF: number;
  k2AnodicAmpSqrtSPerSqrtV: number;
  r2Anodic: number;
  iTotalAnodicA: number;
  iCapAnodicA: number;
  iCapEnvAnodicA: number;
  iDiffAnodicA: number;
  anodicOvershoot: boolean;
  k1CathodicF: number;
  k2CathodicAmpSqrtSPerSqrtV: number;
  r2Cathodic: number;
  iTotalCathodicA: number;
  iCapCathodicA: number;
  iCapEnvCathodicA: number;
  iDiffCathodicA: number;
  cathodicOvershoot: boolean;
}

export interface CvDunnDeconvolutionResult {
  label: typeof DUNN_CONTRIBUTION_LABEL;
  distinctScanRates: number;
  potentialWindowV: [number, number] | null;
  rawOverlapSpanV: number;
  effectiveSpanV: number;
  referenceScanRateMvPerS: number | null;
  referenceScanRateVs: number | null;
  referenceCurveId: string | null;
  gridPoints: CvDunnGridPoint[];
  totalLoopChargeC: number | null;
  rawAlgebraicCapChargeC: number | null;
  boundedEnvelopeCapChargeC: number | null;
  rawAlgebraicCapPct: number | null;
  boundedEnvelopeCapPct: number | null;
  boundedDiffPct: number | null;
  overshootGridFraction: number | null;
  medianR2: number | null;
  maxPeakShiftMv: number | null;
  qcStatus: CvQcStatus;
  qcCodes: string[];
  qcMessages: string[];
}

export interface CvRandlesSevcikPoint {
  curveId: string;
  label: string;
  scanRateMvPerS: number;
  scanRateVs: number;
  sqrtScanRateVs: number;
  absPeakCurrentA: number;
  fittedAbsPeakCurrentA: number | null;
  residualCurrentA: number | null;
}

export interface CvRandlesSevcikBranchResult {
  branch: 'anodic' | 'cathodic';
  distinctScanRates: number;
  points: CvRandlesSevcikPoint[];
  slopeAmpPerSqrtVs: number | null;
  interceptAmp: number | null;
  slopeSe: number | null;
  slopeCi95HalfWidth: number | null;
  rSquared: number | null;
  dCvM2PerS: number | null;
  dCvCm2PerS: number | null;
  reversibleDeltaEpV: number | null;
  maxObservedDeltaEpV: number | null;
  qcStatus: CvQcStatus;
  qcCodes: string[];
  qcMessages: string[];
}

export interface CvRandlesSevcikSuiteResult {
  anodic: CvRandlesSevcikBranchResult;
  cathodic: CvRandlesSevcikBranchResult;
  meanDCvM2PerS: number | null;
  meanDCvCm2PerS: number | null;
  resolvedAreaM2: number | null;
  resolvedAreaCm2: number | null;
  resolvedConcentrationMolPerM3: number | null;
  resolvedTemperatureK: number | null;
  resolvedElectronCount: number | null;
  reversibleDeltaEpMv: number | null;
  maxObservedDeltaEpMv: number | null;
  qcStatus: CvQcStatus;
  qcCodes: string[];
  qcMessages: string[];
}

export interface CvSuiteAnalysisInput {
  curves: readonly CvParsedCurve[];
  config?: Partial<CvSuiteConfig>;
  scanRateOverrides?: CvScanRateOverrideMap;
}

export interface CvSuiteAnalysisResult {
  curves: CvCurveAnalysisEntry[];
  distinctScanRates: number;
  availableScanRatesMvPerS: number[];
  bValue: CvBValueSuiteResult;
  dunn: CvDunnDeconvolutionResult;
  randlesSevcik: CvRandlesSevcikSuiteResult;
}
