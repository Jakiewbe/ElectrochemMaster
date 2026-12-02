export function fmtSci(v: number, digits = 4): string {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs !== 0 && (abs < 1e-2 || abs >= 1e4)) return v.toExponential(digits - 1);
  return Number(v.toPrecision(digits)).toString();
}

export function ticksWithStep(min: number, max: number, step: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step) || step <= 0) {
    return [0, 1];
  }
  const start = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let t = start; t <= max + step * 1e-6; t += step) {
    const clean = Math.abs(t) < step * 1e-9 ? 0 : Number(t.toPrecision(10));
    ticks.push(clean);
    if (ticks.length > 20) break;
  }
  return ticks.length >= 2 ? ticks : [min, max];
}

export function niceStep(span: number, targetCount = 5): number {
  if (!Number.isFinite(span) || span <= 1e-12) return 1;
  const rawStep = span / Math.max(2, targetCount - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  return (norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 7 ? 5 : 10) * mag;
}

export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (Math.abs(max - min) < 1e-12) return [min - 1, min, min + 1];
  const step = niceStep(max - min, count);
  return ticksWithStep(min, max, step);
}

/**
 * Pick one common grid step so Z' and -Z'' share equal geometric tick intervals
 * whenever Nyquist 1:1 aspect ratio is enabled.
 */
export function sharedNiceStep(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  plotW: number,
  plotH: number,
): number {
  const spanX = Math.max(maxX - minX, 1e-9);
  const spanY = Math.max(maxY - minY, 1e-9);
  const stepX = niceStep(spanX, 6);
  const stepY = niceStep(spanY, Math.max(4, Math.round((6 * plotH) / Math.max(plotW, 1))));
  return Math.max(stepX, stepY);
}

export const SERIES_PALETTE = [
  '#0891B2',
  '#EF4444',
  '#059669',
  '#D97706',
  '#8B5CF6',
  '#DB2777',
  '#3B82F6',
  '#EA580C',
];
