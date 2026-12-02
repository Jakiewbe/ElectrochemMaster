import type { NewareCanonicalDataset } from '../../adapters/contracts';
import type {
  DcrProtocolKindV1,
  NewareProfileClassification,
} from '../../adapters/neware/events';
import type {
  AnalysisVersionsV1,
  CalculationState,
  CanonicalRowV1,
  DcrMetricResultV1,
  QcStatus,
} from '../../science/contracts';
import { computeSocTrajectory, type SocTrajectoryResultV1 } from '../../science/soc';

/**
 * Product-layer projection for batch DCR/HPPC review. It deliberately does not
 * calculate, repair, interpolate, or reclassify scientific results.
 */

export const DCR_BATCH_STANDARD_POINT_SPECS_V1 = [
  {
    key: 'first_sample',
    requestedMetric: 'DCR_first_sample',
    displayLabel: '首个采样点',
    requestedOffsetS: null,
  },
  {
    key: '5s',
    requestedMetric: 'DCR_5s',
    displayLabel: '5 s',
    requestedOffsetS: 5,
  },
  {
    key: '10s',
    requestedMetric: 'DCR_10s',
    displayLabel: '10 s',
    requestedOffsetS: 10,
  },
  {
    key: '30s',
    requestedMetric: 'DCR_30s',
    displayLabel: '30 s',
    requestedOffsetS: 30,
  },
] as const;

export const DCR_BATCH_EXTENDED_POINT_SPECS_V1 = [
  {
    key: 'first_sample',
    requestedMetric: 'DCR_first_sample',
    displayLabel: '首个采样点',
    requestedOffsetS: null,
  },
  {
    key: '1s',
    requestedMetric: 'DCR_1s',
    displayLabel: '1 s',
    requestedOffsetS: 1,
  },
  {
    key: '2s',
    requestedMetric: 'DCR_2s',
    displayLabel: '2 s',
    requestedOffsetS: 2,
  },
  {
    key: '5s',
    requestedMetric: 'DCR_5s',
    displayLabel: '5 s',
    requestedOffsetS: 5,
  },
  {
    key: '10s',
    requestedMetric: 'DCR_10s',
    displayLabel: '10 s',
    requestedOffsetS: 10,
  },
  {
    key: '18s',
    requestedMetric: 'DCR_18s',
    displayLabel: '18 s',
    requestedOffsetS: 18,
  },
  {
    key: '30s',
    requestedMetric: 'DCR_30s',
    displayLabel: '30 s',
    requestedOffsetS: 30,
  },
  {
    key: 'pulse_end',
    requestedMetric: 'DCR_pulse_end',
    displayLabel: '脉冲末点',
    requestedOffsetS: null,
  },
] as const;

export const DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1 = {
  key: 'terminal',
  requestedMetric: 'DCR_terminal',
  displayLabel: '两电流终止点',
  requestedOffsetS: null,
} as const;

const EXTENDED_METRIC_NAMES = new Set<string>([
  'DCR_1s',
  'DCR_2s',
  'DCR_18s',
  'DCR_pulse_end',
]);

export type DcrBatchPointKeyV1 =
  | (typeof DCR_BATCH_EXTENDED_POINT_SPECS_V1)[number]['key']
  | typeof DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1['key'];
type DcrBatchPointSpecV1 =
  | (typeof DCR_BATCH_STANDARD_POINT_SPECS_V1)[number]
  | (typeof DCR_BATCH_EXTENDED_POINT_SPECS_V1)[number]
  | typeof DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1;
export type DcrBatchPointStateV1 = 'usable' | 'review' | 'missing';
export type DcrBatchInsightToneV1 = 'information' | 'caution';

export type DcrBatchDatasetSourceV1 = {
  id: string;
  fileName: string;
  fileSize: number;
  importedAtIso: string;
  canonical: Pick<
    NewareCanonicalDataset,
    'sourceFileHash' | 'canonicalDatasetHash' | 'normalizationReceiptHash' | 'metadata'
  > & {
    rows?: readonly CanonicalRowV1[];
  };
};

export type DcrBatchAnalysisSourceV1 = {
  classification: NewareProfileClassification;
  dcrResults: DcrMetricResultV1[];
  configHash: string;
  analysisInputHash: string;
  resultHash: string;
  versions: AnalysisVersionsV1;
  socTrajectory?: SocTrajectoryResultV1 | null;
};

