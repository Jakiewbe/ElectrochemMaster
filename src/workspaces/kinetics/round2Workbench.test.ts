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
  createKineticsImportGate,
  deserializeKineticsStateFromArchive,
  mergeImportedKineticsState,
  parseRoutedKineticsItems,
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

    // Regression (Round 2.1 B13a & Round 2.4 B13): GITT/Pulse CSV with `Step_Type` or `Step ID` must NEVER be hijacked as CV,
    // whereas a genuine CHI CV with `Note = after galvanostatic cycling` MUST still route to 'cv' globally!
    const gittPotentialCsvHead = new TextEncoder().encode(
      'Time(s),Potential/V,Current/A,Step_Type\n0,3.20,0.001,CC_Chg\n10,3.25,0.0,Rest\n',
    );
    expect(shouldInterceptDropForKinetics('gitt_potential.csv', gittPotentialCsvHead, 'eis')).toBeNull();
    expect(shouldInterceptDropForKinetics('gitt_potential.csv', gittPotentialCsvHead, 'pulse')).toBeNull();

    const chiCvAfterGalvNote = new TextEncoder().encode(
      'Cyclic Voltammetry\nNote = after galvanostatic cycling\nInit E (V) = 2.0\nScan Rate (V/s) = 0.001\nPotential/V, Current/A\n2.0, -1e-5\n',
    );
    expect(shouldInterceptDropForKinetics('chi_after_gc.txt', chiCvAfterGalvNote, 'eis')).toBe('cv');
  });

  it('never bleeds overrides across different filenames (foo.csv -> bar.csv) and routes Step ID CSV to cycling even on CV tab', async () => {
    const bytesFooOld = new TextEncoder().encode(
      'Potential (V),Current (mA)\n0.0,-0.1\n0.2,0.5\n0.4,1.2\n0.6,0.3\n0.4,-0.2\n0.2,-0.8\n0.0,-0.1\n',
    );
    const bytesFooNew = new TextEncoder().encode(
      'Potential (V),Current (mA)\n0.0,-0.2\n0.2,0.9\n0.4,2.1\n0.6,0.6\n0.4,-0.3\n0.2,-1.5\n0.0,-0.2\n',
    );
    const stepIdCsv = new TextEncoder().encode(
      'Time(s),Step ID,Potential/V,Current/A\n0,1,3.20,0.01\n20,1,3.40,0.01\n40,2,3.30,-0.01\n60,2,3.10,-0.01\n',
    );

    const initParsed = await parseRoutedKineticsItems(
      [
        { name: 'foo.csv', bytes: bytesFooOld, targetTab: 'cv' },
        { name: 'bar.csv', bytes: bytesFooNew, targetTab: 'cv' },
      ],
      'cv',
    );
    let state = mergeImportedKineticsState(createEmptyKineticsState(), initParsed);
    const fooId = state.cvCurves.find((c) => c.fileName === 'foo.csv')!.curveId;
    state.cvScanRateOverrides[fooId] = {
      contentSignature: state.cvCurves.find((c) => c.fileName === 'foo.csv')!.contentSignature,
      scanRateMvPerS: '9',
      signConventionOverride: 'polarographic_cathodic_pos',
    };

    // Replace both foo.csv and bar.csv simultaneously, giving new bar.csv the exact bytes of old foo.csv
    const swappedParsed = await parseRoutedKineticsItems(
      [
        { name: 'foo.csv', bytes: bytesFooNew, targetTab: 'cv' },
        { name: 'bar.csv', bytes: bytesFooOld, targetTab: 'cv' },
        { name: 'step_id_cycler.csv', bytes: stepIdCsv, targetTab: 'cycling' },
      ],
      'cv',
    );
    expect(swappedParsed.cyclingDatasets).toHaveLength(1);
    expect(swappedParsed.cvCurves).toHaveLength(2);

    state = mergeImportedKineticsState(state, swappedParsed);
    const barCurve = state.cvCurves.find((c) => c.fileName === 'bar.csv')!;
    expect(state.cvScanRateOverrides[barCurve.curveId]).toBeUndefined();
    expect(state.cvScanRateOverrides[fooId]).toBeUndefined();
  });

  it('replaces same-path CV curves & prunes stale overrides on content change while preserving identical-file settings', () => {
    const cycDemo = createCyclingRateDemoDataset();
    const cvDemo = createCvHybridDemoDataset();
    const firstCurve = { ...cvDemo.curves[0], fileName: 'scan_1mVps.csv' };

    let state = mergeImportedKineticsState(createEmptyKineticsState(), {
      cyclingDatasets: [cycDemo],
      cvCurves: [firstCurve],
    });
    state.cyclingSettingsById[cycDemo.datasetId] = createDefaultCyclingDatasetSettings(cycDemo, {
      activeMassMg: 21.5,
    });
    state.cvScanRateOverrides[firstCurve.curveId] = {
      contentSignature: firstCurve.contentSignature,
      scanRateMvPerS: '2',
    };

    // Re-importing identical cycling + CV files preserves user settings and scan-rate override
    const afterSameImport = mergeImportedKineticsState(state, {
      cyclingDatasets: [cycDemo],
      cvCurves: [firstCurve],
    });
    expect(afterSameImport.cyclingSettingsById[cycDemo.datasetId]?.config.activeMassMg).toBe(21.5);
    expect(afterSameImport.cvCurves).toHaveLength(1);
    expect(afterSameImport.cvScanRateOverrides[firstCurve.curveId]?.scanRateMvPerS).toBe('2');

    // Re-importing modified `scan_1mVps.csv` replaces the old curve (still 1 curve, never 2!) and prunes stale override
    const updatedCurve = {
      ...firstCurve,
      contentSignature: 'modified-content-sig-v2',
      nominalScanRateMvPerS: 1,
    };
    const afterModifiedImport = mergeImportedKineticsState(afterSameImport, {
      cyclingDatasets: [],
      cvCurves: [updatedCurve],
    });
    expect(afterModifiedImport.cvCurves).toHaveLength(1);
    expect(afterModifiedImport.cvCurves[0].contentSignature).toBe('modified-content-sig-v2');
    expect(afterModifiedImport.cvScanRateOverrides[firstCurve.curveId]).toBeUndefined();
  });

  it('rejects oversized kinetics-state.json before packing and warns about kinetics on truncated ZIP rescue', async () => {
    const oversizedJson = 'x'.repeat(192 * 1024 * 1024 + 64);
    await expect(
      packUnifiedWorkbenchProject(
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
        oversizedJson,
      ),
    ).rejects.toThrow('unified_project_kinetics_state_too_large');

    const validBlob = await packUnifiedWorkbenchProject(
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
      '{"schemaVersion":"electrochemmaster_kinetics_v1"}',
    );
    const fullBytes = new Uint8Array(await validBlob.arrayBuffer());
    // Truncate trailing central directory to trigger truncated-ZIP rescue
    const truncated = new Blob([fullBytes.subarray(0, fullBytes.length - 20)]);
    const rescued = await unpackUnifiedWorkbenchProject(truncated);
    expect(rescued.recoveryWarning).toContain('循环/CV 动力学');

    // Also lock 128 MiB workbench-state.json limit before save dialog
    await expect(
      packUnifiedWorkbenchProject(
        {
          kind: UNIFIED_PROJECT_SCHEMA,
          version: '0.5.1',
          savedAtIso: 'x'.repeat(128 * 1024 * 1024 + 64),
          eisSpectra: [],
          eisFitsByKey: {},
          eisExcludedByKey: {},
          ccCurves: [],
          voltageOverrides: {},
          tempOverrides: {},
        },
        null,
        null,
      ),
    ).rejects.toThrow('unified_project_state_too_large');
  });

  it('keeps distinct folders (folder1/scan.csv vs folder2/scan.csv), migrates legacy same-byte overrides, and never sends Step_Type CSV to CV', async () => {
    const cvCsvA = new TextEncoder().encode(
      'Scan Rate (mV/s) = 1\nPotential (V),Current (mA)\n0.0,-0.1\n0.2,0.5\n0.4,1.2\n0.6,0.3\n0.4,-0.2\n0.2,-0.8\n0.0,-0.1\n',
    );
    const cvCsvB = new TextEncoder().encode(
      'Scan Rate (mV/s) = 5\nPotential (V),Current (mA)\n0.0,-0.2\n0.2,1.1\n0.4,2.6\n0.6,0.7\n0.4,-0.4\n0.2,-1.9\n0.0,-0.2\n',
    );
    const gittCsv = new TextEncoder().encode(
      'Time(s),Potential/V,Current/A,Step_Type\n0,3.20,0.010,CC_Chg\n10,3.25,0.010,CC_Chg\n20,3.30,0.010,CC_Chg\n30,3.22,0.0,Rest\n40,3.21,-0.010,CC_Dchg\n50,3.15,-0.010,CC_Dchg\n',
    );

    // Even when activeSubTab is 'cv', Step_Type CSV must route to cyclingDatasets (0 CV curves!)
    const routed = await parseRoutedKineticsItems(
      [
        { name: 'C:\\data\\folder1\\scan.csv', bytes: cvCsvA, targetTab: 'cv' },
        { name: 'C:\\data\\folder2\\scan.csv', bytes: cvCsvB, targetTab: 'cv' },
        { name: 'C:\\data\\gitt_step.csv', bytes: gittCsv, targetTab: 'cycling' },
      ],
      'cv',
    );
    expect(routed.errors).toEqual([]);
    expect(routed.cvCurves).toHaveLength(2);
    expect(routed.cyclingDatasets).toHaveLength(1);

    const mergedFolders = mergeImportedKineticsState(createEmptyKineticsState(), routed);
    expect(mergedFolders.cvCurves).toHaveLength(2);

    // Legacy archive migration: old content-hash curveId with same contentSignature + basename migrates override
    const curveA = routed.cvCurves[0];
    const legacyState = createEmptyKineticsState();
    const legacyCurve = { ...curveA, curveId: 'cv-legacyhash12-0', fileName: 'scan.csv' };
    delete (legacyCurve as { sourcePath?: string }).sourcePath;
    legacyState.cvCurves = [legacyCurve];
    legacyState.cvScanRateOverrides['cv-legacyhash12-0'] = {
      contentSignature: curveA.contentSignature,
      scanRateMvPerS: '2.5',
      signConventionOverride: 'polarographic_cathodic_pos',
    };
    const singleDirReimport = await parseRoutedKineticsItems(
      [{ name: 'scan.csv', bytes: cvCsvA, targetTab: 'cv' }],
      'cv',
    );
    const migrated = mergeImportedKineticsState(legacyState, singleDirReimport);
    expect(migrated.cvCurves).toHaveLength(1);
    const newId = migrated.cvCurves[0].curveId;
    expect(migrated.cvScanRateOverrides[newId]?.scanRateMvPerS).toBe('2.5');
    expect(migrated.cvScanRateOverrides[newId]?.signConventionOverride).toBe('polarographic_cathodic_pos');
  });

  it('prevents slow-reading earlier global drop (10 mA) from overwriting fast-reading later drop (20 mA)', async () => {
    const gate = createKineticsImportGate();
    let state = createEmptyKineticsState();
    const makeCyclerBytes = (currentMa: number) =>
      new TextEncoder().encode(
        `Time(s),Voltage(V),Current(mA),Step_Type\n0,3.0,${currentMa},CC_Chg\n360,3.6,${currentMa},CC_Chg\n720,4.2,${currentMa},CC_Chg\n`,
      );

    let resolveSlowRead!: (bytes: Uint8Array) => void;
    const slowReadPromise = new Promise<Uint8Array>((resolve) => {
      resolveSlowRead = resolve;
    });

    const simulateGlobalDrop = async (readBytes: () => Promise<Uint8Array>) => {
      // Pre-read ticket assigned synchronously at routeDroppedFiles / routeNativePaths entry
      const callOrder = gate.nextCallOrder();
      const bytes = await readBytes();
      const targetTab = shouldInterceptDropForKinetics('cell_rate.csv', bytes, 'kinetics');
      if (!targetTab) return;
      const signal = gate.beginParse(callOrder);
      if (!signal) return;
      const parsed = await parseRoutedKineticsItems([{ name: 'cell_rate.csv', bytes, targetTab }], 'cycling', signal);
      if (!gate.canCommit(callOrder, signal)) return;
      state = mergeImportedKineticsState(state, parsed);
    };

    const dropSlow10 = simulateGlobalDrop(() => slowReadPromise);
    const dropFast20 = simulateGlobalDrop(async () => makeCyclerBytes(20));

    await dropFast20;
    expect(state.cyclingDatasets).toHaveLength(1);
    expect(state.cyclingDatasets[0].branches[0].currentMa[0]).toBeCloseTo(20, 6);

    // Now slow read of 10 mA resolves AFTER 20 mA already committed
    resolveSlowRead(makeCyclerBytes(10));
    await dropSlow10;
    expect(state.cyclingDatasets).toHaveLength(1);
    expect(state.cyclingDatasets[0].branches[0].currentMa[0]).toBeCloseTo(20, 6);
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
