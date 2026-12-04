import type {
  CyclingAnalysisConfig,
  CyclingAnalysisResult,
  CyclingDataset,
} from '../science/cycling';

export type CyclingWorkerRequest =
  | {
      type: 'parse_and_analyze';
      requestId: string;
      fileName: string;
      bytes: ArrayBuffer;
      configOverrides?: Partial<CyclingAnalysisConfig>;
    }
  | {
      type: 'analyze_only';
      requestId: string;
      dataset: CyclingDataset;
      config: Partial<CyclingAnalysisConfig>;
    };

export type CyclingWorkerResponse =
  | {
      requestId: string;
      ok: true;
      dataset: CyclingDataset;
      analysis: CyclingAnalysisResult;
    }
  | {
      requestId: string;
      ok: false;
      error: string;
    };
