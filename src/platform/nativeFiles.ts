import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { saveExportBlob } from './fileExport';
import { isTauriRuntime } from './tauriRuntime';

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
