import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { XlsxCellValue } from '../app/xlsx';
import { saveExportBlob } from '../app/fileExport';
import type {
  BatchSpectrumSpec,
  BatchSummary,
  CCCurve,
  CCSegment,
  ClassifiedFile,
  DevResourcePaths,
  FileDomain,
  FitOutcome,
  InspectDataResult,
  LinKkResult,
  MatlabDrtRequest,
  MatlabDrtResult,
  NativeDrtResult,
  SpectrumData,
} from './types';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const DEFAULT_SAVE_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * Show a native Tauri Save dialog (or browser download fallback) and stream `blob`
 * via atomic same-directory staging + raw binary IPC chunks so interrupted writes never
 * leave truncated `.ecproject` / `.pulselab` / `.xlsx` files.
 * Returns the saved path (or filename in browser mode), or `null` when the user cancels.
 */
export async function saveBlobWithNativeDialog(
  defaultFileName: string,
  blob: Blob,
  filterLabel?: string,
  chunkSize = DEFAULT_SAVE_CHUNK_BYTES,
  onProgress?: (writtenBytes: number, totalBytes: number) => void,
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) {
    await saveExportBlob(defaultFileName, blob);
    return defaultFileName;
  }

  const ext = defaultFileName.includes('.') ? defaultFileName.split('.').pop() ?? '*' : '*';
  const outPath = await save({
    defaultPath: defaultFileName,
    filters: [{ name: filterLabel ?? ext.toUpperCase(), extensions: [ext] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;

  const step = Math.max(4096, Math.trunc(chunkSize));
  const writeId = await invoke<string>('begin_atomic_file_write_cmd', {
    targetPath: outPath,
  });
  try {
    for (let offset = 0; offset < blob.size; offset += step) {
      if (shouldContinue && !shouldContinue()) {
        await invoke('abort_atomic_file_write_cmd', { writeId }).catch(() => undefined);
        return null;
      }
      const slice = blob.slice(offset, Math.min(offset + step, blob.size));
      const bytes = new Uint8Array(await slice.arrayBuffer());
      await invoke<number>('append_atomic_file_chunk_cmd', bytes, {
        headers: { 'x-write-id': writeId },
      });
      onProgress?.(Math.min(offset + bytes.byteLength, blob.size), blob.size);
    }
    if (shouldContinue && !shouldContinue()) {
      await invoke('abort_atomic_file_write_cmd', { writeId }).catch(() => undefined);
      return null;
    }
    return await invoke<string>('finish_atomic_file_write_cmd', { writeId });
  } catch (err) {
    await invoke('abort_atomic_file_write_cmd', { writeId }).catch(() => undefined);
    throw err;
  }
}

const ASCII_DECODER = new TextDecoder('utf-8', { fatal: false });

function decodeHeaderPreview(headerBytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(headerBytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(headerBytes);
    } catch {
      return ASCII_DECODER.decode(headerBytes);
    }
  }
}

function hasEisHeaderMarkers(lowerHead: string): boolean {
  return (
    lowerHead.includes('freq/hz') ||
    lowerHead.includes('|z|') ||
    lowerHead.includes("z'") ||
    lowerHead.includes('re(z)')
  );
}

function hasPulseHeaderMarkers(lowerHead: string): boolean {
  return (
    lowerHead.includes('step type') ||
    lowerHead.includes('step_type') ||
    lowerHead.includes('step_index') ||
    lowerHead.includes('step index') ||
    lowerHead.includes('工步类型') ||
    lowerHead.includes('工步号') ||
    lowerHead.includes('cc_dchg') ||
    lowerHead.includes('cc_chg') ||
    lowerHead.includes('dchg') ||
    lowerHead.includes('rest') ||
    lowerHead.includes('total time') ||
    lowerHead.includes('总时间') ||
    lowerHead.includes('voltage(v)') ||
    lowerHead.includes('电压(v)') ||
    lowerHead.includes('current(ma)') ||
    lowerHead.includes('电流(ma)') ||
    lowerHead.includes('current(a)') ||
    lowerHead.includes('电流(a)') ||
    lowerHead.includes('time/s') ||
    lowerHead.includes('time(s)') ||
    lowerHead.includes('time (s)') ||
    lowerHead.includes('test_time') ||
    lowerHead.includes('step time') ||
    lowerHead.includes('step_time') ||
    lowerHead.includes('ewe/v') ||
    lowerHead.includes('ecell/v') ||
    lowerHead.includes('<i/ma>') ||
    lowerHead.includes('<i>/ma') ||
    lowerHead.includes('i/ma') ||
    lowerHead.includes('i/ua') ||
    lowerHead.includes('i/a') ||
    lowerHead.includes('voltage/v') ||
    lowerHead.includes('voltage (v)') ||
    lowerHead.includes('current/ma') ||
    lowerHead.includes('current/a') ||
    lowerHead.includes('q charge') ||
    lowerHead.includes('q discharge') ||
    lowerHead.includes('工步时间') ||
    lowerHead.includes('测试时间')
  );
}

export function classifyFileHeader(fileName: string, headerBytes: Uint8Array): FileDomain {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.ndax') || lower.endsWith('.ndc') || lower.endsWith('.cex') || lower.endsWith('.xlsx')) {
    return 'pulse';
  }
  if (
    lower.endsWith('.pulselab') ||
    lower.endsWith('.ecproject') ||
    lower.endsWith('.ecmaster') ||
    lower.endsWith('.gittdcr') ||
    lower.endsWith('.json')
  ) {
    return 'project';
  }
  if (lower.endsWith('.bin')) {
    const headStr = ASCII_DECODER.decode(headerBytes.subarray(0, 128));
    if (
      (headStr.slice(8, 10) === 'CP' && headStr.includes('Chronopotentiometry')) ||
      (headStr.slice(8, 13) === 'ISTEP' && headStr.includes('Multi-Current Steps'))
    ) {
      return 'cc';
    }
    if (headStr.slice(0, 32).includes('IMP')) {
      return 'eis';
    }
    return 'unknown';
  }
  if (lower.endsWith('.mpt')) {
    const headStr = decodeHeaderPreview(headerBytes.subarray(0, 65536)).toLowerCase();
    return hasEisHeaderMarkers(headStr) ||
      headStr.includes('potentio electrochemical impedance') ||
      headStr.includes('galvano electrochemical impedance')
      ? 'eis'
      : 'pulse';
  }
  if (lower.endsWith('.txt') || lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const headStr = decodeHeaderPreview(headerBytes.subarray(0, 65536)).toLowerCase();
    if (!hasEisHeaderMarkers(headStr) && hasPulseHeaderMarkers(headStr)) {
      return 'pulse';
    }
    return 'eis';
  }
  return 'unknown';
}

// ============================================================================
// Browser Fallback Parsers (Used only when previewing outside Tauri WebView)
// ============================================================================

function parseMptFloat(raw: string | undefined): number {
  if (raw === undefined) return Number.NaN;
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  const normalized =
    trimmed.includes(',') && !trimmed.includes('.') ? trimmed.replace(',', '.') : trimmed;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : Number.NaN;
}

function splitBiologicLine(line: string, delimiter: '\t' | ';' | ',' | ' '): string[] {
  if (delimiter === ' ') {
    return line.trim().split(/\s+/).filter(Boolean);
  }
  return line.split(delimiter).map((cell) => cell.trim());
}

function detectBiologicDelimiter(headerLine: string): '\t' | ';' | ',' | ' ' {
  if (headerLine.includes('\t')) return '\t';
  if (headerLine.includes(';')) return ';';
  if (headerLine.includes(',')) return ',';
  return ' ';
}

function isBiologicEisHeaderLine(line: string): boolean {
  const lower = line.toLowerCase();
  return lower.includes('freq/hz') && (lower.includes('re(z)') || lower.includes('im(z)'));
}

function impedanceUnitScale(normalizedHeader: string): number {
  if (normalizedHeader.endsWith('/mohm') || normalizedHeader.endsWith('/mω')) return 1e-3;
  if (normalizedHeader.endsWith('/kohm') || normalizedHeader.endsWith('/kω')) return 1e3;
  return 1;
}

function tryParseBiologicMptEisFallback(fileName: string, rawText: string): SpectrumData | null {
  const cleanText = rawText.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r\n|\n|\r/);
  const firstNonEmpty = lines.find((line) => line.trim() !== '')?.trim() ?? '';
  const isEcLab = firstNonEmpty.startsWith('EC-Lab ASCII FILE');
  const headerIdx = lines.findIndex(isBiologicEisHeaderLine);
  if (!isEcLab && headerIdx === -1) return null;

  if (headerIdx === -1) {
    throw new Error(`BioLogic EC-Lab 文件缺少 EIS 阻抗列 (freq/Hz, Re(Z)/Im(Z)): ${fileName}`);
  }

  const header: Record<string, string> = {};
  let instrumentModel = 'BioLogic';
  let technique = '';
  let note = '';
  for (let i = 0; i < headerIdx; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx !== -1) {
      const k = trimmed.slice(0, colonIdx).trim();
      const v = trimmed.slice(colonIdx + 1).trim();
      if (k) header[k] = v;
      const lowerK = k.toLowerCase();
      if (lowerK === 'device' && v) instrumentModel = v;
      else if (lowerK === 'comments' && v) note = v;
      else if (lowerK === 'technique' && v) technique = v;
    } else if (!trimmed.startsWith('EC-Lab ASCII FILE') && !technique) {
      technique = trimmed;
    }
  }
  if (!technique) technique = 'A.C. Impedance';

  const delimiter = detectBiologicDelimiter(lines[headerIdx]);
  const headers = splitBiologicLine(lines[headerIdx], delimiter).map((cell) =>
    cell.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ''),
  );

  let freqCol = -1;
  let reCol = -1;
  let reScale = 1;
  let imCol = -1;
  let imScale = 1;
  let negateImag = false;
  let modCol = -1;
  let modScale = 1;
  let phaseCol = -1;

  headers.forEach((h, idx) => {
    if (freqCol === -1 && (h === 'freq/hz' || h.startsWith('freq/hz'))) {
      freqCol = idx;
    } else if (reCol === -1 && h.includes('re(z)')) {
      reCol = idx;
      reScale = impedanceUnitScale(h);
    } else if (h.includes('-im(z)')) {
      imCol = idx;
      imScale = impedanceUnitScale(h);
      negateImag = true;
    } else if (imCol === -1 && h.includes('im(z)')) {
      imCol = idx;
      imScale = impedanceUnitScale(h);
      negateImag = false;
    } else if (modCol === -1 && h.includes('|z|')) {
      modCol = idx;
      modScale = impedanceUnitScale(h);
    } else if (phaseCol === -1 && h.includes('phase(z)')) {
      phaseCol = idx;
    }
  });

  if (freqCol === -1 || reCol === -1 || imCol === -1) {
    throw new Error(`BioLogic EC-Lab 文件缺少必要的 freq/Hz / Re(Z) / Im(Z) 列: ${fileName}`);
  }

  const freq_hz: number[] = [];
  const z_real_ohm: number[] = [];
  const z_imag_ohm: number[] = [];
  const z_mod_ohm: number[] = [];
  const phase_deg: number[] = [];

  for (const line of lines.slice(headerIdx + 1)) {
    if (!line.trim()) continue;
    const parts = splitBiologicLine(line, delimiter);
    const f = parseMptFloat(parts[freqCol]);
    const zrRaw = parseMptFloat(parts[reCol]);
    const ziRaw = parseMptFloat(parts[imCol]);
    if (!Number.isFinite(f) || !Number.isFinite(zrRaw) || !Number.isFinite(ziRaw)) continue;
    const zr = zrRaw * reScale;
    const ziScaled = ziRaw * imScale;
    const zi = negateImag ? (ziScaled === 0 ? 0 : -ziScaled) : ziScaled;
    const zmRaw = modCol >= 0 ? parseMptFloat(parts[modCol]) : Number.NaN;
    const phRaw = phaseCol >= 0 ? parseMptFloat(parts[phaseCol]) : Number.NaN;

    freq_hz.push(f);
    z_real_ohm.push(zr);
    z_imag_ohm.push(zi);
    z_mod_ohm.push(Number.isFinite(zmRaw) ? zmRaw * modScale : Math.hypot(zr, zi));
    phase_deg.push(Number.isFinite(phRaw) ? phRaw : (Math.atan2(zi, zr) * 180) / Math.PI);
  }

  if (freq_hz.length === 0) {
    throw new Error(`未从 BioLogic .mpt 文件中解析到有效阻抗频点: ${fileName}`);
  }

  return {
    metadata: {
      file_path: fileName,
      technique,
      instrument_model: instrumentModel,
      acquired_at: null,
      note,
      header,
      source_format: 'mpt',
    },
    freq_hz,
    z_real_ohm,
    z_imag_ohm,
    z_mod_ohm,
    phase_deg,
  };
}

