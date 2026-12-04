import { sha256Hex } from '../../science/hash';
import type { CaTransientDataset } from '../../science/transference';
import { deriveCaDatasetId } from './parseCaTransient';

export const CA_DEMO_DELTA_V_MV = 10.0;
export const CA_DEMO_R0_OHM = 40.0;
export const CA_DEMO_RSS_OHM = 45.0;
export const CA_DEMO_RB0_OHM = 60.0;
export const CA_DEMO_RBSS_OHM = 61.0;

/**
 * Physically realistic Li | PEO-LiTFSI (or gel polymer electrolyte) | Li symmetric cell
 * `+10 mV` potentiostatic polarization transient (`0 -> 3600 s`):
 * - `ΔV = 10.0 mV`, `R_{b,0} = 60 Ω`, `R_0 = 40 Ω` -> `I_0 = 100.0 µA`
 * - `R_{b,ss} = 61 Ω`, `R_ss = 45 Ω`, `I_ss = 58.0 µA`
 * - `t_{+,BV} = 0.4709` vs ideal `I_ss / I_0 = 0.5800`
 */
export function createPotentiostaticDemoDataset(): CaTransientDataset {
  const fileName = 'Li_SymCell_10mV_Polarization_Demo.csv';
  const sourcePath = fileName;

  const i0A = 100.0e-6;
  const issA = 58.0e-6;
  const ampFastA = 10.0e-6;
  const tauFastS = 28.0;
  const ampDiffA = i0A - issA - ampFastA; // 32.0 µA concentration-polarization relaxation
  const tauDiffS = 260.0;

  const timeGridS: number[] = [];
  // High-resolution initial decay (0 -> 20 s every 0.5 s)
  for (let k = 0; k <= 40; k += 1) {
    timeGridS.push(k * 0.5);
  }
  // Intermediate relaxation (22 -> 300 s every 2 s)
  for (let t = 22; t <= 300; t += 2) {
    timeGridS.push(t);
  }
  // Long-time steady-state approach & plateau (310 -> 3600 s every 10 s)
  for (let t = 310; t <= 3600; t += 10) {
    timeGridS.push(t);
  }

  const currentA = new Array<number>(timeGridS.length);
  const potentialV = new Array<number>(timeGridS.length);
  for (let i = 0; i < timeGridS.length; i += 1) {
    const t = timeGridS[i];
    const cleanI =
      t === 0
        ? i0A
        : issA + ampFastA * Math.exp(-t / tauFastS) + ampDiffA * Math.exp(-t / tauDiffS);
    // Deterministic sub-nanoampere instrument quantization ripple (< 0.08% RSD)
    const microRipple = t === 0 ? 0 : 3.5e-8 * Math.sin(0.073 * t + 0.4);
    currentA[i] = Number((cleanI + microRipple).toPrecision(8));
    potentialV[i] = 0.01;
  }

  const sigSeed = `ca-demo-v1:${fileName}:${timeGridS.length}:${CA_DEMO_DELTA_V_MV}:${CA_DEMO_R0_OHM}:${CA_DEMO_RSS_OHM}`;

  return {
    datasetId: deriveCaDatasetId({ fileName, sourcePath }),
    fileName,
    sourcePath,
    contentSignature: sha256Hex(sigSeed),
    sourceFormat: 'synthetic_demo',
    timeS: timeGridS,
    currentA,
    potentialV,
    stepOnsetTimeS: 0,
    rawTimeOffsetS: 0,
    detectedDeltaVMv: CA_DEMO_DELTA_V_MV,
    headerInitialCurrentA: null,
    headerSampleIntervalS: 0.5,
    defaultPairedResistances: {
      r0Ohm: CA_DEMO_R0_OHM,
      rssOhm: CA_DEMO_RSS_OHM,
      rb0Ohm: CA_DEMO_RB0_OHM,
      rbSsOhm: CA_DEMO_RBSS_OHM,
    },
    warnings: [],
  };
}
