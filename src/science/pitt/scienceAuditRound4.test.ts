import { describe, expect, it } from 'vitest';
import type { CanonicalRowV1 } from '../contracts';
import { analyzeCvSuite } from '../cv';
import type { CvCycleData, CvParsedCurve } from '../cv';
import { analyzeCyclingDataset, type CyclingDataset } from '../cycling';
import { analyzeDcrEventV1 } from '../dcr/analyze';
import { DCR_QC_POLICY_V1 } from '../dcr/policy';
import { analyzePittDataset, extractPittCrossModalSeries, type PittDataset, type PittStepData } from './index';
import { extractSingleEisInterfacialResistance } from '../transference';

function makeDcrRow(
  id: string,
  seq: bigint,
  elapsedTicks: bigint,
  stepTicks: bigint,
  voltageV: number,
  currentA: number,
  stepId: string,
): CanonicalRowV1 {
  return {
    rowId: id,
    sourceFileId: 'test.csv',
    sourceFileHash: 'h',
    instrumentId: 'test',
    channelId: '1',
    sourceStream: 'main',
    sourceSheet: null,
    sourceRowIndex: seq,
    sourceRecordSequence: seq,
    parserVersion: '1.0',
    elapsedTimeTicks: elapsedTicks,
    stepElapsedTimeTicks: stepTicks,
    timeResolutionNs: 1_000_000_000n,
    recordSequence: seq,
    elapsedTimeS: Number(elapsedTicks),
    voltageV,
    currentA,
    temperatureC: null,
    vendorStepId: stepId,
    vendorStepType: 'CC_DChg',
    analysisStepId: stepId,
    canonicalStepType: 'discharge',
    chargeCapacityAh: 0,
    dischargeCapacityAh: 0,
    netCapacityAh: 0,
  };
}

