import { decodeHeaderPreview } from '../platform/fileClassification';
import type { CCCurve, CCSegment, SpectrumData } from './types';

const ASCII_DECODER = new TextDecoder('utf-8', { fatal: false });
const CC_DATA_HEADER_END = 0x696;
const ISTEP_DATA_OFFSET = 0x699;

function parseMptFloat(raw: string | undefined): number {
  if (raw === undefined) return Number.NaN;
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  const normalized =
    trimmed.includes(',') && !trimmed.includes('.') ? trimmed.replace(',', '.') : trimmed;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : Number.NaN;
}

function parseFiniteFloat(raw: string | undefined): number {
  if (raw === undefined) return Number.NaN;
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : Number.NaN;
}

function splitDelimitedLine(line: string, delimiter: '\t' | ';' | ',' | ' '): string[] {
  if (delimiter === ' ') {
    return line.trim().split(/\s+/).filter(Boolean);
  }
  return line.split(delimiter).map((cell) => cell.trim());
}

function detectDelimiter(headerLine: string): '\t' | ';' | ',' | ' ' {
  if (headerLine.includes('\t')) return '\t';
  if (headerLine.includes(';')) return ';';
  if (headerLine.includes(',')) return ',';
  return ' ';
}

function isBiologicEisHeaderLine(line: string): boolean {
  const lower = line.replace(/^\uFEFF/, '').toLowerCase().replace(/\s+/g, '');
  return (
    (lower.includes('freq/hz') || lower.includes('freq/khz') || lower.includes('freq/mhz')) &&
    (lower.includes('re(z)') || lower.includes('im(z)'))
  );
}

function isUnitBoundaryChar(ch: string): boolean {
  return ch === '/' || ch === '(' || ch === '[' || ch === '{' || ch === '_' || ch === '-' || ch === ':';
}

function siPrefixScale(prefix: string): number | null {
  if (prefix === 'G') return 1e9;
  if (prefix === 'M') return 1e6;
  if (prefix === 'k' || prefix === 'K') return 1e3;
  if (prefix === 'm') return 1e-3;
  if (prefix === 'u' || prefix === '\u00b5' || prefix === '\u03bc') return 1e-6;
  return null;
}

/** Extract SI scale for Ohm/Ω/Ω tokens while preserving `'M'` (`1e6`) vs `'m'` (`1e-3`). */
function impedanceUnitScaleRaw(rawHeader: string): number {
  const compact = rawHeader.replace(/^\uFEFF/, '').replace(/\s+/g, '');
  const n = compact.length;
  for (let i = 0; i < n; i += 1) {
    const ch = compact[i];
    let rootLen = 0;
    if (ch === '\u03a9' || ch === '\u2126' || ch === '\u03c9') {
      rootLen = 1;
    } else if (i + 3 <= n && compact.slice(i, i + 3).toLowerCase() === 'ohm') {
      rootLen = i + 4 <= n && compact[i + 3].toLowerCase() === 's' ? 4 : 3;
    }
    if (rootLen === 0) continue;
    const end = i + rootLen;
    const endCh = compact[end];
    if (!(end === n || endCh === ')' || endCh === ']' || endCh === '}' || endCh === '.' || endCh === '\u00b7' || endCh === '*')) {
      continue;
    }
    if (i === 0 || isUnitBoundaryChar(compact[i - 1])) return 1;
    const scale = siPrefixScale(compact[i - 1]);
    if (scale !== null && (i === 1 || isUnitBoundaryChar(compact[i - 2]))) {
      return scale;
    }
  }
  return 1;
}

