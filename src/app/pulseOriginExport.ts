import type { DcrDirectPlotSourceV1 } from './dcrPlotExport';
import {
  DCR_PLOT_TIME_MINUTES_V1,
  prepareDcrTraceRowsV1,
  resolveDcrPulseZoomWindowMinV1,
} from './dcrPlotExport';
import type { GittDirectPlotSourceV1 } from './gittPlotExport';
import type { OriginStylePreset } from '../eis/bridge';

export type PulseOriginScopeV1 = 'gitt' | 'dcr' | 'project';

export type GittOriginSamplePayloadV1 = {
  label: string;
  file_name: string;
  time_min: number[];
  voltage_v: number[];
  pulse_order: number | null;
  pulse_start_time_min: number | null;
  pulse_delta_es_v: number | null;
  pulse_delta_et_v: number | null;
  pulse_response: {
    pre_rest_time_min: number[];
    pre_rest_voltage_v: number[];
    pulse_time_min: number[];
    pulse_voltage_v: number[];
    post_rest_time_min: number[];
    post_rest_voltage_v: number[];
  };
  tau_sqrt_s: number[];
  tau_voltage_v: number[];
  tau_fit_sqrt_s?: number[];
  tau_fit_voltage_v?: number[];
  tau_fit_slope?: number | null;
  tau_fit_intercept?: number | null;
  tau_fit_r2?: number | null;
  tau_fit_window_label?: string | null;
  tau_fit_is_manual?: boolean;
  /** Formal eligible WH endpoint median voltage (V) — no Common Voltage Window duplicate. */
  median_voltage_v: number[];
  /** Formal eligible WH endpoint D_Li (cm^2 s^-1). */
  d_li_cm2_s: number[];
  /** Polarity tag matching each eligible D_Li point ('charge' | 'discharge'). */
  d_li_polarity?: Array<'charge' | 'discharge'>;
};

export type DcrOriginSamplePayloadV1 = {
  label: string;
  file_name: string;
  time_min: number[];
  voltage_v: number[];
  pulse_zoom_end_min?: number | null;
  dcr_time_min: number[];
  dcr_ohm: number[];
};

export type PulseOriginExportPayloadV1 = {
  scope: PulseOriginScopeV1;
  style_preset: OriginStylePreset;
  reverse_dli_y?: boolean;
  dcr_trim_initial_rest?: boolean;
  gitt_samples: GittOriginSamplePayloadV1[];
  dcr_samples: DcrOriginSamplePayloadV1[];
};

function compareNullableNumber(left: number | null, right: number | null): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
}

function formatWindowBoundS(seconds: number): string {
  if (seconds >= 5 && Math.abs(seconds - Math.round(seconds)) <= 0.15) {
    return `${Math.round(seconds)}`;
  }
  const roundedTenth = Math.round(seconds * 10) / 10;
  return Number.isInteger(roundedTenth) ? `${Math.round(roundedTenth)}` : roundedTenth.toFixed(1);
}

function cleanSampleLabel(fileName: string, sourceId: string, seen: Map<string, number>): string {
  let base = (fileName.trim() || sourceId.trim() || 'sample')
    .replace(/\.(ndax|ndc|cex|xlsx|csv|txt)$/i, '');
  const ipMatch = /_(?:127\.0\.0\.1|192\.168\.|10\.0\.)[-_]/.exec(base);
  if (ipMatch && ipMatch.index > 2) base = base.slice(0, ipMatch.index);
  const count = (seen.get(base) ?? 0) + 1;
  seen.set(base, count);
  return count === 1 ? base : `${base} [${count}]`;
}

/**
 * Builds the structured JSON payload for `origin_bridge/export_pulse_origin.py`.
 *
 * For GITT, only Median Voltage vs formal eligible D_Li is included (Common Voltage Window
 * is intentionally omitted per user requirement). For DCR, full trace + terminal DCR at
 * standard comparison time points are packaged without altering or interpolating scientific values.
 */
