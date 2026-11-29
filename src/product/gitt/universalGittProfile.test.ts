import { describe, expect, it } from 'vitest';

import { buildNewareGittPulses } from '../../adapters/neware/events';
import type { NewareCanonicalDataset } from '../../adapters/neware/normalize';
import type { CanonicalRowV1, CanonicalStepType } from '../../science/contracts';
import { analyzeGittPulse } from '../../science/gitt';
import { createRowId, hashCanonicalDataset } from '../../science/hash';
import { createPresetFromProfileId } from '../../science/materialPresets';
import { buildUniversalGittSequenceProfileV1 } from './universalGittProfile';

const SOURCE_HASH = 'u'.repeat(64);

function makeRow(
  seq: number,
  analysisStepId: string,
  vendorStepId: string,
  stepType: CanonicalStepType,
  elapsedS: number,
  stepElapsedS: number,
  voltageV: number,
  currentA: number,
  chargeAh: number,
  dischargeAh: number,
): CanonicalRowV1 {
  const source = {
    sourceFileId: 'Test-Adaptive-GITT.ndax',
    sourceFileHash: SOURCE_HASH,
    instrumentId: 'BTS8',
    channelId: '1',
    sourceStream: 'test',
    sourceSheet: null,
    sourceRowIndex: BigInt(seq),
    sourceRecordSequence: BigInt(seq),
    parserVersion: '0.1.2-provisional',
  } as const;
  return {
    ...source,
    rowId: createRowId(source),
    elapsedTimeTicks: BigInt(elapsedS),
    stepElapsedTimeTicks: BigInt(stepElapsedS),
    timeResolutionNs: 1_000_000_000n,
    recordSequence: BigInt(seq),
    elapsedTimeS: elapsedS,
    voltageV,
    currentA,
    temperatureC: 25,
    vendorStepId,
    vendorStepType: stepType === 'rest' ? 'Rest' : stepType === 'charge' ? 'CC_Chg' : 'CC_DChg',
    analysisStepId,
    canonicalStepType: stepType,
    chargeCapacityAh: chargeAh,
    dischargeCapacityAh: dischargeAh,
    netCapacityAh: chargeAh - dischargeAh,
  };
}

