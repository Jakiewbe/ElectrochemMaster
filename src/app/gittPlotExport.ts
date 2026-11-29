import type { MobileIonSpeciesV1 } from '../science/contracts';
import { formatDiffusivitySymbol, resolveMobileIon } from '../science/materialPresets';
import type { GittPlotExportBundleV1 } from '../product/gitt/literaturePlotModel';
import type {
  UniversalGittPulseProfileV1,
  UniversalGittSequenceProfileV1,
} from '../product/gitt/universalGittProfile';
import type { ReportRowV1 } from './reportExport';

export type GittDirectPlotSourceV1 = {
  sourceId: string;
  fileName: string;
  bundle: GittPlotExportBundleV1;
  /** Pulse ids that are allowed in the formal median-voltage–D_Li plot. */
  eligibleMedianPulseIds: ReadonlySet<string>;
  mobileIon?: MobileIonSpeciesV1;
  sequenceProfile?: UniversalGittSequenceProfileV1 | null;
};

export type GittPlotXAxisModeV1 = 'voltage' | 'specific_capacity' | 'soc' | 'progress';

export type GittPlotYMetricModeV1 = 'd_app' | 'overpotential' | 'apparent_r';

export type GittPlotExportOptionsV1 = {
  xAxisMode?: GittPlotXAxisModeV1;
  yMetricMode?: GittPlotYMetricModeV1;
  splitBidirectionalBranches?: boolean;
  includeTwoPhasePoints?: boolean;
  includeSphericalFoExceededPoints?: boolean;
};

export type GittDirectPlotRowsV1 = {
  timeVoltage: ReportRowV1[];
  pulseResponse: ReportRowV1[];
  tauVoltage: ReportRowV1[];
  medianDli: ReportRowV1[];
  medianDliCommon: ReportRowV1[];
  commonVoltageWindow: GittCommonVoltageWindowV1;
};

export type GittCommonVoltageWindowV1 = {
  minV: number | null;
  maxV: number | null;
  sampleCount: number;
  status: 'available' | 'no_eligible_data' | 'no_overlap';
};

type WidePairV1 = {
  xHeader: string;
  yHeader: string;
  xValues: Array<number | null>;
  yValues: Array<number | null>;
};

type EligibleMedianEntryV1 = {
  row: GittPlotExportBundleV1['whVoltageRows'][number];
  pulseProfile: UniversalGittPulseProfileV1 | null;
  xValue: number;
  yValue: number;
  polarity: 'charge' | 'discharge';
  halfCycleIndex: number | null;
};

function compareNullableNumber(left: number | null, right: number | null): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
}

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

function resolveGittPointPolarity(
  row: GittPlotExportBundleV1['whVoltageRows'][number],
  pulseProfile: UniversalGittPulseProfileV1 | null,
): 'charge' | 'discharge' {
  if (pulseProfile?.polarity === 'charge' || pulseProfile?.polarity === 'discharge') {
    return pulseProfile.polarity;
  }
  if (row.deltaEtV !== null && row.deltaEtV !== undefined && Number.isFinite(row.deltaEtV) && row.deltaEtV !== 0) {
    return row.deltaEtV > 0 ? 'charge' : 'discharge';
  }
  if (row.deltaEsV !== null && row.deltaEsV !== undefined && Number.isFinite(row.deltaEsV) && row.deltaEsV !== 0) {
    return row.deltaEsV > 0 ? 'charge' : 'discharge';
  }
  return 'discharge';
}

function resolveGittXValue(
  row: GittPlotExportBundleV1['whVoltageRows'][number],
  pulseProfile: UniversalGittPulseProfileV1 | null,
  xAxisMode: GittPlotXAxisModeV1,
): number | null {
  if (xAxisMode === 'voltage') {
    const direct =
      row.medianVoltageV !== null && Number.isFinite(row.medianVoltageV)
        ? row.medianVoltageV
        : null;
    if (direct !== null) return direct;
    const fallback = pulseProfile?.medianVoltageV ?? null;
    return fallback !== null && Number.isFinite(fallback) ? fallback : null;
  }
  if (xAxisMode === 'specific_capacity') {
    const cap = pulseProfile?.cumulativeSpecificCapacityMahPerG ?? null;
    return cap !== null && Number.isFinite(cap) ? cap : null;
  }
  if (xAxisMode === 'soc') {
    const soc = pulseProfile?.socPct ?? null;
    return soc !== null && Number.isFinite(soc) ? soc : null;
  }
  const progress = pulseProfile?.halfCycleProgressPct ?? null;
  return progress !== null && Number.isFinite(progress) ? progress : null;
}