/** A structural subset of the existing dataset + analysis pair. */
export type DcrBatchDatasetInputV1 = {
  dataset: DcrBatchDatasetSourceV1;
  analysis: DcrBatchAnalysisSourceV1;
  /** Optional nominal capacity & initial SOC basis for multi-SOC DCIR / HPPC axes. */
  socBasis?: {
    qrefAh?: number | null;
    initialSocPct?: number | null;
  };
};

export type DcrBatchDatasetIdentityV1 = {
  datasetId: string;
  fileName: string;
  fileSize: number;
  importedAtIso: string;
  sourceFileHash: string;
  canonicalDatasetHash: string;
  normalizationReceiptHash: string;
  configHash: string;
  analysisInputHash: string;
  resultHash: string;
  parserApprovalState: 'provisional';
  vendorProfileId: string;
  independentQualificationState: 'independent-qualified' | 'not-qualified';
  algorithmId: string;
  algorithmVersion: string;
  qcPolicyId: string;
};

export type DcrBatchPointV1 = {
  key: DcrBatchPointKeyV1;
  requestedMetric: string;
  displayLabel: string;
  requestedOffsetS: number | null;
  state: DcrBatchPointStateV1;
  /**
   * Exact source result when there is exactly one result for this standard
   * point. This is not copied or reclassified by the product layer.
   */
  scientificResult: DcrMetricResultV1 | null;
  sourceResults: readonly DcrMetricResultV1[];
  sourceResultCount: number;
  productIssueCodes: readonly string[];
  calculationState: CalculationState | null;
  qcStatus: QcStatus | null;
  qcCodes: readonly string[];
  /** Existing scientific-core reported value; never falls back to a candidate. */
  reportedResistanceOhm: number | null;
  /** Only a valid point may enter a comparison, ranking, or trend. */
  comparisonResistanceOhm: number | null;
  /** Audit-only candidate retained verbatim; never a comparison value. */
  auditCandidateResistanceOhm: number | null;
  actualElapsedFromTransitionS: number | null;
  transitionLatencyKnown: boolean | null;
  transitionTimeBasis: DcrMetricResultV1['transitionTimeBasis'] | null;
  baselineRowId: string | null;
  targetRowIds: readonly string[];
};

export type DcrBatchEventV1 = {
  eventKey: string;
  eventId: string;
  dataset: DcrBatchDatasetIdentityV1;
  state: DcrBatchPointStateV1;
  points: readonly DcrBatchPointV1[];
  sourceResultCount: number;
  protocolKind?: DcrProtocolKindV1;
  pulsePolarity?: 'discharge' | 'charge';
  ocvBaselineV?: number | null;
  eventTimeMin?: number | null;
  socPrePulsePct?: number | null;
  temperatureC?: number | null;
  earlyCutoffTerminated?: boolean;
  hppcPairId?: string | null;
};

export type DcrBatchDatasetViewV1 = {
  identity: DcrBatchDatasetIdentityV1;
  events: readonly DcrBatchEventV1[];
  sourceResultCount: number;
  includedPulseResultCount: number;
  excludedNonPulseResultCount: number;
};

export type DcrBatchCountsV1 = {
  datasetCount: number;
  datasetWithEventsCount: number;
  eventCount: number;
  standardPointCount: number;
  usablePointCount: number;
  reviewPointCount: number;
  missingPointCount: number;
  comparisonPointCount: number;
  reportedPointCount: number;
  rejectedSciencePointCount: number;
  notComputableSciencePointCount: number;
  absentStandardPointCount: number;
  duplicateStandardPointCount: number;
  provisionalDatasetCount: number;
};

export type DcrBatchInsightV1 = {
  code:
    | 'dcr_batch_scope'
    | 'dcr_batch_provisional_profile'
    | 'dcr_batch_review_points'
    | 'dcr_batch_missing_points'
    | 'dcr_batch_no_events';
  tone: DcrBatchInsightToneV1;
  message: string;
};

export type DcrBatchFilterFacetsV1 = {
  datasets: ReadonlyArray<{
    datasetId: string;
    fileName: string;
    eventCount: number;
  }>;
  pointStates: Readonly<Record<DcrBatchPointStateV1, number>>;
  eventStates: Readonly<Record<DcrBatchPointStateV1, number>>;
  qcCodes: readonly string[];
};

