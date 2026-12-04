import type { EisSpectrumSettings, FitOutcome, SpectrumData } from '../../eis/types';
import type { OriginStylePreset } from '../../platform/originBridge';
import { analyzeCyclingDataset, type CyclingDataset } from '../../science/cycling';
import { analyzePittDataset } from '../../science/pitt';
import { evaluateCvSuite } from './CvTab';
import type { KineticsPersistedStateV1 } from './kineticsState';
import { buildPittOriginPayload } from './pittExport';
import { buildTransferenceOriginPayload, evaluateTransferenceDataset } from './transferenceExport';

function buildCyclingOriginSection(
  dataset: CyclingDataset,
  cfg?: Parameters<typeof analyzeCyclingDataset>[1],
) {
  const res = analyzeCyclingDataset(dataset, cfg);
  const useSpec = res.capacityUnit === 'mAh/g';

  const vqByCycle = new Map<
    number,
    {
      cycle_index: number;
      label: string;
      charge_capacity: number[];
      charge_voltage_v: number[];
      discharge_capacity: number[];
      discharge_voltage_v: number[];
    }
  >();
  for (const vp of res.voltageProfiles) {
    let entry = vqByCycle.get(vp.cycleNumber);
    if (!entry) {
      entry = {
        cycle_index: vp.cycleNumber,
        label: `Cycle ${vp.cycleNumber}`,
        charge_capacity: [],
        charge_voltage_v: [],
        discharge_capacity: [],
        discharge_voltage_v: [],
      };
      vqByCycle.set(vp.cycleNumber, entry);
    }
    const qArr = useSpec && vp.specificCapacityMahPerG ? vp.specificCapacityMahPerG : vp.capacityMah;
    if (vp.polarity === 'charge') {
      entry.charge_capacity = [...qArr];
      entry.charge_voltage_v = [...vp.voltageV];
    } else {
      entry.discharge_capacity = [...qArr];
      entry.discharge_voltage_v = [...vp.voltageV];
    }
  }

  const icaByCycle = new Map<
    number,
    {
      cycle_index: number;
      label: string;
      charge_voltage_v: number[];
      charge_dq_dv: number[];
      charge_q_grid: number[];
      charge_dv_dq: Array<number | null>;
      discharge_voltage_v: number[];
      discharge_dq_dv: number[];
      discharge_q_grid: number[];
      discharge_dv_dq: Array<number | null>;
    }
  >();
  for (const ic of res.icaDvaCurves) {
    let entry = icaByCycle.get(ic.cycleNumber);
    if (!entry) {
      entry = {
        cycle_index: ic.cycleNumber,
        label: `Cycle ${ic.cycleNumber}`,
        charge_voltage_v: [],
        charge_dq_dv: [],
        charge_q_grid: [],
        charge_dv_dq: [],
        discharge_voltage_v: [],
        discharge_dq_dv: [],
        discharge_q_grid: [],
        discharge_dv_dq: [],
      };
      icaByCycle.set(ic.cycleNumber, entry);
    }
    if (ic.polarity === 'charge') {
      entry.charge_voltage_v = [...ic.voltageGridV];
      entry.charge_dq_dv = [...ic.dQdV];
      entry.charge_q_grid = [...ic.capacityGridQ];
      entry.charge_dv_dq = [...ic.dVdQ];
    } else {
      entry.discharge_voltage_v = [...ic.voltageGridV];
      entry.discharge_dq_dv = [...ic.dQdV];
      entry.discharge_q_grid = [...ic.capacityGridQ];
      entry.discharge_dv_dq = [...ic.dVdQ];
    }
  }

  return {
    label: dataset.fileName,
    capacity_unit: res.capacityUnit,
    cycles: res.cycleRows.map((r) => ({
      cycle_index: r.cycleNumber,
      cycle_number: r.cycleNumber,
      q_charge: useSpec ? r.qChargeMahPerG : r.qChargeMah,
      q_discharge: useSpec ? r.qDischargeMahPerG : r.qDischargeMah,
      ce_pct: r.coulombicEfficiencyPct,
      retention_pct: r.retentionPct,
    })),
    rate_stages: res.rateStages.map((s) => ({
      stage_number: s.stageNumber,
      start_cycle: s.startCycle,
      end_cycle: s.endCycle,
      c_rate_label: s.cRateLabel,
      mean_capacity: useSpec ? s.meanSpecificCapacityMahPerG : s.meanCapacityMah,
      retention_pct: s.retentionVsStage1Pct,
      recovery_pct: s.recoveryVsInitialLowRatePct,
    })),
    voltage_profiles: Array.from(vqByCycle.values()),
    ica_curves: Array.from(icaByCycle.values()),
  };
}

