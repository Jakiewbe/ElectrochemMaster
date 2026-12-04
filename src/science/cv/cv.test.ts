import { describe, expect, it } from 'vitest';
import {
  CELSIUS_TO_KELVIN_OFFSET,
  FARADAY_C_PER_MOL,
  GAS_CONSTANT_J_PER_MOL_K,
} from '../eisDerived';
import {
  DUNN_CONTRIBUTION_LABEL,
  RANDLES_SEVCIK_COEFF,
  REVERSIBLE_DELTA_EP_FACTOR,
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
    normalizedToIupac: params.normalizedToIupac ?? false,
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

        const iCapC0 = Math.abs(trueK1C) * refRateVs;
        const iCapC1 = Math.abs(k1Cathodic(nextE)) * refRateVs;
        const iTotC0 = iCapC0 + Math.abs(trueK2C) * Math.sqrt(refRateVs);
        const iTotC1 = iCapC1 + Math.abs(k2Cathodic(nextE)) * Math.sqrt(refRateVs);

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

  it('recovers exact Randles–Ševčík D_true = 2.5e-10 cm^2/s at both 25 °C and 60 °C (< 1e-10 rel error) and computes dynamic reversibleDeltaEpMv(T, n)', () => {
    const dTrueCm2S = 2.5e-10;
    const dTrueM2S = dTrueCm2S * 1e-4;
    const areaCm2 = 1.13;
    const areaM2 = areaCm2 * 1e-4;
    const concMolCm3 = 0.024;
    const concMolM3 = concMolCm3 * 1e6;
    const ratesMvS = [0.1, 0.2, 0.5, 1.0, 2.0];

    for (const [tempC, n] of [
      [25, 1],
      [60, 1],
      [25, 2],
    ] as const) {
      const tempK = tempC + CELSIUS_TO_KELVIN_OFFSET;
      const slopeTrue =
        RANDLES_SEVCIK_COEFF *
        n *
        FARADAY_C_PER_MOL *
        areaM2 *
        concMolM3 *
        Math.sqrt((n * FARADAY_C_PER_MOL * dTrueM2S) / (GAS_CONSTANT_J_PER_MOL_K * tempK));

      const expectedRevDeltaEpMv =
        ((REVERSIBLE_DELTA_EP_FACTOR * GAS_CONSTANT_J_PER_MOL_K * tempK) /
          (n * FARADAY_C_PER_MOL)) *
        1000;
      const halfSplitV = Number(((expectedRevDeltaEpMv * 1e-3) / 2).toFixed(3));
      const epa = Number((1.5 + halfSplitV).toFixed(3));
      const epc = Number((1.5 - halfSplitV).toFixed(3));

      const curves = ratesMvS.map((r, idx) =>
        buildSyntheticLoopCurve({
          id: `rs-${tempC}-${n}-${idx}`,
          scanRateMvPerS: r,
          stepV: 0.002,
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

      expect(out.randlesSevcik.reversibleDeltaEpMv).toBeCloseTo(expectedRevDeltaEpMv, 10);
      expect(out.randlesSevcik.qcStatus).toBe('pass');
      const dAnodic = out.randlesSevcik.anodic.dCvCm2PerS as number;
      const dCathodic = out.randlesSevcik.cathodic.dCvCm2PerS as number;
      expect(Math.abs(dAnodic - dTrueCm2S) / dTrueCm2S).toBeLessThan(1e-10);
      expect(Math.abs(dCathodic - dTrueCm2S) / dTrueCm2S).toBeLessThan(1e-10);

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
    curves2.push(
      buildSyntheticLoopCurve({
        id: 'two-dup',
        scanRateMvPerS: 0.505, // within 2% tolerance -> treated as same scan-rate tier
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

    const shiftedCurves = rates.map((r, i) => {
      const shift = i * 0.06;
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

  it('regression #1: preserves +4 A anodic / -5 A cathodic IUPAC peaks despite positive reverse background, supports per-curve signConventionOverride, and ignores mismatched contentSignature overrides', () => {
    const highBgCurve = buildSyntheticLoopCurve({
      id: 'iupac-high-rev-bg',
      scanRateMvPerS: 1.0,
      eMin: 1.0,
      eMax: 2.0,
      stepV: 0.005,
      // Forward sweep has +4 A oxidation peak at 1.55 V over a modest 0.2 A baseline
      anodicFn: (e) => 0.2 + 3.8 * Math.exp(-(((e - 1.55) / 0.05) ** 2)),
      // Reverse sweep sits at +3.0 A positive background over most of the window, dipping to -5.0 A at 1.45 V
      cathodicFn: (e) => 3.0 - 8.0 * Math.exp(-(((e - 1.45) / 0.04) ** 2)),
    });

    const singleRes = analyzeCvSuite({
      curves: [highBgCurve],
      config: { baselineMode: 'raw_zero' },
    });
    expect(singleRes.curves[0].effectiveSignConvention).toBe('iupac_anodic_pos');
    expect(singleRes.curves[0].epaV).toBeCloseTo(1.55, 3);
    expect(singleRes.curves[0].ipaA).toBeCloseTo(4.0, 6);
    expect(singleRes.curves[0].epcV).toBeCloseTo(1.45, 3);
    expect(singleRes.curves[0].ipcA).toBeCloseTo(-5.0, 6);

    // Mixed queue: 2 IUPAC curves + 1 unannotated polarographic curve corrected per-row, plus stale override ignored
    const rates = [0.2, 0.5, 2.0];
    const mixedCurves = rates.map((r, idx) => {
      const sign = idx === 1 ? -1 : 1; // curve #1 is raw polarographic without header tag
      return buildSyntheticLoopCurve({
        id: `mix-pol-${idx}`,
        scanRateMvPerS: r,
        anodicFn: (e, vVs) => sign * 0.4 * Math.sqrt(vVs) * Math.exp(-(((e - 1.54) / 0.06) ** 2)),
        cathodicFn: (e, vVs) => -sign * 0.4 * Math.sqrt(vVs) * Math.exp(-(((e - 1.46) / 0.06) ** 2)),
      });
    });

    const mixedRes = analyzeCvSuite({
      curves: mixedCurves,
      scanRateOverrides: {
        [mixedCurves[1].curveId]: {
          contentSignature: mixedCurves[1].contentSignature,
          signConventionOverride: 'polarographic_cathodic_pos',
        },
        [mixedCurves[0].curveId]: {
          contentSignature: 'stale-mismatched-signature',
          scanRateMvPerS: '999',
          customCycleNumber: 9,
          excluded: true,
          signConventionOverride: 'polarographic_cathodic_pos',
        },
      },
    });

    expect(mixedRes.curves[0].includedInFit).toBe(true);
    expect(mixedRes.curves[0].effectiveScanRateMvPerS).toBeCloseTo(0.2, 8);
    expect(mixedRes.curves[0].effectiveSignConvention).toBe('iupac_anodic_pos');
    expect(mixedRes.curves[1].effectiveSignConvention).toBe('polarographic_cathodic_pos');
    expect(mixedRes.bValue.anodic.bValue).toBeCloseTo(0.5, 10);
    expect(mixedRes.bValue.cathodic.bValue).toBeCloseTo(0.5, 10);
  });

  it('regression #2: rejects ill-conditioned Dunn deconvolution on near-coincident scan rates (1.0000, 1.0002, 1.0004 mV/s) and narrow spans (< 0.30 decades)', () => {
    const nearCoincidentRates = [1.0, 1.0002, 1.0004];
    const perturbs = [1.0, 1.00015, 1.0003];
    const illCurves = nearCoincidentRates.map((r, idx) =>
      buildSyntheticLoopCurve({
        id: `near-${idx}`,
        scanRateMvPerS: r,
        anodicFn: (e, vVs) => perturbs[idx] * 0.05 * Math.sqrt(vVs) * (1 + Math.exp(-(((e - 1.52) / 0.08) ** 2))),
        cathodicFn: (e, vVs) => -perturbs[idx] * 0.05 * Math.sqrt(vVs) * (1 + Math.exp(-(((e - 1.48) / 0.08) ** 2))),
      }),
    );

    const illRes = analyzeCvSuite({ curves: illCurves });
    expect(illRes.distinctScanRates).toBe(1);
    expect(illRes.dunn.qcStatus).toBe('rejected');
    expect(illRes.dunn.gridPoints).toEqual([]);
    expect(illRes.dunn.boundedEnvelopeCapPct).toBeNull();
    expect(illRes.dunn.rawAlgebraicCapPct).toBeNull();

    // 3 distinct tiers > 2% apart (1.0, 1.2, 1.5 mV/s), decadeSpan = log10(1.5) ≈ 0.176 < 0.30 -> rejected
    const narrowRejectedCurves = [1.0, 1.2, 1.5].map((r, idx) =>
      buildSyntheticLoopCurve({
        id: `span-tiny-${idx}`,
        scanRateMvPerS: r,
        anodicFn: (e, vVs) => 0.05 * Math.sqrt(vVs) * Math.exp(-(((e - 1.52) / 0.08) ** 2)),
        cathodicFn: (e, vVs) => -0.05 * Math.sqrt(vVs) * Math.exp(-(((e - 1.48) / 0.08) ** 2)),
      }),
    );
    const narrowRejectedRes = analyzeCvSuite({ curves: narrowRejectedCurves });
    expect(narrowRejectedRes.distinctScanRates).toBe(3);
    expect(narrowRejectedRes.dunn.qcStatus).toBe('rejected');
    expect(narrowRejectedRes.dunn.qcCodes).toContain('insufficient_scan_rate_span');
    expect(narrowRejectedRes.dunn.gridPoints).toEqual([]);
    expect(narrowRejectedRes.dunn.boundedEnvelopeCapPct).toBeNull();
    expect(narrowRejectedRes.bValue.qcStatus).toBe('rejected');
    expect(narrowRejectedRes.randlesSevcik.qcStatus).toBe('rejected');

    // 0.30 <= decadeSpan < 0.60 (1.0, 1.6, 2.5 mV/s, log10(2.5) ≈ 0.398) -> downgraded to review
    const reviewSpanCurves = [1.0, 1.6, 2.5].map((r, idx) =>
      buildSyntheticLoopCurve({
        id: `span-mid-${idx}`,
        scanRateMvPerS: r,
        anodicFn: (e, vVs) => 0.05 * Math.sqrt(vVs) * Math.exp(-(((e - 1.52) / 0.08) ** 2)),
        cathodicFn: (e, vVs) => -0.05 * Math.sqrt(vVs) * Math.exp(-(((e - 1.48) / 0.08) ** 2)),
      }),
    );
    const reviewSpanRes = analyzeCvSuite({ curves: reviewSpanCurves });
    expect(reviewSpanRes.dunn.qcStatus).toBe('review');
    expect(reviewSpanRes.dunn.qcCodes).toContain('narrow_scan_rate_span');
  });

  it('regression #3: rejects b-value and Randles–Ševčík D_CV on peakless ideal EDLC rectangular box CVs while preserving Dunn 100% capacitive loop analysis', () => {
    const cDlFarad = 0.25;
    const boxCurves = [1, 2, 5].map((r, idx) =>
      buildSyntheticLoopCurve({
        id: `edlc-box-${idx}`,
        scanRateMvPerS: r,
        eMin: 0.0,
        eMax: 1.0,
        stepV: 0.005,
        anodicFn: (_e, vVs) => cDlFarad * vVs,
        cathodicFn: (_e, vVs) => -cDlFarad * vVs,
      }),
    );

    const res = analyzeCvSuite({
      curves: boxCurves,
      config: {
        baselineMode: 'raw_zero',
        electronCount: 1,
        electrodeAreaValue: 1.0,
        electrodeAreaUnit: 'cm2',
        concentrationValue: 0.02,
        concentrationUnit: 'mol_cm3',
        temperatureC: 25,
      },
    });

    for (const entry of res.curves) {
      expect(entry.anodicPeak?.isBoundaryFallback).toBe(true);
      expect(entry.cathodicPeak?.isBoundaryFallback).toBe(true);
      expect(entry.epaV).toBeNull();
      expect(entry.ipaA).toBeNull();
      expect(entry.epcV).toBeNull();
      expect(entry.ipcA).toBeNull();
      expect(entry.deltaEpMv).toBeNull();
      expect(entry.warnings.some((w) => w.includes('no_prominent_interior_anodic_peak'))).toBe(
        true,
      );
      expect(entry.warnings.some((w) => w.includes('no_prominent_interior_cathodic_peak'))).toBe(
        true,
      );
    }

    expect(res.bValue.qcStatus).toBe('rejected');
    expect(res.bValue.anodic.bValue).toBeNull();
    expect(res.bValue.cathodic.bValue).toBeNull();
    expect(res.randlesSevcik.qcStatus).toBe('rejected');
    expect(res.randlesSevcik.anodic.dCvCm2PerS).toBeNull();
    expect(res.randlesSevcik.anodic.dCvM2PerS).toBeNull();
    expect(res.randlesSevcik.cathodic.dCvCm2PerS).toBeNull();
    expect(res.randlesSevcik.meanDCvCm2PerS).toBeNull();

    // Dunn integral deconvolution operates on whole-potential grids and remains valid (~100% capacitive)
    expect(res.dunn.qcStatus).toBe('pass');
    expect(res.dunn.boundedEnvelopeCapPct).toBeCloseTo(100, 8);
  });

  it('regression #4 (B5): detects 1% small Gaussian redox peaks on high flat or sloping backgrounds under linear_prepeak while still rejecting monotonic/RC box CVs', () => {
    const v0Vs = 0.001; // 1.0 mV/s reference
    const rates = [0.5, 1.0, 2.0, 5.0];

    // Case A: 1.00 A flat background + 0.01 A (1%) Gaussian peak at 0.400 V (anodic) and 0.340 V (cathodic)
    const flatBgSmallPeakCurves = rates.map((r, idx) =>
      buildSyntheticLoopCurve({
        id: `b5-flat-${idx}`,
        scanRateMvPerS: r,
        eMin: 0.0,
        eMax: 0.8,
        stepV: 0.004,
        anodicFn: (e, vVs) =>
          1.0 + 0.01 * Math.sqrt(vVs / v0Vs) * Math.exp(-(((e - 0.4) / 0.028) ** 2)),
        cathodicFn: (e, vVs) =>
          -1.0 - 0.01 * Math.sqrt(vVs / v0Vs) * Math.exp(-(((e - 0.34) / 0.028) ** 2)),
      }),
    );

    const flatRes = analyzeCvSuite({
      curves: flatBgSmallPeakCurves,
      config: { baselineMode: 'linear_prepeak' },
    });
    expect(flatRes.curves[1].epaV).toBeCloseTo(0.4, 6);
    expect(flatRes.curves[1].epcV).toBeCloseTo(0.34, 6);
    expect(flatRes.curves[1].ipaA).toBeCloseTo(0.01, 6);
    expect(flatRes.curves[1].ipcA).toBeCloseTo(-0.01, 6);
    expect(flatRes.bValue.anodic.bValue).toBeCloseTo(0.5, 4);
    expect(flatRes.bValue.cathodic.bValue).toBeCloseTo(0.5, 4);

    // Case B: Medium linear sloping background (where raw dI/dE=0 shifts to ~0.420 V / ~0.380 V) recovers exact 0.400 V / 0.400 V (0 mV bias) under linear_prepeak
    const slopedSmallPeakCurves = rates.map((r, idx) =>
      buildSyntheticLoopCurve({
        id: `b5-sloped-${idx}`,
        scanRateMvPerS: r,
        eMin: 0.0,
        eMax: 0.8,
        stepV: 0.002,
        anodicFn: (e, vVs) =>
          1.0 + 0.12 * e + 0.01 * Math.sqrt(vVs / v0Vs) * Math.exp(-(((e - 0.4) / 0.028) ** 2)),
        cathodicFn: (e, vVs) =>
          -(1.0 + 0.12 * (0.8 - e)) -
          0.01 * Math.sqrt(vVs / v0Vs) * Math.exp(-(((e - 0.4) / 0.028) ** 2)),
      }),
    );

    const slopedRes = analyzeCvSuite({
      curves: slopedSmallPeakCurves,
      config: { baselineMode: 'linear_prepeak' },
    });
    expect(slopedRes.curves[1].epaV).toBeCloseTo(0.4, 3);
    expect(slopedRes.curves[1].epcV).toBeCloseTo(0.4, 3);
    expect(Math.abs(slopedRes.curves[1].deltaEpMv ?? 999)).toBeLessThan(1.0);
    expect(slopedRes.bValue.anodic.bValue).toBeCloseTo(0.5, 2);
    expect(slopedRes.bValue.cathodic.bValue).toBeCloseTo(0.5, 2);

    // Case C: Monotonic pure capacitor i = ±v C(E) (including monotonic variable C(E)) & surface pseudocapacitor (b=1) must NEVER pass D_CV
    for (const [tag, fn] of [
      ['tilted-box', (e: number, vVs: number) => (0.25 + 0.15 * e) * vVs],
      ['rc-concave', (e: number, vVs: number) => 0.3 * vVs * (1 - Math.exp(-e / 0.15))],
      ['exp-convex', (e: number, vVs: number) => 0.1 * vVs * (Math.exp(e / 0.35) - 1)],
      [
        'monotonic-var-c',
        (e: number, vVs: number) =>
          vVs * (1.0 + 0.55 * e + 0.012 * Math.exp(-(((e - 0.5) / 0.032) ** 2))),
      ],
    ] as const) {
      const noPeakCurves = [1, 2, 5].map((r, idx) =>
        buildSyntheticLoopCurve({
          id: `${tag}-${idx}`,
          scanRateMvPerS: r,
          eMin: 0.0,
          eMax: 1.0,
          stepV: 0.005,
          anodicFn: fn,
          cathodicFn: (e, vVs) => -fn(1.0 - e, vVs),
        }),
      );
      const rej = analyzeCvSuite({
        curves: noPeakCurves,
        config: {
          baselineMode: 'linear_prepeak',
          electronCount: 1,
          electrodeAreaValue: 1.0,
          concentrationValue: 0.02,
          temperatureC: 25,
        },
      });
      expect(rej.curves[0].epaV).toBeNull();
      expect(rej.curves[0].ipaA).toBeNull();
      expect(rej.bValue.qcStatus).toBe('rejected');
      expect(rej.randlesSevcik.qcStatus).toBe('rejected');
      expect(rej.randlesSevcik.meanDCvCm2PerS).toBeNull();
    }

    // Even a non-monotonic surface pseudocapacitive hump i = ±v C(E) (b = 1.000) must reject Randles–Ševčík D_CV
    const pseudoCapCurves = [1, 2, 5].map((r, idx) =>
      buildSyntheticLoopCurve({
        id: `pseudocap-${idx}`,
        scanRateMvPerS: r,
        eMin: 0.0,
        eMax: 0.8,
        stepV: 0.004,
        anodicFn: (e, vVs) => vVs * (0.2 + 0.8 * Math.exp(-(((e - 0.4) / 0.06) ** 2))),
        cathodicFn: (e, vVs) => -vVs * (0.2 + 0.8 * Math.exp(-(((e - 0.4) / 0.06) ** 2))),
      }),
    );
    const pseudoRes = analyzeCvSuite({
      curves: pseudoCapCurves,
      config: {
        baselineMode: 'linear_prepeak',
        electronCount: 1,
        electrodeAreaValue: 1.0,
        concentrationValue: 0.02,
        temperatureC: 25,
      },
    });
    expect(pseudoRes.bValue.anodic.bValue).toBeCloseTo(1.0, 3);
    expect(pseudoRes.randlesSevcik.qcStatus).toBe('rejected');
    expect(pseudoRes.randlesSevcik.meanDCvCm2PerS).toBeNull();
  });
});
