export type CyclePolarity = 'charge' | 'discharge';

export type CapacityAccumulationConvention =
  | 'per_step_or_half_cycle'
  | 'per_cycle_reset'
  | 'experiment_cumulative'
  | 'integrated_current_time';

export type CyclingSourceFormat =
  | 'neware_ndax'
  | 'land_cex'
  | 'biologic_mpt'
  | 'tabular_csv'
  | 'tabular_tsv'
  | 'tabular_txt'
  | 'tabular_xlsx'
  | 'demo_synthetic';

export type CycleNumberSource =
  | 'explicit_column'
  | 'vendor_step_cycle'
  | 'reconstructed_polarity';

export type RetentionBaselineMode = 'cycle_1' | 'cycle_2_post_formation' | 'custom';

export type CeConventionMode = 'auto' | 'dchg_over_chg' | 'chg_over_dchg';

export type ResolvedCeConvention = 'dchg_over_chg' | 'chg_over_dchg';

export type SavitzkyGolayWindow = 5 | 7 | 9 | 11 | 15 | 21;

export type CycleQcFlag =
  | 'partial_cycle_missing_charge'
  | 'partial_cycle_missing_discharge'
  | 'ce_out_of_physical_bounds'
  | 'cv_hold_present'
  | 'time_gap_detected';

export type IcaQcFlag =
  | 'cv_hold_stripped'
  | 'voltage_quantization_widened'
  | 'non_monotone_voltage_reversal'
  | 'insufficient_points_for_derivative'
  | 'sg_window_clamped';

export interface CycleBranchTrace {
  cycleNumber: number;
  polarity: CyclePolarity;
  branchOrder: number;
  stepIndices: number[];
  timeS: number[];
  voltageV: number[];
  currentMa: number[];
  /** Monotone non-decreasing capacity accumulated within this half-cycle branch (mAh, starting at 0). */
  capacityMah: number[];
  hasCvHoldTail: boolean;
  cvTailStartIndex: number | null;
  /** True when `cvTailStartIndex` is the 0-based index of the first CV point (exclusive CC end); omitted/false in legacy snapshots where it was the inclusive last CC point. */
  cvTailStartIsExclusive?: boolean;
  hadTimeGap: boolean;
}

export interface CyclingDatasetMetadata {
  instrumentId: string | null;
  channelId: string | null;
  activeMassMg: number | null;
  currentRangeMa: number | null;
  voltageRangeV: number | null;
  remark: string | null;
  parserProfileId: string;
}

export interface CyclingDataset {
  schemaVersion: 'cycling-dataset-v1';
  datasetId: string;
  fileName: string;
  sourcePath?: string;
  contentSignature: string;
  sourceFormat: CyclingSourceFormat;
  capacityConvention: CapacityAccumulationConvention;
  cycleNumberSource: CycleNumberSource;
  totalRecords: number;
  cycleNumbers: number[];
  firstActivePolarity: CyclePolarity | null;
  branches: CycleBranchTrace[];
  metadata: CyclingDatasetMetadata;
  warnings: string[];
}

export interface CyclingAnalysisConfig {
  activeMassMg: number | null;
  nominalOneCMa: number | null;
  retentionBaselineMode: RetentionBaselineMode;
  customBaselineCycle: number;
  ceConvention: CeConventionMode;
  selectedOverlayCycles: number[];
  icaBinMv: number;
  dvaBinMah: number | null;
  sgWindow: SavitzkyGolayWindow;
  icaMagnitudeMode: boolean;
  peakProminenceRatio: number;
}

export interface CycleSummaryRow {
  cycleNumber: number;
  qChargeMah: number | null;
  qDischargeMah: number | null;
  qChargeMahPerG: number | null;
  qDischargeMahPerG: number | null;
  coulombicEfficiencyPct: number | null;
  energyChargeMwh: number | null;
  energyDischargeMwh: number | null;
  specificEnergyChargeWhPerKg: number | null;
  specificEnergyDischargeWhPerKg: number | null;
  energyEfficiencyPct: number | null;
  vMidChargeV: number | null;
  vMidDischargeV: number | null;
  deltaVMidV: number | null;
  meanChargeCurrentMa: number | null;
  meanDischargeCurrentMa: number | null;
  medianActiveCurrentMa: number | null;
  cRateApprox: number | null;
  retentionPct: number | null;
  isPartialCycle: boolean;
  qcFlags: CycleQcFlag[];
}

export interface RateStageSummary {
  stageNumber: number;
  startCycle: number;
  endCycle: number;
  cycleCount: number;
  medianCurrentMa: number;
  cRateApprox: number | null;
  cRateLabel: string;
  meanCapacityMah: number;
  stdCapacityMah: number;
  meanSpecificCapacityMahPerG: number | null;
  stdSpecificCapacityMahPerG: number | null;
  retentionVsStage1Pct: number | null;
  recoveryVsInitialLowRatePct: number | null;
}

export interface IcaPeakRow {
  cycleNumber: number;
  polarity: CyclePolarity;
  peakOrder: number;
  peakVoltageV: number;
  peakHeight: number;
  peakMagnitude: number;
  heightUnit: 'mAh/(g·V)' | 'mAh/V';
  fwhmMv: number;
  area: number;
  areaUnit: 'mAh/g' | 'mAh';
  shiftMvVsRefCycle: number | null;
}

export interface BranchIcaDvaCurve {
  cycleNumber: number;
  polarity: CyclePolarity;
  requestedBinMv: number;
  effectiveBinMv: number;
  deltaVQuantMv: number;
  effectiveSgWindow: number;
  strippedCvPoints: number;
  voltageGridV: number[];
  /** Signed (>0 charge, <0 discharge) unless magnitudeMode=true, in mAh/(g·V) if activeMassMg>0 else mAh/V. */
  dQdV: number[];
  icaUnit: 'mAh/(g·V)' | 'mAh/V';
  capacityGridQ: number[];
  capacityUnit: 'mAh/g' | 'mAh';
  /** Signed (>0 charge, <0 discharge) unless magnitudeMode=true, in V·g/mAh if activeMassMg>0 else V/mAh. */
  dVdQ: number[];
  dvaUnit: 'V·g/mAh' | 'V/mAh';
  peaks: IcaPeakRow[];
  qcFlags: IcaQcFlag[];
}

export interface VoltageProfileCurve {
  cycleNumber: number;
  polarity: CyclePolarity;
  voltageV: number[];
  capacityMah: number[];
  specificCapacityMahPerG: number[] | null;
  hasCvHoldTail: boolean;
  cvTailStartIndex: number | null;
  cvTailStartIsExclusive?: boolean;
}

export interface CyclingAnalysisResult {
  datasetId: string;
  contentSignature: string;
  effectiveActiveMassMg: number | null;
  capacityUnit: 'mAh/g' | 'mAh';
  energyUnit: 'Wh/kg' | 'mWh';
  resolvedCeConvention: ResolvedCeConvention;
  primaryReversiblePolarity: CyclePolarity;
  baselineCycleUsed: number | null;
  baselineCapacityMah: number | null;
  selectedOverlayCycles: number[];
  cycleRows: CycleSummaryRow[];
  rateStages: RateStageSummary[];
  voltageProfiles: VoltageProfileCurve[];
  icaDvaCurves: BranchIcaDvaCurve[];
  icaPeaks: IcaPeakRow[];
  warnings: string[];
}
