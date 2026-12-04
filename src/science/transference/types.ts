export type TransferenceQcStatus = 'pass' | 'review' | 'rejected';

export type TransferenceQcCode =
  | 'invalid_polarization_bias'
  | 'missing_eis_fit'
  | 'stale_eis_fit'
  | 'eis_fit_failed'
  | 'blocking_or_missing_interfacial_resistance'
  | 'invalid_interfacial_resistance'
  | 'insufficient_transient_points'
  | 'insufficient_steady_state_points'
  | 'non_positive_or_reversed_current'
  | 'steady_state_not_reached'
  | 'interfacial_drop_exceeds_bias'
  | 'ill_conditioned_denominator'
  | 'unphysical_t_plus_out_of_unit_interval'
  | 'large_polarization_bias'
  | 'coarse_initial_sampling'
  | 'log_extrapolation_degraded'
  | 'i0_ohmic_mismatch'
  | 'moderate_steady_state_drift'
  | 'noisy_steady_state_plateau'
  | 'rising_current_transient'
  | 'bulk_resistance_drift'
  | 'identical_eis_pair_selected'
  | 'eis_fit_warn_status';

export type InitialCurrentMode = 'header_or_first_sample' | 'short_time_log_extrapolation';

export type InitialCurrentSource =
  | 'manual_override'
  | 'instrument_header'
  | 'first_sample'
  | 'short_time_log_extrapolation'
  | 'unavailable';

export type ResistanceSourceMode = 'manual' | 'eis_pair';

export type InterfacialResistanceMode = 'total_interfacial' | 'Rct_only';

export type CaSourceFormat = 'biologic_mpt' | 'chi_txt' | 'tabular_csv' | 'synthetic_demo';

export const IDEAL_RATIO_REFERENCE_LABEL = '理想近似 I_ss / I_0（忽略界面阻抗演变）' as const;

export interface CaTransientDataset {
  datasetId: string;
  fileName: string;
  sourcePath?: string;
  contentSignature: string;
  sourceFormat: CaSourceFormat;
  /** Elapsed time in seconds relative to polarization step onset `t0 = 0`. */
  timeS: number[];
  /** Raw signed current in SI Amperes (`A`). */
  currentA: number[];
  /** Optional potential trace in SI Volts (`V`). */
  potentialV: number[] | null;
  /** Step onset timestamp in the shifted coordinate (`0` for standard transients). */
  stepOnsetTimeS: number;
  /** Raw clock offset subtracted when normalizing multi-step recordings (`s`). */
  rawTimeOffsetS: number;
  /** Bias step detected from file header or potential column (`mV`, signed). */
  detectedDeltaVMv: number | null;
  /** Optional initial current reported in instrument header (`A`, signed). */
  headerInitialCurrentA: number | null;
  /** Nominal sampling interval reported in header (`s`). */
  headerSampleIntervalS: number | null;
  /** Optional default paired resistances bundled with synthetic demo (`Ohm`). */
  defaultPairedResistances?: {
    r0Ohm: number;
    rssOhm: number;
    rb0Ohm?: number | null;
    rbSsOhm?: number | null;
  } | null;
  warnings: string[];
}

export interface TransferenceAnalysisConfig {
  /** Applied polarization bias step `ΔV` in `mV` (signed; `null` when missing from file and unconfirmed). */
  deltaVMv: number | null;
  /** Explicit user confirmation marker for `deltaVMv` when `detectedDeltaVMv === null`. */
  deltaVConfirmed?: boolean;
  /** Source of interfacial resistances `R0` and `Rss`. */
  resistanceSource: ResistanceSourceMode;
  /** Manual pre-polarization interfacial resistance `R0` (`Ω`). */
  manualR0Ohm: number | null;
  /** Manual post-polarization steady-state interfacial resistance `Rss` (`Ω`). */
  manualRssOhm: number | null;
  /** Optional manual pre-polarization bulk ohmic resistance `Rb,0` (`Ω`). */
  manualRb0Ohm: number | null;
  /** Optional manual post-polarization bulk ohmic resistance `Rb,ss` (`Ω`). */
  manualRbSsOhm: number | null;
  /** Selected pre-polarization EIS spectrum key when `resistanceSource === 'eis_pair'`. */
  beforeEisKey: string | null;
  /** Selected post-polarization EIS spectrum key when `resistanceSource === 'eis_pair'`. */
  afterEisKey: string | null;
  /** Shared extraction rule enforced identically across before & after EIS spectra. */
  interfacialResistanceMode: InterfacialResistanceMode;
  /** Initial current `I0` extraction strategy. */
  i0Mode: InitialCurrentMode;
  /** Optional manual `I0` override in `mA` (signed in same polarity as raw current). */
  manualI0Ma: number | null;
  /** Optional custom steady-state start time (`s` relative to step onset). */
  ssWindowStartS: number | null;
  /** Optional custom steady-state end time (`s` relative to step onset). */
  ssWindowEndS: number | null;
  /** Default tail fraction `[0.05, 0.50]` when custom window bounds are null (default `0.15`). */
  ssTailFraction: number;
}

/**
 * Pure structural snapshot of an EIS `FitOutcome` plus staleness state so `science/transference`
 * stays strictly decoupled from `src/eis/*` while auditing fit freshness and circuit topology.
 */