function parseEisBytesFallback(fileName: string, bytes: Uint8Array): SpectrumData {
  const head = ASCII_DECODER.decode(bytes.subarray(0, 128));
  if (fileName.toLowerCase().endsWith('.bin') || head.slice(0, 32).includes('IMP')) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let count = 0;
    for (const off of [0x25e, 0x266]) {
      if (bytes.byteLength >= off + 2) {
        const c = view.getUint16(off, true);
        if (c >= 5 && c * 16 <= bytes.byteLength) {
          count = c;
          break;
        }
      }
    }
    if (count < 5) {
      throw new Error(`无法识别辰华 EIS 二进制点数: ${fileName}`);
    }
    const start = bytes.byteLength - count * 16;
    const freq_hz: number[] = [];
    const z_real_ohm: number[] = [];
    const z_imag_ohm: number[] = [];
    const z_mod_ohm: number[] = [];
    const phase_deg: number[] = [];
    for (let i = 0; i < count; i++) {
      const off = start + i * 16;
      const f = view.getFloat32(off, true);
      const zr = view.getFloat32(off + 8, true);
      const zi = view.getFloat32(off + 12, true);
      freq_hz.push(f);
      z_real_ohm.push(zr);
      z_imag_ohm.push(zi);
      z_mod_ohm.push(Math.hypot(zr, zi));
      phase_deg.push((Math.atan2(zi, zr) * 180) / Math.PI);
    }
    const inst = head.includes('CHI660F')
      ? 'CHI660F'
      : head.includes('CHI660E')
        ? 'CHI660E'
        : head.includes('CHI604E')
          ? 'CHI604E'
          : 'CHI';
    return {
      metadata: {
        file_path: fileName,
        technique: 'A.C. Impedance',
        instrument_model: inst,
        acquired_at: null,
        note: '',
        header: {},
        source_format: 'bin',
      },
      freq_hz,
      z_real_ohm,
      z_imag_ohm,
      z_mod_ohm,
      phase_deg,
    };
  }

  const text = decodeHeaderPreview(bytes);
  const biologicSpectrum = tryParseBiologicMptEisFallback(fileName, text);
  if (biologicSpectrum) {
    return biologicSpectrum;
  }

  const lines = text.split(/\r?\n/);
  const freqHeaderIdx = lines.findIndex((l) => l.trim().startsWith('Freq/Hz'));
  const dataLines = freqHeaderIdx >= 0 ? lines.slice(freqHeaderIdx + 2) : lines;

  const freq_hz: number[] = [];
  const z_real_ohm: number[] = [];
  const z_imag_ohm: number[] = [];
  const z_mod_ohm: number[] = [];
  const phase_deg: number[] = [];

  for (const line of dataLines) {
    const parts = line
      .trim()
      .split(/[\s,;]+/)
      .filter(Boolean);
    if (parts.length < 3) continue;
    const f = Number(parts[0]);
    const zr = Number(parts[1]);
    const zi = Number(parts[2]);
    if (!Number.isFinite(f) || !Number.isFinite(zr) || !Number.isFinite(zi)) continue;
    freq_hz.push(f);
    z_real_ohm.push(zr);
    z_imag_ohm.push(zi);
    z_mod_ohm.push(parts.length > 3 && Number.isFinite(Number(parts[3])) ? Number(parts[3]) : Math.hypot(zr, zi));
    phase_deg.push(
      parts.length > 4 && Number.isFinite(Number(parts[4]))
        ? Number(parts[4])
        : (Math.atan2(zi, zr) * 180) / Math.PI,
    );
  }
  if (freq_hz.length === 0) {
    throw new Error(`未解析到有效阻抗频点: ${fileName}`);
  }
  return {
    metadata: {
      file_path: fileName,
      technique: 'A.C. Impedance',
      instrument_model: 'CHI660F',
      acquired_at: null,
      note: '',
      header: {},
      source_format: fileName.toLowerCase().endsWith('.csv') ? 'csv' : 'txt',
    },
    freq_hz,
    z_real_ohm,
    z_imag_ohm,
    z_mod_ohm,
    phase_deg,
  };
}