export function buildPulseOriginExportPayloadV1(input: {
  scope: PulseOriginScopeV1;
  stylePreset: OriginStylePreset;
  reverseDliY?: boolean;
  dcrTrimInitialRest?: boolean;
  gittSources: readonly GittDirectPlotSourceV1[];
  dcrSources: readonly DcrDirectPlotSourceV1[];
}): PulseOriginExportPayloadV1 {
  const gittSeen = new Map<string, number>();
  const gittSamples: GittOriginSamplePayloadV1[] = input.scope === 'dcr'
    ? []
    : input.gittSources.map((source) => {
      const label = cleanSampleLabel(source.fileName, source.sourceId, gittSeen);
      const orderedTrace = [...source.bundle.fullTraceRows]
        .filter((row) => Number.isFinite(row.timeMinutes) && Number.isFinite(row.voltageV))
        .sort((a, b) => a.timeMinutes - b.timeMinutes);

      const preRest = source.bundle.pulseResponseRows
        .filter((r) => r.segment === 'pre_rest' && Number.isFinite(r.timeMinutes) && Number.isFinite(r.voltageV))
        .sort((a, b) => a.timeMinutes - b.timeMinutes);
      const pulseSeg = source.bundle.pulseResponseRows
        .filter((r) => r.segment === 'pulse' && Number.isFinite(r.timeMinutes) && Number.isFinite(r.voltageV))
        .sort((a, b) => a.timeMinutes - b.timeMinutes);
      const postRest = source.bundle.pulseResponseRows
        .filter((r) => r.segment === 'post_rest' && Number.isFinite(r.timeMinutes) && Number.isFinite(r.voltageV))
        .sort((a, b) => a.timeMinutes - b.timeMinutes);

      const diagnosticPulseId =
        source.bundle.pulseResponseRows[0]?.pulseId ??
        source.bundle.sqrtFitRows[0]?.pulseId ??
        null;
      const diagnosticWhRow = diagnosticPulseId === null
        ? null
        : source.bundle.whVoltageRows.find((r) => r.pulseId === diagnosticPulseId) ?? null;

      const hasAnyPulsePts = preRest.length > 0 || pulseSeg.length > 0 || postRest.length > 0;
      const pulseStartTimeMin = hasAnyPulsePts
        ? (pulseSeg[0]?.timeMinutes ?? preRest.at(-1)?.timeMinutes ?? postRest[0]?.timeMinutes ?? 0)
        : null;

      const orderedTau = [...source.bundle.tauVoltageRows]
        .filter((r) => Number.isFinite(r.sqrtTauSqrtS) && Number.isFinite(r.voltageV))
        .sort((a, b) => a.sqrtTauSqrtS - b.sqrtTauSqrtS);

      const candidateSqrtFitRows = diagnosticPulseId === null
        ? []
        : source.bundle.sqrtFitRows.filter(
          (r) =>
            r.pulseId === diagnosticPulseId &&
            Number.isFinite(r.timeS) &&
            Number.isFinite(r.sqrtTimeSqrtS) &&
            Number.isFinite(r.voltageV),
        );
      let fitRows = candidateSqrtFitRows.filter((r) => r.inAutomaticFitWindow);
      let usedManualFallback = false;
      if (fitRows.length < 2) {
        const manualRows = candidateSqrtFitRows.filter((r) => r.usedByManual);
        if (manualRows.length >= 2) {
          fitRows = manualRows;
          usedManualFallback = true;
        } else {
          const legacyRows = candidateSqrtFitRows.filter((r) => r.usedByLegacyFirst5);
          fitRows = legacyRows.length >= 2
            ? legacyRows
            : candidateSqrtFitRows.filter((r) => r.usedByCfx10s);
        }
      }
      fitRows = [...fitRows].sort((a, b) => a.sqrtTimeSqrtS - b.sqrtTimeSqrtS);

      const fitSlope = fitRows[0]?.fitSlopeVPerSqrtS ?? null;
      const fitIntercept = fitRows[0]?.fitInterceptV ?? null;
      const hasValidTauFit =
        fitRows.length >= 2 &&
        fitSlope !== null &&
        Number.isFinite(fitSlope) &&
        fitIntercept !== null &&
        Number.isFinite(fitIntercept);
      const isManualFit =
        hasValidTauFit &&
        (fitRows[0].fitSelectionSource === 'manual' ||
          (fitRows[0].fitSelectionSource === undefined && usedManualFallback));
      const tauFitPayload: Pick<
        GittOriginSamplePayloadV1,
        | 'tau_fit_sqrt_s'
        | 'tau_fit_voltage_v'
        | 'tau_fit_slope'
        | 'tau_fit_intercept'
        | 'tau_fit_r2'
        | 'tau_fit_window_label'
        | 'tau_fit_is_manual'
      > = hasValidTauFit
        ? {
          tau_fit_sqrt_s: fitRows.map((r) => r.sqrtTimeSqrtS),
          tau_fit_voltage_v: fitRows.map(
            (r) => (r.fitInterceptV as number) + (r.fitSlopeVPerSqrtS as number) * r.sqrtTimeSqrtS,
          ),
          tau_fit_slope: fitSlope,
          tau_fit_intercept: fitIntercept,
          tau_fit_r2:
            fitRows[0].fitRSquared !== null && Number.isFinite(fitRows[0].fitRSquared)
              ? fitRows[0].fitRSquared
              : null,
          tau_fit_window_label: `${formatWindowBoundS(fitRows[0].timeS)}–${formatWindowBoundS(fitRows[fitRows.length - 1].timeS)} s`,
          ...(isManualFit ? { tau_fit_is_manual: true } : {}),
        }
        : {};

      const eligibleMedian = source.bundle.whVoltageRows
        .filter((row) => source.eligibleMedianPulseIds.has(row.pulseId))
        .filter((row) =>
          row.medianVoltageV !== null &&
          Number.isFinite(row.medianVoltageV) &&
          row.whEndpointResultCm2PerS !== null &&
          Number.isFinite(row.whEndpointResultCm2PerS) &&
          row.whEndpointResultCm2PerS > 0,
        )
        .sort((left, right) =>
          compareNullableNumber(left.pulseOrder, right.pulseOrder) || left.pulseId.localeCompare(right.pulseId),
        );

      return {
        label,
        file_name: source.fileName,
        time_min: orderedTrace.map((r) => r.timeMinutes),
        voltage_v: orderedTrace.map((r) => r.voltageV),
        pulse_order: diagnosticWhRow?.pulseOrder ?? source.bundle.pulseResponseRows[0]?.pulseOrder ?? null,
        pulse_start_time_min: pulseStartTimeMin,
        pulse_delta_es_v: diagnosticWhRow?.deltaEsV ?? null,
        pulse_delta_et_v: diagnosticWhRow?.deltaEtV ?? null,
        pulse_response: {
          pre_rest_time_min: preRest.map((r) => r.timeMinutes),
          pre_rest_voltage_v: preRest.map((r) => r.voltageV),
          pulse_time_min: pulseSeg.map((r) => r.timeMinutes),
          pulse_voltage_v: pulseSeg.map((r) => r.voltageV),
          post_rest_time_min: postRest.map((r) => r.timeMinutes),
          post_rest_voltage_v: postRest.map((r) => r.voltageV),
        },
        tau_sqrt_s: orderedTau.map((r) => r.sqrtTauSqrtS),
        tau_voltage_v: orderedTau.map((r) => r.voltageV),
        ...tauFitPayload,
        median_voltage_v: eligibleMedian.map((r) => r.medianVoltageV as number),
        d_li_cm2_s: eligibleMedian.map((r) => r.whEndpointResultCm2PerS as number),
        d_li_polarity: eligibleMedian.map((r) => ((r.deltaEtV ?? -1) > 0 ? 'charge' : 'discharge')),
      };
    });

  const dcrTrimInitialRest = input.dcrTrimInitialRest ?? true;
  const dcrSeen = new Map<string, number>();
  const dcrSamples: DcrOriginSamplePayloadV1[] = input.scope === 'gitt'
    ? []
    : input.dcrSources.map((source) => {
      const label = cleanSampleLabel(source.fileName, source.sourceId, dcrSeen);
      const prepared = prepareDcrTraceRowsV1(source.canonicalRows, {
        trimInitialRest: dcrTrimInitialRest,
      });
      const pulseZoomEndMin = prepared.rows.length > 0
        ? resolveDcrPulseZoomWindowMinV1(prepared, source.events)
        : null;

      const dcrTimes: number[] = [];
      const dcrValues: number[] = [];
      const events = source.events.slice(0, DCR_PLOT_TIME_MINUTES_V1.length);
      DCR_PLOT_TIME_MINUTES_V1.forEach((timeMin, idx) => {
        const ev = events[idx];
        if (!ev) return;
        const point = ev.points.find((p) => p.key === 'terminal') ?? ev.points.find((p) => p.reportedResistanceOhm !== null);
        const val = point?.reportedResistanceOhm ?? null;
        if (val !== null && Number.isFinite(val)) {
          dcrTimes.push(timeMin);
          dcrValues.push(val);
        }
      });

      return {
        label,
        file_name: source.fileName,
        time_min: prepared.rows.map((r) => (r.elapsedTimeS - prepared.originTimeS) / 60),
        voltage_v: prepared.rows.map((r) => r.voltageV),
        ...(pulseZoomEndMin !== null && Number.isFinite(pulseZoomEndMin) && pulseZoomEndMin > 0
          ? { pulse_zoom_end_min: pulseZoomEndMin }
          : {}),
        dcr_time_min: dcrTimes,
        dcr_ohm: dcrValues,
      };
    });

  return {
    scope: input.scope,
    style_preset: input.stylePreset,
    reverse_dli_y: input.reverseDliY ?? true,
    dcr_trim_initial_rest: dcrTrimInitialRest,
    gitt_samples: gittSamples,
    dcr_samples: dcrSamples,
  };
}
