import { Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { isBiologicMptBytes, normalizeBiologicMpt } from './biologic/mpt';
import { normalizeLandCex } from './land/cex';
import type { NewareCanonicalDataset } from './contracts';
import { readNdcHeader } from './neware/ndc';
import { normalizeNewareNdax, normalizeNewareNdcEntries } from './neware/normalize';
import { isZipBytes, normalizeCyclerTabular } from './tabular/cyclerTabular';

const LAND_CEX_MAGIC = [0x10, 0x11, 0x09, 0x88] as const;

function hasLandCexMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && LAND_CEX_MAGIC.every((value, idx) => bytes[idx] === value);
}

async function zipContainsXlsxWorkbook(bytes: Uint8Array): Promise<boolean> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    return entries.some((entry) => entry.filename.replace(/^\/+/, '').toLowerCase() === 'xl/workbook.xml');
  } catch {
    return false;
  } finally {
    await reader.close();
  }
}

export type NormalizeAnyPulseOptions = {
  companionEntries?: Record<string, Uint8Array>;
};

const NDC_STREAM_BY_TYPE: Record<number, 'data.ndc' | 'data_runInfo.ndc' | 'data_step.ndc'> = {
  1: 'data.ndc',
  18: 'data_runInfo.ndc',
  7: 'data_step.ndc',
};

const REQUIRED_NDC_STREAMS = ['data.ndc', 'data_runInfo.ndc', 'data_step.ndc'] as const;

function normalizeBareNdcOrThrow(
  bytes: Uint8Array,
  fileName: string,
  companionEntries?: Record<string, Uint8Array>,
): NewareCanonicalDataset {
  const header = readNdcHeader(bytes);
  const primaryRole = NDC_STREAM_BY_TYPE[header.fileType];
  if (!primaryRole || (header.version !== 11 && header.version !== 14 && header.version !== 17)) {
    throw new Error(`neware_ndc_profile_unsupported:v${header.version}_type${header.fileType}`);
  }

  const merged: Record<string, Uint8Array> = { [primaryRole]: bytes };
  if (companionEntries) {
    for (const [entryName, entryBytes] of Object.entries(companionEntries)) {
      const base = entryName.replace(/\\/g, '/').split('/').pop() ?? entryName;
      if (base.toLowerCase().endsWith('.ndc') && entryBytes.byteLength >= 3) {
        const compHeader = readNdcHeader(entryBytes);
        const role = NDC_STREAM_BY_TYPE[compHeader.fileType];
        if (role) merged[role] = entryBytes;
      } else {
        merged[base] = entryBytes;
      }
    }
  }

  const missing = REQUIRED_NDC_STREAMS.filter((stream) => !(stream in merged));
  if (missing.length > 0) {
    throw new Error(
      `neware_ndc_companion_streams_missing: 检测到独立新威二进制流 ${primaryRole} (NDC${header.version})，缺少必需配对流 [${missing.join(', ')}]；请导入完整 .ndax 压缩包，或同时提供 data.ndc、data_runInfo.ndc 与 data_step.ndc。`,
    );
  }
  return normalizeNewareNdcEntries(merged, fileName);
}

export async function normalizeAnyPulseFile(
  input: ArrayBuffer | Uint8Array,
  fileName: string,
  options?: NormalizeAnyPulseOptions,
): Promise<NewareCanonicalDataset> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const lower = fileName.toLowerCase();

  if (hasLandCexMagic(bytes) || lower.endsWith('.cex')) {
    return normalizeLandCex(bytes, fileName);
  }

  if (isBiologicMptBytes(bytes) || lower.endsWith('.mpt')) {
    return normalizeBiologicMpt(bytes, fileName);
  }

  if (lower.endsWith('.ndc')) {
    if (isZipBytes(bytes)) {
      return normalizeNewareNdax(bytes, fileName);
    }
    return normalizeBareNdcOrThrow(bytes, fileName, options?.companionEntries);
  }

  if (lower.endsWith('.ndax')) {
    if (!isZipBytes(bytes)) {
      throw new Error(`neware_ndax_invalid_zip_header: ${fileName} 不是有效的 .ndax ZIP 归档文件。`);
    }
    return normalizeNewareNdax(bytes, fileName);
  }

  if (lower.endsWith('.xlsx')) {
    return normalizeCyclerTabular(bytes, fileName);
  }

  if (isZipBytes(bytes)) {
    if (await zipContainsXlsxWorkbook(bytes)) {
      return normalizeCyclerTabular(bytes, fileName);
    }
    return normalizeNewareNdax(bytes, fileName);
  }

  if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) {
    return normalizeCyclerTabular(bytes, fileName);
  }

  return normalizeNewareNdax(bytes, fileName);
}