export interface TransferenceEisFitSnapshot {
  spectrumKey?: string;
  label?: string;
  model_key: string;
  model_label?: string;
  status: string;
  parameters: Readonly<Record<string, number>>;
  needsRefit?: boolean;
  staleReason?: string | null;
}

export interface TransferenceEisSingleExtraction {
  ok: boolean;
  rIntOhm: number | null;
  rbOhm: number | null;
  formulaUsed: string | null;
  qcCode: TransferenceQcCode | null;
  errorMessage: string | null;
  warnStatus: boolean;
}

export interface TransferenceEisPairInput {
  beforeFit: TransferenceEisFitSnapshot | null;
  afterFit: TransferenceEisFitSnapshot | null;
  beforeMissingSpectrum?: boolean;
  afterMissingSpectrum?: boolean;
  interfacialMode: InterfacialResistanceMode;
}

export interface TransferenceEisPairExtraction {
  ok: boolean;
  interfacialMode: InterfacialResistanceMode;
  r0Ohm: number | null;
  rssOhm: number | null;
  rb0Ohm: number | null;
  rbSsOhm: number | null;
  beforeFormula: string | null;
  afterFormula: string | null;
  qcCodes: TransferenceQcCode[];
  diagnostics: string[];
}

export interface BruceVincentScalarInput {
  /** Polarization bias `ΔV` in `mV` (signed). */
  deltaVMv: number;
  /** Initial current `I0` in `A` (signed). */
  i0A: number;
  /** Steady-state current `Iss` in `A` (signed). */
  issA: number;
  /** Initial interfacial resistance `R0` in `Ω`. */
  r0Ohm: number | null;
  /** Steady-state interfacial resistance `Rss` in `Ω`. */
  rssOhm: number | null;
  /** Optional initial bulk ohmic resistance `Rb,0` in `Ω`. */
  rb0Ohm?: number | null;
  /** Optional steady-state bulk ohmic resistance `Rb,ss` in `Ω`. */
  rbSsOhm?: number | null;
}

export interface BruceVincentCoreResult {
  /** Accepted cation transference number `t_{+,BV} ∈ (0, 1)`, or `null` when `qcStatus === 'rejected'`. */
  tPlusBv: number | null;
  /** Unclamped algebraic Evans–Vincent–Bruce ratio (NEVER clamped to `[0, 1]`). */
  rawUnclampedTPlus: number | null;
  /** Ideal zero-interfacial-resistance reference `Iss / I0`. */
  tPlusIdeal: number | null;
  idealReferenceLabel: typeof IDEAL_RATIO_REFERENCE_LABEL;
  /** Effective positive bias magnitude `|ΔV|` in SI `V`. */
  deltaVEffV: number;
  /** Polarity sign (`+1` or `-1`) derived from `ΔV`. */
  polaritySign: 1 | -1;
  /** Polarity-normalized initial current `I0` (`A`). */
  i0EffA: number;
  /** Polarity-normalized steady-state current `Iss` (`A`). */
  issEffA: number;
  r0Ohm: number | null;
  rssOhm: number | null;
  rb0Ohm: number | null;
  rbSsOhm: number | null;
  /** Theoretical initial ohmic ceiling `ΔV_eff / (Rb,0 + R0)` (`A`) when `Rb,0 > 0`. */
  i0OhmicCeilingA: number | null;
  i0OhmicRelativeDeviation: number | null;
  /** `ΔV_eff - I0 * R0` (`V`). */
  effectiveInitialDriveV: number | null;
  /** `ΔV_eff - Iss * Rss` (`V`). */
  effectiveSteadyDriveV: number | null;
  /** `(ΔV_eff - Iss * Rss) / ΔV_eff`. */
  denominatorConditionRatio: number | null;
  qcStatus: TransferenceQcStatus;
  qcCodes: TransferenceQcCode[];
  diagnostics: string[];
}

export interface LogDecayDiagnosticTrace {
  timeS: number[];
  lnDeltaCurrent: number[];
  usedInRegression: boolean[];
  fitSlopePerS: number | null;
  fitInterceptLnA: number | null;
  fitRSquared: number | null;
  fitTauS: number | null;
  extrapolatedI0EffA: number | null;
}

export interface SteadyStateWindowAudit {
  windowStartS: number;
  windowEndS: number;
  windowSpanS: number;
  pointCount: number;
  meanCurrentEffA: number;
  stdCurrentA: number;
  rsd: number;
  slopeAmpPerS: number;
  rSquared: number;
  relativeDrift: number;
}

export interface TransferenceAnalysisResult extends BruceVincentCoreResult {
  datasetId: string;
  fileName: string;
  resistanceSource: ResistanceSourceMode;
  interfacialResistanceMode: InterfacialResistanceMode;
  beforeFormula: string | null;
  afterFormula: string | null;
  i0Mode: InitialCurrentMode;
  i0Source: InitialCurrentSource;
  i0SampleTimeS: number | null;
  firstSampleDelayS: number;
  steadyStateAudit: SteadyStateWindowAudit | null;
  logDecayTrace: LogDecayDiagnosticTrace;
  /** Polarity-normalized current trace `I(t) * sign(ΔV)` in SI `A` aligned with `dataset.timeS`. */
  normalizedCurrentA: number[];
}
