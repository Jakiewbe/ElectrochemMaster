import type { MeasurementResolutionSetV1 } from '../science/contracts';
import {
  float32FullScaleSpacing,
  unavailableMeasurementResolutionSet,
  unavailableResolutionEvidence,
} from '../science/measurementResolution';
import type { NewareCanonicalDataset } from './contracts';
import {
  inferConservativeLandCexStepRangeMa,
  landCexCurrentResolutionEvidence,
} from './land/cex';
import type { NewareNdaxMetadata } from './neware/ndax';
import { deriveNewareMeasurementResolution } from './neware/normalize';

function textSerializationResolutionEvidence(
  fullScale: number | null,
  quantityLabel: string,
  profileLabel: string,
) {
  const value = float32FullScaleSpacing(fullScale);
  if (value === null) {
    return unavailableResolutionEvidence(
      `${profileLabel} ${quantityLabel.toLowerCase()} range is absent or invalid, so no serialization resolution bound is available.`,
    );
  }
  return {
    value,
    basisValue: fullScale,
    source: 'record_storage_float32_full_scale_bound' as const,
    provisional: true,
    message:
      `${profileLabel} ${quantityLabel.toLowerCase()} resolution bound derived from the declared/observed full-scale range (${fullScale}). ` +
      'This is a provisional serialization bound, not a manufacturer accuracy specification.',
  };
}

/** Use only evidence appropriate to the adapter that produced the rows. */
export function deriveAdapterMeasurementResolution(
  metadata: NewareNdaxMetadata,
): MeasurementResolutionSetV1 {
  if (metadata.parserProfileId === 'land-cex-binary-v1') {
    return {
      currentA: landCexCurrentResolutionEvidence(metadata.currentRangeMa),
      voltageV: unavailableMeasurementResolutionSet().voltageV,
    };
  }
  if (metadata.parserProfileId === 'biologic-mpt-ascii-v1') {
    return {
      currentA: textSerializationResolutionEvidence(
        metadata.currentRangeMa === null ? null : metadata.currentRangeMa / 1000,
        'Current',
        'BioLogic EC-Lab ASCII',
      ),
      voltageV: textSerializationResolutionEvidence(
        metadata.voltageRangeV,
        'Voltage',
        'BioLogic EC-Lab ASCII',
      ),
    };
  }
  if (metadata.parserProfileId === 'cycler-tabular-v1') {
    return {
      currentA: textSerializationResolutionEvidence(
        metadata.currentRangeMa === null ? null : metadata.currentRangeMa / 1000,
        'Current',
        'Tabular cycler export',
      ),
      voltageV: textSerializationResolutionEvidence(
        metadata.voltageRangeV,
        'Voltage',
        'Tabular cycler export',
      ),
    };
  }
  return deriveNewareMeasurementResolution(metadata);
}

/**
 * Resolves step-scoped LAND CEX current-range resolution evidence for a specific
 * event or pulse so low-current pulses in mixed-range files are not penalized
 * against another step's high-current range.
 */
export function resolveStepScopedLandCexCurrentEvidence(
  dataset: Pick<NewareCanonicalDataset, 'metadata' | 'stepCurrentRangeMaByStepId'> &
    Partial<Pick<NewareCanonicalDataset, 'rows'>>,
  stepIds: readonly (string | null | undefined)[],
): MeasurementResolutionSetV1['currentA'] | null {
  if (dataset.metadata.parserProfileId !== 'land-cex-binary-v1') return null;
  const targetStepIds = new Set(stepIds.filter((id): id is string => Boolean(id)));
  if (targetStepIds.size === 0) return null;
  const byStep = dataset.stepCurrentRangeMaByStepId;
  if (byStep) {
    let maxRangeMa: number | null = null;
    for (const stepId of targetStepIds) {
      const rangeMa = byStep[stepId];
      if (rangeMa !== undefined && Number.isFinite(rangeMa) && rangeMa > 0) {
        maxRangeMa = maxRangeMa === null ? rangeMa : Math.max(maxRangeMa, rangeMa);
      }
    }
    if (maxRangeMa !== null) return landCexCurrentResolutionEvidence(maxRangeMa);
  }
  // Fallback for legacy saved LAND CEX projects that lack stepCurrentRangeMaByStepId:
  // infer the coarsest range per step whose int16 quantization lattice admits that step's rows.
  if (dataset.rows && dataset.rows.length > 0) {
    let maxInferredMa: number | null = null;
    for (const stepId of targetStepIds) {
      const stepCurrents = dataset.rows
        .filter((row) => row.analysisStepId === stepId && row.currentA !== 0)
        .map((row) => row.currentA);
      if (stepCurrents.length === 0) continue;
      const inferredMa = inferConservativeLandCexStepRangeMa(
        stepCurrents,
        dataset.metadata.currentRangeMa,
      );
      if (inferredMa === null) return null;
      maxInferredMa = maxInferredMa === null ? inferredMa : Math.max(maxInferredMa, inferredMa);
    }
    if (maxInferredMa !== null) return landCexCurrentResolutionEvidence(maxInferredMa);
  }
  return null;
}
