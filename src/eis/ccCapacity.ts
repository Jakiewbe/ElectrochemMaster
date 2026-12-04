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
      if (activeMassMg === null || !Number.isFinite(activeMassMg) || activeMassMg <= 0) {
        return Number.NaN;
      }
      const qMah = (timeS * Math.max(0, currentMa)) / 3600;
      return qMah / (activeMassMg / 1000);
    }
  }
}

/**
 * Compute noise-regulated differential capacity `dQ/dV` (or `dq/dV` when `activeMassMg > 0`)
 * using a minimum potential step `minDeltaV` (default 5 mV) so flat conversion plateaus
 * do not suffer from ADC quantization division-by-zero spikes, while resetting local reference
 * anchors across inter-segment OCV relaxations and voltage rebounds so excursion charge is
 * never dumped into a single 5 mV step.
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
  const stepMinV = Math.max(minDeltaV, 1e-4);
  const reboundTolV = Math.max(stepMinV, 0.005);
  const useSpecific = activeMassMg !== null && Number.isFinite(activeMassMg) && activeMassMg > 0;
  const unitMode: CcXAxisUnit = useSpecific ? 'mAh_g' : 'mAh';
  const unitLabel = useSpecific ? 'dq/dV / mAh·g⁻¹·V⁻¹' : 'dQ/dV / mAh·V⁻¹';

  const n = Math.min(curve.total_time_s.length, curve.voltage_v.length);
  const hasSegIdx = curve.segment_index.length >= n;
  const sign = curve.mode === 'discharge' ? -1 : 1;

  const midV: number[] = [];
  const rawDqDv: number[] = [];

  let initialized = false;
  let frontierV = 0;
  let refV = 0;
  let refQ = 0;
  let prevSeg = 0;
  let prevRawV = 0;

  for (let i = 0; i < n; i += 1) {
    const v = curve.voltage_v[i];
    const t = curve.total_time_s[i];
    if (!Number.isFinite(v) || !Number.isFinite(t)) continue;
    const q = convertTimeSecondsToCcAxis(t, unitMode, currentMa, activeMassMg);
    if (!Number.isFinite(q)) continue;
    const seg = hasSegIdx ? curve.segment_index[i] : 1;

    if (!initialized) {
      initialized = true;
      frontierV = v;
      refV = v;
      refQ = q;
      prevSeg = seg;
      prevRawV = v;
      continue;
    }

    const segChanged = seg !== prevSeg;
    prevSeg = seg;
    const stepFromPrevRaw = v - prevRawV;
    prevRawV = v;

    // Inter-segment OCV relaxation jump or missing-segment voltage discontinuity:
    // re-anchor local `(refV, refQ)` without differentiating across open-circuit rest.
    if (segChanged && Math.abs(stepFromPrevRaw) > stepMinV) {
      refV = v;
      refQ = q;
      if ((v - frontierV) * sign > 0) {
        frontierV = v;
      }
      continue;
    }

    const deltaFromRef = (v - refV) * sign;
    const deltaFromFrontier = (v - frontierV) * sign;

    // Genuine voltage rebound/reversal exceeding ADC quantization hysteresis:
    // move local `(refV, refQ)` to the rebound peak while preserving `frontierV`.
    if (deltaFromRef <= -reboundTolV) {
      refV = v;
      refQ = q;
      continue;
    }

    // While re-traversing previously visited potentials (`deltaFromFrontier <= 0`),
    // advance `(refV, refQ)` monotonically toward `frontierV` so capacity accumulated
    // during the rebound recovery is not dumped at `frontierV`.
    if (deltaFromFrontier <= 0) {
      if (deltaFromRef > 0) {
        refV = v;
        refQ = q;
      }
      continue;
    }

    if (deltaFromFrontier >= stepMinV) {
      const dv = v - refV;
      const dq = q - refQ;
      if (dv * sign >= stepMinV * 0.5 && dq >= 0) {
        midV.push(0.5 * (v + refV));
        rawDqDv.push(dq / dv);
      }
      frontierV = v;
      refV = v;
      refQ = q;
    }
  }

  if (rawDqDv.length < 2) return null;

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
