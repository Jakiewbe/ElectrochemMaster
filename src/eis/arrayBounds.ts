/**
 * Stack-safe finite min/max scan for large numeric arrays (>100k elements),
 * avoiding `RangeError: Maximum call stack size exceeded` from `Math.min(...arr)`.
 */
export function arrayMinMax(
  values: readonly number[],
  fallbackMin = 0,
  fallbackMax = 1,
): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return [fallbackMin, fallbackMax];
  }
  return [min, max];
}

/**
 * Build a decimated SVG path `M x,y L x,y ...` from parallel time (s) and voltage (V)
 * arrays while preserving the exact first and last finite sample.
 */
export function decimateTimeVoltagePath(
  timesS: readonly number[],
  voltagesV: readonly number[],
  toX: (timeMin: number) => number,
  toY: (voltageV: number) => number,
  maxPoints = 1800,
): string {
  const n = Math.min(timesS.length, voltagesV.length);
  if (n === 0) return '';
  const stride = Math.max(1, Math.ceil(n / Math.max(8, maxPoints)));
  const parts: string[] = [];
  let lastIndex = -1;
  for (let i = 0; i < n; i += stride) {
    const t = timesS[i];
    const v = voltagesV[i];
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    parts.push(`${parts.length === 0 ? 'M' : 'L'}${toX(t / 60).toFixed(2)},${toY(v).toFixed(2)}`);
    lastIndex = i;
  }
  if (n > 1 && lastIndex !== n - 1) {
    const t = timesS[n - 1];
    const v = voltagesV[n - 1];
    if (Number.isFinite(t) && Number.isFinite(v)) {
      parts.push(`${parts.length === 0 ? 'M' : 'L'}${toX(t / 60).toFixed(2)},${toY(v).toFixed(2)}`);
    }
  }
  return parts.join(' ');
}
