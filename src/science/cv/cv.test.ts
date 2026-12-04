import { describe, expect, it } from 'vitest';
import {
  CELSIUS_TO_KELVIN_OFFSET,
  FARADAY_C_PER_MOL,
  GAS_CONSTANT_J_PER_MOL_K,
} from '../eisDerived';
import {
  DUNN_CONTRIBUTION_LABEL,
  RANDLES_SEVCIK_COEFF,
  analyzeCvSuite,
  studentT975,
  type CvParsedCurve,
} from './index';

function buildSyntheticLoopCurve(params: {
  id: string;
  scanRateMvPerS: number;
  eMin?: number;
  eMax?: number;
  stepV?: number;
  anodicFn: (e: number, vVs: number) => number;
  cathodicFn: (e: number, vVs: number) => number;
  detectedSignConvention?: 'iupac_anodic_pos' | 'polarographic_cathodic_pos';
  normalizedToIupac?: boolean;
}): CvParsedCurve {
  const eMin = params.eMin ?? 1.0;
  const eMax = params.eMax ?? 2.0;
  const stepV = params.stepV ?? 0.005;
  const vVs = params.scanRateMvPerS * 1e-3;

  const n = Math.round((eMax - eMin) / stepV);
  const anodicE: number[] = [];
  const anodicI: number[] = [];
  const anodicT: Array<number | null> = [];
  let t = 0;

  for (let k = 0; k <= n; k += 1) {
    const e = Number((eMin + k * stepV).toFixed(6));
    if (k > 0) t += stepV / vVs;
    anodicE.push(e);
    anodicI.push(params.anodicFn(e, vVs));
    anodicT.push(t);
  }

  const cathodicE: number[] = [];
  const cathodicI: number[] = [];
  const cathodicT: Array<number | null> = [];
  for (let k = n; k >= 0; k -= 1) {
    const e = Number((eMin + k * stepV).toFixed(6));
    if (k < n) t += stepV / vVs;
    cathodicE.push(e);
    cathodicI.push(params.cathodicFn(e, vVs));
    cathodicT.push(t);
  }

  return {
    curveId: params.id,
    fileName: `${params.id}.csv`,
    contentSignature: `sig-${params.id}`,
    nominalScanRateMvPerS: params.scanRateMvPerS,
    empiricalScanRateMvPerS: params.scanRateMvPerS,
    scanRateSource: 'header',
    detectedSignConvention: params.detectedSignConvention ?? 'iupac_anodic_pos',
    normalizedToIupac: params.normalizedToIupac ?? true,
    cycles: [
      {
        cycleNumber: 1,
        isComplete: true,
        potentialV: [...anodicE, ...cathodicE.slice(1)],
        currentA: [...anodicI, ...cathodicI.slice(1)],
        timeS: [...anodicT, ...cathodicT.slice(1)],
        anodic: { potentialV: anodicE, currentA: anodicI, timeS: anodicT },
        cathodic: { potentialV: cathodicE, currentA: cathodicI, timeS: cathodicT },
      },
    ],
    activeMassMg: 2.0,
    warnings: [],
  };
}

