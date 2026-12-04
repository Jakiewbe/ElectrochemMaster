import type {
  DcrDirectPlotSourceV1,
  DcrPlotXAxisModeV1,
  DcrPlotYAxisModeV1,
} from './dcrPlotExport';
import {
  prepareDcrTraceRowsV1,
  resolveBatchDcrEffectiveXModeV1,
  resolveDcrPulseZoomWindowMinV1,
  resolveDcrSeriesForExportV1,
} from './dcrPlotExport';
import type {
  GittDirectPlotSourceV1,
  GittPlotXAxisModeV1,
  GittPlotYMetricModeV1,
} from './gittPlotExport';
import type { OriginStylePreset } from '../platform/originBridge';
import { compareNullableNumber } from './plotExportShared';
import type { DcrBatchPointKeyV1 } from '../product/dcr';
import type { UniversalGittPulseProfileV1 } from '../product/gitt/universalGittProfile';
import { formatDiffusivitySymbol, resolveMobileIon } from '../science/materialPresets';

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
  tau_fit_omitted?: boolean;
  /** Formal eligible WH endpoint median voltage (V; null only on non-voltage X axes when median V is unavailable). */
  median_voltage_v: Array<number | null>;
  /** Formal eligible WH endpoint D_app (cm^2 s^-1). */
  d_li_cm2_s: number[];
  /** Polarity tag matching each eligible D_app point ('charge' | 'discharge'). */
  d_li_polarity?: Array<'charge' | 'discharge'>;
  mobile_ion?: string;
  y_axis_label?: string;
  y_metric_mode?: GittPlotYMetricModeV1;
  y_scale?: 'log10' | 'linear';
  x_axis_mode?: GittPlotXAxisModeV1;
  x_axis_label?: string;
  d_li_x_values?: number[];
  d_li_two_phase_suspected?: boolean[];
};

export type DcrOriginSamplePayloadV1 = {
  label: string;
  file_name: string;
  time_min: number[];
  voltage_v: number[];
  pulse_zoom_end_min?: number | null;
  dcr_time_min: number[];
  dcr_ohm: number[];
  dcr_x_values?: number[];
  dcr_x_label?: string;
  dcr_y_values?: number[];
  dcr_y_label?: string;
  dcr_polarity?: Array<'discharge' | 'charge'>;
};

export type PulseOriginExportPayloadV1 = {
  scope: PulseOriginScopeV1;
  style_preset: OriginStylePreset;
  reverse_dli_y?: boolean;
  dcr_trim_initial_rest?: boolean;
  gitt_samples: GittOriginSamplePayloadV1[];
  dcr_samples: DcrOriginSamplePayloadV1[];
};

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

function resolveGittOriginXLabel(mode: GittPlotXAxisModeV1): string {
  if (mode === 'specific_capacity') return 'Specific Capacity (mAh g\\+(-1))';
  if (mode === 'soc') return 'SOC (%)';
  if (mode === 'progress') return 'Half-Cycle Progress (%)';
  return 'Voltage (V)';
}

function resolveGittOriginXValue(
  row: GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
  pulseProfile: UniversalGittPulseProfileV1 | null,
  mode: GittPlotXAxisModeV1,
): number | null {
  if (mode === 'voltage') {
    const direct =
      row.medianVoltageV !== null && Number.isFinite(row.medianVoltageV)
        ? row.medianVoltageV
        : null;
    if (direct !== null) return direct;
    const fallback = pulseProfile?.medianVoltageV ?? null;
    return fallback !== null && Number.isFinite(fallback) ? fallback : null;
  }
  if (mode === 'specific_capacity') {
    const cap = pulseProfile?.cumulativeSpecificCapacityMahPerG ?? null;
    return cap !== null && Number.isFinite(cap) ? cap : null;
  }
  if (mode === 'soc') {
    const soc = pulseProfile?.socPct ?? null;
    return soc !== null && Number.isFinite(soc) ? soc : null;
  }
  const progress = pulseProfile?.halfCycleProgressPct ?? null;
  return progress !== null && Number.isFinite(progress) ? progress : null;
}

/**
 * Builds the structured JSON payload for `origin_bridge/export_pulse_origin.py`.
 *
 * For GITT, only Median Voltage (or Capacity/SOC/Progress) vs formal eligible D_app
 * (or Polarization Overpotential / Apparent Pulse R) is included
 * (Common Voltage Window is intentionally omitted per user requirement). For DCR, full trace +
 * selected DCR/ASR points are packaged without altering or interpolating scientific values.
 */
