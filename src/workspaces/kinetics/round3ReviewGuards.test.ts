import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCvFileBytes } from '../../adapters/cv/parseCvDataset';
import { createCyclingRateDemoDataset } from '../../adapters/cycling/cyclingDemo';
import { createPotentiostaticDemoDataset } from '../../adapters/potentiostatic/caDemo';
import { parseCaTransientBytes } from '../../adapters/potentiostatic/parseCaTransient';
import { parsePittDataset } from '../../adapters/potentiostatic/parsePittDataset';
import { createPittCathodeDemoDataset } from '../../adapters/potentiostatic/pittDemo';
import { analyzeCvSuite, DEFAULT_CV_SUITE_CONFIG, type CvParsedCurve } from '../../science/cv';
import {
  analyzeCyclingDataset,
  resolveBranchCvTailCutExclusive,
  type CycleBranchTrace,
  type CyclingDataset,
} from '../../science/cycling';
import {
  analyzePittDataset,
  analyzePittStep,
  DEFAULT_PITT_ANALYSIS_CONFIG,
  extractPittCrossModalSeries,
  type PittDataset,
  type PittStepData,
} from '../../science/pitt';
import { analyzeTransferenceTransient } from '../../science/transference';
import {
  classifyAndStageDroppedFiles,
  createKineticsImportGate,
  mergeImportedKineticsState,
  resolveDroppedFileImportName,
  runGatedKineticsParseAndCommit,
} from '../../shell/sessionKineticsHelper';
import { collectMultiMethodDiffusivitySeries } from '../crossModal/MultiDiffusivitySection';
import { mergeImportedCvCurves, migrateCvOverridesForReimport } from './CvTab';
import { buildPittOriginPayload } from './PittTab';
import {
  buildTransferenceOriginPayload,
  evaluateTransferenceDataset,
  mergeImportedCaDatasets,
} from './TransferenceTab';
import { buildCombinedKineticsOriginPayload } from './kineticsOriginBuilder';
import {
  createDefaultCaStateSettings,
  createDefaultPittStateSettings,
  createEmptyKineticsState,
  normalizeKineticsPersistedState,
  readBrowserKineticsFilePayloads,
  resolveKineticsImportFileKey,
} from './kineticsState';

const enc = new TextEncoder();

function makeSlabCurrent200(tauS: number, deltaQInfC: number, dCm2PerS: number, thicknessUm: number): number {
  const dM2 = dCm2PerS * 1e-4;
  const lM = thicknessUm * 1e-6;
  const tauDiff = (lM * lM) / dM2;
  const coeff = (2 * deltaQInfC) / tauDiff;
  let total = 0;
  for (let k = 0; k < 200; k += 1) {
    const m = 2 * k + 1;
    const arg = -0.25 * m * m * Math.PI * Math.PI * (tauS / tauDiff);
    if (arg < -740) break;
    total += Math.exp(arg);
  }
  return coeff * total;
}

function makeSlabStep(durationS: number, extraCurrentA = 0): PittStepData {
  const taus: number[] = [];
  for (let t = 0.4; t <= Math.min(12, durationS); t += 0.4) taus.push(Number(t.toFixed(4)));
  for (let t = 14; t <= Math.min(80, durationS); t += 2) taus.push(t);
  for (let t = 90; t <= Math.min(400, durationS); t += 10) taus.push(t);
  for (let t = 440; t <= Math.min(1600, durationS); t += 40) taus.push(t);
  for (let t = 1700; t <= durationS; t += 100) taus.push(t);
  if (taus[taus.length - 1] !== durationS) taus.push(durationS);
  const cur = taus.map((tau) => makeSlabCurrent200(tau, 0.12, 4.0e-9, 40) + extraCurrentA);
  return {
    stepNumber: 1,
    startPotentialV: 3.65,
    targetPotentialV: 3.75,
    equilibriumPotentialV: 3.75,
    deltaPotentialV: 0.10,
    midPotentialV: 3.70,
    stepStartTimeS: 0,
    stepDurationS: durationS,
    hasFollowingRest: false,
    restDurationS: null,
    timeS: [...taus],
    tauS: taus,
    potentialV: taus.map(() => 3.75),
    currentA: cur,
  };
}