function parseCcBytesFallback(files: Array<{ name: string; bytes: Uint8Array }>): CCCurve[] {
  const segments: CCSegment[] = [];
  for (const { name, bytes } of files) {
    if (!name.toLowerCase().endsWith('.bin')) continue;
    const head = ASCII_DECODER.decode(bytes.subarray(0, 96));
    const stem = name.replace(/\.bin$/i, '');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (head.slice(8, 10) === 'CP' && head.includes('Chronopotentiometry')) {
      const m = /^(.+?)_CC_(\d+p\d+)V$/i.exec(stem);
      if (!m) continue;
      const count = view.getUint16(0x262, true);
      const interval = view.getFloat32(0x45e, true);
      const sign = view.getInt16(0x4c4, true);
      const start = bytes.byteLength - count * 4;
      const v: number[] = [];
      for (let i = 0; i < count; i++) v.push(view.getFloat32(start + i * 4, true));
      const mode = sign < 0 ? 'charge' : 'discharge';
      const prefixParts = m[1].split('_');
      segments.push({
        source_path: name,
        source_name: name,
        sample_id: prefixParts[prefixParts.length - 1] || m[1],
        target_voltage_v: Number(m[2].replace(/p/i, '.')),
        mode,
        sample_interval_s: interval,
        voltage_v: v,
        current_sign_raw: sign,
        sequence_key: null,
      });
    } else if (head.slice(8, 13) === 'ISTEP' && head.includes('Multi-Current Steps')) {
      const m = /^(.+?)_CC_T(\d+(?:\.\d+)?)M$/i.exec(stem);
      if (!m || bytes.byteLength <= 0x699 + 4) continue;
      const count = Math.floor((bytes.byteLength - 0x699) / 4);
      const v: number[] = [];
      for (let i = 0; i < count; i++) v.push(view.getFloat32(0x699 + i * 4, true));
      const mode = v[v.length - 1] - v[0] > 0 ? 'charge' : 'discharge';
      const prefixParts = m[1].split('_');
      segments.push({
        source_path: name,
        source_name: name,
        sample_id: prefixParts[prefixParts.length - 1] || m[1],
        target_voltage_v: null,
        mode,
        sample_interval_s: 1.0,
        voltage_v: v,
        current_sign_raw: mode === 'charge' ? -1 : 1,
        sequence_key: Number(m[2]),
      });
    }
  }
  const grouped = new Map<string, CCSegment[]>();
  for (const seg of segments) {
    const k = `${seg.sample_id}__${seg.mode}`;
    const arr = grouped.get(k) ?? [];
    arr.push(seg);
    grouped.set(k, arr);
  }
  const curves: CCCurve[] = [];
  for (const [, group] of [...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    group.sort((a, b) => {
      if (a.sequence_key !== null || b.sequence_key !== null) {
        return (a.sequence_key ?? Infinity) - (b.sequence_key ?? Infinity);
      }
      const va = a.target_voltage_v ?? 0;
      const vb = b.target_voltage_v ?? 0;
      return a.mode === 'discharge' ? vb - va : va - vb;
    });
    const total_time_s: number[] = [];
    const segment_time_s: number[] = [];
    const voltage_v: number[] = [];
    const segment_index: number[] = [];
    const source_file: string[] = [];
    let offset = 0;
    group.forEach((seg, idx) => {
      seg.voltage_v.forEach((v, p) => {
        const t = p * seg.sample_interval_s;
        total_time_s.push(t + offset);
        segment_time_s.push(t);
        voltage_v.push(v);
        segment_index.push(idx + 1);
        source_file.push(seg.source_name);
      });
      offset += seg.voltage_v.length * seg.sample_interval_s;
    });
    curves.push({
      sample_id: group[0].sample_id,
      mode: group[0].mode,
      segments: group,
      total_time_s,
      segment_time_s,
      voltage_v,
      segment_index,
      source_file,
    });
  }
  if (curves.length === 0) {
    throw new Error('所选文件中未找到有效的辰华 CP / ISTEP 充放电分段记录。');
  }
  return curves;
}

// ============================================================================
// Public Unified Bridge API
// ============================================================================

export async function pickAndParseEisFiles(): Promise<SpectrumData[] | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: true,
    filters: [{ name: 'EIS 谱图 (.bin, .txt, .csv)', extensions: ['bin', 'txt', 'csv'] }],
  });
  if (!selected) return null;
  const paths = Array.isArray(selected) ? selected : [selected];
  const out: SpectrumData[] = [];
  for (const p of paths) {
    const spec = await invoke<SpectrumData>('parse_file', { path: p });
    out.push(spec);
  }
  return out;
}

