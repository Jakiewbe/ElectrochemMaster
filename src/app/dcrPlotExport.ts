import type { CanonicalRowV1 } from '../science/contracts';
import type { DcrBatchEventV1, DcrBatchPointKeyV1 } from '../product/dcr';
import type { ReportRowV1 } from './reportExport';

/** The four comparison times requested for the DCR figure. */
export const DCR_PLOT_TIME_MINUTES_V1 = [50, 150, 250, 350] as const;

export type DcrDirectPlotSourceV1 = {
  sourceId: string;
  fileName: string;
  canonicalRows: readonly CanonicalRowV1[];
  events: readonly DcrBatchEventV1[];
  electrodeAreaCm2?: number | null;
  dcrMetricKey?: DcrBatchPointKeyV1;
  /** Explicit opt-in/out for CFx 50/150/250/350 min legacy x-axis mapping. */
  legacyCfxFixedTimeProtocol?: boolean;
};

export type DcrDirectPlotRowsV1 = {
  timeVoltage: ReportRowV1[];
  timeDcr: ReportRowV1[];
};

export type DcrPlotXAxisModeV1 =
  | 'auto'
  | 'legacy_cfx_time'
  | 'actual_time'
  | 'soc'
  | 'ocv'
  | 'pulse_index';

export type DcrPlotYAxisModeV1 = 'ohm' | 'asr_ohm_cm2';

export type DcrTraceExportOptionsV1 = {
  /**
   * When true (default), strips leading open-circuit rest steps before the first
   * active discharge/charge step and shifts t = 0 to that first active sample so
   * pulse timestamps align across cyclers with different initial OCV rest durations
   * (e.g. 90 min LAND CEX vs 120 min Neware NDAX).
   */
  trimInitialRest?: boolean;
  dcrXAxisMode?: DcrPlotXAxisModeV1;
  dcrMetricKey?: DcrBatchPointKeyV1;
  dcrYAxisMode?: DcrPlotYAxisModeV1;
};

export type ResolvedDcrExportPointV1 = {
  x: number | null;
  y: number | null;
  rawOhm: number | null;
  actualTimeMin: number;
  polarity: 'discharge' | 'charge';
};

export type ResolvedDcrSeriesForExportV1 = {
  effectiveXMode: Exclude<DcrPlotXAxisModeV1, 'auto'>;
  yAxisMode: DcrPlotYAxisModeV1;
  xHeaderBase: string;
  yHeaderBase: string;
  xOriginLabel: string;
  yOriginLabel: string;
  hasBidirectional: boolean;
  points: ResolvedDcrExportPointV1[];
};

export type PreparedDcrTraceV1 = {
  rows: CanonicalRowV1[];
  originTimeS: number;
  initialRestDurationMin: number;
  trimmedInitialRest: boolean;
  totalDurationMin: number;
};

export type DcrOverviewPointV1 = {
  row: CanonicalRowV1;
  timeMinutes: number;
  voltageV: number;
};

type WidePairV1 = {
  xHeader: string;
  yHeader: string;
  xValues: Array<number | null>;
  yValues: Array<number | null>;
};

function uniqueSamplePrefix(
  fileName: string,
  sourceId: string,
  seen: Map<string, number>,
): string {
  const base = fileName.trim() || sourceId.trim() || 'sample';
  const count = (seen.get(base) ?? 0) + 1;
  seen.set(base, count);
  return count === 1 ? base : `${base} [${count}]`;
}

function wideRows(pairs: readonly WidePairV1[]): ReportRowV1[] {
  const rowCount = pairs.reduce(
    (maximum, pair) => Math.max(maximum, pair.xValues.length, pair.yValues.length),
    0,
  );
  return Array.from({ length: rowCount }, (_, rowIndex) => {
    const row: ReportRowV1 = {};
    for (const pair of pairs) {
      row[pair.xHeader] = pair.xValues[rowIndex] ?? null;
      row[pair.yHeader] = pair.yValues[rowIndex] ?? null;
    }
    return row;
  });
}

function orderedVoltageRows(rows: readonly CanonicalRowV1[]): CanonicalRowV1[] {
  return rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => Number.isFinite(row.elapsedTimeS) && Number.isFinite(row.voltageV))
    .sort((left, right) => left.row.elapsedTimeS - right.row.elapsedTimeS || left.index - right.index)
    .map(({ row }) => row);
}

