import type { CCCurve } from './types';

export type CcXAxisUnit = 's' | 'min' | 'h' | 'mAh' | 'mAh_g';

export interface DqDvSeries {
  key: string;
  label: string;
  voltageV: number[];
  dQdV: number[];
  unitLabel: string;
}

export function ccXAxisLabel(unit: CcXAxisUnit): string {
  switch (unit) {
    case 's':
      return '累计时间 (s)';
    case 'min':
      return '累计时间 (min)';
    case 'h':
      return '累计时间 (h)';
    case 'mAh':
      return '累计容量 Q / mAh';
    case 'mAh_g':
      return '质量比容量 q / mAh·g⁻¹';
  }
}

export function convertTimeSecondsToCcAxis(
  timeS: number,
  unit: CcXAxisUnit,
  currentMa: number,
  activeMassMg: number | null,
): number {
  switch (unit) {
    case 's':
      return timeS;
    case 'min':
      return timeS / 60;
    case 'h':
      return timeS / 3600;
    case 'mAh':
      return (timeS * Math.max(0, currentMa)) / 3600;
    case 'mAh_g': {
      const qMah = (timeS * Math.max(0, currentMa)) / 3600;
      const massG = activeMassMg && activeMassMg > 0 ? activeMassMg / 1000 : 1e-3;
      return qMah / massG;
    }
  }
}

/**
 * Compute noise-regulated differential capacity `dQ/dV` (or `dq/dV` when `activeMassMg > 0`)
 * using a minimum potential step `minDeltaV` (default 5 mV) so flat conversion plateaus
 * do not suffer from ADC quantization division-by-zero spikes.
 */
export function computeDifferentialCapacityCurve(
  curve: CCCurve,
  currentMa: number,
  activeMassMg: number | null,
  minDeltaV = 0.005,
): DqDvSeries | null {
  if (!(Number.isFinite(currentMa) && currentMa > 0) || curve.voltage_v.length < 4) {
    return null;
  }
  const useSpecific = activeMassMg !== null && Number.isFinite(activeMassMg) && activeMassMg > 0;
  const unitMode: CcXAxisUnit = useSpecific ? 'mAh_g' : 'mAh';
  const unitLabel = useSpecific ? 'dq/dV / mAh·g⁻¹·V⁻¹' : 'dQ/dV / mAh·V⁻¹';

  const n = Math.min(curve.total_time_s.length, curve.voltage_v.length);
  const sign = curve.mode === 'discharge' ? -1 : 1;

  const anchorV: number[] = [];
  const anchorQ: number[] = [];

  for (let i = 0; i < n; i += 1) {
    const v = curve.voltage_v[i];
    const t = curve.total_time_s[i];
    if (!Number.isFinite(v) || !Number.isFinite(t)) continue;
    const q = convertTimeSecondsToCcAxis(t, unitMode, currentMa, activeMassMg);
    if (anchorV.length === 0) {
      anchorV.push(v);
      anchorQ.push(q);
      continue;
    }
    const dv = v - anchorV[anchorV.length - 1];
    // Require monotonic step in expected charge/discharge direction >= minDeltaV
    if (dv * sign >= minDeltaV) {
      anchorV.push(v);
      anchorQ.push(q);
    }
  }

  if (anchorV.length < 3) return null;

  const midV: number[] = [];
  const rawDqDv: number[] = [];
  for (let k = 1; k < anchorV.length; k += 1) {
    const dv = anchorV[k] - anchorV[k - 1];
    const dq = anchorQ[k] - anchorQ[k - 1];
    if (Math.abs(dv) >= minDeltaV * 0.5) {
      midV.push(0.5 * (anchorV[k] + anchorV[k - 1]));
      // Keep discharge dQ/dV negative or signed by dv? Standard electrochemistry plots |dQ/dV| or signed;
      // using signed `dq / dv` makes charge positive and discharge negative, or `Math.abs(dq / dv)` for magnitude comparison.
      // Signed `dq / dv` (positive for charge, negative for discharge) is standard when comparing charge+discharge,
      // while single discharge curves are clearest as `dq / Math.abs(dv) * sign`: wait — `dq > 0` and `dv < 0` gives negative `dq/dv`!
      rawDqDv.push(dq / dv);
    }
  }

  // Light 3-point Savitzky-Golay / triangular smoothing [0.25, 0.5, 0.25]
  const smoothed = rawDqDv.map((val, idx) => {
    if (idx === 0 || idx === rawDqDv.length - 1) return val;
    return 0.25 * rawDqDv[idx - 1] + 0.5 * val + 0.25 * rawDqDv[idx + 1];
  });

  return {
    key: `${curve.sample_id}__${curve.mode}`,
    label: `${curve.sample_id} (${curve.mode === 'charge' ? '充电' : '放电'})`,
    voltageV: midV,
    dQdV: smoothed,
    unitLabel,
  };
}
