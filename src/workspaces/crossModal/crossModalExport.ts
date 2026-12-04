import type { XlsxCellValue, XlsxSheet } from '../../platform/xlsx';
import { formatCompactNumber } from '../../components/formatters';
import type { ArrheniusFitResult } from '../../eis/arrhenius';
import type { CCCurve, FitOutcome } from '../../eis/types';
import type {
  ElectrodeRoleV1,
  GittResultV1,
  MobileIonSpeciesV1,
} from '../../science/contracts';

export interface CrossModalGittSeries {
  seriesId: string;
  datasetId?: string;
  visibleInPulse?: boolean;
  seriesLabel: string;
  color: string;
  polarity?: 'charge' | 'discharge';
  mobileIon?: MobileIonSpeciesV1;
  diffusivityLabel?: string;
  electrodeRole?: ElectrodeRoleV1;
  metricKind?: GittResultV1['metricKind'];
  modelApplicability?: GittResultV1['modelApplicability'];
  interpretationScope?: GittResultV1['interpretationScope'];
  cellConfiguration?: 'half_cell' | 'three_electrode' | 'full_cell';
  points: Array<{
    pulseOrder: number;
    medianVoltageV: number;
    xValue?: number;
    dAppCm2PerS: number;
  }>;
}

export interface CrossModalDcrRow {
  fileName: string;
  eventIndex: number;
  terminalOhm: number | null;
  pulsePolarity?: 'discharge' | 'charge';
  socPrePulsePct?: number | null;
  ocvBaselineV?: number | null;
  activeResistanceOhm?: number | null;
}

export interface PulseCrossModalPayload {
  gittSeries: CrossModalGittSeries[];
  dcrRows: CrossModalDcrRow[];
}

export type CrossModalEisMetric = 'Rct' | 'Rsei' | 'Rs' | 'Wo_R';

export interface CrossModalEisPoint {
  idx: number;
  key: string;
  fileName: string;
  sampleId: string;
  hasExplicitSampleId: boolean;
  shortLabel: string;
  voltageV: number | null;
  temperatureC: number | null;
  timeMin: number | null;
  fit: FitOutcome | null;
  isDirty: boolean;
  metricVal: number | null;
}

export const fmtCrossVal = (v: number | null | undefined, digits = 4): string =>
  formatCompactNumber(v, digits, 1e-2, 1e4);