function gittXHeaderBase(xAxisMode: GittPlotXAxisModeV1): string {
  if (xAxisMode === 'specific_capacity') return 'Specific capacity / mAh·g^-1';
  if (xAxisMode === 'soc') return 'SOC / %';
  if (xAxisMode === 'progress') return 'Half-cycle progress / %';
  return 'Median voltage / V';
}

function gittYHeaderBase(
  yMetricMode: GittPlotYMetricModeV1,
  ion: MobileIonSpeciesV1,
  diffusivitySymbolPlain?: string,
): string {
  if (yMetricMode === 'overpotential') return 'Polarization overpotential η / mV';
  if (yMetricMode === 'apparent_r') return 'Apparent pulse R / Ω';
  return `${diffusivitySymbolPlain ?? formatDiffusivitySymbol(ion, 'plain')} / cm²·s^-1`;
}

function eligibleMedianEntries(
  source: GittDirectPlotSourceV1,
  xAxisMode: GittPlotXAxisModeV1,
  yMetricMode: GittPlotYMetricModeV1,
  includeTwoPhasePoints: boolean,
  includeSphericalFoExceededPoints: boolean,
): EligibleMedianEntryV1[] {
  const pulseById = new Map<string, UniversalGittPulseProfileV1>(
    (source.sequenceProfile?.pulses ?? []).map((pulse) => [pulse.pulseId, pulse]),
  );
  const items: EligibleMedianEntryV1[] = [];
  for (const row of source.bundle.whVoltageRows) {
    const pulseProfile = pulseById.get(row.pulseId) ?? null;
    const isPulseAllowed =
      yMetricMode === 'd_app'
        ? source.eligibleMedianPulseIds.has(row.pulseId)
        : pulseProfile?.overpotentialEligible !== undefined
          ? pulseProfile.overpotentialEligible
          : source.eligibleMedianPulseIds.has(row.pulseId);
    if (!isPulseAllowed) continue;

    let yValue: number | null = null;
    if (yMetricMode === 'overpotential') {
      const eta = pulseProfile?.polarizationOverpotentialMv ?? null;
      if (eta !== null && Number.isFinite(eta) && eta >= 0) yValue = eta;
    } else if (yMetricMode === 'apparent_r') {
      const rApp = pulseProfile?.apparentPulseResistanceOhm ?? null;
      if (rApp !== null && Number.isFinite(rApp) && rApp >= 0) yValue = rApp;
    } else if (
      row.whEndpointResultCm2PerS !== null &&
      Number.isFinite(row.whEndpointResultCm2PerS) &&
      row.whEndpointResultCm2PerS > 0
    ) {
      yValue = row.whEndpointResultCm2PerS;
    }
    if (yValue === null) continue;

    if (!includeTwoPhasePoints && pulseProfile?.twoPhasePlateauSuspected === true) {
      continue;
    }
    if (
      yMetricMode === 'd_app' &&
      !includeSphericalFoExceededPoints &&
      pulseProfile?.sphericalFoBoundaryExceeded === true
    ) {
      continue;
    }
    const xValue = resolveGittXValue(row, pulseProfile, xAxisMode);
    if (xValue === null || !Number.isFinite(xValue)) continue;
    items.push({
      row,
      pulseProfile,
      xValue,
      yValue,
      polarity: resolveGittPointPolarity(row, pulseProfile),
      halfCycleIndex: pulseProfile?.halfCycleIndex ?? null,
    });
  }
  return items.sort((left, right) =>
    compareNullableNumber(left.row.pulseOrder, right.row.pulseOrder) ||
    left.row.pulseId.localeCompare(right.row.pulseId),
  );
}

function buildBranchPairValues(
  entries: readonly EligibleMedianEntryV1[],
  breakOnPolarityChange: boolean,
): { xValues: Array<number | null>; yValues: Array<number | null> } {
  const xValues: Array<number | null> = [];
  const yValues: Array<number | null> = [];
  let prevPolarity: 'charge' | 'discharge' | null = null;
  let prevHalfCycle: number | null = null;
  for (const entry of entries) {
    const polarityFlipped =
      breakOnPolarityChange && prevPolarity !== null && entry.polarity !== prevPolarity;
    const halfCycleChanged =
      !breakOnPolarityChange &&
      prevHalfCycle !== null &&
      entry.halfCycleIndex !== null &&
      entry.halfCycleIndex !== prevHalfCycle;
    if (polarityFlipped || halfCycleChanged) {
      xValues.push(null);
      yValues.push(null);
    }
    xValues.push(entry.xValue);
    yValues.push(entry.yValue);
    prevPolarity = entry.polarity;
    if (entry.halfCycleIndex !== null) {
      prevHalfCycle = entry.halfCycleIndex;
    }
  }
  return { xValues, yValues };
}