export type DcrBatchWorkbenchViewModelV1 = {
  datasets: readonly DcrBatchDatasetViewV1[];
  events: readonly DcrBatchEventV1[];
  counts: DcrBatchCountsV1;
  insights: readonly DcrBatchInsightV1[];
  filterFacets: DcrBatchFilterFacetsV1;
};

export type DcrBatchEventFilterV1 = {
  datasetIds?: readonly string[];
  sourceFileHashes?: readonly string[];
  eventStates?: readonly DcrBatchPointStateV1[];
  containsPointStates?: readonly DcrBatchPointStateV1[];
  qcCodes?: readonly string[];
};

function finite(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value);
}

function pointState(result: DcrMetricResultV1 | null): DcrBatchPointStateV1 {
  if (result === null || result.resistanceOhm === null) return 'missing';
  if (result.calculationState !== 'computed' || result.qcStatus === 'rejected') return 'missing';
  if (result.qcStatus === 'valid') return 'usable';
  return 'review';
}

function eventState(points: readonly DcrBatchPointV1[]): DcrBatchPointStateV1 {
  if (points.some((point) => point.state === 'missing')) return 'missing';
  if (points.some((point) => point.state === 'review')) return 'review';
  return 'usable';
}

function identityFor(input: DcrBatchDatasetInputV1): DcrBatchDatasetIdentityV1 {
  const { dataset, analysis } = input;
  return {
    datasetId: dataset.id,
    fileName: dataset.fileName,
    fileSize: dataset.fileSize,
    importedAtIso: dataset.importedAtIso,
    sourceFileHash: dataset.canonical.sourceFileHash,
    canonicalDatasetHash: dataset.canonical.canonicalDatasetHash,
    normalizationReceiptHash: dataset.canonical.normalizationReceiptHash,
    configHash: analysis.configHash,
    analysisInputHash: analysis.analysisInputHash,
    resultHash: analysis.resultHash,
    parserApprovalState: dataset.canonical.metadata.approvalState,
    vendorProfileId: analysis.classification.vendorProfileId,
    independentQualificationState: analysis.classification.independentQualificationState,
    algorithmId: analysis.versions.algorithmId,
    algorithmVersion: analysis.versions.algorithmVersion,
    qcPolicyId: analysis.versions.qcPolicyId,
  };
}

function pointFor(
  spec: DcrBatchPointSpecV1,
  sourceResults: readonly DcrMetricResultV1[],
): DcrBatchPointV1 {
  if (sourceResults.length === 0) {
    return {
      ...spec,
      state: 'missing',
      scientificResult: null,
      sourceResults,
      sourceResultCount: 0,
      productIssueCodes: ['standard_metric_not_returned'],
      calculationState: null,
      qcStatus: null,
      qcCodes: [],
      reportedResistanceOhm: null,
      comparisonResistanceOhm: null,
      auditCandidateResistanceOhm: null,
      actualElapsedFromTransitionS: null,
      transitionLatencyKnown: null,
      transitionTimeBasis: null,
      baselineRowId: null,
      targetRowIds: [],
    };
  }

  if (sourceResults.length > 1) {
    return {
      ...spec,
      state: 'missing',
      scientificResult: null,
      sourceResults,
      sourceResultCount: sourceResults.length,
      productIssueCodes: ['duplicate_standard_metric_result'],
      calculationState: null,
      qcStatus: null,
      qcCodes: [],
      reportedResistanceOhm: null,
      comparisonResistanceOhm: null,
      auditCandidateResistanceOhm: null,
      actualElapsedFromTransitionS: null,
      transitionLatencyKnown: null,
      transitionTimeBasis: null,
      baselineRowId: null,
      targetRowIds: [],
    };
  }

  const result = sourceResults[0];
  const state = pointState(result);
  const isReported =
    result.calculationState === 'computed' &&
    result.qcStatus !== 'rejected' &&
    result.resistanceOhm !== null &&
    Number.isFinite(result.resistanceOhm);
  const reportedResistanceOhm = isReported ? result.resistanceOhm : null;
  return {
    ...spec,
    state,
    scientificResult: result,
    sourceResults,
    sourceResultCount: 1,
    productIssueCodes: [],
    calculationState: result.calculationState,
    qcStatus: result.qcStatus,
    qcCodes: result.qcCodes,
    reportedResistanceOhm,
    comparisonResistanceOhm: isReported ? result.resistanceOhm : null,
    auditCandidateResistanceOhm: result.diagnosticCandidateResistanceOhm,
    actualElapsedFromTransitionS: result.actualElapsedFromTransitionS,
    transitionLatencyKnown: result.transitionLatencyKnown,
    transitionTimeBasis: result.transitionTimeBasis,
    baselineRowId: result.baselineRowId,
    targetRowIds: result.targetRowIds,
  };
}