describe('Round 3.2 Codex Review Regression Guards (#1 through #16)', () => {
  it('#1 & #3: leaves retentionPct null when only partial cycles exist, and keeps CV tail cuts invariant across legacy restore & branch merge', () => {
    const baseDemo = createCyclingRateDemoDataset();
    const partialOnly: CyclingDataset = {
      ...baseDemo,
      datasetId: 'cyc-partial-only',
      fileName: 'half_dchg.csv',
      cycleNumbers: [1, 2],
      firstActivePolarity: 'discharge',
      branches: [
        {
          cycleNumber: 1,
          polarity: 'discharge',
          branchOrder: 0,
          stepIndices: [1],
          timeS: [0, 10, 20],
          voltageV: [3.8, 3.4, 3.0],
          currentMa: [-1, -1, -1],
          capacityMah: [0, 0.05, 0.10],
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          hadTimeGap: false,
        },
        {
          cycleNumber: 2,
          polarity: 'discharge',
          branchOrder: 1,
          stepIndices: [2],
          timeS: [30, 40, 50],
          voltageV: [3.8, 3.4, 3.0],
          currentMa: [-1, -1, -1],
          capacityMah: [0, 0.5, 1.0],
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          hadTimeGap: false,
        },
      ],
    };
    const res = analyzeCyclingDataset(partialOnly, {
      retentionBaselineMode: 'custom',
      customBaselineCycle: 1,
    });
    expect(res.baselineCycleUsed).toBeNull();
    expect(res.cycleRows.every((r) => r.retentionPct === null)).toBe(true);
    expect(res.warnings.some((w) => w.includes('no_complete_cycle_for_retention'))).toBe(true);

    // #3a: Legacy inclusive branch without cvTailStartIsExclusive keeps identical cut=5 regardless of datasetId prefix
    const inclusiveBranch: CycleBranchTrace = {
      cycleNumber: 1,
      polarity: 'charge',
      branchOrder: 0,
      stepIndices: [1],
      timeS: [0, 1, 2, 3, 4, 5, 6, 7],
      voltageV: [3.0, 3.2, 3.4, 3.6, 3.8, 3.8, 3.8, 3.8],
      currentMa: [10, 10, 10, 10, 10, 6, 3, 1],
      capacityMah: [0, 1, 2, 3, 4, 4.5, 4.8, 4.9],
      hasCvHoldTail: true,
      cvTailStartIndex: 4,
      hadTimeGap: false,
    };
    expect(resolveBranchCvTailCutExclusive(inclusiveBranch)).toBe(5);
    const normLegacy = normalizeKineticsPersistedState({
      cyclingDatasets: [
        {
          ...partialOnly,
          datasetId: 'legacy-non-cyc-id',
          branches: [inclusiveBranch],
        },
      ],
    });
    expect(resolveBranchCvTailCutExclusive(normLegacy.cyclingDatasets[0].branches[0])).toBe(5);

    // #3b: Prepending a 7-point CC branch onto a branch with cut=5 produces merged cut=12 (3 CV points stripped out of 15)
    const prefix7: CycleBranchTrace = {
      cycleNumber: 1,
      polarity: 'charge',
      branchOrder: 0,
      stepIndices: [1],
      timeS: [0, 1, 2, 3, 4, 5, 6],
      voltageV: [2.8, 2.83, 2.86, 2.89, 2.92, 2.95, 2.98],
      currentMa: [10, 10, 10, 10, 10, 10, 10],
      capacityMah: [0, 1, 2, 3, 4, 5, 6],
      hasCvHoldTail: false,
      cvTailStartIndex: null,
      hadTimeGap: false,
    };
    const mergedDs: CyclingDataset = {
      ...partialOnly,
      cycleNumbers: [1],
      branches: [prefix7, { ...inclusiveBranch, branchOrder: 1, stepIndices: [2] }],
    };
    const mergedRes = analyzeCyclingDataset(mergedDs);
    expect(mergedRes.voltageProfiles[0].capacityMah.length).toBe(15);
    expect(mergedRes.icaDvaCurves[0].strippedCvPoints).toBe(3);
  });

  it('#2 & #6: refines linear_prepeak beyond ±0.12 V to true corrected peak, and rejects Step ID even when Note mentions Cyclic Voltammetry', () => {
    // #2: Linear background shifts raw peak to 1.20 V while true Gaussian peak sits at 1.00 V (amplitude 1.000 A)
    const csvRows = ['Scan Rate (mV/s) = 10', 'Potential (V),Current (A)'];
    const potentials: number[] = [];
    for (let i = 0; i <= 140; i += 1) {
      const e = Number((i * 0.01).toFixed(4));
      potentials.push(e);
      const base = 0.05 + 2.5 * e;
      const faradaic =
        1.0 * Math.exp(-(((e - 1.0) / 0.08) ** 2)) +
        0.55 * Math.exp(-(((e - 1.2) / 0.04) ** 2));
      csvRows.push(`${e},${(base + faradaic).toFixed(6)}`);
    }
    for (let i = potentials.length - 2; i >= 0; i -= 1) {
      const e = potentials[i];
      const revI = -0.2 - 0.5 * Math.exp(-(((e - 0.85) / 0.08) ** 2));
      csvRows.push(`${e},${revI.toFixed(6)}`);
    }
    const parsedSlopeCurves = parseCvFileBytes('slope_10mVs.csv', enc.encode(csvRows.join('\n')));
    const rawRes = analyzeCvSuite({
      curves: parsedSlopeCurves,
      config: { ...DEFAULT_CV_SUITE_CONFIG, baselineMode: 'raw_zero' },
    });
    expect(rawRes.curves[0].epaV!).toBeCloseTo(1.2, 2);

    const prepeakRes = analyzeCvSuite({
      curves: parsedSlopeCurves,
      config: { ...DEFAULT_CV_SUITE_CONFIG, baselineMode: 'linear_prepeak' },
    });
    expect(prepeakRes.curves[0].epaV!).toBeCloseTo(1.0, 2);
    expect(prepeakRes.curves[0].ipaA!).toBeGreaterThan(0.98);

    // #2b: Negative-slope baseline with monotonic post-subtraction rise must mark isBoundaryFallback=true
    const monoRows = ['Scan Rate (mV/s) = 10', 'Potential (V),Current (A)'];
    for (let i = 0; i <= 140; i += 1) {
      const e = Number((i * 0.01).toFixed(4));
      const baseNeg = 1.2 - 0.9 * e;
      const monoSig = 1.15 / (1 + Math.exp(-(e - 1.02) / 0.06));
      monoRows.push(`${e},${(baseNeg + monoSig).toFixed(6)}`);
    }
    for (let i = 139; i >= 0; i -= 1) {
      const e = Number((i * 0.01).toFixed(4));
      monoRows.push(`${e},${(-0.2 - 0.4 * Math.exp(-(((e - 0.85) / 0.08) ** 2))).toFixed(6)}`);
    }
    const monoCurves = parseCvFileBytes('neg_slope_mono.csv', enc.encode(monoRows.join('\n')));
    const monoPrepeak = analyzeCvSuite({
      curves: monoCurves,
      config: { ...DEFAULT_CV_SUITE_CONFIG, baselineMode: 'linear_prepeak' },
    });
    expect(monoPrepeak.curves[0].anodicPeak?.isBoundaryFallback).toBe(true);
    expect(monoPrepeak.curves[0].epaV).toBeNull();
    expect(monoPrepeak.bValue.anodic.points).toHaveLength(0);

    // #6: Note = Cyclic Voltammetry must NOT bypass Step ID rejection
    const spoofedStepCsv = enc.encode(
      'Note = Cyclic Voltammetry used elsewhere\nPotential/V,Current/A,Step ID\n3.0,0.01,1\n3.2,0.01,1\n3.4,0.01,1\n3.2,-0.01,2\n3.0,-0.01,2\n',
    );
    expect(() => parseCvFileBytes('spoofed.txt', spoofedStepCsv)).toThrow(/Step ID|工步/);
  });

  it('#4 & #5: preserves legacy overrides on 1-to-many import, avoids duplicate picker collisions, isolates mid-batch read errors, and ignores pure EIS drops in import gate', async () => {
    const cvBytes = enc.encode(
      'Potential (V),Current (mA)\n0.0,-0.1\n0.2,0.5\n0.4,1.2\n0.6,0.3\n0.4,-0.2\n0.2,-0.8\n0.0,-0.1\n',
    );
    const [legacyPathlessRaw] = parseCvFileBytes('scan.csv', cvBytes);
    const legacyPathless: CvParsedCurve = { ...legacyPathlessRaw, curveId: 'legacy-scan', sourcePath: undefined };
    const [bScan] = parseCvFileBytes('B/scan.csv', cvBytes);
    const [cScan] = parseCvFileBytes('C/scan.csv', cvBytes);

    const prevState = {
      ...createEmptyKineticsState(),
      cvCurves: [legacyPathless],
      cvScanRateOverrides: {
        [legacyPathless.curveId]: {
          contentSignature: legacyPathless.contentSignature,
          scanRateMvPerS: '2.5',
        },
      },
    };

    // 1-to-many ([B/scan.csv, C/scan.csv]) keeps legacy curve + override intact without cloning to B or C
    const merged = mergeImportedKineticsState(prevState, {
      cyclingDatasets: [],
      cvCurves: [bScan, cScan],
    });
    expect(merged.cvCurves).toHaveLength(3);
    expect(merged.cvScanRateOverrides[legacyPathless.curveId]?.scanRateMvPerS).toBe('2.5');
    expect(merged.cvScanRateOverrides[bScan.curveId]).toBeUndefined();
    expect(merged.cvScanRateOverrides[cScan.curveId]).toBeUndefined();

    // Sequential re-import of B/scan.csv alone when C/scan.csv is ALREADY in state must STILL keep legacy curve + override
    const mergedSeqReimportB = mergeImportedKineticsState(merged, {
      cyclingDatasets: [],
      cvCurves: [bScan],
    });
    // Even after C/scan.csv is updated with modified bytes, re-importing B/scan.csv must STILL keep legacy curve + override
    const [cScanUpdated] = parseCvFileBytes(
      'C/scan.csv',
      enc.encode('Potential (V),Current (mA)\n0.0,-0.2\n0.2,0.8\n0.4,1.9\n0.6,0.4\n0.4,-0.3\n0.2,-0.9\n0.0,-0.2\n'),
    );
    const mergedAfterCUpdate = mergeImportedKineticsState(merged, {
      cyclingDatasets: [],
      cvCurves: [cScanUpdated],
    });
    const mergedAfterCUpdateThenB = mergeImportedKineticsState(mergedAfterCUpdate, {
      cyclingDatasets: [],
      cvCurves: [bScan],
    });
    expect(mergedAfterCUpdateThenB.cvCurves).toHaveLength(3);
    expect(mergedAfterCUpdateThenB.cvScanRateOverrides[legacyPathless.curveId]?.scanRateMvPerS).toBe('2.5');
    expect(mergedAfterCUpdateThenB.cvScanRateOverrides[bScan.curveId]).toBeUndefined();

    const tabMergedCurves = mergeImportedCvCurves([legacyPathless], [bScan, cScan]);
    expect(tabMergedCurves).toHaveLength(3);
    const tabMigrated = migrateCvOverridesForReimport(
      [legacyPathless],
      prevState.cvScanRateOverrides,
      [bScan, cScan],
    );
    expect(tabMigrated[legacyPathless.curveId]?.scanRateMvPerS).toBe('2.5');
    expect(tabMigrated[bScan.curveId]).toBeUndefined();
    expect(tabMigrated[cScan.curveId]).toBeUndefined();

    const tabSeqCurves = mergeImportedCvCurves(tabMergedCurves, [bScan]);
    expect(tabSeqCurves).toHaveLength(3);
    const tabSeqMigrated = migrateCvOverridesForReimport(tabMergedCurves, tabMigrated, [bScan]);
    expect(tabSeqMigrated[legacyPathless.curveId]?.scanRateMvPerS).toBe('2.5');
    expect(tabSeqMigrated[bScan.curveId]).toBeUndefined();

    // Multi-scan single file producing 3 curves: pathless re-import must reuse the single file key (stays 3 curves, not 6)
    const multiRateBytes = enc.encode(
      [
        'Potential (V),Current (mA),Scan Rate (mV/s)',
        '0.0,0.0,1', '0.3,0.8,1', '0.6,0.2,1', '0.3,-0.6,1', '0.0,-0.1,1',
        '0.0,0.0,2', '0.3,1.2,2', '0.6,0.3,2', '0.3,-0.9,2', '0.0,-0.1,2',
        '0.0,0.0,5', '0.3,2.0,5', '0.6,0.5,5', '0.3,-1.5,5', '0.0,-0.2,5',
      ].join('\n'),
    );
    const firstMultiKey = resolveKineticsImportFileKey({ name: 'multi_cv.csv' }, multiRateBytes, [], new Set());
    const firstMultiCurves = parseCvFileBytes(firstMultiKey, multiRateBytes);
    expect(firstMultiCurves).toHaveLength(3);
    const secondMultiKey = resolveKineticsImportFileKey(
      { name: 'multi_cv.csv' },
      multiRateBytes,
      firstMultiCurves,
      new Set(),
    );
    expect(secondMultiKey).toBe(firstMultiKey);
    expect(mergeImportedCvCurves(firstMultiCurves, parseCvFileBytes(secondMultiKey, multiRateBytes))).toHaveLength(3);

    // 1-to-1 ([B/scan.csv] alone) retires legacy pathless curve and migrates override to B/scan.csv
    const merged1to1 = mergeImportedKineticsState(prevState, {
      cyclingDatasets: [],
      cvCurves: [bScan],
    });
    expect(merged1to1.cvCurves).toHaveLength(1);
    expect(merged1to1.cvScanRateOverrides[bScan.curveId]?.scanRateMvPerS).toBe('2.5');

    // Ambiguous re-pick after importing 2 identical pathless duplicates must NOT collide with slot 1 or 2
    const batch1Assigned = new Set<string>();
    const dupKey1 = resolveKineticsImportFileKey({ name: 'scan.csv' }, cvBytes, [], batch1Assigned);
    const dupKey2 = resolveKineticsImportFileKey({ name: 'scan.csv' }, cvBytes, [], batch1Assigned);
    const [dupCurve1] = parseCvFileBytes(dupKey1, cvBytes);
    const [dupCurve2] = parseCvFileBytes(dupKey2, cvBytes);
    const nextBatchKey = resolveKineticsImportFileKey(
      { name: 'scan.csv' },
      cvBytes,
      [dupCurve1, dupCurve2],
      new Set(),
    );
    expect(nextBatchKey).not.toBe(dupKey1);
    expect(nextBatchKey).not.toBe(dupKey2);

    // Mid-batch unreadable file B must NOT discard readable files A and C
    const goodFileA = new File([cvBytes], 'goodA.csv');
    const badFileB = {
      name: 'unreadableB.csv',
      arrayBuffer: () => Promise.reject(new Error('NotReadableError: simulated lock')),
    } as unknown as File;
    const goodFileC = new File([cvBytes], 'goodC.csv');
    const batchPayloads = await readBrowserKineticsFilePayloads(
      [goodFileA, badFileB, goodFileC],
      [],
      () => true,
    );
    expect(batchPayloads).toHaveLength(3);
    expect(batchPayloads![0].readError).toBeUndefined();
    expect(batchPayloads![1].readError).toMatch(/NotReadableError/);
    expect(batchPayloads![2].readError).toBeUndefined();

    const seen = new Map<string, number>();
    const n1 = resolveDroppedFileImportName(new File([cvBytes], 'scan.csv'), seen);
    const n2 = resolveDroppedFileImportName(new File([cvBytes], 'scan.csv'), seen);
    expect(n1).not.toBe(n2);

    // Separate pathless browser picks with distinct contents must never overwrite each other
    const bytesFolderA = enc.encode('Potential (V),Current (mA)\n0,0.1\n0.2,0.5\n0.5,1.0\n0.2,-0.1\n0,-0.2\n');
    const bytesFolderB = enc.encode('Potential (V),Current (mA)\n0,0.2\n0.2,1.1\n0.5,2.4\n0.2,-0.2\n0,-0.5\n');
    const pick1Key = resolveKineticsImportFileKey({ name: 'scan.csv' }, bytesFolderA, [], new Set());
    const [pickedCurveA] = parseCvFileBytes(pick1Key, bytesFolderA);
    const pick2Key = resolveKineticsImportFileKey({ name: 'scan.csv' }, bytesFolderB, [pickedCurveA], new Set());
    expect(pick2Key).not.toBe(pick1Key);
    const repick1Key = resolveKineticsImportFileKey({ name: 'scan.csv' }, bytesFolderA, [pickedCurveA], new Set());
    expect(repick1Key).toBe(pick1Key);

    // CA 1-to-many legacy migration guard preserves legacy CA while keeping B & C clean
    const caRawBytes = enc.encode('Time (s),Current (uA)\n0,100\n10,80\n20,60\n30,60\n40,60\n');
    const legacyCa = {
      ...parseCaTransientBytes(caRawBytes, { fileName: 'ca.csv', sourcePath: 'ca.csv' }),
      sourcePath: undefined,
    };
    const caB = parseCaTransientBytes(caRawBytes, { fileName: 'ca.csv', sourcePath: 'B/ca.csv' });
    const caC = parseCaTransientBytes(caRawBytes, { fileName: 'ca.csv', sourcePath: 'C/ca.csv' });
    const caMerged = mergeImportedCaDatasets(
      [legacyCa],
      {
        [legacyCa.datasetId]: createDefaultCaStateSettings(legacyCa, {
          deltaVMv: 25,
          deltaVConfirmed: true,
          manualR0Ohm: 88,
        }),
      },
      [caB, caC],
    );
    expect(caMerged.datasets).toHaveLength(3);
    expect(caMerged.settingsByDatasetId[legacyCa.datasetId].config.manualR0Ohm).toBe(88);
    expect(caMerged.settingsByDatasetId[caB.datasetId].config.manualR0Ohm).toBeNull();
    expect(caMerged.settingsByDatasetId[caC.datasetId].config.manualR0Ohm).toBeNull();

    // Controllable async two-drop race:
    // State starts with B/scan.csv (original sig) + '2.5' override.
    // Drop A drops modified B/scan.csv (fast read), Drop B immediately drops original B/scan.csv (slow read).
    // Drop A must wait for Drop B's classification, get superseded, and NEVER wipe the '2.5' override!
    const raceGate = createKineticsImportGate();
    let liveState: ReturnType<typeof createEmptyKineticsState> = {
      ...createEmptyKineticsState(),
      activeSubTab: 'cv',
      cvCurves: [bScan],
      cvScanRateOverrides: {
        [bScan.curveId]: { contentSignature: bScan.contentSignature, scanRateMvPerS: '2.5' },
      },
    };
    const modifiedBytes = enc.encode(
      'Potential (V),Current (mA)\n0.0,-0.2\n0.2,0.9\n0.4,2.4\n0.6,0.5\n0.4,-0.3\n0.2,-1.1\n0.0,-0.2\n',
    );
    let resolveSlowReadB!: (buf: ArrayBuffer) => void;
    const slowPromiseB = new Promise<ArrayBuffer>((res) => {
      resolveSlowReadB = res;
    });

    const simulateDrop = async (
      dropFiles: ReadonlyArray<File & { path?: string; webkitRelativePath?: string }>,
      activeMod: 'eis' | 'kinetics' = 'eis',
    ) => {
      const order = raceGate.reserveCallOrder();
      let staged!: Awaited<ReturnType<typeof classifyAndStageDroppedFiles>>;
      try {
        staged = await classifyAndStageDroppedFiles({
          files: dropFiles,
          gate: raceGate,
          kinOrder: order,
          getActiveModule: () => activeMod,
          getKineticsState: () => liveState,
          isStaleDataImport: () => false,
        });
      } finally {
        raceGate.releaseOrder(order);
      }
      await runGatedKineticsParseAndCommit({
        gate: raceGate,
        kinOrder: order,
        items: staged.kineticsCandidates,
        getActiveSubTab: () => liveState.activeSubTab,
        isStaleDataImport: () => false,
        onCommit: (parsed) => {
          liveState = mergeImportedKineticsState(liveState, parsed);
        },
      });
      return staged;
    };

    // Real global drop entrypoint routes explicit "Cyclic Voltammetry" CSV (with or without Scan Rate / slash vs paren headers)
    // to CV (NOT EIS) even when activeModule === 'eis', AND isolates mid-batch NotReadableError without dropping sibling valid files!
    const explicitCvCsvA = enc.encode(
      'Cyclic Voltammetry\nPotential/V,Current (A)\n0.0,0.0\n0.2,0.001\n0.5,0.003\n0.2,-0.001\n0.0,-0.002\n',
    );
    const explicitCvCsvC = enc.encode(
      '# Technique: Cyclic Voltammetry\nScan Rate (mV/s) = 10\nPotential (V),Current (mA)\n0.0,0.0\n0.2,2.0\n0.5,5.0\n0.2,-2.0\n0.0,-3.0\n',
    );
    const makeMockFile = (name: string, path: string, loader: () => Promise<ArrayBuffer>) =>
      ({ name, path, arrayBuffer: loader }) as unknown as File & { path: string };

    const mixedStaged = await simulateDrop(
      [
        makeMockFile('cv_a.csv', 'exp/cv_a.csv', () =>
          Promise.resolve(explicitCvCsvA.buffer.slice(explicitCvCsvA.byteOffset, explicitCvCsvA.byteOffset + explicitCvCsvA.byteLength)),
        ),
        makeMockFile('broken.csv', 'exp/broken.csv', () => Promise.reject(new Error('NotReadableError: disk lock'))),
        makeMockFile('cv_c.csv', 'exp/cv_c.csv', () =>
          Promise.resolve(explicitCvCsvC.buffer.slice(explicitCvCsvC.byteOffset, explicitCvCsvC.byteOffset + explicitCvCsvC.byteLength)),
        ),
      ],
      'eis',
    );
    expect(mixedStaged.eisCandidates).toHaveLength(0);
    expect(mixedStaged.kineticsCandidates).toHaveLength(2);
    expect(mixedStaged.unsupported).toHaveLength(1);
    expect(liveState.cvCurves.some((c) => c.sourcePath === 'exp/cv_a.csv')).toBe(true);
    expect(liveState.cvCurves.some((c) => c.sourcePath === 'exp/cv_c.csv')).toBe(true);

    // 3-batch A -> pure EIS B -> Kinetics C zero-gap synchronous commit race:
    // Drop A (modified B/scan.csv) waits for pure EIS B; the instant B releases, Drop C (original B/scan.csv)
    // reserves its order in the very same microtask turn before A resumes -> A must NOT slip through and wipe '2.5'!
    let resolveEisB!: (buf: ArrayBuffer) => void;
    const eisPromiseB = new Promise<ArrayBuffer>((res) => {
      resolveEisB = res;
    });
    const pureEisBytes = enc.encode('freq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm\n1000\t10\t1\n100\t15\t5\n10\t25\t2\n');
    const modCvWithHeader = enc.encode(
      'Cyclic Voltammetry\nPotential/V, Current/A\n0.0, -0.0002\n0.2, 0.0009\n0.4, 0.0024\n0.6, 0.0005\n0.4, -0.0003\n0.2, -0.0011\n0.0, -0.0002\n',
    );
    const origCvWithHeader = enc.encode(
      'Cyclic Voltammetry\nPotential/V, Current/A\n0.0, -0.0001\n0.2, 0.0005\n0.4, 0.0012\n0.6, 0.0003\n0.4, -0.0002\n0.2, -0.0008\n0.0, -0.0001\n',
    );
    const [origHeaderScan] = parseCvFileBytes('B/scan_hdr.csv', origCvWithHeader);
    liveState = {
      ...createEmptyKineticsState(),
      activeSubTab: 'cv',
      cvCurves: [origHeaderScan],
      cvScanRateOverrides: {
        [origHeaderScan.curveId]: { contentSignature: origHeaderScan.contentSignature, scanRateMvPerS: '2.5' },
      },
    };

    const dropAPromise = simulateDrop([
      makeMockFile('scan_hdr.csv', 'B/scan_hdr.csv', () =>
        Promise.resolve(modCvWithHeader.buffer.slice(modCvWithHeader.byteOffset, modCvWithHeader.byteOffset + modCvWithHeader.byteLength)),
      ),
    ]);
    const dropEisBPromise = simulateDrop([
      makeMockFile('peis.txt', 'B/peis.txt', () => eisPromiseB),
    ]);
    await new Promise((r) => setTimeout(r, 15));
    // Release pure EIS B and immediately start slow Kinetics C before A's resume microtask can commit
    let dropCPromise!: Promise<unknown>;
    resolveEisB(pureEisBytes.buffer.slice(pureEisBytes.byteOffset, pureEisBytes.byteOffset + pureEisBytes.byteLength));
    void eisPromiseB.then(() => {
      dropCPromise = simulateDrop([
        makeMockFile('scan_hdr.csv', 'B/scan_hdr.csv', () => slowPromiseB),
      ]);
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(liveState.cvScanRateOverrides[origHeaderScan.curveId]?.scanRateMvPerS).toBe('2.5');
    resolveSlowReadB(origCvWithHeader.buffer.slice(origCvWithHeader.byteOffset, origCvWithHeader.byteOffset + origCvWithHeader.byteLength));
    await Promise.all([dropAPromise, dropEisBPromise, dropCPromise]);
    expect(liveState.cvCurves[0].contentSignature).toBe(origHeaderScan.contentSignature);
    expect(liveState.cvScanRateOverrides[origHeaderScan.curveId]?.scanRateMvPerS).toBe('2.5');

    // Pure EIS drop reserving & releasing without claiming kinetics does NOT block active kinetics batch
    const gate = createKineticsImportGate();
    const orderA = gate.reserveCallOrder();
    gate.claimKinetics(orderA);
    const sigA = gate.beginParse(orderA);
    expect(sigA).not.toBeNull();
    const orderPureEis = gate.reserveCallOrder();
    gate.releaseOrder(orderPureEis);
    expect(sigA!.aborted).toBe(false);
    expect(await gate.waitForCommitReady(orderA, sigA)).toBe(true);
  });

  it('#7: enforces DESIGN.md radii, 14px typography, 4px spacing, and zero radial-gradient in kinetics & cross-modal top bar CSS', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toContain('.ecm-kinetics-workbench .ecm-cc-summary-pill');
    expect(css).toContain('.ecm-kinetics-workbench .ecm-sliding-pill');
    expect(css).toContain('.ecm-multi-diff-section .ecm-data-table');
    expect(css).toContain('.ecm-cross-studio .ecm-segmented-tabs--inline button');
    expect(css).toMatch(/\.ecm-cross-studio \.ecm-btn[\s\S]*?border-radius:\s*8px;\s*font-size:\s*14px;/);
    expect(css).toMatch(
      /\.ecm-cross-studio \.ecm-segmented-tabs--inline button\s*\{\s*padding:\s*8px 12px;\s*border-radius:\s*8px;\s*font-size:\s*14px;/,
    );
    const crossWrapMatch = css.match(/\.ecm-cross-studio-wrap\s*\{[^}]*\}/);
    expect(crossWrapMatch?.[0] ?? '').not.toMatch(/gradient/i);
  });

  it('#8, #9 & #10: rejects Current/pA and normalized current units (mA⋅cm⁻², mA kg⁻¹), requires confirmed bias ΔV, and rejects identical EIS spectrum pairs', () => {
    for (const hdr of ['Current/pA', 'Current (mA\u22c5cm\u207b\u00b2)', 'Current (mA kg\u207b\u00b9)']) {
      const caCsv = enc.encode(`Time (s),${hdr}\n0,1\n1,0.9\n2,0.8\n3,0.7\n4,0.7\n`);
      expect(() => parseCaTransientBytes(caCsv, { fileName: 'bad_unit.csv' })).toThrow();

      const pittCsv = enc.encode(`Time (s),Potential (V),${hdr}\n1,3.7,1\n2,3.7,0.8\n3,3.7,0.6\n4,3.7,0.5\n`);
      expect(() => parsePittDataset('bad_unit.csv', pittCsv)).toThrow();
    }

    // #8b: Invalid inline unit Current/pA (>= 6 data points!) must NOT be bypassed by a 2nd unit row s,V,mA
    expect(() =>
      parseCaTransientBytes(
        enc.encode(
          'Time/s,Potential/V,Current/pA\ns,V,mA\n0,0.01,1\n1,0.01,0.9\n2,0.01,0.8\n3,0.01,0.75\n4,0.01,0.7\n5,0.01,0.7\n',
        ),
        { fileName: 'sneaky_unit_row.csv' },
      ),
    ).toThrow(/表头/);
    expect(() =>
      parseCaTransientBytes(
        enc.encode('Initial Current = 0.1 pA\nTime (s),Current (uA)\n0,100\n1,80\n2,70\n3,70\n4,70\n5,70\n'),
        { fileName: 'bad_i0_pa.csv' },
      ),
    ).toThrow(/初始电流单位/);
    expect(() =>
      parseCaTransientBytes(
        enc.encode('Initial Current = 0.15 mA/g # normalized\nTime (s),Current (uA)\n0,100\n1,80\n2,70\n3,70\n4,70\n5,70\n'),
        { fileName: 'bad_i0_specific.csv' },
      ),
    ).toThrow(/比电流|电流密度/);
    // Valid Initial Current with trailing # comment must preserve identical headerInitialCurrentA
    const caWithCommentI0 = parseCaTransientBytes(
      enc.encode('Delta V = 10 mV\nInitial Current = 0.15 mA # calibrated\nTime (s),Current (uA)\n0,100\n10,80\n20,60\n30,50\n40,50\n50,50\n'),
      { fileName: 'comment_i0.csv' },
    );
    expect(caWithCommentI0.headerInitialCurrentA).toBeCloseTo(1.5e-4, 9);

    // #9c: ΔV = 10 µV must parse as 0.01 mV (NOT 10 mV!) and reject non-positive drive
    const microVoltCa = parseCaTransientBytes(
      enc.encode('ΔV = 10 µV\nTime (s),Current (uA)\n0,100\n10,80\n20,60\n30,50\n40,50\n50,50\n'),
      { fileName: 'ten_uv.csv' },
    );
    expect(microVoltCa.detectedDeltaVMv).toBeCloseTo(0.01, 6);
    const microVoltEval = analyzeTransferenceTransient(microVoltCa, {
      manualR0Ohm: 10,
      manualRssOhm: 40,
    });
    expect(microVoltEval.qcStatus).toBe('rejected');
    expect(microVoltEval.tPlusBv).toBeNull();

    // #9d: Constant Potential/V = 0.015 V with unitless ΔV = 10 or ΔV = 0 mV must NOT invent confirmed 15 mV bias
    for (const hdrBias of ['ΔV = 10', 'ΔV = 0 mV']) {
      const constPotCa = parseCaTransientBytes(
        enc.encode(
          `${hdrBias}\nTime (s),Potential/V,Current (uA)\n0,0.015,100\n10,0.015,80\n20,0.015,65\n30,0.015,55\n40,0.015,55\n50,0.015,55\n`,
        ),
        { fileName: 'const_pot.csv' },
      );
      expect(constPotCa.detectedDeltaVMv).toBeNull();
      const st = createDefaultCaStateSettings(constPotCa, { manualR0Ohm: 10, manualRssOhm: 40 });
      expect(st.config.deltaVMv).toBeNull();
      expect(st.config.deltaVConfirmed).toBe(false);
      const ev = analyzeTransferenceTransient(constPotCa, st.config);
      expect(ev.qcStatus).toBe('rejected');
      expect(ev.tPlusBv).toBeNull();
    }

    // #8c: Valid two-row header Time/s,Potential/V,Current + s,V,uA in PITT parses cleanly
    const twoRowPitt = parsePittDataset(
      'two_row_pitt.csv',
      enc.encode('Time/s,Potential/V,Current\ns,V,uA\n1,3.70,500\n2,3.70,350\n3,3.70,280\n4,3.70,240\n5,3.70,210\n'),
    );
    expect(twoRowPitt.steps.length).toBeGreaterThanOrEqual(1);
    expect(twoRowPitt.steps[0].currentA[0]).toBeCloseTo(5e-4, 7);

    // #9: CSV without Potential column or Delta V header must NOT assume 10 mV
    const caLines = ['Time (s),Current (uA)'];
    for (let i = 0; i <= 40; i += 1) {
      const t = i * 5;
      const cur = 50 + 50 * Math.exp(-t / 20);
      caLines.push(`${t},${cur.toFixed(4)}`);
    }
    const noBiasCa = parseCaTransientBytes(enc.encode(caLines.join('\n')), {
      fileName: 'no_bias.csv',
    });
    expect(noBiasCa.detectedDeltaVMv).toBeNull();
    const unconfirmedRes = analyzeTransferenceTransient(noBiasCa, {
      manualR0Ohm: 10,
      manualRssOhm: 40,
    });
    expect(unconfirmedRes.qcStatus).toBe('rejected');
    expect(unconfirmedRes.tPlusBv).toBeNull();
    expect(unconfirmedRes.qcCodes).toContain('invalid_polarization_bias');

    const confirmed5mV = analyzeTransferenceTransient(noBiasCa, {
      deltaVMv: 5,
      manualR0Ohm: 10,
      manualRssOhm: 40,
    });
    expect(confirmed5mV.qcStatus).toBe('pass');
    expect(confirmed5mV.tPlusBv!).toBeCloseTo(2 / 3, 2);

    // #9b: Restoring legacy unconfirmed deltaVMv: 10 on unmeasured CA resets deltaVMv to null
    const restoredLegacyCa = normalizeKineticsPersistedState({
      caDatasets: [noBiasCa],
      caSettingsById: {
        [noBiasCa.datasetId]: {
          datasetId: noBiasCa.datasetId,
          contentSignature: noBiasCa.contentSignature,
          config: {
            deltaVMv: 10,
            resistanceSource: 'manual',
            manualR0Ohm: 10,
            manualRssOhm: 40,
          },
        },
      },
    });
    expect(restoredLegacyCa.caSettingsById[noBiasCa.datasetId].config.deltaVMv).toBeNull();
    const evalAfterLegacyRestore = evaluateTransferenceDataset({
      dataset: noBiasCa,
      config: restoredLegacyCa.caSettingsById[noBiasCa.datasetId].config,
      eisSpectra: [],
      eisFitsByKey: {},
      eisSettingsByKey: {},
      eisDirtyByKey: {},
    });
    expect(evalAfterLegacyRestore.qcStatus).toBe('rejected');
    expect(evalAfterLegacyRestore.tPlusBv).toBeNull();

    // #10: Identical pre/post EIS spectrum key is rejected
    const demoCa = createPotentiostaticDemoDataset();
    const sameEisRes = evaluateTransferenceDataset({
      dataset: demoCa,
      config: {
        deltaVMv: 10,
        resistanceSource: 'eis_pair',
        beforeEisKey: 'same_spec.mpt',
        afterEisKey: 'same_spec.mpt',
      },
      eisSpectra: [
        {
          metadata: {
            file_path: 'same_spec.mpt',
            technique: 'PEIS',
            instrument_model: 'VMP3',
            acquired_at: null,
            note: '',
            header: {},
            source_format: 'mpt',
          },
          freq_hz: [1000, 100, 10, 1],
          z_real_ohm: [20, 35, 55, 60],
          z_imag_ohm: [-1, -12, -8, -1],
          z_mod_ohm: [20, 37, 55.6, 60],
          phase_deg: [-2.8, -18.9, -8.3, -1],
        },
      ],
      eisFitsByKey: {
        'same_spec.mpt': {
          model_key: 'randles_cpe',
          model_label: 'Randles',
          status: 'ok',
          message: '',
          parameters: { Rs: 20, Rct: 40 },
          statistics: {},
          predicted_real_ohm: null,
          predicted_imag_ohm: null,
          masked_points: 0,
          preprocess_actions: [],
          fallback_from: null,
          diagnosis_type: 'ok',
          diagnosis_severity: 'info',
          diagnosis_explanation: '',
          diagnosis_suggestions: [],
          confidence_intervals: {},
          correlation_matrix_max: null,
        },
      },
    });
    expect(sameEisRes.qcStatus).toBe('rejected');
    expect(sameEisRes.tPlusBv).toBeNull();
    expect(sameEisRes.qcCodes).toContain('identical_eis_pair_selected');
  });

  it('#11, #12, #13 & #14: handles negative background on anodic PITT, rejects unrelaxed integrated D_short, preserves surviving PITT regime in CrossModal, and omits E_1/2-less D_CV', () => {
    const bgStep = makeSlabStep(7200, -50e-6);
    const bgRes = analyzePittStep(bgStep, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 40,
      thicknessUnit: 'um',
      backgroundMode: 'manual',
      manualBackgroundCurrentA: -50e-6,
    });
    expect(bgRes.polarity).toBe('anodic');
    expect(bgRes.qcStatus).toBe('pass');
    expect(Math.abs((bgRes.dShortCm2PerS! - 4.0e-9) / 4.0e-9)).toBeLessThan(0.03);
    expect(Math.abs((bgRes.dLongCm2PerS! - 4.0e-9) / 4.0e-9)).toBeLessThan(0.03);

    const truncDs: PittDataset = {
      datasetId: 'pitt-trunc',
      fileName: 'trunc.csv',
      contentSignature: 'sig-trunc',
      sourceFormat: 'tabular',
      steps: [makeSlabStep(160, 0)],
      fullTimeS: [],
      fullPotentialV: [],
      fullCurrentA: [],
      headerElectrodeAreaCm2: 1,
      headerActiveMassMg: null,
      headerThicknessUm: 40,
      warnings: [],
    };
    const truncAnalysis = analyzePittDataset(truncDs, { thicknessValue: 40, thicknessUnit: 'um' });
    expect(truncAnalysis.steps[0].shortTime.qcStatus).toBe('rejected');
    expect(truncAnalysis.steps[0].dShortCm2PerS).toBeNull();
    expect(truncAnalysis.meanDShortCm2PerS).toBeNull();
    expect(extractPittCrossModalSeries(truncDs, truncAnalysis)).toEqual([]);

    const fullDs: PittDataset = { ...truncDs, datasetId: 'pitt-long-only', steps: [makeSlabStep(7200, 0)] };
    const partialRegime = analyzePittDataset(fullDs, {
      thicknessValue: 40,
      thicknessUnit: 'um',
      globalShortTauMinS: 9000,
      globalShortTauMaxS: 9500,
    });
    expect(partialRegime.steps[0].shortTime.qcStatus).toBe('rejected');
    expect(partialRegime.steps[0].longTime.qcStatus).toBe('pass');
    const crossPts = extractPittCrossModalSeries(fullDs, partialRegime);
    expect(crossPts).toHaveLength(1);
    expect(crossPts[0].dShortCm2PerS).toBeNull();
    expect(Math.abs((crossPts[0].dLongCm2PerS! - 4.0e-9) / 4.0e-9)).toBeLessThan(0.03);

    // #14: Anodic-only CV suite with featureless cathodic plateau (no E_1/2) must NOT invent 3.7 V in CrossModal
    const anodicOnlyCurves: CvParsedCurve[] = [1, 2, 5, 10].flatMap((vMv) => {
      const sqrtV = Math.sqrt(vMv / 1000);
      const rows = [`Scan Rate (mV/s) = ${vMv}`, 'Potential (V),Current (A)'];
      for (let k = 0; k <= 20; k += 1) {
        const e = Number((3.0 + k * 0.05).toFixed(3));
        const cur = 0.02 * sqrtV + 0.85 * sqrtV * Math.exp(-(((e - 3.55) / 0.12) ** 2));
        rows.push(`${e},${cur.toFixed(6)}`);
      }
      for (let k = 19; k >= 0; k -= 1) {
        const e = Number((3.0 + k * 0.05).toFixed(3));
        rows.push(`${e},${(-0.05 * sqrtV).toFixed(6)}`);
      }
      return parseCvFileBytes(`an_${vMv}mVs.csv`, enc.encode(rows.join('\n')));
    });
    const kinState = createEmptyKineticsState();
    kinState.cvCurves = anodicOnlyCurves;
    kinState.cvConfig = {
      ...DEFAULT_CV_SUITE_CONFIG,
      electrodeAreaValue: 1,
      concentrationValue: 0.01,
      concentrationUnit: 'mol_L',
      electronCount: 1,
    };
    const standaloneCv = analyzeCvSuite({ curves: anodicOnlyCurves, config: kinState.cvConfig });
    expect(standaloneCv.randlesSevcik.meanDCvCm2PerS).not.toBeNull();
    expect(standaloneCv.curves.every((c) => c.eHalfV === null)).toBe(true);

    const cmSeries = collectMultiMethodDiffusivitySeries({
      visibleGittSeries: [],
      eisPoints: [],
      eisSpectra: [],
      eisFitsByKey: {},
      eisSettingsByKey: {},
      eisDerivedStateByKey: {},
      kineticsState: kinState,
    });
    expect(cmSeries.find((s) => s.method === 'CV_Randles')).toBeUndefined();

    // #12b: Excluded early 5 mA RC spike on a 160 s truncated transient must STILL reject D_short
    const spikedTrunc = makeSlabStep(160, 0);
    spikedTrunc.currentA[0] += 0.005;
    spikedTrunc.currentA[1] += 0.0025;
    const spikedTruncRes = analyzePittStep(spikedTrunc, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 40,
      thicknessUnit: 'um',
      shortTimeChargeMode: 'integrated_charge',
    });
    expect(spikedTruncRes.qcFlags).toContain('rc_spike_skipped');
    expect(spikedTruncRes.backgroundAudit.incompleteRelaxation).toBe(true);
    expect(spikedTruncRes.shortTime.qcStatus).toBe('rejected');
    expect(spikedTruncRes.shortTime.dShortCm2PerS).toBeNull();

    // #12c: Unspiked 180 s truncated slab transient (where I_end/I_peak = 4.85% < 5% purely from t^-0.5 decay)
    // must STILL be rejected via dimensionless Cottrell tail ratio |I_end|*sqrt(tau_end)/M > 0.06!
    const unspiked180 = makeSlabStep(180, 0);
    const unspiked180Res = analyzePittStep(unspiked180, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 40,
      thicknessUnit: 'um',
      shortTimeChargeMode: 'integrated_charge',
    });
    expect(unspiked180Res.backgroundAudit.incompleteRelaxation).toBe(true);
    expect(unspiked180Res.shortTime.qcStatus).toBe('rejected');
    expect(unspiked180Res.shortTime.dShortCm2PerS).toBeNull();

    // #12d: Relaxed 9200 s analytical transient + steady 5 uA background in auto_tail_steady mode
    // must subtract the 5 uA leakage and recover accurate D_short and D_long (~4.0e-9 cm2/s, pass)
    const relaxedWith5uA = makeSlabStep(9200, 5e-6);
    const relaxedAutoBgRes = analyzePittStep(relaxedWith5uA, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 40,
      thicknessUnit: 'um',
      backgroundMode: 'auto_tail_steady',
      shortTimeChargeMode: 'integrated_charge',
    });
    expect(relaxedAutoBgRes.backgroundAudit.subtractionApplied).toBe(true);
    expect(relaxedAutoBgRes.qcStatus).toBe('pass');
    expect(Math.abs((relaxedAutoBgRes.dShortCm2PerS! - 4.0e-9) / 4.0e-9)).toBeLessThan(0.06);
    expect(Math.abs((relaxedAutoBgRes.dLongCm2PerS! - 4.0e-9) / 4.0e-9)).toBeLessThan(0.05);
  });

  it('#15, #16 & Suggestion: verifies end-to-end TypeScript builder -> Python origin_bridge extractor parity', (ctx) => {
    const cycDemo = createCyclingRateDemoDataset();
    const caDemo = createPotentiostaticDemoDataset();
    const pittDemo = createPittCathodeDemoDataset();

    const state = createEmptyKineticsState();
    state.cyclingDatasets = [cycDemo];
    state.selectedCyclingId = cycDemo.datasetId;
    state.caDatasets = [caDemo];
    state.selectedCaId = caDemo.datasetId;
    state.caSettingsById[caDemo.datasetId] = createDefaultCaStateSettings(caDemo, {
      deltaVMv: 10,
      manualR0Ohm: 40,
      manualRssOhm: 45,
      ssWindowStartS: 1200,
      ssWindowEndS: 2400,
    });
    state.pittDatasets = [pittDemo.dataset];
    state.selectedPittId = pittDemo.dataset.datasetId;
    state.pittSettingsById[pittDemo.dataset.datasetId] = createDefaultPittStateSettings(
      pittDemo.dataset,
      pittDemo.config,
    );

    const combinedPayload = buildCombinedKineticsOriginPayload({
      state,
      stylePreset: 'acs_modern',
      eisSpectra: [],
      eisFitsByKey: {},
      eisSettingsByKey: {},
      eisDirtyByKey: {},
    });
    expect(combinedPayload).not.toBeNull();

    const rejBvRes = analyzeTransferenceTransient(caDemo, {
      deltaVMv: 10,
      manualR0Ohm: 200,
      manualRssOhm: 200,
    });
    const rejBvPayload = buildTransferenceOriginPayload(caDemo, rejBvRes);

    const truncStepDs: PittDataset = {
      ...pittDemo.dataset,
      steps: [makeSlabStep(160, 0)],
    };
    const truncPittRes = analyzePittDataset(truncStepDs, { thicknessValue: 40, thicknessUnit: 'um' });
    const rejPittPayload = buildPittOriginPayload(truncStepDs, truncPittRes);

    const pyCandidates = [
      resolve(process.cwd(), 'origin_runtime/python.exe'),
      'D:/Vibe_coding-Project/ElectrochemMaster/origin_runtime/python.exe',
    ];
    const pyExe = pyCandidates.find((p) => existsSync(p)) ?? 'python';
    const pyScript = `
import json, math, sys
sys.path.insert(0, 'origin_bridge')
from kinetics_cycling import _extract_ica_dva_curves, _normalize_samples
from kinetics_transient import _extract_bv_data, _extract_pitt_rep_step

bundle = json.loads(sys.stdin.read())
comb = bundle["combined"]
bv_ok = _extract_bv_data(comb["transference"])
assert bv_ok is not None
assert min(bv_ok["ss_tx"]) >= 1200.0 and max(bv_ok["ss_tx"]) <= 2400.0, bv_ok["ss_tx"]

ica_list = _extract_ica_dva_curves(_normalize_samples(comb["cycling"]))
assert len(ica_list) >= 1
_, vx, dqy, qx, dvy = ica_list[0]
assert len(vx) == len(dqy) and len(qx) == len(dvy) and len(qx) > len(vx), (len(vx), len(qx))

bv_rej = _extract_bv_data(bundle["rej_bv"])
assert bv_rej is not None and math.isnan(bv_rej["t_plus"]), bv_rej

pitt_rej = _extract_pitt_rep_step(bundle["rej_pitt"]["pitt"])
assert pitt_rej is not None
assert pitt_rej["cot_fit_t"] == [] and pitt_rej["eig_fit_t"] == [] and math.isnan(pitt_rej["eig_r2"]), pitt_rej
print("ORIGIN_BRIDGE_PARITY_OK")
`;
    const proc = spawnSync(pyExe, ['-c', pyScript], {
      input: JSON.stringify({
        combined: combinedPayload,
        rej_bv: rejBvPayload,
        rej_pitt: rejPittPayload,
      }),
      encoding: 'utf8',
    });
    if (proc.error && 'code' in proc.error && proc.error.code === 'EPERM') {
      ctx.skip('Python subprocess blocked by sandbox EPERM');
      return;
    }
    expect(proc.error).toBeUndefined();
    expect(proc.status, proc.stderr).toBe(0);
    expect(proc.stdout).toContain('ORIGIN_BRIDGE_PARITY_OK');
  });
});