/** Extract SI scale for Hz tokens while preserving `'M'` (`MHz -> 1e6`) vs `'m'` (`mHz -> 1e-3`). */
function freqUnitScaleRaw(rawHeader: string): number {
  const compact = rawHeader.replace(/^\uFEFF/, '').replace(/\s+/g, '');
  const n = compact.length;
  for (let i = 0; i + 2 <= n; i += 1) {
    if (compact.slice(i, i + 2).toLowerCase() !== 'hz') continue;
    const end = i + 2;
    const endCh = compact[end];
    if (!(end === n || endCh === ')' || endCh === ']' || endCh === '}')) continue;
    if (i === 0 || isUnitBoundaryChar(compact[i - 1])) return 1;
    const scale = siPrefixScale(compact[i - 1]);
    if (scale !== null && (i === 1 || isUnitBoundaryChar(compact[i - 2]))) {
      return scale;
    }
  }
  return 1;
}

interface TabularHeaderMapping {
  delimiter: '\t' | ';' | ',' | ' ';
  freqCol: number;
  freqScale: number;
  reCol: number;
  reScale: number;
  imCol: number;
  imScale: number;
  negateImag: boolean;
  modCol: number;
  modScale: number;
  phaseCol: number;
  negatePhase: boolean;
}

function parseTabularHeaderMapping(headerLine: string): TabularHeaderMapping | null {
  const clean = headerLine.replace(/^\uFEFF/, '').trim();
  if (!clean) return null;
  const delimiter = detectDelimiter(clean);
  const cells = splitDelimitedLine(clean, delimiter);
  if (cells.length < 3) return null;

  let freqCol = -1;
  let freqScale = 1;
  let reCol = -1;
  let reScale = 1;
  let imCol = -1;
  let imScale = 1;
  let negateImag = false;
  let modCol = -1;
  let modScale = 1;
  let phaseCol = -1;
  let negatePhase = false;

  cells.forEach((rawCell, idx) => {
    const c = rawCell.replace(/^\uFEFF/, '').replace(/\s+/g, '').toLowerCase();
    if (!c) return;
    const isIm =
      c.includes("z''") ||
      c.includes('z"') ||
      c.includes('z\u2033') ||
      c.includes('z\u2032\u2032') ||
      c.includes('zimag') ||
      c.includes('z_imag') ||
      c.includes('zim') ||
      c.includes('z_im') ||
      c.includes('im(z)') ||
      c.includes('imag(z)') ||
      c.includes('imz') ||
      c.includes('imag_pos') ||
      c === 'zi' ||
      c === '-zi' ||
      /^(-)?zi[([/_]/.test(c);
    if (isIm) {
      const isNeg =
        c.startsWith('-') ||
        c.includes("-z''") ||
        c.includes('-z"') ||
        c.includes('-z\u2033') ||
        c.includes('-zim') ||
        c.includes('-z_im') ||
        c.includes('-im') ||
        c.includes('imag_pos');
      if (imCol === -1 || (isNeg && !negateImag)) {
        imCol = idx;
        imScale = impedanceUnitScaleRaw(rawCell);
        negateImag = isNeg;
      }
      return;
    }

    const isRe =
      c.includes("z'") ||
      c.includes('z\u2032') ||
      c.includes('zreal') ||
      c.includes('z_real') ||
      c.includes('zre') ||
      c.includes('z_re') ||
      c.includes('re(z)') ||
      c.includes('real(z)') ||
      c.includes('rez') ||
      c === 'zr' ||
      /^zr[([/_]/.test(c);
    if (reCol === -1 && isRe) {
      reCol = idx;
      reScale = impedanceUnitScaleRaw(rawCell);
      return;
    }

    const isFreq = c.includes('freq') || c === 'f' || c === 'hz' || /^f[([/_]/.test(c);
    if (freqCol === -1 && isFreq) {
      freqCol = idx;
      freqScale = freqUnitScaleRaw(rawCell);
      return;
    }

    const isMod = c.includes('|z|') || c.includes('zmod') || c.includes('z_mod') || c.includes('modulus');
    if (modCol === -1 && isMod) {
      modCol = idx;
      modScale = impedanceUnitScaleRaw(rawCell);
      return;
    }

    const isPhase = c.includes('phase') || c.includes('zphz') || c.includes('phi');
    if (phaseCol === -1 && isPhase) {
      phaseCol = idx;
      negatePhase = c.startsWith('-') || c.includes('-phase') || c.includes('-phi');
    }
  });

  const resolvedFreq = freqCol >= 0 ? freqCol : 0;
  const resolvedRe = reCol >= 0 ? reCol : 1;
  const resolvedIm = imCol >= 0 ? imCol : 2;
  if (resolvedFreq === resolvedRe || resolvedFreq === resolvedIm || resolvedRe === resolvedIm) {
    return null;
  }
  if (freqCol === -1) freqScale = freqUnitScaleRaw(cells[resolvedFreq]);
  if (reCol === -1) reScale = impedanceUnitScaleRaw(cells[resolvedRe]);
  if (imCol === -1) {
    imScale = impedanceUnitScaleRaw(cells[resolvedIm]);
    negateImag = cells[resolvedIm].trim().startsWith('-');
  }

  return {
    delimiter,
    freqCol: resolvedFreq,
    freqScale,
    reCol: resolvedRe,
    reScale,
    imCol: resolvedIm,
    imScale,
    negateImag,
    modCol,
    modScale,
    phaseCol,
    negatePhase,
  };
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

  const delimiter = detectDelimiter(lines[headerIdx]);
  const rawHeaders = splitDelimitedLine(lines[headerIdx], delimiter);
  const headers = rawHeaders.map((cell) =>
    cell.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ''),
  );

  let freqCol = -1;
  let freqScale = 1;
  let reCol = -1;
  let reScale = 1;
  let imCol = -1;
  let imScale = 1;
  let negateImag = false;
  let modCol = -1;
  let modScale = 1;
  let phaseCol = -1;

  headers.forEach((h, idx) => {
    const rawH = rawHeaders[idx];
    if (
      freqCol === -1 &&
      (h === 'freq/hz' || h.startsWith('freq/hz') || h.startsWith('freq/khz') || h.startsWith('freq/mhz'))
    ) {
      freqCol = idx;
      freqScale = freqUnitScaleRaw(rawH);
    } else if (reCol === -1 && h.includes('re(z)')) {
      reCol = idx;
      reScale = impedanceUnitScaleRaw(rawH);
    } else if (h.includes('-im(z)')) {
      imCol = idx;
      imScale = impedanceUnitScaleRaw(rawH);
      negateImag = true;
    } else if (imCol === -1 && h.includes('im(z)')) {
      imCol = idx;
      imScale = impedanceUnitScaleRaw(rawH);
      negateImag = false;
    } else if (modCol === -1 && h.includes('|z|')) {
      modCol = idx;
      modScale = impedanceUnitScaleRaw(rawH);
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
    const parts = splitDelimitedLine(line, delimiter);
    const fRaw = parseMptFloat(parts[freqCol]);
    const zrRaw = parseMptFloat(parts[reCol]);
    const ziRaw = parseMptFloat(parts[imCol]);
    const f = fRaw * freqScale;
    if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(zrRaw) || !Number.isFinite(ziRaw)) continue;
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
      if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(zr) || !Number.isFinite(zi)) continue;
      freq_hz.push(f);
      z_real_ohm.push(zr);
      z_imag_ohm.push(zi);
      z_mod_ohm.push(Math.hypot(zr, zi));
      phase_deg.push((Math.atan2(zi, zr) * 180) / Math.PI);
    }
    if (freq_hz.length === 0) {
      throw new Error(`未从辰华 EIS 二进制文件中解析到有效阻抗频点: ${fileName}`);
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

  const freq_hz: number[] = [];
  const z_real_ohm: number[] = [];
  const z_imag_ohm: number[] = [];
  const z_mod_ohm: number[] = [];
  const phase_deg: number[] = [];

  if (freqHeaderIdx >= 0) {
    for (const line of lines.slice(freqHeaderIdx + 2)) {
      const parts = line
        .trim()
        .split(/[\s,;]+/)
        .filter(Boolean);
      if (parts.length < 3) continue;
      const f = parseFiniteFloat(parts[0]);
      const zr = parseFiniteFloat(parts[1]);
      const zi = parseFiniteFloat(parts[2]);
      if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(zr) || !Number.isFinite(zi)) continue;
      const zm = parts.length > 3 ? parseFiniteFloat(parts[3]) : Number.NaN;
      const ph = parts.length > 4 ? parseFiniteFloat(parts[4]) : Number.NaN;
      freq_hz.push(f);
      z_real_ohm.push(zr);
      z_imag_ohm.push(zi);
      z_mod_ohm.push(Number.isFinite(zm) ? zm : Math.hypot(zr, zi));
      phase_deg.push(Number.isFinite(ph) ? ph : (Math.atan2(zi, zr) * 180) / Math.PI);
    }
  } else {
    const nonEmptyLines = lines.filter((l) => l.trim() !== '');
    if (nonEmptyLines.length > 0) {
      const firstParts = nonEmptyLines[0].trim().split(/[\s,;]+/).filter(Boolean);
      const headerless =
        firstParts.length >= 3 &&
        Number.isFinite(parseFiniteFloat(firstParts[0])) &&
        Number.isFinite(parseFiniteFloat(firstParts[1])) &&
        Number.isFinite(parseFiniteFloat(firstParts[2]));

      if (headerless) {
        for (const line of nonEmptyLines) {
          const parts = line.trim().split(/[\s,;]+/).filter(Boolean);
          if (parts.length < 3) continue;
          const f = parseFiniteFloat(parts[0]);
          const zr = parseFiniteFloat(parts[1]);
          const zi = parseFiniteFloat(parts[2]);
          if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(zr) || !Number.isFinite(zi)) continue;
          const zm = parts.length > 3 ? parseFiniteFloat(parts[3]) : Number.NaN;
          const ph = parts.length > 4 ? parseFiniteFloat(parts[4]) : Number.NaN;
          freq_hz.push(f);
          z_real_ohm.push(zr);
          z_imag_ohm.push(zi);
          z_mod_ohm.push(Number.isFinite(zm) ? zm : Math.hypot(zr, zi));
          phase_deg.push(Number.isFinite(ph) ? ph : (Math.atan2(zi, zr) * 180) / Math.PI);
        }
      } else {
        const mapping = parseTabularHeaderMapping(nonEmptyLines[0]);
        if (mapping) {
          const maxReq = Math.max(mapping.freqCol, mapping.reCol, mapping.imCol);
          for (const line of nonEmptyLines.slice(1)) {
            const parts = splitDelimitedLine(line, mapping.delimiter);
            if (parts.length <= maxReq) continue;
            const fRaw = parseFiniteFloat(parts[mapping.freqCol]);
            const zrRaw = parseFiniteFloat(parts[mapping.reCol]);
            const ziRaw = parseFiniteFloat(parts[mapping.imCol]);
            const f = fRaw * mapping.freqScale;
            if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(zrRaw) || !Number.isFinite(ziRaw)) {
              continue;
            }
            const zr = zrRaw * mapping.reScale;
            const ziScaled = ziRaw * mapping.imScale;
            const zi = mapping.negateImag && ziScaled !== 0 ? -ziScaled : ziScaled;
            const zmRaw = mapping.modCol >= 0 ? parseFiniteFloat(parts[mapping.modCol]) : Number.NaN;
            const phRaw = mapping.phaseCol >= 0 ? parseFiniteFloat(parts[mapping.phaseCol]) : Number.NaN;
            const ph = Number.isFinite(phRaw)
              ? mapping.negatePhase && phRaw !== 0
                ? -phRaw
                : phRaw
              : (Math.atan2(zi, zr) * 180) / Math.PI;
            freq_hz.push(f);
            z_real_ohm.push(zr);
            z_imag_ohm.push(zi);
            z_mod_ohm.push(Number.isFinite(zmRaw) ? zmRaw * mapping.modScale : Math.hypot(zr, zi));
            phase_deg.push(ph);
          }
        }
      }
    }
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

function matchCcStem(stem: string): { prefix: string; sampleId: string; targetV: number } | null {
  const upper = stem.toUpperCase();
  const idx = upper.lastIndexOf('_CC_');
  if (idx <= 0) return null;
  const prefix = stem.slice(0, idx);
  const rest = stem.slice(idx + 4);
  if (!rest.toUpperCase().endsWith('V')) return null;
  const targetRaw = rest.slice(0, -1);
  const m = /^(\d+)[pP](\d+)$/.exec(targetRaw);
  if (!m) return null;
  const targetV = Number(`${m[1]}.${m[2]}`);
  if (!Number.isFinite(targetV)) return null;
  const parts = prefix.split('_');
  return { prefix, sampleId: parts[parts.length - 1] || prefix, targetV };
}

function matchIstepStem(stem: string): { prefix: string; sampleId: string; seq: number } | null {
  const upper = stem.toUpperCase();
  const idx = upper.lastIndexOf('_CC_T');
  if (idx <= 0) return null;
  const prefix = stem.slice(0, idx);
  const rest = stem.slice(idx + 5);
  if (!rest.toUpperCase().endsWith('M')) return null;
  const numRaw = rest.slice(0, -1);
  if (!/^\d+(?:\.\d+)?$/.test(numRaw)) return null;
  const seq = Number(numRaw);
  if (!Number.isFinite(seq)) return null;
  const parts = prefix.split('_');
  return { prefix, sampleId: parts[parts.length - 1] || prefix, seq };
}

function disambiguateCcSampleIds(
  entries: Array<{ seg: CCSegment; fullPrefix: string }>,
): CCSegment[] {
  const prefixSets = new Map<string, Set<string>>();
  for (const { seg, fullPrefix } of entries) {
    const set = prefixSets.get(seg.sample_id) ?? new Set<string>();
    set.add(fullPrefix.toLowerCase());
    prefixSets.set(seg.sample_id, set);
  }
  return entries.map(({ seg, fullPrefix }) => {
    if ((prefixSets.get(seg.sample_id)?.size ?? 0) > 1) {
      return { ...seg, sample_id: fullPrefix };
    }
    return seg;
  });
}

function normalizeIstepModes(segments: CCSegment[]): CCSegment[] {
  const grouped = new Map<string, number[]>();
  segments.forEach((seg, idx) => {
    if (seg.sequence_key !== null) {
      const list = grouped.get(seg.sample_id) ?? [];
      list.push(idx);
      grouped.set(seg.sample_id, list);
    }
  });

  const out = segments.map((s) => ({ ...s }));
  for (const indices of grouped.values()) {
    if (indices.length < 2) continue;
    const ordered = [...indices].sort(
      (a, b) => (out[a].sequence_key ?? 0) - (out[b].sequence_key ?? 0),
    );
    const firstSeg = out[ordered[0]];
    const lastSeg = out[ordered[ordered.length - 1]];
    const overallDelta =
      lastSeg.voltage_v[lastSeg.voltage_v.length - 1] - firstSeg.voltage_v[0];
    if (overallDelta === 0) continue;
    const mode = overallDelta > 0 ? 'charge' : 'discharge';
    const sign = mode === 'charge' ? -1 : 1;
    for (const idx of indices) {
      out[idx].mode = mode;
      out[idx].current_sign_raw = sign;
    }
  }
  return out;
}

/** Browser-preview fallback CHI CC binary parser (used only outside Tauri WebView). */
export function parseCcBytesFallback(files: Array<{ name: string; bytes: Uint8Array }>): CCCurve[] {
  const sortedFiles = [...files].sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  );
  const rawEntries: Array<{ seg: CCSegment; fullPrefix: string }> = [];
  const errors: string[] = [];

  for (const { name, bytes } of sortedFiles) {
    if (!name.toLowerCase().endsWith('.bin') || bytes.byteLength < 96) continue;
    const head = ASCII_DECODER.decode(bytes.subarray(0, 96));
    const stem = name.replace(/^.*[/\\]/, '').replace(/\.bin$/i, '');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (head.slice(8, 10) === 'CP' && head.includes('Chronopotentiometry')) {
      const m = matchCcStem(stem);
      if (!m) {
        errors.push(`${name}: Invalid CC filename pattern`);
        continue;
      }
      if (bytes.byteLength < CC_DATA_HEADER_END + 8) {
        errors.push(`${name}: Invalid CC data length`);
        continue;
      }
      const count = view.getUint16(0x262, true);
      const interval = view.getFloat32(0x45e, true);
      const sign = view.getInt16(0x4c4, true);
      const byteLen = count * 4;
      if (count < 2 || bytes.byteLength < byteLen + CC_DATA_HEADER_END) {
        errors.push(`${name}: Invalid CC data length`);
        continue;
      }
      if (!Number.isFinite(interval) || interval <= 0 || sign === 0) {
        errors.push(`${name}: Invalid CC sampling interval or current direction`);
        continue;
      }
      const start = bytes.byteLength - byteLen;
      const v: number[] = [];
      let allFinite = true;
      for (let i = 0; i < count; i += 1) {
        const val = view.getFloat32(start + i * 4, true);
        if (!Number.isFinite(val)) {
          allFinite = false;
          break;
        }
        v.push(val);
      }
      if (!allFinite) {
        errors.push(`${name}: Non-finite CC voltage data`);
        continue;
      }
      const mode = sign < 0 ? 'charge' : 'discharge';
      const delta = v[v.length - 1] - v[0];
      if ((mode === 'charge' && delta <= 0) || (mode === 'discharge' && delta >= 0)) {
        errors.push(`${name}: CC voltage direction conflicts with ${mode}`);
        continue;
      }
      rawEntries.push({
        fullPrefix: m.prefix,
        seg: {
          source_path: name,
          source_name: name,
          sample_id: m.sampleId,
          target_voltage_v: m.targetV,
          mode,
          sample_interval_s: interval,
          voltage_v: v,
          current_sign_raw: sign,
          sequence_key: null,
        },
      });
    } else if (head.slice(8, 13) === 'ISTEP' && head.includes('Multi-Current Steps')) {
      if (bytes.byteLength <= ISTEP_DATA_OFFSET + 4) continue;
      const m = matchIstepStem(stem);
      if (!m) {
        errors.push(`${name}: Invalid ISTEP CC filename pattern`);
        continue;
      }
      const dataLen = bytes.byteLength - ISTEP_DATA_OFFSET;
      const count = Math.floor(dataLen / 4);
      if (dataLen % 4 !== 0 || count < 2) {
        errors.push(`${name}: Incomplete ISTEP CC data`);
        continue;
      }
      const v: number[] = [];
      let allFinite = true;
      for (let i = 0; i < count; i += 1) {
        const val = view.getFloat32(ISTEP_DATA_OFFSET + i * 4, true);
        if (!Number.isFinite(val)) {
          allFinite = false;
          break;
        }
        v.push(val);
      }
      if (!allFinite) {
        errors.push(`${name}: Non-finite ISTEP CC voltage data`);
        continue;
      }
      const delta = v[v.length - 1] - v[0];
      if (delta === 0) {
        errors.push(`${name}: Cannot determine ISTEP CC direction`);
        continue;
      }
      const mode = delta > 0 ? 'charge' : 'discharge';
      rawEntries.push({
        fullPrefix: m.prefix,
        seg: {
          source_path: name,
          source_name: name,
          sample_id: m.sampleId,
          target_voltage_v: null,
          mode,
          sample_interval_s: 1.0,
          voltage_v: v,
          current_sign_raw: mode === 'charge' ? -1 : 1,
          sequence_key: m.seq,
        },
      });
    }
  }

  if (errors.length > 0) {
    throw new Error(`CC 文件解析失败:\n${errors.join('\n')}`);
  }
  const segments = normalizeIstepModes(disambiguateCcSampleIds(rawEntries));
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
