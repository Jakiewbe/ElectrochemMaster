import { sha256Hex } from '../../science/hash';
import {
  DEFAULT_PITT_ANALYSIS_CONFIG,
  type PittAnalysisConfig,
  type PittDataset,
  type PittStepData,
} from '../../science/pitt';
import { derivePittDatasetId } from './parsePittDataset';

export interface PittDemoBundle {
  dataset: PittDataset;
  config: PittAnalysisConfig;
  description: string;
  groundTruthSteps: ReadonlyArray<{
    stepNumber: number;
    targetPotentialV: number;
    dTrueCm2PerS: number;
    deltaQInfC: number;
  }>;
}

const DEMO_THICKNESS_UM = 40;
const DEMO_THICKNESS_M = DEMO_THICKNESS_UM * 1e-6;
const DEMO_AREA_CM2 = 1.13;
const SERIES_TERMS = 200;

function evaluatePlanarSlabCurrent200Terms(
  tauS: number,
  deltaQInfC: number,
  dM2PerS: number,
  thicknessM: number,
): number {
  const theta = (dM2PerS * tauS) / (thicknessM * thicknessM);
  const prefactor = (2 * deltaQInfC * dM2PerS) / (thicknessM * thicknessM);
  let sum = 0;
  for (let k = 0; k < SERIES_TERMS; k += 1) {
    const odd = 2 * k + 1;
    const exponent = -0.25 * odd * odd * Math.PI * Math.PI * theta;
    if (exponent < -740) break;
    sum += Math.exp(exponent);
  }
  return prefactor * sum;
}

function buildStepTauGrid(durationS: number): number[] {
  const taus: number[] = [];
  for (let t = 0.5; t <= 10; t += 0.5) taus.push(Number(t.toFixed(4)));
  for (let t = 12; t <= 60; t += 2) taus.push(t);
  for (let t = 70; t <= 300; t += 10) taus.push(t);
  for (let t = 340; t <= 1200; t += 40) taus.push(t);
  for (let t = 1300; t <= durationS; t += 100) taus.push(t);
  if (taus[taus.length - 1] !== durationS) taus.push(durationS);
  return taus;
}

export function createPittCathodeDemoDataset(): PittDemoBundle {
  const stepSpecs: ReadonlyArray<{
    startV: number;
    targetV: number;
    dCm2PerS: number;
    deltaQInfC: number;
  }> = [
    { startV: 3.55, targetV: 3.65, dCm2PerS: 4.5e-9, deltaQInfC: 0.085 },
    { startV: 3.65, targetV: 3.75, dCm2PerS: 6.2e-9, deltaQInfC: 0.145 },
    { startV: 3.75, targetV: 3.85, dCm2PerS: 8.4e-9, deltaQInfC: 0.195 },
    { startV: 3.85, targetV: 3.95, dCm2PerS: 4.1e-9, deltaQInfC: 0.24 },
    { startV: 3.95, targetV: 4.05, dCm2PerS: 7.1e-9, deltaQInfC: 0.16 },
    { startV: 4.05, targetV: 4.15, dCm2PerS: 5.4e-9, deltaQInfC: 0.115 },
  ];

  const stepDurationS = 7200;
  const tauTemplate = buildStepTauGrid(stepDurationS);

  const steps: PittStepData[] = [];
  const fullTimeS: number[] = [0];
  const fullPotentialV: number[] = [stepSpecs[0].startV];
  const fullCurrentA: number[] = [0];
  const groundTruthSteps: Array<{
    stepNumber: number;
    targetPotentialV: number;
    dTrueCm2PerS: number;
    deltaQInfC: number;
  }> = [];

  let elapsedS = 0;

  for (let idx = 0; idx < stepSpecs.length; idx += 1) {
    const spec = stepSpecs[idx];
    const dM2PerS = spec.dCm2PerS * 1e-4;
    const stepStartTimeS = elapsedS;
    const timeS: number[] = [];
    const tauS: number[] = [];
    const potentialV: number[] = [];
    const currentA: number[] = [];

    for (let j = 0; j < tauTemplate.length; j += 1) {
      const tau = tauTemplate[j];
      const t = stepStartTimeS + tau;
      const cur = evaluatePlanarSlabCurrent200Terms(
        tau,
        spec.deltaQInfC,
        dM2PerS,
        DEMO_THICKNESS_M,
      );
      timeS.push(t);
      tauS.push(tau);
      potentialV.push(spec.targetV);
      currentA.push(cur);

      fullTimeS.push(t);
      fullPotentialV.push(spec.targetV);
      fullCurrentA.push(cur);
    }

    steps.push({
      stepNumber: idx + 1,
      startPotentialV: spec.startV,
      targetPotentialV: spec.targetV,
      equilibriumPotentialV: spec.targetV,
      deltaPotentialV: Number((spec.targetV - spec.startV).toFixed(6)),
      midPotentialV: Number((0.5 * (spec.startV + spec.targetV)).toFixed(6)),
      stepStartTimeS,
      stepDurationS,
      hasFollowingRest: false,
      restDurationS: null,
      timeS,
      tauS,
      potentialV,
      currentA,
    });

    groundTruthSteps.push({
      stepNumber: idx + 1,
      targetPotentialV: spec.targetV,
      dTrueCm2PerS: spec.dCm2PerS,
      deltaQInfC: spec.deltaQInfC,
    });

    elapsedS += stepDurationS;
  }

  const fileName = 'Demo_Cathode_PITT_40um_3.65_4.15V.mpt';
  const sourcePath = `demo/${fileName}`;
  const contentSignature = sha256Hex(
    `pitt-demo-wbhw1979-v1:${DEMO_THICKNESS_UM}:${stepSpecs.map((s) => `${s.targetV}:${s.dCm2PerS}:${s.deltaQInfC}`).join('|')}`,
  );

  const dataset: PittDataset = {
    datasetId: derivePittDatasetId({ fileName, sourcePath }),
    fileName,
    sourcePath,
    contentSignature,
    sourceFormat: 'synthetic_demo',
    steps,
    fullTimeS,
    fullPotentialV,
    fullCurrentA,
    headerElectrodeAreaCm2: DEMO_AREA_CM2,
    headerActiveMassMg: 12.4,
    headerThicknessUm: DEMO_THICKNESS_UM,
    warnings: [],
  };

  const config: PittAnalysisConfig = {
    ...DEFAULT_PITT_ANALYSIS_CONFIG,
    thicknessValue: DEMO_THICKNESS_UM,
    thicknessUnit: 'um',
    electrodeAreaValue: DEMO_AREA_CM2,
    electrodeAreaUnit: 'cm2',
  };

  return {
    dataset,
    config,
    description: '6 阶跃插层正极薄膜 PITT 演示数据 (3.65 V → 4.15 V, L = 40 μm, 200 项有限平板精确级数)',
    groundTruthSteps,
  };
}
