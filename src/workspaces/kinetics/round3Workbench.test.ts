import { describe, expect, it } from 'vitest';
import { createCvHybridDemoDataset } from '../../adapters/cv/cvDemo';
import { createCyclingRateDemoDataset } from '../../adapters/cycling/cyclingDemo';
import {
  CA_DEMO_R0_OHM,
  CA_DEMO_RSS_OHM,
  createPotentiostaticDemoDataset,
} from '../../adapters/potentiostatic/caDemo';
import { createPittCathodeDemoDataset } from '../../adapters/potentiostatic/pittDemo';
import type { FitOutcome, SpectrumData } from '../../eis/types';
import {
  UNIFIED_PROJECT_SCHEMA,
  packUnifiedWorkbenchProject,
  unpackUnifiedWorkbenchProject,
} from '../../eis/unifiedProject';
import { createXlsxWorkbook } from '../../platform/xlsx';
import { analyzeCyclingDataset } from '../../science/cycling';
import { analyzePittDataset } from '../../science/pitt';
import {
  deserializeKineticsStateFromArchive,
  formatKineticsImportSummary,
  hasImportedKineticsItems,
  mergeImportedKineticsState,
  parseRoutedKineticsItems,
  serializeKineticsStateForArchive,
  shouldInterceptDropForKinetics,
} from '../../shell/sessionKineticsHelper';
import {
  buildMultiDiffusivitySheet,
  collectMultiMethodDiffusivitySeries,
} from '../crossModal/MultiDiffusivitySection';
import { buildJointWorkbookSheets, type CrossModalEisPoint } from '../crossModal/crossModalExport';
import { DEFAULT_EIS_DERIVED_STATE } from '../eis/EisDerivedViews';
import { buildCyclingWorkbookSheets } from './CyclingTab';
import { buildCvWorkbookSheets, evaluateCvSuite } from './CvTab';
import { buildPittWorkbookSheets } from './PittTab';
import { buildTransferenceWorkbookSheets, evaluateTransferenceDataset } from './TransferenceTab';
import { buildCombinedKineticsOriginPayload } from './kineticsOriginBuilder';
import {
  countKineticsItems,
  createDefaultCaStateSettings,
  createDefaultPittStateSettings,
  createEmptyKineticsState,
  normalizeKineticsPersistedState,
} from './kineticsState';

function makeWarburgSpectrum(filePath: string, sigmaW: number): SpectrumData {
  const freqs = [100, 31.62, 10, 3.162, 1.0, 0.3162, 0.1, 0.03162, 0.01];
  const zReal: number[] = [];
  const zImag: number[] = [];
  const zMod: number[] = [];
  const phase: number[] = [];
  for (const f of freqs) {
    const invSqrtW = 1 / Math.sqrt(2 * Math.PI * f);
    const re = 15 + sigmaW * invSqrtW;
    const im = -sigmaW * invSqrtW;
    zReal.push(re);
    zImag.push(im);
    zMod.push(Math.hypot(re, im));
    phase.push((Math.atan2(im, re) * 180) / Math.PI);
  }
  return {
    metadata: {
      file_path: filePath,
      technique: 'PEIS',
      instrument_model: 'VSP-300',
      acquired_at: null,
      note: '',
      header: {},
      source_format: 'mpt',
    },
    freq_hz: freqs,
    z_real_ohm: zReal,
    z_imag_ohm: zImag,
    z_mod_ohm: zMod,
    phase_deg: phase,
  };
}

function makeSimpleFit(rs: number, rct: number, sp: SpectrumData): FitOutcome {
  return {
    model_key: 'randles_cpe',
    model_label: 'Rs + (Rct || Q)',
    status: 'ok',
    message: 'converged',
    parameters: { Rs: rs, Rct: rct },
    statistics: { chi2_reduced: 1.2e-4 },
    predicted_real_ohm: sp.z_real_ohm.map((v) => v * 0.998),
    predicted_imag_ohm: sp.z_imag_ohm.map((v) => v * 0.998),
    masked_points: 0,
    preprocess_actions: [],
    fallback_from: null,
    diagnosis_type: 'none',
    diagnosis_severity: 'info',
    diagnosis_explanation: '',
    diagnosis_suggestions: [],
    confidence_intervals: {},
    correlation_matrix_max: 0.4,
  };
}

