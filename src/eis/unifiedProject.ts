import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';
import type {
  CCCurve,
  EisBatchConfig,
  EisSpectrumSettings,
  FitOutcome,
  LinKkResult,
  SpectrumData,
} from './types';

export const UNIFIED_PROJECT_SCHEMA = 'electrochemmaster_unified_v2';
const WORKBENCH_ENTRY_NAME = 'workbench-state.json';
const PULSE_ENTRY_NAME = 'pulse-archive.pulselab';
const KINETICS_ENTRY_NAME = 'kinetics-state.json';

export const MAX_WORKBENCH_STATE_BYTES = 128 * 1024 * 1024;
export const MAX_KINETICS_STATE_BYTES = 192 * 1024 * 1024;

export interface UnifiedWorkbenchStateV2 {
  kind: typeof UNIFIED_PROJECT_SCHEMA;
  version: string;
  savedAtIso: string;
  eisSpectra: SpectrumData[];
  eisFitsByKey: Record<string, FitOutcome>;
  eisExcludedByKey: Record<string, number[]>;
  eisSettingsByKey?: Record<string, EisSpectrumSettings>;
  eisDirtyByKey?: Record<string, boolean>;
  eisBatchConfig?: EisBatchConfig;
  eisLinKkByKey?: Record<string, LinKkResult>;
  ccCurves: CCCurve[];
  ccParams?: { currentMaInput: string; activeMassMgInput: string };
  voltageOverrides: Record<string, string>;
  tempOverrides: Record<string, string>;
  eisDerivedByKey?: Record<string, Record<string, unknown>>;
  conductivityArrhenius?: Record<string, unknown>;
}

export interface UnpackedUnifiedProject {
  workbench: UnifiedWorkbenchStateV2;
  pulseArchiveBlob: Blob | null;
  kineticsStateJson?: string | null;
  recoveryWarning?: string;
}

export function isUnifiedProjectFileName(fileName: string): boolean {
  return fileName.toLowerCase().endsWith('.ecproject');
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sanitizePersistedSpectrum(raw: SpectrumData): SpectrumData {
  const freq = Array.isArray(raw?.freq_hz) ? raw.freq_hz : [];
  const zr = Array.isArray(raw?.z_real_ohm) ? raw.z_real_ohm : [];
  const zi = Array.isArray(raw?.z_imag_ohm) ? raw.z_imag_ohm : [];
  const zm = Array.isArray(raw?.z_mod_ohm) ? raw.z_mod_ohm : [];
  const ph = Array.isArray(raw?.phase_deg) ? raw.phase_deg : [];
  const n = Math.min(freq.length, zr.length, zi.length);
  if (
    freq.length === n &&
    zr.length === n &&
    zi.length === n &&
    zm.length === n &&
    ph.length === n
  ) {
    return raw;
  }
  const z_mod_ohm: number[] = new Array(n);
  const phase_deg: number[] = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const r = Number(zr[i]);
    const im = Number(zi[i]);
    z_mod_ohm[i] = i < zm.length && Number.isFinite(zm[i]) ? zm[i] : Math.hypot(r, im);
    phase_deg[i] =
      i < ph.length && Number.isFinite(ph[i]) ? ph[i] : (Math.atan2(im, r) * 180) / Math.PI;
  }
  return {
    ...raw,
    freq_hz: freq.slice(0, n),
    z_real_ohm: zr.slice(0, n),
    z_imag_ohm: zi.slice(0, n),
    z_mod_ohm,
    phase_deg,
  };
}

