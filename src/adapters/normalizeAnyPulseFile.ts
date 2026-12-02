import { Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { isBiologicMptBytes, normalizeBiologicMpt } from './biologic/mpt';
import { normalizeLandCex } from './land/cex';
import type { NewareCanonicalDataset } from './contracts';
import { normalizeNewareNdax } from './neware/normalize';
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

export async function normalizeAnyPulseFile(
  input: ArrayBuffer | Uint8Array,
  fileName: string,
): Promise<NewareCanonicalDataset> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const lower = fileName.toLowerCase();

  if (hasLandCexMagic(bytes) || lower.endsWith('.cex')) {
    return normalizeLandCex(bytes, fileName);
  }

  if (isBiologicMptBytes(bytes) || lower.endsWith('.mpt')) {
    return normalizeBiologicMpt(bytes, fileName);
  }

  if (lower.endsWith('.ndax') || lower.endsWith('.ndc')) {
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
