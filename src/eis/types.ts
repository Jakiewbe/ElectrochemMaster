export interface SpectrumMetadata {
  file_path: string;
  technique: string;
  instrument_model: string;
  acquired_at: string | null;
  note: string;
  header: Record<string, string>;
  source_format: string;
}

export interface SpectrumData {
  metadata: SpectrumMetadata;
  freq_hz: number[];
  z_real_ohm: number[];
  z_imag_ohm: number[];
  z_mod_ohm: number[];
  phase_deg: number[];
}

export interface QualityIssue {
  severity: 'error' | 'warning' | 'info' | string;
  message: string;
}

export interface QualityReport {
  status: 'pass' | 'warn' | 'fail' | string;
  issues: QualityIssue[];
  kk_status: string;
  kk_message: string;
  suspected_outlier_indices?: number[];
}

export interface LinKkResult {
  status: 'pass' | 'warn' | 'fail' | string;
  message: string;
  n_rc_elements: number;
  mu_criterion: number;
  rms_residual_pct: number;
  max_residual_pct: number;
  freq_hz: number[];
  residual_real_pct: number[];
  residual_imag_pct: number[];
}

export interface SegmentDetection {
  requested_mode: string;
  resolved_mode: 'single' | 'double' | string;
  peak_indices: number[];
  split_indices: number[];
}

export interface InspectDataResult {
  n_points: number;
  quality: QualityReport;
  segmentation: SegmentDetection;
}

export interface AppliedFitConditions {
  requested_model_key: string;
  resolved_model_key: string;
  remove_inductive: boolean;
  f_min_hz: number | null;
  f_max_hz: number | null;
  excluded_indices: number[];
  manual_splits: number[] | null;
  total_points: number;
  used_points: number;
  effective_f_min_hz: number | null;
  effective_f_max_hz: number | null;
}

export interface FitOutcome {
  model_key: string;
  model_label: string;
  status: 'ok' | 'warn' | 'failed' | string;
  message: string;
  parameters: Record<string, number>;
  statistics: Record<string, number>;
  predicted_real_ohm: number[] | null;
  predicted_imag_ohm: number[] | null;
  masked_points: number;
  preprocess_actions: string[];
  fallback_from: string | null;
  diagnosis_type: string;
  diagnosis_severity: string;
  diagnosis_explanation: string;
  diagnosis_suggestions: string[];
  confidence_intervals: Record<string, [number, number]>;
  correlation_matrix_max: number | null;
  applied_conditions?: AppliedFitConditions | null;
}

export interface EisSpectrumSettings {
  modelKey: string;
  fMinHz: number | null;
  fMaxHz: number | null;
  excludedIndices: number[];
  manualSplits: number[] | null;
  removeInductive: boolean;
}

export interface EisBatchConfig {
  mode: 'per_spectrum' | 'uniform';
  uniformModelKey: string;
  keepPerSpectrumMasks: boolean;
  uniformFMinHz: number | null;
  uniformFMaxHz: number | null;
  uniformRemoveInductive: boolean;
}

export interface BatchSpectrumSpec {
  spectrum: SpectrumData;
  model_key: string;
  manual_splits: number[] | null;
  remove_inductive: boolean;
  f_min_hz: number | null;
  f_max_hz: number | null;
  excluded_indices: number[];
}

export interface BatchItemResult {
  file: string;
  label: string;
  quality: QualityReport | null;
  fit: FitOutcome | null;
  error: string | null;
  potential_v?: number | null;
  potential_source?: string;
  needs_refit?: boolean;
}

export interface BatchSummary {
  model_key: string;
  model_label: string;
  items: BatchItemResult[];
  n_total: number;
  n_ok: number;
  n_warn: number;
  n_failed: number;
}

export type NativeDrtLambdaMode = 'default' | 'manual' | 'gcv' | 'l_curve';

export interface DrtLambdaCandidate {
  lambda: number;
  residual_norm: number;
  roughness_norm: number;
  gcv_score: number;
  effective_dof: number;
}

export interface NativeDrtPeak {
  tau_s: number;
  log10_tau: number;
  characteristic_freq_hz: number;
  gamma_peak_ohm: number;
  area_r_ohm: number;
  cpe_n_est: number;
}

export interface NativeDrtResult {
  file_label: string;
  lambda_used: number;
  lambda_source: string;
  rs_ohm: number;
  l_henry?: number;
  inductance_mode?: number;
  tau_s: number[];
  log10_tau: number[];
  gamma_ohm: number[];
  pred_real_ohm: number[];
  pred_imag_ohm: number[];
  rms_rel_residual_pct: number;
  peaks: NativeDrtPeak[];
  lambda_scan?: DrtLambdaCandidate[];
  selection_warning?: string | null;
}

export interface MatlabDrtRequest {
  spectra: SpectrumData[];
  output_dir: string;
  matlab_exe: string;
  drttools_dir: string;
  matlab_bridge_dir: string;
  method?: string;
  drt_type?: number;
  lambda_value?: number;
  coeff_value?: number;
  inductance_mode?: number;
  line_x_axis?: string;
  logtau_breaks?: number[];
}

export interface MatlabDrtCurvePreview {
  file_label: string;
  log10_tau: number[];
  tau_s: number[];
  gamma_ohm: number[];
}

export interface MatlabDrtResult {
  command: string;
  return_code: number | null;
  stdout: string;
  stderr: string;
  staging_dir: string;
  output_dir: string;
  output_files: string[];
  workbook_path: string | null;
  curves: MatlabDrtCurvePreview[];
}

export interface ClassifiedFile {
  path: string;
  name: string;
  domain: FileDomain;
}

export interface DevResourcePaths {
  matlab_exe: string | null;
  matlab_bridge_dir: string | null;
  drttools_dir: string | null;
  default_output_dir: string | null;
}

export interface CCSegment {
  source_path: string;
  source_name: string;
  sample_id: string;
  target_voltage_v: number | null;
  mode: 'charge' | 'discharge' | string;
  sample_interval_s: number;
  voltage_v: number[];
  current_sign_raw: number;
  sequence_key: number | null;
}

export interface CCCurve {
  sample_id: string;
  mode: 'charge' | 'discharge' | string;
  segments: CCSegment[];
  total_time_s: number[];
  segment_time_s: number[];
  voltage_v: number[];
  segment_index: number[];
  source_file: string[];
}

export type FileDomain = 'eis' | 'cc' | 'pulse' | 'project' | 'unknown';