export async function pickAndParseEisFolder(): Promise<SpectrumData[] | null> {
  if (!isTauriRuntime()) return null;
  const dir = await open({ directory: true, multiple: false });
  if (!dir || typeof dir !== 'string') return null;
  return invoke<SpectrumData[]>('parse_folder', { dir });
}

export async function parseEisBytes(fileName: string, bytes: Uint8Array): Promise<SpectrumData> {
  if (isTauriRuntime()) {
    return invoke<SpectrumData>('parse_eis_bytes_cmd', {
      fileName,
      bytes: Array.from(bytes),
    });
  }
  return parseEisBytesFallback(fileName, bytes);
}

export async function inspectSpectrum(
  spectrum: SpectrumData,
  mode?: string,
  manualSplits?: number[],
): Promise<InspectDataResult> {
  if (isTauriRuntime()) {
    return invoke<InspectDataResult>('inspect_spectrum_data', {
      spectrum,
      mode: mode ?? 'auto',
      manualSplits: manualSplits ?? null,
    });
  }
  const n = spectrum.freq_hz.length;
  const issues = [];
  if (spectrum.z_imag_ohm[0] > 0) {
    issues.push({ severity: 'info', message: '高频端虚部起点高于零。' });
  }
  let peakIdx = 0;
  for (let i = 1; i < n; i++) {
    if (-spectrum.z_imag_ohm[i] > -spectrum.z_imag_ohm[peakIdx]) peakIdx = i;
  }
  const split1 = manualSplits?.[0] ?? Math.min(n - 3, Math.max(peakIdx + 2, Math.floor(n * 0.68)));
  return {
    n_points: n,
    quality: {
      status: issues.some((i) => i.severity === 'error') ? 'fail' : 'pass',
      issues,
      kk_status: 'not_run',
      kk_message: 'KK/Z-HIT 未执行。',
      suspected_outlier_indices: [],
    },
    segmentation: {
      requested_mode: mode ?? 'auto',
      resolved_mode: mode === 'double' ? 'double' : 'single',
      peak_indices: mode === 'double' ? [Math.floor(n * 0.25), Math.floor(n * 0.6)] : [peakIdx],
      split_indices:
        mode === 'double'
          ? [manualSplits?.[0] ?? Math.floor(n * 0.42), manualSplits?.[1] ?? Math.floor(n * 0.78)]
          : [split1],
    },
  };
}

