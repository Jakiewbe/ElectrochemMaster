import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { parseBiologicMpt } from '../biologic/mpt';
import { normalizeLandCex } from '../land/cex';
import { parseNewareNdax } from '../neware/ndax';
import { normalizeDecimalToken, parseLocalizedNumber, parseXmlAttributes } from '../shared';
import { isZipBytes, parseCyclerTabular } from '../tabular/cyclerTabular';
import {
  detectBranchCvHoldTail,
  type CapacityAccumulationConvention,
  type CycleBranchTrace,
  type CycleNumberSource,
  type CyclePolarity,
  type CyclingDataset,
  type CyclingDatasetMetadata,
  type CyclingSourceFormat,
} from '../../science/cycling';
import { sha256Hex } from '../../science/hash';
import { median } from '../../science/math/statistics';

type RawPhase = 'charge' | 'discharge' | 'rest';

interface NormalizedCyclingSample {
  timeS: number; stepTimeS: number | null; voltageV: number; currentMa: number;
  phase: RawPhase; stepOrdinal: number; stepToken: string; isExplicitCvStep: boolean;
  explicitCycle: number | null; rawQChgMah: number | null; rawQDchgMah: number | null;
}

interface ActiveStepSegment {
  polarity: CyclePolarity; stepOrdinal: number; stepToken: string; isExplicitCvStep: boolean;
  explicitCycle: number | null; lastPrecedingRestTimeS: number | null; samples: NormalizedCyclingSample[];
}

interface LogicalHalfCycle { cycleNumber: number; polarity: CyclePolarity; segments: ActiveStepSegment[]; }

interface TabularColumnMap {
  cycleCol: number; stepIdCol: number; stepTypeCol: number;
  totalTimeCol: number; totalTimeScaleS: number; stepTimeCol: number; stepTimeScaleS: number;
  voltageCol: number; voltageScaleV: number; currentCol: number; currentScaleMa: number;
  chgCapCol: number; chgCapScaleMah: number; dchgCapCol: number; dchgCapScaleMah: number;
  genericCapCol: number; genericCapScaleMah: number;
}

export function normalizeCyclingSourcePath(fileName: string): string {
  return fileName.trim().replace(/\\/g, '/');
}

export function deriveCyclingDatasetId(fileName: string): string {
  const normalizedPath = normalizeCyclingSourcePath(fileName).toLowerCase() || 'unnamed_cycling_dataset';
  return `cyc-${sha256Hex(`cycling-dataset-id-v1\0${normalizedPath}`).slice(0, 16)}`;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

function arrayMin(values: readonly number[]): number {
  let min = Infinity;
  for (let i = 0; i < values.length; i += 1) {
    if (values[i] < min) min = values[i];
  }
  return min;
}

function decodeTextPreview(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  const clean = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(clean);
  } catch {
    return new TextDecoder('gb18030').decode(clean);
  }
}

function isBiologicHeader(bytes: Uint8Array): boolean {
  const head = decodeTextPreview(bytes.subarray(0, Math.min(bytes.length, 256)));
  return head.replace(/^\uFEFF/, '').trimStart().startsWith('EC-Lab ASCII FILE');
}

function isLandCexMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 16 && bytes[0] === 0x10 && bytes[1] === 0x11 && bytes[2] === 0x09 && bytes[3] === 0x88;
}

function canonicalToRawPhase(stepType: string, currentMa: number): RawPhase {
  if (stepType === 'charge' || stepType === 'discharge' || stepType === 'rest') return stepType;
  return Math.abs(currentMa) <= 1e-6 ? 'rest' : currentMa > 0 ? 'charge' : 'discharge';
}

function phaseFromStepLabel(label: string | null, currentMa: number): { phase: RawPhase; isExplicitCv: boolean } {
  const norm = (label ?? '').trim().toLowerCase();
  const isExplicitCv = /^cv([_\-\s]|$)|constant\s*voltage|恒压/.test(norm);
  if (norm.includes('rest') || norm.includes('ocv') || norm.includes('pause') || norm.includes('stop') || norm === 'sim' || norm.includes('静置') || norm.includes('搁置')) {
    return { phase: 'rest', isExplicitCv: false };
  }
  if (norm.includes('dchg') || norm.includes('disch') || norm.includes('dc_d') || norm.includes('放电')) return { phase: 'discharge', isExplicitCv };
  if (norm.includes('chg') || norm.includes('charg') || norm.includes('充电')) return { phase: 'charge', isExplicitCv };
  if (Math.abs(currentMa) <= 1e-6) return { phase: 'rest', isExplicitCv: false };
  return { phase: currentMa > 0 ? 'charge' : 'discharge', isExplicitCv };
}

function extractBiologicSidecarColumns(bytes: Uint8Array, expectedCount: number): {
  explicitCycles: Array<number | null> | null;
  singleCapMah: Array<number | null> | null;
} {
  const lines = decodeTextPreview(bytes).split(/\r\n|\n|\r/);
  let headerLineCount: number | null = null;
  for (let i = 1; i < Math.min(lines.length, 15); i += 1) {
    const m = /^Nb header lines\s*:\s*(\d+)/i.exec(lines[i].trim());
    if (m) { headerLineCount = Number(m[1]); break; }
  }
  if (headerLineCount === null || headerLineCount < 2) return { explicitCycles: null, singleCapMah: null };
  let headerIdx = headerLineCount - 1;
  if (headerIdx >= lines.length) return { explicitCycles: null, singleCapMah: null };
  if (lines[headerIdx].trim() === '' && headerIdx + 1 < lines.length) headerIdx += 1;

  const headerLine = lines[headerIdx];
  const preferTab = headerLine.includes('\t');
  const splitRow = (row: string) => (preferTab ? row.replace(/\r$/, '').split('\t') : row.trim().split(/\s+/));
  const headers = splitRow(headerLine).map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
  const findCol = (names: string[]) => headers.findIndex((h) => names.includes(h));

  const timeCol = findCol(['time/s', 'time/ms', 'time/min', 'time/h']);
  const voltCol = findCol(['ewe/v', 'ecell/v', '<ewe>/v', 'ewe/mv', 'ecell/mv', '<ewe>/mv']);
  const curCol = findCol(['<i/ma>', '<i >/ma', '<i>/ma', 'i/ma', '<i>/a', 'i/a', '<i>/ua', 'i/ua', '<i>/µa', 'i/µa']);
  const cycleCol = findCol(['cycle number', 'cycle_number', 'cycle', 'half cycle']);
  const isHalfCycleCol = cycleCol !== -1 && headers[cycleCol] === 'half cycle';
  const singleCapCol = findCol(['q charge/discharge/ma.h', 'q charge/discharge/mah', 'capacity/ma.h', 'capacity/mah']);

  if ((cycleCol === -1 && singleCapCol === -1) || timeCol === -1 || voltCol === -1 || curCol === -1) {
    return { explicitCycles: null, singleCapMah: null };
  }

  const explicitCycles: Array<number | null> = [];
  const singleCapMah: Array<number | null> = [];
  for (let idx = headerIdx + 1; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    if (!raw || raw.trim() === '') continue;
    const cells = splitRow(raw);
    const tTok = normalizeDecimalToken(cells[timeCol] ?? '');
    if (!tTok) continue;
    if (!Number.isFinite(Number(tTok)) || !Number.isFinite(parseLocalizedNumber(cells[voltCol])) || !Number.isFinite(parseLocalizedNumber(cells[curCol]))) {
      continue;
    }
    if (cycleCol !== -1) {
      const cVal = parseLocalizedNumber(cells[cycleCol]);
      explicitCycles.push(Number.isFinite(cVal) ? (isHalfCycleCol ? Math.floor(Math.max(0, cVal) / 2) + 1 : Math.trunc(cVal)) : null);
    }
    if (singleCapCol !== -1) {
      const qVal = parseLocalizedNumber(cells[singleCapCol]);
      singleCapMah.push(Number.isFinite(qVal) ? Math.abs(qVal) : null);
    }
  }

  return {
    explicitCycles: cycleCol !== -1 && explicitCycles.length === expectedCount ? explicitCycles : null,
    singleCapMah: singleCapCol !== -1 && singleCapMah.length === expectedCount ? singleCapMah : null,
  };
}

