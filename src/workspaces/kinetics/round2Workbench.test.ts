import { describe, expect, it } from 'vitest';
import { createCvHybridDemoDataset } from '../../adapters/cv/cvDemo';
import { createCyclingRateDemoDataset } from '../../adapters/cycling/cyclingDemo';
import {
  UNIFIED_PROJECT_SCHEMA,
  packUnifiedWorkbenchProject,
  unpackUnifiedWorkbenchProject,
} from '../../eis/unifiedProject';
import { createXlsxWorkbook } from '../../platform/xlsx';
import { analyzeCyclingDataset } from '../../science/cycling';
import {
  deserializeKineticsStateFromArchive,
  mergeImportedKineticsState,
  serializeKineticsStateForArchive,
  shouldInterceptDropForKinetics,
} from '../../shell/sessionKineticsHelper';
import { createEmptyKineticsState, normalizeKineticsPersistedState } from './kineticsState';
import { buildCyclingWorkbookSheets, createDefaultCyclingDatasetSettings } from './CyclingTab';
import { buildCvWorkbookSheets, evaluateCvSuite } from './CvTab';

describe('Round 2 KineticsWorkbench & .ecproject integration', () => {
  it('packs and unpacks kinetics-state.json while keeping workbench-state.json at ZIP offset 0', async () => {
    const cycDemo = createCyclingRateDemoDataset();
    const cvDemo = createCvHybridDemoDataset();
    const initial = mergeImportedKineticsState(createEmptyKineticsState(), {
      cyclingDatasets: [cycDemo],
      cvCurves: cvDemo.curves,
    });
    initial.activeSubTab = 'cv';
    initial.cyclingSettingsById[cycDemo.datasetId] = createDefaultCyclingDatasetSettings(cycDemo, {
      activeMassMg: 14.2,
      icaBinMv: 8,
    });
    initial.cvConfig = { ...initial.cvConfig, electrodeAreaValue: 1.13, concentrationValue: 0.01 };

    const kinJson = serializeKineticsStateForArchive(initial);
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

    // Verify ZIP local file header #0 is still `workbench-state.json` (truncated-ZIP rescue invariant!)
    const rawZip = new Uint8Array(await archiveBlob.arrayBuffer());
    const fnLen = new DataView(rawZip.buffer).getUint16(26, true);
    const firstEntryName = new TextDecoder().decode(rawZip.subarray(30, 30 + fnLen));
    expect(firstEntryName).toBe('workbench-state.json');

    const unpacked = await unpackUnifiedWorkbenchProject(archiveBlob);
    expect(unpacked.kineticsStateJson).toBe(kinJson);
    const restored = deserializeKineticsStateFromArchive(unpacked.kineticsStateJson);
    expect(restored.activeSubTab).toBe('cv');
    expect(restored.cyclingDatasets).toHaveLength(1);
    expect(restored.cyclingSettingsById[cycDemo.datasetId]?.config.activeMassMg).toBe(14.2);
    expect(restored.cvCurves).toHaveLength(cvDemo.curves.length);
    expect(restored.cvConfig.electrodeAreaValue).toBe(1.13);

    // Tampered contentSignature on cycling settings or CV override is automatically pruned on normalize
    const tampered = normalizeKineticsPersistedState({
      ...restored,
      cyclingSettingsById: {
        [cycDemo.datasetId]: {
          datasetId: cycDemo.datasetId,
          contentSignature: 'stale-sig',
          config: restored.cyclingSettingsById[cycDemo.datasetId].config,
        },
      },
      cvScanRateOverrides: {
        [cvDemo.curves[0].curveId]: { contentSignature: 'stale-sig', scanRateMvPerS: '99' },
      },
    });
    expect(tampered.cyclingSettingsById[cycDemo.datasetId]).toBeUndefined();
    expect(tampered.cvScanRateOverrides[cvDemo.curves[0].curveId]).toBeUndefined();
  });

  it('routes CHI Cyclic Voltammetry headers globally and preserves Pulse routing when not on kinetics', () => {
    const chiCvHead = new TextEncoder().encode(
      'Cyclic Voltammetry\nInit E (V) = 2.0\nScan Rate (V/s) = 0.001\nPotential/V, Current/A\n2.0, -1e-5\n',
    );
    expect(shouldInterceptDropForKinetics('sample_cv.txt', chiCvHead, 'eis')).toBe('cv');
    expect(shouldInterceptDropForKinetics('sample_cv.txt', chiCvHead, 'pulse')).toBe('cv');

    const cyclerCsvHead = new TextEncoder().encode('Time(s),Voltage(V),Current(mA),Step_Type\n0,3.2,1.0,CC_Chg\n');
    expect(shouldInterceptDropForKinetics('cell_gitt.csv', cyclerCsvHead, 'pulse')).toBeNull();
    expect(shouldInterceptDropForKinetics('cell_cycle.csv', cyclerCsvHead, 'kinetics')).toBe('cycling');
  });

  it('builds a combined Cycling + Multi-Scan CV multi-sheet XLSX workbook without errors', async () => {
    const cycDemo = createCyclingRateDemoDataset();
    const cycResult = analyzeCyclingDataset(cycDemo);
    const cvDemo = createCvHybridDemoDataset();
    const cvResult = evaluateCvSuite(cvDemo.curves, cvDemo.config);

    const combinedSheets = [
      ...buildCyclingWorkbookSheets(cycDemo, cycResult),
      ...buildCvWorkbookSheets(cvResult, cvDemo.config),
    ];
    expect(combinedSheets.length).toBe(11);
    const blob = await createXlsxWorkbook(combinedSheets);
    expect(blob.size).toBeGreaterThan(8000);
  });
});
