import type { CanonicalRowV1 } from '../science/contracts';
import type { NewareNdaxMetadata } from './neware/ndax';

/**
 * Canonical normalized pulse dataset produced by every cycler adapter
 * (Neware NDAX, LAND CEX, BioLogic MPT, tabular CSV/TSV/XLSX, and demos).
 */
export type CanonicalPulseDataset = {
  rows: CanonicalRowV1[];
  metadata: NewareNdaxMetadata;
  sourceFileHash: string;
  canonicalDatasetHash: string;
  normalizationReceiptHash: string;
  warnings: string[];
  stepCurrentRangeMaByStepId?: Record<string, number>;
};

/** Legacy alias preserved for readability across existing pulse modules. */
export type NewareCanonicalDataset = CanonicalPulseDataset;
