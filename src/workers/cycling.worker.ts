import { parseCyclingDatasetBytes } from '../adapters/cycling/parseCyclingDataset';
import type {
  CyclingWorkerRequest,
  CyclingWorkerResponse,
} from '../app/cyclingWorkerProtocol';
import { analyzeCyclingDataset } from '../science/cycling';

const workerScope = self as unknown as {
  postMessage: (response: CyclingWorkerResponse) => void;
};

self.onmessage = async (event: MessageEvent<CyclingWorkerRequest>) => {
  const payload = event.data;
  try {
    if (payload.type === 'parse_and_analyze') {
      const dataset = await parseCyclingDatasetBytes(
        payload.fileName,
        new Uint8Array(payload.bytes),
      );
      const analysis = analyzeCyclingDataset(dataset, payload.configOverrides);
      workerScope.postMessage({
        requestId: payload.requestId,
        ok: true,
        dataset,
        analysis,
      });
    } else {
      const analysis = analyzeCyclingDataset(payload.dataset, payload.config);
      workerScope.postMessage({
        requestId: payload.requestId,
        ok: true,
        dataset: payload.dataset,
        analysis,
      });
    }
  } catch (error) {
    workerScope.postMessage({
      requestId: payload.requestId,
      ok: false,
      error: error instanceof Error ? error.message : 'cycling_worker_failed',
    });
  }
};

export {};
