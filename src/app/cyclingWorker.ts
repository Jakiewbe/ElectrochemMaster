import { parseCyclingDatasetBytes } from '../adapters/cycling/parseCyclingDataset';
import {
  analyzeCyclingDataset,
  type CyclingAnalysisConfig,
  type CyclingAnalysisResult,
  type CyclingDataset,
} from '../science/cycling';
import type {
  CyclingWorkerRequest,
  CyclingWorkerResponse,
} from './cyclingWorkerProtocol';

let nextRequestCounter = 1;

function cloneToTransferableBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function dispatchToCyclingWorker(
  request: CyclingWorkerRequest,
  transfer: Transferable[],
  signal?: AbortSignal,
): Promise<{ dataset: CyclingDataset; analysis: CyclingAnalysisResult }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('cycling_worker_aborted'));
      return;
    }

    const worker = new Worker(new URL('../workers/cycling.worker.ts', import.meta.url), {
      type: 'module',
      name: 'ecm-cycling-worker',
    });

    const cleanup = () => {
      signal?.removeEventListener('abort', handleAbort);
      worker.terminate();
    };

    const handleAbort = () => {
      cleanup();
      reject(new Error('cycling_worker_aborted'));
    };

    signal?.addEventListener('abort', handleAbort, { once: true });

    worker.onmessage = (event: MessageEvent<CyclingWorkerResponse>) => {
      if (event.data.requestId !== request.requestId) return;
      cleanup();
      if (!event.data.ok) {
        reject(new Error(event.data.error));
      } else {
        resolve({
          dataset: event.data.dataset,
          analysis: event.data.analysis,
        });
      }
    };

    worker.onerror = (event: ErrorEvent) => {
      cleanup();
      reject(new Error(event.message || 'cycling_worker_failed'));
    };

    worker.postMessage(request, transfer);
  });
}

export async function parseAndAnalyzeCyclingBytes(params: {
  fileName: string;
  bytes: Uint8Array;
  configOverrides?: Partial<CyclingAnalysisConfig>;
  signal?: AbortSignal;
}): Promise<{ dataset: CyclingDataset; analysis: CyclingAnalysisResult }> {
  const { fileName, bytes, configOverrides, signal } = params;

  if (typeof Worker !== 'function') {
    if (signal?.aborted) throw new Error('cycling_worker_aborted');
    const dataset = await parseCyclingDatasetBytes(fileName, bytes);
    if (signal?.aborted) throw new Error('cycling_worker_aborted');
    const analysis = analyzeCyclingDataset(dataset, configOverrides);
    return { dataset, analysis };
  }

  const requestId = `cyc-parse-${nextRequestCounter++}`;
  const buffer = cloneToTransferableBuffer(bytes);
  return dispatchToCyclingWorker(
    {
      type: 'parse_and_analyze',
      requestId,
      fileName,
      bytes: buffer,
      configOverrides,
    },
    [buffer],
    signal,
  );
}

export async function runCyclingAnalysisInWorker(params: {
  dataset: CyclingDataset;
  config: Partial<CyclingAnalysisConfig>;
  signal?: AbortSignal;
}): Promise<CyclingAnalysisResult> {
  const { dataset, config, signal } = params;

  if (typeof Worker !== 'function') {
    if (signal?.aborted) throw new Error('cycling_worker_aborted');
    return analyzeCyclingDataset(dataset, config);
  }

  const requestId = `cyc-analyze-${nextRequestCounter++}`;
  const result = await dispatchToCyclingWorker(
    {
      type: 'analyze_only',
      requestId,
      dataset,
      config,
    },
    [],
    signal,
  );
  return result.analysis;
}
