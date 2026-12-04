import {
  DEFAULT_CV_SUITE_CONFIG,
  type CvCycleData,
  type CvParsedCurve,
  type CvSuiteConfig,
} from '../../science/cv';
import { sha256Hex } from '../../science/hash';

export const DEMO_CV_SCAN_RATES_MV_S = [0.1, 0.2, 0.5, 1.0, 2.0] as const;

export interface CvHybridDemoBundle {
  curves: CvParsedCurve[];
  config: CvSuiteConfig;
  description: string;
}

function gaussian(x: number, mu: number, sigma: number): number {
  const z = (x - mu) / sigma;
  return Math.exp(-0.5 * z * z);
}

/**
 * Synthetic 5-scan-rate (`0.1, 0.2, 0.5, 1.0, 2.0 mV/s`) intercalation + surface
 * pseudocapacitive redox CV dataset (`T-Nb2O5 / LCO` hybrid host, 1.20–2.20 V vs Li/Li+).
 * Follows exact mixed kinetics `i(E, v) = k1(E)*v + k2(E)*sqrt(v)` with mild realistic
 * Nernstian peak separation (~72 mV) so b-value (~0.76), Dunn shaded `k1*v` loop,
 * and Randles–Ševčík `|i_p|` vs `v^(1/2)` are immediately inspectable.
 */
export function createCvHybridDemoDataset(): CvHybridDemoBundle {
  const eMin = 1.2;
  const eMax = 2.2;
  const stepV = 0.004;
  const activeMassMg = 2.4;
  const electrodeAreaCm2 = 1.13;

  const gridE: number[] = [];
  const nSteps = Math.round((eMax - eMin) / stepV);
  for (let s = 0; s <= nSteps; s += 1) {
    gridE.push(Number((eMin + s * stepV).toFixed(4)));
  }

  // Capacitive differential capacitance profile k1(E) [F = A*s/V]
  const evalK1Anodic = (e: number): number =>
    0.18 + 0.12 * gaussian(e, 1.74, 0.16) + 0.045 * gaussian(e, 1.52, 0.14);
  const evalK1Cathodic = (e: number): number =>
    -(0.18 + 0.115 * gaussian(e, 1.69, 0.16) + 0.042 * gaussian(e, 1.48, 0.14));

  // Semi-infinite intercalation profile k2(E) [A*s^(1/2)/V^(1/2)]
  const evalK2Anodic = (e: number): number =>
    0.0022 + 0.0145 * gaussian(e, 1.745, 0.072) + 0.0032 * gaussian(e, 1.88, 0.11);
  const evalK2Cathodic = (e: number): number =>
    -(0.0022 + 0.0138 * gaussian(e, 1.673, 0.074) + 0.003 * gaussian(e, 1.55, 0.11));

  const curves: CvParsedCurve[] = DEMO_CV_SCAN_RATES_MV_S.map((rateMvS) => {
    const vVs = rateMvS * 1e-3;
    const sqrtV = Math.sqrt(vVs);
    const cycles: CvCycleData[] = [];
    let tCursor = 0;

    for (const cycleNumber of [1, 2]) {
      // Cycle 1 has slight 3% formation offset; Cycle 2 is steady-state
      const formScale = cycleNumber === 1 ? 1.03 : 1.0;
      const anodicE: number[] = [];
      const anodicI: number[] = [];
      const anodicT: Array<number | null> = [];

      for (let idx = 0; idx < gridE.length; idx += 1) {
        const e = gridE[idx];
        if (idx > 0) tCursor += stepV / vVs;
        const iA = formScale * (evalK1Anodic(e) * vVs + evalK2Anodic(e) * sqrtV);
        anodicE.push(e);
        anodicI.push(iA);
        anodicT.push(Number(tCursor.toFixed(4)));
      }

      const cathodicE: number[] = [];
      const cathodicI: number[] = [];
      const cathodicT: Array<number | null> = [];

      for (let idx = gridE.length - 1; idx >= 0; idx -= 1) {
        const e = gridE[idx];
        if (idx < gridE.length - 1) tCursor += stepV / vVs;
        const iC = formScale * (evalK1Cathodic(e) * vVs + evalK2Cathodic(e) * sqrtV);
        cathodicE.push(e);
        cathodicI.push(iC);
        cathodicT.push(Number(tCursor.toFixed(4)));
      }

      cycles.push({
        cycleNumber,
        isComplete: true,
        potentialV: [...anodicE, ...cathodicE.slice(1)],
        currentA: [...anodicI, ...cathodicI.slice(1)],
        timeS: [...anodicT, ...cathodicT.slice(1)],
        anodic: {
          potentialV: anodicE,
          currentA: anodicI,
          timeS: anodicT,
        },
        cathodic: {
          potentialV: cathodicE,
          currentA: cathodicI,
          timeS: cathodicT,
        },
      });
    }

    const rateTag = String(rateMvS).replace('.', 'p');
    const fileName = `TNb2O5_Hybrid_CV_${rateTag}mVs.mpt`;
    const fileKeyHash = sha256Hex(fileName.toLowerCase()).slice(0, 16);
    const contentSignature = sha256Hex(`demo:cv:tnb2o5:v1:${rateMvS}`);

    return {
      curveId: `cv-${fileKeyHash}-0`,
      label: `T-Nb₂O₅ 混合电极 (${rateMvS} mV/s)`,
      fileName,
      sourcePath: fileName,
      contentSignature,
      sourceFormat: 'synthetic',
      nominalScanRateMvPerS: rateMvS,
      empiricalScanRateMvPerS: rateMvS,
      scanRateSource: 'header',
      detectedSignConvention: 'iupac_anodic_pos',
      normalizedToIupac: false,
      cycles,
      activeMassMg,
      electrodeAreaCm2,
      warnings: [],
    };
  });

  const config: CvSuiteConfig = {
    ...DEFAULT_CV_SUITE_CONFIG,
    referenceScanRateMvPerS: 1.0,
    electronCount: 1,
    electrodeAreaValue: electrodeAreaCm2,
    electrodeAreaUnit: 'cm2',
    concentrationValue: 0.022,
    concentrationUnit: 'mol_cm3',
    temperatureC: 25,
  };

  return {
    curves,
    config,
    description:
      'T-Nb₂O₅ 嵌入赝电容混合电极 5 扫速演示集 (0.1–2.0 mV/s, 1.20–2.20 V vs Li/Li⁺)',
  };
}