export function buildPulseOriginExportPayloadV1(input: {
  scope: PulseOriginScopeV1;
  stylePreset: OriginStylePreset;
  reverseDliY?: boolean;
  dcrTrimInitialRest?: boolean;
  gittXAxisMode?: GittPlotXAxisModeV1;
  gittYMetricMode?: GittPlotYMetricModeV1;
  includeTwoPhasePoints?: boolean;
  includeSphericalFoExceededPoints?: boolean;
  dcrXAxisMode?: DcrPlotXAxisModeV1;
  dcrMetricKey?: DcrBatchPointKeyV1;
  dcrYAxisMode?: DcrPlotYAxisModeV1;
  gittSources: readonly GittDirectPlotSourceV1[];
  dcrSources: readonly DcrDirectPlotSourceV1[];
}): PulseOriginExportPayloadV1 {
  const gittXAxisMode: GittPlotXAxisModeV1 = input.gittXAxisMode ?? 'voltage';
  const gittYMetricMode: GittPlotYMetricModeV1 = input.gittYMetricMode ?? 'd_app';
  const includeTwoPhasePoints = input.includeTwoPhasePoints ?? true;
  const includeSphericalFoExceededPoints = input.includeSphericalFoExceededPoints ?? true;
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
      const hasAdaptiveEarlyMode = candidateSqrtFitRows.some(
        (r) => r.usedByAdaptiveEarly !== undefined,
      );
      if (fitRows.length < 2) {
        const manualRows = candidateSqrtFitRows.filter((r) => r.usedByManual);
        if (manualRows.length >= 2) {
          fitRows = manualRows;
          usedManualFallback = true;
        } else if (hasAdaptiveEarlyMode) {
          // For non-CFx adaptive_early_sqrt_t pulses, an empty automatic fit
          // means the active auxiliary window was infeasible; do not fabricate
          // a legacy_first_5 or cfx_10s fit line in Origin.
          fitRows = [];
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
        | 'tau_fit_omitted'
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
        : diagnosticPulseId !== null || candidateSqrtFitRows.length > 0
          ? { tau_fit_omitted: true }
          : {};

      const pulseProfileById = new Map<string, UniversalGittPulseProfileV1>(
        (source.sequenceProfile?.pulses ?? []).map((pulse) => [pulse.pulseId, pulse]),
      );

      const resolveYValue = (
        row: GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
        pulseProfile: UniversalGittPulseProfileV1 | null,
      ): number | null => {
        if (gittYMetricMode === 'overpotential') {
          const eta = pulseProfile?.polarizationOverpotentialMv ?? null;
          return eta !== null && Number.isFinite(eta) && eta >= 0 ? eta : null;
        }
        if (gittYMetricMode === 'apparent_r') {
          const rApp = pulseProfile?.apparentPulseResistanceOhm ?? null;
          return rApp !== null && Number.isFinite(rApp) && rApp >= 0 ? rApp : null;
        }
        return (
          row.whEndpointResultCm2PerS !== null &&
          Number.isFinite(row.whEndpointResultCm2PerS) &&
          row.whEndpointResultCm2PerS > 0
        )
          ? row.whEndpointResultCm2PerS
          : null;
      };

      const eligibleMedian = source.bundle.whVoltageRows
        .filter((row) => {
          const pulseProfile = pulseProfileById.get(row.pulseId) ?? null;
          const isAllowed =
            gittYMetricMode === 'd_app'
              ? source.eligibleMedianPulseIds.has(row.pulseId)
              : pulseProfile?.overpotentialEligible !== undefined
                ? pulseProfile.overpotentialEligible
                : source.eligibleMedianPulseIds.has(row.pulseId);
          if (!isAllowed) return false;

          if (resolveYValue(row, pulseProfile) === null) return false;

          if (!includeTwoPhasePoints && pulseProfile?.twoPhasePlateauSuspected === true) {
            return false;
          }
          if (
            gittYMetricMode === 'd_app' &&
            !includeSphericalFoExceededPoints &&
            pulseProfile?.sphericalFoBoundaryExceeded === true
          ) {
            return false;
          }
          const xVal = resolveGittOriginXValue(row, pulseProfile, gittXAxisMode);
          if (xVal === null || !Number.isFinite(xVal)) return false;
          return true;
        })
        .sort((left, right) =>
          compareNullableNumber(left.pulseOrder, right.pulseOrder) || left.pulseId.localeCompare(right.pulseId),
        );

      const hasIonContext = source.mobileIon !== undefined || source.sequenceProfile != null;
      const ion = resolveMobileIon({
        mobileIon: source.mobileIon ?? source.sequenceProfile?.mobileIon,
      });
      const yMetricPayload: Partial<GittOriginSamplePayloadV1> =
        gittYMetricMode === 'overpotential'
          ? {
              y_metric_mode: 'overpotential',
              y_scale: 'linear',
              y_axis_label: 'Overpotential \\g(h) (mV)',
            }
          : gittYMetricMode === 'apparent_r'
            ? {
                y_metric_mode: 'apparent_r',
                y_scale: 'linear',
                y_axis_label: 'Apparent Pulse R (\\g(W))',
              }
            : {};
      const originDiffusivitySymbol =
        source.sequenceProfile?.diffusivitySymbolOrigin ?? formatDiffusivitySymbol(ion, 'origin');
      const defaultLiOriginSymbol = formatDiffusivitySymbol('Li+', 'origin');
      const ionPayload: Partial<GittOriginSamplePayloadV1> = hasIonContext
        ? {
          mobile_ion: ion,
          ...(gittYMetricMode === 'd_app' && (ion !== 'Li+' || originDiffusivitySymbol !== defaultLiOriginSymbol)
            ? { y_axis_label: `${originDiffusivitySymbol} (cm\\+(2) s\\+(-1))` }
            : {}),
        }
        : {};

      const xAxisPayload: Partial<GittOriginSamplePayloadV1> = gittXAxisMode !== 'voltage'
        ? {
          x_axis_mode: gittXAxisMode,
          x_axis_label: resolveGittOriginXLabel(gittXAxisMode),
          d_li_x_values: eligibleMedian.map(
            (r) => resolveGittOriginXValue(r, pulseProfileById.get(r.pulseId) ?? null, gittXAxisMode) as number,
          ),
        }
        : {};

      const twoPhasePayload: Partial<GittOriginSamplePayloadV1> = source.sequenceProfile
        ? {
          d_li_two_phase_suspected: eligibleMedian.map(
            (r) => pulseProfileById.get(r.pulseId)?.twoPhasePlateauSuspected ?? false,
          ),
        }
        : {};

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
        ...ionPayload,
        ...yMetricPayload,
        ...xAxisPayload,
        ...twoPhasePayload,
        median_voltage_v: eligibleMedian.map((r) => {
          const direct =
            r.medianVoltageV !== null && Number.isFinite(r.medianVoltageV) ? r.medianVoltageV : null;
          if (direct !== null) return direct;
          const fallback = pulseProfileById.get(r.pulseId)?.medianVoltageV ?? null;
          return fallback !== null && Number.isFinite(fallback) ? fallback : null;
        }),
        d_li_cm2_s: eligibleMedian.map(
          (r) => resolveYValue(r, pulseProfileById.get(r.pulseId) ?? null) as number,
        ),
        d_li_polarity: eligibleMedian.map(
          (r) => pulseProfileById.get(r.pulseId)?.polarity ?? ((r.deltaEtV ?? -1) > 0 ? 'charge' : 'discharge'),
        ),
      };
    });

  const dcrTrimInitialRest = input.dcrTrimInitialRest ?? true;
  const dcrSeen = new Map<string, number>();
  const batchDcrXMode = input.scope === 'gitt'
    ? ('actual_time' as const)
    : resolveBatchDcrEffectiveXModeV1(input.dcrSources, {
        dcrXAxisMode: input.dcrXAxisMode,
        dcrMetricKey: input.dcrMetricKey,
      });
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

      const resolved = resolveDcrSeriesForExportV1(source, prepared, {
        trimInitialRest: dcrTrimInitialRest,
        dcrXAxisMode: batchDcrXMode,
        dcrMetricKey: input.dcrMetricKey,
        dcrYAxisMode: input.dcrYAxisMode,
      });

      const validPoints = resolved.points.filter(
        (pt): pt is {
          x: number;
          y: number;
          rawOhm: number | null;
          actualTimeMin: number;
          polarity: 'discharge' | 'charge';
        } =>
          pt.x !== null &&
          Number.isFinite(pt.x) &&
          pt.y !== null &&
          Number.isFinite(pt.y),
      );

      const isPureLegacy =
        resolved.effectiveXMode === 'legacy_cfx_time' &&
        resolved.yAxisMode === 'ohm' &&
        !resolved.hasBidirectional &&
        input.dcrXAxisMode === undefined &&
        input.dcrMetricKey === undefined &&
        input.dcrYAxisMode === undefined &&
        source.dcrMetricKey === undefined;

      const extendedDcrFields: Partial<DcrOriginSamplePayloadV1> = isPureLegacy
        ? {}
        : {
          dcr_x_values: validPoints.map((pt) => pt.x),
          dcr_x_label: resolved.xOriginLabel,
          dcr_y_values: validPoints.map((pt) => pt.y),
          dcr_y_label: resolved.yOriginLabel,
          dcr_polarity: validPoints.map((pt) => pt.polarity),
        };

      return {
        label,
        file_name: source.fileName,
        time_min: prepared.rows.map((r) => (r.elapsedTimeS - prepared.originTimeS) / 60),
        voltage_v: prepared.rows.map((r) => r.voltageV),
        ...(pulseZoomEndMin !== null && Number.isFinite(pulseZoomEndMin) && pulseZoomEndMin > 0
          ? { pulse_zoom_end_min: pulseZoomEndMin }
          : {}),
        dcr_time_min: validPoints.map((pt) => pt.actualTimeMin),
        dcr_ohm: validPoints.map((pt) =>
          pt.rawOhm !== null && Number.isFinite(pt.rawOhm) ? pt.rawOhm : pt.y,
        ),
        ...extendedDcrFields,
      };
    });

  return {
    scope: input.scope,
    style_preset: input.stylePreset,
    reverse_dli_y: input.reverseDliY ?? (gittYMetricMode === 'd_app'),
    dcr_trim_initial_rest: dcrTrimInitialRest,
    gitt_samples: gittSamples,
    dcr_samples: dcrSamples,
  };
}
