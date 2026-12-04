export type LinearRegressionResult = {
  slope: number;
  intercept: number;
  rSquared: number;
  rmse: number;
  slopeStandardError: number;
  predicted: number[];
  residuals: number[];
};

export function mean(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function arrayMin(values: readonly number[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (Number.isNaN(v)) return Number.NaN;
    if (v < min || (v === 0 && min === 0 && Object.is(v, -0))) min = v;
  }
  return min;
}

export function arrayMax(values: readonly number[]): number {
  let max = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (Number.isNaN(v)) return Number.NaN;
    if (v > max || (v === 0 && max === 0 && Object.is(v, 0))) max = v;
  }
  return max;
}

export function appendItems<T>(target: T[], items: readonly T[]): T[] {
  for (let i = 0; i < items.length; i += 1) {
    target.push(items[i]);
  }
  return target;
}

/**
 * Exact O(N) Quickselect k-th smallest element on a mutable Float64Array
 * (caller owns `buf` and guarantees no NaN values).
 */
function selectKthInPlace(buf: Float64Array, k: number): number {
  let left = 0;
  let right = buf.length - 1;
  while (left < right) {
    const mid = (left + right) >>> 1;
    // Median-of-three pivot selection to avoid worst-case O(N^2) on monotonic data
    if (buf[mid] < buf[left]) {
      const t = buf[left];
      buf[left] = buf[mid];
      buf[mid] = t;
    }
    if (buf[right] < buf[left]) {
      const t = buf[left];
      buf[left] = buf[right];
      buf[right] = t;
    }
    if (buf[mid] < buf[right]) {
      const t = buf[mid];
      buf[mid] = buf[right];
      buf[right] = t;
    }
    const pivot = buf[right];
    let i = left;
    let j = right - 1;
    while (true) {
      while (i <= j && buf[i] < pivot) i += 1;
      while (j >= i && buf[j] > pivot) j -= 1;
      if (i >= j) break;
      const tmp = buf[i];
      buf[i] = buf[j];
      buf[j] = tmp;
      i += 1;
      j -= 1;
    }
    buf[right] = buf[i];
    buf[i] = pivot;
    if (i === k) return buf[i];
    if (i < k) left = i + 1;
    else right = i - 1;
  }
  return buf[left];
}

function medianFloat64InPlace(buf: Float64Array): number {
  const n = buf.length;
  if (n === 0) return Number.NaN;
  const middle = n >>> 1;
  const upper = selectKthInPlace(buf, middle);
  if ((n & 1) === 1) return upper;
  // Every element in buf[0..middle-1] is <= buf[middle]; the (middle-1)-th sorted element is their max!
  let lower = buf[0];
  for (let i = 1; i < middle; i += 1) {
    if (buf[i] > lower) lower = buf[i];
  }
  return (lower + upper) / 2;
}

export function median(values: number[]): number {
  const n = values.length;
  if (n === 0) return Number.NaN;
  const buf = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const v = values[i];
    if (Number.isNaN(v)) return Number.NaN;
    buf[i] = v;
  }
  return medianFloat64InPlace(buf);
}

