export const NEWARE_INDEPENDENT_EXPORT_PARITY_V1 = {
  receiptId: 'NEWARE_INDEPENDENT_EXPORT_PARITY_V1',
  receiptSha256: '0000000000000000000000000000000000000000000000000000000000000000',
  evidenceKind: 'independent_export_parity',
  exporterId: 'neware-independent-export-parity',
  exporterVersion: '1.0.0',
  newareNdaVersion: 'v2026.06.11',
  sourceFileHashes: [] as readonly string[],
} as const;

export type NewareIndependentQualification = {
  independentQualificationState: 'independent-qualified' | 'not-qualified';
  independentQualificationReceiptId: string | null;
  independentQualificationReceiptHash: string | null;
};

const qualifiedSourceHashes = new Set<string>(
  NEWARE_INDEPENDENT_EXPORT_PARITY_V1.sourceFileHashes,
);

/**
 * Attach an optional independent-export evidence state without changing parser approval.
 */
export function assessNewareIndependentQualification(
  sourceFileHash: string,
): NewareIndependentQualification {
  if (!qualifiedSourceHashes.has(sourceFileHash)) {
    return {
      independentQualificationState: 'not-qualified',
      independentQualificationReceiptId: null,
      independentQualificationReceiptHash: null,
    };
  }
  return {
    independentQualificationState: 'independent-qualified',
    independentQualificationReceiptId: NEWARE_INDEPENDENT_EXPORT_PARITY_V1.receiptId,
    independentQualificationReceiptHash: NEWARE_INDEPENDENT_EXPORT_PARITY_V1.receiptSha256,
  };
}
