import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import type { CanonicalRowV1, CanonicalStepType, MeasurementResolutionSetV1 } from '../../science/contracts';
import {
  createRowId,
  hashCanonicalDataset,
  hashNormalizationReceipt,
  sha256Hex,
} from '../../science/hash';
import {
  parseDecimalParts,
  ticksToSeconds,
  type DecimalTimeUnit,
} from '../../science/time';
import type { NewareNdaxMetadata } from '../neware/ndax';
import type { NewareCanonicalDataset } from '../contracts';
import { deriveAdapterMeasurementResolution } from '../resolution';

export const CYCLER_TABULAR_PARSER_PROFILE_ID = 'cycler-tabular-v1' as const;
export const CYCLER_TABULAR_PARSER_VERSION = '1.0.0-provisional' as const;

export type CyclerTabularRawRecord = {
  index: number;
  timeNs: bigint;
  stepTimeNs: bigint | null;
  voltageV: number;
  currentA: number;
  vendorStepId: string | null;
  vendorStepType: string | null;
  canonicalStepType: CanonicalStepType;
  temperatureC: number | null;
  chargeCapacityAh: number | null;
  dischargeCapacityAh: number | null;
};

export type CyclerTabularParseResult = {
  records: CyclerTabularRawRecord[];
  metadata: NewareNdaxMetadata;
  sourceFormat: 'xlsx' | 'csv' | 'txt' | 'tsv';
  sourceSheet: string | null;
  timeResolutionNs: bigint;
  hasExplicitStepTime: boolean;
  warnings: string[];
};

type ColumnMap = {
  totalTimeCol: number;
  totalTimeUnit: DecimalTimeUnit;
  stepTimeCol: number;
  stepTimeUnit: DecimalTimeUnit;
  voltageCol: number;
  voltageScale: number;
  currentCol: number;
  currentScale: number;
  stepIdCol: number;
  stepTypeCol: number;
  chgCapCol: number;
  chgCapScale: number;
  dchgCapCol: number;
  dchgCapScale: number;
  genericCapCol: number;
  genericCapScale: number;
  tempCol: number;
};

const TIME_RESOLUTION_CANDIDATES: readonly bigint[] = [
  1_000_000_000n,
  1_000_000n,
  1_000n,
  1n,
];

const CURRENT_RANGE_DECADES_MA = [0.01, 0.1, 1, 10, 100, 1_000, 10_000, 100_000] as const;

export function isZipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function decodeTextBuffer(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  const clean =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(clean);
  } catch {
    return new TextDecoder('gb18030').decode(clean);
  }
}

function normalizeDecimalToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes(',') && !trimmed.includes('.')) {
    return trimmed.replace(',', '.');
  }
  return trimmed;
}

function parseNumber(raw: string | undefined): number {
  if (raw === undefined) return Number.NaN;
  const normalized = normalizeDecimalToken(raw);
  if (!normalized) return Number.NaN;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : Number.NaN;
}

function unitScaleNs(unit: DecimalTimeUnit): bigint {
  switch (unit) {
    case 'ns': return 1n;
    case 'us': return 1_000n;
    case 'ms': return 1_000_000n;
    case 's': return 1_000_000_000n;
    case 'min': return 60_000_000_000n;
    case 'h': return 3_600_000_000_000n;
  }
}

function decimalToNanoseconds(rawValue: string, unit: DecimalTimeUnit): bigint | null {
  const normalized = normalizeDecimalToken(rawValue);
  if (!normalized) return null;
  try {
    const { coefficient, decimalExponent } = parseDecimalParts(normalized);
    const unitNs = unitScaleNs(unit);
    if (decimalExponent >= 0) {
      return coefficient * unitNs * (10n ** BigInt(decimalExponent));
    }
    const divisor = 10n ** BigInt(-decimalExponent);
    const numerator = coefficient * unitNs;
    const quotient = numerator / divisor;
    const remainder = numerator % divisor;
    if (remainder * 2n >= divisor) return quotient + 1n;
    if (-remainder * 2n >= divisor) return quotient - 1n;
    return quotient;
  } catch {
    return null;
  }
}

function parseTimeToNanoseconds(raw: string | undefined, unit: DecimalTimeUnit): bigint | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Match d-hh:mm:ss(.sss) or hh:mm:ss(.sss)
  const hmsMatch = /^(?:(\d+)[-\s]+)?(\d+):(\d{1,2}):(\d{1,2}(?:[.,]\d+)?)$/.exec(trimmed);
  if (hmsMatch) {
    const days = hmsMatch[1] ? BigInt(hmsMatch[1]) : 0n;
    const hours = BigInt(hmsMatch[2]);
    const minutes = BigInt(hmsMatch[3]);
    const secondsNs = decimalToNanoseconds(hmsMatch[4], 's');
    if (secondsNs === null) return null;
    return (
      days * 86_400_000_000_000n +
      hours * 3_600_000_000_000n +
      minutes * 60_000_000_000n +
      secondsNs
    );
  }

  // Fallback for ISO/wall-clock timestamps like 2026-07-18 12:00:00.500
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}[T\s]\d{1,2}:\d{2}/.test(trimmed)) {
    const ms = Date.parse(trimmed.replace(' ', 'T'));
    if (Number.isFinite(ms)) {
      return BigInt(Math.round(ms)) * 1_000_000n;
    }
  }

  return decimalToNanoseconds(trimmed, unit);
}