function extractDcrPulseStepId(eventId: string): string | null {
  const marker = ':dcr:';
  const idx = eventId.lastIndexOf(marker);
  return idx >= 0 && idx + marker.length < eventId.length
    ? eventId.slice(idx + marker.length)
    : null;
}

/**
 * Prepares ordered DCR trace rows and optionally removes the leading open-circuit
 * rest step so t = 0 starts at the first active discharge/charge step.
 * If all rows are rest (e.g. minimal synthetic fixtures), all rows are preserved.
 */
export function prepareDcrTraceRowsV1(
  rows: readonly CanonicalRowV1[],
  options: DcrTraceExportOptionsV1 = {},
): PreparedDcrTraceV1 {
  const ordered = orderedVoltageRows(rows);
  if (ordered.length === 0) {
    return {
      rows: [],
      originTimeS: 0,
      initialRestDurationMin: 0,
      trimmedInitialRest: false,
      totalDurationMin: 0,
    };
  }

  const trimInitialRest = options.trimInitialRest ?? true;
  const firstActiveIndex = ordered.findIndex((row) => row.canonicalStepType !== 'rest');
  const hasLeadingRest = firstActiveIndex > 0;
  const initialRestDurationMin = hasLeadingRest
    ? Math.max(0, (ordered[firstActiveIndex].elapsedTimeS - ordered[0].elapsedTimeS) / 60)
    : 0;

  const retainedRows = trimInitialRest && hasLeadingRest
    ? ordered.slice(firstActiveIndex)
    : ordered;
  const originTimeS = retainedRows[0]?.elapsedTimeS ?? 0;
  const lastTimeS = retainedRows[retainedRows.length - 1]?.elapsedTimeS ?? originTimeS;
  const totalDurationMin = Math.max(0, (lastTimeS - originTimeS) / 60);

  return {
    rows: retainedRows,
    originTimeS,
    initialRestDurationMin,
    trimmedInitialRest: Boolean(trimInitialRest && hasLeadingRest),
    totalDurationMin,
  };
}

/**
 * Computes the end time (in minutes relative to `prepared.originTimeS`) that cleanly
 * frames all DCR two-current pulse cycles plus the post-pulse relaxation rest before
 * the multi-hour terminal constant-current discharge tail.
 */
export function resolveDcrPulseZoomWindowMinV1(
  prepared: PreparedDcrTraceV1,
  events: readonly DcrBatchEventV1[],
): number {
  const rows = prepared.rows;
  if (rows.length === 0) return 0;

  const totalMin = prepared.totalDurationMin;
  const pulseStepIds = new Set(
    events
      .map((ev) => extractDcrPulseStepId(ev.eventId))
      .filter((stepId): stepId is string => stepId !== null),
  );

  let lastPulseRowIdx = -1;
  if (pulseStepIds.size > 0) {
    for (let i = 0; i < rows.length; i += 1) {
      if (pulseStepIds.has(rows[i].analysisStepId)) {
        lastPulseRowIdx = i;
      }
    }
  }

  if (lastPulseRowIdx >= 0) {
    const lastPulseMin = (rows[lastPulseRowIdx].elapsedTimeS - prepared.originTimeS) / 60;
    let endIdx = lastPulseRowIdx;
    const nextRow = rows[lastPulseRowIdx + 1];
    if (nextRow && nextRow.canonicalStepType === 'rest') {
      const restStepId = nextRow.analysisStepId;
      while (
        endIdx + 1 < rows.length &&
        rows[endIdx + 1].analysisStepId === restStepId &&
        (rows[endIdx + 1].elapsedTimeS - prepared.originTimeS) / 60 <= lastPulseMin + 90
      ) {
        endIdx += 1;
      }
    }
    const phaseEndMin = (rows[endIdx].elapsedTimeS - prepared.originTimeS) / 60;
    return Math.min(totalMin, phaseEndMin + 12);
  }

  const fallbackCap = prepared.trimmedInitialRest ? 400 : 500;
  return totalMin > fallbackCap * 1.15 ? fallbackCap : totalMin;
}