describe('Round 3 Bruce–Vincent + Planar PITT + CrossModal + Origin integration', () => {
  it('round-trips all 4 Kinetics modalities in .ecproject with workbench-state.json at ZIP offset 0', async () => {
    const cycDemo = createCyclingRateDemoDataset();
    const cvDemo = createCvHybridDemoDataset();
    const caDemo = createPotentiostaticDemoDataset();
    const pittDemo = createPittCathodeDemoDataset();

    const state = mergeImportedKineticsState(createEmptyKineticsState(), {
      cyclingDatasets: [cycDemo],
      cvCurves: cvDemo.curves,
      caDatasets: [caDemo],
      pittDatasets: [pittDemo.dataset],
    });
    state.activeSubTab = 'pitt';
    state.caSettingsById[caDemo.datasetId] = createDefaultCaStateSettings(caDemo, {
      resistanceSource: 'manual',
      manualR0Ohm: CA_DEMO_R0_OHM,
      manualRssOhm: CA_DEMO_RSS_OHM,
    });
    state.pittSettingsById[pittDemo.dataset.datasetId] = createDefaultPittStateSettings(
      pittDemo.dataset,
      pittDemo.config,
    );

    expect(countKineticsItems(state)).toBe(1 + cvDemo.curves.length + 1 + 1);
    expect(hasImportedKineticsItems({ cyclingDatasets: [], cvCurves: [], caDatasets: [caDemo] })).toBe(true);
    expect(
      formatKineticsImportSummary({
        cyclingDatasets: [cycDemo],
        cvCurves: cvDemo.curves,
        caDatasets: [caDemo],
        pittDatasets: [pittDemo.dataset],
      }),
    ).toHaveLength(4);

    const kinJson = serializeKineticsStateForArchive(state);
    expect(kinJson).not.toBeNull();

    const archiveBlob = await packUnifiedWorkbenchProject(
      {
        kind: UNIFIED_PROJECT_SCHEMA,
        version: '0.5.1',
        savedAtIso: '2026-12-04T00:00:00Z',
        eisSpectra: [],
        eisFitsByKey: {},
        eisExcludedByKey: {},
        ccCurves: [],
        voltageOverrides: {},
        tempOverrides: {},
      },
      null,
      kinJson,
    );

    const rawZip = new Uint8Array(await archiveBlob.arrayBuffer());
    const fnLen = new DataView(rawZip.buffer).getUint16(26, true);
    expect(new TextDecoder().decode(rawZip.subarray(30, 30 + fnLen))).toBe('workbench-state.json');

    const unpacked = await unpackUnifiedWorkbenchProject(archiveBlob);
    const restored = deserializeKineticsStateFromArchive(unpacked.kineticsStateJson);
    expect(restored.activeSubTab).toBe('pitt');
    expect(restored.caDatasets).toHaveLength(1);
    expect(restored.caSettingsById[caDemo.datasetId]?.config.manualR0Ohm).toBe(CA_DEMO_R0_OHM);
    expect(restored.pittDatasets).toHaveLength(1);
    expect(restored.pittSettingsById[pittDemo.dataset.datasetId]?.config.thicknessValue).toBe(40);

    // Tampered contentSignature on CA or PITT settings is pruned automatically
    const tampered = normalizeKineticsPersistedState({
      ...restored,
      caSettingsById: {
        [caDemo.datasetId]: {
          datasetId: caDemo.datasetId,
          contentSignature: 'corrupted-sig',
          config: restored.caSettingsById[caDemo.datasetId].config,
        },
      },
      pittSettingsById: {
        [pittDemo.dataset.datasetId]: {
          datasetId: pittDemo.dataset.datasetId,
          contentSignature: 'corrupted-sig',
          config: restored.pittSettingsById[pittDemo.dataset.datasetId].config,
        },
      },
    });
    expect(tampered.caSettingsById[caDemo.datasetId]).toBeUndefined();
    expect(tampered.pittSettingsById[pittDemo.dataset.datasetId]).toBeUndefined();
  });

  it('routes CHI/BioLogic CA and PITT headers globally while keeping Pulse GITT and folder isolation intact', async () => {
    const chiCa = new TextEncoder().encode(
      'Chronoamperometry\nInit E (V) = 0.01\nTime/sec, Current/A\n0.0, 1.0e-4\n10.0, 8.0e-5\n20.0, 6.5e-5\n30.0, 6.0e-5\n40.0, 5.8e-5\n50.0, 5.8e-5\n',
    );
    const chiPitt = new TextEncoder().encode(
      'Multi-Potential Steps\nTime/sec, Potential/V, Current/A\n0.0, 3.80, 0.0\n1.0, 3.85, 5.0e-4\n5.0, 3.85, 2.2e-4\n15.0, 3.85, 9.0e-5\n30.0, 3.85, 3.5e-5\n60.0, 3.85, 8.0e-6\n',
    );
    const mptGitt = new TextEncoder().encode(
      'EC-Lab ASCII FILE\nNb header lines : 4\n\ntime/s\tEwe/V\t<I>/mA\n0.0\t3.60\t0.10\n',
    );
    expect(shouldInterceptDropForKinetics('sym_ca.txt', chiCa, 'eis')).toBe('transference');
    expect(shouldInterceptDropForKinetics('film_pitt.txt', chiPitt, 'pulse')).toBe('pitt');
    expect(shouldInterceptDropForKinetics('ncm_gitt.mpt', mptGitt, 'pulse')).toBeNull();
    expect(shouldInterceptDropForKinetics('ncm_gitt.mpt', mptGitt, 'eis')).toBeNull();

    // Multi-folder isolation + tab-aware parsing on KineticsWorkbench
    const genericCaA = new TextEncoder().encode(
      'Time_s,Current_uA\n0,100\n10,80\n30,65\n60,59\n120,58\n180,58\n',
    );
    const genericCaB = new TextEncoder().encode(
      'Time_s,Current_uA\n0,120\n10,92\n30,74\n60,68\n120,66\n180,66\n',
    );
    const routedCa = await parseRoutedKineticsItems(
      [
        { name: 'batch1/pol.csv', bytes: genericCaA, targetTab: 'cycling' },
        { name: 'batch2/pol.csv', bytes: genericCaB, targetTab: 'cycling' },
      ],
      'transference',
    );
    expect(routedCa.errors).toEqual([]);
    expect(routedCa.caDatasets).toHaveLength(2);

    let st = mergeImportedKineticsState(createEmptyKineticsState(), routedCa);
    expect(st.activeSubTab).toBe('transference');
    expect(st.caDatasets).toHaveLength(2);
    const id1 = st.caDatasets[0].datasetId;
    st.caSettingsById[id1].config.manualR0Ohm = 42;

    // Re-importing identical batch1/pol.csv preserves manualR0Ohm = 42; modified content resets it
    const sameReimport = await parseRoutedKineticsItems(
      [{ name: 'batch1/pol.csv', bytes: genericCaA, targetTab: 'transference' }],
      'transference',
    );
    st = mergeImportedKineticsState(st, sameReimport);
    expect(st.caSettingsById[id1].config.manualR0Ohm).toBe(42);

    const modReimport = await parseRoutedKineticsItems(
      [{ name: 'batch1/pol.csv', bytes: genericCaB, targetTab: 'transference' }],
      'transference',
    );
    st = mergeImportedKineticsState(st, modReimport);
    expect(st.caSettingsById[id1].config.manualR0Ohm).toBeNull();
  });

  it('builds 4-modality combined XLSX and Python-compatible Origin payload with paired EIS Nyquist', async () => {
    const cycDemo = createCyclingRateDemoDataset();
    const cvDemo = createCvHybridDemoDataset();
    const caDemo = createPotentiostaticDemoDataset();
    const pittDemo = createPittCathodeDemoDataset();

    const spBefore = makeWarburgSpectrum('before_pol.mpt', 12);
    const spAfter = makeWarburgSpectrum('after_pol.mpt', 14);
    const eisFits: Record<string, FitOutcome> = {
      'before_pol.mpt': makeSimpleFit(60, CA_DEMO_R0_OHM, spBefore),
      'after_pol.mpt': makeSimpleFit(61, CA_DEMO_RSS_OHM, spAfter),
    };

    const state = mergeImportedKineticsState(createEmptyKineticsState(), {
      cyclingDatasets: [cycDemo],
      cvCurves: cvDemo.curves,
      caDatasets: [caDemo],
      pittDatasets: [pittDemo.dataset],
    });
    state.caSettingsById[caDemo.datasetId] = createDefaultCaStateSettings(caDemo, {
      resistanceSource: 'eis_pair',
      beforeEisKey: 'before_pol.mpt',
      afterEisKey: 'after_pol.mpt',
    });
    state.pittSettingsById[pittDemo.dataset.datasetId] = createDefaultPittStateSettings(
      pittDemo.dataset,
      pittDemo.config,
    );

    const originPayload = buildCombinedKineticsOriginPayload({
      state,
      stylePreset: 'nature_clean',
      eisSpectra: [spBefore, spAfter],
      eisFitsByKey: eisFits,
      eisSettingsByKey: {},
      eisDirtyByKey: {},
    }) as Record<string, Record<string, unknown>>;

    expect(originPayload).not.toBeNull();
    expect(originPayload.style_preset).toBe('nature_clean');
    expect(Array.isArray((originPayload.cycling as Record<string, unknown>).voltage_profiles)).toBe(true);
    expect((originPayload.cv as Record<string, unknown>).power_law).toBeDefined();
    expect((originPayload.cv as Record<string, unknown>).dunn).toBeDefined();
    expect(
      ((originPayload.cv as Record<string, unknown>).randles_sevcik as Record<string, unknown>)
        .scan_rate_unit,
    ).toBe('V/s');
    const bvSec = originPayload.transference as Record<string, unknown>;
    expect(bvSec.t_plus_bv).toBeCloseTo(0.4709, 3);
    expect(Array.isArray(bvSec.time_s)).toBe(true);
    expect(bvSec.before_eis).toBeDefined();
    expect(bvSec.after_eis).toBeDefined();
    expect((originPayload.pitt as Record<string, unknown>).representative_step).toBeDefined();

    // Combined 4-modality XLSX workbook
    const cycSheets = buildCyclingWorkbookSheets(cycDemo, analyzeCyclingDataset(cycDemo));
    const cvSheets = buildCvWorkbookSheets(
      evaluateCvSuite(state.cvCurves, state.cvConfig, state.cvScanRateOverrides),
      state.cvConfig,
    );
    const bvSheets = buildTransferenceWorkbookSheets(
      caDemo,
      evaluateTransferenceDataset({
        dataset: caDemo,
        config: state.caSettingsById[caDemo.datasetId].config,
        eisSpectra: [spBefore, spAfter],
        eisFitsByKey: eisFits,
      }),
    );
    const pittSheets = buildPittWorkbookSheets(
      pittDemo.dataset,
      analyzePittDataset(pittDemo.dataset, pittDemo.config),
    );
    const allSheets = [...cycSheets, ...cvSheets, ...bvSheets, ...pittSheets];
    const blob = await createXlsxWorkbook(allSheets);
    expect(blob.size).toBeGreaterThan(4096);
  });

  it('aggregates GITT, PITT (short & long), EIS Warburg, and CV Randles–Ševčík into CrossModal D(E)', async () => {
    const cvDemo = createCvHybridDemoDataset();
    const pittDemo = createPittCathodeDemoDataset();
    const kinState = mergeImportedKineticsState(createEmptyKineticsState(), {
      cyclingDatasets: [],
      cvCurves: cvDemo.curves,
      pittDatasets: [pittDemo.dataset],
    });
    kinState.cvConfig = {
      ...kinState.cvConfig,
      electrodeAreaValue: 1.0,
      concentrationValue: 0.02,
      concentrationUnit: 'mol_L',
      electronCount: 1,
    };
    kinState.pittSettingsById[pittDemo.dataset.datasetId] = createDefaultPittStateSettings(
      pittDemo.dataset,
      pittDemo.config,
    );

    const sp38 = makeWarburgSpectrum('eis_3.85V.mpt', 18.0);
    const fit38 = makeSimpleFit(15, 25, sp38);
    const eisPoints: CrossModalEisPoint[] = [
      {
        idx: 0,
        key: 'eis_3.85V.mpt',
        fileName: 'eis_3.85V.mpt',
        sampleId: 'S1',
        hasExplicitSampleId: false,
        shortLabel: '3.85 V',
        voltageV: 3.85,
        temperatureC: 25,
        timeMin: null,
        fit: fit38,
        isDirty: false,
        metricVal: 25,
      },
    ];

    const multiSeries = collectMultiMethodDiffusivitySeries({
      visibleGittSeries: [
        {
          seriesId: 'gitt-1',
          seriesLabel: 'Cathode Charge',
          color: '#2563EB',
          points: [
            { pulseOrder: 1, medianVoltageV: 3.8, dAppCm2PerS: 1.8e-10 },
            { pulseOrder: 2, medianVoltageV: 3.9, dAppCm2PerS: 2.4e-10 },
          ],
        },
      ],
      eisPoints,
      eisSpectra: [sp38],
      eisFitsByKey: { 'eis_3.85V.mpt': fit38 },
      eisSettingsByKey: {},
      eisDerivedStateByKey: {
        'eis_3.85V.mpt': {
          ...DEFAULT_EIS_DERIVED_STATE,
          areaValue: '1.13',
          concentrationValue: '25.0',
        },
      },
      kineticsState: kinState,
    });

    const methods = multiSeries.map((s) => s.method);
    expect(methods).toContain('GITT');
    expect(methods).toContain('PITT_short');
    expect(methods).toContain('PITT_long');
    expect(methods).toContain('EIS_Warburg');

    const sheet = buildMultiDiffusivitySheet(multiSeries);
    expect(sheet).not.toBeNull();
    expect(sheet!.name).toBe('7_Multi_Method_D');

    const jointSheets = buildJointWorkbookSheets({
      eisPoints,
      visibleGittSeries: [],
      pulsePayload: { gittSeries: [], dcrRows: [] },
      ccCurves: [],
      arrheniusResult: null,
      eisMetric: 'Rct',
      extraSheets: sheet ? [sheet] : undefined,
    });
    expect(jointSheets.map((s) => s.name)).toContain('7_Multi_Method_D');
  });
});