describe('CV physics engine analytic oracles & QC guards', () => {
  it('recovers exact mixed i(E, v) = k1(E)*v + k2(E)*sqrt(v) parameters and capacitive charge fraction (< 1e-10 rel error)', () => {
    const ratesMvS = [0.1, 0.2, 0.5, 1.0, 2.0];
    const k1Anodic = (e: number) => 0.12 + 0.08 * Math.exp(-(((e - 1.52) / 0.14) ** 2));
    const k2Anodic = (e: number) => 0.002 + 0.009 * Math.exp(-(((e - 1.54) / 0.08) ** 2));
    const k1Cathodic = (e: number) => -(0.11 + 0.075 * Math.exp(-(((e - 1.48) / 0.14) ** 2)));
    const k2Cathodic = (e: number) => -(0.0018 + 0.0085 * Math.exp(-(((e - 1.46) / 0.08) ** 2)));

    const curves = ratesMvS.map((r, i) =>
      buildSyntheticLoopCurve({
        id: `mixed-${i}`,
        scanRateMvPerS: r,
        eMin: 1.0,
        eMax: 2.0,
        stepV: 0.005,
        anodicFn: (e, vVs) => k1Anodic(e) * vVs + k2Anodic(e) * Math.sqrt(vVs),
        cathodicFn: (e, vVs) => k1Cathodic(e) * vVs + k2Cathodic(e) * Math.sqrt(vVs),
      }),
    );

    const refRateMvS = 1.0;
    const refRateVs = refRateMvS * 1e-3;
    const res = analyzeCvSuite({
      curves,
      config: {
        gridStepMv: 5,
        vertexMarginV: 0.02,
        referenceScanRateMvPerS: refRateMvS,
      },
    });

    expect(res.dunn.label).toBe(DUNN_CONTRIBUTION_LABEL);
    expect(res.dunn.qcStatus).toBe('pass');
    expect(res.dunn.overshootGridFraction).toBe(0);
    expect(res.dunn.medianR2).not.toBeNull();
    expect(Math.abs((res.dunn.medianR2 as number) - 1)).toBeLessThan(1e-12);
    expect(res.dunn.gridPoints.length).toBeGreaterThan(150);

    // Check every grid point k1(E) and k2(E) recovery to < 1e-10 relative error
    let analyticTotQ = 0;
    let analyticCapQ = 0;
    for (let g = 0; g < res.dunn.gridPoints.length; g += 1) {
      const pt = res.dunn.gridPoints[g];
      const trueK1A = k1Anodic(pt.potentialV);
      const trueK2A = k2Anodic(pt.potentialV);
      const trueK1C = k1Cathodic(pt.potentialV);
      const trueK2C = k2Cathodic(pt.potentialV);

      expect(Math.abs(pt.k1AnodicF - trueK1A) / Math.abs(trueK1A)).toBeLessThan(1e-10);
      expect(Math.abs(pt.k2AnodicAmpSqrtSPerSqrtV - trueK2A) / Math.abs(trueK2A)).toBeLessThan(
        1e-10,
      );
      expect(Math.abs(pt.k1CathodicF - trueK1C) / Math.abs(trueK1C)).toBeLessThan(1e-10);
      expect(Math.abs(pt.k2CathodicAmpSqrtSPerSqrtV - trueK2C) / Math.abs(trueK2C)).toBeLessThan(
        1e-10,
      );

      if (g < res.dunn.gridPoints.length - 1) {
        const nextE = res.dunn.gridPoints[g + 1].potentialV;
        const dt = Math.abs(nextE - pt.potentialV) / refRateVs;
        const iCapA0 = trueK1A * refRateVs;
        const iCapA1 = k1Anodic(nextE) * refRateVs;
        const iTotA0 = iCapA0 + trueK2A * Math.sqrt(refRateVs);
        const iTotA1 = iCapA1 + k2Anodic(nextE) * Math.sqrt(refRateVs);

        const iCapC0 = -trueK1C * refRateVs;
        const iCapC1 = -k1Cathodic(nextE) * refRateVs;
        const iTotC0 = iCapC0 + -trueK2C * Math.sqrt(refRateVs);
        const iTotC1 = iCapC1 + -k2Cathodic(nextE) * Math.sqrt(refRateVs);

        analyticCapQ += 0.5 * (iCapA0 + iCapA1 + iCapC0 + iCapC1) * dt;
        analyticTotQ += 0.5 * (iTotA0 + iTotA1 + iTotC0 + iTotC1) * dt;
      }
    }

    const expectedCapPct = (analyticCapQ / analyticTotQ) * 100;
    expect(res.dunn.rawAlgebraicCapPct).not.toBeNull();
    expect(res.dunn.boundedEnvelopeCapPct).not.toBeNull();
    expect(
      Math.abs((res.dunn.rawAlgebraicCapPct as number) - expectedCapPct) / expectedCapPct,
    ).toBeLessThan(1e-10);
    expect(
      Math.abs((res.dunn.boundedEnvelopeCapPct as number) - expectedCapPct) / expectedCapPct,
    ).toBeLessThan(1e-10);
  });

  it('recovers exact b = 1.0000 for pure surface-capacitive v^1 and b = 0.5000 for pure semi-infinite diffusion v^0.5', () => {
    const ratesMvS = [0.1, 0.2, 0.5, 1.0, 2.0];
    const shapeA = (e: number) => 0.05 + 0.25 * Math.exp(-(((e - 1.55) / 0.09) ** 2));
    const shapeC = (e: number) => -(0.05 + 0.24 * Math.exp(-(((e - 1.45) / 0.09) ** 2)));

    const capCurves = ratesMvS.map((r, i) =>
      buildSyntheticLoopCurve({
        id: `cap-${i}`,
        scanRateMvPerS: r,
        anodicFn: (e, vVs) => shapeA(e) * vVs,
        cathodicFn: (e, vVs) => shapeC(e) * vVs,
      }),
    );
    const capRes = analyzeCvSuite({ curves: capCurves });
    expect(Math.abs((capRes.bValue.anodic.bValue as number) - 1.0)).toBeLessThan(1e-12);
    expect(Math.abs((capRes.bValue.cathodic.bValue as number) - 1.0)).toBeLessThan(1e-12);
    expect(Math.abs((capRes.dunn.boundedEnvelopeCapPct as number) - 100)).toBeLessThan(1e-10);

    const diffCurves = ratesMvS.map((r, i) =>
      buildSyntheticLoopCurve({
        id: `diff-${i}`,
        scanRateMvPerS: r,
        anodicFn: (e, vVs) => 0.01 * shapeA(e) * Math.sqrt(vVs),
        cathodicFn: (e, vVs) => 0.01 * shapeC(e) * Math.sqrt(vVs),
      }),
    );
    const diffRes = analyzeCvSuite({ curves: diffCurves });
    expect(Math.abs((diffRes.bValue.anodic.bValue as number) - 0.5)).toBeLessThan(1e-12);
    expect(Math.abs((diffRes.bValue.cathodic.bValue as number) - 0.5)).toBeLessThan(1e-12);
    expect(Math.abs(diffRes.dunn.boundedEnvelopeCapPct as number)).toBeLessThan(1e-10);
  });

  it('uses exact Student-t 95% critical values for N = 3 (dof = 1, t = 12.7062) vs N = 5 (dof = 3, t = 3.1824)', () => {
    expect(studentT975(1)).toBeCloseTo(12.7062047364, 8);
    expect(studentT975(2)).toBeCloseTo(4.3026527299, 8);
    expect(studentT975(3)).toBeCloseTo(3.1824463053, 8);
    expect(studentT975(4)).toBeCloseTo(2.7764451052, 8);

    const shape = (e: number) => Math.exp(-(((e - 1.5) / 0.08) ** 2));
    const perturbs5 = [1.02, 0.97, 1.03, 0.98, 1.01];
    const rates5 = [0.1, 0.2, 0.5, 1.0, 2.0];

    const curves5 = rates5.map((r, idx) =>
      buildSyntheticLoopCurve({
        id: `t5-${idx}`,
        scanRateMvPerS: r,
        anodicFn: (e, vVs) => perturbs5[idx] * 0.02 * shape(e) * vVs ** 0.75,
        cathodicFn: (e, vVs) => -perturbs5[idx] * 0.02 * shape(e) * vVs ** 0.75,
      }),
    );

    const res3 = analyzeCvSuite({ curves: curves5.slice(0, 3) });
    const res5 = analyzeCvSuite({ curves: curves5 });

    expect(res3.bValue.anodic.dof).toBe(1);
    expect(res3.bValue.anodic.tCritical975).toBeCloseTo(12.7062047364, 8);
    expect(
      (res3.bValue.anodic.ci95HalfWidth as number) / (res3.bValue.anodic.slopeSe as number),
    ).toBeCloseTo(12.7062047364, 8);

    expect(res5.bValue.anodic.dof).toBe(3);
    expect(res5.bValue.anodic.tCritical975).toBeCloseTo(3.1824463053, 8);
    expect(
      (res5.bValue.anodic.ci95HalfWidth as number) / (res5.bValue.anodic.slopeSe as number),
    ).toBeCloseTo(3.1824463053, 8);
  });

  it('recovers exact Randles–Ševčík D_true = 2.5e-10 cm^2/s at both 25 °C and 60 °C (< 1e-10 rel error) and withholds when A or c is missing', () => {
    const dTrueCm2S = 2.5e-10;
    const dTrueM2S = dTrueCm2S * 1e-4;
    const n = 1;
    const areaCm2 = 1.13;
    const areaM2 = areaCm2 * 1e-4;
    const concMolCm3 = 0.024;
    const concMolM3 = concMolCm3 * 1e6;
    const ratesMvS = [0.1, 0.2, 0.5, 1.0, 2.0];

    for (const tempC of [25, 60]) {
      const tempK = tempC + CELSIUS_TO_KELVIN_OFFSET;
      const slopeTrue =
        RANDLES_SEVCIK_COEFF *
        n *
        FARADAY_C_PER_MOL *
        areaM2 *
        concMolM3 *
        Math.sqrt((n * FARADAY_C_PER_MOL * dTrueM2S) / (GAS_CONSTANT_J_PER_MOL_K * tempK));

      // Place reversible redox peaks on exact grid nodes (ΔE_p = 56 mV) so discrete peak == true analytical peak
      const epa = 1.528;
      const epc = 1.472;

      const curves = ratesMvS.map((r, idx) =>
        buildSyntheticLoopCurve({
          id: `rs-${tempC}-${idx}`,
          scanRateMvPerS: r,
          stepV: 0.004,
          anodicFn: (e, vVs) =>
            slopeTrue * Math.sqrt(vVs) * Math.exp(-(((e - epa) / 0.06) ** 2)),
          cathodicFn: (e, vVs) =>
            -slopeTrue * Math.sqrt(vVs) * Math.exp(-(((e - epc) / 0.06) ** 2)),
        }),
      );

      const out = analyzeCvSuite({
        curves,
        config: {
          electronCount: n,
          electrodeAreaValue: areaCm2,
          electrodeAreaUnit: 'cm2',
          concentrationValue: concMolCm3,
          concentrationUnit: 'mol_cm3',
          temperatureC: tempC,
        },
      });

      expect(out.randlesSevcik.qcStatus).toBe('pass');
      const dAnodic = out.randlesSevcik.anodic.dCvCm2PerS as number;
      const dCathodic = out.randlesSevcik.cathodic.dCvCm2PerS as number;
      expect(Math.abs(dAnodic - dTrueCm2S) / dTrueCm2S).toBeLessThan(1e-10);
      expect(Math.abs(dCathodic - dTrueCm2S) / dTrueCm2S).toBeLessThan(1e-10);

      // Missing area & concentration must preserve slope S while withholding D_CV
      const withheld = analyzeCvSuite({
        curves,
        config: {
          electronCount: n,
          electrodeAreaValue: null,
          concentrationValue: null,
          temperatureC: tempC,
        },
      });
      expect(withheld.randlesSevcik.anodic.slopeAmpPerSqrtVs).toBeCloseTo(slopeTrue, 10);
      expect(withheld.randlesSevcik.anodic.dCvM2PerS).toBeNull();
      expect(withheld.randlesSevcik.anodic.dCvCm2PerS).toBeNull();
      expect(withheld.randlesSevcik.qcCodes).toContain('missing_electrode_area');
      expect(withheld.randlesSevcik.qcCodes).toContain('missing_concentration');
    }
  });

  it('rejects b-value, Dunn, and Randles–Ševčík when fewer than 3 distinct scan rates are provided', () => {
    const curves2 = [0.2, 0.5].map((r, i) =>
      buildSyntheticLoopCurve({
        id: `two-${i}`,
        scanRateMvPerS: r,
        anodicFn: (e, vVs) => 0.1 * vVs * Math.exp(-(((e - 1.5) / 0.1) ** 2)),
        cathodicFn: (e, vVs) => -0.1 * vVs * Math.exp(-(((e - 1.45) / 0.1) ** 2)),
      }),
    );
    // Add duplicate scan rate 0.5 mV/s so curve count is 3 but distinctScanRates is still 2
    curves2.push(
      buildSyntheticLoopCurve({
        id: 'two-dup',
        scanRateMvPerS: 0.5,
        anodicFn: (e, vVs) => 0.1 * vVs * Math.exp(-(((e - 1.5) / 0.1) ** 2)),
        cathodicFn: (e, vVs) => -0.1 * vVs * Math.exp(-(((e - 1.45) / 0.1) ** 2)),
      }),
    );

    const res = analyzeCvSuite({ curves: curves2 });
    expect(res.distinctScanRates).toBe(2);
    expect(res.bValue.anodic.bValue).toBeNull();
    expect(res.bValue.qcStatus).toBe('rejected');
    expect(res.dunn.gridPoints).toEqual([]);
    expect(res.dunn.qcStatus).toBe('rejected');
    expect(res.randlesSevcik.anodic.dCvCm2PerS).toBeNull();
    expect(res.randlesSevcik.qcStatus).toBe('rejected');
  });

  it('audits linear_prepeak baseline extraction and flags review when pre-onset has < 4 points or severe peak shift occurs', () => {
    const rates = [0.1, 0.5, 2.0];
    // Peak right next to lower vertex so pre-onset has < 4 points
    const starvedCurves = rates.map((r, i) =>
      buildSyntheticLoopCurve({
        id: `starved-${i}`,
        scanRateMvPerS: r,
        eMin: 1.0,
        eMax: 1.6,
        stepV: 0.02,
        anodicFn: (e, vVs) => 0.05 * Math.sqrt(vVs) * Math.exp(-(((e - 1.04) / 0.04) ** 2)),
        cathodicFn: (e, vVs) => -0.05 * Math.sqrt(vVs) * Math.exp(-(((e - 1.56) / 0.04) ** 2)),
      }),
    );
    const starvedRes = analyzeCvSuite({
      curves: starvedCurves,
      config: { baselineMode: 'linear_prepeak', vertexExcludeMv: 15 },
    });
    expect(starvedRes.curves[0].anodicPeak?.baselineFallbackReason).toContain(
      'pre_onset_points_insufficient',
    );
    expect(starvedRes.curves[0].qcStatus).toBe('review');

    // Large ohmic peak shift (> 80 mV across scan rates) triggers review on both b-value and Dunn
    const shiftedCurves = rates.map((r, i) => {
      const shift = i * 0.06; // 0, 60 mV, 120 mV -> ΔEp shift = 240 mV
      return buildSyntheticLoopCurve({
        id: `shift-${i}`,
        scanRateMvPerS: r,
        anodicFn: (e, vVs) => 0.04 * Math.sqrt(vVs) * Math.exp(-(((e - (1.52 + shift)) / 0.06) ** 2)),
        cathodicFn: (e, vVs) =>
          -0.04 * Math.sqrt(vVs) * Math.exp(-(((e - (1.48 - shift)) / 0.06) ** 2)),
      });
    });
    const shiftRes = analyzeCvSuite({ curves: shiftedCurves });
    expect(shiftRes.bValue.qcStatus).toBe('review');
    expect(shiftRes.bValue.qcCodes).toContain('peak_shift_distortion');
    expect(shiftRes.dunn.qcStatus).toBe('review');
  });
});