function decimateExtremaSlice(
  rows: readonly CanonicalRowV1[],
  originTimeS: number,
  maxPoints: number,
): DcrOverviewPointV1[] {
  if (rows.length === 0) return [];
  if (rows.length <= maxPoints) {
    return rows.map((row) => ({
      row,
      timeMinutes: (row.elapsedTimeS - originTimeS) / 60,
      voltageV: row.voltageV,
    }));
  }

  const bucketCount = Math.max(1, Math.floor(maxPoints / 4));
  const bucketSize = Math.max(1, Math.ceil(rows.length / bucketCount));
  const picked: DcrOverviewPointV1[] = [];
  let lastPushed: CanonicalRowV1 | null = null;

  for (let start = 0; start < rows.length; start += bucketSize) {
    const end = Math.min(rows.length, start + bucketSize);
    let minVIdx = start;
    let maxVIdx = start;
    let minIIdx = start;
    let maxIIdx = start;
    for (let i = start + 1; i < end; i += 1) {
      if (rows[i].voltageV < rows[minVIdx].voltageV) minVIdx = i;
      if (rows[i].voltageV > rows[maxVIdx].voltageV) maxVIdx = i;
      if (rows[i].currentA < rows[minIIdx].currentA) minIIdx = i;
      if (rows[i].currentA > rows[maxIIdx].currentA) maxIIdx = i;
    }
    const indices = [...new Set([start, minVIdx, maxVIdx, minIIdx, maxIIdx, end - 1])].sort((a, b) => a - b);
    for (const idx of indices) {
      const candidate = rows[idx];
      if (candidate === lastPushed) continue;
      lastPushed = candidate;
      picked.push({
        row: candidate,
        timeMinutes: (candidate.elapsedTimeS - originTimeS) / 60,
        voltageV: candidate.voltageV,
      });
    }
  }
  return picked;
}

/**
 * Extrema- and pulse-preserving DCR trace sampler for multi-file interactive comparison.
 * Allocates dedicated point budget to the pulse window `[0, pulseZoomEndMin]` even in
 * `full` mode so 30-second high-current voltage drops remain razor-sharp on multi-day traces.
 */
export function downsampleDcrOverviewPointsV1(
  prepared: PreparedDcrTraceV1,
  pulseZoomEndMin: number,
  options: { windowMode?: 'full' | 'pulse_zoom'; maxPoints?: number } = {},
): DcrOverviewPointV1[] {
  const windowMode = options.windowMode ?? 'full';
  const maxPoints = options.maxPoints ?? 1800;
  if (prepared.rows.length === 0) return [];

  const cutoffTimeS = prepared.originTimeS + Math.max(0, pulseZoomEndMin) * 60;
  if (windowMode === 'pulse_zoom') {
    const zoomRows = prepared.rows.filter((row) => row.elapsedTimeS <= cutoffTimeS + 1e-6);
    return decimateExtremaSlice(zoomRows.length > 0 ? zoomRows : prepared.rows, prepared.originTimeS, maxPoints);
  }

  let splitIdx = prepared.rows.findIndex((row) => row.elapsedTimeS > cutoffTimeS);
  if (splitIdx <= 0 || splitIdx >= prepared.rows.length) {
    return decimateExtremaSlice(prepared.rows, prepared.originTimeS, maxPoints);
  }

  const headRows = prepared.rows.slice(0, splitIdx);
  const tailRows = prepared.rows.slice(splitIdx);
  const headBudget = Math.max(400, Math.round(maxPoints * 0.62));
  const tailBudget = Math.max(300, maxPoints - headBudget);
  return [
    ...decimateExtremaSlice(headRows, prepared.originTimeS, headBudget),
    ...decimateExtremaSlice(tailRows, prepared.originTimeS, tailBudget),
  ];
}

function resolveDcrEventPolarity(event: DcrBatchEventV1): 'discharge' | 'charge' {
  if (event.pulsePolarity === 'charge' || event.pulsePolarity === 'discharge') {
    return event.pulsePolarity;
  }
  for (const pt of event.points) {
    const dI = pt.scientificResult?.deltaCurrentA;
    if (dI !== null && dI !== undefined && Number.isFinite(dI) && dI !== 0) {
      return dI > 0 ? 'charge' : 'discharge';
    }
  }
  return 'discharge';
}