export function quantile(values: number[], probability: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * Math.min(1, Math.max(0, probability));
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

export function medianAbsoluteDeviation(values: number[]): number {
  const center = median(values);
  if (!Number.isFinite(center)) return Number.NaN;
  return median(values.map((value) => Math.abs(value - center)));
}

export function robustSigma(values: number[]): number {
  return 1.4826 * medianAbsoluteDeviation(values);
}

export function linearRegression(x: number[], y: number[]): LinearRegressionResult | null {
  if (x.length !== y.length || x.length < 2) return null;
  const xMean = mean(x);
  const yMean = mean(y);
  let sxx = 0;
  let sxy = 0;
  for (let index = 0; index < x.length; index += 1) {
    const dx = x[index] - xMean;
    sxx += dx * dx;
    sxy += dx * (y[index] - yMean);
  }
  if (!(sxx > 0) || !Number.isFinite(yMean)) return null;
  const y0 = y[0];
  if (Number.isFinite(y0) && y.every((value) => value === y0)) {
    return {
      slope: 0,
      intercept: y0,
      rSquared: 1,
      rmse: 0,
      slopeStandardError: x.length > 2 ? 0 : Number.POSITIVE_INFINITY,
      predicted: x.map(() => y0),
      residuals: y.map(() => 0),
    };
  }
  const slope = sxy / sxx;
  const intercept = yMean - slope * xMean;
  const predicted = x.map((value) => intercept + slope * value);
  const residuals = y.map((value, index) => value - predicted[index]);
  const sse = residuals.reduce((sum, value) => sum + value * value, 0);
  const sst = y.reduce((sum, value) => sum + (value - yMean) ** 2, 0);
  const rSquared = sst > 0 ? 1 - sse / sst : sse === 0 ? 1 : 0;
  const rmse = Math.sqrt(sse / x.length);
  const slopeStandardError = x.length > 2 ? Math.sqrt((sse / (x.length - 2)) / sxx) : Number.POSITIVE_INFINITY;
  return { slope, intercept, rSquared, rmse, slopeStandardError, predicted, residuals };
}

const THEIL_SEN_MAX_EXACT_POINTS = 2048;

export function theilSenRegression(x: number[], y: number[]): { slope: number; intercept: number } | null {
  const n = x.length;
  if (n !== y.length || n < 2) return null;

  let sx = x;
  let sy = y;
  if (n > THEIL_SEN_MAX_EXACT_POINTS) {
    for (let i = 0; i < n; i += 1) {
      if (Number.isNaN(x[i]) || Number.isNaN(y[i])) {
        return { slope: Number.NaN, intercept: Number.NaN };
      }
    }
    const m = THEIL_SEN_MAX_EXACT_POINTS;
    sx = new Array<number>(m);
    sy = new Array<number>(m);
    for (let k = 0; k < m; k += 1) {
      const idx = Math.round((k * (n - 1)) / (m - 1));
      sx[k] = x[idx];
      sy[k] = y[idx];
    }
  }

  const m = sx.length;
  const maxPairs = (m * (m - 1)) / 2;
  const slopesBuf = new Float64Array(maxPairs);
  let count = 0;
  for (let left = 0; left < m - 1; left += 1) {
    const xl = sx[left];
    const yl = sy[left];
    for (let right = left + 1; right < m; right += 1) {
      const deltaX = sx[right] - xl;
      if (deltaX !== 0) {
        const s = (sy[right] - yl) / deltaX;
        if (Number.isNaN(s)) return { slope: Number.NaN, intercept: Number.NaN };
        slopesBuf[count] = s;
        count += 1;
      }
    }
  }
  if (count === 0) return null;
  const slope = medianFloat64InPlace(count === maxPairs ? slopesBuf : slopesBuf.subarray(0, count));
  const intercepts = new Float64Array(n);
  for (let index = 0; index < n; index += 1) {
    const ic = y[index] - slope * x[index];
    if (Number.isNaN(ic)) return { slope, intercept: Number.NaN };
    intercepts[index] = ic;
  }
  const intercept = medianFloat64InPlace(intercepts);
  return { slope, intercept };
}

function solve3x3(matrix: number[][], vector: number[]): number[] | null {
  const augmented = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < 3; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 3; row += 1) {
      if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
    }
    if (Math.abs(augmented[pivot][column]) < 1e-20) return null;
    [augmented[column], augmented[pivot]] = [augmented[pivot], augmented[column]];
    const pivotValue = augmented[column][column];
    for (let index = column; index < 4; index += 1) augmented[column][index] /= pivotValue;
    for (let row = 0; row < 3; row += 1) {
      if (row === column) continue;
      const factor = augmented[row][column];
      for (let index = column; index < 4; index += 1) augmented[row][index] -= factor * augmented[column][index];
    }
  }
  return augmented.map((row) => row[3]);
}

export function quadraticRegression(
  x: number[],
  y: number[],
): { intercept: number; linear: number; quadratic: number; residuals: number[] } | null {
  if (x.length !== y.length || x.length < 3) return null;
  const n = x.length;
  const sx = x.reduce((sum, value) => sum + value, 0);
  const sx2 = x.reduce((sum, value) => sum + value ** 2, 0);
  const sx3 = x.reduce((sum, value) => sum + value ** 3, 0);
  const sx4 = x.reduce((sum, value) => sum + value ** 4, 0);
  const sy = y.reduce((sum, value) => sum + value, 0);
  const sxy = x.reduce((sum, value, index) => sum + value * y[index], 0);
  const sx2y = x.reduce((sum, value, index) => sum + value ** 2 * y[index], 0);
  const solved = solve3x3(
    [
      [n, sx, sx2],
      [sx, sx2, sx3],
      [sx2, sx3, sx4],
    ],
    [sy, sxy, sx2y],
  );
  if (!solved) return null;
  const [intercept, linear, quadratic] = solved;
  const residuals = y.map((value, index) => value - (intercept + linear * x[index] + quadratic * x[index] ** 2));
  return { intercept, linear, quadratic, residuals };
}

export function durbinWatson(residuals: number[]): number | null {
  if (residuals.length < 3) return null;
  let numerator = 0;
  let denominator = 0;
  for (let index = 0; index < residuals.length; index += 1) {
    denominator += residuals[index] ** 2;
    if (index > 0) numerator += (residuals[index] - residuals[index - 1]) ** 2;
  }
  return denominator > 0 ? numerator / denominator : null;
}

export function robustCoefficientOfVariation(values: number[]): number | null {
  if (values.length < 2) return null;
  const center = median(values);
  if (center === 0 || !Number.isFinite(center)) return null;
  return Math.abs(robustSigma(values) / center);
}