function makeInsights(counts: DcrBatchCountsV1): DcrBatchInsightV1[] {
  const insights: DcrBatchInsightV1[] = [
    {
      code: 'dcr_batch_scope',
      tone: 'information',
      message:
        '仅汇总指定协议与时间点下的直流脉冲表观电阻；不自动区分欧姆、电荷转移或扩散过程。',
    },
  ];

  if (counts.provisionalDatasetCount > 0) {
    insights.push({
      code: 'dcr_batch_provisional_profile',
      tone: 'caution',
      message:
        `${counts.provisionalDatasetCount} 个数据集仍使用暂定解析 profile；必须保留原始 QC 与来源证据，不能据此声明设备精度或 profile 已获批准。`,
    });
  }
  if (counts.reviewPointCount > 0) {
    insights.push({
      code: 'dcr_batch_review_points',
      tone: 'caution',
      message:
        `全部标准时间点中有 ${counts.reviewPointCount} 个点需要复核：可作为审计显示，但默认不应进入正式比较、排名或趋势线。`,
    });
  }
  if (counts.missingPointCount > 0) {
    insights.push({
      code: 'dcr_batch_missing_points',
      tone: 'caution',
      message:
        `${counts.missingPointCount} 个标准目标点不可用于正式比较；缺失或拒绝结果的审计候选值不会替代正式值。`,
    });
  }
  if (counts.eventCount === 0) {
    insights.push({
      code: 'dcr_batch_no_events',
      tone: 'caution',
      message: '没有识别到有效的直流内阻脉冲事件（支持两电流差分、单脉冲 DCIR 与双向 HPPC）。',
    });
  }
  return insights;
}

function makeFilterFacets(
  datasets: readonly DcrBatchDatasetViewV1[],
  events: readonly DcrBatchEventV1[],
  counts: DcrBatchCountsV1,
): DcrBatchFilterFacetsV1 {
  const eventStates: Record<DcrBatchPointStateV1, number> = { usable: 0, review: 0, missing: 0 };
  const qcCodes = new Set<string>();
  for (const event of events) {
    eventStates[event.state] += 1;
    for (const point of event.points) {
      for (const code of point.qcCodes) qcCodes.add(code);
    }
  }
  return {
    datasets: datasets.map((dataset) => ({
      datasetId: dataset.identity.datasetId,
      fileName: dataset.identity.fileName,
      eventCount: dataset.events.length,
    })),
    pointStates: {
      usable: counts.usablePointCount,
      review: counts.reviewPointCount,
      missing: counts.missingPointCount,
    },
    eventStates,
    qcCodes: [...qcCodes].sort(),
  };
}

function resolveDatasetRowContext(
  input: DcrBatchDatasetInputV1,
): {
  rowById: Map<string, CanonicalRowV1>;
  socByRowId: Map<string, number | null>;
} {
  const rows = input.dataset.canonical.rows ?? [];
  const rowById = new Map(rows.map((row) => [row.rowId, row]));
  const socByRowId = new Map<string, number | null>();

  if (input.analysis.socTrajectory) {
    for (const point of input.analysis.socTrajectory.points) {
      if (point.rowId !== null && finite(point.socPct)) {
        socByRowId.set(point.rowId, point.socPct);
      }
    }
    return { rowById, socByRowId };
  }

  if (rows.length === 0) {
    return { rowById, socByRowId };
  }

  const explicitQref = finite(input.socBasis?.qrefAh) && (input.socBasis?.qrefAh ?? 0) > 0
    ? (input.socBasis?.qrefAh as number)
    : null;
  const explicitInitialSoc = finite(input.socBasis?.initialSocPct)
    ? (input.socBasis?.initialSocPct as number)
    : null;

  if (explicitQref !== null && explicitInitialSoc !== null) {
    const trajectory = computeSocTrajectory(rows, {
      qrefAh: explicitQref,
      qrefSource: 'rated',
      initialSocPct: explicitInitialSoc,
      initialSocSource: 'user_input',
      integrationMode: 'net_coulomb',
      chargeCoulombicEfficiency: 1,
      dischargeCoulombicEfficiency: 1,
    });
    for (const point of trajectory.points) {
      if (point.rowId !== null && finite(point.socPct)) {
        socByRowId.set(point.rowId, point.socPct);
      }
    }
    return { rowById, socByRowId };
  }

  return { rowById, socByRowId };
}