export interface EisFilterOptions {
  fMinHz?: number | null;
  fMaxHz?: number | null;
  excludedIndices?: number[] | null;
}

export async function runLinKk(
  spectrum: SpectrumData,
  filter?: EisFilterOptions,
): Promise<LinKkResult> {
  if (isTauriRuntime()) {
    return invoke<LinKkResult>('run_lin_kk_cmd', {
      spectrum,
      fMinHz: filter?.fMinHz ?? null,
      fMaxHz: filter?.fMaxHz ?? null,
      excludedIndices: filter?.excludedIndices?.length ? filter.excludedIndices : null,
    });
  }
  throw new Error('线性 Kramers–Kronig 矩阵求解需在桌面客户端运行。');
}

export async function fitSpectrum(
  spectrum: SpectrumData,
  modelKey: string,
  manualSplits?: number[] | null,
  removeInductive = true,
  filter?: EisFilterOptions,
): Promise<FitOutcome> {
  if (isTauriRuntime()) {
    return invoke<FitOutcome>('fit_spectrum_data', {
      spectrum,
      modelKey,
      manualSplits: manualSplits ?? null,
      removeInductive,
      fMinHz: filter?.fMinHz ?? null,
      fMaxHz: filter?.fMaxHz ?? null,
      excludedIndices: filter?.excludedIndices?.length ? filter.excludedIndices : null,
    });
  }
  throw new Error('复数非线性最小二乘拟合引擎需在 Tauri 桌面端调用 Rust 内核执行。');
}

