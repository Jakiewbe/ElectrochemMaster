import { decodeHeaderPreview } from '../platform/fileClassification';
import type { CCCurve, CCSegment, SpectrumData } from './types';

const ASCII_DECODER = new TextDecoder('utf-8', { fatal: false });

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

/** Browser-preview fallback EIS parser (used only outside Tauri WebView). */
export function parseEisBytesFallback(fileName: string, bytes: Uint8Array): SpectrumData {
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
    z_mod_ohm.push(
      parts.length > 3 && Number.isFinite(Number(parts[3])) ? Number(parts[3]) : Math.hypot(zr, zi),
    );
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

/** Browser-preview fallback CHI CC binary parser (used only outside Tauri WebView). */
export function parseCcBytesFallback(files: Array<{ name: string; bytes: Uint8Array }>): CCCurve[] {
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
