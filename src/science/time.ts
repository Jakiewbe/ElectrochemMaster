import type { CanonicalTimeV1 } from './contracts';

export type DecimalTimeUnit = 'ns' | 'us' | 'ms' | 's' | 'min' | 'h';

const UNIT_NANOSECONDS: Record<DecimalTimeUnit, bigint> = {
  ns: 1n,
  us: 1_000n,
  ms: 1_000_000n,
  s: 1_000_000_000n,
  min: 60_000_000_000n,
  h: 3_600_000_000_000n,
};

const TEN = 10n;
const MAX_DECIMAL_EXPONENT = 1_000;

function powerOfTen(exponent: number): bigint {
  if (!Number.isSafeInteger(exponent) || exponent < 0 || exponent > MAX_DECIMAL_EXPONENT) {
    throw new RangeError(`Invalid decimal exponent: ${exponent}`);
  }

  return TEN ** BigInt(exponent);
}

export type DecimalParts = {
  coefficient: bigint;
  decimalExponent: number;
};

/**
 * Parses a base-10 number without first converting it to a JavaScript number.
 * The returned value is coefficient * 10^decimalExponent.
 */
export function parseDecimalParts(rawValue: string): DecimalParts {
  const value = rawValue.trim();
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) throw new TypeError(`Invalid decimal time value: ${rawValue}`);

  const [, sign, integerDigits = '', fractionalAfterInteger = '', fractionalOnly = '', exponentText = '0'] =
    match;
  const fractionalDigits = fractionalOnly || fractionalAfterInteger;
  const digits = `${integerDigits || '0'}${fractionalDigits}`.replace(/^0+(?=\d)/, '');
  const scientificExponent = Number(exponentText);

  if (
    !Number.isSafeInteger(scientificExponent) ||
    Math.abs(scientificExponent - fractionalDigits.length) > MAX_DECIMAL_EXPONENT
  ) {
    throw new RangeError(`Decimal exponent is outside the supported range: ${exponentText}`);
  }

  const unsignedCoefficient = BigInt(digits || '0');
  return {
    coefficient: sign === '-' ? -unsignedCoefficient : unsignedCoefficient,
    decimalExponent: scientificExponent - fractionalDigits.length,
  };
}

export type ParseDecimalTimeOptions = {
  unit?: DecimalTimeUnit;
  allowNegative?: boolean;
};

/**
 * Converts a decimal time string to integer ticks exactly. Values that cannot be
 * represented by the declared tick resolution are rejected instead of rounded.
 */
export function parseDecimalTimeToTicks(
  rawValue: string,
  timeResolutionNs: bigint,
  options: ParseDecimalTimeOptions = {},
): bigint {
  if (timeResolutionNs <= 0n) throw new RangeError('timeResolutionNs must be greater than zero');

  const { coefficient, decimalExponent } = parseDecimalParts(rawValue);
  if (!options.allowNegative && coefficient < 0n) throw new RangeError('Elapsed time cannot be negative');

  let numerator = coefficient * UNIT_NANOSECONDS[options.unit ?? 's'];
  let denominator = timeResolutionNs;

  if (decimalExponent >= 0) numerator *= powerOfTen(decimalExponent);
  else denominator *= powerOfTen(-decimalExponent);

  if (numerator % denominator !== 0n) {
    throw new RangeError(
      `Time value ${rawValue} ${options.unit ?? 's'} is not aligned to a ${timeResolutionNs.toString()} ns tick`,
    );
  }

  return numerator / denominator;
}

export function unitNanoseconds(unit: DecimalTimeUnit): bigint {
  return UNIT_NANOSECONDS[unit];
}

/**
 * Converts a decimal time string to integer nanoseconds, rounding half away from zero
 * when the input has sub-nanosecond digits.
 */
export function parseRoundedDecimalToNanoseconds(rawValue: string, unit: DecimalTimeUnit): bigint {
  const { coefficient, decimalExponent } = parseDecimalParts(rawValue);
  const unitNs = UNIT_NANOSECONDS[unit];
  if (decimalExponent >= 0) {
    return coefficient * unitNs * powerOfTen(decimalExponent);
  }
  const divisor = powerOfTen(-decimalExponent);
  const numerator = coefficient * unitNs;
  const quotient = numerator / divisor;
  const remainder = numerator % divisor;
  if (remainder * 2n >= divisor) return quotient + 1n;
  if (-remainder * 2n >= divisor) return quotient - 1n;
  return quotient;
}

export function nanosecondsToSeconds(value: bigint): number {
  return Number(value) / 1_000_000_000;
}

export function ticksToNanoseconds(ticks: bigint, timeResolutionNs: bigint): bigint {
  if (timeResolutionNs <= 0n) throw new RangeError('timeResolutionNs must be greater than zero');
  return ticks * timeResolutionNs;
}

