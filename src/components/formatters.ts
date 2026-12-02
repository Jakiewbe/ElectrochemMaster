/**
 * Shared UI display formatters used across EIS, Cross-Modal, and Pulse workbenches.
 */

export function formatCompactNumber(
  value: number | null | undefined,
  digits = 4,
  lowThreshold = 1e-3,
  highThreshold = 1e5,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs !== 0 && (abs < lowThreshold || abs >= highThreshold)) {
    return value.toExponential(digits - 1);
  }
  return Number(value.toPrecision(digits)).toString();
}

export function formatLocalizedNumber(value: number | null | undefined, digits = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: digits }).format(value);
}

export function formatScientificLocalized(value: number | null | undefined, digits = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const absolute = Math.abs(value);
  if (absolute !== 0 && (absolute < 0.001 || absolute >= 10_000)) {
    return value.toExponential(Math.max(0, digits - 1));
  }
  return formatLocalizedNumber(value, digits);
}

export function formatOverpotentialMv(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${formatLocalizedNumber(value * 1000, 4)} mV`;
}

export function formatPotentialV(value: number | null | undefined, decimals = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toFixed(decimals)} V`;
}

export function formatPercentRatio(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${formatLocalizedNumber(value * 100, digits)}%`;
}

export function formatResistanceOhm(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const absolute = Math.abs(value);
  if (absolute > 0 && absolute < 1) return `${formatLocalizedNumber(value * 1000, 4)} mΩ`;
  if (absolute >= 1000) return `${formatLocalizedNumber(value / 1000, 4)} kΩ`;
  return `${formatLocalizedNumber(value, 4)} Ω`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function formatShortHash(hash: string): string {
  return `${hash.slice(0, 10)}…${hash.slice(-8)}`;
}

export function formatShortFileName(fileName: string, maximum = 28): string {
  if (fileName.length <= maximum) return fileName;
  const extensionIndex = fileName.lastIndexOf('.');
  const extension = extensionIndex >= 0 ? fileName.slice(extensionIndex) : '';
  return `${fileName.slice(0, Math.max(6, maximum - extension.length - 1))}…${extension}`;
}

export function fileBaseName(filePath: string): string {
  return filePath.replace(/^.*[\\/]/, '');
}