function buildAdaptiveDataset(): NewareCanonicalDataset {
  const rows: CanonicalRowV1[] = [];
  let seq = 0;
  let elapsed = 0;
  let chgAh = 0;
  let disAh = 0;

  const pushStep = (
    stepId: string,
    vendorStepId: string,
    type: CanonicalStepType,
    times: number[],
    currentA: number,
    voltageAt: (t: number) => number,
  ) => {
    const start = elapsed;
    let prevT = 0;
    for (let i = 0; i < times.length; i += 1) {
      const t = times[i];
      if (i > 0) {
        const dq = (currentA * (t - prevT)) / 3600;
        if (dq > 0) chgAh += dq;
        if (dq < 0) disAh += Math.abs(dq);
      }
      rows.push(
        makeRow(
          seq,
          stepId,
          vendorStepId,
          type,
          start + t,
          t,
          voltageAt(t),
          currentA,
          chgAh,
          disAh,
        ),
      );
      seq += 1;
      prevT = t;
    }
    elapsed = start + times[times.length - 1];
  };

  const restTimes = [0, 60, 120, 180, 210, 240, 270, 300, 330, 360, 390, 420, 450, 480, 510, 540, 570, 600];
  const fullPulseTimes = [0, 2, 5, 10, 20, 30, 60, 120, 240, 300];
  const cutoffPulseTimes = [0, 2, 5, 10, 20, 30, 60, 100];

  // Initial rest at 0.6 V (< 1.5 V!)
  pushStep('rest-0', '1', 'rest', restTimes, 0, () => 0.60);

  // Pulse 1: full 300s discharge (0.60 -> 0.45 V)
  pushStep('p-1', '2', 'discharge', fullPulseTimes, -0.0001, (t) => 0.595 - 0.12 * Math.sqrt(t / 300));
  pushStep('r-1', '3', 'rest', restTimes, 0, () => 0.52);

  // Pulse 2: early stop_voltage_terminated discharge hitting stopVoltageV=0.05 V at t=100 s
  pushStep('p-2', '2', 'discharge', cutoffPulseTimes, -0.0001, (t) => 0.50 - 0.45 * (t / 100));
  pushStep('r-2', '3', 'rest', restTimes, 0, () => 0.12);

  // Pulse 3: full 300s charge (0.12 -> 0.35 V) -> new half-cycle charge-1
  pushStep('p-3', '4', 'charge', fullPulseTimes, 0.0001, (t) => 0.125 + 0.12 * Math.sqrt(t / 300));
  pushStep('r-3', '5', 'rest', restTimes, 0, () => 0.20);

  // Pulse 4: full 300s charge followed by truncated post-rest (only 120 s < 600 s)
  pushStep('p-4', '4', 'charge', fullPulseTimes, 0.0001, (t) => 0.205 + 0.12 * Math.sqrt(t / 300));
  pushStep('r-4', '5', 'rest', [0, 30, 60, 90, 120], 0, () => 0.28);

  return {
    rows,
    metadata: {
      parserProfileId: 'neware-ndax-ndc17-v1',
      parserProfileVersion: '0.1.2-provisional',
      approvalState: 'provisional',
      ndcVersion: 17,
      instrumentId: 'BTS8',
      channelId: '1',
      testId: 'adaptive-test',
      testGuid: null,
      clientVersion: null,
      serverVersion: null,
      firmwareVersion: null,
      activeMassMg: 2.0,
      remark: 'Hard Carbon GITT',
      currentRangeMa: 1,
      voltageRangeV: 5,
      sourceTimeResolutionNs: 1_000_000_000n,
      programSteps: [
        { stepId: 1, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 600_000, currentMa: 0 },
        {
          stepId: 2,
          stepTypeCode: 2,
          recordIntervalMs: 10_000,
          durationMs: 300_000,
          currentMa: -0.1,
          stopVoltageV: 0.05,
        },
        { stepId: 3, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 600_000, currentMa: 0 },
        {
          stepId: 4,
          stepTypeCode: 1,
          recordIntervalMs: 10_000,
          durationMs: 300_000,
          currentMa: 0.1,
          stopVoltageV: 1.5,
        },
        { stepId: 5, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 600_000, currentMa: 0 },
        {
          stepId: 6,
          stepTypeCode: 7,
          recordIntervalMs: null,
          durationMs: null,
          currentMa: null,
          loop: { startStepId: 2, cycleCount: 10 },
        },
      ],
    },
    sourceFileHash: SOURCE_HASH,
    canonicalDatasetHash: hashCanonicalDataset(rows),
    normalizationReceiptHash: 'r'.repeat(64),
    warnings: [],
  };
}

