import type {
  NormalizeWorkerRequest,
  NormalizeWorkerResponse,
} from './normalizeWorkerProtocol';

export type NormalizeFileSlotResult =
  | { status: 'unsupported'; file: File }
  | { status: 'ok'; file: File; canonical: NonNullable<NormalizeWorkerResponse['canonical']> }
  | { status: 'error'; file: File; message: string };

export async function normalizePulseFilesInPool(params: {
  files: readonly File[];
  fileNameRegex: RegExp;
  maxConcurrency: number;
  onProgress?: (completedIndex: number, total: number, poolSize: number, fileName: string) => void;
}): Promise<NormalizeFileSlotResult[]> {
  const { files, fileNameRegex, maxConcurrency, onProgress } = params;
  const slotResults = new Array<NormalizeFileSlotResult>(files.length);
  if (files.length === 0) return slotResults;

  const poolSize = Math.min(maxConcurrency, files.length);
  const workers = Array.from(
    { length: poolSize },
    () =>
      new Worker(new URL('../workers/normalize.worker.ts', import.meta.url), {
        type: 'module',
        name: 'gitt-dcr-file-normalizer',
      }),
  );

  let nextIdx = 0;
  let finishedCount = 0;

  const runSlot = async (worker: Worker) => {
    while (nextIdx < files.length) {
      const index = nextIdx;
      nextIdx += 1;
      const file = files[index];
      if (!fileNameRegex.test(file.name)) {
        slotResults[index] = { status: 'unsupported', file };
        finishedCount += 1;
        continue;
      }
      onProgress?.(finishedCount + 1, files.length, poolSize, file.name);
      try {
        const requestId = `${index}:${file.name}:${file.size}`;
        const bytes = await file.arrayBuffer();
        const canonical = await new Promise<NonNullable<NormalizeWorkerResponse['canonical']>>(
          (resolve, reject) => {
            const handleMessage = (event: MessageEvent<NormalizeWorkerResponse>) => {
              if (event.data.requestId !== requestId) return;
              worker.removeEventListener('message', handleMessage);
              worker.removeEventListener('error', handleError);
              if (event.data.canonical === null) reject(new Error(event.data.error));
              else resolve(event.data.canonical);
            };
            const handleError = (event: ErrorEvent) => {
              worker.removeEventListener('message', handleMessage);
              worker.removeEventListener('error', handleError);
              reject(new Error(event.message || 'normalization_worker_failed'));
            };
            worker.addEventListener('message', handleMessage);
            worker.addEventListener('error', handleError);
            const request: NormalizeWorkerRequest = { requestId, fileName: file.name, bytes };
            worker.postMessage(request, [bytes]);
          },
        );
        slotResults[index] = { status: 'ok', file, canonical };
      } catch (error) {
        slotResults[index] = {
          status: 'error',
          file,
          message: error instanceof Error ? error.message : '导入失败',
        };
      } finally {
        finishedCount += 1;
      }
    }
  };

  try {
    await Promise.all(workers.map((w) => runSlot(w)));
  } finally {
    for (const w of workers) w.terminate();
  }

  return slotResults;
}