function appendMedianPairs(
  target: WidePairV1[],
  samplePrefix: string,
  entries: readonly EligibleMedianEntryV1[],
  hasBothPolarities: boolean,
  splitBidirectionalBranches: boolean,
  xHeaderBase: string,
  yHeaderBase: string,
): void {
  if (entries.length === 0) return;
  if (hasBothPolarities && splitBidirectionalBranches) {
    const chargeEntries = entries.filter((entry) => entry.polarity === 'charge');
    const dischargeEntries = entries.filter((entry) => entry.polarity === 'discharge');
    if (chargeEntries.length > 0) {
      const vals = buildBranchPairValues(chargeEntries, false);
      target.push({
        xHeader: `${samplePrefix} (Chg) | ${xHeaderBase}`,
        yHeader: `${samplePrefix} (Chg) | ${yHeaderBase}`,
        ...vals,
      });
    }
    if (dischargeEntries.length > 0) {
      const vals = buildBranchPairValues(dischargeEntries, false);
      target.push({
        xHeader: `${samplePrefix} (DChg) | ${xHeaderBase}`,
        yHeader: `${samplePrefix} (DChg) | ${yHeaderBase}`,
        ...vals,
      });
    }
    return;
  }

  const vals = buildBranchPairValues(entries, hasBothPolarities);
  target.push({
    xHeader: `${samplePrefix} | ${xHeaderBase}`,
    yHeader: `${samplePrefix} | ${yHeaderBase}`,
    ...vals,
  });
}

/**
 * Creates three spreadsheet datasets whose independent curves are adjacent
 * X/Y column pairs. This keeps each sample directly plottable in Excel/Origin
 * without requiring a file/series column. τ pulses use null rows inside the
 * sample pair so a chart does not connect the end of one pulse to the next.
 *
 * Time–voltage uses the complete sample trace. Pulse response uses the
 * complete pre-rest → pulse → post-rest traces, with null rows between
 * pulses. τ–voltage uses the raw points already prepared by the science
 * model, with null rows between pulses.
 * Median-voltage–D_app uses only formal eligible endpoint points.
 */