function selectDcrPointResistanceOhm(
  event: DcrBatchEventV1,
  explicitKey?: DcrBatchPointKeyV1,
): number | null {
  if (explicitKey !== undefined) {
    const match = event.points.find((candidate) => candidate.key === explicitKey);
    const val = match?.reportedResistanceOhm ?? null;
    return val !== null && Number.isFinite(val) ? val : null;
  }
  const terminal = event.points.find((candidate) => candidate.key === 'terminal');
  if (terminal) {
    const val = terminal.reportedResistanceOhm;
    return val !== null && Number.isFinite(val) ? val : null;
  }
  const tenSec = event.points.find(
    (candidate) =>
      candidate.key === '10s' &&
      candidate.reportedResistanceOhm !== null &&
      Number.isFinite(candidate.reportedResistanceOhm),
  );
  if (tenSec) return tenSec.reportedResistanceOhm;
  const firstValid = event.points.find(
    (candidate) =>
      candidate.reportedResistanceOhm !== null &&
      Number.isFinite(candidate.reportedResistanceOhm),
  );
  return firstValid?.reportedResistanceOhm ?? null;
}

const LEGACY_CFX_FILE_NAME_PATTERN =
  /(?:^|[^a-z0-9])(?:cf[x1]|mod[-_]?cf[x1]|fgs)(?:$|[^a-z0-9])|氟化碳/i;

function isLegacyCfxDcrSource(
  source: DcrDirectPlotSourceV1,
  explicitKey?: DcrBatchPointKeyV1,
  trimInitialRest = true,
): boolean {
  if (source.legacyCfxFixedTimeProtocol === false) return false;
  if (source.events.length === 0 || source.events.length > DCR_PLOT_TIME_MINUTES_V1.length) return false;
  if (explicitKey !== undefined && explicitKey !== 'terminal') return false;
  if (source.events.some((ev) => resolveDcrEventPolarity(ev) === 'charge')) return false;

  const isLegacyUnstampedFixture = source.events.every(
    (ev) => ev.protocolKind === undefined && (ev.eventTimeMin === undefined || ev.eventTimeMin === null),
  );
  if (isLegacyUnstampedFixture) {
    return source.events.every((ev) => ev.points.some((p) => p.key === 'terminal'));
  }

  if (!source.events.every((ev) => ev.protocolKind === 'two_current_differential' || (ev.protocolKind === undefined && ev.points.some((p) => p.key === 'terminal')))) {
    return false;
  }

  if (source.legacyCfxFixedTimeProtocol === true) return true;
  if (!LEGACY_CFX_FILE_NAME_PATTERN.test(source.fileName)) return false;

  const prepared = prepareDcrTraceRowsV1(source.canonicalRows, { trimInitialRest });
  const originMin = prepared.rows.length > 0 ? prepared.originTimeS / 60 : 0;
  return source.events.every((ev, idx) => {
    if (ev.eventTimeMin === null || ev.eventTimeMin === undefined || !Number.isFinite(ev.eventTimeMin)) {
      return true;
    }
    const relMin = ev.eventTimeMin - originMin;
    return Math.abs(relMin - DCR_PLOT_TIME_MINUTES_V1[idx]) <= 25;
  });
}

export function resolveBatchDcrEffectiveXModeV1(
  sources: readonly DcrDirectPlotSourceV1[],
  options: DcrTraceExportOptionsV1 = {},
): Exclude<DcrPlotXAxisModeV1, 'auto'> {
  const requested = options.dcrXAxisMode ?? 'auto';
  if (requested !== 'auto') return requested;
  const trimInitialRest = options.trimInitialRest ?? true;
  if (
    sources.length > 0 &&
    sources.every((s) => isLegacyCfxDcrSource(s, options.dcrMetricKey ?? s.dcrMetricKey, trimInitialRest))
  ) {
    return 'legacy_cfx_time';
  }
  const hasAnyHppc = sources.some((s) =>
    s.events.some((ev) => ev.protocolKind === 'hppc_bidirectional'),
  );
  if (
    sources.length > 0 &&
    hasAnyHppc &&
    sources.every((s) => {
      if (s.events.length === 0) return false;
      const socValues = s.events
        .map((ev) => ev.socPrePulsePct)
        .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
      return (
        socValues.length === s.events.length &&
        new Set(socValues.map((v) => Math.round(v * 100))).size >= 2
      );
    })
  ) {
    return 'soc';
  }
  return 'actual_time';
}