export async function fitBatchSpectra(
  spectra: SpectrumData[],
  modelKey: string,
): Promise<BatchSummary> {
  if (isTauriRuntime()) {
    return invoke<BatchSummary>('fit_batch_spectra_cmd', { spectra, modelKey });
  }
  throw new Error('批量 CNLS 拟合需在 Tauri 桌面端调用 Rust 内核执行。');
}

export async function fitBatchWithSpecs(
  specs: BatchSpectrumSpec[],
  summaryModelKey: string,
): Promise<BatchSummary> {
  if (isTauriRuntime()) {
    return invoke<BatchSummary>('fit_batch_with_specs_cmd', {
      specs,
      summaryModelKey,
    });
  }
  throw new Error('批量 CNLS 拟合需在 Tauri 桌面端调用 Rust 内核执行。');
}

export interface EisExportAuditMeta {
  potentials?: Array<number | null>;
  potentialSources?: string[];
  needsRefits?: boolean[];
  drtResults?: NativeDrtResult[];
}

export async function exportEisData(
  spectra: SpectrumData[],
  fits: Array<FitOutcome | null>,
  fmt: 'xlsx' | 'csv' | 'txt',
  singleMode: boolean,
  suggestedStem: string,
  auditMeta?: EisExportAuditMeta,
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (isTauriRuntime()) {
    const ext = fmt;
    const outPath = await save({
      defaultPath: `${suggestedStem}.${ext}`,
      filters: [{ name: fmt.toUpperCase(), extensions: [ext] }],
    });
    if (!outPath) return null;
    if (shouldContinue && !shouldContinue()) return null;
    const written = await invoke<string[]>('export_eis_data_cmd', {
      outputPath: outPath,
      spectra,
      fits,
      fmt,
      singleMode,
      potentials: auditMeta?.potentials ?? null,
      potentialSources: auditMeta?.potentialSources ?? null,
      needsRefits: auditMeta?.needsRefits ?? null,
      drtResults:
        auditMeta?.drtResults && auditMeta.drtResults.length > 0 ? auditMeta.drtResults : null,
    });
    return written.join(', ');
  }

  // Browser XLSX fallback
  const columns = ['label', 'file', 'Rs', 'Rct', 'Rsei', 'Wo_R', 'Wo_T', 'Wo_P'];
  const rctRows: Record<string, XlsxCellValue>[] = spectra.map((s, idx) => {
    const stem = s.metadata.file_path.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
    const f = fits[idx];
    return {
      label: stem,
      file: stem,
      Rs: f?.parameters.Rs ?? null,
      Rct: f?.parameters.Rct ?? null,
      Rsei: f?.parameters.Rsei ?? null,
      Wo_R: f?.parameters.Wo_R ?? null,
      Wo_T: f?.parameters.Wo_T ?? null,
      Wo_P: f?.parameters.Wo_P ?? null,
    };
  });
  const sheets: Array<{ name: string; columns: string[]; rows: Record<string, XlsxCellValue>[] }> = [
    { name: 'rs_rct', columns, rows: rctRows },
  ];
  const drtList = auditMeta?.drtResults ?? [];
  if (drtList.length > 0) {
    const peakCols = [
      'label',
      'lambda_used',
      'rs_ohm',
      'rms_rel_residual_pct',
      'peak_index',
      'tau_s',
      'log10_tau',
      'characteristic_freq_hz',
      'gamma_peak_ohm',
      'area_r_ohm',
      'cpe_n_est',
    ];
    const peakRows: Record<string, XlsxCellValue>[] = [];
    for (const d of drtList) {
      if (d.peaks.length === 0) {
        peakRows.push({
          label: d.file_label,
          lambda_used: d.lambda_used,
          rs_ohm: d.rs_ohm,
          rms_rel_residual_pct: d.rms_rel_residual_pct,
          peak_index: null,
          tau_s: null,
          log10_tau: null,
          characteristic_freq_hz: null,
          gamma_peak_ohm: null,
          area_r_ohm: null,
          cpe_n_est: null,
        });
      } else {
        d.peaks.forEach((p, pi) => {
          peakRows.push({
            label: d.file_label,
            lambda_used: d.lambda_used,
            rs_ohm: d.rs_ohm,
            rms_rel_residual_pct: d.rms_rel_residual_pct,
            peak_index: pi + 1,
            tau_s: p.tau_s,
            log10_tau: p.log10_tau,
            characteristic_freq_hz: p.characteristic_freq_hz,
            gamma_peak_ohm: p.gamma_peak_ohm,
            area_r_ohm: p.area_r_ohm,
            cpe_n_est: p.cpe_n_est,
          });
        });
      }
    }
    sheets.push({ name: 'drt_peaks', columns: peakCols, rows: peakRows });
  }
  const { createXlsxWorkbook } = await import('../app/xlsx');
  if (shouldContinue && !shouldContinue()) return null;
  const blob = await createXlsxWorkbook(sheets);
  if (shouldContinue && !shouldContinue()) return null;
  await saveExportBlob(`${suggestedStem}.xlsx`, blob);
  return `${suggestedStem}.xlsx`;
}