describe('Science Core Audit Round 4 Regression Suite', () => {
  it('B08: preserves capacityMah[0] and per-branch V*dQ energy when merging same-cycle polarity branches', () => {
    const ds: CyclingDataset = {
      schemaVersion: 'cycling-dataset-v1',
      datasetId: 'cyc-b08',
      fileName: 'multi_branch.csv',
      contentSignature: 'sig-b08',
      sourceFormat: 'tabular_csv',
      capacityConvention: 'per_step_or_half_cycle',
      cycleNumberSource: 'explicit_column',
      totalRecords: 4,
      cycleNumbers: [1],
      firstActivePolarity: 'charge',
      branches: [
        {
          cycleNumber: 1,
          polarity: 'charge',
          branchOrder: 0,
          stepIndices: [1],
          timeS: [10, 20],
          voltageV: [3.8, 4.0],
          currentMa: [360, 360],
          capacityMah: [1.0, 2.0], // qStart = 1.0 mAh at 3.8 V -> 3.8 + 0.5*(3.8+4.0)*1.0 = 7.7 mWh
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          hadTimeGap: false,
        },
        {
          cycleNumber: 1,
          polarity: 'charge',
          branchOrder: 1,
          stepIndices: [3],
          timeS: [50, 60],
          voltageV: [3.6, 3.8], // Relaxed during rest before 2nd charge step!
          currentMa: [360, 360],
          capacityMah: [0.5, 1.5], // qStart = 0.5 mAh at 3.6 V -> 1.8 + 0.5*(3.6+3.8)*1.0 = 5.5 mWh
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          hadTimeGap: false,
        },
      ],
      metadata: {
        instrumentId: null,
        channelId: null,
        activeMassMg: null,
        currentRangeMa: null,
        voltageRangeV: null,
        remark: null,
        parserProfileId: 'test',
      },
      warnings: [],
    };

    const res = analyzeCyclingDataset(ds);
    expect(res.cycleRows).toHaveLength(1);
    expect(res.cycleRows[0].qChargeMah).toBeCloseTo(3.5, 12);
    expect(res.cycleRows[0].energyChargeMwh).toBeCloseTo(7.7 + 5.5, 12);
  });

  it('B09 & I04: selects cycles[0] on 0-indexed .mpt in cycle_1 mode and emits review warning on cycle fallback', () => {
    const makeCycle = (cycleNumber: number, peakI: number, isComplete = true): CvCycleData => {
      const potAn: number[] = [];
      const curAn: number[] = [];
      const tAn: number[] = [];
      for (let k = 0; k <= 20; k += 1) {
        const e = Number((3.0 + k * 0.05).toFixed(3));
        potAn.push(e);
        curAn.push(peakI * Math.exp(-(((e - 3.5) / 0.12) ** 2)));
        tAn.push(k);
      }
      const potCa = [...potAn].reverse();
      const curCa = potCa.map((e) => -peakI * Math.exp(-(((e - 3.5) / 0.12) ** 2)));
      const tCa = potCa.map((_, idx) => 20 + idx);
      return {
        cycleNumber,
        isComplete,
        potentialV: [...potAn, ...potCa.slice(1)],
        currentA: [...curAn, ...curCa.slice(1)],
        timeS: [...tAn, ...tCa.slice(1)],
        anodic: { potentialV: potAn, currentA: curAn, timeS: tAn },
        cathodic: { potentialV: potCa, currentA: curCa, timeS: tCa },
      };
    };

    const curve0Based: CvParsedCurve = {
      curveId: 'cv-mpt-0',
      fileName: 'eclab_0based.mpt',
      contentSignature: 'sig-mpt',
      sourceFormat: 'biologic_mpt',
      nominalScanRateMvPerS: 1.0,
      empiricalScanRateMvPerS: 1.0,
      scanRateSource: 'header',
      detectedSignConvention: 'iupac_anodic_pos',
      cycles: [makeCycle(0, 0.85, true), makeCycle(1, 0.42, true)],
      activeMassMg: null,
      warnings: [],
    };

    const suiteCycle1 = analyzeCvSuite({
      curves: [curve0Based],
      config: { targetCycleMode: 'cycle_1' },
    });
    expect(suiteCycle1.curves[0].selectedCycleNumber).toBe(0);
    expect(suiteCycle1.curves[0].ipaA).toBeCloseTo(0.85, 8);
    expect(suiteCycle1.curves[0].qcStatus).toBe('pass');

    // I04: Missing custom cycle number emits auditable review fallback warning
    const suiteFallback = analyzeCvSuite({
      curves: [curve0Based],
      config: { targetCycleMode: 'custom', customCycleNumber: 5 },
    });
    expect(suiteFallback.curves[0].qcStatus).toBe('review');
    expect(suiteFallback.curves[0].warnings.some((w) => w.includes('cycle_fallback'))).toBe(true);
  });

  it('B10: excludes series diffusion (Ws/W/Wo) from Bruce-Vincent custom interfacial resistance and rejects pure Rs+Ws', () => {
    const voigtWs = extractSingleEisInterfacialResistance(
      {
        model_key: 'custom:Rs+(Rct||Q)+Ws',
        status: 'ok',
        parameters: { Rs: 12, Rct: 45, Q_T: 1e-5, Q_P: 0.9, Ws_R: 120, Ws_T: 5, Ws_P: 0.5 },
      },
      'total_interfacial',
    );
    expect(voigtWs.ok).toBe(true);
    expect(voigtWs.rIntOhm).toBeCloseTo(45, 12);
    expect(voigtWs.rbOhm).toBeCloseTo(12, 12);

    const randlesWs = extractSingleEisInterfacialResistance(
      {
        model_key: 'custom:Rs+((Rct+Ws)||Q)',
        status: 'ok',
        parameters: { Rs: 10, Rct: 38, Ws_R: 95, Ws_T: 4, Ws_P: 0.5, Q_T: 1e-5, Q_P: 0.9 },
      },
      'total_interfacial',
    );
    expect(randlesWs.ok).toBe(true);
    expect(randlesWs.rIntOhm).toBeCloseTo(38, 12);

    const pureBulkWs = extractSingleEisInterfacialResistance(
      {
        model_key: 'custom:Rs+Ws',
        status: 'ok',
        parameters: { Rs: 12, Ws_R: 80, Ws_T: 5, Ws_P: 0.5 },
      },
      'total_interfacial',
    );
    expect(pureBulkWs.ok).toBe(false);
    expect(pureBulkWs.qcCode).toBe('blocking_or_missing_interfacial_resistance');
  });

  it('B11 & I02: tags contiguous PITT polarity branches in Cross-Modal and caps pure-RC single-exponential decay at review', () => {
    const makePureRcStep = (stepNumber: number, startV: number, targetV: number, sign: 1 | -1): PittStepData => {
      const tauRC = 5;
      const i0 = 1e-3 * sign;
      const timeS: number[] = [];
      const tauS: number[] = [];
      const potentialV: number[] = [];
      const currentA: number[] = [];
      for (let t = 1; t <= 50; t += 1) {
        timeS.push(t);
        tauS.push(t);
        potentialV.push(targetV);
        currentA.push(i0 * Math.exp(-t / tauRC));
      }
      return {
        stepNumber,
        startPotentialV: startV,
        targetPotentialV: targetV,
        equilibriumPotentialV: targetV,
        deltaPotentialV: targetV - startV,
        midPotentialV: 0.5 * (startV + targetV),
        stepStartTimeS: 0,
        stepDurationS: 50,
        hasFollowingRest: true,
        restDurationS: 600,
        timeS,
        tauS,
        potentialV,
        currentA,
      };
    };

    const rcDs: PittDataset = {
      datasetId: 'pitt-rc-hyst',
      fileName: 'rc_hyst.csv',
      contentSignature: 'sig-rc',
      sourceFormat: 'tabular',
      steps: [
        makePureRcStep(1, 3.8, 3.7, -1),
        makePureRcStep(2, 3.7, 3.6, -1),
        makePureRcStep(3, 3.6, 3.7, 1),
      ],
      fullTimeS: [],
      fullPotentialV: [],
      fullCurrentA: [],
      headerElectrodeAreaCm2: 1.0,
      headerActiveMassMg: null,
      headerThicknessUm: 50,
      warnings: [],
    };

    const res = analyzePittDataset(rcDs, { thicknessValue: 50, thicknessUnit: 'um' });
    // Pure RC decay has exp(B0)/(|ΔQ|*|S|) >= 1.0 != 8/π², so longTime.qcStatus is capped at 'review'
    expect(res.steps[0].shortTime.qcStatus).toBe('rejected');
    expect(res.steps[0].longTime.qcStatus).toBe('review');

    const cross = extractPittCrossModalSeries(rcDs, res);
    expect(cross).toHaveLength(3);
    expect(cross.map((p) => p.polarity)).toEqual(['cathodic', 'cathodic', 'anodic']);
    expect(cross.map((p) => p.branchIndex)).toEqual([1, 1, 2]);
    expect(cross[0].branchId).not.toBe(cross[2].branchId);
    expect(cross.every((p) => p.qcStatus === 'review')).toBe(true);
  });

  it('I01: flags terminal sample current deviation in two-current differential DCR when MAD stays zero', () => {
    const smallRows = [
      makeDcrRow('s1', 1n, 1n, 1n, 3.79, -0.1, 'step-1'),
      makeDcrRow('s2', 2n, 2n, 2n, 3.78, -0.1, 'step-1'),
      makeDcrRow('s3', 3n, 3n, 3n, 3.78, -0.1, 'step-1'),
      makeDcrRow('s4', 4n, 4n, 4n, 3.60, -1.0, 'step-1'), // Premature range/stage jump at terminal sample!
    ];
    const largeRows = [
      makeDcrRow('l1', 5n, 5n, 1n, 3.59, -1.0, 'step-2'),
      makeDcrRow('l2', 6n, 6n, 2n, 3.55, -1.0, 'step-2'),
      makeDcrRow('l3', 7n, 7n, 3n, 3.52, -1.0, 'step-2'),
    ];
    const preRestRow: CanonicalRowV1 = {
      ...makeDcrRow('r0', 0n, 0n, 0n, 3.80, 0, 'step-0'),
      vendorStepType: 'Rest',
      canonicalStepType: 'rest',
    };
    const results = analyzeDcrEventV1({
      eventId: 'diff-term-glitch',
      protocolRole: 'dcr_pulse',
      preRestRows: [preRestRow],
      pulseRows: largeRows,
      smallDischargeRows: smallRows,
      largeDischargeRows: largeRows,
      config: {
        qcPolicyId: DCR_QC_POLICY_V1.id,
        calculationMethod: 'two_current_terminal_v1',
        requestedMetrics: [{ kind: 'two_current_terminal', label: 'DCR_diff' }],
        expectedPulseDurationS: null,
        currentResolutionA: 1e-4,
        voltageResolutionV: 1e-4,
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
      },
    });
    expect(results).toHaveLength(1);
    expect(results[0].qcStatus).toBe('rejected');
    expect(results[0].qcCodes).toContain('small_current_terminal_deviation');
  });
});
