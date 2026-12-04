import { describe, expect, it } from 'vitest';
import {
  appendItems,
  arrayMax,
  arrayMin,
  linearRegression,
  theilSenRegression,
} from './statistics';

describe('stack-safe array helpers (B04)', () => {
  it('handles 200,000-element arrays without call-stack RangeError and preserves IEEE-754 edge cases', () => {
    const n = 200_000;
    const large = new Array<number>(n);
    for (let i = 0; i < n; i += 1) {
      large[i] = Math.sin(i) * 100;
    }
    large[42_000] = -999.5;
    large[150_000] = 1234.25;

    expect(arrayMin(large)).toBe(-999.5);
    expect(arrayMax(large)).toBe(1234.25);

    const target = [1, 2];
    appendItems(target, large);
    expect(target).toHaveLength(n + 2);
    expect(target[0]).toBe(1);
    expect(target[2 + 42_000]).toBe(-999.5);

    expect(arrayMin([])).toBe(Number.POSITIVE_INFINITY);
    expect(arrayMax([])).toBe(Number.NEGATIVE_INFINITY);
    expect(Number.isNaN(arrayMin([1, Number.NaN, 2]))).toBe(true);
    expect(Number.isNaN(arrayMax([1, Number.NaN, 2]))).toBe(true);
    expect(Object.is(arrayMin([0, -0]), -0)).toBe(true);
    expect(Object.is(arrayMax([-0, 0]), 0)).toBe(true);
  });
});

describe('linearRegression constant-y IEEE-754 precision (I06)', () => {
  it('returns rSquared = 1 and zero slope on exact constant y = [0.1, 0.1, 0.1]', () => {
    const res = linearRegression([1, 2, 3], [0.1, 0.1, 0.1]);
    expect(res).not.toBeNull();
    expect(res!.slope).toBe(0);
    expect(res!.intercept).toBe(0.1);
    expect(res!.rSquared).toBe(1);
    expect(res!.rmse).toBe(0);
    expect(res!.slopeStandardError).toBe(0);
  });
});

describe('theilSenRegression bounded memory on high-rate traces (B05)', () => {
  it('stays exact for n <= 2048 and computes robust slope/intercept on 60,000-point window without OOM', () => {
    const xSmall = [0, 1, 2, 3, 4];
    const ySmall = [3.5, 3.49, 3.48, 3.47, 9.99]; // 1 outlier
    const smallRes = theilSenRegression(xSmall, ySmall);
    expect(smallRes).not.toBeNull();
    expect(smallRes!.slope).toBeCloseTo(-0.01, 12);
    expect(smallRes!.intercept).toBeCloseTo(3.5, 12);

    const nLarge = 60_001;
    const xLarge = new Array<number>(nLarge);
    const yLarge = new Array<number>(nLarge);
    for (let i = 0; i < nLarge; i += 1) {
      const t = i * 0.001;
      xLarge[i] = t;
      yLarge[i] = i % 2000 === 999 ? 12.0 : 3.8 - 0.002 * t;
    }
    const largeRes = theilSenRegression(xLarge, yLarge);
    expect(largeRes).not.toBeNull();
    expect(largeRes!.slope).toBeCloseTo(-0.002, 8);
    expect(largeRes!.intercept).toBeCloseTo(3.8, 8);

    yLarge[50_000] = Number.NaN;
    const nanRes = theilSenRegression(xLarge, yLarge);
    expect(Number.isNaN(nanRes!.slope)).toBe(true);
  });
});