export type OriginStylePreset = 'classic_heavy' | 'acs_modern' | 'nature_clean';

export const ORIGIN_STYLE_PRESET_OPTIONS: ReadonlyArray<{
  value: OriginStylePreset;
  label: string;
  hint: string;
}> = [
  {
    value: 'acs_modern',
    label: 'ACS / AM 现代',
    hint: 'Arial 粗体 · 2.2 pt 全框 · Okabe-Ito 高对比离散色 + 差异符号',
  },
  {
    value: 'nature_clean',
    label: 'Nature / Science 轻盈',
    hint: 'Arial 轻盈 · 1.5 pt 半开放轴 · 外指刻度 · NPG 离散色板',
  },
  {
    value: 'classic_heavy',
    label: '经典厚重 (Times)',
    hint: 'Times New Roman 粗体 · 3.0 pt 全框 · 内指刻度 · 蓝红系',
  },
];

export async function exportEisOriginOpju(
  spectra: SpectrumData[],
  fits: Array<FitOutcome | null>,
  drtResults: NativeDrtResult[] = [],
  suggestedStem = 'ElectrochemMaster_EIS_Origin',
  plotFont?: 'Arial' | 'Times New Roman',
  stylePreset: OriginStylePreset = 'classic_heavy',
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) {
    throw new Error('Origin (.opju) 工程导出需在桌面端应用中调用本机 OriginPro。');
  }
  await invoke<void>('preflight_origin_export_cmd');
  if (shouldContinue && !shouldContinue()) return null;
  const outPath = await save({
    defaultPath: `${suggestedStem}.opju`,
    filters: [{ name: 'OriginPro Project', extensions: ['opju'] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;
  return invoke<string>('export_eis_origin_opju_cmd', {
    outputPath: outPath,
    spectra,
    fits,
    drtResults,
    plotFont: plotFont ?? null,
    stylePreset,
  });
}

export async function exportPulseOriginOpju(
  payload: Record<string, unknown>,
  suggestedStem = 'ElectrochemMaster_Pulse_Origin',
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) {
    throw new Error('Origin (.opju) 工程导出需在桌面端应用中调用本机 OriginPro。');
  }
  await invoke<void>('preflight_origin_export_cmd');
  if (shouldContinue && !shouldContinue()) return null;
  const outPath = await save({
    defaultPath: `${suggestedStem}.opju`,
    filters: [{ name: 'OriginPro Project', extensions: ['opju'] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;
  return invoke<string>('export_pulse_origin_opju_cmd', {
    outputPath: outPath,
    payload,
  });
}

export async function computeNativeDrt(
  spectra: SpectrumData[],
  lambdaReg: number | null,
  pointsPerDecade = 15,
  highPrecision = false,
): Promise<NativeDrtResult[]> {
  if (isTauriRuntime()) {
    return invoke<NativeDrtResult[]>('compute_native_drt_cmd', {
      spectra,
      lambdaReg,
      pointsPerDecade,
      highPrecision,
    });
  }
  throw new Error('原生 Debye–Tikhonov NNLS DRT 求解需在桌面端运行。');
}

export async function exportNativeDrt(
  results: NativeDrtResult[],
  suggestedStem: string,
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) return null;
  const outPath = await save({
    defaultPath: `${suggestedStem}_native_drt.xlsx`,
    filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;
  return invoke<string>('export_native_drt_cmd', { outputPath: outPath, results });
}

export async function getMatlabResourcePaths(): Promise<DevResourcePaths> {
  if (!isTauriRuntime()) {
    return {
      matlab_exe: null,
      matlab_bridge_dir: null,
      drttools_dir: null,
      default_output_dir: null,
    };
  }
  return invoke<DevResourcePaths>('get_dev_resource_paths');
}

export async function runMatlabDrtBridge(req: MatlabDrtRequest): Promise<MatlabDrtResult> {
  return invoke<MatlabDrtResult>('run_matlab_drt', { req });
}

export async function exportDrtDirectoryWorkbook(
  drtDir: string,
  lineX: 'logtau' | 'tau',
  logtauBreaks: number[],
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) return null;
  const outPath = await save({
    defaultPath: 'drt_matrix.xlsx',
    filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;
  return invoke<string>('export_workbook_from_drt_dir', {
    req: {
      drt_dir: drtDir,
      output_path: outPath,
      line_x: lineX,
      logtau_breaks: logtauBreaks,
    },
  });
}

export async function pickDirectoryPath(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const dir = await open({ directory: true, multiple: false });
  return typeof dir === 'string' ? dir : null;
}

export async function pickExecutablePath(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const p = await open({
    directory: false,
    multiple: false,
    filters: [{ name: 'Executable', extensions: ['exe', 'bat', 'cmd'] }],
  });
  return typeof p === 'string' ? p : null;
}

export async function pickAndLoadCcFolder(): Promise<CCCurve[] | null> {
  if (!isTauriRuntime()) return null;
  const dir = await open({ directory: true, multiple: false });
  if (!dir || typeof dir !== 'string') return null;
  return invoke<CCCurve[]>('load_cc_folder_cmd', { dir });
}

export async function pickAndLoadCcFiles(): Promise<CCCurve[] | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: true,
    filters: [{ name: '辰华 CC 充放电分段 (.bin)', extensions: ['bin'] }],
  });
  if (!selected) return null;
  const paths = Array.isArray(selected) ? selected : [selected];
  if (paths.length === 0) return null;
  return invoke<CCCurve[]>('load_cc_paths_cmd', { paths });
}

export async function loadCcFromPaths(paths: string[]): Promise<CCCurve[]> {
  return invoke<CCCurve[]>('load_cc_paths_cmd', { paths });
}

export async function classifyNativePaths(paths: string[]): Promise<ClassifiedFile[]> {
  return invoke<ClassifiedFile[]>('classify_paths_cmd', { paths });
}

export async function parseEisFilePath(path: string): Promise<SpectrumData> {
  return invoke<SpectrumData>('parse_file', { path });
}

export async function readNativeFileBytes(path: string): Promise<Uint8Array> {
  const raw = await invoke<ArrayBuffer | Uint8Array | number[]>('read_file_binary_cmd', { path });
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return new Uint8Array(raw);
}

export async function pickUniversalNativePaths(): Promise<string[] | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: true,
    filters: [
      {
        name: '电化学实验与工程归档 (.bin, .txt, .csv, .tsv, .mpt, .xlsx, .ndax, .ndc, .cex, .ecproject, .pulselab, .json)',
        extensions: [
          'bin',
          'txt',
          'csv',
          'tsv',
          'mpt',
          'xlsx',
          'ndax',
          'ndc',
          'cex',
          'ecproject',
          'pulselab',
          'ecmaster',
          'json',
        ],
      },
    ],
  });
  if (!selected) return null;
  return Array.isArray(selected) ? selected : [selected];
}

export async function loadCcFromFiles(
  files: Array<{ name: string; bytes: Uint8Array }>,
): Promise<CCCurve[]> {
  if (isTauriRuntime()) {
    return invoke<CCCurve[]>('load_cc_payloads_cmd', {
      files: files.map((f) => ({ name: f.name, bytes: Array.from(f.bytes) })),
    });
  }
  return parseCcBytesFallback(files);
}

export async function exportCcCurves(
  curves: CCCurve[],
  fmt: 'xlsx' | 'csv' | 'txt',
  suggestedStem = 'cc_merged',
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (isTauriRuntime()) {
    const outPath = await save({
      defaultPath: `${suggestedStem}.${fmt}`,
      filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
    });
    if (!outPath) return null;
    if (shouldContinue && !shouldContinue()) return null;
    const written = await invoke<string[]>('export_cc_curves_cmd', {
      outputPath: outPath,
      curves,
      fmt,
    });
    return written.join(', ');
  }

  const columns = [
    'sample_id',
    'mode',
    'total_time_s',
    'segment_time_s',
    'voltage_v',
    'segment_index',
    'source_file',
  ];
  const curveRows: Record<string, XlsxCellValue>[] = [];
  for (const c of curves) {
    for (let i = 0; i < c.voltage_v.length; i++) {
      curveRows.push({
        sample_id: c.sample_id,
        mode: c.mode,
        total_time_s: c.total_time_s[i],
        segment_time_s: c.segment_time_s[i],
        voltage_v: c.voltage_v[i],
        segment_index: c.segment_index[i],
        source_file: c.source_file[i],
      });
    }
  }
  const { createXlsxWorkbook } = await import('../app/xlsx');
  if (shouldContinue && !shouldContinue()) return null;
  const blob = await createXlsxWorkbook([{ name: 'cc_curve', columns, rows: curveRows }]);
  if (shouldContinue && !shouldContinue()) return null;
  await saveExportBlob(`${suggestedStem}.xlsx`, blob);
  return `${suggestedStem}.xlsx`;
}
