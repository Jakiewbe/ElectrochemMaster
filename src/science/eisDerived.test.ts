import { describe, expect, it } from 'vitest';
import {
  areaToSquareMeters,
  celsiusToKelvin,
  computeComplexCapacitanceSpectrum,
  computeIonicConductivity,
  computeWarburgDiffusion,
  concentrationToMolPerM3,
  conductivitySmToMsCm,
  diffusivityM2sToCm2s,
  estimateHfRealInterceptOhm,
  extractBranchEffectiveCapacitance,
  extractModelBranchesFromFit,
  FARADAY_C_PER_MOL,
  GAS_CONSTANT_J_PER_MOL_K,
  lengthToCm,
  lengthToMeters,
} from './eisDerived';

describe('eisDerived pure electrochemical physics oracles', () => {
  it('converts experimental units to SI and electrochemical convention units accurately', () => {
    expect(lengthToMeters(500, 'um')).toBeCloseTo(5e-4, 15);
    expect(lengthToCm(1.2, 'mm')).toBeCloseTo(0.12, 15);
    expect(areaToSquareMeters(1.13, 'cm2')).toBeCloseTo(1.13e-4, 15);
    expect(concentrationToMolPerM3(1.0, 'mol_L')).toBeCloseTo(1000, 12);
    expect(concentrationToMolPerM3(0.02, 'mol_cm3')).toBeCloseTo(2e4, 10);
    expect(celsiusToKelvin(25)).toBeCloseTo(298.15, 12);
    expect(diffusivityM2sToCm2s(1e-14)).toBeCloseTo(1e-10, 22);
    expect(conductivitySmToMsCm(0.1)).toBeCloseTo(1.0, 15);
  });

  describe('computeComplexCapacitanceSpectrum', () => {
    it('returns C_real(w) = C and C_imag(w) = 0 for a pure ideal capacitor Z = 1 / (j*w*C)', () => {
      const cTrueF = 2.5e-5;
      const freqs = [0.01, 0.1, 1, 10, 100, 1000, 10000];
      const zReal = freqs.map(() => 0);
      const zImag = freqs.map((f) => -1 / (2 * Math.PI * f * cTrueF));

      const res = computeComplexCapacitanceSpectrum({
        freqHz: freqs,
        zRealOhm: zReal,
        zImagOhm: zImag,
        mode: 'raw_cell',
        areaCm2: 2.0,
        massG: 0.005,
      });

      expect(res.points).toHaveLength(freqs.length);
      expect(res.f0Hz).toBeNull();
      expect(res.tau0S).toBeNull();
      expect(res.peakStatus).toBe('none');

      for (const pt of res.points) {
        expect(Math.abs(pt.cRealF - cTrueF) / cTrueF).toBeLessThan(1e-14);
        expect(Math.abs(pt.cImagF)).toBeLessThan(1e-24);
        expect(pt.cRealUfPerCm2).toBeCloseTo((cTrueF * 1e6) / 2.0, 10);
        expect(pt.cRealMfPerG).toBeCloseTo((cTrueF * 1e3) / 0.005, 10);
      }
    });

    it('locates C_imag(w) relaxation peak exactly at w0 = 1 / (Rs * C) for series RC', () => {
      const rsOhm = 20;
      const cTrueF = 5.0e-5; // tau0 = Rs * C = 1.0e-3 s => w0 = 1000 rad/s
      const tauTrueS = rsOhm * cTrueF;
      const omega0True = 1 / tauTrueS;
      const f0TrueHz = omega0True / (2 * Math.PI);

      // Symmetric log-spaced grid around f0TrueHz
      const freqs: number[] = [];
      for (let k = -20; k <= 20; k += 1) {
        freqs.push(f0TrueHz * Math.pow(10, k * 0.1));
      }
      const zReal = freqs.map(() => rsOhm);
      const zImag = freqs.map((f) => -1 / (2 * Math.PI * f * cTrueF));

      const rawRes = computeComplexCapacitanceSpectrum({
        freqHz: freqs,
        zRealOhm: zReal,
        zImagOhm: zImag,
        mode: 'raw_cell',
      });

      expect(rawRes.peakStatus).toBe('resolved');
      expect(rawRes.omega0RadPerS).not.toBeNull();
      expect(rawRes.f0Hz).not.toBeNull();
      expect(rawRes.tau0S).not.toBeNull();
      expect(Math.abs((rawRes.omega0RadPerS as number) - omega0True) / omega0True).toBeLessThan(
        1e-13,
      );
      expect(Math.abs((rawRes.tau0S as number) - tauTrueS) / tauTrueS).toBeLessThan(1e-13);
      expect(Math.abs((rawRes.cImagPeakF as number) - 0.5 * cTrueF) / (0.5 * cTrueF)).toBeLessThan(
        1e-13,
      );

      // Interfacial subtraction of Rs and series L recovers pure interfacial capacitance
      const indH = 1.5e-6;
      const zImagWithL = freqs.map(
        (f) => 2 * Math.PI * f * indH - 1 / (2 * Math.PI * f * cTrueF),
      );
      const subRes = computeComplexCapacitanceSpectrum({
        freqHz: [0, -5, ...freqs],
        zRealOhm: [rsOhm, rsOhm, ...zReal],
        zImagOhm: [0, 0, ...zImagWithL],
        mode: 'interfacial_sub_rs_l',
        subtractedRsOhm: rsOhm,
        subtractedInductanceH: indH,
      });

      expect(subRes.skippedPointsCount).toBe(2);
      expect(subRes.appliedSubtractedRsOhm).toBe(rsOhm);
      expect(subRes.appliedSubtractedInductanceH).toBe(indH);
      for (const pt of subRes.points) {
        expect(Math.abs(pt.cRealF - cTrueF) / cTrueF).toBeLessThan(1e-11);
        expect(Math.abs(pt.cImagF)).toBeLessThan(1e-18);
      }
    });
  });

  describe('extractBranchEffectiveCapacitance', () => {
    it('verifies C_HM === C_Brug === Q when alpha = 1 and returns cBrugF = null when Rs <= 0', () => {
      const qVal = 1.25e-5;
      const ideal = extractBranchEffectiveCapacitance({
        rsEffOhm: 8.5,
        rpOhm: 120,
        qValue: qVal,
        alpha: 1,
        areaCm2: 1.25,
      });
      expect(ideal.cHsuMansfeldF).toBe(qVal);
      expect(ideal.cBrugF).toBe(qVal);
      expect(ideal.cHsuMansfeldUfPerCm2).toBeCloseTo(10, 12);
      expect(ideal.cBrugUfPerCm2).toBeCloseTo(10, 12);
      expect(ideal.brugUnavailableReason).toBeNull();
      expect(ideal.qcStatus).toBe('pass');

      const missingRs = extractBranchEffectiveCapacitance({
        rsEffOhm: 0,
        rpOhm: 120,
        qValue: 3.0e-5,
        alpha: 0.82,
      });
      expect(missingRs.cHsuMansfeldF).not.toBeNull();
      expect(missingRs.cBrugF).toBeNull();
      expect(missingRs.tauBrugS).toBeNull();
      expect(missingRs.brugUnavailableReason).toBe('missing_series_resistance');
      expect(missingRs.qcStatus).toBe('review');

      const strongDisp = extractBranchEffectiveCapacitance({
        rsEffOhm: 5,
        rpOhm: 80,
        qValue: 1e-4,
        alpha: 0.58,
      });
      expect(strongDisp.strongDispersionWarning).toBe(true);
      expect(strongDisp.qcStatus).toBe('review');
    });

    it('extracts SEI and charge-transfer branches from double-arc fit parameters and sums custom parallel conductances', () => {
      const branches = extractModelBranchesFromFit(
        'zview_double_rq_qrwo',
        {
          Rs: 4.0,
          Q1: 2e-5,
          n1: 0.9,
          Rsei: 16.0,
          Q2: 5e-4,
          n2: 0.85,
          Rct: 60.0,
        },
        2.0,
      );
      expect(branches).toHaveLength(2);
      expect(branches[0].branchId).toBe('sei');
      expect(branches[0].rsEffOhm).toBe(4.0);
      expect(branches[1].branchId).toBe('ct');
      expect(branches[1].rsEffOhm).toBe(20.0);

      // custom:Rs-parallel(R1,R2,Q1) with R1=R2=100 => R_eq = 50 Ohm, and associative variants match identically!
      const assocParams = { R0: 10, L1: 1.5e-6, R1: 100, R2: 100, Q1_T: 1e-4, Q1_P: 0.8 };
      const bFlat = extractModelBranchesFromFit('custom:R0+L1+parallel(R1,R2,Q1)', assocParams, 1.0);
      const bGrpS = extractModelBranchesFromFit('custom:(R0+L1)+parallel(R1,R2,Q1)', assocParams, 1.0);
      const bGrpP = extractModelBranchesFromFit('custom:R0+L1+((R1||R2)||Q1)', assocParams, 1.0);
      expect(bFlat).toHaveLength(1);
      expect(bGrpS).toEqual(bFlat);
      expect(bGrpP).toEqual(bFlat);
      expect(bFlat[0].rpOhm).toBeCloseTo(50, 12);
      expect(bFlat[0].rsEffOhm).toBeCloseTo(10, 12);
      const expectedCHm = Math.pow(1e-4 * Math.pow(50, 0.2), 1 / 0.8);
      expect(bFlat[0].cHsuMansfeldF).toBeCloseTo(expectedCHm, 15);

      // Transmissive Warburg DC limit: custom:R0+parallel(Q1,R1+Ws1) with R1=10, Ws1_R=90 => Rp = 100 Ohm!
      const wsBranch = extractModelBranchesFromFit(
        'custom:R0+parallel(Q1,R1+Ws1)',
        { R0: 10, Q1_T: 1e-4, Q1_P: 0.8, R1: 10, Ws1_R: 90, Ws1_T: 1, Ws1_P: 0.5 },
        1.0,
      );
      expect(wsBranch).toHaveLength(1);
      expect(wsBranch[0].rpOhm).toBeCloseTo(100, 12);
      expect(wsBranch[0].rsEffOhm).toBeCloseTo(10, 12);

      // Standard blocking Randles: custom:R0+parallel(Q1,R1+Wo1) with R1=42, Wo1_R=35 => Rp = 42 Ohm (matches zview_segmented_rq_rwo)!
      const woBranch = extractModelBranchesFromFit(
        'custom:R0+parallel(Q1,R1+Wo1)',
        { R0: 5, Q1_T: 1.5e-5, Q1_P: 0.88, R1: 42, Wo1_R: 35, Wo1_T: 2.5, Wo1_P: 0.5 },
        1.0,
      );
      expect(woBranch).toHaveLength(1);
      expect(woBranch[0].rpOhm).toBeCloseTo(42, 12);
    });
  });

  describe('computeWarburgDiffusion', () => {
    it('recovers known D = 1.0e-10 cm^2/s within < 1e-12 relative error and verifies 2*pi factor', () => {
      const dTrueCm2PerS = 1.0e-10;
      const dTrueM2PerS = dTrueCm2PerS * 1e-4; // 1.0e-14 m^2/s
      const areaCm2 = 1.13;
      const areaM2 = areaToSquareMeters(areaCm2, 'cm2');
      const tempK = 298.15;
      const concMolM3 = 1200; // 1.2 mol/L
      const nElectrons = 1;
      const rOffsetOhm = 45.0;

      // Exact Nernstian Warburg coefficient: sigma_W = R*T / (sqrt(2) * A * n^2 * F^2 * c * sqrt(D_m2s))
      const absDeDc =
        (GAS_CONSTANT_J_PER_MOL_K * tempK) / (nElectrons * FARADAY_C_PER_MOL * concMolM3);
      const sigmaTrue =
        absDeDc /
        (Math.SQRT2 * nElectrons * FARADAY_C_PER_MOL * areaM2 * Math.sqrt(dTrueM2PerS));

      const freqs = [0.01, 0.015, 0.022, 0.033, 0.05, 0.075, 0.1];
      const zReal = freqs.map((f) => rOffsetOhm + sigmaTrue / Math.sqrt(2 * Math.PI * f));
      const zImag = freqs.map((f) => -sigmaTrue / Math.sqrt(2 * Math.PI * f));

      const idealRes = computeWarburgDiffusion({
        freqHz: freqs,
        zRealOhm: zReal,
        zImagOhm: zImag,
        mode: 'ideal_dilute',
        areaM2,
        electronCount: nElectrons,
        temperatureK: tempK,
        concentrationMolPerM3: concMolM3,
      });

      expect(idealRes.qcStatus).toBe('pass');
      expect(idealRes.approximation).toBe('ideal_nernstian');
      expect(idealRes.slopeRatio).toBeCloseTo(1.0, 13);
      expect(idealRes.meanPhaseDeviationDeg).toBeLessThan(1e-12);
      expect(idealRes.diffusivityCm2PerS).not.toBeNull();

      const relErrIdeal =
        Math.abs((idealRes.diffusivityCm2PerS as number) - dTrueCm2PerS) / dTrueCm2PerS;
      expect(relErrIdeal).toBeLessThan(1e-12);

      const thermoRes = computeWarburgDiffusion({
        freqHz: freqs,
        zRealOhm: zReal,
        zImagOhm: zImag,
        mode: 'thermodynamic_slope',
        areaCm2,
        electronCount: nElectrons,
        absDeDcVm3PerMol: absDeDc,
      });
      expect(thermoRes.qcStatus).toBe('pass');
      expect(thermoRes.approximation).toBe('general_host_thermodynamic');
      const relErrThermo =
        Math.abs((thermoRes.diffusivityCm2PerS as number) - dTrueCm2PerS) / dTrueCm2PerS;
      expect(relErrThermo).toBeLessThan(1e-12);
    });

    it('rejects blocking capacitive low-frequency tail while preserving regression evidence', () => {
      // R_s + (R_ct || C_dl) + 1 / (j * w * C_blk) at low frequencies
      const rs = 5;
      const rct = 40;
      const cdl = 2e-5;
      const cBlk = 5e-3;
      const freqs = [0.01, 0.02, 0.04, 0.08, 0.16, 0.32];
      const zReal: number[] = [];
      const zImag: number[] = [];
      for (const f of freqs) {
        const w = 2 * Math.PI * f;
        const denom = 1 + (w * rct * cdl) ** 2;
        zReal.push(rs + rct / denom);
        zImag.push((-w * rct * rct * cdl) / denom - 1 / (w * cBlk));
      }

      const res = computeWarburgDiffusion({
        freqHz: freqs,
        zRealOhm: zReal,
        zImagOhm: zImag,
        mode: 'ideal_dilute',
        areaCm2: 1.0,
        electronCount: 1,
        temperatureK: 298.15,
        concentrationMolPerM3: 1000,
      });

      expect(res.qcStatus).toBe('rejected');
      expect(res.qcCodes).toContain('blocking_capacitive_tail');
      expect(res.diffusivityCm2PerS).toBeNull();
      expect(res.diffusivityM2PerS).toBeNull();
      // Preserves slope evidence & fitted line points
      expect(res.sigmaImagOhmS05).not.toBeNull();
      expect(res.points).toHaveLength(freqs.length);
      expect(res.points[0].fittedNegZImagOhm).not.toBeNull();
    });

    it('withholds diffusivity cleanly when area or concentration is missing', () => {
      const freqs = [0.01, 0.02, 0.04, 0.08, 0.16];
      const zReal = freqs.map((f) => 10 + 25 / Math.sqrt(2 * Math.PI * f));
      const zImag = freqs.map((f) => -25 / Math.sqrt(2 * Math.PI * f));

      const res = computeWarburgDiffusion({
        freqHz: freqs,
        zRealOhm: zReal,
        zImagOhm: zImag,
        mode: 'ideal_dilute',
        areaCm2: null,
        electronCount: 1,
        temperatureK: 298.15,
        concentrationMolPerM3: null,
      });

      expect(res.qcStatus).toBe('review');
      expect(res.qcCodes).toContain('missing_electrode_area');
      expect(res.qcCodes).toContain('missing_concentration');
      expect(res.sigmaRealOhmS05).toBeCloseTo(25, 10);
      expect(res.diffusivityCm2PerS).toBeNull();
    });

    it('rejects pure constant-real capacitor, semicircle overlap (<0.4), and <4 point windows', () => {
      const pureCap = computeWarburgDiffusion({
        freqHz: [0.01, 0.02, 0.05, 0.1, 0.2],
        zRealOhm: [5, 5, 5, 5, 5],
        zImagOhm: [-500, -250, -100, -50, -25],
        areaCm2: 1.0,
        electronCount: 1,
        temperatureK: 298.15,
        concentrationMolPerM3: 1000,
      });
      expect(pureCap.qcStatus).toBe('rejected');
      expect(pureCap.qcCodes).toContain('non_positive_real_slope');
      expect(pureCap.qcCodes).toContain('blocking_capacitive_tail');
      expect(pureCap.diffusivityCm2PerS).toBeNull();

      const overlap = computeWarburgDiffusion({
        freqHz: [0.01, 0.02, 0.04, 0.08, 0.16],
        zRealOhm: [0.01, 0.02, 0.04, 0.08, 0.16].map((f) => 10 + 40 / Math.sqrt(2 * Math.PI * f)),
        zImagOhm: [0.01, 0.02, 0.04, 0.08, 0.16].map((f) => -8 / Math.sqrt(2 * Math.PI * f)),
        areaCm2: 1.0,
        electronCount: 1,
        temperatureK: 298.15,
        concentrationMolPerM3: 1000,
      });
      expect(overlap.qcStatus).toBe('rejected');
      expect(overlap.qcCodes).toContain('semicircle_overlap_tail');
      expect(overlap.diffusivityCm2PerS).toBeNull();

      const tooFew = computeWarburgDiffusion({
        freqHz: [0.01, 0.02, 0.05],
        zRealOhm: [30, 24, 18],
        zImagOhm: [-20, -14, -8],
        areaCm2: 1.0,
        electronCount: 1,
        temperatureK: 298.15,
        concentrationMolPerM3: 1000,
      });
      expect(tooFew.qcStatus).toBe('rejected');
      expect(tooFew.qcCodes).toContain('insufficient_points');
      expect(tooFew.diffusivityCm2PerS).toBeNull();

      // Codex regression: pure double-RC without any diffusion element (R1=20, C1=1e-3, R2=100, C2=5e-3)
      // both on narrow [0.318..0.414 Hz] window and wider [0.05..0.5 Hz] window must be rejected!
      const evalDoubleRc = (freqs: number[]) => {
        const zr: number[] = [];
        const zi: number[] = [];
        for (const f of freqs) {
          const w = 2 * Math.PI * f;
          const d1 = 1 + (w * 20 * 1e-3) ** 2;
          const d2 = 1 + (w * 100 * 5e-3) ** 2;
          zr.push(20 / d1 + 100 / d2);
          zi.push((-w * 400 * 1e-3) / d1 + (-w * 10000 * 5e-3) / d2);
        }
        return computeWarburgDiffusion({
          freqHz: freqs, zRealOhm: zr, zImagOhm: zi,
          areaCm2: 1.0, electronCount: 1, temperatureK: 298.15, concentrationMolPerM3: 1000,
        });
      };
      const narrowDoubleRc = evalDoubleRc([0.318, 0.348, 0.38, 0.414]);
      expect(narrowDoubleRc.qcStatus).toBe('rejected');
      expect(narrowDoubleRc.qcCodes).toContain('insufficient_frequency_span');
      expect(narrowDoubleRc.diffusivityCm2PerS).toBeNull();

      const wideDoubleRc = evalDoubleRc([0.05, 0.08, 0.13, 0.21, 0.34, 0.5]);
      expect(wideDoubleRc.qcStatus).toBe('rejected');
      expect(wideDoubleRc.diffusivityCm2PerS).toBeNull();

      // Codex regression: blocking Rs + (R||C) + C on 4 points [0.10..0.28 Hz] must be rejected!
      const blkFreqs = [0.10, 0.14, 0.20, 0.28];
      const blkZr = blkFreqs.map((f) => {
        const w = 2 * Math.PI * f;
        return 5 + 100 / (1 + (w * 100 * 1e-2) ** 2);
      });
      const blkZi = blkFreqs.map((f) => {
        const w = 2 * Math.PI * f;
        return (-w * 10000 * 1e-2) / (1 + (w * 100 * 1e-2) ** 2) - 1 / (w * 2e-2);
      });
      const blkShort = computeWarburgDiffusion({
        freqHz: blkFreqs, zRealOhm: blkZr, zImagOhm: blkZi,
        areaCm2: 1.0, electronCount: 1, temperatureK: 298.15, concentrationMolPerM3: 1000,
      });
      expect(blkShort.qcStatus).toBe('rejected');
      expect(blkShort.diffusivityCm2PerS).toBeNull();

      // Round 1.2 Codex counterexamples on f_i = 0.05 * 3.2^(i/3) Hz (i=0..3, >0.5 decades):
      // 1) 5 + (20 || 0.03F) + (100 || 0.1F) and 2) 5 + (100 || 0.03F) + 0.1F must BOTH be rejected with null diffusivity!
      const f4 = [0, 1, 2, 3].map((i) => 0.05 * Math.pow(3.2, i / 3));
      const rc2Res = computeWarburgDiffusion({
        freqHz: f4,
        zRealOhm: f4.map((f) => { const w = 2 * Math.PI * f; return 5 + 20 / (1 + (w * 0.6) ** 2) + 100 / (1 + (w * 10) ** 2); }),
        zImagOhm: f4.map((f) => { const w = 2 * Math.PI * f; return (-20 * w * 0.6) / (1 + (w * 0.6) ** 2) - (100 * w * 10) / (1 + (w * 10) ** 2); }),
        areaCm2: 1.0, electronCount: 1, temperatureK: 298.15, concentrationMolPerM3: 1000,
      });
      expect(rc2Res.qcStatus).toBe('rejected');
      expect(rc2Res.diffusivityCm2PerS).toBeNull();
      expect(rc2Res.diffusivityM2PerS).toBeNull();

      const rcBlkRes = computeWarburgDiffusion({
        freqHz: f4,
        zRealOhm: f4.map((f) => { const w = 2 * Math.PI * f; return 5 + 100 / (1 + (w * 3) ** 2); }),
        zImagOhm: f4.map((f) => { const w = 2 * Math.PI * f; return (-100 * w * 3) / (1 + (w * 3) ** 2) - 1 / (w * 0.1); }),
        areaCm2: 1.0, electronCount: 1, temperatureK: 298.15, concentrationMolPerM3: 1000,
      });
      expect(rcBlkRes.qcStatus).toBe('rejected');
      expect(rcBlkRes.diffusivityCm2PerS).toBeNull();
      expect(rcBlkRes.diffusivityM2PerS).toBeNull();
    });
  });

  describe('computeIonicConductivity & estimateHfRealInterceptOhm', () => {
    it('computes ionic conductivity for pellet and cell-constant geometries and flags stale fits', () => {
      const pellet = computeIonicConductivity({
        rbOhm: 50,
        rbSource: 'fit_Rs',
        isFitDirty: false,
        geometry: { mode: 'pellet_area_thickness', thicknessCm: 0.1, areaCm2: 1.0 },
      });
      expect(pellet.cellConstantCmInv).toBeCloseTo(0.1, 12);
      expect(pellet.sigmaSPerM).toBeCloseTo(0.2, 12);
      expect(pellet.sigmaMsPerCm).toBeCloseTo(2.0, 12);
      expect(pellet.stale).toBe(false);
      expect(pellet.qcStatus).toBe('pass');

      const dirtyCell = computeIonicConductivity({
        rbOhm: 50,
        rbSource: 'fit_Rs',
        isFitDirty: true,
        geometry: { mode: 'cell_constant', cellConstantCmInv: 0.1 },
      });
      expect(dirtyCell.sigmaMsPerCm).toBeCloseTo(2.0, 12);
      expect(dirtyCell.stale).toBe(true);
      expect(dirtyCell.qcStatus).toBe('review');
      expect(dirtyCell.qcCode).toBe('fit_dirty_stale');

      const hfIntercept = estimateHfRealInterceptOhm(
        [1e5, 5e4, 1e4],
        [4.2, 4.0, 4.8],
        [0.4, -0.4, -1.5],
      );
      expect(hfIntercept).toBeCloseTo(4.1, 12);
    });

    it('ignores low-frequency inductive loops when HF starts capacitive (B9) and supports Faradaic TLM R_ct & AST bounds (B11)', () => {
      // Capacitive at 100 kHz (R_b ~ 2.1 Ohm, Z'' < 0) with a low-frequency inductive loop at 0.1 Hz (Z' = 150 Ohm, Z'' = +5 Ohm)
      const lfLoopIntercept = estimateHfRealInterceptOhm(
        [1e5, 1e3, 10, 0.1],
        [2.1, 18.0, 95.0, 150.0],
        [-0.2, -25.0, -8.0, 5.0],
      );
      expect(lfLoopIntercept).toBeCloseTo(2.1, 12);

      // Faradaic TLM (`R_ct` + `Q_dl` + `n_dl`) extracts valid C_eff & Brug C_eff
      const tlmBranches = extractModelBranchesFromFit(
        'zview_tlm_faradaic',
        { Rs: 3.0, R_ion: 15.0, R_ct: 40.0, Q_dl: 2e-4, n_dl: 0.9 },
        1.0,
      );
      expect(tlmBranches).toHaveLength(1);
      expect(tlmBranches[0].cHsuMansfeldF).toBeGreaterThan(1e-5);
      expect(tlmBranches[0].cBrugF).toBeGreaterThan(1e-5);

      // Deeply nested custom AST (> 32 levels) rejects cleanly without stack overflow
      const deepKey = `custom:${'('.repeat(40)}R0${')'.repeat(40)}`;
      expect(extractModelBranchesFromFit(deepKey, { R0: 5.0 })).toEqual([]);
    });
  });
});