function inferProtocolKind(
  input: DcrBatchDatasetInputV1,
  results: readonly DcrMetricResultV1[],
): DcrProtocolKindV1 {
  const fromClassification = input.analysis.classification.dcrProtocolKind;
  if (fromClassification) return fromClassification;
  if (results.some((r) => r.requestedMetric === 'DCR_terminal')) return 'two_current_differential';
  if (results.some((r) => r.hppcPairId != null)) return 'hppc_bidirectional';
  return 'single_pulse';
}

function inferPulsePolarity(
  results: readonly DcrMetricResultV1[],
): 'discharge' | 'charge' | undefined {
  const explicit = results.find((r) => r.pulsePolarity !== undefined)?.pulsePolarity;
  if (explicit) return explicit;
  const firstWithCurrent = results.find((r) => finite(r.deltaCurrentA) && r.deltaCurrentA !== 0);
  if (firstWithCurrent?.deltaCurrentA !== undefined && firstWithCurrent.deltaCurrentA !== null) {
    return firstWithCurrent.deltaCurrentA > 0 ? 'charge' : 'discharge';
  }
  return undefined;
}

/**
 * Creates a deterministic, filtering-ready batch projection without changing
 * any input result object or promoting any audit candidate to a reportable DCR.
 */
export function buildDcrBatchWorkbenchViewModelV1(
  inputs: readonly DcrBatchDatasetInputV1[],
): DcrBatchWorkbenchViewModelV1 {
  const datasets: DcrBatchDatasetViewV1[] = [];
  const events: DcrBatchEventV1[] = [];
  const counts: DcrBatchCountsV1 = {
    datasetCount: inputs.length,
    datasetWithEventsCount: 0,
    eventCount: 0,
    standardPointCount: 0,
    usablePointCount: 0,
    reviewPointCount: 0,
    missingPointCount: 0,
    comparisonPointCount: 0,
    reportedPointCount: 0,
    rejectedSciencePointCount: 0,
    notComputableSciencePointCount: 0,
    absentStandardPointCount: 0,
    duplicateStandardPointCount: 0,
    provisionalDatasetCount: 0,
  };

  for (const input of inputs) {
    const identity = identityFor(input);
    if (identity.parserApprovalState === 'provisional') counts.provisionalDatasetCount += 1;

    const sourceResults = input.analysis.dcrResults;
    const pulseResults = sourceResults.filter((result) => result.protocolRole === 'dcr_pulse');
    const excludedNonPulseResultCount = sourceResults.length - pulseResults.length;
    const byEvent = new Map<string, DcrMetricResultV1[]>();
    for (const result of pulseResults) {
      const group = byEvent.get(result.eventId);
      if (group) group.push(result);
      else byEvent.set(result.eventId, [result]);
    }

    const { rowById, socByRowId } = resolveDatasetRowContext(input);
    const datasetEvents: DcrBatchEventV1[] = [];
    for (const [eventId, results] of byEvent) {
      const isDifferential = results.some((result) => result.requestedMetric === 'DCR_terminal');
      const isExtended = !isDifferential && results.some((result) =>
        EXTENDED_METRIC_NAMES.has(result.requestedMetric),
      );
      const pointSpecs = isDifferential
        ? [DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1]
        : isExtended
          ? DCR_BATCH_EXTENDED_POINT_SPECS_V1
          : DCR_BATCH_STANDARD_POINT_SPECS_V1;
      const points = pointSpecs.map((spec) =>
        pointFor(spec, results.filter((result) => result.requestedMetric === spec.requestedMetric)),
      );

      const firstWithBaseline = results.find((r) => r.baselineRowId !== null) ?? results[0];
      const baselineRowId = firstWithBaseline?.baselineRowId ?? null;
      const targetRowId = firstWithBaseline?.targetRowIds[0] ?? null;
      const eventRow =
        (baselineRowId !== null ? rowById.get(baselineRowId) : undefined) ??
        (targetRowId !== null ? rowById.get(targetRowId) : undefined);

      const explicitEventTimeS = results.find((r) => finite(r.eventTimeS))?.eventTimeS ?? null;
      const eventTimeMin = explicitEventTimeS !== null
        ? explicitEventTimeS / 60
        : eventRow !== undefined && finite(eventRow.elapsedTimeS)
          ? eventRow.elapsedTimeS / 60
          : null;

      const explicitSoc = results.find((r) => finite(r.socPrePulsePct))?.socPrePulsePct ?? null;
      const socPrePulsePct = explicitSoc !== null
        ? explicitSoc
        : baselineRowId !== null
          ? socByRowId.get(baselineRowId) ?? null
          : null;

      const ocvBaselineV =
        results.find((r) => finite(r.ocvBaselineV))?.ocvBaselineV ??
        results.find((r) => finite(r.baselineVoltageV))?.baselineVoltageV ??
        null;
      const temperatureC =
        results.find((r) => finite(r.temperatureC))?.temperatureC ??
        (eventRow !== undefined && finite(eventRow.temperatureC) ? eventRow.temperatureC : null);
      const earlyCutoffTerminated = results.some((r) => r.earlyCutoffTerminated === true);
      const hppcPairId = results.find((r) => r.hppcPairId !== undefined)?.hppcPairId ?? null;
      const protocolKind = inferProtocolKind(input, results);
      const pulsePolarity = inferPulsePolarity(results);

      const event: DcrBatchEventV1 = {
        eventKey: `${identity.datasetId}\u0000${eventId}`,
        eventId,
        dataset: identity,
        state: eventState(points),
        points,
        sourceResultCount: results.length,
        protocolKind,
        ...(pulsePolarity !== undefined ? { pulsePolarity } : {}),
        ocvBaselineV,
        eventTimeMin,
        socPrePulsePct,
        temperatureC,
        earlyCutoffTerminated,
        hppcPairId,
      };
      datasetEvents.push(event);
      events.push(event);
      counts.eventCount += 1;
      for (const point of points) {
        counts.standardPointCount += 1;
        if (point.state === 'usable') counts.usablePointCount += 1;
        if (point.state === 'review') counts.reviewPointCount += 1;
        if (point.state === 'missing') counts.missingPointCount += 1;
        if (point.comparisonResistanceOhm !== null) counts.comparisonPointCount += 1;
        if (point.reportedResistanceOhm !== null) counts.reportedPointCount += 1;
        if (point.scientificResult?.qcStatus === 'rejected') counts.rejectedSciencePointCount += 1;
        if (point.scientificResult?.calculationState === 'not_computable') {
          counts.notComputableSciencePointCount += 1;
        }
        if (point.sourceResultCount === 0) counts.absentStandardPointCount += 1;
        if (point.sourceResultCount > 1) counts.duplicateStandardPointCount += 1;
      }
    }

    if (datasetEvents.length > 0) counts.datasetWithEventsCount += 1;
    datasets.push({
      identity,
      events: datasetEvents,
      sourceResultCount: sourceResults.length,
      includedPulseResultCount: pulseResults.length,
      excludedNonPulseResultCount,
    });
  }

  return {
    datasets,
    events,
    counts,
    insights: makeInsights(counts),
    filterFacets: makeFilterFacets(datasets, events, counts),
  };
}