function normalizeWorkbenchState(parsed: Partial<UnifiedWorkbenchStateV2>): UnifiedWorkbenchStateV2 {
  if (parsed.kind !== UNIFIED_PROJECT_SCHEMA) {
    throw new Error('unified_project_invalid_schema');
  }
  return {
    kind: UNIFIED_PROJECT_SCHEMA,
    version: typeof parsed.version === 'string' ? parsed.version : '0.4.0',
    savedAtIso: typeof parsed.savedAtIso === 'string' ? parsed.savedAtIso : new Date().toISOString(),
    eisSpectra: Array.isArray(parsed.eisSpectra)
      ? parsed.eisSpectra.map(sanitizePersistedSpectrum)
      : [],
    eisFitsByKey:
      parsed.eisFitsByKey && typeof parsed.eisFitsByKey === 'object' ? parsed.eisFitsByKey : {},
    eisExcludedByKey:
      parsed.eisExcludedByKey && typeof parsed.eisExcludedByKey === 'object'
        ? parsed.eisExcludedByKey
        : {},
    eisSettingsByKey:
      parsed.eisSettingsByKey && typeof parsed.eisSettingsByKey === 'object'
        ? parsed.eisSettingsByKey
        : undefined,
    eisDirtyByKey:
      parsed.eisDirtyByKey && typeof parsed.eisDirtyByKey === 'object'
        ? parsed.eisDirtyByKey
        : undefined,
    eisBatchConfig:
      parsed.eisBatchConfig && typeof parsed.eisBatchConfig === 'object'
        ? parsed.eisBatchConfig
        : undefined,
    eisLinKkByKey:
      parsed.eisLinKkByKey && typeof parsed.eisLinKkByKey === 'object'
        ? parsed.eisLinKkByKey
        : undefined,
    ccCurves: Array.isArray(parsed.ccCurves) ? parsed.ccCurves : [],
    ccParams:
      parsed.ccParams && typeof parsed.ccParams === 'object'
        ? {
            currentMaInput:
              typeof (parsed.ccParams as { currentMaInput?: unknown }).currentMaInput === 'string'
                ? (parsed.ccParams as { currentMaInput: string }).currentMaInput
                : '',
            activeMassMgInput:
              typeof (parsed.ccParams as { activeMassMgInput?: unknown }).activeMassMgInput === 'string'
                ? (parsed.ccParams as { activeMassMgInput: string }).activeMassMgInput
                : '',
          }
        : undefined,
    voltageOverrides:
      parsed.voltageOverrides && typeof parsed.voltageOverrides === 'object'
        ? parsed.voltageOverrides
        : {},
    tempOverrides:
      parsed.tempOverrides && typeof parsed.tempOverrides === 'object' ? parsed.tempOverrides : {},
    eisDerivedByKey:
      parsed.eisDerivedByKey && typeof parsed.eisDerivedByKey === 'object'
        ? parsed.eisDerivedByKey
        : undefined,
    conductivityArrhenius:
      parsed.conductivityArrhenius && typeof parsed.conductivityArrhenius === 'object'
        ? parsed.conductivityArrhenius
        : undefined,
  };
}

async function inflateRawDeflate(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('deflate_raw_unavailable');
  }
  const stream = new Blob([compressed.slice()]).stream().pipeThrough(
    new DecompressionStream('deflate-raw'),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Rescue an intact `workbench-state.json` entry (offset 0) from a truncated `.ecproject`
 * ZIP whose trailing `.pulselab` or Central Directory / EOCD was cut off mid-write.
 */
async function recoverWorkbenchFromTruncatedZip(file: Blob): Promise<UnifiedWorkbenchStateV2 | null> {
  const maxScan = Math.min(file.size, 128 * 1024 * 1024);
  if (maxScan < 30) return null;

  const buf = new Uint8Array(await file.slice(0, maxScan).arrayBuffer());
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Expect standard Local File Header signature `PK\x03\x04`
  if (view.getUint32(0, true) !== 0x04034b50) {
    return null;
  }

  const flags = view.getUint16(6, true);
  const method = view.getUint16(8, true);
  const headerCrc = view.getUint32(14, true);
  const headerCompSize = view.getUint32(18, true);
  const fnLen = view.getUint16(26, true);
  const exLen = view.getUint16(28, true);
  const dataStart = 30 + fnLen + exLen;
  if (dataStart > buf.length || (method !== 0 && method !== 8)) {
    return null;
  }

  const entryName = new TextDecoder().decode(buf.subarray(30, 30 + fnLen));
  if (entryName !== WORKBENCH_ENTRY_NAME) {
    return null;
  }

  const tryDecodeCandidate = async (
    compressedSlice: Uint8Array,
    expectedCrc: number,
  ): Promise<UnifiedWorkbenchStateV2 | null> => {
    try {
      const plainBytes = method === 8 ? await inflateRawDeflate(compressedSlice) : compressedSlice;
      if (expectedCrc !== 0 && computeCrc32(plainBytes) !== expectedCrc) {
        return null;
      }
      const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plainBytes)) as Partial<
        UnifiedWorkbenchStateV2
      >;
      return normalizeWorkbenchState(parsed);
    } catch {
      return null;
    }
  };

  if ((flags & 0x08) === 0 && headerCompSize > 0 && dataStart + headerCompSize <= buf.length) {
    return tryDecodeCandidate(buf.subarray(dataStart, dataStart + headerCompSize), headerCrc);
  }

  // ZIP uses bit 3 data descriptor (`PK\x07\x08` + CRC32 + compSize + uncompSize) immediately after entry payload
  for (let pos = dataStart; pos <= buf.length - 16; pos += 1) {
    if (
      buf[pos] === 0x50 &&
      buf[pos + 1] === 0x4b &&
      buf[pos + 2] === 0x07 &&
      buf[pos + 3] === 0x08 &&
      view.getUint32(pos + 8, true) === pos - dataStart
    ) {
      const expectedCrc = view.getUint32(pos + 4, true);
      const recovered = await tryDecodeCandidate(buf.subarray(dataStart, pos), expectedCrc);
      if (recovered) {
        return recovered;
      }
    }
  }
  return null;
}

