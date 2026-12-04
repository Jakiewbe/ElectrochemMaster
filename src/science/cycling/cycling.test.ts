import { describe, expect, it } from 'vitest';
import {
  analyzeCyclingDataset,
  computeBranchIcaDva,
  savitzkyGolayFirstDerivativeUniform,
  type CycleBranchTrace,
  type CyclingDataset,
} from './index';

function twoPlateauIsothermQ(
  v: number,
  params = { q1: 80, e1: 3.45, w1: 0.025, q2: 90, e2: 3.85, w2: 0.03 },
): number {
  const { q1, e1, w1, q2, e2, w2 } = params;
  return q1 / (1 + Math.exp(-(v - e1) / w1)) + q2 / (1 + Math.exp(-(v - e2) / w2));
}

function twoPlateauExactDqDv(
  v: number,
  params = { q1: 80, e1: 3.45, w1: 0.025, q2: 90, e2: 3.85, w2: 0.03 },
): number {
  const { q1, e1, w1, q2, e2, w2 } = params;
  const ex1 = Math.exp(-(v - e1) / w1);
  const ex2 = Math.exp(-(v - e2) / w2);
  return (q1 / w1) * (ex1 / ((1 + ex1) * (1 + ex1))) + (q2 / w2) * (ex2 / ((1 + ex2) * (1 + ex2)));
}

function trapezoidalIntegral(x: readonly number[], y: readonly number[]): number {
  let area = 0;
  for (let i = 1; i < x.length; i += 1) {
    area += 0.5 * (y[i] + y[i - 1]) * (x[i] - x[i - 1]);
  }
  return area;
}