export function buildDirectGittPlotRowsV1(
  sources: readonly GittDirectPlotSourceV1[],
  options: GittPlotExportOptionsV1 = {},
): GittDirectPlotRowsV1 {
  const xAxisMode = options.xAxisMode ?? 'voltage';
  const yMetricMode = options.yMetricMode ?? 'd_app';
  const splitBidirectionalBranches = options.splitBidirectionalBranches ?? true;
  const includeTwoPhasePoints = options.includeTwoPhasePoints ?? true;
  const includeSphericalFoExceededPoints = options.includeSphericalFoExceededPoints ?? true;
  const xHeaderBase = gittXHeaderBase(xAxisMode);

  const timePairs: WidePairV1[] = [];
  const pulseResponsePairs: WidePairV1[] = [];
  const tauPairs: WidePairV1[] = [];
  const medianPairs: WidePairV1[] = [];
  const commonMedianPairs: WidePairV1[] = [];
  const seenSampleNames = new Map<string, number>();

  const eligibleBySource = sources.map((source) => ({
    source,
    entries: eligibleMedianEntries(
      source,
      xAxisMode,
      yMetricMode,
      includeTwoPhasePoints,
      includeSphericalFoExceededPoints,
    ),
  }));

  const commonVoltageWindow: GittCommonVoltageWindowV1 = (() => {
    if (xAxisMode !== 'voltage') {
      return { minV: null, maxV: null, sampleCount: 0, status: 'no_eligible_data' };
    }
    const sampleRanges = eligibleBySource
      .map(({ entries }) => entries.map((entry) => entry.xValue))
      .filter((values) => values.length > 0)
      .map((values) => ({ minV: Math.min(...values), maxV: Math.max(...values) }));
    const hasSampleWithoutEligibleData = eligibleBySource.some(({ entries }) => entries.length === 0);
    if (sampleRanges.length === 0 || hasSampleWithoutEligibleData) {
      return { minV: null, maxV: null, sampleCount: sampleRanges.length, status: 'no_eligible_data' };
    }
    const minV = Math.max(...sampleRanges.map((range) => range.minV));
    const maxV = Math.min(...sampleRanges.map((range) => range.maxV));
    return minV <= maxV
      ? { minV, maxV, sampleCount: sampleRanges.length, status: 'available' as const }
      : { minV, maxV, sampleCount: sampleRanges.length, status: 'no_overlap' as const };
  })();

  for (const { source, entries } of eligibleBySource) {
    const samplePrefix = uniqueSamplePrefix(source.fileName, source.sourceId, seenSampleNames);
    const ion = resolveMobileIon({
      mobileIon: source.mobileIon ?? source.sequenceProfile?.mobileIon,
    });
    const yHeaderBase = gittYHeaderBase(
      yMetricMode,
      ion,
      source.sequenceProfile?.diffusivitySymbolPlain,
    );

    const orderedTimeRows = [...source.bundle.fullTraceRows]
      .sort((left, right) => left.timeMinutes - right.timeMinutes);
    if (orderedTimeRows.length > 0) {
      timePairs.push({
        xHeader: `${samplePrefix} | Time / min`,
        yHeader: `${samplePrefix} | Voltage / V`,
        xValues: orderedTimeRows.map((row) => row.timeMinutes),
        yValues: orderedTimeRows.map((row) => row.voltageV),
      });
    }

    const responseGroups = new Map<string, typeof source.bundle.pulseResponseRows>();
    for (const row of source.bundle.pulseResponseRows) {
      const group = responseGroups.get(row.pulseId);
      if (group) group.push(row);
      else responseGroups.set(row.pulseId, [row]);
    }
    const orderedResponseGroups = [...responseGroups.entries()].sort(([leftId, leftRows], [rightId, rightRows]) =>
      compareNullableNumber(leftRows[0]?.pulseOrder ?? null, rightRows[0]?.pulseOrder ?? null) ||
      leftId.localeCompare(rightId),
    );
    const responseTimes: Array<number | null> = [];
    const responseVoltages: Array<number | null> = [];
    orderedResponseGroups.forEach(([, rows], groupIndex) => {
      const orderedRows = [...rows].sort((left, right) => left.timeMinutes - right.timeMinutes);
      responseTimes.push(...orderedRows.map((row) => row.timeMinutes));
      responseVoltages.push(...orderedRows.map((row) => row.voltageV));
      if (groupIndex < orderedResponseGroups.length - 1) {
        responseTimes.push(null);
        responseVoltages.push(null);
      }
    });
    if (responseTimes.length > 0) {
      pulseResponsePairs.push({
        xHeader: `${samplePrefix} | Time / min`,
        yHeader: `${samplePrefix} | Voltage / V`,
        xValues: responseTimes,
        yValues: responseVoltages,
      });
    }

    const tauGroups = new Map<string, typeof source.bundle.tauVoltageRows>();
    for (const row of source.bundle.tauVoltageRows) {
      const group = tauGroups.get(row.pulseId);
      if (group) group.push(row);
      else tauGroups.set(row.pulseId, [row]);
    }
    const orderedTauGroups = [...tauGroups.entries()].sort(([leftId, leftRows], [rightId, rightRows]) =>
      compareNullableNumber(leftRows[0]?.pulseOrder ?? null, rightRows[0]?.pulseOrder ?? null) ||
      leftId.localeCompare(rightId),
    );
    const tauTimes: Array<number | null> = [];
    const tauVoltages: Array<number | null> = [];
    orderedTauGroups.forEach(([, rows], groupIndex) => {
      const orderedRows = [...rows].sort((left, right) => left.sqrtTauSqrtS - right.sqrtTauSqrtS);
      tauTimes.push(...orderedRows.map((row) => row.sqrtTauSqrtS));
      tauVoltages.push(...orderedRows.map((row) => row.voltageV));
      if (groupIndex < orderedTauGroups.length - 1) {
        tauTimes.push(null);
        tauVoltages.push(null);
      }
    });
    if (tauTimes.length > 0) {
      tauPairs.push({
        xHeader: `${samplePrefix} | τ¹ᐟ² / s¹ᐟ²`,
        yHeader: `${samplePrefix} | Voltage / V`,
        xValues: tauTimes,
        yValues: tauVoltages,
      });
    }

    const hasBothPolarities =
      entries.some((entry) => entry.polarity === 'charge') &&
      entries.some((entry) => entry.polarity === 'discharge');

    appendMedianPairs(
      medianPairs,
      samplePrefix,
      entries,
      hasBothPolarities,
      splitBidirectionalBranches,
      xHeaderBase,
      yHeaderBase,
    );

    if (commonVoltageWindow.status === 'available') {
      const commonEntries = entries.filter(
        (entry) =>
          entry.xValue >= (commonVoltageWindow.minV as number) &&
          entry.xValue <= (commonVoltageWindow.maxV as number),
      );
      appendMedianPairs(
        commonMedianPairs,
        samplePrefix,
        commonEntries,
        hasBothPolarities,
        splitBidirectionalBranches,
        xHeaderBase,
        yHeaderBase,
      );
    }
  }

  return {
    timeVoltage: wideRows(timePairs),
    pulseResponse: wideRows(pulseResponsePairs),
    tauVoltage: wideRows(tauPairs),
    medianDli: wideRows(medianPairs),
    medianDliCommon: wideRows(commonMedianPairs),
    commonVoltageWindow,
  };
}
