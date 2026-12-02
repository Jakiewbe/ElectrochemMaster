const CURRENT_RANGE_DECADES_MA = [
  0.01, 0.1, 1, 10, 100, 1_000, 10_000, 100_000,
] as const;

export function normalizeDecimalToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes(',') && !trimmed.includes('.')) {
    return trimmed.replace(',', '.');
  }
  return trimmed;
}

export function parseLocalizedNumber(raw: string | undefined): number {
  if (raw === undefined) return Number.NaN;
  const normalized = normalizeDecimalToken(raw);
  if (!normalized) return Number.NaN;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : Number.NaN;
}

export function inferDecadeCurrentRangeMa(
  records: readonly { currentA: number }[],
  declaredRangeMa: number | null = null,
): number | null {
  if (declaredRangeMa !== null && declaredRangeMa > 0) return declaredRangeMa;
  let maxAbsMa = 0;
  for (const record of records) {
    const absMa = Math.abs(record.currentA) * 1000;
    if (absMa > maxAbsMa) maxAbsMa = absMa;
  }
  if (maxAbsMa <= 0) return null;
  return (
    CURRENT_RANGE_DECADES_MA.find((decade) => decade >= maxAbsMa) ??
    10 ** Math.ceil(Math.log10(maxAbsMa))
  );
}

export function inferStandardVoltageRangeV(
  records: readonly { voltageV: number }[],
): number | null {
  let maxAbsV = 0;
  for (const record of records) {
    const absV = Math.abs(record.voltageV);
    if (absV > maxAbsV) maxAbsV = absV;
  }
  if (maxAbsV <= 0) return null;
  if (maxAbsV <= 5) return 5;
  if (maxAbsV <= 10) return 10;
  return Math.ceil(maxAbsV);
}

export function parseXmlAttributes(
  source: string,
  transformValue?: (raw: string) => string,
): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([\w:-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    attributes[match[1]] = transformValue ? transformValue(match[2]) : match[2];
  }
  return attributes;
}