describe('science/cycling analytical Savitzky-Golay & ICA/DVA oracles', () => {
  it('differentiates an arbitrary quadratic polynomial to machine precision including both boundaries', () => {
    const step = 0.005;
    const x = Array.from({ length: 41 }, (_, i) => 3.0 + i * step);
    const a = 1.25;
    const b = -4.8;
    const c = 7.3;
    const y = x.map((xi) => a + b * xi + c * xi * xi);

    for (const win of [5, 7, 9, 15] as const) {
      const res = savitzkyGolayFirstDerivativeUniform(y, step, win);
      expect(res.wasClamped).toBe(false);
      expect(res.effectiveWindow).toBe(win);
      for (let i = 0; i < x.length; i += 1) {
        const exact = b + 2 * c * x[i];
        expect(Math.abs(res.derivative[i] - exact)).toBeLessThan(1e-9);
      }
    }
  });

  it('recovers closed-form two-plateau isotherm peak potentials (<1.5 mV), peak heights (<2%), and capacity integral (<1%)', () => {
    const iso = { q1: 80, e1: 3.45, w1: 0.025, q2: 90, e2: 3.85, w2: 0.03 };
    const activeMassMg = 1000; // 1.000 g so mAh === mAh/g numerically
    const vStart = 3.05;
    const vEnd = 4.25;
    const nPts = 2401; // 0.5 mV step
    const qBase = twoPlateauIsothermQ(vStart, iso);

    const chgV: number[] = [];
    const chgQ: number[] = [];
    const chgT: number[] = [];
    const chgI: number[] = [];
    for (let i = 0; i < nPts; i += 1) {
      const v = vStart + ((vEnd - vStart) * i) / (nPts - 1);
      const q = twoPlateauIsothermQ(v, iso) - qBase;
      chgV.push(v);
      chgQ.push(q);
      chgT.push((q * 3600) / 20);
      chgI.push(20);
    }

    const chgBranch: CycleBranchTrace = {
      cycleNumber: 1,
      polarity: 'charge',
      branchOrder: 0,
      stepIndices: [1],
      timeS: chgT,
      voltageV: chgV,
      currentMa: chgI,
      capacityMah: chgQ,
      hasCvHoldTail: false,
      cvTailStartIndex: null,
      hadTimeGap: false,
    };

    const chgRes = computeBranchIcaDva(chgBranch, {
      activeMassMg,
      requestedBinMv: 2,
      sgWindow: 7,
    });

    expect(chgRes.peaks).toHaveLength(2);
    const [p1, p2] = chgRes.peaks;
    expect(Math.abs(p1.peakVoltageV - iso.e1) * 1000).toBeLessThan(1.5);
    expect(Math.abs(p2.peakVoltageV - iso.e2) * 1000).toBeLessThan(1.5);

    const exactH1 = twoPlateauExactDqDv(iso.e1, iso);
    const exactH2 = twoPlateauExactDqDv(iso.e2, iso);
    expect(Math.abs(p1.peakHeight - exactH1) / exactH1).toBeLessThan(0.02);
    expect(Math.abs(p2.peakHeight - exactH2) / exactH2).toBeLessThan(0.02);

    // Analytical Qm / (4 * wm) check as well (peaks are 400 mV apart so cross-tail < 1e-6)
    expect(Math.abs(p1.peakHeight - iso.q1 / (4 * iso.w1)) / (iso.q1 / (4 * iso.w1))).toBeLessThan(
      0.02,
    );
    expect(Math.abs(p2.peakHeight - iso.q2 / (4 * iso.w2)) / (iso.q2 / (4 * iso.w2))).toBeLessThan(
      0.02,
    );

    const integratedCap = trapezoidalIntegral(chgRes.voltageGridV, chgRes.dQdV);
    const trueCap = chgQ[chgQ.length - 1] - chgQ[0];
    expect(Math.abs(integratedCap - trueCap) / trueCap).toBeLessThan(0.01);

    // Also verify negative-signed butterfly symmetry on discharge branch
    const qHigh = twoPlateauIsothermQ(vEnd, iso);
    const dchgV = [...chgV].reverse();
    const dchgQ = dchgV.map((v) => qHigh - twoPlateauIsothermQ(v, iso));
    const dchgBranch: CycleBranchTrace = {
      cycleNumber: 1,
      polarity: 'discharge',
      branchOrder: 1,
      stepIndices: [2],
      timeS: dchgQ.map((q) => (q * 3600) / 20),
      voltageV: dchgV,
      currentMa: dchgV.map(() => -20),
      capacityMah: dchgQ,
      hasCvHoldTail: false,
      cvTailStartIndex: null,
      hadTimeGap: false,
    };

    const dchgRes = computeBranchIcaDva(dchgBranch, {
      activeMassMg,
      requestedBinMv: 2,
      sgWindow: 7,
      magnitudeMode: false,
    });
    expect(dchgRes.peaks).toHaveLength(2);
    expect(dchgRes.peaks[0].peakHeight).toBeLessThan(0);
    expect(Math.abs(dchgRes.peaks[0].peakVoltageV - iso.e1) * 1000).toBeLessThan(1.5);
    expect(Math.abs(dchgRes.peaks[1].peakVoltageV - iso.e2) * 1000).toBeLessThan(1.5);
    const dchgIntegral = Math.abs(trapezoidalIntegral(dchgRes.voltageGridV, dchgRes.dQdV));
    expect(Math.abs(dchgIntegral - trueCap) / trueCap).toBeLessThan(0.01);
  });

  it('strips constant-voltage (CV) hold tails and prevents cutoff dQ/dV spikes', () => {
    const vStart = 3.2;
    const vCutoff = 4.2;
    const ccPts = 250;
    const cvPts = 35;

    const voltageV: number[] = [];
    const currentMa: number[] = [];
    const capacityMah: number[] = [];
    const timeS: number[] = [];

    let q = 0;
    let t = 0;
    for (let i = 0; i < ccPts; i += 1) {
      const v = vStart + ((vCutoff - vStart) * i) / (ccPts - 1);
      // Single clean redox peak at 3.75 V (height = 4 / (4 * 0.04) = 25 mAh/V)
      q = 4 / (1 + Math.exp(-(v - 3.75) / 0.04));
      t += 12;
      voltageV.push(v);
      currentMa.push(2.0);
      capacityMah.push(q);
      timeS.push(t);
    }

    // Append CV hold at 4.200 V with exponentially decaying current adding +0.6 mAh in ~0 mV!
    for (let k = 1; k <= cvPts; k += 1) {
      const cur = 2.0 * Math.exp(-k / 9);
      t += 20;
      q += (cur * 20) / 3600;
      voltageV.push(vCutoff + (k % 2 === 0 ? 0.0001 : 0));
      currentMa.push(cur);
      capacityMah.push(q);
      timeS.push(t);
    }

    const branch: CycleBranchTrace = {
      cycleNumber: 1,
      polarity: 'charge',
      branchOrder: 0,
      stepIndices: [1],
      timeS,
      voltageV,
      currentMa,
      capacityMah,
      hasCvHoldTail: false,
      cvTailStartIndex: null,
      hadTimeGap: false,
    };

    const res = computeBranchIcaDva(branch, {
      activeMassMg: null,
      requestedBinMv: 4,
      sgWindow: 9,
    });

    expect(res.strippedCvPoints).toBeGreaterThanOrEqual(cvPts - 2);
    expect(res.qcFlags).toContain('cv_hold_stripped');

    // Without CV stripping, dQ/dV at 4.20 V would explode (> 500 mAh/V); with stripping, max stays near true peak (~25 mAh/V)
    const maxDqDv = Math.max(...res.dQdV);
    expect(maxDqDv).toBeLessThan(30);
    expect(res.dQdV[res.dQdV.length - 1]).toBeLessThan(5);
  });

  it('auto-widens effectiveBinMv when voltage ADC quantization step is coarse', () => {
    // Simulate 3 mV coarse ADC staircase
    const voltageV: number[] = [];
    const capacityMah: number[] = [];
    const currentMa: number[] = [];
    const timeS: number[] = [];
    for (let i = 0; i < 300; i += 1) {
      const rawV = 3.2 + (i / 299) * 0.9;
      const quantizedV = Math.round(rawV / 0.003) * 0.003;
      voltageV.push(quantizedV);
      capacityMah.push((i / 299) * 3.0);
      currentMa.push(1.5);
      timeS.push(i * 10);
    }

    const res = computeBranchIcaDva(
      {
        cycleNumber: 1,
        polarity: 'charge',
        branchOrder: 0,
        stepIndices: [1],
        timeS,
        voltageV,
        currentMa,
        capacityMah,
        hasCvHoldTail: false,
        cvTailStartIndex: null,
        hadTimeGap: false,
      },
      { requestedBinMv: 2, sgWindow: 9 },
    );

    expect(res.effectiveBinMv).toBeGreaterThanOrEqual(7.4); // 2.5 * 3 mV = 7.5 mV
    expect(res.qcFlags).toContain('voltage_quantization_widened');
  });

  it('computes rate stage grouping (0.2C -> 1C -> 2C -> 0.2C), recovery %, half-cell CE convention, and missing-mass fallback', () => {
    const schedule = [
      { rate: 0.2, capMah: 2.0 },
      { rate: 0.2, capMah: 1.99 },
      { rate: 1.0, capMah: 1.72 },
      { rate: 1.0, capMah: 1.71 },
      { rate: 2.0, capMah: 1.44 },
      { rate: 2.0, capMah: 1.42 },
      { rate: 0.2, capMah: 1.97 },
      { rate: 0.2, capMah: 1.96 },
    ];
    const oneCMa = 2.0;

    // Build an anode Li-half-cell dataset (starts with discharge lithiation, then charge delithiation)
    const branches: CycleBranchTrace[] = [];
    schedule.forEach((item, idx) => {
      const cyc = idx + 1;
      const curMa = item.rate * oneCMa;
      const dchgCap = idx === 0 ? item.capMah / 0.9 : item.capMah / 0.995; // cycle 1 SEI lithiation
      const chgCap = item.capMah;

      branches.push({
        cycleNumber: cyc,
        polarity: 'discharge',
        branchOrder: branches.length,
        stepIndices: [idx * 2 + 1],
        timeS: [0, 100, 200],
        voltageV: [1.2, 0.25, 0.01],
        currentMa: [-curMa, -curMa, -curMa],
        capacityMah: [0, 0.5 * dchgCap, dchgCap],
        hasCvHoldTail: false,
        cvTailStartIndex: null,
        hadTimeGap: false,
      });
      branches.push({
        cycleNumber: cyc,
        polarity: 'charge',
        branchOrder: branches.length,
        stepIndices: [idx * 2 + 2],
        timeS: [210, 310, 410],
        voltageV: [0.02, 0.35, 1.5],
        currentMa: [curMa, curMa, curMa],
        capacityMah: [0, 0.5 * chgCap, chgCap],
        hasCvHoldTail: false,
        cvTailStartIndex: null,
        hadTimeGap: false,
      });
    });

    const dataset: CyclingDataset = {
      schemaVersion: 'cycling-dataset-v1',
      datasetId: 'cyc-halfcell-test',
      fileName: 'graphite_halfcell.csv',
      contentSignature: 'sig-halfcell',
      sourceFormat: 'tabular_csv',
      capacityConvention: 'per_step_or_half_cycle',
      cycleNumberSource: 'explicit_column',
      totalRecords: branches.length * 3,
      cycleNumbers: schedule.map((_, i) => i + 1),
      firstActivePolarity: 'discharge',
      branches,
      metadata: {
        instrumentId: 'Test',
        channelId: '1',
        activeMassMg: null,
        currentRangeMa: 10,
        voltageRangeV: 5,
        remark: null,
        parserProfileId: 'test',
      },
      warnings: [],
    };

    const result = analyzeCyclingDataset(dataset, {
      activeMassMg: null,
      nominalOneCMa: oneCMa,
      ceConvention: 'chg_over_dchg',
    });

    // Explicit anode half-cell convention chg_over_dchg ( ~90% on Cycle 1, ~99.5% later )
    expect(result.resolvedCeConvention).toBe('chg_over_dchg');
    expect(result.primaryReversiblePolarity).toBe('charge');
    expect(result.capacityUnit).toBe('mAh');
    expect(result.energyUnit).toBe('mWh');
    expect(result.cycleRows[0].coulombicEfficiencyPct).toBeCloseTo(90.0, 1);
    expect(result.cycleRows[1].coulombicEfficiencyPct).toBeCloseTo(99.5, 1);
    expect(result.cycleRows[0].qChargeMahPerG).toBeNull();

    // 4 rate stages: 0.2C -> 1C -> 2C -> 0.2C
    expect(result.rateStages).toHaveLength(4);
    expect(result.rateStages.map((s) => s.cRateLabel)).toEqual(['0.2C', '1C', '2C', '0.2C']);
    expect(result.rateStages[0].recoveryVsInitialLowRatePct).toBeNull();
    expect(result.rateStages[1].recoveryVsInitialLowRatePct).toBeNull();
    expect(result.rateStages[3].recoveryVsInitialLowRatePct).not.toBeNull();
    // Stage 4 mean = 1.965, Stage 1 mean = 1.995 -> ~98.50% recovery
    expect(result.rateStages[3].recoveryVsInitialLowRatePct!).toBeCloseTo(
      (1.965 / 1.995) * 100,
      2,
    );

    // Verify zero NaN/Infinity across all numeric summary values
    for (const row of result.cycleRows) {
      expect(Number.isFinite(row.qChargeMah)).toBe(true);
      expect(Number.isFinite(row.qDischargeMah)).toBe(true);
      expect(Number.isFinite(row.coulombicEfficiencyPct)).toBe(true);
      expect(Number.isFinite(row.retentionPct)).toBe(true);
    }

    // Verify cycle_2_post_formation and custom baseline modes
    const postForm = analyzeCyclingDataset(dataset, {
      nominalOneCMa: oneCMa,
      retentionBaselineMode: 'cycle_2_post_formation',
    });
    expect(postForm.baselineCycleUsed).toBe(2);
    expect(postForm.cycleRows[1].retentionPct).toBeCloseTo(100.0, 5);

    const customBase = analyzeCyclingDataset(dataset, {
      nominalOneCMa: oneCMa,
      retentionBaselineMode: 'custom',
      customBaselineCycle: 3,
    });
    expect(customBase.baselineCycleUsed).toBe(3);
    expect(customBase.cycleRows[2].retentionPct).toBeCloseTo(100.0, 5);
  });

  it('flags non-monotone voltage reversal and handles partial final cycle cleanly', () => {
    const bounceBranch: CycleBranchTrace = {
      cycleNumber: 1,
      polarity: 'charge',
      branchOrder: 0,
      stepIndices: [1],
      timeS: Array.from({ length: 40 }, (_, i) => i * 10),
      voltageV: Array.from({ length: 40 }, (_, i) =>
        i === 20 ? 3.52 : 3.2 + (i / 39) * 0.9,
      ),
      currentMa: Array.from({ length: 40 }, () => 5),
      capacityMah: Array.from({ length: 40 }, (_, i) => (i / 39) * 4),
      hasCvHoldTail: false,
      cvTailStartIndex: null,
      hadTimeGap: false,
    };
    const ica = computeBranchIcaDva(bounceBranch, { requestedBinMv: 5, sgWindow: 7 });
    expect(ica.qcFlags).toContain('non_monotone_voltage_reversal');
    expect(ica.dQdV.every((v) => Number.isFinite(v))).toBe(true);

    const partialDataset: CyclingDataset = {
      schemaVersion: 'cycling-dataset-v1',
      datasetId: 'cyc-partial',
      fileName: 'partial.csv',
      contentSignature: 'sig-partial',
      sourceFormat: 'tabular_csv',
      capacityConvention: 'per_step_or_half_cycle',
      cycleNumberSource: 'explicit_column',
      totalRecords: 40,
      cycleNumbers: [1],
      firstActivePolarity: 'charge',
      branches: [bounceBranch],
      metadata: {
        instrumentId: null,
        channelId: null,
        activeMassMg: 10,
        currentRangeMa: null,
        voltageRangeV: null,
        remark: null,
        parserProfileId: 'test',
      },
      warnings: [],
    };
    const res = analyzeCyclingDataset(partialDataset);
    expect(res.cycleRows[0].isPartialCycle).toBe(true);
    expect(res.cycleRows[0].coulombicEfficiencyPct).toBeNull();
    expect(res.cycleRows[0].qcFlags).toContain('partial_cycle_missing_discharge');
    // Charge-only dataset falls back primaryReversiblePolarity to 'charge' cleanly while keeping partial retentionPct null
    expect(res.primaryReversiblePolarity).toBe('charge');
    expect(res.cycleRows[0].retentionPct).toBeNull();
  });

  it('Regression #1: mid-test recording starting on Cycle 4 trailing discharge keeps standard dchg_over_chg (90% CE, NOT 111.11%) under default & legacy auto', () => {
    const midTestDataset: CyclingDataset = {
      schemaVersion: 'cycling-dataset-v1',
      datasetId: 'mid-test-fullcell.csv',
      fileName: 'mid-test-fullcell.csv',
      contentSignature: 'sig-mid-test',
      sourceFormat: 'tabular_csv',
      capacityConvention: 'per_step_or_half_cycle',
      cycleNumberSource: 'explicit_column',
      totalRecords: 9,
      cycleNumbers: [4, 5],
      firstActivePolarity: 'discharge',
      branches: [
        {
          cycleNumber: 4,
          polarity: 'discharge',
          branchOrder: 0,
          stepIndices: [1],
          timeS: [0, 100, 200],
          voltageV: [4.1, 3.7, 3.0],
          currentMa: [-5, -5, -5],
          capacityMah: [0, 4.6, 9.2],
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          hadTimeGap: false,
        },
        {
          cycleNumber: 5,
          polarity: 'charge',
          branchOrder: 1,
          stepIndices: [2],
          timeS: [210, 310, 410],
          voltageV: [3.1, 3.85, 4.2],
          currentMa: [5, 5, 5],
          capacityMah: [0, 5.0, 10.0],
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          hadTimeGap: false,
        },
        {
          cycleNumber: 5,
          polarity: 'discharge',
          branchOrder: 2,
          stepIndices: [3],
          timeS: [420, 520, 620],
          voltageV: [4.1, 3.65, 3.0],
          currentMa: [-5, -5, -5],
          capacityMah: [0, 4.5, 9.0],
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          hadTimeGap: false,
        },
      ],
      metadata: {
        instrumentId: 'Test',
        channelId: '1',
        activeMassMg: 10,
        currentRangeMa: 10,
        voltageRangeV: 5,
        remark: null,
        parserProfileId: 'test',
      },
      warnings: [],
    };

    const byDefault = analyzeCyclingDataset(midTestDataset);
    expect(byDefault.resolvedCeConvention).toBe('dchg_over_chg');
    expect(byDefault.primaryReversiblePolarity).toBe('discharge');
    expect(byDefault.cycleRows[1].coulombicEfficiencyPct).toBeCloseTo(90.0, 4);
    expect(byDefault.cycleRows[1].energyEfficiencyPct!).toBeLessThan(95);

    const byLegacyAuto = analyzeCyclingDataset(midTestDataset, { ceConvention: 'auto' });
    expect(byLegacyAuto.resolvedCeConvention).toBe('dchg_over_chg');
    expect(byLegacyAuto.cycleRows[1].coulombicEfficiencyPct).toBeCloseTo(90.0, 4);

    // Only explicit chg_over_dchg inverts to Q_chg / Q_dchg
    const byExplicitAnode = analyzeCyclingDataset(midTestDataset, { ceConvention: 'chg_over_dchg' });
    expect(byExplicitAnode.resolvedCeConvention).toBe('chg_over_dchg');
    expect(byExplicitAnode.primaryReversiblePolarity).toBe('charge');
    expect(byExplicitAnode.cycleRows[1].coulombicEfficiencyPct).toBeCloseTo((10 / 9) * 100, 4);
  });

  it('Regression #2: signed ICA (dQ/dV) and DVA (dV/dQ) preserve consistent positive mathematical derivatives when discharge potential increases (-1.0 V -> -0.2 V)', () => {
    const n = 81;
    const voltageV = Array.from({ length: n }, (_, i) => -1.0 + (0.8 * i) / (n - 1));
    const capacityMah = voltageV.map((v) => (v + 1.0) * 10); // Q rises 0 -> 8 mAh linearly => dQ/dV = +10 mAh/V, dV/dQ = +0.1 V/mAh
    const risingDchgBranch: CycleBranchTrace = {
      cycleNumber: 1,
      polarity: 'discharge',
      branchOrder: 0,
      stepIndices: [1],
      timeS: Array.from({ length: n }, (_, i) => i * 10),
      voltageV,
      currentMa: Array.from({ length: n }, () => -2.0),
      capacityMah,
      hasCvHoldTail: false,
      cvTailStartIndex: null,
      hadTimeGap: false,
    };

    const signed = computeBranchIcaDva(risingDchgBranch, {
      requestedBinMv: 10,
      sgWindow: 7,
      magnitudeMode: false,
    });
    expect(signed.dQdV.length).toBeGreaterThan(10);
    expect(signed.dVdQ.length).toBeGreaterThan(10);
    for (const val of signed.dQdV) {
      expect(val).toBeCloseTo(10.0, 4);
    }
    for (const val of signed.dVdQ) {
      expect(val).toBeCloseTo(0.1, 4);
    }
  });

  it('Regression #5B: computeBranchIcaDva unconditionally strips CV tail when hasCvHoldTail=true and cvTailStartIndex >= 2 even on 3-point CC branch', () => {
    const shortBranch: CycleBranchTrace = {
      cycleNumber: 1,
      polarity: 'charge',
      branchOrder: 0,
      stepIndices: [1, 2],
      timeS: [0, 100, 200, 300, 400],
      voltageV: [3.2, 3.7, 4.2, 4.2, 4.2],
      currentMa: [5.0, 5.0, 5.0, 2.0, 0.5],
      capacityMah: [0, 1.0, 2.0, 2.4, 2.6],
      hasCvHoldTail: true,
      cvTailStartIndex: 2,
      cvTailStartIsExclusive: true,
      hadTimeGap: false,
    };

    const res2 = computeBranchIcaDva(shortBranch, { requestedBinMv: 20, sgWindow: 5 });
    expect(res2.strippedCvPoints).toBe(3); // 5 - 2 = 3 stripped points
    expect(res2.qcFlags).toContain('cv_hold_stripped');

    const res3 = computeBranchIcaDva(
      { ...shortBranch, cvTailStartIndex: 3, cvTailStartIsExclusive: true },
      { requestedBinMv: 20, sgWindow: 5 },
    );
    expect(res3.strippedCvPoints).toBe(2); // 5 - 3 = 2 stripped points
    expect(res3.qcFlags).toContain('cv_hold_stripped');
    expect(res3.dQdV.length).toBeGreaterThan(0);
    expect(res3.dQdV.every((v) => Number.isFinite(v) && v < 5)).toBe(true);
  });

  it('Regression B1 (Round 2.3): retention baseline skips partial half-cycles and never substitutes opposite-polarity capacity on missing branches', () => {
    const partialEndsDataset: CyclingDataset = {
      schemaVersion: 'cycling-dataset-v1',
      datasetId: 'cyc-b1-partial-ends',
      fileName: 'b1_partial_ends.csv',
      contentSignature: 'sig-b1',
      sourceFormat: 'tabular_csv',
      capacityConvention: 'per_step_or_half_cycle',
      cycleNumberSource: 'explicit_column',
      totalRecords: 12,
      cycleNumbers: [4, 5, 6],
      firstActivePolarity: 'discharge',
      branches: [
        {
          cycleNumber: 4,
          polarity: 'discharge',
          branchOrder: 0,
          stepIndices: [1],
          timeS: [0, 60, 120],
          voltageV: [3.3, 3.15, 3.0],
          currentMa: [-5, -5, -5],
          capacityMah: [0, 0.5, 1.0],
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          cvTailStartIsExclusive: true,
          hadTimeGap: false,
        },
        {
          cycleNumber: 5,
          polarity: 'charge',
          branchOrder: 1,
          stepIndices: [2],
          timeS: [130, 490, 850],
          voltageV: [3.1, 3.7, 4.2],
          currentMa: [5, 5, 5],
          capacityMah: [0, 5.0, 10.0],
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          cvTailStartIsExclusive: true,
          hadTimeGap: false,
        },
        {
          cycleNumber: 5,
          polarity: 'discharge',
          branchOrder: 2,
          stepIndices: [3],
          timeS: [860, 1184, 1508],
          voltageV: [4.15, 3.6, 3.0],
          currentMa: [-5, -5, -5],
          capacityMah: [0, 4.5, 9.0],
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          cvTailStartIsExclusive: true,
          hadTimeGap: false,
        },
        {
          cycleNumber: 6,
          polarity: 'charge',
          branchOrder: 3,
          stepIndices: [4],
          timeS: [1520, 1880, 2240],
          voltageV: [3.1, 3.72, 4.2],
          currentMa: [5, 5, 5],
          capacityMah: [0, 5.0, 10.0],
          hasCvHoldTail: false,
          cvTailStartIndex: null,
          cvTailStartIsExclusive: true,
          hadTimeGap: false,
        },
      ],
      metadata: {
        instrumentId: 'Test',
        channelId: '1',
        activeMassMg: 10,
        currentRangeMa: 10,
        voltageRangeV: 5,
        remark: null,
        parserProfileId: 'test',
      },
      warnings: [],
    };

    const res = analyzeCyclingDataset(partialEndsDataset);
    expect(res.baselineCycleUsed).toBe(5);
    expect(res.baselineCapacityMah).toBeCloseTo(9.0, 6);
    expect(res.cycleRows.map((r) => r.cycleNumber)).toEqual([4, 5, 6]);
    expect(res.cycleRows[0].isPartialCycle).toBe(true);
    expect(res.cycleRows[0].retentionPct).toBeNull();
    expect(res.cycleRows[1].isPartialCycle).toBe(false);
    expect(res.cycleRows[1].retentionPct).toBeCloseTo(100.0, 6);
    expect(res.cycleRows[2].isPartialCycle).toBe(true);
    expect(res.cycleRows[2].retentionPct).toBeNull();

    // Custom baseline explicitly targeting partial cycle 4 must also fall back to complete cycle 5 (never 900%)
    const customPartialRes = analyzeCyclingDataset(partialEndsDataset, {
      retentionBaselineMode: 'custom',
      customBaselineCycle: 4,
    });
    expect(customPartialRes.baselineCycleUsed).toBe(5);
    expect(customPartialRes.cycleRows[1].retentionPct).toBeCloseTo(100.0, 6);
    expect(customPartialRes.warnings.some((w) => w.includes('custom_baseline_partial_fallback'))).toBe(true);
  });

  it('Regression B9 (Round 2.4): both 68cb1a2 inclusive index and 59b04aa exclusive index archives match modern cvTailStartIsExclusive=true 100%', () => {
    const voltageV = [3.0, 3.01, 3.02, 3.03, 3.04, 3.05, 3.06, 3.06, 3.06, 3.06];
    const currentMa = [10, 10, 10, 10, 10, 10, 10, 4.0, 1.5, 0.4];
    const capacityMah = [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.061, 0.062, 0.063];
    const timeS = [0, 72, 144, 216, 288, 360, 432, 532, 632, 732];

    // 68cb1a2 snapshot stored inclusive index of last CC point (index 6 -> 3.06 V), no cvTailStartIsExclusive
    const legacy68cBranch: CycleBranchTrace = {
      cycleNumber: 1,
      polarity: 'charge',
      branchOrder: 0,
      stepIndices: [1, 2],
      timeS,
      voltageV,
      currentMa,
      capacityMah,
      hasCvHoldTail: true,
      cvTailStartIndex: 6,
      hadTimeGap: false,
    };

    // 59b04aa snapshot stored exclusive index of first CV point (index 7 -> 4.0 mA), no cvTailStartIsExclusive
    const legacy59bBranch: CycleBranchTrace = {
      ...legacy68cBranch,
      cvTailStartIndex: 7,
    };

    // Modern parsed branch stores exclusive index of first CV point (index 7) with cvTailStartIsExclusive: true
    const modernBranch: CycleBranchTrace = {
      ...legacy68cBranch,
      cvTailStartIndex: 7,
      cvTailStartIsExclusive: true,
    };

    const ica68c = computeBranchIcaDva(legacy68cBranch, { requestedBinMv: 5, sgWindow: 5 });
    const ica59b = computeBranchIcaDva(legacy59bBranch, { requestedBinMv: 5, sgWindow: 5 });
    const icaModern = computeBranchIcaDva(modernBranch, { requestedBinMv: 5, sgWindow: 5 });

    expect(ica68c.strippedCvPoints).toBe(3);
    expect(ica59b.strippedCvPoints).toBe(3);
    expect(icaModern.strippedCvPoints).toBe(3);
    expect(ica68c.voltageGridV[ica68c.voltageGridV.length - 1]).toBeCloseTo(3.06, 5);
    expect(ica59b.capacityGridQ[ica59b.capacityGridQ.length - 1]).toBeCloseTo(0.06, 4);
    expect(ica68c.voltageGridV).toEqual(icaModern.voltageGridV);
    expect(ica59b.voltageGridV).toEqual(icaModern.voltageGridV);
    expect(ica68c.dQdV).toEqual(icaModern.dQdV);
    expect(ica59b.dQdV).toEqual(icaModern.dQdV);
    expect(ica68c.dVdQ).toEqual(icaModern.dVdQ);
    expect(ica59b.dVdQ).toEqual(icaModern.dVdQ);
  });
});
