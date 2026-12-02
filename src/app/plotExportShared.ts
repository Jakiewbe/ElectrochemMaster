import type { ReportRowV1 } from './reportExport';

export type WidePairV1 = {
  xHeader: string;
  yHeader: string;
  xValues: Array<number | null>;
  yValues: Array<number | null>;
};

export function compareNullableNumber(left: number | null, right: number | null): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
}

export function uniqueSamplePrefix(
  fileName: string,
  sourceId: string,
  seen: Map<string, number>,
): string {
  const base = fileName.trim() || sourceId.trim() || 'sample';
  const count = (seen.get(base) ?? 0) + 1;
  seen.set(base, count);
  return count === 1 ? base : `${base} [${count}]`;
}

export function wideRows(pairs: readonly WidePairV1[]): ReportRowV1[] {
  const rowCount = pairs.reduce(
    (maximum, pair) => Math.max(maximum, pair.xValues.length, pair.yValues.length),
    0,
  );
  return Array.from({ length: rowCount }, (_, rowIndex) => {
    const row: ReportRowV1 = {};
    for (const pair of pairs) {
      row[pair.xHeader] = pair.xValues[rowIndex] ?? null;
      row[pair.yHeader] = pair.yValues[rowIndex] ?? null;
    }
    return row;
  });
}
