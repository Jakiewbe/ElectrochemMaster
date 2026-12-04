import { describe, expect, it } from 'vitest';
import type { CvCycleData, CvParsedCurve } from '../../science/cv';
import { buildCombinedKineticsOriginPayload } from './kineticsOriginBuilder';
import { createEmptyKineticsState } from './kineticsState';

function makeSyntheticDunnCurves(): CvParsedCurve[] {
  // Construct 4 scan rates across 21 potential points where anodic peak has strong k1*v overshoot at v_ref = 2 mV/s
  const ratesMv = [1, 2, 5, 20];
  return ratesMv.map((vMv, idx) => {
    const vVs = vMv / 1000;
    const sqrtV = Math.sqrt(vVs);
    const potAn: number[] = [];
    const curAn: number[] = [];
    const tAn: number[] = [];
    for (let k = 0; k <= 20; k += 1) {
      const e = Number((3.0 + k * 0.05).toFixed(3));
      potAn.push(e);
      const isPeakZone = Math.abs(e - 3.5) <= 0.1;
      const iVal =
        vMv === 20 && isPeakZone
          ? 0.08
          : 0.0005 * vVs + 0.002 * sqrtV * (1 + Math.exp(-(((e - 3.5) / 0.15) ** 2)));
      curAn.push(iVal);
      tAn.push(k);
    }
    const potCa = [...potAn].reverse();
    const curCa = [...curAn].reverse().map((v) => -v);
    const tCa = potCa.map((_, j) => 20 + j);
    const cyc: CvCycleData = {
      cycleNumber: 1,
      isComplete: true,
      potentialV: [...potAn, ...potCa.slice(1)],
      currentA: [...curAn, ...curCa.slice(1)],
      timeS: [...tAn, ...tCa.slice(1)],
      anodic: { potentialV: potAn, currentA: curAn, timeS: tAn },
      cathodic: { potentialV: potCa, currentA: curCa, timeS: tCa },
    };
    return {
      curveId: `dunn-c-${idx}`,
      fileName: `scan_${vMv}mVs.csv`,
      contentSignature: `sig-${idx}`,
      sourceFormat: 'synthetic',
      nominalScanRateMvPerS: vMv,
      empiricalScanRateMvPerS: vMv,
      scanRateSource: 'header',
      detectedSignConvention: 'iupac_anodic_pos',
      cycles: [cyc],
      activeMassMg: null,
      warnings: [],
    };
  });
}

describe('kineticsOriginBuilder Dunn regression vs bounded envelope parity (B14)', () => {
  it('exports both clamped i_cap_env_ma and unclamped OLS i_cap_reg_ma, i_diff_reg_ma, k1, and sqrt(1000)-scaled k2', () => {
    const state = createEmptyKineticsState();
    state.cvCurves = makeSyntheticDunnCurves();
    state.cvConfig = {
      ...state.cvConfig,
      referenceScanRateMvPerS: 2,
      gridStepMv: 100,
      vertexMarginV: 0.05,
    };

    const payload = buildCombinedKineticsOriginPayload({
      state,
      stylePreset: 'acs_modern',
      eisSpectra: [],
      eisFitsByKey: {},
      eisSettingsByKey: {},
      eisDirtyByKey: {},
    });
    expect(payload).not.toBeNull();
    const cv = payload!.cv as Record<string, unknown>;
    const dunn = cv.dunn as {
      reference_scan_rate_mv_s: number;
      anodic: {
        potential_v: number[];
        total_current_ma: number[];
        i_cap_env_ma: number[];
        i_cap_reg_ma: number[];
        i_diff_reg_ma: number[];
        k1: number[];
        k2: number[];
      };
    };

    const vRef = dunn.reference_scan_rate_mv_s;
    expect(vRef).toBe(2);
    const sqrtVRef = Math.sqrt(vRef);
    expect(dunn.anodic.potential_v.length).toBeGreaterThan(2);

    let sawOvershoot = false;
    for (let i = 0; i < dunn.anodic.potential_v.length; i += 1) {
      const iTot = dunn.anodic.total_current_ma[i];
      const iEnv = dunn.anodic.i_cap_env_ma[i];
      const iReg = dunn.anodic.i_cap_reg_ma[i];
      const iDiff = dunn.anodic.i_diff_reg_ma[i];
      const k1 = dunn.anodic.k1[i];
      const k2 = dunn.anodic.k2[i];

      // Exact unit identity in mA & mV/s: k1 * v_ref == i_cap_reg_ma, k2 * sqrt(v_ref) == i_diff_reg_ma
      expect(k1 * vRef).toBeCloseTo(iReg, 10);
      expect(k2 * sqrtVRef).toBeCloseTo(iDiff, 10);
      expect(iEnv).toBeLessThanOrEqual(Math.max(0, iTot) + 1e-12);

      if (iReg > iTot + 1e-6) {
        sawOvershoot = true;
        expect(iEnv).toBeCloseTo(iTot, 10);
        expect(Math.abs(k2)).toBeGreaterThan(0); // Never zeroed out by envelope clamping!
      }
    }
    expect(sawOvershoot).toBe(true);
  });
});