function inferResolutionNs(nanosecondsList: readonly bigint[]): bigint {
  if (nanosecondsList.length === 0) return 1_000_000n;
  for (const candidate of TIME_RESOLUTION_CANDIDATES) {
    if (nanosecondsList.every((ns) => ns % candidate === 0n)) {
      return candidate;
    }
  }
  return 1n;
}

function normalizeHeader(header: string): string {
  return header.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function detectTimeUnit(header: string): DecimalTimeUnit {
  const lower = normalizeHeader(header);
  if (/(?:\(|\[|\/|\s)(?:ms|毫秒)(?:\)|\]|$|\s)/.test(lower)) return 'ms';
  if (/(?:\(|\[|\/|\s)(?:us|µs|μs|微秒)(?:\)|\]|$|\s)/.test(lower)) return 'us';
  if (/(?:\(|\[|\/|\s)(?:min|mins|分钟|分)(?:\)|\]|$|\s)/.test(lower)) return 'min';
  if (/(?:\(|\[|\/|\s)(?:h|hr|hrs|hour|hours|小时)(?:\)|\]|$|\s)/.test(lower)) return 'h';
  return 's';
}

function detectVoltageScale(header: string): number {
  const lower = normalizeHeader(header);
  if (/(?:\(|\[|\/|\s)(?:mv|毫伏)(?:\)|\]|$|\s)/.test(lower)) return 1e-3;
  if (/(?:\(|\[|\/|\s)(?:uv|µv|μv)(?:\)|\]|$|\s)/.test(lower)) return 1e-6;
  return 1;
}

function detectCurrentScale(header: string): number {
  const lower = normalizeHeader(header);
  if (/(?:\(|\[|\/|\s)(?:ma|毫安)(?:\)|\]|$|\s)/.test(lower)) return 1e-3;
  if (/(?:\(|\[|\/|\s)(?:ua|µa|μa|微安)(?:\)|\]|$|\s)/.test(lower)) return 1e-6;
  return 1;
}

function detectCapacityScale(header: string): number {
  const lower = normalizeHeader(header);
  if (/(?:\(|\[|\/|\s)(?:ah|安时)(?:\)|\]|$|\s)/.test(lower) && !lower.includes('mah')) return 1;
  return 1e-3;
}

function isTotalTimeHeader(lower: string): boolean {
  if (!lower) return false;
  if (
    lower.includes('step') ||
    lower.includes('工步') ||
    lower.includes('单步') ||
    lower.includes('system') ||
    lower.includes('系统') ||
    lower.includes('date') ||
    lower.includes('日期') ||
    lower.includes('start') ||
    lower.includes('end') ||
    lower.includes('开始') ||
    lower.includes('结束') ||
    lower.includes('abs') ||
    lower.includes('绝对')
  ) {
    return false;
  }
  return (
    lower.includes('total time') ||
    lower.includes('total_time') ||
    lower.includes('总时间') ||
    lower.includes('test_time') ||
    lower.includes('test time') ||
    lower.includes('elapsed time') ||
    lower.includes('elapsed_time') ||
    lower.includes('relative time') ||
    lower.includes('prog. time') ||
    lower.includes('测试时间') ||
    lower.includes('运行时间') ||
    /^time(?:\s*[\(/\[].*)?$/.test(lower) ||
    /^时间(?:\s*[\(/\[].*)?$/.test(lower)
  );
}

function isStepTimeHeader(lower: string): boolean {
  return (
    lower.includes('step time') ||
    lower.includes('step_time') ||
    lower.includes('step elapsed') ||
    lower.includes('工步时间') ||
    lower.includes('单步时间') ||
    lower.includes('工步耗时')
  );
}

function isVoltageHeader(lower: string): boolean {
  if (
    lower.includes('stop') ||
    lower.includes('cutoff') ||
    lower.includes('limit') ||
    lower.includes('截止') ||
    lower.includes('上限') ||
    lower.includes('下限') ||
    lower.includes('dq/dv') ||
    lower.includes('dv/dq') ||
    lower.includes('aux') ||
    lower.includes('辅助')
  ) {
    return false;
  }
  return (
    lower.includes('voltage') ||
    lower.includes('电压') ||
    lower.includes('ecell') ||
    lower.includes('ewe') ||
    lower.includes('potential') ||
    /^v(?:\s*[\(/\[].*)?$/.test(lower)
  );
}

function isCurrentHeader(lower: string): boolean {
  if (
    lower.includes('density') ||
    lower.includes('密度') ||
    lower.includes('specific') ||
    lower.includes('比') ||
    lower.includes('limit') ||
    lower.includes('截止') ||
    lower.includes('/g') ||
    /\/cm/.test(lower) ||
    lower.includes('leakage')
  ) {
    return false;
  }
  return (
    lower.includes('current') ||
    lower.includes('电流') ||
    /^<*i>*\s*[\(/\[].*$/.test(lower) ||
    /^i$/.test(lower)
  );
}

function isStepIdHeader(lower: string): boolean {
  if (isStepTimeHeader(lower) || isStepTypeHeader(lower)) return false;
  return (
    lower.includes('step index') ||
    lower.includes('step_index') ||
    lower.includes('step id') ||
    lower.includes('step_id') ||
    lower.includes('step no') ||
    lower.includes('step_no') ||
    lower === 'step' ||
    lower === 'ns' ||
    lower.includes('工步号') ||
    lower.includes('工步序号') ||
    lower === '工步'
  );
}

function isStepTypeHeader(lower: string): boolean {
  return (
    lower.includes('step type') ||
    lower.includes('step_type') ||
    lower.includes('step mode') ||
    lower.includes('工步类型') ||
    lower.includes('工步模式') ||
    lower === 'state' ||
    lower === 'status' ||
    lower === '状态' ||
    lower === 'mode' ||
    lower === '模式'
  );
}

function isSpecificCapacityHeader(lower: string): boolean {
  return lower.includes('/g') || lower.includes('比容量') || lower.includes('specific');
}

function isChargeCapacityHeader(lower: string): boolean {
  if (isSpecificCapacityHeader(lower) || isDischargeCapacityHeader(lower)) return false;
  return (
    (lower.includes('chg') || lower.includes('charge') || lower.includes('充电')) &&
    (lower.includes('cap') || lower.includes('容量') || lower.includes('q'))
  );
}

function isDischargeCapacityHeader(lower: string): boolean {
  if (isSpecificCapacityHeader(lower)) return false;
  return (
    (lower.includes('dchg') || lower.includes('discharge') || lower.includes('放电')) &&
    (lower.includes('cap') || lower.includes('容量') || lower.includes('q'))
  );
}

function isGenericCapacityHeader(lower: string): boolean {
  if (isSpecificCapacityHeader(lower) || isChargeCapacityHeader(lower) || isDischargeCapacityHeader(lower)) {
    return false;
  }
  return lower.includes('capacity') || lower.includes('cap.') || lower === 'cap' || lower.includes('容量');
}

function isTemperatureHeader(lower: string): boolean {
  if (lower.includes('time')) return false;
  return lower.includes('temp') || lower.includes('温度') || /^t\s*[\(/\[].*(?:c|℃)/.test(lower);
}

function matchColumns(headers: readonly string[]): ColumnMap | null {
  let totalTimeCol = -1;
  let totalTimeUnit: DecimalTimeUnit = 's';
  let stepTimeCol = -1;
  let stepTimeUnit: DecimalTimeUnit = 's';
  let voltageCol = -1;
  let voltageScale = 1;
  let currentCol = -1;
  let currentScale = 1;
  let stepIdCol = -1;
  let stepTypeCol = -1;
  let chgCapCol = -1;
  let chgCapScale = 1e-3;
  let dchgCapCol = -1;
  let dchgCapScale = 1e-3;
  let genericCapCol = -1;
  let genericCapScale = 1e-3;
  let tempCol = -1;

  for (let i = 0; i < headers.length; i += 1) {
    const raw = headers[i];
    const lower = normalizeHeader(raw);
    if (!lower) continue;

    if (totalTimeCol === -1 && isTotalTimeHeader(lower)) {
      totalTimeCol = i;
      totalTimeUnit = detectTimeUnit(raw);
    } else if (stepTimeCol === -1 && isStepTimeHeader(lower)) {
      stepTimeCol = i;
      stepTimeUnit = detectTimeUnit(raw);
    } else if (voltageCol === -1 && isVoltageHeader(lower)) {
      voltageCol = i;
      voltageScale = detectVoltageScale(raw);
    } else if (currentCol === -1 && isCurrentHeader(lower)) {
      currentCol = i;
      currentScale = detectCurrentScale(raw);
    } else if (stepIdCol === -1 && isStepIdHeader(lower)) {
      stepIdCol = i;
    } else if (stepTypeCol === -1 && isStepTypeHeader(lower)) {
      stepTypeCol = i;
    } else if (dchgCapCol === -1 && isDischargeCapacityHeader(lower)) {
      dchgCapCol = i;
      dchgCapScale = detectCapacityScale(raw);
    } else if (chgCapCol === -1 && isChargeCapacityHeader(lower)) {
      chgCapCol = i;
      chgCapScale = detectCapacityScale(raw);
    } else if (genericCapCol === -1 && isGenericCapacityHeader(lower)) {
      genericCapCol = i;
      genericCapScale = detectCapacityScale(raw);
    } else if (tempCol === -1 && isTemperatureHeader(lower)) {
      tempCol = i;
    }
  }

  if ((totalTimeCol === -1 && stepTimeCol === -1) || voltageCol === -1 || currentCol === -1) {
    return null;
  }

  return {
    totalTimeCol,
    totalTimeUnit,
    stepTimeCol,
    stepTimeUnit,
    voltageCol,
    voltageScale,
    currentCol,
    currentScale,
    stepIdCol,
    stepTypeCol,
    chgCapCol,
    chgCapScale,
    dchgCapCol,
    dchgCapScale,
    genericCapCol,
    genericCapScale,
    tempCol,
  };
}

function phaseFromStepTypeLabel(label: string | null): CanonicalStepType | null {
  if (!label) return null;
  const lower = label.trim().toLowerCase();
  if (!lower) return null;
  if (
    lower.includes('rest') ||
    lower.includes('ocv') ||
    lower.includes('pause') ||
    lower.includes('静置') ||
    lower.includes('搁置') ||
    lower.includes('开路') ||
    lower.includes('暂停')
  ) {
    return 'rest';
  }
  if (
    lower.includes('dchg') ||
    lower.includes('discharge') ||
    lower.includes('cc_d') ||
    lower.includes('cc d') ||
    lower.includes('cp_d') ||
    lower.includes('cr_d') ||
    lower.includes('cv_d') ||
    lower.includes('放电') ||
    lower.includes('恒流放') ||
    lower.includes('恒压放') ||
    lower.includes('恒功率放')
  ) {
    return 'discharge';
  }
  if (
    lower.includes('chg') ||
    lower.includes('charge') ||
    lower.includes('cc_c') ||
    lower.includes('cc c') ||
    lower.includes('cp_c') ||
    lower.includes('cv_c') ||
    lower.includes('充电') ||
    lower.includes('恒流充') ||
    lower.includes('恒压充')
  ) {
    return 'charge';
  }
  return null;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function extractActiveMassFromRows(rows: readonly (readonly string[])[]): number | null {
  const joinedLines = rows.map((row) => row.join(' '));
  for (const line of joinedLines) {
    const match = /(?:Active\s*Mass|Mass\s*of\s*active\s*material|活性物质质量|活性物质|SCQ)\s*(?:\((mg|g|ug|µg)\)|\[?(mg|g|ug|µg)\]?)?\s*[:=,：\t]?\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(mg|g|ug|µg)?/i.exec(line);
    if (!match) continue;
    const rawNum = parseNumber(match[3]);
    if (!Number.isFinite(rawNum) || rawNum <= 0) continue;
    const unit = (match[4] ?? match[1] ?? match[2] ?? 'mg').toLowerCase();
    if (unit === 'g') return rawNum * 1000;
    if (unit === 'ug' || unit === 'µg') return rawNum / 1000;
    return rawNum;
  }
  return null;
}

function extractRemarkFromRows(rows: readonly (readonly string[])[]): string | null {
  const parts: string[] = [];
  const remarkKeyPattern = /^(?:#\s*)?(?:Remark|备注|Comments?|Test\s*Name|测试名称)\s*$/i;
  for (const row of rows) {
    const nonEmpty = row.map((cell) => cell.trim()).filter(Boolean);
    if (nonEmpty.length === 0) continue;
    if (nonEmpty.length >= 2 && remarkKeyPattern.test(nonEmpty[0])) {
      parts.push(nonEmpty.slice(1).join(' '));
      continue;
    }
    const line = nonEmpty.join(' ');
    const match = /^(?:#\s*)?(?:Remark|备注|Comments?|Test\s*Name|测试名称)\s*[:=,：]\s*(.+)$/i.exec(line);
    if (match?.[1]?.trim()) {
      parts.push(match[1].trim());
    }
  }
  return parts.length > 0 ? parts.join(' | ') : null;
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  if (delimiter === ' ') {
    return line.trim().split(/\s+/).map((cell) => cell.trim());
  }
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      fields.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  fields.push(current.trim());
  return fields;
}

function parseTextRows(
  text: string,
  fileNameHint?: string,
): { table: string[][]; headerRowIndex: number; columns: ColumnMap } {
  const lines = text.split(/\r\n|\n|\r/);
  const lowerName = (fileNameHint ?? '').toLowerCase();
  const delimiters = lowerName.endsWith('.tsv') ? ['\t', ',', ';', ' '] : ['\t', ',', ';', ' '];
  const scanLimit = Math.min(lines.length, 60);

  for (const delimiter of delimiters) {
    for (let i = 0; i < scanLimit; i += 1) {
      const line = lines[i];
      if (!line || !line.trim()) continue;
      const cells = splitDelimitedLine(line, delimiter);
      if (cells.length < 3) continue;
      const matched = matchColumns(cells);
      if (matched) {
        const table = lines.map((rawLine) => (rawLine.trim() ? splitDelimitedLine(rawLine, delimiter) : []));
        return { table, headerRowIndex: i, columns: matched };
      }
    }
  }
  throw new Error('cycler_tabular_header_not_found');
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function xmlAttributes(tagBody: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([\w:-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(tagBody)) !== null) {
    attrs[match[1]] = unescapeXml(match[2]);
  }
  return attrs;
}

function colRefToIndex(ref: string): number {
  const letters = /^[A-Za-z]+/.exec(ref)?.[0]?.toUpperCase() ?? '';
  if (!letters) return -1;
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function extractInlineText(xmlFragment: string): string {
  const cleaned = xmlFragment.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, '');
  let out = '';
  const pattern = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(cleaned)) !== null) {
    out += unescapeXml(match[1]);
  }
  return out;
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const pattern = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) {
    strings.push(extractInlineText(match[1]));
  }
  return strings;
}

function parseWorksheetRows(xml: string, sharedStrings: readonly string[]): string[][] {
  const rows: string[][] = [];
  const rowPattern = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  const cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowPattern.exec(xml)) !== null) {
    const rowBody = rowMatch[1];
    const rowCells: string[] = [];
    let fallbackCol = 0;
    let cellMatch: RegExpExecArray | null;
    cellPattern.lastIndex = 0;

    while ((cellMatch = cellPattern.exec(rowBody)) !== null) {
      const attrs = xmlAttributes(cellMatch[1]);
      const colIndex = attrs.r ? colRefToIndex(attrs.r) : fallbackCol;
      const targetCol = colIndex >= 0 ? colIndex : fallbackCol;
      fallbackCol = targetCol + 1;

      const body = cellMatch[2] ?? '';
      const cellType = attrs.t ?? '';
      let value = '';

      if (cellType === 'inlineStr') {
        const isMatch = /<is\b[^>]*>([\s\S]*?)<\/is>/i.exec(body);
        value = isMatch ? extractInlineText(isMatch[1]) : extractInlineText(body);
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(body);
        const rawV = vMatch ? unescapeXml(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number.parseInt(rawV, 10);
          value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
        } else if (cellType === 'b') {
          value = rawV === '1' ? 'TRUE' : 'FALSE';
        } else if (cellType === 'e') {
          value = '';
        } else {
          value = rawV;
        }
      }

      while (rowCells.length <= targetCol) rowCells.push('');
      rowCells[targetCol] = value.trim();
    }

    if (rowCells.some((cell) => cell !== '')) {
      rows.push(rowCells);
    }
  }
  return rows;
}

function resolveZipTarget(target: string): string {
  const clean = target.replace(/^\/+/, '');
  if (clean.startsWith('xl/')) return clean;
  if (clean.startsWith('../')) return clean.replace(/^\.\.\//, '');
  return `xl/${clean}`;
}

function sheetPriorityScore(name: string): number {
  const lower = name.trim().toLowerCase();
  let score = 0;
  if (
    lower.includes('record') ||
    lower.includes('记录') ||
    lower.includes('detail') ||
    lower.includes('明细') ||
    lower.includes('data') ||
    lower.includes('数据')
  ) {
    score += 10;
  }
  if (
    lower.includes('step') ||
    lower.includes('工步') ||
    lower.includes('cycle') ||
    lower.includes('循环') ||
    lower.includes('summary') ||
    lower.includes('汇总') ||
    lower.includes('stat')
  ) {
    score -= 5;
  }
  return score;
}

async function parseXlsxTable(bytes: Uint8Array): Promise<{
  table: string[][];
  headerRowIndex: number;
  columns: ColumnMap;
  sheetName: string;
  extraMetadataRows: string[][];
}> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  const textByPath = new Map<string, string>();
  try {
    const entries = await reader.getEntries();
    for (const entry of entries) {
      if (entry.directory || !entry.getData) continue;
      const lowerPath = entry.filename.replace(/^\/+/, '').toLowerCase();
      if (
        lowerPath === 'xl/workbook.xml' ||
        lowerPath === 'xl/_rels/workbook.xml.rels' ||
        lowerPath === 'xl/sharedstrings.xml' ||
        lowerPath.startsWith('xl/worksheets/')
      ) {
        textByPath.set(lowerPath, await entry.getData(new TextWriter()));
      }
    }
  } finally {
    await reader.close();
  }

  const sharedStringsXml = textByPath.get('xl/sharedstrings.xml');
  const sharedStrings = sharedStringsXml ? parseSharedStringsXml(sharedStringsXml) : [];
  const workbookXml = textByPath.get('xl/workbook.xml');
  const relsXml = textByPath.get('xl/_rels/workbook.xml.rels');

  const relTargets = new Map<string, string>();
  if (relsXml) {
    const relPattern = /<Relationship\b([^>]+?)\/?>(?:<\/Relationship>)?/gi;
    let relMatch: RegExpExecArray | null;
    while ((relMatch = relPattern.exec(relsXml)) !== null) {
      const attrs = xmlAttributes(relMatch[1]);
      if (attrs.Id && attrs.Target) {
        relTargets.set(attrs.Id, resolveZipTarget(attrs.Target).toLowerCase());
      }
    }
  }

  const orderedSheets: Array<{ name: string; path: string }> = [];
  if (workbookXml) {
    const sheetPattern = /<sheet\b([^>]+?)\/?>(?:<\/sheet>)?/gi;
    let sheetMatch: RegExpExecArray | null;
    while ((sheetMatch = sheetPattern.exec(workbookXml)) !== null) {
      const attrs = xmlAttributes(sheetMatch[1]);
      const name = attrs.name ?? `Sheet${orderedSheets.length + 1}`;
      const relId = attrs['r:id'] ?? attrs.id ?? '';
      const target = relTargets.get(relId);
      if (target && textByPath.has(target)) {
        orderedSheets.push({ name, path: target });
      }
    }
  }

  if (orderedSheets.length === 0) {
    const fallbackPaths = [...textByPath.keys()]
      .filter((path) => path.startsWith('xl/worksheets/') && path.endsWith('.xml'))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    fallbackPaths.forEach((path, idx) => orderedSheets.push({ name: `Sheet${idx + 1}`, path }));
  }

  if (orderedSheets.length === 0) {
    throw new Error('cycler_tabular_xlsx_no_worksheets');
  }

  const parsedSheets = orderedSheets.map((sheet) => {
    const xml = textByPath.get(sheet.path) ?? '';
    const table = parseWorksheetRows(xml, sharedStrings);
    let headerRowIndex = -1;
    let columns: ColumnMap | null = null;
    const scanLimit = Math.min(table.length, 50);
    for (let i = 0; i < scanLimit; i += 1) {
      const matched = matchColumns(table[i]);
      if (matched) {
        headerRowIndex = i;
        columns = matched;
        break;
      }
    }
    return {
      name: sheet.name,
      table,
      headerRowIndex,
      columns,
      score: sheetPriorityScore(sheet.name),
    };
  });

  const validSheets = parsedSheets.filter(
    (sheet): sheet is typeof sheet & { columns: ColumnMap } =>
      sheet.columns !== null && sheet.headerRowIndex >= 0,
  );
  if (validSheets.length === 0) {
    throw new Error('cycler_tabular_header_not_found');
  }

  validSheets.sort((left, right) => right.score - left.score);
  const selected = validSheets[0];
  const extraMetadataRows = parsedSheets
    .filter((sheet) => sheet !== selected && sheet.columns === null)
    .flatMap((sheet) => sheet.table.slice(0, 60));

  return {
    table: selected.table,
    headerRowIndex: selected.headerRowIndex,
    columns: selected.columns,
    sheetName: selected.name,
    extraMetadataRows,
  };
}

function inferCurrentRangeMa(records: readonly CyclerTabularRawRecord[]): number | null {
  let maxAbsMa = 0;
  for (const record of records) {
    const absMa = Math.abs(record.currentA) * 1000;
    if (absMa > maxAbsMa) maxAbsMa = absMa;
  }
  if (maxAbsMa <= 0) return null;
  return CURRENT_RANGE_DECADES_MA.find((decade) => decade >= maxAbsMa) ?? 10 ** Math.ceil(Math.log10(maxAbsMa));
}

function inferVoltageRangeV(records: readonly CyclerTabularRawRecord[]): number | null {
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

export async function parseCyclerTabular(
  input: ArrayBuffer | Uint8Array,
  fileNameHint = 'data.csv',
): Promise<CyclerTabularParseResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const lowerName = fileNameHint.toLowerCase();
  const isXlsx = isZipBytes(bytes) || lowerName.endsWith('.xlsx');

  let table: string[][];
  let headerRowIndex: number;
  let columns: ColumnMap;
  let sourceSheet: string | null = null;
  let extraMetadataRows: string[][] = [];
  let sourceFormat: CyclerTabularParseResult['sourceFormat'] = 'csv';

  if (isXlsx) {
    const xlsx = await parseXlsxTable(bytes);
    table = xlsx.table;
    headerRowIndex = xlsx.headerRowIndex;
    columns = xlsx.columns;
    sourceSheet = xlsx.sheetName;
    extraMetadataRows = xlsx.extraMetadataRows;
    sourceFormat = 'xlsx';
  } else {
    const text = decodeTextBuffer(bytes);
    const parsed = parseTextRows(text, fileNameHint);
    table = parsed.table;
    headerRowIndex = parsed.headerRowIndex;
    columns = parsed.columns;
    sourceFormat = lowerName.endsWith('.tsv') ? 'tsv' : lowerName.endsWith('.txt') ? 'txt' : 'csv';
  }

  const metadataRows = [...table.slice(0, headerRowIndex), ...extraMetadataRows];
  const activeMassMg = extractActiveMassFromRows(metadataRows);
  const remark = extractRemarkFromRows(metadataRows);

  const records: CyclerTabularRawRecord[] = [];
  const usedStepTimeOnly = columns.totalTimeCol === -1;
  let accumulatedBaseNs = 0n;
  let prevStepNs = 0n;
  let prevStepKey: string | null = null;

  for (let rowIdx = headerRowIndex + 1; rowIdx < table.length; rowIdx += 1) {
    const cells = table[rowIdx];
    if (!cells || cells.length === 0) continue;

    const voltageRaw = parseNumber(cells[columns.voltageCol]);
    const currentRaw = parseNumber(cells[columns.currentCol]);
    if (!Number.isFinite(voltageRaw) || !Number.isFinite(currentRaw)) continue;

    const vendorStepId = columns.stepIdCol !== -1 ? (cells[columns.stepIdCol]?.trim() || null) : null;
    const vendorStepType = columns.stepTypeCol !== -1 ? (cells[columns.stepTypeCol]?.trim() || null) : null;
    const labelPhase = phaseFromStepTypeLabel(vendorStepType);
    const rawCurrentA = currentRaw * columns.currentScale;

    let canonicalStepType: CanonicalStepType;
    let currentA: number;
    if (labelPhase === 'rest') {
      canonicalStepType = 'rest';
      currentA = 0;
    } else if (labelPhase === 'discharge') {
      canonicalStepType = 'discharge';
      currentA = rawCurrentA === 0 ? 0 : -Math.abs(rawCurrentA);
    } else if (labelPhase === 'charge') {
      canonicalStepType = 'charge';
      currentA = rawCurrentA === 0 ? 0 : Math.abs(rawCurrentA);
    } else if (Math.abs(rawCurrentA) <= 1e-9) {
      canonicalStepType = 'rest';
      currentA = 0;
    } else if (rawCurrentA > 0) {
      canonicalStepType = 'charge';
      currentA = rawCurrentA;
    } else {
      canonicalStepType = 'discharge';
      currentA = rawCurrentA;
    }

    const stepTimeNs =
      columns.stepTimeCol !== -1
        ? parseTimeToNanoseconds(cells[columns.stepTimeCol], columns.stepTimeUnit)
        : null;
    let timeNs: bigint | null = null;
    if (!usedStepTimeOnly) {
      timeNs = parseTimeToNanoseconds(cells[columns.totalTimeCol], columns.totalTimeUnit);
    } else if (stepTimeNs !== null) {
      const stepKey = `${vendorStepId ?? ''}\0${canonicalStepType}`;
      if (prevStepKey !== null && (stepKey !== prevStepKey || stepTimeNs < prevStepNs)) {
        accumulatedBaseNs += prevStepNs;
      }
      prevStepKey = stepKey;
      prevStepNs = stepTimeNs;
      timeNs = accumulatedBaseNs + stepTimeNs;
    }
    if (timeNs === null) continue;

    const tempRaw = columns.tempCol !== -1 ? parseNumber(cells[columns.tempCol]) : Number.NaN;
    const chgCapRaw = columns.chgCapCol !== -1 ? parseNumber(cells[columns.chgCapCol]) : Number.NaN;
    const dchgCapRaw = columns.dchgCapCol !== -1 ? parseNumber(cells[columns.dchgCapCol]) : Number.NaN;
    const genericCapRaw = columns.genericCapCol !== -1 ? parseNumber(cells[columns.genericCapCol]) : Number.NaN;

    let chargeCapacityAh: number | null = Number.isFinite(chgCapRaw) ? chgCapRaw * columns.chgCapScale : null;
    let dischargeCapacityAh: number | null = Number.isFinite(dchgCapRaw) ? dchgCapRaw * columns.dchgCapScale : null;
    if (chargeCapacityAh === null && dischargeCapacityAh === null && Number.isFinite(genericCapRaw)) {
      const capAh = Math.abs(genericCapRaw * columns.genericCapScale);
      if (canonicalStepType === 'charge') chargeCapacityAh = capAh;
      else if (canonicalStepType === 'discharge') dischargeCapacityAh = capAh;
    }

    records.push({
      index: records.length,
      timeNs,
      stepTimeNs,
      voltageV: normalizeZero(voltageRaw * columns.voltageScale),
      currentA: normalizeZero(currentA),
      vendorStepId,
      vendorStepType,
      canonicalStepType,
      temperatureC: Number.isFinite(tempRaw) ? tempRaw : null,
      chargeCapacityAh,
      dischargeCapacityAh,
    });
  }

  if (records.length === 0) {
    throw new Error('cycler_tabular_contains_no_valid_records');
  }

  const resolutionSamples: bigint[] = [];
  for (const record of records) {
    resolutionSamples.push(record.timeNs);
    if (record.stepTimeNs !== null) {
      resolutionSamples.push(record.stepTimeNs);
    }
  }
  const timeResolutionNs = inferResolutionNs(resolutionSamples);
  const hasExplicitStepTime =
    columns.stepTimeCol !== -1 && records.some((record) => record.stepTimeNs !== null);
  const warnings = [
    `Tabular cycler export (${sourceFormat.toUpperCase()}) normalized via provisional column mapping.`,
  ];
  if (usedStepTimeOnly) {
    warnings.push('Total time column was absent; cumulative time was reconstructed from Step Time transitions.');
  }

  return {
    records,
    sourceFormat,
    sourceSheet,
    timeResolutionNs,
    hasExplicitStepTime,
    metadata: {
      parserProfileId: CYCLER_TABULAR_PARSER_PROFILE_ID,
      parserProfileVersion: CYCLER_TABULAR_PARSER_VERSION,
      approvalState: 'provisional',
      instrumentId: 'TabularCycler',
      channelId: null,
      testId: null,
      testGuid: null,
      clientVersion: null,
      serverVersion: null,
      firmwareVersion: null,
      activeMassMg,
      remark,
      currentRangeMa: inferCurrentRangeMa(records),
      voltageRangeV: inferVoltageRangeV(records),
      sourceTimeResolutionNs: timeResolutionNs,
      programSteps: [],
    },
    warnings,
  };
}

export async function normalizeCyclerTabular(
  input: ArrayBuffer | Uint8Array,
  sourceFileId: string,
): Promise<NewareCanonicalDataset> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const sourceFileHash = sha256Hex(bytes);
  const parsed = await parseCyclerTabular(bytes, sourceFileId);
  const timeResolutionNs = parsed.timeResolutionNs;
  const firstTick = parsed.records[0].timeNs / timeResolutionNs;

  let segmentOrdinal = -1;
  let prevVendorStepId: string | null = null;
  let prevStepType: CanonicalStepType | null = null;
  let prevStepTimeNs: bigint | null = null;
  let prevCurrentA: number | null = null;
  let groupStartTick: bigint | null = firstTick;

  const rows: CanonicalRowV1[] = [];
  for (let i = 0; i < parsed.records.length; i += 1) {
    const record = parsed.records[i];
    const rawTick = record.timeNs / timeResolutionNs;
    const prevRawTick = i > 0 ? parsed.records[i - 1].timeNs / timeResolutionNs : rawTick;
    const stepTimeReset =
      prevStepTimeNs !== null &&
      record.stepTimeNs !== null &&
      record.stepTimeNs < prevStepTimeNs;
    const samePolarityCurrentJump =
      record.vendorStepId === null &&
      record.stepTimeNs === null &&
      prevCurrentA !== null &&
      (record.canonicalStepType === 'charge' || record.canonicalStepType === 'discharge') &&
      Math.sign(record.currentA) === Math.sign(prevCurrentA) &&
      Math.min(Math.abs(record.currentA), Math.abs(prevCurrentA)) > 1e-9 &&
      Math.max(Math.abs(record.currentA), Math.abs(prevCurrentA)) /
        Math.min(Math.abs(record.currentA), Math.abs(prevCurrentA)) >= 1.5;
    const stepChanged =
      segmentOrdinal < 0 ||
      record.vendorStepId !== prevVendorStepId ||
      record.canonicalStepType !== prevStepType ||
      stepTimeReset ||
      samePolarityCurrentJump;
    if (stepChanged) {
      segmentOrdinal += 1;
      prevVendorStepId = record.vendorStepId;
      prevStepType = record.canonicalStepType;
      if (record.stepTimeNs !== null && record.stepTimeNs >= 0n) {
        const stepTimeTicks = record.stepTimeNs / timeResolutionNs;
        groupStartTick = rawTick >= stepTimeTicks ? rawTick - stepTimeTicks : 0n;
      } else if (i === 0 || rawTick === prevRawTick) {
        groupStartTick = rawTick;
      } else {
        groupStartTick = null;
      }
    }
    prevStepTimeNs = record.stepTimeNs;
    prevCurrentA = record.currentA;

    const elapsedTimeTicks = rawTick - firstTick;
    const stepElapsedTimeTicks = groupStartTick === null ? null : rawTick - groupStartTick;
    const source = {
      sourceFileId,
      sourceFileHash,
      instrumentId: parsed.metadata.instrumentId,
      channelId: parsed.metadata.channelId,
      sourceStream: `tabular:${parsed.sourceFormat}`,
      sourceSheet: parsed.sourceSheet,
      sourceRowIndex: BigInt(i),
      sourceRecordSequence: BigInt(i),
      parserVersion: parsed.metadata.parserProfileVersion,
    };

    const netCapacityAh =
      record.chargeCapacityAh !== null || record.dischargeCapacityAh !== null
        ? (record.chargeCapacityAh ?? 0) - (record.dischargeCapacityAh ?? 0)
        : null;

    rows.push({
      ...source,
      elapsedTimeTicks,
      stepElapsedTimeTicks,
      timeResolutionNs,
      recordSequence: BigInt(i),
      elapsedTimeS: ticksToSeconds(elapsedTimeTicks, timeResolutionNs),
      rowId: createRowId(source),
      voltageV: record.voltageV,
      currentA: record.currentA,
      temperatureC: record.temperatureC,
      vendorStepId: record.vendorStepId ?? String(segmentOrdinal),
      vendorStepType:
        record.vendorStepType ??
        (record.canonicalStepType === 'rest'
          ? 'Rest'
          : record.canonicalStepType === 'discharge'
            ? 'CC_DChg'
            : 'CC_Chg'),
      analysisStepId: `tabular-step-${segmentOrdinal}`,
      canonicalStepType: record.canonicalStepType,
      chargeCapacityAh: record.chargeCapacityAh,
      dischargeCapacityAh: record.dischargeCapacityAh,
      netCapacityAh,
    });
  }

  const measurementResolution: MeasurementResolutionSetV1 = deriveAdapterMeasurementResolution(parsed.metadata);
  return {
    rows,
    metadata: parsed.metadata,
    sourceFileHash,
    canonicalDatasetHash: hashCanonicalDataset(rows),
    normalizationReceiptHash: hashNormalizationReceipt({
      sourceFileHash,
      parserVersion: parsed.metadata.parserProfileVersion,
      vendorProfileId: parsed.metadata.parserProfileId,
      vendorProfileVersion: parsed.metadata.parserProfileVersion,
      unitEvidence: {
        voltage: 'Tabular voltage column normalized to V (mV scaled by 1e-3).',
        current: 'Tabular current column normalized to A (mA by 1e-3, uA by 1e-6).',
        capacity: 'Tabular capacity columns normalized to Ah when present.',
      },
      signEvidence:
        'Current polarity normalized against Step Type (discharge -> negative, charge -> positive, rest/OCV -> 0).',
      timeEvidence: `Tabular timestamps parsed to exact ${timeResolutionNs.toString()} ns integer ticks.`,
      capacityEvidence: 'Charge/discharge capacity columns preserved separately when present.',
      resolutionEvidence: measurementResolution,
    }),
    warnings: parsed.warnings,
  };
}