/**
 * Pack EIS spectra + CNLS fits + point masks + CC curves + Cross-Modal coordinate overrides
 * + optional canonical `.pulselab` GITT/DCR archive into a single `.ecproject` ZIP container.
 */
export async function packUnifiedWorkbenchProject(
  workbench: UnifiedWorkbenchStateV2,
  pulseArchiveBlob: Blob | null,
  kineticsStateJson?: string | null,
): Promise<Blob> {
  const workbenchJson = JSON.stringify(workbench);
  if (new Blob([workbenchJson]).size > MAX_WORKBENCH_STATE_BYTES) {
    throw new Error('unified_project_state_too_large');
  }
  const normalizedKineticsJson =
    kineticsStateJson && kineticsStateJson.length > 0 ? kineticsStateJson : null;
  if (
    normalizedKineticsJson !== null &&
    new Blob([normalizedKineticsJson]).size > MAX_KINETICS_STATE_BYTES
  ) {
    throw new Error('unified_project_kinetics_state_too_large');
  }

  const writer = new ZipWriter(new BlobWriter('application/zip'), {
    useWebWorkers: false,
  });
  try {
    // Keep `workbench-state.json` strictly at ZIP entry index 0 for truncated-ZIP rescue compatibility.
    await writer.add(WORKBENCH_ENTRY_NAME, new TextReader(workbenchJson), {
      level: 6,
    });
    if (normalizedKineticsJson !== null) {
      await writer.add(KINETICS_ENTRY_NAME, new TextReader(normalizedKineticsJson), {
        level: 6,
      });
    }
    if (pulseArchiveBlob !== null && pulseArchiveBlob.size > 0) {
      // Inner `.pulselab` is already DEFLATE-compressed; store without re-deflating.
      await writer.add(PULSE_ENTRY_NAME, new BlobReader(pulseArchiveBlob), {
        level: 0,
      });
    }
    return await writer.close();
  } catch (err) {
    await writer.close().catch(() => undefined);
    throw err;
  }
}

/**
 * Unpack a `.ecproject` unified archive back into EIS/CC/Cross-Modal state
 * and optional `.pulselab` archive blob (which preserves Canonical SHA-256 verification).
 * Automatically rescues `workbench-state.json` if an older build truncated the trailing ZIP bytes.
 */
export async function unpackUnifiedWorkbenchProject(file: Blob): Promise<UnpackedUnifiedProject> {
  const sig = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (sig.length < 2 || sig[0] !== 0x50 || sig[1] !== 0x4b) {
    throw new Error('unified_project_not_zip');
  }

  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    let entries;
    try {
      entries = await reader.getEntries();
    } catch (err) {
      const msg = String(err);
      if (/central directory|End of central directory|File format is not recognized|Truncated/i.test(msg)) {
        const rescued = await recoverWorkbenchFromTruncatedZip(file);
        if (rescued) {
          return {
            workbench: rescued,
            pulseArchiveBlob: null,
            recoveryWarning:
              '该工程文件尾部不完整（旧版保存中断导致缺少 ZIP 索引），已自动抢救全部 EIS / CC 拟合状态；GITT / DCR 脉冲与循环/CV 动力学原始数据请重新导入后再保存。',
          };
        }
      }
      throw err;
    }

    const byName = new Map(entries.map((e) => [e.filename, e]));
    const stateEntry = byName.get(WORKBENCH_ENTRY_NAME);
    if (!stateEntry || stateEntry.directory) {
      throw new Error('unified_project_missing_workbench_state');
    }
    if (stateEntry.uncompressedSize > MAX_WORKBENCH_STATE_BYTES) {
      throw new Error('unified_project_state_too_large');
    }
    const rawJson = await stateEntry.getData(new TextWriter(), { checkSignature: true });
    const parsed = JSON.parse(rawJson) as Partial<UnifiedWorkbenchStateV2>;
    const workbench = normalizeWorkbenchState(parsed);

    const pulseEntry = byName.get(PULSE_ENTRY_NAME);
    let pulseArchiveBlob: Blob | null = null;
    if (pulseEntry && !pulseEntry.directory) {
      pulseArchiveBlob = await pulseEntry.getData(new BlobWriter('application/zip'), {
        checkSignature: true,
      });
    }

    const kineticsEntry = byName.get(KINETICS_ENTRY_NAME);
    let kineticsStateJson: string | null = null;
    if (kineticsEntry && !kineticsEntry.directory) {
      if (kineticsEntry.uncompressedSize > MAX_KINETICS_STATE_BYTES) {
        throw new Error('unified_project_kinetics_state_too_large');
      }
      kineticsStateJson = await kineticsEntry.getData(new TextWriter(), {
        checkSignature: true,
      });
    }

    return { workbench, pulseArchiveBlob, kineticsStateJson };
  } finally {
    await reader.close().catch(() => undefined);
  }
}