/** Returns events only; it never changes point values, QC, or applicability. */
export function filterDcrBatchEventsV1(
  model: DcrBatchWorkbenchViewModelV1,
  filter: DcrBatchEventFilterV1 = {},
): DcrBatchEventV1[] {
  const datasetIds = filter.datasetIds === undefined ? null : new Set(filter.datasetIds);
  const sourceFileHashes =
    filter.sourceFileHashes === undefined ? null : new Set(filter.sourceFileHashes);
  const eventStates = filter.eventStates === undefined ? null : new Set(filter.eventStates);
  const pointStates =
    filter.containsPointStates === undefined ? null : new Set(filter.containsPointStates);
  const qcCodes = filter.qcCodes === undefined ? null : new Set(filter.qcCodes);

  return model.events.filter((event) => {
    if (datasetIds !== null && !datasetIds.has(event.dataset.datasetId)) return false;
    if (sourceFileHashes !== null && !sourceFileHashes.has(event.dataset.sourceFileHash)) return false;
    if (eventStates !== null && !eventStates.has(event.state)) return false;
    if (pointStates !== null && !event.points.some((point) => pointStates.has(point.state))) return false;
    if (
      qcCodes !== null &&
      !event.points.some((point) => point.qcCodes.some((code) => qcCodes.has(code)))
    ) {
      return false;
    }
    return true;
  });
}
