import { describe, expect, it } from 'vitest';
import { createPittCathodeDemoDataset } from '../../adapters/potentiostatic/pittDemo';
import {
  buildPittOriginPayload,
  buildPittWorkbookSheets,
  extractPittCrossModalSeries,
} from '../../workspaces/kinetics/PittTab';
import {
  DEFAULT_PITT_ANALYSIS_CONFIG,
  FARADAY_CONSTANT_C_PER_MOL,
  analyzePittDataset,
  analyzePittStep,
  type PittDataset,
  type PittStepData,
} from './index';

/**
 * Independent 200-term Wen-Boukamp-Huggins-Weppner (1979) exact finite-slab current generator
 * I_F(tau) = (2 * dQ_inf * D / L^2) * sum_{k=0}^{199} exp(-(2k+1)^2 * pi^2 * D * tau / (4 * L^2))
 */
function oracleFiniteSlabCurrent200(
  tauS: number,
  deltaQInfC: number,
  dCm2PerS: number,
  thicknessUm: number,
): number {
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

function buildOracleTauGrid(durationS: number): number[] {
  const out: number[] = [];
  for (let t = 0.4; t <= 12; t += 0.4) out.push(Number(t.toFixed(4)));
  for (let t = 14; t <= 80; t += 2) out.push(t);
  for (let t = 90; t <= 400; t += 10) out.push(t);
  for (let t = 440; t <= 1600; t += 40) out.push(t);
  for (let t = 1700; t <= durationS; t += 100) out.push(t);
  if (out[out.length - 1] !== durationS) out.push(durationS);
  return out;
}

function makeOracleStep(params: {
  stepNumber: number;
  startV: number;
  targetV: number;
  deltaQInfC: number;
  dCm2PerS: number;
  thicknessUm: number;
  durationS: number;
  stepStartTimeS?: number;
  addCurrentFn?: (tauS: number) => number;
}): PittStepData {
  const {
    stepNumber,
    startV,
    targetV,
    deltaQInfC,
    dCm2PerS,
    thicknessUm,
    durationS,
    stepStartTimeS = 0,
    addCurrentFn,
  } = params;
  const taus = buildOracleTauGrid(durationS).filter((t) => t <= durationS);
  const timeS: number[] = [];
  const currentA: number[] = [];
  const potentialV: number[] = [];
  for (let i = 0; i < taus.length; i += 1) {
    const tau = taus[i];
    const baseI = oracleFiniteSlabCurrent200(tau, deltaQInfC, dCm2PerS, thicknessUm);
    const extraI = addCurrentFn ? addCurrentFn(tau) : 0;
    timeS.push(stepStartTimeS + tau);
    currentA.push(baseI + extraI);
    potentialV.push(targetV);
  }
  return {
    stepNumber,
    startPotentialV: startV,
    targetPotentialV: targetV,
    equilibriumPotentialV: targetV,
    deltaPotentialV: targetV - startV,
    midPotentialV: 0.5 * (startV + targetV),
    stepStartTimeS,
    stepDurationS: taus[taus.length - 1],
    hasFollowingRest: false,
    restDurationS: null,
    timeS,
    tauS: taus,
    potentialV,
    currentA,
  };
}

describe('Wen-Boukamp-Huggins-Weppner (1979) planar PITT diffusion solver', () => {
  it('simultaneously recovers D_short and D_long within < 3% relative error across 5 distinct steps (200-term Fourier oracle)', () => {
    const thicknessUm = 36;
    const oracleSpecs = [
      { startV: 3.6, targetV: 3.7, dTrueCm2S: 4.2e-9, deltaQC: 0.095 },
      { startV: 3.7, targetV: 3.8, dTrueCm2S: 7.5e-9, deltaQC: 0.16 },
      { startV: 3.8, targetV: 3.9, dTrueCm2S: 3.6e-9, deltaQC: 0.21 },
      { startV: 3.9, targetV: 4.0, dTrueCm2S: 9.2e-9, deltaQC: 0.13 },
      { startV: 4.0, targetV: 3.9, dTrueCm2S: 5.8e-9, deltaQC: -0.14 },
    ];

    let tAcc = 0;
    const steps: PittStepData[] = oracleSpecs.map((sp, idx) => {
      const st = makeOracleStep({
        stepNumber: idx + 1,
        startV: sp.startV,
        targetV: sp.targetV,
        deltaQInfC: sp.deltaQC,
        dCm2PerS: sp.dTrueCm2S,
        thicknessUm,
        durationS: 7200,
        stepStartTimeS: tAcc,
      });
      tAcc += 7200;
      return st;
    });

    const dataset: PittDataset = {
      datasetId: 'pitt-oracle-5step',
      fileName: 'oracle_5step.csv',
      sourcePath: 'oracle/oracle_5step.csv',
      contentSignature: 'sig-oracle-5step',
      sourceFormat: 'tabular',
      steps,
      fullTimeS: steps.flatMap((s) => s.timeS),
      fullPotentialV: steps.flatMap((s) => s.potentialV),
      fullCurrentA: steps.flatMap((s) => s.currentA),
      headerElectrodeAreaCm2: 1.0,
      headerActiveMassMg: null,
      headerThicknessUm: thicknessUm,
      warnings: [],
    };

    const result = analyzePittDataset(dataset, {
      thicknessValue: thicknessUm,
      thicknessUnit: 'um',
    });

    expect(result.qcStatus).toBe('pass');
    expect(result.passedStepCount).toBe(5);
    expect(result.steps).toHaveLength(5);

    for (let i = 0; i < oracleSpecs.length; i += 1) {
      const truth = oracleSpecs[i];
      const stepRes = result.steps[i];
      expect(stepRes.qcStatus).toBe('pass');
      expect(stepRes.dShortCm2PerS).not.toBeNull();
      expect(stepRes.dLongCm2PerS).not.toBeNull();

      const relErrShort =
        Math.abs((stepRes.dShortCm2PerS! - truth.dTrueCm2S) / truth.dTrueCm2S);
      const relErrLong =
        Math.abs((stepRes.dLongCm2PerS! - truth.dTrueCm2S) / truth.dTrueCm2S);

      expect(relErrShort).toBeLessThan(0.03);
      expect(relErrLong).toBeLessThan(0.03);

      expect(stepRes.dShortCm2PerS!).toBeCloseTo(stepRes.dShortM2PerS! * 1e4, 14);
      expect(stepRes.dLongCm2PerS!).toBeCloseTo(stepRes.dLongM2PerS! * 1e4, 14);
      expect(stepRes.dLongOverDShortRatio!).toBeGreaterThan(0.97);
      expect(stepRes.dLongOverDShortRatio!).toBeLessThan(1.03);
      expect(stepRes.shortTime.thetaMaxShort!).toBeLessThanOrEqual(0.2);
      expect(stepRes.longTime.thetaMinLong!).toBeGreaterThanOrEqual(0.08);
      expect(stepRes.longTime.rSquared!).toBeGreaterThanOrEqual(0.999);
    }
  });

  it('automatically skips early RC double-layer charging spike and recovers accurate D_short and D_long', () => {
    const dTrue = 6.0e-9;
    const thicknessUm = 40;
    const step = makeOracleStep({
      stepNumber: 1,
      startV: 3.7,
      targetV: 3.8,
      deltaQInfC: 0.15,
      dCm2PerS: dTrue,
      thicknessUm,
      durationS: 7200,
      addCurrentFn: (tau) => 0.018 * Math.exp(-tau / 0.8),
    });

    const res = analyzePittStep(step, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: thicknessUm,
      thicknessUnit: 'um',
    });

    expect(res.shortTime.earlyArtifactKind).toBe('rc_spike');
    expect(res.shortTime.skippedEarlyPoints).toBeGreaterThan(0);
    expect(res.qcFlags).toContain('rc_spike_skipped');
    expect(res.shortTime.tauMinS!).toBeGreaterThan(2.0);
    expect(res.qcStatus).toBe('pass');

    const relErrShort = Math.abs((res.dShortCm2PerS! - dTrue) / dTrue);
    const relErrLong = Math.abs((res.dLongCm2PerS! - dTrue) / dTrue);
    expect(relErrShort).toBeLessThan(0.03);
    expect(relErrLong).toBeLessThan(0.03);
  });

  it('strictly rejects D_long on truncated short step, flags incomplete relaxation, and refuses blind end-current subtraction', () => {
    const dTrue = 4.0e-9;
    const thicknessUm = 40;
    // Characteristic time L^2 / D = 4000 s; truncating at 160 s gives theta_end = 0.04 << 0.12
    const truncatedStep = makeOracleStep({
      stepNumber: 1,
      startV: 3.65,
      targetV: 3.75,
      deltaQInfC: 0.12,
      dCm2PerS: dTrue,
      thicknessUm,
      durationS: 160,
    });

    const res = analyzePittStep(truncatedStep, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: thicknessUm,
      thicknessUnit: 'um',
      backgroundMode: 'auto_tail_steady',
    });

    expect(res.dLongCm2PerS).toBeNull();
    expect(res.dLongM2PerS).toBeNull();
    expect(res.longTime.qcStatus).toBe('rejected');
    expect(res.qcStatus).toBe('rejected');
    expect(res.qcFlags).toContain('step_truncated_before_eigenmode');
    expect(res.qcFlags).toContain('incomplete_step_relaxation');
    expect(res.qcFlags).toContain('tail_not_steady_background_skipped');
    expect(res.backgroundAudit.subtractionApplied).toBe(false);
    expect(res.backgroundAudit.appliedBackgroundCurrentA).toBe(0);
    expect(res.shortTime.qcStatus).toBe('review');
    // Unrelaxed |Delta Q_int| < |Delta Q_inf| causes D_short to overestimate true D
    expect(res.dShortCm2PerS!).toBeGreaterThan(dTrue * 2);
  });

  it('strictly rejects D_long with low_eigenmode_linearity when R^2 < 0.90', () => {
    const baseStep = makeOracleStep({
      stepNumber: 1,
      startV: 3.7,
      targetV: 3.8,
      deltaQInfC: 0.12,
      dCm2PerS: 5.0e-9,
      thicknessUm: 40,
      durationS: 6000,
    });
    const noisyStep: PittStepData = {
      ...baseStep,
      currentA: baseStep.currentA.map((cur, idx) => {
        const tau = baseStep.tauS[idx];
        if (tau < 800) return cur;
        const swing = idx % 2 === 0 ? 4.5 : 0.18;
        return cur * swing;
      }),
    };

    const res = analyzePittStep(noisyStep, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 40,
      thicknessUnit: 'um',
      globalLongTauMinS: 1200,
      globalLongTauMaxS: 5800,
    });

    expect(res.dLongCm2PerS).toBeNull();
    expect(res.longTime.qcStatus).toBe('rejected');
    expect(res.qcStatus).toBe('rejected');
    expect(res.qcFlags).toContain('low_eigenmode_linearity');
  });

  it('handles thickness units (nm / um / mm / cm), concentration-increment mode, and missing/invalid L <= 0', () => {
    const dTrue = 5.5e-9;
    const thicknessUm = 40;
    const areaCm2 = 1.2;
    const deltaCMolPerCm3 = 0.0012;
    const deltaQInfC =
      1 * FARADAY_CONSTANT_C_PER_MOL * (areaCm2 * 1e-4) * (thicknessUm * 1e-6) * (deltaCMolPerCm3 * 1e6);

    const step = makeOracleStep({
      stepNumber: 1,
      startV: 3.8,
      targetV: 3.9,
      deltaQInfC,
      dCm2PerS: dTrue,
      thicknessUm,
      durationS: 7200,
    });

    const rUm = analyzePittStep(step, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 40,
      thicknessUnit: 'um',
    });
    const rNm = analyzePittStep(step, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 40_000,
      thicknessUnit: 'nm',
    });
    const rMm = analyzePittStep(step, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 0.04,
      thicknessUnit: 'mm',
    });
    const rCm = analyzePittStep(step, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 0.004,
      thicknessUnit: 'cm',
    });

    expect(rNm.dShortCm2PerS!).toBeCloseTo(rUm.dShortCm2PerS!, 16);
    expect(rMm.dShortCm2PerS!).toBeCloseTo(rUm.dShortCm2PerS!, 16);
    expect(rCm.dShortCm2PerS!).toBeCloseTo(rUm.dShortCm2PerS!, 16);
    expect(rNm.dLongCm2PerS!).toBeCloseTo(rUm.dLongCm2PerS!, 16);
    expect(rCm.dLongCm2PerS!).toBeCloseTo(rUm.dLongCm2PerS!, 16);

    const rConc = analyzePittStep(step, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 40,
      thicknessUnit: 'um',
      shortTimeChargeMode: 'concentration_increment',
      electrodeAreaValue: areaCm2,
      electrodeAreaUnit: 'cm2',
      electronCountN: 1,
      deltaConcentrationValue: deltaCMolPerCm3,
      concentrationUnit: 'mol/cm3',
    });
    expect(Math.abs((rConc.dShortCm2PerS! - dTrue) / dTrue)).toBeLessThan(0.01);

    const rMissingL = analyzePittStep(step, {
      ...DEFAULT_PITT_ANALYSIS_CONFIG,
      thicknessValue: 0,
      thicknessUnit: 'um',
    });
    expect(rMissingL.qcStatus).toBe('rejected');
    expect(rMissingL.qcFlags).toContain('invalid_or_missing_thickness');
    expect(rMissingL.dShortCm2PerS).toBeNull();
    expect(rMissingL.dLongCm2PerS).toBeNull();
    // Slope diagnostics must still be preserved when L <= 0
    expect(rMissingL.shortTime.cottrellSlopeM).not.toBeNull();
    expect(rMissingL.longTime.slopeMPerS).not.toBeNull();
  });

  it('validates 6-step demo bundle, cross-modal bridge series, workbook sheets, and Origin payload', () => {
    const demo = createPittCathodeDemoDataset();
    expect(demo.dataset.steps).toHaveLength(6);
    expect(demo.dataset.steps[0].targetPotentialV).toBeCloseTo(3.65, 6);
    expect(demo.dataset.steps[5].targetPotentialV).toBeCloseTo(4.15, 6);

    const analysis = analyzePittDataset(demo.dataset, demo.config);
    expect(analysis.qcStatus).toBe('pass');
    expect(analysis.passedStepCount).toBe(6);

    for (let i = 0; i < 6; i += 1) {
      const gt = demo.groundTruthSteps[i];
      const st = analysis.steps[i];
      expect(Math.abs((st.dShortCm2PerS! - gt.dTrueCm2PerS) / gt.dTrueCm2PerS)).toBeLessThan(0.03);
      expect(Math.abs((st.dLongCm2PerS! - gt.dTrueCm2PerS) / gt.dTrueCm2PerS)).toBeLessThan(0.03);
    }

    const crossSeries = extractPittCrossModalSeries(demo.dataset, analysis);
    expect(crossSeries).toHaveLength(6);
    expect(crossSeries[0]).toMatchObject({
      stepNumber: 1,
      targetPotentialV: 3.65,
      equilibriumPotentialV: 3.65,
      qcStatus: 'pass',
    });

    const sheets = buildPittWorkbookSheets(demo.dataset, analysis);
    expect(sheets.map((s) => s.name)).toEqual([
      'PITT_Step_Summary',
      'PITT_CrossModal_D_E',
      'PITT_Transient_Fits',
      'PITT_Metadata',
    ]);
    expect(sheets[0].rows).toHaveLength(6);

    const originPayload = buildPittOriginPayload(demo.dataset, analysis, {
      selectedStepNumber: 3,
    });
    expect(originPayload.scope).toBe('pitt');
    expect(Array.isArray(originPayload.pitt_samples)).toBe(true);
  });
});