describe('universal GITT sequence profile', () => {
  it('retains < 1.5 V pulses, splits bidirectional branches, and excludes stop-voltage cutoffs and truncated post-rests', () => {
    const dataset = buildAdaptiveDataset();
    const material = createPresetFromProfileId('hard_carbon');
    const pulseInputs = buildNewareGittPulses(dataset, material, 1.2);
    const gittResults = pulseInputs.map((pulse) =>
      analyzeGittPulse({
        ...pulse,
        config: {
          ...pulse.config,
          diffusionGeometryMode: 'spherical_particle',
          particleRadiusUm: 6,
        },
      }),
    );

    const profile = buildUniversalGittSequenceProfileV1({
      dataset,
      material,
      activeMassG: 0.002,
      gittResults,
      cellConfiguration: 'three_electrode',
      diffusionGeometryMode: 'spherical_particle',
      coatedSides: 1,
      particleRadiusUm: 6,
    });

    expect(profile.isCfxComparative).toBe(false);
    expect(profile.mobileIon).toBe('Na+');
    expect(profile.diffusivitySymbolPlain).toBe('D_Na');
    expect(profile.diffusivitySymbolUi).toBe('D_Na⁺');
    expect(profile.cellConfiguration).toBe('three_electrode');
    expect(profile.branches.map((b) => [b.halfCycleIndex, b.branchId])).toEqual([
      [1, 'discharge-1'],
      [2, 'charge-1'],
    ]);

    expect(profile.pulses).toHaveLength(4);
    // Pulse 1: complete 300s discharge < 1.5 V -> retained!
    expect(profile.pulses[0]).toMatchObject({
      branchId: 'discharge-1',
      protocolStatus: 'compatible',
      termination: 'time_limit_reached',
      displayEligible: true,
    });
    // Pulse 2: hit stopVoltageV=0.05 V early -> excluded_cutoff_early
    expect(profile.pulses[1]).toMatchObject({
      branchId: 'discharge-1',
      protocolStatus: 'excluded_cutoff_early',
      termination: 'stop_voltage_terminated',
      displayEligible: false,
    });
    // Pulse 3: complete 300s charge -> retained!
    expect(profile.pulses[2]).toMatchObject({
      branchId: 'charge-1',
      protocolStatus: 'compatible',
      displayEligible: true,
    });
    // Pulse 4: post-rest truncated at file end -> insufficient_rest
    expect(profile.pulses[3]).toMatchObject({
      branchId: 'charge-1',
      protocolStatus: 'insufficient_rest',
      postRestState: 'file_end_truncated',
      displayEligible: false,
    });

    // Multi-axis coordinates: halfCycleSpecificCapacityMahPerG resets on charge-1 while cumulative keeps increasing
    expect(profile.pulses[2].halfCycleSpecificCapacityMahPerG!).toBeLessThan(
      profile.pulses[2].cumulativeSpecificCapacityMahPerG!,
    );
    expect(profile.pulses[2].halfCycleProgressPct!).toBeGreaterThan(0);
    expect(profile.pulses[2].halfCycleProgressPct!).toBeLessThan(100);
    expect(profile.summary.stopVoltageTerminatedCount).toBe(1);
    expect(profile.summary.postRestAbsentOrTruncatedCount).toBe(1);
    expect(profile.summary.displayEligibleCount).toBe(2);
  });

  it('marks two-phase plateau pulses (deltaEsV = 0, deltaEtV != 0) as overpotentialEligible even when displayEligible is false', () => {
    const restTimes = [0, 60, 120, 180, 240, 300, 360, 420, 480, 540, 600];
    const pulseTimes = [0, 5, 10, 20, 30, 60, 120, 240, 300];
    const rows: CanonicalRowV1[] = [];
    let seq = 0;
    let elapsed = 0;
    let disAh = 0;

    const push = (
      stepId: string,
      vendorStepId: string,
      type: CanonicalStepType,
      times: number[],
      currentA: number,
      voltageAt: (t: number) => number,
    ) => {
      const start = elapsed;
      let prevT = 0;
      for (let i = 0; i < times.length; i += 1) {
        const t = times[i];
        if (i > 0 && currentA < 0) disAh += (Math.abs(currentA) * (t - prevT)) / 3600;
        rows.push(
          makeRow(seq, stepId, vendorStepId, type, start + t, t, voltageAt(t), currentA, 0, disAh),
        );
        seq += 1;
        prevT = t;
      }
      elapsed = start + times[times.length - 1];
    };

    push('r0', '1', 'rest', restTimes, 0, () => 3.42);
    push('p1', '2', 'discharge', pulseTimes, -0.0001, (t) => 3.40 - 0.08 * Math.sqrt(t / 300));
    push('r1', '3', 'rest', restTimes, 0, () => 3.42);

    const dataset: NewareCanonicalDataset = {
      rows,
      metadata: {
        parserProfileId: 'neware-ndax-ndc17-v1',
        parserProfileVersion: '0.1.2-provisional',
        approvalState: 'provisional',
        ndcVersion: 17,
        instrumentId: 'BTS8',
        channelId: '1',
        testId: 'plateau-test',
        testGuid: null,
        clientVersion: null,
        serverVersion: null,
        firmwareVersion: null,
        activeMassMg: 2.0,
        remark: 'LFP Plateau',
        currentRangeMa: 1,
        voltageRangeV: 5,
        sourceTimeResolutionNs: 1_000_000_000n,
        programSteps: [
          { stepId: 1, stepTypeCode: 4, recordIntervalMs: 60_000, durationMs: 600_000, currentMa: 0 },
          { stepId: 2, stepTypeCode: 2, recordIntervalMs: 10_000, durationMs: 300_000, currentMa: -0.1, stopVoltageV: 2.5 },
          { stepId: 3, stepTypeCode: 4, recordIntervalMs: 60_000, durationMs: 600_000, currentMa: 0 },
        ],
      },
      sourceFileHash: SOURCE_HASH,
      canonicalDatasetHash: hashCanonicalDataset(rows),
      normalizationReceiptHash: 'r'.repeat(64),
      warnings: [],
    };

    const material = createPresetFromProfileId('lfp');
    const pulseInputs = buildNewareGittPulses(dataset, material, 1.2);
    const gittResults = pulseInputs.map((pulse) => analyzeGittPulse(pulse));
    expect(gittResults[0].deltaEsV).toBe(0);
    expect(gittResults[0].deltaEtV).not.toBe(0);

    const profile = buildUniversalGittSequenceProfileV1({
      dataset,
      material,
      activeMassG: 0.002,
      gittResults,
    });

    expect(profile.pulses).toHaveLength(1);
    expect(profile.pulses[0].protocolStatus).toBe('compatible');
    expect(profile.pulses[0].dAppCm2PerS).toBeNull();
    expect(profile.pulses[0].displayEligible).toBe(false);
    expect(profile.pulses[0].overpotentialEligible).toBe(true);
    expect(profile.pulses[0].polarizationOverpotentialMv).toBeGreaterThan(0);
    expect(profile.pulses[0].apparentPulseResistanceOhm).toBeGreaterThan(0);
  });

  it('does not mix Ah and pulse seconds within halfCycleProgressPct when a zero-current step shares the half-cycle', () => {
    const restTimes = [0, 30, 60, 120, 180, 240, 300];
    const pulseTimes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const rows: CanonicalRowV1[] = [];
    let seq = 0;
    let elapsed = 0;
    let disAh = 0;

    const push = (
      stepId: string,
      vendorStepId: string,
      type: CanonicalStepType,
      times: number[],
      currentA: number,
      voltageAt: (t: number) => number,
    ) => {
      const start = elapsed;
      let prevT = 0;
      for (let i = 0; i < times.length; i += 1) {
        const t = times[i];
        if (i > 0 && currentA < 0) disAh += (Math.abs(currentA) * (t - prevT)) / 3600;
        rows.push(
          makeRow(seq, stepId, vendorStepId, type, start + t, t, voltageAt(t), currentA, 0, disAh),
        );
        seq += 1;
        prevT = t;
      }
      elapsed = start + times[times.length - 1];
    };

    push('s0', '1', 'rest', [0, 20, 40, 60], 0, () => 3.80);
    push('s1', '2', 'discharge', pulseTimes, -0.001, (t) => 3.75 - 0.005 * t);
    push('s2', '3', 'rest', restTimes, 0, () => 3.77);
    push('s3', '4', 'discharge', pulseTimes, 0, () => 3.77);
    push('s4', '5', 'rest', restTimes, 0, () => 3.77);

    const dataset: NewareCanonicalDataset = {
      rows,
      metadata: {
        parserProfileId: 'neware-ndax-ndc17-v1',
        parserProfileVersion: '0.1.2-provisional',
        approvalState: 'provisional',
        ndcVersion: 17,
        instrumentId: 'BTS8',
        channelId: '1',
        testId: 'ah-seconds-mix-test',
        testGuid: null,
        clientVersion: null,
        serverVersion: null,
        firmwareVersion: null,
        activeMassMg: 2.0,
        remark: 'GITT',
        currentRangeMa: 1,
        voltageRangeV: 5,
        sourceTimeResolutionNs: 1_000_000_000n,
        programSteps: [
          { stepId: 1, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 60_000, currentMa: 0 },
          { stepId: 2, stepTypeCode: 2, recordIntervalMs: 1_000, durationMs: 10_000, currentMa: -1 },
          { stepId: 3, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 300_000, currentMa: 0 },
          { stepId: 4, stepTypeCode: 2, recordIntervalMs: 1_000, durationMs: 10_000, currentMa: 0 },
          { stepId: 5, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 300_000, currentMa: 0 },
        ],
      },
      sourceFileHash: SOURCE_HASH,
      canonicalDatasetHash: hashCanonicalDataset(rows),
      normalizationReceiptHash: 'r'.repeat(64),
      warnings: [],
    };
    const material = createPresetFromProfileId('ncm811');
    const pulseInputs = buildNewareGittPulses(dataset, material, 1.2);
    const gittResults = pulseInputs.map((pulse) => analyzeGittPulse(pulse));
    const profile = buildUniversalGittSequenceProfileV1({
      dataset,
      material,
      activeMassG: 0.002,
      gittResults,
    });
    expect(profile.pulses).toHaveLength(2);
    expect(profile.pulses[0].halfCycleProgressPct).toBeCloseTo(50, 9);
  });

  it('computes coulomb-integrated midpoint voltage when tabular GITT dataset omits capacity columns', async () => {
    const { normalizeCyclerTabular } = await import('../../adapters/tabular/cyclerTabular');
    const noCapCsv = [
      'Total Time(s),Voltage(V),Current(A)',
      '0,3.800,0',
      '60,3.800,0',
      '60,3.760,-0.001',
      '75,3.720,-0.001',
      '90,3.680,-0.001',
      '90,3.710,0',
      '690,3.740,0',
    ].join('\n');
    const ds = await normalizeCyclerTabular(new TextEncoder().encode(noCapCsv), 'gitt_no_capacity.csv');
    const material = createPresetFromProfileId('ncm811');
    const pulseInputs = buildNewareGittPulses(ds, material, 1.2, { activeMassGOverride: 0.002 });
    const gittResults = pulseInputs.map((pulse) => analyzeGittPulse(pulse));
    expect(gittResults[0].medianVoltageV).toBeNull();

    const profile = buildUniversalGittSequenceProfileV1({
      dataset: ds,
      material,
      activeMassG: 0.002,
      gittResults,
    });
    expect(profile.pulses).toHaveLength(1);
    expect(profile.pulses[0].medianVoltageV).toBeCloseTo(3.720, 6);
    expect(profile.pulses[0].voltageCoordinateSource).toBe('coulomb_integrated_midpoint');
  });

  it('keeps spherical Fo-exceeded points visible with warning while excluding them from median D summaries (Decision 1A)', async () => {
    const { normalizeCyclerTabular } = await import('../../adapters/tabular/cyclerTabular');
    // Pulse 1: |ΔEs| = 0.008 V, |ΔEt| = 0.080 V -> Fo_WH = (4/(9*pi))*(0.1)^2 = 0.00141 <= 0.05 (valid)
    // Pulse 2: |ΔEs| = 0.065 V, |ΔEt| = 0.090 V -> Fo_WH = (4/(9*pi))*(0.722)^2 = 0.0738 > 0.05 (exceeded!)
    const csv = [
      'Step Index,Step Type,Total Time(s),Step Time(s),Voltage(V),Current(mA)',
      '1,Rest,0,0,3.900,0',
      '1,Rest,60,60,3.900,0',
      '2,CC_DChg,60,0,3.880,-0.5',
      '2,CC_DChg,70,10,3.860,-0.5',
      '2,CC_DChg,90,30,3.840,-0.5',
      '2,CC_DChg,120,60,3.820,-0.5',
      '2,CC_DChg,160,100,3.800,-0.5',
      '3,Rest,160,0,3.830,0',
      '3,Rest,760,600,3.892,0',
      '4,CC_DChg,760,0,3.882,-0.5',
      '4,CC_DChg,770,10,3.860,-0.5',
      '4,CC_DChg,790,30,3.835,-0.5',
      '4,CC_DChg,820,60,3.812,-0.5',
      '4,CC_DChg,860,100,3.792,-0.5',
      '5,Rest,860,0,3.810,0',
      '5,Rest,1460,600,3.827,0',
    ].join('\n');
    const ds = await normalizeCyclerTabular(new TextEncoder().encode(csv), 'ncm811_spherical_fo.csv');
    const material = createPresetFromProfileId('ncm811');
    const pulseInputs = buildNewareGittPulses(ds, material, 1.2, { activeMassGOverride: 0.002 });
    const gittResults = pulseInputs.map((pulse) =>
      analyzeGittPulse({
        ...pulse,
        config: {
          ...pulse.config,
          diffusionGeometryMode: 'spherical_particle',
          particleRadiusUm: 5,
        },
      }),
    );

    const profile = buildUniversalGittSequenceProfileV1({
      dataset: ds,
      material,
      activeMassG: 0.002,
      gittResults,
      diffusionGeometryMode: 'spherical_particle',
      particleRadiusUm: 5,
    });

    expect(profile.pulses).toHaveLength(2);
    expect(profile.pulses[0].displayEligible).toBe(true);
    expect(profile.pulses[0].sphericalFoBoundaryExceeded).toBe(false);
    expect(profile.pulses[1].displayEligible).toBe(true);
    expect(profile.pulses[1].sphericalFoBoundaryExceeded).toBe(true);
    expect(profile.pulses[1].displayEligibleExcludingSphericalFo).toBe(false);
    expect(profile.pulses[1].warningCodes).toContain('spherical_short_time_fo_exceeded');
    expect(profile.summary.sphericalFoExceededCount).toBe(1);
    expect(profile.summary.displayEligibleCount).toBe(2);
    expect(profile.summary.displayEligibleExcludingSphericalFoCount).toBe(1);
    // Median D excludes the Fo-exceeded pulse, matching pulse 1 exactly
    expect(profile.summary.medianDAppCm2PerS).toBeCloseTo(profile.pulses[0].dAppCm2PerS!, 18);
  });
});