export function buildJointWorkbookSheets(params: {
  eisPoints: readonly CrossModalEisPoint[];
  visibleGittSeries: readonly CrossModalGittSeries[];
  pulsePayload: PulseCrossModalPayload;
  ccCurves: readonly CCCurve[];
  arrheniusResult: ArrheniusFitResult | null;
  eisMetric: CrossModalEisMetric;
  conductivitySheet?: XlsxSheet | null;
  extraSheets?: readonly XlsxSheet[];
}): XlsxSheet[] {
  const {
    eisPoints,
    visibleGittSeries,
    pulsePayload,
    ccCurves,
    arrheniusResult,
    eisMetric,
    conductivitySheet,
    extraSheets,
  } = params;
  const sheets: XlsxSheet[] = [];

  if (eisPoints.length > 0) {
    const cols = [
      'Index', 'Sample', 'File', 'Voltage_V', 'Temperature_C', 'Time_min', 'Model',
      'Rs_Ohm', 'Rsei_Ohm', 'Rct_Ohm', 'C_eff_ct_F', 'Tau_ct_s', 'Wo_R_Ohm', 'Wo_T_s', 'Wo_P', 'Chi2_Reduced',
    ];
    const rows: Record<string, XlsxCellValue>[] = eisPoints.map((p) => ({
      Index: p.idx + 1,
      Sample: p.sampleId,
      File: p.fileName,
      Voltage_V: p.voltageV,
      Temperature_C: p.temperatureC,
      Time_min: p.timeMin,
      Model: p.fit?.model_label ?? '未拟合',
      Rs_Ohm: p.fit?.parameters.Rs ?? null,
      Rsei_Ohm: p.fit?.parameters.Rsei ?? null,
      Rct_Ohm: p.fit?.parameters.Rct ?? null,
      C_eff_ct_F: p.fit?.statistics.c_eff_ct_f ?? p.fit?.statistics.c_eff_f ?? null,
      Tau_ct_s: p.fit?.statistics.tau_ct_s ?? p.fit?.statistics.tau_eff_s ?? null,
      Wo_R_Ohm: p.fit?.parameters.Wo_R ?? null,
      Wo_T_s: p.fit?.parameters.Wo_T ?? null,
      Wo_P: p.fit?.parameters.Wo_P ?? null,
      Chi2_Reduced: p.fit?.statistics.chi2_reduced ?? null,
    }));
    sheets.push({ name: '1_EIS_Kinetics', columns: cols, rows });
  }

  const exportGittSeries =
    visibleGittSeries.length > 0 ? visibleGittSeries : pulsePayload.gittSeries;
  if (exportGittSeries.length > 0) {
    const cols = [
      'Series',
      'Polarity',
      'Mobile_Ion',
      'Pulse_Order',
      'Median_Voltage_V',
      'D_app_cm2_s',
      'log10_D_app',
    ];
    const rows: Record<string, XlsxCellValue>[] = exportGittSeries.flatMap((s) =>
      s.points.map((pt) => ({
        Series: s.seriesLabel,
        Polarity: s.polarity ?? null,
        Mobile_Ion: s.mobileIon ?? null,
        Pulse_Order: pt.pulseOrder,
        Median_Voltage_V: pt.medianVoltageV,
        D_app_cm2_s: pt.dAppCm2PerS,
        log10_D_app: pt.dAppCm2PerS > 0 ? Math.log10(pt.dAppCm2PerS) : null,
      })),
    );
    sheets.push({ name: '2_GITT_Diffusion', columns: cols, rows });
  }

  if (pulsePayload.dcrRows.length > 0) {
    const cols = [
      'File',
      'Event_Index',
      'Polarity',
      'SOC_Pct',
      'OCV_V',
      'Active_DCR_Ohm',
      'Terminal_DCR_Ohm',
    ];
    const rows: Record<string, XlsxCellValue>[] = pulsePayload.dcrRows.map((r) => ({
      File: r.fileName,
      Event_Index: r.eventIndex,
      Polarity: r.pulsePolarity ?? null,
      SOC_Pct: r.socPrePulsePct ?? null,
      OCV_V: r.ocvBaselineV ?? null,
      Active_DCR_Ohm: r.activeResistanceOhm ?? r.terminalOhm,
      Terminal_DCR_Ohm: r.terminalOhm,
    }));
    sheets.push({ name: '3_DCR_Resistance', columns: cols, rows });
  }

  if (ccCurves.length > 0) {
    const cols = [
      'Sample',
      'Mode',
      'Segment_Index',
      'Start_V',
      'End_V',
      'Target_V',
      'Points',
      'Duration_s',
      'Source_File',
    ];
    const rows: Record<string, XlsxCellValue>[] = ccCurves.flatMap((c) =>
      c.segments.map((seg, idx) => ({
        Sample: c.sample_id,
        Mode: c.mode,
        Segment_Index: idx + 1,
        Start_V: seg.voltage_v[0] ?? null,
        End_V: seg.voltage_v[seg.voltage_v.length - 1] ?? null,
        Target_V: seg.target_voltage_v,
        Points: seg.voltage_v.length,
        Duration_s: Math.max(0, (seg.voltage_v.length - 1) * seg.sample_interval_s),
        Source_File: seg.source_name,
      })),
    );
    sheets.push({ name: '4_CC_Segments', columns: cols, rows });
  }

  if (arrheniusResult) {
    const cols = [
      'Label',
      'Metric',
      'Form',
      'Temperature_C',
      'Temperature_K',
      'Inv_1000_T_K',
      'Resistance_Ohm',
      'Ln_Conductance',
      'Fitted_Ln_Conductance',
      'Ea_kJ_mol',
      'Ea_eV',
      'Uncertainty_eV',
      'R_Squared',
    ];
    const rows: Record<string, XlsxCellValue>[] = arrheniusResult.points.map((pt, idx) => ({
      Label: pt.label,
      Metric: eisMetric,
      Form: arrheniusResult.form,
      Temperature_C: pt.temperatureC,
      Temperature_K: pt.temperatureK,
      Inv_1000_T_K: pt.inv1000TK,
      Resistance_Ohm: pt.resistanceOhm,
      Ln_Conductance: pt.lnConductance,
      Fitted_Ln_Conductance: pt.fittedLnConductance,
      Ea_kJ_mol: idx === 0 ? arrheniusResult.activationEnergyKjPerMol : null,
      Ea_eV: idx === 0 ? arrheniusResult.activationEnergyEv : null,
      Uncertainty_eV: idx === 0 ? arrheniusResult.uncertaintyEv : null,
      R_Squared: idx === 0 ? arrheniusResult.rSquared : null,
    }));
    sheets.push({ name: '5_EIS_Arrhenius', columns: cols, rows });
  }

  if (conductivitySheet && conductivitySheet.rows.length > 0) {
    sheets.push(conductivitySheet);
  }
  if (extraSheets) {
    for (const s of extraSheets) if (s.rows.length > 0) sheets.push(s);
  }

  return sheets;
}
