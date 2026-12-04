import { describe, expect, it } from 'vitest';
import { fitArrheniusActivationEnergy } from './arrhenius';
import { computeDifferentialCapacityCurve, convertTimeSecondsToCcAxis } from './ccCapacity';
import type { CCCurve } from './types';

describe('Arrhenius activation energy regression', () => {
  it('recovers exact synthetic activation energy in both eV and kJ/mol', () => {
    const trueEaEv = 0.52;
    const kB = 8.617333262e-5;
    const tempsC = [0, 15, 25, 35, 45];
    const samples = tempsC.map((tC, i) => {
      const tK = tC + 273.15;
      // 1/R = A * exp(-Ea / (kB * T))
      const invR = 1e6 * Math.exp(-trueEaEv / (kB * tK));
      return {
        key: `sp-${i}`,
        label: `${tC}C`,
        temperatureC: tC,
        resistanceOhm: 1 / invR,
      };
    });

    const fit = fitArrheniusActivationEnergy(samples, 'standard');
    expect(fit).not.toBeNull();
    expect(fit!.rSquared).toBeCloseTo(1.0, 10);
    expect(fit!.activationEnergyEv).toBeCloseTo(trueEaEv, 6);
    expect(fit!.activationEnergyKjPerMol).toBeCloseTo(trueEaEv * 96.485332, 3);
    expect(fit!.uncertaintyEv).toBeCloseTo(0, 8);
  });
});

describe('CC specific capacity & dQ/dV analysis', () => {
  it('converts elapsed seconds to mAh and mAh/g and extracts plateau dQ/dV peak', () => {
    // 1.8 mA for 3600 s = 1.8 mAh; on 2.0 mg (0.002 g) = 900 mAh/g
    expect(convertTimeSecondsToCcAxis(3600, 'mAh', 1.8, null)).toBeCloseTo(1.8, 8);
    expect(convertTimeSecondsToCcAxis(3600, 'mAh_g', 1.8, 2.0)).toBeCloseTo(900, 8);

    // Synthetic discharge curve with a flat plateau around 2.50 V
    const total_time_s: number[] = [];
    const voltage_v: number[] = [];
    for (let i = 0; i <= 200; i += 1) {
      const frac = i / 200;
      total_time_s.push(i * 18); // 3600 s total
      // Steep drop -> flat plateau near 2.5 V -> steep drop
      const v = 3.1 - 0.6 * frac - 0.25 * Math.tanh((frac - 0.5) * 8);
      voltage_v.push(v);
    }

    const curve: CCCurve = {
      sample_id: 'CFx_01',
      mode: 'discharge',
      segments: [],
      total_time_s,
      segment_time_s: total_time_s,
      voltage_v,
      segment_index: total_time_s.map(() => 1),
      source_file: total_time_s.map(() => 'seg1.bin'),
    };

    const dqdv = computeDifferentialCapacityCurve(curve, 1.0, 2.0, 0.006);
    expect(dqdv).not.toBeNull();
    expect(dqdv!.voltageV.length).toBeGreaterThan(10);
    expect(dqdv!.dQdV.every((v) => v < 0)).toBe(true); // discharge dq/dV < 0
  });

  it('returns NaN when activeMassMg is missing for mAh_g (I8) and avoids rebound charge spikes in dQ/dV (B10)', () => {
    expect(Number.isNaN(convertTimeSecondsToCcAxis(3600, 'mAh_g', 1.8, null))).toBe(true);
    expect(Number.isNaN(convertTimeSecondsToCcAxis(3600, 'mAh_g', 1.8, 0))).toBe(true);

    // Constant slope -1.0 mAh/V (1.0 mA * 36 s / 3600 = 0.01 mAh per -0.01 V step => dQ/dV = -1.0 mAh/V):
    // Seg 1: 3.00 -> 2.70 V, then Seg 2 starts after OCV rebound at 2.76 V and discharges 2.76 -> 2.50 V
    const times: number[] = [];
    const volts: number[] = [];
    const segIdx: number[] = [];
    let t = 0;
    for (let i = 0; i <= 30; i += 1) {
      times.push(t);
      volts.push(3.0 - i * 0.01);
      segIdx.push(1);
      t += 36;
    }
    for (let j = 0; j <= 26; j += 1) {
      times.push(t);
      volts.push(2.76 - j * 0.01);
      segIdx.push(2);
      t += 36;
    }
    const reboundCurve: CCCurve = {
      sample_id: 'S01',
      mode: 'discharge',
      segments: [],
      total_time_s: times,
      segment_time_s: times,
      voltage_v: volts,
      segment_index: segIdx,
      source_file: segIdx.map((s) => `seg${s}.bin`),
    };
    const res = computeDifferentialCapacityCurve(reboundCurve, 1.0, null, 0.005);
    expect(res).not.toBeNull();
    // Every point recovers exact -1.0 mAh/V instead of a -7.0 mAh/V rebound-dumping spike!
    for (const val of res!.dQdV) {
      expect(val).toBeCloseTo(-1.0, 9);
    }
    // Strictly descending voltageV on discharge
    for (let k = 1; k < res!.voltageV.length; k += 1) {
      expect(res!.voltageV[k]).toBeLessThan(res!.voltageV[k - 1]);
    }
  });
});