function resolveDcrEffectiveXMode(
  source: DcrDirectPlotSourceV1,
  options: DcrTraceExportOptionsV1,
): Exclude<DcrPlotXAxisModeV1, 'auto'> {
  return resolveBatchDcrEffectiveXModeV1([source], options);
}

function dcrXAxisLabels(
  mode: Exclude<DcrPlotXAxisModeV1, 'auto'>,
): { xHeaderBase: string; xOriginLabel: string } {
  switch (mode) {
    case 'legacy_cfx_time':
      return { xHeaderBase: 'Time / min', xOriginLabel: 'Discharge Time (min)' };
    case 'actual_time':
      return { xHeaderBase: 'Time / min', xOriginLabel: 'Time (min)' };
    case 'soc':
      return { xHeaderBase: 'SOC / %', xOriginLabel: 'SOC (%)' };
    case 'ocv':
      return { xHeaderBase: 'OCV / V', xOriginLabel: 'OCV (V)' };
    case 'pulse_index':
      return { xHeaderBase: 'Pulse #', xOriginLabel: 'Pulse #' };
  }
}

export function resolveDcrSeriesForExportV1(
  source: DcrDirectPlotSourceV1,
  prepared: PreparedDcrTraceV1,
  options: DcrTraceExportOptionsV1 = {},
): ResolvedDcrSeriesForExportV1 {
  const effectiveXMode = resolveDcrEffectiveXMode(source, options);
  const yAxisMode = options.dcrYAxisMode ?? 'ohm';
  const explicitKey = options.dcrMetricKey ?? source.dcrMetricKey;
  const { xHeaderBase, xOriginLabel } = dcrXAxisLabels(effectiveXMode);
  const yHeaderBase = yAxisMode === 'asr_ohm_cm2' ? 'ASR / Ω·cm²' : 'DCR / Ω';
  const yOriginLabel = yAxisMode === 'asr_ohm_cm2' ? 'ASR (\\g(W)·cm\\+(2))' : 'DCR (\\g(W))';

  const area = source.electrodeAreaCm2;
  const hasValidArea = area !== null && area !== undefined && Number.isFinite(area) && area > 0;
  const convertY = (rawOhm: number | null): number | null => {
    if (rawOhm === null || !Number.isFinite(rawOhm)) return null;
    if (yAxisMode === 'asr_ohm_cm2') return hasValidArea ? rawOhm * area : null;
    return rawOhm;
  };

  const originMin = prepared.rows.length > 0 ? prepared.originTimeS / 60 : 0;

  if (effectiveXMode === 'legacy_cfx_time') {
    const events = source.events.slice(0, DCR_PLOT_TIME_MINUTES_V1.length);
    const points: ResolvedDcrExportPointV1[] = DCR_PLOT_TIME_MINUTES_V1.map((timeMin, index) => {
      const ev = events[index];
      const rawOhm = ev === undefined ? null : selectDcrPointResistanceOhm(ev, explicitKey);
      const hasEventTime =
        ev?.eventTimeMin !== null &&
        ev?.eventTimeMin !== undefined &&
        Number.isFinite(ev.eventTimeMin);
      return {
        x: timeMin,
        y: convertY(rawOhm),
        rawOhm,
        actualTimeMin: hasEventTime ? (ev!.eventTimeMin as number) - originMin : timeMin,
        polarity: ev ? resolveDcrEventPolarity(ev) : 'discharge',
      };
    });
    return {
      effectiveXMode,
      yAxisMode,
      xHeaderBase,
      yHeaderBase,
      xOriginLabel,
      yOriginLabel,
      hasBidirectional: false,
      points,
    };
  }

  const points: ResolvedDcrExportPointV1[] = source.events.map((ev, index) => {
    const rawOhm = selectDcrPointResistanceOhm(ev, explicitKey);
    const polarity = resolveDcrEventPolarity(ev);
    const hasEventTime =
      ev.eventTimeMin !== null && ev.eventTimeMin !== undefined && Number.isFinite(ev.eventTimeMin);
    const actualTimeMin = hasEventTime ? (ev.eventTimeMin as number) - originMin : index + 1;

    let x: number | null;
    if (effectiveXMode === 'actual_time') {
      x = actualTimeMin;
    } else if (effectiveXMode === 'soc') {
      x =
        ev.socPrePulsePct !== null &&
        ev.socPrePulsePct !== undefined &&
        Number.isFinite(ev.socPrePulsePct)
          ? ev.socPrePulsePct
          : null;
    } else if (effectiveXMode === 'ocv') {
      x =
        ev.ocvBaselineV !== null &&
        ev.ocvBaselineV !== undefined &&
        Number.isFinite(ev.ocvBaselineV)
          ? ev.ocvBaselineV
          : null;
    } else {
      x = index + 1;
    }

    return {
      x,
      y: convertY(rawOhm),
      rawOhm,
      actualTimeMin,
      polarity,
    };
  });

  const hasBidirectional =
    points.some((p) => p.polarity === 'discharge') &&
    points.some((p) => p.polarity === 'charge');

  return {
    effectiveXMode,
    yAxisMode,
    xHeaderBase,
    yHeaderBase,
    xOriginLabel,
    yOriginLabel,
    hasBidirectional,
    points,
  };
}

