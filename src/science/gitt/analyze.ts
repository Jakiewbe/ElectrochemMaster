import type {
  DiffusionGeometryModeV1,
  GittPulseInputV1,
  GittResultV1,
  ModelAssessmentV1,
  QcFinding,
  QcStatus,
} from '../contracts';
import { appendItems, arrayMax, arrayMin, median, robustCoefficientOfVariation } from '../math/statistics';
import { resolutionEvidenceFindings } from '../measurementResolution';
import { qcFinding, resultStateFromFindings } from '../qc';
import {
  aggregatePulseUniqueTicks,
  aggregateUniqueTicks,
  buildPulseTimeline,
  maximumResolutionSeconds,
  nanosecondsToSeconds,
  tickNanoseconds,
  type TimedPulsePoint,
} from './aggregation';
import {
  DEFAULT_GITT_REGRESSION_WINDOWS,
  evaluateRegressionWindow,
  selectFitWindow,
} from './fit';
import { analyzeEquivalentGeometry } from './geometry';
import { calculateMedianVoltageV } from './medianVoltage';
import {
  calculateLog10DRange,
} from './regressionMetric';
import { findLoadedPulseT0Point } from './endpoint';
import {
  boundedStatus,
  GITT_QC_POLICY_V1 as POLICY,
  isSupportedGittQcPolicyId,
  lowerBoundStatus,
  upperBoundStatus,
} from './policy';
import {
  assessAuxiliarySlopeQuality,
  assessCfx10sQuality,
  assessPrimaryEndpointQuality,
} from './qcModel';
import { diagnoseRest } from './rest';
import { buildRestEndSensitivityAudit } from './restSensitivity';

const PLANAR_SENSITIVITIES = {
  mass: 2,
  diameter: -4,
  density: -2,
  deltaEs: 2,
  deltaEt: -2,
  pulseDuration: -1,
} as const;

const SPHERICAL_SENSITIVITIES = {
  mass: 0,
  diameter: 0,
  density: 0,
  particleRadius: 2,
  deltaEs: 2,
  deltaEt: -2,
  pulseDuration: -1,
} as const;