/** Derived display/calculation value. Never use this result for exact tick matching. */
export function ticksToSeconds(ticks: bigint, timeResolutionNs: bigint): number {
  const nanoseconds = ticksToNanoseconds(ticks, timeResolutionNs);
  const wholeSeconds = nanoseconds / 1_000_000_000n;
  const remainingNanoseconds = nanoseconds % 1_000_000_000n;
  const seconds = Number(wholeSeconds) + Number(remainingNanoseconds) / 1e9;
  if (!Number.isFinite(seconds)) throw new RangeError('Elapsed time is too large to represent as seconds');
  return seconds;
}

export function compareCanonicalTimes(left: CanonicalTimeV1, right: CanonicalTimeV1): number {
  const leftNs = ticksToNanoseconds(left.elapsedTimeTicks, left.timeResolutionNs);
  const rightNs = ticksToNanoseconds(right.elapsedTimeTicks, right.timeResolutionNs);
  if (leftNs < rightNs) return -1;
  if (leftNs > rightNs) return 1;
  if (left.recordSequence < right.recordSequence) return -1;
  if (left.recordSequence > right.recordSequence) return 1;
  return 0;
}

export type CanonicalTimeFromDecimalInput = {
  elapsedTime: string;
  stepElapsedTime?: string | null;
  timeResolutionNs: bigint;
  recordSequence: bigint;
  unit?: DecimalTimeUnit;
};

export function canonicalTimeFromDecimal(input: CanonicalTimeFromDecimalInput): CanonicalTimeV1 {
  if (input.recordSequence < 0n) throw new RangeError('recordSequence cannot be negative');
  const elapsedTimeTicks = parseDecimalTimeToTicks(input.elapsedTime, input.timeResolutionNs, {
    unit: input.unit,
  });
  const stepElapsedTimeTicks =
    input.stepElapsedTime == null
      ? null
      : parseDecimalTimeToTicks(input.stepElapsedTime, input.timeResolutionNs, { unit: input.unit });

  return {
    elapsedTimeTicks,
    stepElapsedTimeTicks,
    timeResolutionNs: input.timeResolutionNs,
    recordSequence: input.recordSequence,
    elapsedTimeS: ticksToSeconds(elapsedTimeTicks, input.timeResolutionNs),
  };
}

export function samePhysicalTick(
  leftTicks: bigint,
  leftResolutionNs: bigint,
  rightTicks: bigint,
  rightResolutionNs: bigint,
): boolean {
  return ticksToNanoseconds(leftTicks, leftResolutionNs) === ticksToNanoseconds(rightTicks, rightResolutionNs);
}

/**
 * Stateful wall-clock rebaser for float-second kinetics parsers (`I07`):
 * preserves exact sub-millisecond elapsed deltas via `BigInt` nanoseconds when
 * raw time tokens represent large Unix/wall-clock epochs (>= 10^7 s), while
 * leaving normal relative or negative pre-step times untouched.
 */
export function createWallClockSecondParser(timeScaleS: number): (rawToken: string | undefined, fallbackVal: number) => number {
  const scaleUnit: DecimalTimeUnit | null =
    timeScaleS === 1 ? 's' : timeScaleS === 1e-3 ? 'ms' : timeScaleS === 1e-6 ? 'us' : timeScaleS === 60 ? 'min' : timeScaleS === 3600 ? 'h' : null;
  let initialized = false;
  let baseEpochNs: bigint | null = null;
  let baseEpochFloatS: number | null = null;

  return (rawToken: string | undefined, fallbackVal: number): number => {
    if (!Number.isFinite(fallbackVal)) return fallbackVal;
    const scaled = fallbackVal * timeScaleS;
    if (!initialized) {
      initialized = true;
      if (Math.abs(scaled) >= 1e7) {
        if (scaleUnit !== null && rawToken !== undefined) {
          try {
            baseEpochNs = parseRoundedDecimalToNanoseconds(rawToken.trim().replace(',', '.'), scaleUnit);
            return 0;
          } catch {
            // Fall through to float baseline
          }
        }
        baseEpochFloatS = scaled;
        return 0;
      }
      return scaled;
    }
    if (baseEpochNs !== null && scaleUnit !== null && rawToken !== undefined) {
      try {
        const curNs = parseRoundedDecimalToNanoseconds(rawToken.trim().replace(',', '.'), scaleUnit);
        return nanosecondsToSeconds(curNs - baseEpochNs);
      } catch {
        // Fall through to float fallback
      }
    }
    if (baseEpochFloatS !== null) return scaled - baseEpochFloatS;
    return scaled;
  };
}
