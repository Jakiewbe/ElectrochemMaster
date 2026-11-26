const GAS_CONSTANT_J_PER_MOL_K = 8.314462618;
const BOLTZMANN_EV_PER_K = 8.617333262e-5;

export type ArrheniusForm = 'standard' | 'modified';

export interface ArrheniusSample {
  key: string;
  label: string;
  temperatureC: number;
  resistanceOhm: number;
}

export interface ArrheniusPoint {
  key: string;
  label: string;
  temperatureC: number;
  temperatureK: number;
  inv1000TK: number;
  resistanceOhm: number;
  lnConductance: number;
  fittedLnConductance: number;
}

export interface ArrheniusFitResult {
  form: ArrheniusForm;
  points: ArrheniusPoint[];
  slope: number;
  intercept: number;
  rSquared: number;
  activationEnergyKjPerMol: number;
  activationEnergyEv: number;
  uncertaintyKjPerMol: number | null;
  uncertaintyEv: number | null;
}

/**
 * Fit Arrhenius activation energy `E_a` from variable-temperature resistance `R(T)`:
 * - `standard`: `ln(1 / R) = ln(A) - (E_a / R_gas) * (1 / T)`
 * - `modified`: `ln(T / R) = ln(A') - (E_a / R_gas) * (1 / T)`
 * With `x = 1000 / T [K^-1]`, OLS slope `m = d(y)/d(1000/T)` gives `E_a [kJ/mol] = -m * R_gas`.
 */
export function fitArrheniusActivationEnergy(
  samples: readonly ArrheniusSample[],
  form: ArrheniusForm = 'standard',
): ArrheniusFitResult | null {
  const valid = samples
    .filter(
      (s) =>
        Number.isFinite(s.temperatureC) &&
        s.temperatureC > -220 &&
        s.temperatureC < 1000 &&
        Number.isFinite(s.resistanceOhm) &&
        s.resistanceOhm > 0,
    )
    .map((s) => {
      const temperatureK = s.temperatureC + 273.15;
      const inv1000TK = 1000 / temperatureK;
      const lnConductance =
        form === 'modified'
          ? Math.log(temperatureK / s.resistanceOhm)
          : Math.log(1 / s.resistanceOhm);
      return {
        ...s,
        temperatureK,
        inv1000TK,
        lnConductance,
      };
    })
    .sort((a, b) => a.inv1000TK - b.inv1000TK);

  if (valid.length < 2) return null;

  const n = valid.length;
  let meanX = 0;
  let meanY = 0;
  for (const pt of valid) {
    meanX += pt.inv1000TK;
    meanY += pt.lnConductance;
  }
  meanX /= n;
  meanY /= n;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const pt of valid) {
    const dx = pt.inv1000TK - meanX;
    const dy = pt.lnConductance - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx < 1e-12) return null;

  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;

  let sse = 0;
  const points: ArrheniusPoint[] = valid.map((pt) => {
    const fittedLnConductance = intercept + slope * pt.inv1000TK;
    const res = pt.lnConductance - fittedLnConductance;
    sse += res * res;
    return {
      ...pt,
      fittedLnConductance,
    };
  });

  const rSquared = syy > 0 ? Math.max(0, 1 - sse / syy) : sse === 0 ? 1 : 0;
  const activationEnergyKjPerMol = -slope * GAS_CONSTANT_J_PER_MOL_K;
  const activationEnergyEv = -slope * 1000 * BOLTZMANN_EV_PER_K;

  let uncertaintyKjPerMol: number | null = null;
  let uncertaintyEv: number | null = null;
  if (n >= 3) {
    const slopeSe = Math.sqrt(Math.max(0, sse / (n - 2)) / sxx);
    uncertaintyKjPerMol = slopeSe * GAS_CONSTANT_J_PER_MOL_K;
    uncertaintyEv = slopeSe * 1000 * BOLTZMANN_EV_PER_K;
  }

  return {
    form,
    points,
    slope,
    intercept,
    rSquared,
    activationEnergyKjPerMol,
    activationEnergyEv,
    uncertaintyKjPerMol,
    uncertaintyEv,
  };
}
