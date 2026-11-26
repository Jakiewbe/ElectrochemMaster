import type { CanonicalRowV1 } from '../science/contracts';
import type { DcrBatchEventV1 } from '../product/dcr';
import type { ReportRowV1 } from './reportExport';

/** The four comparison times requested for the DCR figure. */
export const DCR_PLOT_TIME_MINUTES_V1 = [50, 150, 250, 350] as const;

export type DcrDirectPlotSourceV1 = {
  sourceId: string;
  fileName: string;
  canonicalRows: readonly CanonicalRowV1[];
  events: readonly DcrBatchEventV1[];
};

export type DcrDirectPlotRowsV1 = {
  timeVoltage: ReportRowV1[];
  timeDcr: ReportRowV1[];
};

export type DcrTraceExportOptionsV1 = {
  /**
   * When true (default), strips leading open-circuit rest steps before the first
   * active discharge/charge step and shifts t = 0 to that first active sample so
   * pulse timestamps align across cyclers with different initial OCV rest durations
   * (e.g. 90 min LAND CEX vs 120 min Neware NDAX).
   */
  trimInitialRest?: boolean;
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

function terminalDcr(event: DcrBatchEventV1): number | null {
  const point = event.points.find((candidate) => candidate.key === 'terminal');
  return point?.reportedResistanceOhm ?? null;
}

/**
 * Builds the two DCR datasets used directly by plotting software.
 *
 * Time–voltage preserves exact floating-point minutes (so 5 s sampling and 30 s
 * DCR pulses are never collapsed onto integer minutes) and aligns t = 0 at the
 * first active step by default (`trimInitialRest = true`). Time–DCR uses the
 * first four chronological DCR events at the fixed 50/150/250/350 min positions.
 */
export function buildDirectDcrPlotRowsV1(
  sources: readonly DcrDirectPlotSourceV1[],
  options: DcrTraceExportOptionsV1 = {},
): DcrDirectPlotRowsV1 {
  const timeVoltagePairs: WidePairV1[] = [];
  const timeDcrPairs: WidePairV1[] = [];
  const seenSampleNames = new Map<string, number>();
  const trimInitialRest = options.trimInitialRest ?? true;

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

    const events = source.events.slice(0, DCR_PLOT_TIME_MINUTES_V1.length);
    timeDcrPairs.push({
      xHeader: `${samplePrefix} | Time / min`,
      yHeader: `${samplePrefix} | DCR / Ω`,
      xValues: [...DCR_PLOT_TIME_MINUTES_V1],
      yValues: DCR_PLOT_TIME_MINUTES_V1.map((_, index) => {
        const value = events[index] === undefined ? null : terminalDcr(events[index]);
        return value !== null && Number.isFinite(value) ? value : null;
      }),
    });
  }

  return {
    timeVoltage: wideRows(timeVoltagePairs),
    timeDcr: wideRows(timeDcrPairs),
  };
}
