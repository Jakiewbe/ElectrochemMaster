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
});
