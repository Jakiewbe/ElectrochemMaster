import { describe, expect, it } from 'vitest';
import {
  fitArrheniusActivationEnergy,
  fitConductivityArrhenius,
  type ConductivityArrheniusSample,
} from './arrhenius';

const GAS_CONSTANT_J_PER_MOL_K = 8.314462618;

describe('arrhenius activation energy & ionic conductivity Arrhenius oracles', () => {
  it('preserves backward-compatible fitArrheniusActivationEnergy signature and results', () => {
    const eaTrueJPerMol = 42_000;
    const tempsC = [-10, 5, 25, 45, 60];
    const samples = tempsC.map((tC, i) => {
      const tK = tC + 273.15;
      const rOhm = 0.002 * Math.exp(eaTrueJPerMol / (GAS_CONSTANT_J_PER_MOL_K * tK));
      return { key: `sp_${i}`, label: `${tC}C`, temperatureC: tC, resistanceOhm: rOhm };
    });

    const stdRes = fitArrheniusActivationEnergy(samples, 'standard');
    expect(stdRes).not.toBeNull();
    expect(stdRes!.activationEnergyKjPerMol).toBeCloseTo(42.0, 10);
    expect(stdRes!.rSquared).toBeCloseTo(1.0, 12);
    expect(stdRes!.uncertaintyKjPerMol).not.toBeNull();
    expect(stdRes!.uncertaintyKjPerMol!).toBeLessThan(1e-12);
  });

  it('scales sigma accurately with geometry (L, A) while keeping activation energy E_a invariant', () => {
    const eaTrueJPerMol = 31_500; // 31.5 kJ/mol
    const tempsC = [-20, 0, 20, 40, 60];

    // Intrinsic conductivity sigma(T) = sigma0 * exp(-Ea / (R*T)) [S/cm]
    const sigma0 = 8.0; // S/cm
    // Fixed measured resistance R_b(T) on pellet #1 (L1 = 0.12 cm, A1 = 1.50 cm^2 => K1 = 0.08 cm^-1)
    const k1 = 0.12 / 1.5;
    const rbByTemp = tempsC.map((tC) => {
      const tK = tC + 273.15;
      const sigma = sigma0 * Math.exp(-eaTrueJPerMol / (GAS_CONSTANT_J_PER_MOL_K * tK));
      return k1 / sigma;
    });

    const baseSamples: ConductivityArrheniusSample[] = tempsC.map((tC, idx) => ({
      key: `s_${idx}`,
      label: `${tC}C`,
      temperatureC: tC,
      rbOhm: rbByTemp[idx],
      rbSource: 'fit_Rs',
      geometry: { mode: 'pellet_area_thickness', thicknessCm: 0.12, areaCm2: 1.5 },
      isDirty: false,
    }));

    // Scale thickness by 3x and area by 0.5x => cell constant K scales by 6x => sigma scales by 6x
    const scaledSamples: ConductivityArrheniusSample[] = baseSamples.map((s) => ({
      ...s,
      geometry: { mode: 'pellet_area_thickness', thicknessCm: 0.36, areaCm2: 0.75 },
    }));

    const resBase = fitConductivityArrhenius(baseSamples, { form: 'ln_sigma' });
    const resScaled = fitConductivityArrhenius(scaledSamples, { form: 'ln_sigma' });

    expect(resBase).not.toBeNull();
    expect(resScaled).not.toBeNull();
    expect(resBase!.diagnosticEligible).toBe(true);
    expect(resBase!.rSquared).toBeCloseTo(1.0, 12);

    // Every point's conductivity scales by exact factor 6, while Ea slope is invariant
    for (let i = 0; i < resBase!.points.length; i += 1) {
      expect(resScaled!.points[i].sigmaMsPerCm / resBase!.points[i].sigmaMsPerCm).toBeCloseTo(
        6.0,
        12,
      );
      expect(resScaled!.points[i].sigmaSPerM / resBase!.points[i].sigmaSPerM).toBeCloseTo(6.0, 12);
    }
    expect(resBase!.activationEnergyKjPerMol).toBeCloseTo(31.5, 11);
    expect(
      Math.abs(resScaled!.activationEnergyKjPerMol - resBase!.activationEnergyKjPerMol),
    ).toBeLessThan(1e-12);
    expect(resScaled!.intercept - resBase!.intercept).toBeCloseTo(Math.log(6), 12);
  });

  it('recovers exact Nernst-Einstein hopping activation energy in ln(sigma * T) mode', () => {
    const eaTrueJPerMol = 28_000;
    const tempsC = [0, 25, 50, 75];
    const kCell = 0.1; // cm^-1
    const samples: ConductivityArrheniusSample[] = tempsC.map((tC, i) => {
      const tK = tC + 273.15;
      // sigma * T = A0 * exp(-Ea / (R * T))
      const sigma = (1200 / tK) * Math.exp(-eaTrueJPerMol / (GAS_CONSTANT_J_PER_MOL_K * tK));
      return {
        key: `ne_${i}`,
        label: `${tC}C`,
        temperatureC: tC,
        rbOhm: kCell / sigma,
        rbSource: 'fit_Rs',
        geometry: { mode: 'cell_constant', cellConstantCmInv: kCell },
      };
    });

    const res = fitConductivityArrhenius(samples, { form: 'ln_sigma_t' });
    expect(res).not.toBeNull();
    expect(res!.diagnosticEligible).toBe(true);
    expect(res!.activationEnergyKjPerMol).toBeCloseTo(28.0, 11);
    expect(res!.rSquared).toBeCloseTo(1.0, 12);
  });

  it('enforces 2-temperature diagnosticEligible=false gate, excludes isDirty samples, and supports subset selection', () => {
    const samples: ConductivityArrheniusSample[] = [
      {
        key: 't1',
        label: '10C',
        temperatureC: 10,
        rbOhm: 200,
        rbSource: 'fit_Rs',
        geometry: { mode: 'cell_constant', cellConstantCmInv: 0.1 },
        isDirty: false,
      },
      {
        key: 't2',
        label: '30C',
        temperatureC: 30,
        rbOhm: 90,
        rbSource: 'fit_Rs',
        geometry: { mode: 'cell_constant', cellConstantCmInv: 0.1 },
        isDirty: false,
      },
      {
        key: 't3_dirty',
        label: '50C_dirty',
        temperatureC: 50,
        rbOhm: 45,
        rbSource: 'fit_Rs',
        geometry: { mode: 'cell_constant', cellConstantCmInv: 0.1 },
        isDirty: true,
      },
    ];

    // t3_dirty is automatically intercepted -> 2 valid temperatures remain -> diagnosticEligible === false
    const twoPt = fitConductivityArrhenius(samples);
    expect(twoPt).not.toBeNull();
    expect(twoPt!.points).toHaveLength(2);
    expect(twoPt!.excludedSamples).toHaveLength(1);
    expect(twoPt!.excludedSamples[0].key).toBe('t3_dirty');
    expect(twoPt!.excludedSamples[0].reasonCode).toBe('fit_dirty');
    expect(twoPt!.diagnosticEligible).toBe(false);
    expect(twoPt!.rSquared).toBeNull();
    expect(twoPt!.uncertaintyKjPerMol).toBeNull();
    expect(twoPt!.uncertaintyEv).toBeNull();

    // Subset selection down to 1 point -> returns null
    const singlePt = fitConductivityArrhenius(samples, { selectedKeys: ['t1'] });
    expect(singlePt).toBeNull();
  });
});