export function buildCombinedKineticsOriginPayload(params: {
  state: KineticsPersistedStateV1;
  stylePreset: OriginStylePreset;
  eisSpectra: readonly SpectrumData[];
  eisFitsByKey: Record<string, FitOutcome>;
  eisSettingsByKey: Record<string, EisSpectrumSettings>;
  eisDirtyByKey: Record<string, boolean>;
}): Record<string, unknown> | null {
  const { state, stylePreset, eisSpectra, eisFitsByKey, eisSettingsByKey, eisDirtyByKey } = params;
  const payload: Record<string, unknown> = {
    scope: 'project',
    style_preset: stylePreset,
  };
  let sectionCount = 0;

  const activeCycling =
    state.cyclingDatasets.find((d) => d.datasetId === state.selectedCyclingId) ??
    state.cyclingDatasets[0] ??
    null;
  if (activeCycling) {
    const saved = state.cyclingSettingsById[activeCycling.datasetId];
    const cfg =
      saved && saved.contentSignature === activeCycling.contentSignature ? saved.config : undefined;
    payload.cycling = buildCyclingOriginSection(activeCycling, cfg);
    sectionCount += 1;
  }

  if (state.cvCurves.length > 0) {
    const cvRes = evaluateCvSuite(state.cvCurves, state.cvConfig, state.cvScanRateOverrides);
    const included = cvRes.curves.filter((c) => c.includedInFit);
    if (included.length > 0) {
      payload.cv = {
        curves: included.map((c) => ({
          label: c.label,
          scan_rate_mv_s: c.effectiveScanRateMvPerS,
          potential_v: c.fullLoop.potentialV,
          current_ma: c.fullLoop.currentA.map((v) => v * 1000),
        })),
        power_law: {
          anodic:
            cvRes.bValue.anodic.bValue !== null
              ? {
                  scan_rate_mv_s: cvRes.bValue.anodic.points.map((p) => p.scanRateMvPerS),
                  peak_current_ma: cvRes.bValue.anodic.points.map((p) => p.absPeakCurrentA * 1000),
                  b_value: cvRes.bValue.anodic.bValue,
                  ci95_half_width: cvRes.bValue.anodic.ci95HalfWidth,
                  r_squared: cvRes.bValue.anodic.rSquared,
                }
              : undefined,
          cathodic:
            cvRes.bValue.cathodic.bValue !== null
              ? {
                  scan_rate_mv_s: cvRes.bValue.cathodic.points.map((p) => p.scanRateMvPerS),
                  peak_current_ma: cvRes.bValue.cathodic.points.map((p) => p.absPeakCurrentA * 1000),
                  b_value: cvRes.bValue.cathodic.bValue,
                  ci95_half_width: cvRes.bValue.cathodic.ci95HalfWidth,
                  r_squared: cvRes.bValue.cathodic.rSquared,
                }
              : undefined,
        },
        dunn:
          cvRes.dunn.gridPoints.length > 0
            ? (() => {
                const sqrt1000 = Math.sqrt(1000);
                return {
                  reference_scan_rate_mv_s: cvRes.dunn.referenceScanRateMvPerS,
                  capacitive_fraction_pct: cvRes.dunn.boundedEnvelopeCapPct,
                  raw_capacitive_fraction_pct: cvRes.dunn.rawAlgebraicCapPct,
                  anodic: {
                    potential_v: cvRes.dunn.gridPoints.map((g) => g.potentialV),
                    total_current_ma: cvRes.dunn.gridPoints.map((g) => g.iTotalAnodicA * 1000),
                    i_cap_env_ma: cvRes.dunn.gridPoints.map((g) => g.iCapEnvAnodicA * 1000),
                    capacitive_current_ma: cvRes.dunn.gridPoints.map((g) => g.iCapEnvAnodicA * 1000),
                    i_cap_reg_ma: cvRes.dunn.gridPoints.map((g) => g.iCapAnodicA * 1000),
                    i_diff_reg_ma: cvRes.dunn.gridPoints.map((g) => g.iDiffAnodicA * 1000),
                    k1: cvRes.dunn.gridPoints.map((g) => g.k1AnodicF),
                    k2: cvRes.dunn.gridPoints.map((g) => g.k2AnodicAmpSqrtSPerSqrtV * sqrt1000),
                  },
                  cathodic: {
                    potential_v: cvRes.dunn.gridPoints.map((g) => g.potentialV),
                    total_current_ma: cvRes.dunn.gridPoints.map((g) => g.iTotalCathodicA * 1000),
                    i_cap_env_ma: cvRes.dunn.gridPoints.map((g) => g.iCapEnvCathodicA * 1000),
                    capacitive_current_ma: cvRes.dunn.gridPoints.map((g) => g.iCapEnvCathodicA * 1000),
                    i_cap_reg_ma: cvRes.dunn.gridPoints.map((g) => g.iCapCathodicA * 1000),
                    i_diff_reg_ma: cvRes.dunn.gridPoints.map((g) => g.iDiffCathodicA * 1000),
                    k1: cvRes.dunn.gridPoints.map((g) => g.k1CathodicF),
                    k2: cvRes.dunn.gridPoints.map((g) => g.k2CathodicAmpSqrtSPerSqrtV * sqrt1000),
                  },
                };
              })()
            : undefined,
        randles_sevcik: {
          scan_rate_unit: 'V/s',
          anodic:
            cvRes.randlesSevcik.anodic.slopeAmpPerSqrtVs !== null
              ? {
                  scan_rate_v_s: cvRes.randlesSevcik.anodic.points.map((p) => p.scanRateVs),
                  peak_current_ma: cvRes.randlesSevcik.anodic.points.map((p) => p.absPeakCurrentA * 1000),
                  d_cv_cm2_s: cvRes.randlesSevcik.anodic.dCvCm2PerS,
                  r_squared: cvRes.randlesSevcik.anodic.rSquared,
                }
              : undefined,
          cathodic:
            cvRes.randlesSevcik.cathodic.slopeAmpPerSqrtVs !== null
              ? {
                  scan_rate_v_s: cvRes.randlesSevcik.cathodic.points.map((p) => p.scanRateVs),
                  peak_current_ma: cvRes.randlesSevcik.cathodic.points.map((p) => p.absPeakCurrentA * 1000),
                  d_cv_cm2_s: cvRes.randlesSevcik.cathodic.dCvCm2PerS,
                  r_squared: cvRes.randlesSevcik.cathodic.rSquared,
                }
              : undefined,
        },
      };
      sectionCount += 1;
    }
  }

  const activeCa =
    state.caDatasets.find((d) => d.datasetId === state.selectedCaId) ?? state.caDatasets[0] ?? null;
  if (activeCa) {
    const saved = state.caSettingsById[activeCa.datasetId];
    const cfg = saved && saved.contentSignature === activeCa.contentSignature ? saved.config : undefined;
    const bvRes = evaluateTransferenceDataset({
      dataset: activeCa,
      config: cfg,
      eisSpectra,
      eisFitsByKey,
      eisSettingsByKey,
      eisDirtyByKey,
    });
    payload.transference = buildTransferenceOriginPayload(activeCa, bvRes, stylePreset, {
      config: cfg,
      eisSpectra,
      eisFitsByKey,
      eisSettingsByKey,
      eisDirtyByKey,
    });
    sectionCount += 1;
  }

  const activePitt =
    state.pittDatasets.find((d) => d.datasetId === state.selectedPittId) ??
    state.pittDatasets[0] ??
    null;
  if (activePitt) {
    const saved = state.pittSettingsById[activePitt.datasetId];
    const cfg =
      saved && saved.contentSignature === activePitt.contentSignature ? saved.config : undefined;
    const pittRes = analyzePittDataset(activePitt, cfg);
    const pittPayload = buildPittOriginPayload(activePitt, pittRes, { stylePreset });
    payload.pitt = pittPayload.pitt;
    sectionCount += 1;
  }

  return sectionCount > 0 ? payload : null;
}