function finite(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

function calculateEndpointD(
  lengthCm: number | null,
  pulseDurationS: number | null,
  deltaEsV: number | null,
  deltaEtV: number | null,
): number | null {
  if (
    !finite(lengthCm) ||
    !finite(pulseDurationS) ||
    pulseDurationS <= 0 ||
    !finite(deltaEsV) ||
    !finite(deltaEtV) ||
    deltaEtV === 0
  ) {
    return null;
  }
  const value =
    (4 / (Math.PI * pulseDurationS)) *
    lengthCm ** 2 *
    (deltaEsV / deltaEtV) ** 2;
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function lastObservedRestVoltage(rows: GittPulseInputV1['preRestRows']): number | null {
  const timeline = buildPulseTimeline(aggregateUniqueTicks(rows));
  const point = timeline.at(-1);
  return point && finite(point.voltageV) ? point.voltageV : null;
}

function modelAssessment(input: GittPulseInputV1): ModelAssessmentV1 & {
  metricKind: GittResultV1['metricKind'];
} {
  const modelFamily: ModelAssessmentV1['modelFamily'] =
    input.config.diffusionGeometryMode === 'spherical_particle'
      ? 'WEPPNER_HUGGINS_SPHERICAL'
      : 'WEPPNER_HUGGINS_PLANAR';
  if (input.material.materialFamily === 'cfx_conversion') {
    return {
      modelFamily,
      modelApplicability: 'limited',
      interpretationScope: 'comparative_index_only',
      metricKind: 'wh_comparative_transport_index',
    };
  }
  if (input.config.cellConfiguration === 'full_cell') {
    return {
      modelFamily,
      modelApplicability: 'limited',
      interpretationScope: 'full_cell_apparent_response',
      metricKind: 'apparent_chemical_diffusivity',
    };
  }
  if (
    input.material.whModelApplicability !== undefined ||
    input.material.whInterpretationScope !== undefined
  ) {
    const scope =
      input.material.whInterpretationScope ??
      (input.material.whModelApplicability === 'supported'
        ? 'solid_state_chemical_diffusivity'
        : 'model_dependent_apparent_transport');
    const applicability =
      input.material.whModelApplicability ??
      (scope === 'solid_state_chemical_diffusivity' ? 'supported' : 'limited');
    return {
      modelFamily,
      modelApplicability: applicability,
      interpretationScope: scope,
      metricKind:
        scope === 'comparative_index_only'
          ? 'wh_comparative_transport_index'
          : 'apparent_chemical_diffusivity',
    };
  }
  if (input.material.materialFamily === 'dissolution_conversion') {
    return {
      modelFamily,
      modelApplicability: 'limited',
      interpretationScope: 'comparative_index_only',
      metricKind: 'wh_comparative_transport_index',
    };
  }
  if (
    input.material.materialFamily === 'layered_insertion' ||
    input.material.materialFamily === 'polyanion_solid_solution'
  ) {
    return {
      modelFamily,
      modelApplicability: 'supported',
      interpretationScope: 'solid_state_chemical_diffusivity',
      metricKind: 'apparent_chemical_diffusivity',
    };
  }
  return {
    modelFamily,
    modelApplicability: 'limited',
    interpretationScope: 'model_dependent_apparent_transport',
    metricKind: 'apparent_chemical_diffusivity',
  };
}

function addMetricFinding(
  findings: QcFinding[],
  code: string,
  metric: number | null,
  status: QcStatus,
  message?: string,
  metadata: Parameters<typeof qcFinding>[4] = {},
): void {
  findings.push(qcFinding(code, status, finite(metric) ? metric : null, message, metadata));
}

function addUpperBoundFinding(
  findings: QcFinding[],
  code: string,
  metric: number | null,
  validMaximum: number,
  reviewMaximum: number,
  missingStatus: QcStatus = 'rejected',
): void {
  const threshold = finite(metric) && metric <= validMaximum ? validMaximum : reviewMaximum;
  addMetricFinding(
    findings,
    code,
    metric,
    finite(metric) ? upperBoundStatus(metric, validMaximum, reviewMaximum) : missingStatus,
    undefined,
    { threshold },
  );
}

function addLowerBoundFinding(
  findings: QcFinding[],
  code: string,
  metric: number | null,
  validMinimum: number,
  reviewMinimum: number,
  missingStatus: QcStatus = 'rejected',
): void {
  const threshold = finite(metric) && metric >= validMinimum ? validMinimum : reviewMinimum;
  addMetricFinding(
    findings,
    code,
    metric,
    finite(metric) ? lowerBoundStatus(metric, validMinimum, reviewMinimum) : missingStatus,
    undefined,
    { threshold },
  );
}

function integratePulseCapacityAh(timeline: TimedPulsePoint[]): {
  capacityAh: number | null;
  coverageFraction: number | null;
} {
  if (timeline.length < 2) return { capacityAh: null, coverageFraction: null };
  let chargeAs = 0;
  for (let index = 1; index < timeline.length; index += 1) {
    const deltaTimeS = timeline[index].timeS - timeline[index - 1].timeS;
    if (!(deltaTimeS >= 0) || !Number.isFinite(deltaTimeS)) return { capacityAh: null, coverageFraction: null };
    if (deltaTimeS === 0) continue;
    chargeAs +=
      ((timeline[index - 1].currentA + timeline[index].currentA) / 2) * deltaTimeS;
  }
  const times = timeline.map((point) => point.timeS);
  const pulseDurationS = arrayMax(times);
  const coveredDurationS = arrayMax(times) - arrayMin(times);
  return {
    capacityAh: chargeAs / 3_600,
    coverageFraction: pulseDurationS > 0 ? coveredDurationS / pulseDurationS : null,
  };
}

function relativeMetricUncertainty(
  metric: number | null,
  lengthCm: number | null,
  lengthUncertaintyCm: number | null,
  deltaEsV: number | null,
  deltaEsUncertaintyV: number | null,
  deltaEtV: number | null,
  deltaEtUncertaintyV: number | null,
  pulseDurationS: number | null,
  pulseDurationUncertaintyS: number | null,
): number | null {
  if (
    !finite(metric) ||
    !finite(lengthCm) ||
    !finite(lengthUncertaintyCm) ||
    !finite(deltaEsV) ||
    !finite(deltaEsUncertaintyV) ||
    !finite(deltaEtV) ||
    !finite(deltaEtUncertaintyV) ||
    !finite(pulseDurationS) ||
    !finite(pulseDurationUncertaintyS) ||
    deltaEsV === 0 ||
    deltaEtV === 0 ||
    pulseDurationS === 0
  ) {
    return null;
  }
  return Math.sqrt(
    (2 * lengthUncertaintyCm / lengthCm) ** 2 +
      (2 * deltaEsUncertaintyV / Math.abs(deltaEsV)) ** 2 +
      (2 * deltaEtUncertaintyV / Math.abs(deltaEtV)) ** 2 +
      (pulseDurationUncertaintyS / pulseDurationS) ** 2,
  );
}

/**
 * Executes the manual endpoint form used by the operator:
 * D = 4/(pi*tau) * L_equivalent^2 * (DeltaEs/DeltaEt)^2.
 * Regression remains an auxiliary plot/diagnostic and never gates a finite
 * endpoint calculation from the main result.
 */
export function analyzeGittPulse(input: GittPulseInputV1): GittResultV1 {
  const assessment = modelAssessment(input);
  const findings: QcFinding[] = [];
  if (input.config.cellConfiguration === 'full_cell' && input.material.materialFamily !== 'cfx_conversion') {
    findings.push(
      qcFinding(
        'full_cell_terminal_voltage_apparent_response',
        'review',
        null,
        '全电池二电极端电压同时叠加正负极极化与浓差分布，当前输出仅代表整芯表观动力学响应，不能直接等同于单电极固相化学扩散系数。',
      ),
    );
  }
  if (!isSupportedGittQcPolicyId(input.config.qcPolicyId)) {
    findings.push(
      qcFinding(
        'qc_policy_id_mismatch',
        'rejected',
        null,
        `Requested ${input.config.qcPolicyId}; supported policies are ${POLICY.id} and ${POLICY.multiChemId}.`,
      ),
    );
  }
  findings.push(
    ...resolutionEvidenceFindings(
      'voltage',
      input.config.voltageResolutionV,
      input.config.voltageResolutionEvidence,
    ),
    ...resolutionEvidenceFindings(
      'current',
      input.config.currentResolutionA,
      input.config.currentResolutionEvidence,
    ),
  );

  for (const [label, rows] of [
    ['pre_rest', input.preRestRows],
    ['pulse', input.pulseRows],
    ['post_rest', input.postRestRows],
  ] as const) {
    for (const row of rows) {
      if (!Number.isFinite(row.voltageV) || !Number.isFinite(row.currentA)) {
        findings.push(qcFinding(`${label}_non_finite_measurement`, 'rejected'));
        break;
      }
      if (row.timeResolutionNs <= 0n) {
        findings.push(qcFinding(`${label}_invalid_time_resolution`, 'rejected'));
        break;
      }
    }
  }

  const preRest = diagnoseRest(input.preRestRows, 'pre_rest', input.config.voltageResolutionV);
  const postRest = diagnoseRest(input.postRestRows, 'post_rest', input.config.voltageResolutionV);
  appendItems(findings, preRest.findings);
  appendItems(findings, postRest.findings);

  const geometry = analyzeEquivalentGeometry(input);
  appendItems(findings, geometry.findings);

  const {
    ticks: pulseTicks,
    mixedUnloadedT0Filtered,
    filteredUnloadedT0RowIds,
  } = aggregatePulseUniqueTicks(input.pulseRows, input.config.currentResolutionA);
  const pulseStepIds = new Set(pulseTicks.map((point) => point.analysisStepId));
  if (pulseTicks.length === 0) findings.push(qcFinding('pulse_absent', 'rejected'));
  if (pulseStepIds.size !== 1) {
    findings.push(
      qcFinding(
        'pulse_multiple_analysis_steps',
        'rejected',
        pulseStepIds.size,
        'GITT pulse input must contain exactly one analysis step; equal ticks across steps are never merged.',
      ),
    );
  }
  if (mixedUnloadedT0Filtered) {
    findings.push(
      qcFinding(
        'ENDPOINT_T0_MIXED_UNLOADED_FILTERED',
        'review',
        filteredUnloadedT0RowIds.length,
        'Unloaded switching record(s) sharing the t=0 physical tick were excluded from the loaded t=0 onset average.',
      ),
    );
  }
  const timeline = buildPulseTimeline(pulseTicks);
  if (timeline.some((point) => point.timeS < 0) || timeline.some((point, index) => index > 0 && point.timeS < timeline[index - 1].timeS)) {
    findings.push(qcFinding('pulse_time_axis_invalid', 'rejected'));
  }
  const pulseDurationS = timeline.length ? arrayMax(timeline.map((point) => point.timeS)) : null;
  if (!finite(pulseDurationS) || pulseDurationS <= 0) {
    findings.push(qcFinding('pulse_duration_invalid', 'rejected', pulseDurationS));
  }
  const pulseEndPoint = timeline.length
    ? timeline.reduce((latest, point) => (point.timeS > latest.timeS ? point : latest), timeline[0])
    : null;
  const currentValues = timeline.map((point) => point.currentA);
  const pulseCurrentCv = currentValues.length >= 2 ? robustCoefficientOfVariation(currentValues) : null;
  const medianPulseCurrentA = currentValues.length ? median(currentValues) : null;
  if (!finite(medianPulseCurrentA) || medianPulseCurrentA === 0) {
    findings.push(qcFinding('pulse_current_zero_or_unavailable', 'rejected', medianPulseCurrentA));
  }
  const pulseDirection = finite(medianPulseCurrentA) ? Math.sign(medianPulseCurrentA) : Number.NaN;
  const t0Selection = findLoadedPulseT0Point(
    timeline,
    input.config.currentResolutionA,
    pulseDirection,
  );
  if (t0Selection.reason !== 'ok') {
    findings.push(
      qcFinding(
        t0Selection.reason === 'missing'
          ? 'ENDPOINT_LOADED_T0_MISSING'
          : t0Selection.reason === 'direction_conflict'
            ? 'ENDPOINT_T0_DIRECTION_CONFLICT'
            : 'ENDPOINT_T0_NOT_LOADED',
        'rejected',
      ),
    );
  }
  const pulseT0Point = t0Selection.point;
  if (pulseT0Point !== null) {
    let preRestLastNs: bigint | null = null;
    for (const preRow of input.preRestRows) {
      if (!finite(preRow.voltageV) || !finite(preRow.currentA) || preRow.timeResolutionNs <= 0n) continue;
      const absNs = tickNanoseconds(preRow.elapsedTimeTicks, preRow.timeResolutionNs);
      if (preRestLastNs === null || absNs > preRestLastNs) preRestLastNs = absNs;
    }
    const noIndependentTransitionClock =
      pulseT0Point.stepElapsedTimeNs === null ||
      input.pulseRows[0]?.sourceStream === 'land:cex:binary';
    if (noIndependentTransitionClock && preRestLastNs !== null && pulseT0Point.elapsedTimeNs > preRestLastNs) {
      const gapS = nanosecondsToSeconds(pulseT0Point.elapsedTimeNs - preRestLastNs);
      findings.push(
        qcFinding(
          'ENDPOINT_T0_DELAYED_FIRST_SAMPLE',
          'review',
          gapS,
          'No step-boundary clock is available and the first loaded pulse sample occurs after an unrecorded gap from pre-rest end; onset iR and DeltaEt may include switching delay.',
        ),
      );
    }
  }
  const loadedPulsePoints = timeline.filter((point) => point.timeS > 0);
  const pulseStartPoint = loadedPulsePoints.length
    ? loadedPulsePoints.reduce(
        (earliest, point) => (point.timeS < earliest.timeS ? point : earliest),
      loadedPulsePoints[0],
    )
    : null;
  const firstPositivePulseTimeS = pulseStartPoint?.timeS ?? null;
  const firstPositivePulseVoltageV = pulseStartPoint?.voltageV ?? null;
  const pulseT0VoltageV = pulseT0Point?.voltageV ?? null;
  const pulseT0CurrentA = pulseT0Point?.currentA ?? null;
  const pulseStartVoltageV = pulseT0VoltageV;
  const pulseEndVoltageV = pulseEndPoint?.voltageV ?? null;
  const noiseFloorV = Math.max(
    input.config.voltageResolutionV ?? 0,
    preRest.diagnostics.voltageNoiseFloorV ?? 0,
    postRest.diagnostics.voltageNoiseFloorV ?? 0,
  );

  const fitSelection = selectFitWindow(
    timeline,
    noiseFloorV,
    input.config.fitWindowOverride,
  );
  appendItems(findings, fitSelection.findings);
  const fit = fitSelection.evaluation;
  if (fit) {
    for (const point of fit.points) {
      if (
        point.sourceRowCount > 1 &&
        point.voltageSpanV >
          POLICY.duplicateTickVoltageNoiseMultiplier * Math.max(noiseFloorV, Number.EPSILON)
      ) {
        findings.push(
          qcFinding(
            'fit_duplicate_tick_voltage_conflict',
            'rejected',
            point.voltageSpanV,
            'Duplicate source rows at a fitted tick disagree beyond three noise floors.',
          ),
        );
      }
    }
  }

  const preRestEndPotentialV = preRest.diagnostics.restEndPotentialV;
  const postRestEndPotentialV = postRest.diagnostics.restEndPotentialV;
  const deltaEsV =
    finite(preRestEndPotentialV) && finite(postRestEndPotentialV)
      ? postRestEndPotentialV - preRestEndPotentialV
      : null;
  const preRestLastRawVoltageV = lastObservedRestVoltage(input.preRestRows);
  const postRestLastRawVoltageV = lastObservedRestVoltage(input.postRestRows);
  const deltaEsRawV =
    finite(preRestLastRawVoltageV) && finite(postRestLastRawVoltageV)
      ? postRestLastRawVoltageV - preRestLastRawVoltageV
      : null;
  const restEstimatorDifferencePreV =
    finite(preRestEndPotentialV) && finite(preRestLastRawVoltageV)
      ? preRestEndPotentialV - preRestLastRawVoltageV
      : null;
  const restEstimatorDifferencePostV =
    finite(postRestEndPotentialV) && finite(postRestLastRawVoltageV)
      ? postRestEndPotentialV - postRestLastRawVoltageV
      : null;
  const fitEndTimeS = fit ? fit.points[fit.points.length - 1].timeS : null;
  const diffusionGeometryMode: DiffusionGeometryModeV1 = geometry.diffusionGeometryMode;
  const isSphericalMode = diffusionGeometryMode === 'spherical_particle';
  const lengthCm = isSphericalMode
    ? geometry.characteristicDiffusionLengthCm
    : geometry.activeMaterialEquivalentThicknessCm;
  const effectiveLengthUncertaintyCm = isSphericalMode
    ? null
    : geometry.equivalentThicknessStandardUncertaintyCm;
  const effectiveRelativeLengthUncertainty = isSphericalMode
    ? null
    : geometry.relativeEquivalentThicknessUncertainty;
  const deltaEtV =
    finite(pulseT0VoltageV) && finite(pulseEndVoltageV)
      ? pulseEndVoltageV - pulseT0VoltageV
      : null;
  const restEndSensitivityAudit = buildRestEndSensitivityAudit({
    preRest: input.preRestRows,
    postRest: input.postRestRows,
    lengthCm,
    pulseDurationS,
    deltaEtV,
    calculateD: calculateEndpointD,
  });
  const diagnosticCandidateMetricValueCm2PerS = calculateEndpointD(
    lengthCm,
    pulseDurationS,
    deltaEsV,
    deltaEtV,
  );
  const legacyFirstPositiveDeltaEtV =
    finite(firstPositivePulseVoltageV) && finite(pulseEndVoltageV)
      ? pulseEndVoltageV - firstPositivePulseVoltageV
      : null;
  const legacyFirstPositiveEndpointMetricValueCm2PerS = calculateEndpointD(
    lengthCm,
    pulseDurationS,
    deltaEsV,
    legacyFirstPositiveDeltaEtV,
  );
  const deltaEtDefinitionDifferenceV =
    finite(deltaEtV) && finite(legacyFirstPositiveDeltaEtV)
      ? deltaEtV - legacyFirstPositiveDeltaEtV
      : null;
  const endpointDRatioVsLegacy =
    finite(diagnosticCandidateMetricValueCm2PerS) && diagnosticCandidateMetricValueCm2PerS > 0 &&
    finite(legacyFirstPositiveEndpointMetricValueCm2PerS) && legacyFirstPositiveEndpointMetricValueCm2PerS > 0
      ? diagnosticCandidateMetricValueCm2PerS / legacyFirstPositiveEndpointMetricValueCm2PerS
      : null;

  const configuredRegressionWindows = input.config.regressionWindows?.length
    ? input.config.regressionWindows
    : DEFAULT_GITT_REGRESSION_WINDOWS;
  const regressionWindowSpecs = configuredRegressionWindows.some(
    (window) => window.kind === 'legacy_first_5',
  )
    ? configuredRegressionWindows
    : [DEFAULT_GITT_REGRESSION_WINDOWS[0], ...configuredRegressionWindows];
  const regressionWindows = regressionWindowSpecs.map((window) =>
    evaluateRegressionWindow(
      timeline,
      window,
      noiseFloorV,
      pulseDurationS,
      lengthCm,
      deltaEsV,
    ),
  );
  const isCfxMaterial = input.material.materialFamily === 'cfx_conversion';
  const cfx10sRegressionWindow = regressionWindows.find(
    (window) => window.windowId === 'cfx_10s',
  );
  const adaptiveRegressionWindow = regressionWindows.find(
    (window) => window.windowId === 'adaptive_early_sqrt_t',
  );
  const activeAuxSlopeWindow = isCfxMaterial
    ? cfx10sRegressionWindow
    : (adaptiveRegressionWindow ?? cfx10sRegressionWindow);
  const legacyRegressionWindow = regressionWindows.find(
    (window) => window.windowId === 'legacy_first_5',
  );
  const regressionCandidateMetricValueCm2PerS =
    legacyRegressionWindow?.metricValueCm2PerS ?? null;
  const finitePositiveRegressionValues = regressionWindows
    .map((window) => window.metricValueCm2PerS)
    .filter((value): value is number => finite(value) && value > 0);
  const regressionWindowSensitivity = {
    log10DRange: calculateLog10DRange(finitePositiveRegressionValues),
    finitePositiveWindowCount: finitePositiveRegressionValues.length,
  };
  const activeAuxMetricValueCm2PerS = activeAuxSlopeWindow?.metricValueCm2PerS ?? null;
  const legacyMetricValueCm2PerS = legacyRegressionWindow?.metricValueCm2PerS ?? null;
  const windowStabilityDecades =
    finite(activeAuxMetricValueCm2PerS) && activeAuxMetricValueCm2PerS > 0 &&
    finite(legacyMetricValueCm2PerS) && legacyMetricValueCm2PerS > 0
      ? Math.abs(Math.log10(legacyMetricValueCm2PerS) - Math.log10(activeAuxMetricValueCm2PerS))
      : null;
  const methodDivergenceDecades =
    finite(activeAuxMetricValueCm2PerS) && activeAuxMetricValueCm2PerS > 0 &&
    finite(diagnosticCandidateMetricValueCm2PerS) && diagnosticCandidateMetricValueCm2PerS > 0
      ? Math.log10(activeAuxMetricValueCm2PerS) - Math.log10(diagnosticCandidateMetricValueCm2PerS)
      : null;
  const absMethodDivergenceDecades = finite(methodDivergenceDecades)
    ? Math.abs(methodDivergenceDecades)
    : null;

  const predictedDeltaEAtTauV =
    fit && finite(pulseDurationS) ? fit.slope * Math.sqrt(pulseDurationS) : null;
  const observedDeltaEAtTauV = deltaEtV;
  const endpointConsistencyRatio =
    finite(predictedDeltaEAtTauV) && predictedDeltaEAtTauV !== 0 && finite(observedDeltaEAtTauV)
      ? observedDeltaEAtTauV / predictedDeltaEAtTauV
      : null;
  const endpointConsistencyRelativeError =
    finite(predictedDeltaEAtTauV) && finite(observedDeltaEAtTauV)
      ? Math.abs(observedDeltaEAtTauV - predictedDeltaEAtTauV) /
        Math.max(
          Math.abs(observedDeltaEAtTauV),
          Math.abs(predictedDeltaEAtTauV),
          5 * noiseFloorV,
        )
      : null;
  const fourierLengthCm =
    isSphericalMode && finite(geometry.particleRadiusUm) && geometry.particleRadiusUm > 0
      ? geometry.particleRadiusUm * 1e-4
      : lengthCm;
  const dimensionlessFitTime =
    finite(diagnosticCandidateMetricValueCm2PerS) &&
    finite(fitEndTimeS) &&
    finite(fourierLengthCm) &&
    fourierLengthCm > 0
      ? (diagnosticCandidateMetricValueCm2PerS * fitEndTimeS) / fourierLengthCm ** 2
      : null;
  const dimensionlessPulseTime =
    finite(diagnosticCandidateMetricValueCm2PerS) &&
    finite(pulseDurationS) &&
    finite(fourierLengthCm) &&
    fourierLengthCm > 0
      ? (diagnosticCandidateMetricValueCm2PerS * pulseDurationS) / fourierLengthCm ** 2
      : null;

  const medianVoltageV =
    finite(medianPulseCurrentA) && medianPulseCurrentA !== 0
      ? calculateMedianVoltageV(input.pulseRows, medianPulseCurrentA < 0 ? 'discharge' : 'charge')
      : null;

  const integratedCapacity = integratePulseCapacityAh(timeline);
  let pulseCapacityFraction: number | null = null;
  if (input.config.qrefAh !== null && Number.isFinite(input.config.qrefAh) && input.config.qrefAh > 0) {
    if (integratedCapacity.capacityAh !== null) {
      pulseCapacityFraction = Math.abs(integratedCapacity.capacityAh / input.config.qrefAh);
    }
  } else {
    findings.push(
      qcFinding(
        'pulse_capacity_qref_unavailable',
        isSphericalMode || input.material.theoreticalSpecificCapacityMahPerG === null ? 'review' : 'rejected',
        input.config.qrefAh,
        'Small-perturbation applicability cannot be established without an explicit positive Qref.',
      ),
    );
  }
  if (integratedCapacity.coverageFraction === null) {
    findings.push(qcFinding('pulse_capacity_integration_unavailable', 'rejected'));
  } else {
    const coverageStatus =
      integratedCapacity.coverageFraction >= POLICY.pulseCapacityTimeCoverage.validMinimum
        ? 'valid'
        : integratedCapacity.coverageFraction >= POLICY.pulseCapacityTimeCoverage.reviewMinimum
          ? 'review'
          : 'rejected';
    findings.push(
      qcFinding('pulse_capacity_time_coverage', coverageStatus, integratedCapacity.coverageFraction),
    );
  }

  const equilibriumVoltageStepV = finite(deltaEsV) ? Math.abs(deltaEsV) : null;
  const deltaEsStandardUncertaintyV =
    preRest.endPotentialStandardUncertaintyV !== null &&
    postRest.endPotentialStandardUncertaintyV !== null
      ? Math.sqrt(
          preRest.endPotentialStandardUncertaintyV ** 2 +
            postRest.endPotentialStandardUncertaintyV ** 2,
        )
      : null;
  const pulseDurationStandardUncertaintyS = timeline.length
    ? maximumResolutionSeconds(pulseTicks) / Math.sqrt(6)
    : null;
  const deltaEtStandardUncertaintyV = Number.isFinite(noiseFloorV)
    ? Math.SQRT2 * noiseFloorV
    : null;
  const relativeUncertainty = relativeMetricUncertainty(
    diagnosticCandidateMetricValueCm2PerS,
    lengthCm,
    effectiveLengthUncertaintyCm,
    deltaEsV,
    deltaEsStandardUncertaintyV,
    deltaEtV,
    deltaEtStandardUncertaintyV,
    pulseDurationS,
    pulseDurationStandardUncertaintyS,
  );
  const metricStandardUncertainty =
    finite(diagnosticCandidateMetricValueCm2PerS) && finite(relativeUncertainty)
      ? diagnosticCandidateMetricValueCm2PerS * relativeUncertainty
      : null;
  const metricExpandedUncertaintyK2 =
    metricStandardUncertainty === null ? null : 2 * metricStandardUncertainty;

  if (fit) {
    const pointCountStatus =
      fit.points.length >= POLICY.fitPointCount.validMinimum
        ? 'valid'
        : fit.points.length >= POLICY.fitPointCount.reviewMinimum
          ? 'review'
          : 'rejected';
    addMetricFinding(findings, 'fit_unique_tick_count', fit.points.length, pointCountStatus);
    addLowerBoundFinding(
      findings,
      'fit_r_squared',
      fit.rSquared,
      POLICY.rSquared.validMinimum,
      POLICY.rSquared.reviewMinimum,
    );
    const slopeSignalRatio =
      fit.slopeStandardError === 0
        ? null
        : Number.isFinite(fit.slopeStandardError)
          ? Math.abs(fit.slope / fit.slopeStandardError)
          : null;
    addMetricFinding(
      findings,
      'fit_slope_signal_ratio',
      slopeSignalRatio,
      fit.slopeStandardError === 0
        ? 'valid'
        : finite(slopeSignalRatio)
          ? lowerBoundStatus(
              slopeSignalRatio,
              POLICY.slopeSignalRatio.validMinimum,
              POLICY.slopeSignalRatio.reviewMinimum,
            )
          : 'rejected',
    );
    addUpperBoundFinding(
      findings,
      'fit_curvature_metric',
      fit.curvatureMetric,
      POLICY.curvatureMetric.validMaximum,
      POLICY.curvatureMetric.reviewMaximum,
    );
    addUpperBoundFinding(
      findings,
      'fit_normalized_max_residual',
      fit.normalizedMaxResidual,
      POLICY.normalizedMaxResidual.validMaximum,
      POLICY.normalizedMaxResidual.reviewMaximum,
    );
    if (fit.points.length >= 8) {
      addMetricFinding(
        findings,
        'fit_durbin_watson',
        fit.durbinWatson,
        finite(fit.durbinWatson)
          ? boundedStatus(
              fit.durbinWatson,
              POLICY.durbinWatson.validMinimum,
              POLICY.durbinWatson.validMaximum,
              POLICY.durbinWatson.reviewMinimum,
              POLICY.durbinWatson.reviewMaximum,
            )
          : 'rejected',
      );
    }
    addLowerBoundFinding(
      findings,
      'fit_monotonicity_fraction',
      fit.monotonicityFraction,
      POLICY.monotonicityFraction.validMinimum,
      POLICY.monotonicityFraction.reviewMinimum,
      'review',
    );
    addUpperBoundFinding(
      findings,
      'fit_window_sensitivity_fraction',
      fitSelection.diagnostics.windowSensitivityFraction,
      POLICY.windowSensitivityFraction.validMaximum,
      POLICY.windowSensitivityFraction.reviewMaximum,
      'review',
    );
  }

  const pulseFoThresholds = isSphericalMode
    ? POLICY.sphericalDimensionlessPulseTime
    : POLICY.dimensionlessPulseTime;
  const fitFoThresholds = isSphericalMode
    ? POLICY.sphericalDimensionlessFitTime
    : POLICY.dimensionlessFitTime;
  addUpperBoundFinding(
    findings,
    'dimensionless_pulse_time',
    dimensionlessPulseTime,
    pulseFoThresholds.validMaximum,
    pulseFoThresholds.reviewMaximum,
  );
  addUpperBoundFinding(
    findings,
    'dimensionless_fit_time',
    dimensionlessFitTime,
    fitFoThresholds.validMaximum,
    fitFoThresholds.reviewMaximum,
  );
  const sphericalFoBoundaryExceeded =
    isSphericalMode &&
    finite(dimensionlessPulseTime) &&
    dimensionlessPulseTime > POLICY.sphericalDimensionlessPulseTime.reviewMaximum;
  if (sphericalFoBoundaryExceeded) {
    findings.push(
      qcFinding(
        'spherical_short_time_fo_exceeded',
        'review',
        dimensionlessPulseTime,
        '球形颗粒自洽傅里叶数 Fo = Dτ/Rₚ² 超过短时半无限近似边界（0.05），经典 WH 球形公式会显著低估真实扩散系数；主图保留预警，中位数汇总默认剔除。',
        {
          domain: 'endpoint_model',
          threshold: POLICY.sphericalDimensionlessPulseTime.reviewMaximum,
        },
      ),
    );
  }
  if (isSphericalMode) {
    findings.push(
      qcFinding(
        'spherical_particle_radius_uncertainty_unquantified',
        'review',
        geometry.particleRadiusUm,
        '球形颗粒模式下粒径来源不确定度尚未量化；多晶样品一次晶粒与二次团聚体尺度差异会按 Rₚ² 放大。',
        { domain: 'material_input' },
      ),
    );
  }
  const fitEndFraction =
    finite(fitEndTimeS) && finite(pulseDurationS) && pulseDurationS > 0
      ? fitEndTimeS / pulseDurationS
      : null;
  addUpperBoundFinding(
    findings,
    'fit_end_fraction_of_pulse',
    fitEndFraction,
    POLICY.fitEndFraction.validMaximum,
    POLICY.fitEndFraction.reviewMaximum,
  );
  addUpperBoundFinding(
    findings,
    'endpoint_consistency_relative_error',
    endpointConsistencyRelativeError,
    POLICY.endpointConsistencyError.validMaximum,
    POLICY.endpointConsistencyError.reviewMaximum,
  );
  addUpperBoundFinding(
    findings,
    'pulse_capacity_fraction',
    pulseCapacityFraction,
    POLICY.pulseCapacityFraction.validMaximum,
    POLICY.pulseCapacityFraction.reviewMaximum,
    isSphericalMode ? 'review' : 'rejected',
  );
  addUpperBoundFinding(
    findings,
    'equilibrium_voltage_step',
    equilibriumVoltageStepV,
    POLICY.equilibriumVoltageStepV.validMaximum,
    POLICY.equilibriumVoltageStepV.reviewMaximum,
  );
  addUpperBoundFinding(
    findings,
    'pulse_current_cv',
    pulseCurrentCv,
    POLICY.pulseCurrentCv.validMaximum,
    POLICY.pulseCurrentCv.reviewMaximum,
  );
  addUpperBoundFinding(
    findings,
    'relative_equivalent_length_uncertainty',
    effectiveRelativeLengthUncertainty,
    POLICY.relativeLengthUncertainty.validMaximum,
    POLICY.relativeLengthUncertainty.reviewMaximum,
    'review',
  );
  addUpperBoundFinding(
    findings,
    'relative_metric_uncertainty',
    relativeUncertainty,
    POLICY.relativeMetricUncertainty.validMaximum,
    POLICY.relativeMetricUncertainty.reviewMaximum,
    'review',
  );

  if (finite(deltaEsV) && finite(deltaEsStandardUncertaintyV)) {
    const deltaSignalRatio =
      deltaEsStandardUncertaintyV === 0 ? null : Math.abs(deltaEsV) / deltaEsStandardUncertaintyV;
    addMetricFinding(
      findings,
      'delta_es_signal_ratio',
      deltaSignalRatio,
      deltaEsStandardUncertaintyV === 0 && deltaEsV !== 0
        ? 'valid'
        : finite(deltaSignalRatio)
          ? lowerBoundStatus(deltaSignalRatio, 10, 5)
          : 'rejected',
    );
  } else {
    addMetricFinding(findings, 'delta_es_signal_ratio', null, 'rejected');
  }

  if (finite(deltaEsV) && finite(deltaEtV)) {
    if (deltaEsV === 0 || deltaEtV === 0 || Math.sign(deltaEsV) !== Math.sign(deltaEtV)) {
      findings.push(
        qcFinding(
          'delta_es_delta_et_direction_mismatch',
          'rejected',
          null,
          'The signed rest-end and pulse-end voltage changes point in opposite directions.',
        ),
      );
    }
  }

  if (fit && finite(deltaEsV)) {
    if (deltaEsV === 0 || fit.slope === 0 || Math.sign(deltaEsV) !== Math.sign(fit.slope)) {
      findings.push(
        qcFinding(
          'delta_es_slope_direction_mismatch',
          'rejected',
          null,
          'Squaring the WH expression must not conceal a zero or opposite-sign rest-end potential response.',
        ),
      );
    }
    if (
      finite(observedDeltaEAtTauV) &&
      (observedDeltaEAtTauV === 0 || Math.sign(observedDeltaEAtTauV) !== Math.sign(fit.slope))
    ) {
      findings.push(qcFinding('pulse_endpoint_slope_direction_mismatch', 'rejected'));
    }
    if (
      finite(medianPulseCurrentA) &&
      medianPulseCurrentA !== 0 &&
      Math.sign(medianPulseCurrentA) !== Math.sign(fit.slope)
    ) {
      findings.push(qcFinding('pulse_current_slope_direction_mismatch', 'rejected'));
    }
  }

  const irDropV =
    finite(preRestEndPotentialV) && finite(pulseT0VoltageV)
      ? pulseT0VoltageV - preRestEndPotentialV
      : null;
  const polarizationOverpotentialV =
    finite(deltaEtV) && finite(deltaEsV)
      ? Math.abs(deltaEtV - deltaEsV)
      : null;
  const apparentPulseResistanceOhm =
    finite(preRestEndPotentialV) &&
    finite(pulseEndVoltageV) &&
    finite(medianPulseCurrentA) &&
    medianPulseCurrentA !== 0
      ? Math.abs(pulseEndVoltageV - preRestEndPotentialV) / Math.abs(medianPulseCurrentA)
      : null;
  const twoPhasePlateauSuspected =
    finite(deltaEtV) &&
    finite(deltaEsV) &&
    ((Math.abs(deltaEsV) < Math.max(3 * noiseFloorV, 0.0015) &&
      Math.abs(deltaEtV) >= Math.max(5 * noiseFloorV, 0.005)) ||
      (input.material.twoPhaseDominant === true &&
        Math.abs(deltaEtV) > 0 &&
        Math.abs(deltaEsV / deltaEtV) < 0.04));

  if (twoPhasePlateauSuspected) {
    findings.push(
      qcFinding(
        'two_phase_plateau_suspected',
        'review',
        Math.abs(deltaEsV as number),
        '稳态电位差 ΔEs 极小，疑似处于两相共存平台区；建议重点参考极化过电位与内阻，谨慎解释 WH 扩散系数。',
      ),
    );
  }

  if (!finite(diagnosticCandidateMetricValueCm2PerS)) {
    findings.push(
      qcFinding(
        'wh_metric_not_computable',
        'rejected',
        null,
        'The manual WH endpoint metric requires finite L_equivalent, non-zero signed DeltaEs/DeltaEt, and the complete pulse duration.',
      ),
    );
  }
  if (finite(diagnosticCandidateMetricValueCm2PerS) && diagnosticCandidateMetricValueCm2PerS === 0) {
    findings.push(qcFinding('wh_metric_zero', 'rejected', 0));
  }

  const hardCalculationFailure = findings.some((finding) =>
    finding.code.endsWith('_non_finite_measurement') ||
    finding.code.endsWith('_invalid_time_resolution') ||
    [
      'pulse_absent',
      'pulse_multiple_analysis_steps',
      'pulse_time_axis_invalid',
      'pulse_duration_invalid',
    ].includes(finding.code),
  );
  const calculationState = finite(diagnosticCandidateMetricValueCm2PerS) && !hardCalculationFailure
    ? 'computed'
    : 'not_computable';
  const state = resultStateFromFindings(findings, calculationState);
  const endpointQuality = assessPrimaryEndpointQuality(findings, calculationState);
  const cfx10sQuality = assessCfx10sQuality(
    cfx10sRegressionWindow ?? null,
    [],
    windowStabilityDecades,
    absMethodDivergenceDecades,
  );
  const auxiliarySlopeQuality = isCfxMaterial
    ? cfx10sQuality
    : assessAuxiliarySlopeQuality(
        activeAuxSlopeWindow ?? null,
        [],
        windowStabilityDecades,
        absMethodDivergenceDecades,
        { isCfx: false },
      );
  const metricValueCm2PerS = calculationState === 'computed'
    ? diagnosticCandidateMetricValueCm2PerS
    : null;
  const socPrePulse = input.socPrePulse ?? null;

  return {
    ...state,
    modelFamily: assessment.modelFamily,
    modelApplicability: assessment.modelApplicability,
    interpretationScope: assessment.interpretationScope,
    pulseId: input.pulseId,
    metricKind: assessment.metricKind,
    calculationMethod: isSphericalMode ? 'wh_spherical_manual_endpoint' : 'wh_planar_manual_endpoint',
    metricValueCm2PerS,
    diagnosticCandidateMetricValueCm2PerS,
    regressionCandidateMetricValueCm2PerS,
    windowStabilityDecades,
    methodDivergenceDecades,
    absMethodDivergenceDecades,
    regressionWindows,
    regressionWindowSensitivity,
    activeMassG: Number.isFinite(input.config.activeMassG) ? input.config.activeMassG : null,
    activeMassSourceId: input.config.activeMassSourceId ?? null,
    singleFaceAreaCm2: geometry.singleFaceAreaCm2,
    activeMaterialEquivalentThicknessCm: geometry.activeMaterialEquivalentThicknessCm,
    pulseDurationS,
    fitEndTimeS,
    preRestEndPotentialV,
    postRestEndPotentialV,
    restEndSensitivityAudit,
    pulseT0VoltageV,
    pulseT0CurrentA,
    endpointStartTimeS: pulseT0Point ? 0 : null,
    firstPositivePulseTimeS,
    firstPositivePulseVoltageV,
    endpointStartTemporalResolutionS: firstPositivePulseTimeS,
    initialObservedDropV:
      finite(preRestEndPotentialV) && finite(firstPositivePulseVoltageV)
        ? preRestEndPotentialV - firstPositivePulseVoltageV
        : null,
    onsetObservedDropV:
      finite(preRestEndPotentialV) && finite(pulseT0VoltageV)
        ? preRestEndPotentialV - pulseT0VoltageV
        : null,
    earlyPolarizationDropV:
      finite(pulseT0VoltageV) && finite(firstPositivePulseVoltageV)
        ? pulseT0VoltageV - firstPositivePulseVoltageV
        : null,
    preRestToFirstPositiveDropV:
      finite(preRestEndPotentialV) && finite(firstPositivePulseVoltageV)
        ? preRestEndPotentialV - firstPositivePulseVoltageV
        : null,
    medianVoltageV,
    deltaEsV,
    preRestLastRawVoltageV,
    postRestLastRawVoltageV,
    deltaEsRawV,
    restEstimatorDifferencePreV,
    restEstimatorDifferencePostV,
    pulseStartVoltageV,
    pulseEndVoltageV,
    deltaEtV,
    legacyFirstPositiveDeltaEtV,
    legacyFirstPositiveEndpointMetricValueCm2PerS,
    deltaEtDefinitionDifferenceV,
    endpointDRatioVsLegacy,
    pulseBaselineExtrapolatedV: fit?.intercept ?? null,
    predictedDeltaEAtTauV,
    observedDeltaEAtTauV,
    endpointConsistencyRatio,
    endpointConsistencyRelativeError,
    dimensionlessFitTime,
    dimensionlessPulseTime,
    pulseCapacityFraction,
    equilibriumVoltageStepV,
    pulseCurrentCv,
    socCalculationState: socPrePulse?.calculationState ?? 'not_requested',
    socQcStatus: socPrePulse?.qcStatus ?? null,
    socQcCodes: socPrePulse?.qcCodes ?? [],
    socPrePulsePct: socPrePulse?.socPct ?? null,
    dodPrePulsePct: socPrePulse?.dodPct ?? null,
    remainingCapacityPct: socPrePulse?.remainingCapacityPct ?? null,
    cumulativeNetCapacityAh: socPrePulse?.cumulativeNetCapacityAh ?? null,
    socCapacitySource: socPrePulse?.capacitySource ?? null,
    metricStandardUncertainty,
    metricExpandedUncertaintyK2,
    uncertaintyScope: 'measurement_and_input_only_model_discrepancy_excluded',
    sensitivities: isSphericalMode ? SPHERICAL_SENSITIVITIES : PLANAR_SENSITIVITIES,
    preRestDiagnostics: preRest.diagnostics,
    postRestDiagnostics: postRest.diagnostics,
    fitDiagnostics: fitSelection.diagnostics,
    qcFindings: findings,
    primaryEndpointQcStatus: endpointQuality.status,
    primaryEndpointQcReasons: endpointQuality.reasons,
    cfx10SlopeQcStatus: cfx10sQuality.status,
    cfx10SlopeQcReasons: cfx10sQuality.reasons,
    ...(!isCfxMaterial
      ? {
          activeAuxiliarySlopeWindowId: activeAuxSlopeWindow?.windowId ?? null,
          auxiliarySlopeQcStatus: auxiliarySlopeQuality.status,
          auxiliarySlopeQcReasons: auxiliarySlopeQuality.reasons,
        }
      : {}),
    primaryComparisonEligibility: endpointQuality.eligibility,
    characteristicDiffusionLengthCm: lengthCm,
    diffusionGeometryMode,
    coatedSides: geometry.coatedSides,
    particleRadiusUm: geometry.particleRadiusUm,
    ...(isSphericalMode
      ? {
          sphericalFoBoundaryExceeded,
          ...(input.config.particleRadiusSource !== undefined
            ? { particleRadiusSource: input.config.particleRadiusSource }
            : {}),
        }
      : {}),
    twoPhasePlateauSuspected,
    irDropV,
    polarizationOverpotentialV,
    apparentPulseResistanceOhm,
  };
}