const EXPLICIT_CYCLE_HEADERS = new Set([
  'cycle', 'cycle index', 'cycle number', 'cycle no', 'cycle id', 'cycle num',
  'cyc', 'cycles', '循环', '循环号', '循环序号', '循环次数', '圈数', '周次',
]);

const normHeader = (raw: string) => raw.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ' ');

function isExplicitCycleHeader(raw: string): boolean {
  return EXPLICIT_CYCLE_HEADERS.has(normHeader(raw).replace(/[()[\]{}#]/g, ' ').replace(/[\s_\-/]+/g, ' ').trim());
}

function detectTimeScaleS(lower: string): number {
  if (/(?:\(|\[|\/|\s|_)(?:ms|毫秒)(?:\)|\]|$|\s|_)/.test(lower)) return 1e-3;
  if (/(?:\(|\[|\/|\s|_)(?:us|µs|μs|微秒)(?:\)|\]|$|\s|_)/.test(lower)) return 1e-6;
  if (/(?:\(|\[|\/|\s|_)(?:min|mins|分钟|分)(?:\)|\]|$|\s|_)/.test(lower)) return 60;
  if (/(?:\(|\[|\/|\s|_)(?:h|hr|hrs|hour|hours|小时)(?:\)|\]|$|\s|_)/.test(lower)) return 3600;
  return 1;
}

function detectVoltageScaleV(lower: string): number {
  if (/(?:\(|\[|\/|\s|_)(?:mv|毫伏)(?:\)|\]|$|\s|_)/.test(lower)) return 1e-3;
  if (/(?:\(|\[|\/|\s|_)(?:uv|µv|μv)(?:\)|\]|$|\s|_)/.test(lower)) return 1e-6;
  return 1;
}

function detectCurrentScaleMa(lower: string): number {
  if (/(?:\(|\[|\/|\s|_)(?:ua|µa|μa|微安)(?:\)|\]|$|\s|_)/.test(lower)) return 1e-3;
  if (/(?:\(|\[|\/|\s|_)(?:ma|毫安)(?:\)|\]|$|\s|_)/.test(lower)) return 1;
  return 1000;
}

function detectCapScaleMah(lower: string): number {
  if (/(?:\(|\[|\/|\s|_)(?:ah|安时)(?:\)|\]|$|\s|_)/.test(lower) && !lower.includes('mah')) return 1000;
  if (/(?:\(|\[|\/|\s|_)(?:c|as|库仑)(?:\)|\]|$|\s|_)/.test(lower)) return 1 / 3.6;
  return 1;
}

function scoreTotalTimeHeader(lower: string): number {
  if (/step|工步|单步|system|系统|date|日期|timestamp|绝对|实时|chg|charge|dchg|disch|充电|放电|rest|静置|搁置/.test(lower)) return 0;
  if (/^t[\s_]*(?:\(|\[|\/|_)[\s]*(?:s|sec|secs|ms|us|µs|μs|min|mins|h|hr|hrs|hour|hours)(?:\)|\]|$|\s|_)/i.test(lower)) return 3;
  if (lower.includes('prog. time') || lower.includes('prog time') || lower.includes('program time') || lower.includes('record time') || lower.includes('total time') || lower.includes('total_time') || lower.includes('test time') || lower.includes('test_time') || lower.includes('elapsed time') || lower.includes('elapsed_time') || lower.includes('relative time') || lower.includes('time_s') || lower.includes('time_min') || lower.includes('time_h') || lower.includes('总时间') || lower.includes('测试时间') || lower.includes('运行时间') || lower.includes('记录时间') || /^time(?:\s*[(/\[_].*)?$/.test(lower) || /^时间(?:\s*[(/\[_].*)?$/.test(lower)) {
    return 3;
  }
  return lower.includes('time') || lower.includes('时间') ? 1 : 0;
}

function scoreCurrentHeader(lower: string): number {
  if (lower.includes('/g') || /\/cm/.test(lower) || lower.includes('g-1') || lower.includes('g⁻¹')) return 0;
  const spaced = lower.replace(/[_\-()/[\]]+/g, ' ');
  if (/density|specific|leakage|leak|auxiliary|aux|limit|cutoff|stop|target|range|error|(?:\b|_)set(?:[\s_]*current|\b)|密度|比|漏|辅助|设定|量程|截止|保护/.test(spaced)) return 0;
  const base = lower.replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/\/.*$/, '').replace(/[_\-]+/g, ' ').trim().replace(new RegExp('(?:^|\\s)(?:ua|µa|μa|ma|a|amp|amps|微安|毫安|安培|安)$'), '').trim();
  if (base === 'current' || base === '电流' || base === 'i' || base === '<i>' || base === '<i >') return 3;
  if (base === 'test current' || base === 'measured current' || base === 'cell current' || base === '测试电流' || base === '实测电流') return 2;
  if (lower.includes('current') || lower.includes('电流') || /^<*i>*\s*[(/\[_].*$/.test(lower)) return 1;
  return 0;
}

function matchCyclingTabularColumns(cells: readonly string[]): TabularColumnMap | null {
  const m: TabularColumnMap = {
    cycleCol: -1, stepIdCol: -1, stepTypeCol: -1,
    totalTimeCol: -1, totalTimeScaleS: 1, stepTimeCol: -1, stepTimeScaleS: 1,
    voltageCol: -1, voltageScaleV: 1, currentCol: -1, currentScaleMa: 1000,
    chgCapCol: -1, chgCapScaleMah: 1, dchgCapCol: -1, dchgCapScaleMah: 1, genericCapCol: -1, genericCapScaleMah: 1,
  };
  let bestTimePrio = 0;
  let bestCurPrio = 0;

  for (let idx = 0; idx < cells.length; idx += 1) {
    const raw = cells[idx] ?? '';
    const lower = normHeader(raw);
    if (!lower) continue;

    if (m.cycleCol === -1 && isExplicitCycleHeader(raw)) { m.cycleCol = idx; continue; }
    if (m.stepTimeCol === -1 && (lower.includes('step time') || lower.includes('step_time') || lower.includes('step elapsed') || lower.includes('工步时间') || lower.includes('单步时间') || lower.includes('工步耗时') || lower.includes('步时间'))) {
      m.stepTimeCol = idx; m.stepTimeScaleS = detectTimeScaleS(lower); continue;
    }
    if (m.stepTypeCol === -1 && (lower.includes('step type') || lower.includes('step_type') || lower.includes('step mode') || lower.includes('step name') || lower.includes('工步类型') || lower.includes('工步模式') || lower === 'state' || lower === 'status' || lower === '状态' || lower === 'mode' || lower === '模式')) {
      m.stepTypeCol = idx; continue;
    }
    if (m.stepIdCol === -1 && (lower.includes('step index') || lower.includes('step_index') || lower.includes('step id') || lower.includes('step_id') || lower.includes('step no') || lower.includes('step_no') || lower === 'step' || lower === 'ns' || lower.includes('工步号') || lower.includes('工步序号') || lower === '工步')) {
      m.stepIdCol = idx; continue;
    }
    const timePrio = scoreTotalTimeHeader(lower);
    if (timePrio > bestTimePrio) {
      m.totalTimeCol = idx; m.totalTimeScaleS = detectTimeScaleS(lower); bestTimePrio = timePrio; continue;
    }
    if (m.voltageCol === -1 && !lower.includes('stop') && !lower.includes('cutoff') && !lower.includes('limit') && !lower.includes('截止') && !lower.includes('dq/dv') && !lower.includes('dv/dq') && !lower.includes('aux') &&
      (lower.includes('voltage') || lower.includes('电压') || lower.includes('电位') || lower.includes('ecell') || lower.includes('ewe') || lower.includes('potential') || /^v(?:\s*[(/\[_].*)?$/.test(lower))) {
      m.voltageCol = idx; m.voltageScaleV = detectVoltageScaleV(lower); continue;
    }
    const curPrio = scoreCurrentHeader(lower);
    if (curPrio > bestCurPrio) {
      m.currentCol = idx; m.currentScaleMa = detectCurrentScaleMa(lower); bestCurPrio = curPrio; continue;
    }
    const isSpecificCap = lower.includes('/g') || lower.includes('g-1') || lower.includes('g⁻¹') || lower.includes('比容量') || lower.includes('specific');
    if (!isSpecificCap) {
      if (m.dchgCapCol === -1 && (lower.includes('dchg') || lower.includes('discharge') || lower.includes('放电')) && (lower.includes('cap') || lower.includes('容量') || lower.includes('q'))) {
        m.dchgCapCol = idx; m.dchgCapScaleMah = detectCapScaleMah(lower); continue;
      }
      if (m.chgCapCol === -1 && (lower.includes('chg') || lower.includes('charge') || lower.includes('充电')) && (lower.includes('cap') || lower.includes('容量') || lower.includes('q'))) {
        m.chgCapCol = idx; m.chgCapScaleMah = detectCapScaleMah(lower); continue;
      }
      if (m.genericCapCol === -1 && (lower.includes('capacity') || lower.includes('cap.') || lower === 'cap' || lower.includes('容量'))) {
        m.genericCapCol = idx; m.genericCapScaleMah = detectCapScaleMah(lower);
      }
    }
  }

  return m.voltageCol === -1 || m.currentCol === -1 || (m.totalTimeCol === -1 && m.stepTimeCol === -1) ? null : m;
}

function unescapeXml(raw: string): string {
  return raw
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function colRefToIndex(ref: string | undefined, fallback: number): number {
  if (!ref) return fallback;
  let idx = 0;
  let hasLetters = false;
  for (let i = 0; i < ref.length; i += 1) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) { idx = idx * 26 + (code - 64); hasLetters = true; }
    else if (code >= 97 && code <= 122) { idx = idx * 26 + (code - 96); hasLetters = true; }
    else break;
  }
  return hasLetters ? idx - 1 : fallback;
}

function extractXmlTextRuns(fragment: string): string {
  const parts: string[] = [];
  const tRegex = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
  let m: RegExpExecArray | null;
  while ((m = tRegex.exec(fragment)) !== null) parts.push(unescapeXml(m[1]));
  return parts.join('');
}

function parseSharedStringsXml(xml: string): string[] {
  const out: string[] = [];
  const siRegex = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRegex.exec(xml)) !== null) out.push(extractXmlTextRuns(m[1]));
  return out;
}

function parseWorksheetXmlRows(xml: string, sharedStrings: readonly string[]): string[][] {
  const rows: string[][] = [];
  const rowRegex = /<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g;
  const cellRegex = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowCells: string[] = [];
    let seqCol = 0;
    cellRegex.lastIndex = 0;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const attrs = parseXmlAttributes(cellMatch[1]);
      const body = cellMatch[2] ?? '';
      const colIdx = colRefToIndex(attrs.r, seqCol);
      seqCol = colIdx + 1;
      const cellType = attrs.t ?? '';
      let text = '';
      if (cellType === 'inlineStr') {
        text = extractXmlTextRuns(body);
      } else {
        const vMatch = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body);
        const rawVal = vMatch ? unescapeXml(vMatch[1].trim()) : '';
        if (cellType === 's') {
          const sIdx = Number.parseInt(rawVal, 10);
          text = Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : '';
        } else {
          text = cellType === 'b' ? (rawVal === '1' ? 'TRUE' : 'FALSE') : rawVal;
        }
      }
      rowCells[colIdx] = text.trim();
    }
    for (let c = 0; c < rowCells.length; c += 1) if (rowCells[c] === undefined) rowCells[c] = '';
    if (rowCells.some((c) => c !== '')) rows.push(rowCells);
  }
  return rows;
}

async function readXlsxCyclingSheet(bytes: Uint8Array, signal?: AbortSignal): Promise<{
  table: string[][];
  headerRowIndex: number;
  columns: TabularColumnMap;
  extraMetaRows: string[][];
} | null> {
  throwIfAborted(signal);
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  const textByPath = new Map<string, string>();
  try {
    const entries = await reader.getEntries();
    for (const entry of entries) {
      throwIfAborted(signal);
      if (entry.directory || !entry.getData) continue;
      const lower = entry.filename.replace(/^\/+/, '').toLowerCase();
      if (lower === 'xl/workbook.xml' || lower === 'xl/_rels/workbook.xml.rels' || lower === 'xl/sharedstrings.xml' || (lower.startsWith('xl/worksheets/') && lower.endsWith('.xml'))) {
        textByPath.set(lower, await entry.getData(new TextWriter()));
      }
    }
  } finally {
    await reader.close();
  }

  const sharedStrings = textByPath.has('xl/sharedstrings.xml') ? parseSharedStringsXml(textByPath.get('xl/sharedstrings.xml')!) : [];
  const relTargets = new Map<string, string>();
  const relRe = /<Relationship\b([^>]+?)\/?>(?:<\/Relationship>)?/gi;
  let relM: RegExpExecArray | null;
  const relsXml = textByPath.get('xl/_rels/workbook.xml.rels') ?? '';
  while ((relM = relRe.exec(relsXml)) !== null) {
    const attrs = parseXmlAttributes(relM[1]);
    if (attrs.Id && attrs.Target) {
      const clean = attrs.Target.replace(/^\/+/, '').replace(/^\.\//, '').toLowerCase();
      relTargets.set(attrs.Id, clean.startsWith('xl/') ? clean : `xl/${clean}`);
    }
  }

  const orderedSheets: Array<{ name: string; path: string }> = [];
  const sheetRe = /<(?:\w+:)?sheet\b([^>]+?)\/?>(?:<\/(?:\w+:)?sheet>)?/gi;
  let shM: RegExpExecArray | null;
  const wbXml = textByPath.get('xl/workbook.xml') ?? '';
  while ((shM = sheetRe.exec(wbXml)) !== null) {
    const attrs = parseXmlAttributes(shM[1]);
    const target = relTargets.get(attrs['r:id'] ?? attrs.id ?? '');
    if (target && textByPath.has(target)) orderedSheets.push({ name: attrs.name ?? `Sheet${orderedSheets.length + 1}`, path: target });
  }
  if (orderedSheets.length === 0) {
    [...textByPath.keys()]
      .filter((p) => p.startsWith('xl/worksheets/') && p.endsWith('.xml'))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .forEach((p, idx) => orderedSheets.push({ name: `Sheet${idx + 1}`, path: p }));
  }

  const candidates: Array<{ table: string[][]; headerRowIndex: number; columns: TabularColumnMap; score: number }> = [];
  const extraMetaRows: string[][] = [];
  for (const sheet of orderedSheets) {
    throwIfAborted(signal);
    const table = parseWorksheetXmlRows(textByPath.get(sheet.path) ?? '', sharedStrings);
    let matchedCols: TabularColumnMap | null = null;
    let headerIdx = -1;
    for (let r = 0; r < Math.min(table.length, 50); r += 1) {
      const m = matchCyclingTabularColumns(table[r]);
      if (m) { matchedCols = m; headerIdx = r; break; }
    }
    if (matchedCols && headerIdx !== -1) {
      const cleanName = sheet.name.toLowerCase().replace(/[_\-.]+/g, ' ');
      const dataRows = Math.max(0, table.length - (headerIdx + 1));
      let score = matchedCols.cycleCol !== -1 ? 50 : 10;
      if (/\bstep\b|\bsteps\b|cycle|cyc|summary|stat|info|capa|工步|循环统计|周次|汇总|统计|概览/i.test(cleanName)) score -= 80;
      if (!/\bstep\b|\bsteps\b|工步/i.test(cleanName) && /\brecord\b|\brecords\b|\bdetail\b|\bdetails\b|\btrace\b|\bsample\b|记录|明细|采样|详细/i.test(cleanName)) score += 60;
      score += Math.min(20, Math.log2(Math.max(1, dataRows)) * 2);
      candidates.push({ table, headerRowIndex: headerIdx, columns: matchedCols, score });
    } else {
      for (let r = 0; r < Math.min(table.length, 40); r += 1) extraMetaRows.push(table[r]);
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return { table: candidates[0].table, headerRowIndex: candidates[0].headerRowIndex, columns: candidates[0].columns, extraMetaRows };
}

function detectCsvDelimiterOutsideQuotes(text: string): ',' | '\t' | ';' {
  let inQuotes = false;
  let tabs = 0;
  let commas = 0;
  let semis = 0;
  let logicalLines = 0;
  const limit = Math.min(text.length, 8192);
  for (let i = 0; i < limit && logicalLines < 20; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') i += 1;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '\t') tabs += 1;
      else if (ch === ',') commas += 1;
      else if (ch === ';') semis += 1;
      else if (ch === '\n') logicalLines += 1;
    }
  }
  if (tabs > 0 && tabs >= commas) return '\t';
  if (semis > 0 && commas === 0) return ';';
  return ',';
}

function parseDelimitedTextTable(text: string, signal?: AbortSignal): string[][] {
  const delimiter = detectCsvDelimiterOutsideQuotes(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const len = text.length;

  for (let i = 0; i < len; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') { cell += '"'; i += 1; }
        else inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === '') {
      inQuotes = true;
      cell = '';
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && i + 1 < len && text[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      cell = '';
      if (row.some((c) => c !== '')) {
        rows.push(row);
        if ((rows.length & 8191) === 0) throwIfAborted(signal);
      }
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}

function parseTimeCellSeconds(raw: string | undefined, unitScaleS: number): number | null {
  if (!raw) return null;
  const clean = raw.trim();
  if (!clean) return null;
  if (clean.includes(':')) {
    const parts = clean.split(':');
    if (parts.length === 3 || parts.length === 2) {
      let dayOffset = 0;
      let p0 = parts[0].trim();
      if (p0.includes('d') || p0.includes('-')) {
        const dm = /^(\d+)\s*[d\-]\s*(\d+)$/i.exec(p0);
        if (dm) { dayOffset = Number(dm[1]) * 86400; p0 = dm[2]; }
      }
      const nums = [Number(p0), ...parts.slice(1).map((p) => Number(normalizeDecimalToken(p)))];
      if (nums.every(Number.isFinite)) return parts.length === 3 ? dayOffset + nums[0] * 3600 + nums[1] * 60 + nums[2] : nums[0] * 60 + nums[1];
    }
  }
  const num = parseLocalizedNumber(clean);
  return Number.isFinite(num) ? num * unitScaleS : null;
}

function extractActiveMassMgFromMetaRows(rows: readonly string[][]): number | null {
  for (const row of rows) {
    const m = /(?:active\s*mass|mass\s*of\s*active\s*material|活性物质质量|活性质量)\s*[:=：]?\s*([+-]?\d+(?:\.\d+)?)\s*(mg|g|毫克|克)?/i.exec(row.join(' '));
    if (m) {
      const val = Number(m[1]);
      if (Number.isFinite(val) && val > 0) {
        const u = (m[2] ?? 'mg').toLowerCase();
        return u === 'g' || u === '克' ? val * 1000 : val;
      }
    }
  }
  return null;
}

function parseUnifiedTabularSamples(params: {
  table: readonly string[][];
  headerRowIndex: number;
  columns: TabularColumnMap;
  extraMetaRows: readonly string[][];
  signal?: AbortSignal;
}): { samples: NormalizedCyclingSample[]; hasExplicitCycleCol: boolean; activeMassMg: number | null } {
  const { table, headerRowIndex, columns, extraMetaRows, signal } = params;
  const activeMassMg = extractActiveMassMgFromMetaRows([...table.slice(0, headerRowIndex), ...extraMetaRows]);
  const rawSamples: NormalizedCyclingSample[] = [];
  const usedStepTimeOnly = columns.totalTimeCol === -1;
  let accumulatedBaseS = 0;
  let prevStepS = 0;
  let prevStepTrackKey: string | null = null;
  let stepOrd = 0;
  let prevOrdKey = '';

  for (let r = headerRowIndex + 1; r < table.length; r += 1) {
    if ((r & 8191) === 0) throwIfAborted(signal);
    const cells = table[r];
    if (!cells || cells.length === 0) continue;
    const vRaw = parseLocalizedNumber(cells[columns.voltageCol]);
    const iRaw = parseLocalizedNumber(cells[columns.currentCol]);
    if (!Number.isFinite(vRaw) || !Number.isFinite(iRaw)) continue;

    const voltageV = vRaw * columns.voltageScaleV;
    const rawCurrentMa = iRaw * columns.currentScaleMa;
    const stepIdStr = columns.stepIdCol !== -1 ? (cells[columns.stepIdCol]?.trim() || '') : '';
    const stepTypeStr = columns.stepTypeCol !== -1 ? (cells[columns.stepTypeCol]?.trim() || null) : null;
    const { phase, isExplicitCv } = phaseFromStepLabel(stepTypeStr, rawCurrentMa);
    const signedCurrentMa = phase === 'rest' ? 0 : phase === 'discharge' ? (rawCurrentMa === 0 ? 0 : -Math.abs(rawCurrentMa)) : (rawCurrentMa === 0 ? 0 : Math.abs(rawCurrentMa));
    const explicitCycleRaw = columns.cycleCol !== -1 ? parseLocalizedNumber(cells[columns.cycleCol]) : Number.NaN;
    const explicitCycle = Number.isFinite(explicitCycleRaw) ? Math.trunc(explicitCycleRaw) : null;
    const stepTimeS = columns.stepTimeCol !== -1 ? parseTimeCellSeconds(cells[columns.stepTimeCol], columns.stepTimeScaleS) : null;

    let timeS: number | null = null;
    if (!usedStepTimeOnly) {
      timeS = parseTimeCellSeconds(cells[columns.totalTimeCol], columns.totalTimeScaleS);
    } else if (stepTimeS !== null) {
      const trackKey = `${explicitCycle ?? ''}\0${stepIdStr}\0${phase}`;
      if (prevStepTrackKey !== null && (trackKey !== prevStepTrackKey || stepTimeS < prevStepS - 1e-4)) accumulatedBaseS += prevStepS;
      prevStepTrackKey = trackKey;
      prevStepS = stepTimeS;
      timeS = accumulatedBaseS + stepTimeS;
    }
    if (timeS === null || !Number.isFinite(timeS)) continue;

    const ordKey = `${explicitCycle ?? ''}:${stepIdStr}:${stepTypeStr ?? phase}`;
    if (ordKey !== prevOrdKey) { stepOrd += 1; prevOrdKey = ordKey; }

    const chgCapNum = columns.chgCapCol !== -1 ? parseLocalizedNumber(cells[columns.chgCapCol]) : Number.NaN;
    const dchgCapNum = columns.dchgCapCol !== -1 ? parseLocalizedNumber(cells[columns.dchgCapCol]) : Number.NaN;
    const genCapNum = columns.genericCapCol !== -1 ? parseLocalizedNumber(cells[columns.genericCapCol]) : Number.NaN;
    let rawQChgMah = Number.isFinite(chgCapNum) ? Math.abs(chgCapNum) * columns.chgCapScaleMah : null;
    let rawQDchgMah = Number.isFinite(dchgCapNum) ? Math.abs(dchgCapNum) * columns.dchgCapScaleMah : null;
    if (rawQChgMah === null && rawQDchgMah === null && Number.isFinite(genCapNum)) {
      const capMah = Math.abs(genCapNum) * columns.genericCapScaleMah;
      if (phase === 'charge') rawQChgMah = capMah;
      else if (phase === 'discharge') rawQDchgMah = capMah;
    }

    rawSamples.push({
      timeS, stepTimeS, voltageV, currentMa: signedCurrentMa, phase,
      stepOrdinal: stepOrd, stepToken: ordKey, isExplicitCvStep: isExplicitCv,
      explicitCycle, rawQChgMah, rawQDchgMah,
    });
  }

  if (rawSamples.length > 0) {
    const t0 = rawSamples[0].timeS;
    for (let i = 0; i < rawSamples.length; i += 1) rawSamples[i].timeS -= t0;
  }

  return {
    samples: rawSamples,
    hasExplicitCycleCol: columns.cycleCol !== -1 && rawSamples.some((s) => s.explicitCycle !== null),
    activeMassMg,
  };
}

function groupIntoActiveSegments(samples: readonly NormalizedCyclingSample[]): ActiveStepSegment[] {
  const segments: ActiveStepSegment[] = [];
  let current: ActiveStepSegment | null = null;
  let prevStepTimeS: number | null = null;
  let lastRestTimeS: number | null = null;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (s.phase === 'rest') {
      current = null;
      prevStepTimeS = null;
      lastRestTimeS = s.timeS;
      continue;
    }
    const stepTimeReset = current !== null && prevStepTimeS !== null && s.stepTimeS !== null && s.stepTimeS < prevStepTimeS - 1e-3;
    const cycleChanged = current !== null && s.explicitCycle !== null && current.explicitCycle !== null && s.explicitCycle !== current.explicitCycle;
    if (current === null || s.phase !== current.polarity || cycleChanged || s.stepToken !== current.stepToken || stepTimeReset) {
      current = {
        polarity: s.phase, stepOrdinal: s.stepOrdinal, stepToken: s.stepToken,
        isExplicitCvStep: s.isExplicitCvStep, explicitCycle: s.explicitCycle,
        lastPrecedingRestTimeS: lastRestTimeS, samples: [s],
      };
      segments.push(current);
      lastRestTimeS = null;
    } else {
      current.samples.push(s);
      if (s.isExplicitCvStep) current.isExplicitCvStep = true;
    }
    prevStepTimeS = s.stepTimeS;
  }
  return segments;
}

function buildLogicalHalfCycles(segments: readonly ActiveStepSegment[]): { halfCycles: LogicalHalfCycle[]; hasExplicitCycles: boolean } {
  if (segments.length === 0) return { halfCycles: [], hasExplicitCycles: false };
  const explicitVals: number[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const c = segments[i].explicitCycle;
    if (c !== null && Number.isFinite(c)) explicitVals.push(c);
  }
  const hasExplicitCycles = explicitVals.length >= Math.ceil(segments.length * 0.8);

  if (hasExplicitCycles) {
    const minCyc = arrayMin(explicitVals);
    const offset = minCyc <= 0 ? 1 - minCyc : 0;
    const halfCycles: LogicalHalfCycle[] = [];
    let lastCycle = 1;
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const cyc = seg.explicitCycle !== null ? Math.max(1, seg.explicitCycle + offset) : lastCycle;
      lastCycle = cyc;
      const prev = halfCycles[halfCycles.length - 1];
      if (prev && prev.cycleNumber === cyc && prev.polarity === seg.polarity) prev.segments.push(seg);
      else halfCycles.push({ cycleNumber: cyc, polarity: seg.polarity, segments: [seg] });
    }
    return { halfCycles, hasExplicitCycles: true };
  }

  const mergedByPolarity: Array<{ polarity: CyclePolarity; segments: ActiveStepSegment[] }> = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const prev = mergedByPolarity[mergedByPolarity.length - 1];
    if (prev && prev.polarity === seg.polarity) prev.segments.push(seg);
    else mergedByPolarity.push({ polarity: seg.polarity, segments: [seg] });
  }
  const firstPolarity = mergedByPolarity[0].polarity;
  let cycleNumber = 1;
  const halfCycles = mergedByPolarity.map((item, idx) => {
    if (idx > 0 && item.polarity === firstPolarity) cycleNumber += 1;
    return { cycleNumber, polarity: item.polarity, segments: item.segments };
  });
  return { halfCycles, hasExplicitCycles: false };
}

function rawSamplePolarityQ(sample: NormalizedCyclingSample, polarity: CyclePolarity): number | null {
  const val = polarity === 'charge' ? sample.rawQChgMah : sample.rawQDchgMah;
  return val !== null && Number.isFinite(val) && val >= 0 ? val : null;
}

function getHalfCycleRawQStats(hc: LogicalHalfCycle): { count: number; first: number; max: number } {
  let count = 0;
  let first = 0;
  let max = 0;
  for (let s = 0; s < hc.segments.length; s += 1) {
    const samples = hc.segments[s].samples;
    for (let i = 0; i < samples.length; i += 1) {
      const rq = rawSamplePolarityQ(samples[i], hc.polarity);
      if (rq !== null) {
        if (count === 0) first = rq;
        if (rq > max) max = rq;
        count += 1;
      }
    }
  }
  return { count, first, max };
}

function detectCapacityConvention(halfCycles: readonly LogicalHalfCycle[]): CapacityAccumulationConvention {
  let activeSampleCount = 0;
  let validRawCount = 0;
  let minRawQ = Infinity;
  let maxRawQ = -Infinity;
  let roughIntegratedMah = 0;

  for (let h = 0; h < halfCycles.length; h += 1) {
    const hc = halfCycles[h];
    for (let s = 0; s < hc.segments.length; s += 1) {
      const samples = hc.segments[s].samples;
      for (let i = 0; i < samples.length; i += 1) {
        activeSampleCount += 1;
        const rq = rawSamplePolarityQ(samples[i], hc.polarity);
        if (rq !== null) {
          validRawCount += 1;
          if (rq < minRawQ) minRawQ = rq;
          if (rq > maxRawQ) maxRawQ = rq;
        }
        if (i > 0) {
          const dt = samples[i].timeS - samples[i - 1].timeS;
          if (dt > 0 && dt < 3600) roughIntegratedMah += (0.5 * (Math.abs(samples[i].currentMa) + Math.abs(samples[i - 1].currentMa)) * dt) / 3600;
        }
      }
    }
  }

  if (activeSampleCount === 0 || validRawCount < 0.5 * activeSampleCount || (maxRawQ - minRawQ <= 1e-7 && roughIntegratedMah > 1e-5)) {
    return 'integrated_current_time';
  }

  let cumulativeTransitions = 0;
  let resetTransitions = 0;
  for (const polarity of ['charge', 'discharge'] as const) {
    const list = halfCycles.filter((hc) => hc.polarity === polarity);
    for (let i = 1; i < list.length; i += 1) {
      const prevStats = getHalfCycleRawQStats(list[i - 1]);
      const currStats = getHalfCycleRawQStats(list[i]);
      if (prevStats.count === 0 || currStats.count === 0 || prevStats.max <= 1e-6) continue;
      if (currStats.first >= 0.55 * prevStats.max && currStats.max >= 0.98 * prevStats.max) cumulativeTransitions += 1;
      else if (currStats.first < 0.4 * prevStats.max) resetTransitions += 1;
    }
  }
  if (cumulativeTransitions > 0 && cumulativeTransitions >= resetTransitions) return 'experiment_cumulative';

  let heldAcrossOppositePolarity = 0;
  let zeroedOnOppositePolarity = 0;
  for (let i = 1; i < halfCycles.length; i += 1) {
    const prev = halfCycles[i - 1];
    const curr = halfCycles[i];
    if (prev.cycleNumber !== curr.cycleNumber || prev.polarity === curr.polarity) continue;
    const prevStats = getHalfCycleRawQStats(prev);
    if (prevStats.count === 0 || prevStats.max <= 1e-6) continue;
    const heldQs: number[] = [];
    for (let s = 0; s < curr.segments.length; s += 1) {
      for (let k = 0; k < curr.segments[s].samples.length; k += 1) {
        const sample = curr.segments[s].samples[k];
        const q = prev.polarity === 'charge' ? sample.rawQChgMah : sample.rawQDchgMah;
        if (q !== null && Number.isFinite(q)) heldQs.push(q);
      }
    }
    if (heldQs.length === 0) continue;
    const medHeld = median(heldQs);
    if (medHeld >= 0.8 * prevStats.max) heldAcrossOppositePolarity += 1;
    else if (medHeld <= 0.1 * prevStats.max) zeroedOnOppositePolarity += 1;
  }

  let continuedAcrossSameCycleStep = 0;
  for (let h = 0; h < halfCycles.length; h += 1) {
    const hc = halfCycles[h];
    for (let s = 1; s < hc.segments.length; s += 1) {
      if (isUnresetStepContinuation(hc.segments[s - 1], hc.segments[s], hc.polarity)) continuedAcrossSameCycleStep += 1;
    }
  }

  return (heldAcrossOppositePolarity > 0 && heldAcrossOppositePolarity >= zeroedOnOppositePolarity) || continuedAcrossSameCycleStep > 0
    ? 'per_cycle_reset'
    : 'per_step_or_half_cycle';
}

function lowerQuartilePositiveDt(dts: readonly number[]): number {
  if (dts.length === 0) return 0;
  const sorted = [...dts].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * 0.25)];
}

function estimateGlobalActiveDtRef(halfCycles: readonly LogicalHalfCycle[]): number {
  const dts: number[] = [];
  for (let h = 0; h < halfCycles.length; h += 1) {
    for (let s = 0; s < halfCycles[h].segments.length; s += 1) {
      const samples = halfCycles[h].segments[s].samples;
      for (let i = 1; i < samples.length; i += 1) {
        const dt = samples[i].timeS - samples[i - 1].timeS;
        if (Number.isFinite(dt) && dt > 1e-6) dts.push(dt);
      }
    }
  }
  return lowerQuartilePositiveDt(dts);
}

function isUnresetStepContinuation(
  prevSeg: ActiveStepSegment,
  nextSeg: ActiveStepSegment,
  polarity: CyclePolarity,
): boolean {
  if (prevSeg.samples.length === 0 || nextSeg.samples.length === 0) return false;
  let prevEndRawQ = 0;
  let prevCount = 0;
  for (let i = 0; i < prevSeg.samples.length; i += 1) {
    const rq = rawSamplePolarityQ(prevSeg.samples[i], polarity);
    if (rq !== null) {
      if (rq > prevEndRawQ) prevEndRawQ = rq;
      prevCount += 1;
    }
  }
  if (prevCount === 0 || prevEndRawQ <= 1e-6) return false;

  const tol = Math.max(1e-6, prevEndRawQ * 1e-4);
  let firstRq: number | null = null;
  let prevRq = -Infinity;
  for (let i = 0; i < nextSeg.samples.length; i += 1) {
    const rq = rawSamplePolarityQ(nextSeg.samples[i], polarity);
    if (rq === null) continue;
    if (firstRq === null) {
      firstRq = rq;
      if (firstRq < prevEndRawQ - tol) return false;
    }
    if (rq < prevEndRawQ - tol || rq < prevRq - tol) return false;
    prevRq = rq;
  }
  if (firstRq === null) return false;

  const prevLast = prevSeg.samples[prevSeg.samples.length - 1];
  const s0 = nextSeg.samples[0];
  const refStartS = nextSeg.lastPrecedingRestTimeS !== null ? Math.max(prevLast.timeS, nextSeg.lastPrecedingRestTimeS) : prevLast.timeS;
  const dtEarned = s0.stepTimeS !== null && s0.stepTimeS > 0 ? s0.stepTimeS : Math.max(0, s0.timeS - refStartS);
  const currAbsI = Math.abs(s0.currentMa);
  const prevAbsI = Math.abs(prevLast.currentMa);
  const effStepCurrentMa =
    nextSeg.isExplicitCvStep && nextSeg.lastPrecedingRestTimeS === null && prevAbsI > currAbsI + 1e-6 && currAbsI > 1e-6
      ? (prevAbsI - currAbsI) / Math.log(prevAbsI / currAbsI)
      : currAbsI;
  const estStepDelta = (effStepCurrentMa * dtEarned) / 3600;
  if (estStepDelta > 1e-6 && Math.abs(firstRq - estStepDelta) < Math.abs(firstRq - (prevEndRawQ + estStepDelta))) {
    return false;
  }
  return true;
}

function materializeBranches(params: {
  halfCycles: readonly LogicalHalfCycle[];
  convention: CapacityAccumulationConvention;
  warnings: string[];
}): CycleBranchTrace[] {
  const { halfCycles, convention, warnings } = params;
  const globalDtRef = estimateGlobalActiveDtRef(halfCycles);
  const prevCumulativeRawEnd: Record<CyclePolarity, number | null> = { charge: null, discharge: null };
  let emittedGapWarning = false;

  return halfCycles.map((hc, branchOrder) => {
    const timeS: number[] = [];
    const voltageV: number[] = [];
    const currentMa: number[] = [];
    const capacityMah: number[] = [];
    const stepIndices: number[] = [];
    const segStartIndices: number[] = [];
    let hadTimeGap = false;

    if (convention === 'integrated_current_time') {
      let runningQ = 0;
      for (let sIdx = 0; sIdx < hc.segments.length; sIdx += 1) {
        const seg = hc.segments[sIdx];
        segStartIndices.push(voltageV.length);
        if (!stepIndices.includes(seg.stepOrdinal)) stepIndices.push(seg.stepOrdinal);

        const segDts: number[] = [];
        for (let i = 1; i < seg.samples.length; i += 1) {
          const dt = seg.samples[i].timeS - seg.samples[i - 1].timeS;
          if (dt > 1e-6) segDts.push(dt);
        }
        const refDt = segDts.length >= 2 ? lowerQuartilePositiveDt(segDts) : globalDtRef;
        const gapLimitS = refDt > 0 ? Math.max(10 * refDt, 5) : Infinity;

        for (let i = 0; i < seg.samples.length; i += 1) {
          const s = seg.samples[i];
          if (i > 0) {
            const prev = seg.samples[i - 1];
            const dt = s.timeS - prev.timeS;
            if (dt > 0) {
              if (refDt > 0 && dt > gapLimitS) {
                hadTimeGap = true;
                if (!emittedGapWarning) {
                  warnings.push(`time_gap_detected: 第 ${hc.cycleNumber} 圈 ${hc.polarity} 步内存在异常采样间隔 (${dt.toFixed(1)} s > 阈值 ${gapLimitS.toFixed(1)} s)，积分已跳过缺口。`);
                  emittedGapWarning = true;
                }
              } else {
                runningQ += (0.5 * (Math.abs(s.currentMa) + Math.abs(prev.currentMa)) * dt) / 3600;
              }
            }
          }
          timeS.push(s.timeS); voltageV.push(s.voltageV); currentMa.push(s.currentMa); capacityMah.push(runningQ);
        }
      }
    } else if (convention === 'experiment_cumulative') {
      const flatSamples: NormalizedCyclingSample[] = [];
      for (let sIdx = 0; sIdx < hc.segments.length; sIdx += 1) {
        const seg = hc.segments[sIdx];
        segStartIndices.push(flatSamples.length);
        if (!stepIndices.includes(seg.stepOrdinal)) stepIndices.push(seg.stepOrdinal);
        for (let k = 0; k < seg.samples.length; k += 1) flatSamples.push(seg.samples[k]);
      }

      const firstRaw = rawSamplePolarityQ(flatSamples[0], hc.polarity) ?? 0;
      const prevEnd = prevCumulativeRawEnd[hc.polarity];
      let baseQ: number;
      if (prevEnd !== null && firstRaw >= prevEnd - 1e-6) {
        baseQ = prevEnd;
      } else {
        const dt0 = flatSamples[0].stepTimeS !== null && flatSamples[0].stepTimeS > 0 ? flatSamples[0].stepTimeS : 0;
        const estFirstStepMah = (Math.abs(flatSamples[0].currentMa) * dt0) / 3600;
        baseQ = firstRaw <= Math.max(1e-4, 2.5 * estFirstStepMah) ? 0 : firstRaw;
      }

      let maxRawSeen = firstRaw;
      let runningBranchQ = 0;
      for (let i = 0; i < flatSamples.length; i += 1) {
        const s = flatSamples[i];
        const rq = rawSamplePolarityQ(s, hc.polarity);
        if (rq !== null) {
          if (rq > maxRawSeen) maxRawSeen = rq;
          runningBranchQ = Math.max(runningBranchQ, rq - baseQ);
        }
        timeS.push(s.timeS); voltageV.push(s.voltageV); currentMa.push(s.currentMa); capacityMah.push(runningBranchQ);
      }
      prevCumulativeRawEnd[hc.polarity] = Math.max(prevEnd ?? 0, maxRawSeen);
    } else {
      let segOffsetQ = 0;
      for (let sIdx = 0; sIdx < hc.segments.length; sIdx += 1) {
        const seg = hc.segments[sIdx];
        segStartIndices.push(voltageV.length);
        if (!stepIndices.includes(seg.stepOrdinal)) stepIndices.push(seg.stepOrdinal);
        if (sIdx > 0 && !isUnresetStepContinuation(hc.segments[sIdx - 1], seg, hc.polarity)) {
          segOffsetQ = capacityMah.length > 0 ? capacityMah[capacityMah.length - 1] : 0;
        }
        let lastQ = capacityMah.length > 0 ? capacityMah[capacityMah.length - 1] : 0;
        for (let i = 0; i < seg.samples.length; i += 1) {
          const s = seg.samples[i];
          const rq = rawSamplePolarityQ(s, hc.polarity);
          if (rq !== null) lastQ = Math.max(lastQ, segOffsetQ + rq);
          timeS.push(s.timeS); voltageV.push(s.voltageV); currentMa.push(s.currentMa); capacityMah.push(lastQ);
        }
      }
    }

    let trailingExplicitCvSegIdx: number | null = null;
    for (let sIdx = hc.segments.length - 1; sIdx >= 1; sIdx -= 1) {
      if (hc.segments[sIdx].isExplicitCvStep) trailingExplicitCvSegIdx = sIdx;
      else break;
    }

    let hasCvHoldTail = false;
    let cvTailStartIndex: number | null = null;
    if (trailingExplicitCvSegIdx !== null) {
      const tailStart = segStartIndices[trailingExplicitCvSegIdx];
      if (tailStart >= 2 && tailStart < voltageV.length) {
        hasCvHoldTail = true;
        cvTailStartIndex = tailStart;
      }
    } else if (hc.segments.length > 0) {
      const lastSegStart = segStartIndices[hc.segments.length - 1];
      const detectedCv = detectBranchCvHoldTail(voltageV.slice(lastSegStart), currentMa.slice(lastSegStart));
      if (detectedCv.hasCvHoldTail && detectedCv.cvTailStartIndex !== null) {
        const candidateStart = lastSegStart + detectedCv.cvTailStartIndex;
        if (candidateStart >= 2 && candidateStart < voltageV.length) {
          hasCvHoldTail = true;
          cvTailStartIndex = candidateStart;
        }
      }
    }

    return {
      cycleNumber: hc.cycleNumber, polarity: hc.polarity, branchOrder, stepIndices,
      timeS, voltageV, currentMa, capacityMah, hasCvHoldTail, cvTailStartIndex, cvTailStartIsExclusive: true, hadTimeGap,
    };
  });
}

function toCyclingMetadata(meta: CyclingDatasetMetadata): CyclingDatasetMetadata {
  return {
    instrumentId: meta.instrumentId, channelId: meta.channelId, activeMassMg: meta.activeMassMg,
    currentRangeMa: meta.currentRangeMa, voltageRangeV: meta.voltageRangeV,
    remark: meta.remark, parserProfileId: meta.parserProfileId,
  };
}

export async function parseCyclingDatasetBytes(
  fileName: string,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<CyclingDataset> {
  throwIfAborted(signal);
  const contentSignature = sha256Hex(bytes);
  const sourcePath = normalizeCyclingSourcePath(fileName);
  const datasetId = deriveCyclingDatasetId(fileName);
  const lowerName = sourcePath.toLowerCase();
  throwIfAborted(signal);

  let sourceFormat: CyclingSourceFormat;
  let cycleNumberSource: CycleNumberSource = 'reconstructed_polarity';
  let samples: NormalizedCyclingSample[] = [];
  let metadata: CyclingDatasetMetadata;
  let warnings: string[] = [];

  if (lowerName.endsWith('.ndax')) {
    sourceFormat = 'neware_ndax';
    const parsed = await parseNewareNdax(bytes);
    throwIfAborted(signal);
    warnings = [...parsed.warnings];
    const t0Ms = parsed.records.length > 0 ? parsed.records[0].timestampMs : 0n;
    samples = parsed.records.map((rec) => {
      const { phase, isExplicitCv } = phaseFromStepLabel(rec.status, rec.currentMa);
      const signedCurrentMa = phase === 'rest' ? 0 : phase === 'discharge' ? -Math.abs(rec.currentMa) : Math.abs(rec.currentMa);
      return {
        timeS: Number(rec.timestampMs - t0Ms) * 1e-3, stepTimeS: rec.stepTimeMs * 1e-3,
        voltageV: rec.voltageV, currentMa: signedCurrentMa, phase, stepOrdinal: rec.stepOrdinal,
        stepToken: `${rec.stepOrdinal}:${rec.stepIndex}:${rec.status}`, isExplicitCvStep: isExplicitCv,
        explicitCycle: Number.isFinite(rec.cycle) && rec.cycle > 0 ? Math.trunc(rec.cycle) : null,
        rawQChgMah: Number.isFinite(rec.chargeCapacityAh) ? rec.chargeCapacityAh * 1000 : null,
        rawQDchgMah: Number.isFinite(rec.dischargeCapacityAh) ? rec.dischargeCapacityAh * 1000 : null,
      };
    });
    cycleNumberSource = 'vendor_step_cycle';
    metadata = toCyclingMetadata(parsed.metadata);
  } else if (lowerName.endsWith('.cex') || isLandCexMagic(bytes)) {
    sourceFormat = 'land_cex';
    const canonical = await normalizeLandCex(bytes, fileName);
    throwIfAborted(signal);
    warnings = [...canonical.warnings];
    let stepOrd = 0;
    let prevStepId = '';
    samples = canonical.rows.map((row) => {
      if (row.analysisStepId !== prevStepId) { stepOrd += 1; prevStepId = row.analysisStepId; }
      const stepTimeS = row.stepElapsedTimeTicks !== null ? (Number(row.stepElapsedTimeTicks) * Number(row.timeResolutionNs)) / 1e9 : null;
      const currentMa = row.currentA * 1000;
      return {
        timeS: row.elapsedTimeS, stepTimeS, voltageV: row.voltageV, currentMa,
        phase: canonicalToRawPhase(row.canonicalStepType, currentMa),
        stepOrdinal: stepOrd, stepToken: row.analysisStepId, isExplicitCvStep: false, explicitCycle: null,
        rawQChgMah: row.chargeCapacityAh !== null ? row.chargeCapacityAh * 1000 : null,
        rawQDchgMah: row.dischargeCapacityAh !== null ? row.dischargeCapacityAh * 1000 : null,
      };
    });
    cycleNumberSource = 'reconstructed_polarity';
    metadata = toCyclingMetadata(canonical.metadata);
  } else if (lowerName.endsWith('.mpt') || isBiologicHeader(bytes)) {
    sourceFormat = 'biologic_mpt';
    const parsed = parseBiologicMpt(bytes);
    throwIfAborted(signal);
    warnings = [...parsed.warnings];
    const sidecar = extractBiologicSidecarColumns(bytes, parsed.records.length);
    const timeScaleOf = (u: string) => (u === 'ms' ? 1e-3 : u === 'min' ? 60 : u === 'h' ? 3600 : 1);
    const t0S = parsed.records.length > 0 ? Number(parsed.records[0].timeRaw) * timeScaleOf(parsed.records[0].timeUnit) : 0;
    let stepOrd = 0;
    let prevNs: number | null = null;
    let prevPhase: RawPhase | null = null;

    samples = parsed.records.map((rec, idx) => {
      const currentMa = rec.currentA * 1000;
      const phase: RawPhase = rec.mode === 3 || Math.abs(rec.currentA) <= 1e-9 ? 'rest' : rec.currentA > 0 ? 'charge' : 'discharge';
      if (prevPhase === null || phase !== prevPhase || (rec.ns !== null && rec.ns !== prevNs)) {
        stepOrd += 1; prevPhase = phase; prevNs = rec.ns;
      }
      const singleCap = sidecar.singleCapMah ? sidecar.singleCapMah[idx] : null;
      return {
        timeS: Number(rec.timeRaw) * timeScaleOf(rec.timeUnit) - t0S, stepTimeS: rec.stepTimeS,
        voltageV: rec.voltageV, currentMa, phase, stepOrdinal: stepOrd,
        stepToken: `${stepOrd}:${rec.ns ?? ''}:${phase}`, isExplicitCvStep: rec.mode === 2,
        explicitCycle: sidecar.explicitCycles ? sidecar.explicitCycles[idx] : null,
        rawQChgMah: rec.qChargeAh !== null ? rec.qChargeAh * 1000 : phase === 'charge' ? singleCap : null,
        rawQDchgMah: rec.qDischargeAh !== null ? rec.qDischargeAh * 1000 : phase === 'discharge' ? singleCap : null,
      };
    });
    cycleNumberSource = sidecar.explicitCycles ? 'explicit_column' : 'reconstructed_polarity';
    metadata = toCyclingMetadata(parsed.metadata);
  } else {
    const isXlsx = isZipBytes(bytes) || lowerName.endsWith('.xlsx');
    sourceFormat = isXlsx ? 'tabular_xlsx' : lowerName.endsWith('.tsv') ? 'tabular_tsv' : lowerName.endsWith('.txt') ? 'tabular_txt' : 'tabular_csv';

    let unifiedTable: { table: string[][]; headerRowIndex: number; columns: TabularColumnMap; extraMetaRows: string[][] } | null = null;
    if (isXlsx) {
      unifiedTable = await readXlsxCyclingSheet(bytes, signal);
    } else {
      const table = parseDelimitedTextTable(decodeTextPreview(bytes), signal);
      if (table.length >= 2) {
        for (let r = 0; r < Math.min(table.length, 50); r += 1) {
          const cols = matchCyclingTabularColumns(table[r]);
          if (cols) { unifiedTable = { table, headerRowIndex: r, columns: cols, extraMetaRows: [] }; break; }
        }
      }
    }
    throwIfAborted(signal);

    if (unifiedTable) {
      const extracted = parseUnifiedTabularSamples({ ...unifiedTable, signal });
      if (extracted.samples.length > 0) {
        samples = extracted.samples;
        cycleNumberSource = extracted.hasExplicitCycleCol ? 'explicit_column' : 'reconstructed_polarity';
        metadata = {
          instrumentId: 'TabularCycler', channelId: null, activeMassMg: extracted.activeMassMg,
          currentRangeMa: null, voltageRangeV: null, remark: null, parserProfileId: 'cycling-tabular-unified-v1',
        };
      } else {
        unifiedTable = null;
      }
    }

    if (!unifiedTable) {
      const parsed = await parseCyclerTabular(bytes, fileName);
      throwIfAborted(signal);
      warnings = [...parsed.warnings];
      const t0Ns = parsed.records.length > 0 ? parsed.records[0].timeNs : 0n;
      let stepOrd = 0;
      let prevKey = '';
      samples = parsed.records.map((rec) => {
        const key = `${rec.vendorStepId ?? ''}:${rec.canonicalStepType}`;
        if (key !== prevKey) { stepOrd += 1; prevKey = key; }
        const isExplicitCv = rec.vendorStepType !== null && /^cv([_\-\s]|$)|constant\s*voltage|恒压/i.test(rec.vendorStepType.trim());
        const currentMa = rec.currentA * 1000;
        return {
          timeS: Number(rec.timeNs - t0Ns) / 1e9,
          stepTimeS: rec.stepTimeNs !== null ? Number(rec.stepTimeNs) / 1e9 : null,
          voltageV: rec.voltageV, currentMa, phase: canonicalToRawPhase(rec.canonicalStepType, currentMa),
          stepOrdinal: stepOrd, stepToken: `${stepOrd}:${rec.vendorStepId ?? ''}:${rec.vendorStepType ?? ''}`,
          isExplicitCvStep: isExplicitCv, explicitCycle: null,
          rawQChgMah: rec.chargeCapacityAh !== null ? rec.chargeCapacityAh * 1000 : null,
          rawQDchgMah: rec.dischargeCapacityAh !== null ? rec.dischargeCapacityAh * 1000 : null,
        };
      });
      cycleNumberSource = 'reconstructed_polarity';
      metadata = toCyclingMetadata(parsed.metadata);
    } else {
      metadata = metadata!;
    }
  }

  throwIfAborted(signal);
  const segments = groupIntoActiveSegments(samples);
  if (segments.length === 0) throw new Error('cycling_dataset_no_active_charge_discharge_steps');

  const { halfCycles, hasExplicitCycles } = buildLogicalHalfCycles(segments);
  if (!hasExplicitCycles) cycleNumberSource = 'reconstructed_polarity';

  const capacityConvention = detectCapacityConvention(halfCycles);
  const branches = materializeBranches({ halfCycles, convention: capacityConvention, warnings });
  throwIfAborted(signal);
  const cycleNumbers = [...new Set(branches.map((b) => b.cycleNumber))].sort((a, b) => a - b);
  const firstActivePolarity = branches.length > 0 ? branches[0].polarity : null;

  return {
    schemaVersion: 'cycling-dataset-v1', datasetId,
    fileName: sourcePath.replace(/^.*\//, '') || sourcePath, sourcePath,
    contentSignature, sourceFormat, capacityConvention, cycleNumberSource,
    totalRecords: samples.length, cycleNumbers, firstActivePolarity, branches, metadata, warnings,
  };
}