/**
 * Builds the two DCR datasets used directly by plotting software.
 *
 * Time–voltage preserves exact floating-point minutes (so 5 s sampling and 30 s
 * DCR pulses are never collapsed onto integer minutes) and aligns t = 0 at the
 * first active step by default (`trimInitialRest = true`). Time–DCR uses the
 * fixed 50/150/250/350 min positions for legacy CFx <= 4-pulse runs and exports
 * all events without truncation for single-pulse DCIR, HPPC, or multi-pulse protocols.
 */
export function buildDirectDcrPlotRowsV1(
  sources: readonly DcrDirectPlotSourceV1[],
  options: DcrTraceExportOptionsV1 = {},
): DcrDirectPlotRowsV1 {
  const timeVoltagePairs: WidePairV1[] = [];
  const timeDcrPairs: WidePairV1[] = [];
  const seenSampleNames = new Map<string, number>();
  const trimInitialRest = options.trimInitialRest ?? true;
  const batchXMode = resolveBatchDcrEffectiveXModeV1(sources, options);
  const resolvedOptions: DcrTraceExportOptionsV1 = { ...options, dcrXAxisMode: batchXMode };

  for (const source of sources) {
    const samplePrefix = uniqueSamplePrefix(source.fileName, source.sourceId, seenSampleNames);
    const prepared = prepareDcrTraceRowsV1(source.canonicalRows, { trimInitialRest });
    if (prepared.rows.length > 0) {
      timeVoltagePairs.push({
        xHeader: `${samplePrefix} | Time / min`,
        yHeader: `${samplePrefix} | Voltage / V`,
        xValues: prepared.rows.map((row) => (row.elapsedTimeS - prepared.originTimeS) / 60),
        yValues: prepared.rows.map((row) => row.voltageV),
      });
    }

    const resolved = resolveDcrSeriesForExportV1(source, prepared, resolvedOptions);
    if (resolved.hasBidirectional) {
      const dchgPts = resolved.points.filter((pt) => pt.polarity === 'discharge');
      const chgPts = resolved.points.filter((pt) => pt.polarity === 'charge');
      if (dchgPts.length > 0) {
        timeDcrPairs.push({
          xHeader: `${samplePrefix} (DChg) | ${resolved.xHeaderBase}`,
          yHeader: `${samplePrefix} (DChg) | ${resolved.yHeaderBase}`,
          xValues: dchgPts.map((pt) => pt.x),
          yValues: dchgPts.map((pt) => pt.y),
        });
      }
      if (chgPts.length > 0) {
        timeDcrPairs.push({
          xHeader: `${samplePrefix} (Regen Chg) | ${resolved.xHeaderBase}`,
          yHeader: `${samplePrefix} (Regen Chg) | ${resolved.yHeaderBase}`,
          xValues: chgPts.map((pt) => pt.x),
          yValues: chgPts.map((pt) => pt.y),
        });
      }
    } else {
      timeDcrPairs.push({
        xHeader: `${samplePrefix} | ${resolved.xHeaderBase}`,
        yHeader: `${samplePrefix} | ${resolved.yHeaderBase}`,
        xValues: resolved.points.map((pt) => pt.x),
        yValues: resolved.points.map((pt) => pt.y),
      });
    }
  }

  return {
    timeVoltage: wideRows(timeVoltagePairs),
    timeDcr: wideRows(timeDcrPairs),
  };
}
