import type { CfxLiterature1200sAnalysisV1 } from '../../app/analyze';
import {
  buildDirectDcrPlotRowsV1,
  type DcrDirectPlotSourceV1,
  type DcrPlotXAxisModeV1,
  type DcrPlotYAxisModeV1,
} from '../../app/dcrPlotExport';
import { buildReleaseExportModel } from '../../app/exportRows';
import {
  buildDirectGittPlotRowsV1,
  type GittDirectPlotSourceV1,
  type GittPlotXAxisModeV1,
} from '../../app/gittPlotExport';
import type { ReportRowV1, ReportSheetInputV1 } from '../../app/reportExport';
import type { BatchAnalysisEntryV1 } from '../../app/useBatchAnalysis';
import type { XlsxSheet } from '../../platform/xlsx';
import type { DcrBatchEventV1, DcrBatchPointKeyV1 } from '../../product/dcr';
import {
  buildGittPlotExportBundleV1,
  isWhVoltageMetricPointEligible,
  rowsThroughCfxMedianVoltageFloor,
  type UniversalGittSequenceProfileV1,
} from '../../product/gitt';
import {
  resolveExportDatasetIdsV1,
  type ExportSelectionModeV1,
} from '../../product/seriesSelection';
import {
  diagnosticPulseIdForProfile,
  diagnosticPulseIdForUniversal,
  type GittAnalyzedProfileEntry,
  type GittYMetricMode,
} from './pulseHelpers';

/**
 * Canonical single-source filter for eligible GITT median-voltage/metric pulses,
 * shared across project XLSX report, single-dataset XLSX export, and Origin .opju export.
 */
export function collectEligibleGittMedianPulseIds(params: {
  sequenceProfile: UniversalGittSequenceProfileV1;
  cfxLit: CfxLiterature1200sAnalysisV1 | null;
  gittResults: NonNullable<BatchAnalysisEntryV1['analysis']>['gittResults'];
  gittYMetricMode: GittYMetricMode;
  hideTwoPhasePlateaus: boolean;
  hideSphericalFoExceeded: boolean;
}): Set<string> {
  const {
    sequenceProfile,
    cfxLit,
    gittResults,
    gittYMetricMode,
    hideTwoPhasePlateaus,
    hideSphericalFoExceeded,
  } = params;
  const resultById = new Map(gittResults.map((result) => [result.pulseId, result]));
  return new Set(
    sequenceProfile.pulses.flatMap((pulse) => {
      const res = resultById.get(pulse.pulseId);
      const baseEligible =
        gittYMetricMode === 'd_app' ? pulse.displayEligible : pulse.overpotentialEligible;
      const eligibleByPlateau = hideTwoPhasePlateaus
        ? baseEligible && !pulse.twoPhasePlateauSuspected
        : baseEligible;
      const eligibleBySphericalFo =
        gittYMetricMode === 'd_app' && hideSphericalFoExceeded
          ? eligibleByPlateau && pulse.sphericalFoBoundaryExceeded !== true
          : eligibleByPlateau;
      if (!eligibleBySphericalFo) return [];
      if (
        gittYMetricMode === 'd_app' &&
        cfxLit !== null &&
        sequenceProfile.isCfxComparative &&
        res !== undefined &&
        !isWhVoltageMetricPointEligible(res)
      ) {
        return [];
      }
      return [pulse.pulseId];
    }),
  );
}

export function buildGittPlotSourceForProfile(params: {
  item: GittAnalyzedProfileEntry;
  selectedDatasetId: string | null;
  selectedGittPulseId: string | null;
  gittYMetricMode: GittYMetricMode;
  hideTwoPhasePlateaus: boolean;
  hideSphericalFoExceeded: boolean;
  includeSqrtFitRows: boolean;
}): GittDirectPlotSourceV1 {
  const {
    item: { entry, sequenceProfile, cfxLit },
    selectedDatasetId,
    selectedGittPulseId,
    gittYMetricMode,
    hideTwoPhasePlateaus,
    hideSphericalFoExceeded,
    includeSqrtFitRows,
  } = params;
  const results = entry.analysis?.gittResults ?? [];
  const diagnosticPulseId = diagnosticPulseIdForUniversal(
    sequenceProfile,
    cfxLit,
    entry.loaded.id === selectedDatasetId ? selectedGittPulseId : null,
  );
  const eligibleMedianPulseIds = collectEligibleGittMedianPulseIds({
    sequenceProfile,
    cfxLit,
    gittResults: results,
    gittYMetricMode,
    hideTwoPhasePlateaus,
    hideSphericalFoExceeded,
  });
  const retainedRows =
    cfxLit !== null && sequenceProfile.isCfxComparative
      ? rowsThroughCfxMedianVoltageFloor(
          entry.loaded.canonical.rows,
          cfxLit.programExecution,
          cfxLit.comparativeProfile,
        )
      : entry.loaded.canonical.rows;
  const pulseOrderById = new Map<string, number>(
    sequenceProfile.pulses.map((pulse) => [pulse.pulseId, pulse.sourceOrder]),
  );
  const fullBundle = buildGittPlotExportBundleV1(retainedRows, results, pulseOrderById);

  if (includeSqrtFitRows) {
    const diagnosticResult =
      diagnosticPulseId === null
        ? null
        : results.find((result) => result.pulseId === diagnosticPulseId) ?? null;
    const diagnosticBundle =
      diagnosticResult === null
        ? null
        : buildGittPlotExportBundleV1(
            entry.loaded.canonical.rows,
            [diagnosticResult],
            pulseOrderById,
          );
    return {
      sourceId: entry.loaded.id,
      fileName: entry.loaded.fileName,
      mobileIon: sequenceProfile.mobileIon,
      sequenceProfile,
      bundle: {
        ...fullBundle,
        pulseResponseRows: diagnosticBundle?.pulseResponseRows ?? [],
        tauVoltageRows: diagnosticBundle?.tauVoltageRows ?? [],
        sqrtFitRows: diagnosticBundle?.sqrtFitRows ?? [],
      },
      eligibleMedianPulseIds,
    };
  }

  return {
    sourceId: entry.loaded.id,
    fileName: entry.loaded.fileName,
    mobileIon: sequenceProfile.mobileIon,
    sequenceProfile,
    // Keep the full trace and all D–V points, but show one diagnostic pulse
    // in the E–t and τ¹ᐟ²–V panels so the x-axis does not repeatedly reset.
    bundle: {
      ...fullBundle,
      pulseResponseRows:
        diagnosticPulseId === null
          ? []
          : fullBundle.pulseResponseRows.filter((row) => row.pulseId === diagnosticPulseId),
      tauVoltageRows:
        diagnosticPulseId === null
          ? []
          : fullBundle.tauVoltageRows.filter((row) => row.pulseId === diagnosticPulseId),
    },
    eligibleMedianPulseIds,
  };
}

export function buildPulseReportData(params: {
  scope: 'dcr' | 'gitt' | 'project';
  exportSelectionMode: ExportSelectionModeV1;
  entries: readonly BatchAnalysisEntryV1[];
  analyzedDcrEntries: readonly BatchAnalysisEntryV1[];
  gittAnalyzedProfiles: readonly GittAnalyzedProfileEntry[];
  gittAvailableIds: readonly string[];
  effectiveGittVisibleIds: ReadonlySet<string>;
  dcrAvailableIds: readonly string[];
  effectiveDcrVisibleIds: ReadonlySet<string>;
  dcrEvents: readonly DcrBatchEventV1[];
  resolveConfirmedDcrAreaCm2: (sourceFileHash: string) => number | null;
  dcrMetric: DcrBatchPointKeyV1;
  dcrTrimInitialRest: boolean;
  dcrXAxisMode: DcrPlotXAxisModeV1;
  dcrYAxisMode: DcrPlotYAxisModeV1;
  gittXAxisMode: GittPlotXAxisModeV1;
  gittYMetricMode: GittYMetricMode;
  hideTwoPhasePlateaus: boolean;
  hideSphericalFoExceeded: boolean;
  selectedDatasetId: string | null;
  selectedGittPulseId: string | null;
}): Omit<ReportSheetInputV1, 'scope'> & { projectOverview: ReportRowV1[] } {
  const {
    scope,
    exportSelectionMode,
    entries,
    analyzedDcrEntries,
    gittAnalyzedProfiles,
    gittAvailableIds,
    effectiveGittVisibleIds,
    dcrAvailableIds,
    effectiveDcrVisibleIds,
    dcrEvents,
    resolveConfirmedDcrAreaCm2,
    dcrMetric,
    dcrTrimInitialRest,
    dcrXAxisMode,
    dcrYAxisMode,
    gittXAxisMode,
    gittYMetricMode,
    hideTwoPhasePlateaus,
    hideSphericalFoExceeded,
    selectedDatasetId,
    selectedGittPulseId,
  } = params;

  const resolved = resolveExportDatasetIdsV1({
    scope,
    exportSelectionMode,
    gittAvailableIds,
    gittVisibleIds: effectiveGittVisibleIds,
    dcrAvailableIds,
    dcrVisibleIds: effectiveDcrVisibleIds,
  });
  const selectedDcrEntries = analyzedDcrEntries.filter((entry) =>
    resolved.dcrIds.has(entry.loaded.id),
  );
  const selectedGittProfiles = gittAnalyzedProfiles.filter(({ entry }) =>
    resolved.gittIds.has(entry.loaded.id),
  );
  const exportedIdSet = new Set<string>([...resolved.dcrIds, ...resolved.gittIds]);
  const analyzedEntries = entries.filter((entry) => entry.analysis !== null);
  const overviewEntries =
    exportSelectionMode === 'selected_curves'
      ? entries.filter((entry) => exportedIdSet.has(entry.loaded.id))
      : entries;

  const projectOverview = overviewEntries.map((entry) => ({
    fileName: entry.loaded.fileName,
    analysisKind: entry.classification.analysisKind,
    rowCount: entry.loaded.canonical.rows.length,
    activeMassMg:
      entry.analysis?.activeMassProvenance?.activeMassG === null ||
      entry.analysis?.activeMassProvenance?.activeMassG === undefined
        ? entry.loaded.canonical.metadata.activeMassMg
        : entry.analysis.activeMassProvenance.activeMassG * 1000,
    activeMassSourceId: entry.analysis?.activeMassProvenance?.sourceId ?? null,
    analysisState: entry.error
      ? 'analysis_error'
      : entry.analysis
        ? 'analyzed'
        : entry.classification.analysisKind === 'gitt' && !entry.recipePlan.readyToAnalyze
          ? 'awaiting_recipe_confirmation'
          : 'not_requested',
    scientificValid: entry.analysis?.counts.valid ?? null,
    scientificReview: entry.analysis?.counts.review ?? null,
    scientificRejected: entry.analysis?.counts.rejected ?? null,
    scientificNotComputable: entry.analysis?.counts.notComputable ?? null,
    sourceFileHash: entry.loaded.canonical.sourceFileHash,
  }));

  const exportedAnalyzedEntries =
    scope === 'project' && exportSelectionMode === 'all_analyzed'
      ? analyzedEntries
      : analyzedEntries.filter((entry) => exportedIdSet.has(entry.loaded.id));

  const releaseByEntry = new Map(
    exportedAnalyzedEntries.map((entry) => [
      entry.loaded.id,
      buildReleaseExportModel({
        loaded: entry.loaded,
        analysis: entry.analysis as NonNullable<typeof entry.analysis>,
        resolvedSettings: entry.resolvedSettings,
        recipePlan: entry.recipePlan,
        exportedAtIso: new Date().toISOString(),
      }),
    ]),
  );

  const dcrResults = selectedDcrEntries.flatMap((entry) =>
    (releaseByEntry.get(entry.loaded.id)?.auditRows ?? []).map((row) => ({
      fileName: entry.loaded.fileName,
      ...row,
    })),
  );

  const dcrPlotRows = buildDirectDcrPlotRowsV1(
    selectedDcrEntries.map((entry) => ({
      sourceId: entry.loaded.id,
      fileName: entry.loaded.fileName,
      canonicalRows: entry.loaded.canonical.rows,
      events: dcrEvents.filter((event) => event.dataset.datasetId === entry.loaded.id),
      electrodeAreaCm2: resolveConfirmedDcrAreaCm2(entry.loaded.canonical.sourceFileHash),
      dcrMetricKey: dcrMetric,
    })),
    {
      trimInitialRest: dcrTrimInitialRest,
      dcrXAxisMode,
      dcrMetricKey: dcrMetric,
      dcrYAxisMode,
    },
  );

  const gittSummary = selectedGittProfiles.flatMap<ReportRowV1>(
    ({ entry, sequenceProfile, cfxLit }) => {
      const resultByPulseId = new Map(
        (entry.analysis?.gittResults ?? []).map((result) => [result.pulseId, result]),
      );
      if (cfxLit !== null) {
        const program = cfxLit.programExecution;
        const profile = cfxLit.comparativeProfile;
        const programEventByPulseId = new Map(
          program.allEvents.map((event) => [event.sourcePulseId, event]),
        );
        const universalByPulseId = new Map(sequenceProfile.pulses.map((p) => [p.pulseId, p]));
        return profile.pulses.map((pulse) => {
          const programEvent = programEventByPulseId.get(pulse.sourcePulseId) ?? null;
          const result = resultByPulseId.get(pulse.sourcePulseId) ?? null;
          const uPulse = universalByPulseId.get(pulse.sourcePulseId) ?? null;
          const regressionWindow = (windowId: string) =>
            (result?.regressionWindows ?? []).find((window) => window.windowId === windowId) ??
            null;
          const legacyWindow = regressionWindow('legacy_first_5');
          const cfx10sWindow = regressionWindow('cfx_10s');
          const cfx425Window = regressionWindow('cfx_4_25s');
          const cfx164Window = regressionWindow('cfx_1_64s');
          const manualWindow = regressionWindow('manual');
          return {
            fileName: entry.loaded.fileName,
            materialName: sequenceProfile.materialDisplayName,
            mobileIon: sequenceProfile.mobileIon,
            polarity: uPulse?.polarity ?? 'discharge',
            'Pulse / #': pulse.sourceOrder,
            'Pulse duration / s': programEvent?.actualPulseDurationS ?? null,
            termination: programEvent?.termination ?? null,
            postRestState: programEvent?.postRestState ?? null,
            'Post-rest duration / s': pulse.polarization.postRestDurationS,
            sequenceClassification: pulse.eventClassification,
            protocolStatus: pulse.protocolStatus,
            comparisonUse: pulse.comparativeUse,
            primaryComparisonEligibility: pulse.primaryComparisonEligibility,
            displayComparisonEligibility: pulse.displayComparisonEligibility,
            'D_app / cm²·s^-1': result?.metricValueCm2PerS ?? null,
            'Audit D_app / cm²·s^-1': pulse.auditDAppCandidateCm2PerS,
            'Specific current / mA·g^-1': pulse.polarization.equivalentSpecificCurrentMahPerG,
            'Regression D_app / cm²·s^-1': result?.regressionCandidateMetricValueCm2PerS ?? null,
            'Legacy first 5 D_app / cm²·s^-1': legacyWindow?.metricValueCm2PerS ?? null,
            'Legacy first 5 R²': legacyWindow?.rSquared ?? null,
            'CFx 10 s D_app / cm²·s^-1': cfx10sWindow?.metricValueCm2PerS ?? null,
            'CFx 10 s slope / V·s^-1/2': cfx10sWindow?.slopeVPerSqrtS ?? null,
            'CFx 10 s intercept / V': cfx10sWindow?.interceptV ?? null,
            'CFx 10 s R²': cfx10sWindow?.rSquared ?? null,
            'CFx 10 s RMSE / V': cfx10sWindow?.rmseV ?? null,
            'CFx 10 s n': cfx10sWindow?.uniqueTimePointCount ?? null,
            'CFx 10 s actual window / s':
              cfx10sWindow === null ||
              cfx10sWindow.actualStartS === null ||
              cfx10sWindow.actualEndS === null
                ? null
                : `${cfx10sWindow.actualStartS}–${cfx10sWindow.actualEndS}`,
            'CFx 10 s sampling coverage': cfx10sWindow?.samplingCoverage ?? null,
            'CFx 10 s linearity': cfx10sWindow?.linearityClass ?? null,
            'Window stability / decade': result?.windowStabilityDecades ?? null,
            'Endpoint–slope divergence / decade': result?.methodDivergenceDecades ?? null,
            'Absolute Endpoint–slope divergence / decade': result?.absMethodDivergenceDecades ?? null,
            'Endpoint start temporal resolution / s':
              result?.endpointStartTemporalResolutionS ?? null,
            'Initial observed voltage drop / V': result?.initialObservedDropV ?? null,
            'CFx 4–25 s D_app / cm²·s^-1': cfx425Window?.metricValueCm2PerS ?? null,
            'CFx 4–25 s slope / V·s^-1/2': cfx425Window?.slopeVPerSqrtS ?? null,
            'CFx 4–25 s R²': cfx425Window?.rSquared ?? null,
            'CFx 4–25 s n': cfx425Window?.uniqueTimePointCount ?? null,
            'CFx 4–25 s actual window / s':
              cfx425Window === null ||
              cfx425Window.actualStartS === null ||
              cfx425Window.actualEndS === null
                ? null
                : `${cfx425Window.actualStartS}–${cfx425Window.actualEndS}`,
            'CFx 4–25 s status': cfx425Window?.status ?? null,
            'CFx 1–64 s D_app / cm²·s^-1': cfx164Window?.metricValueCm2PerS ?? null,
            'CFx 1–64 s slope / V·s^-1/2': cfx164Window?.slopeVPerSqrtS ?? null,
            'CFx 1–64 s R²': cfx164Window?.rSquared ?? null,
            'CFx 1–64 s n': cfx164Window?.uniqueTimePointCount ?? null,
            'CFx 1–64 s actual window / s':
              cfx164Window === null ||
              cfx164Window.actualStartS === null ||
              cfx164Window.actualEndS === null
                ? null
                : `${cfx164Window.actualStartS}–${cfx164Window.actualEndS}`,
            'CFx 1–64 s status': cfx164Window?.status ?? null,
            'Manual D_app / cm²·s^-1': manualWindow?.metricValueCm2PerS ?? null,
            'Manual slope / V·s^-1/2': manualWindow?.slopeVPerSqrtS ?? null,
            'Manual R²': manualWindow?.rSquared ?? null,
            'Manual n': manualWindow?.uniqueTimePointCount ?? null,
            'Manual status': manualWindow?.status ?? null,
            'Regression log10 D range': result?.regressionWindowSensitivity?.log10DRange ?? null,
            'Median voltage / V': result?.medianVoltageV ?? null,
            'Pre-rest robust end / V': result?.preRestEndPotentialV ?? null,
            'Post-rest robust end / V': result?.postRestEndPotentialV ?? null,
            'Pulse t=0 loaded voltage / V': result?.pulseT0VoltageV ?? null,
            'Pulse t=0 loaded current / A': result?.pulseT0CurrentA ?? null,
            'Endpoint start time / s': result?.endpointStartTimeS ?? null,
            'First positive pulse time / s': result?.firstPositivePulseTimeS ?? null,
            'First positive pulse voltage / V': result?.firstPositivePulseVoltageV ?? null,
            'Pulse end voltage / V': result?.pulseEndVoltageV ?? null,
            'ΔEt / V': result?.deltaEtV ?? null,
            'ΔEs / V': result?.deltaEsV ?? null,
            'Raw pre-rest last / V': result?.preRestLastRawVoltageV ?? null,
            'Raw post-rest last / V': result?.postRestLastRawVoltageV ?? null,
            'Raw ΔEs / V': result?.deltaEsRawV ?? null,
            'Onset observed drop / V': result?.onsetObservedDropV ?? null,
            'Early polarization drop / V': result?.earlyPolarizationDropV ?? null,
            'Pre-rest-to-first-positive drop / V': result?.preRestToFirstPositiveDropV ?? null,
            'Legacy first-positive ΔEt / V': result?.legacyFirstPositiveDeltaEtV ?? null,
            'Legacy first-positive Endpoint D_app / cm²·s^-1':
              result?.legacyFirstPositiveEndpointMetricValueCm2PerS ?? null,
            'Endpoint D ratio new/legacy': result?.endpointDRatioVsLegacy ?? null,
            'Fit slope / V·s^-1/2': result?.fitDiagnostics.slopeVPerSqrtS ?? null,
            'Fit intercept / V': result?.fitDiagnostics.interceptV ?? null,
            'Fit R²': result?.fitDiagnostics.rSquared ?? null,
            'Pulse-end polarization / V': pulse.polarization.absolutePulseEndPolarizationV,
            'Rest-end shift / V': pulse.polarization.restEndPotentialShiftV,
            'Pulse capacity fraction': pulse.polarization.pulseCapacityFraction,
            'Equivalent specific current / mA·g^-1':
              pulse.polarization.equivalentSpecificCurrentMahPerG,
            protocolCutoffState: programEvent?.isPostProtocolCutoff
              ? 'post_protocol_cutoff'
              : programEvent?.termination === 'stop_voltage_terminated'
                ? 'first_protocol_cutoff_event'
                : 'before_first_protocol_cutoff',
            genericCalculationState: pulse.sourceGenericState.calculationState,
            genericQcStatus: pulse.sourceGenericState.qcStatus,
            genericQcCodes: pulse.sourceGenericState.qcCodes.join(' | '),
            primaryEndpointQcStatus: pulse.sourceGenericState.primaryEndpointQcStatus,
            primaryEndpointQcReasons: JSON.stringify(
              pulse.sourceGenericState.primaryEndpointQcReasons,
            ),
            cfx10SlopeQcStatus: pulse.sourceGenericState.cfx10SlopeQcStatus,
            cfx10SlopeQcReasons: JSON.stringify(pulse.sourceGenericState.cfx10SlopeQcReasons),
            modelWarnings: pulse.modelWarnings.map((warning) => warning.code).join(' | '),
          };
        });
      }

      return sequenceProfile.pulses.map((pulse) => {
        const result = resultByPulseId.get(pulse.pulseId) ?? null;
        return {
          fileName: entry.loaded.fileName,
          materialName: sequenceProfile.materialDisplayName,
          mobileIon: sequenceProfile.mobileIon,
          cellConfiguration: sequenceProfile.cellConfiguration,
          diffusionGeometryMode: sequenceProfile.diffusionGeometryMode,
          polarity: pulse.polarity,
          branchId: pulse.branchId,
          'Pulse / #': pulse.sourceOrder,
          'Pulse duration / s': pulse.pulseDurationS,
          'Post-rest duration / s': pulse.postRestDurationS,
          termination: pulse.termination,
          postRestState: pulse.postRestState,
          protocolStatus: pulse.protocolStatus,
          twoPhasePlateauSuspected: pulse.twoPhasePlateauSuspected,
          [`${sequenceProfile.diffusivitySymbolPlain} / cm²·s^-1`]: pulse.dAppCm2PerS,
          'Median voltage / V': pulse.medianVoltageV,
          'Cumulative specific capacity / mAh·g^-1': pulse.cumulativeSpecificCapacityMahPerG,
          'SOC / %': pulse.socPct,
          'Half-cycle progress / %': pulse.halfCycleProgressPct,
          'iR drop / mV': pulse.irDropMv,
          'Polarization overpotential η / mV': pulse.polarizationOverpotentialMv,
          'Apparent pulse R / Ω': pulse.apparentPulseResistanceOhm,
          'ΔEt / V': pulse.deltaEtV,
          'ΔEs / V': pulse.deltaEsV,
          'Fit R²': pulse.rSquared,
          warnings: pulse.warnings.join(' | '),
          genericQcStatus: result?.qcStatus ?? null,
        };
      });
    },
  );

  const gittSummaryByFile = selectedGittProfiles.map<ReportRowV1>(
    ({ entry, sequenceProfile, cfxLit }) => {
      if (cfxLit !== null) {
        const { programExecution: program, comparativeProfile: profile } = cfxLit;
        return {
          fileName: entry.loaded.fileName,
          programProfileId: program.profile.profileId,
          programRecognized: program.programRecognized,
          timeLimitReachedCount: program.summary.timeLimitReachedCount,
          stopVoltageTerminatedCount: program.summary.stopVoltageTerminatedCount,
          retainedPulseCount: program.summary.retainedPulseCount,
          excludedAfterFirstCutoffCount: program.summary.excludedAfterFirstCutoffCount,
          postProtocolCutoffEventCount: program.summary.postProtocolCutoffEventCount,
          firstCutoffSourcePulseId: program.summary.firstCutoffSourcePulseId,
          mainComparativeSequenceCount: program.summary.mainComparativeSequenceCount,
          fileEndTruncatedRestCount: program.summary.fileEndTruncatedRestCount,
          medianDAppCandidateCm2PerS: profile.summary.medianDAppCandidateCm2PerS,
          medianAbsolutePulseEndPolarizationV: profile.summary.medianAbsolutePulseEndPolarizationV,
          genericSmallPerturbationExceededCount:
            profile.summary.genericSmallPerturbationExceededCount,
          primaryComparisonIncludedCount: profile.summary.primaryComparisonIncludedCount,
          primaryComparisonIncludedWithWarningsCount:
            profile.summary.primaryComparisonIncludedWithWarningsCount,
          primaryComparisonExcludedCount: profile.summary.primaryComparisonExcludedCount,
          displayComparisonIncludedCount: profile.summary.displayComparisonIncludedCount,
          displayComparisonExcludedCount: profile.summary.displayComparisonExcludedCount,
          comparisonTargetMedianExcludedCount: profile.summary.comparisonTargetMedianExcludedCount,
          comparabilityGroupingKey: profile.comparabilityGroupingKey,
          comparabilityBoundary: profile.comparabilityBoundary,
        };
      }
      return {
        fileName: entry.loaded.fileName,
        materialName: sequenceProfile.materialDisplayName,
        mobileIon: sequenceProfile.mobileIon,
        cellConfiguration: sequenceProfile.cellConfiguration,
        diffusionGeometryMode: sequenceProfile.diffusionGeometryMode,
        totalPulseCount: sequenceProfile.summary.totalPulseCount,
        displayEligibleCount: sequenceProfile.summary.displayEligibleCount,
        twoPhaseSuspectedCount: sequenceProfile.summary.twoPhaseSuspectedCount,
        stopVoltageTerminatedCount: sequenceProfile.summary.stopVoltageTerminatedCount,
        postRestAbsentOrTruncatedCount: sequenceProfile.summary.postRestAbsentOrTruncatedCount,
        medianDAppCm2PerS: sequenceProfile.summary.medianDAppCm2PerS,
        medianPolarizationOverpotentialMv: sequenceProfile.summary.medianPolarizationOverpotentialMv,
        medianApparentPulseResistanceOhm: sequenceProfile.summary.medianApparentPulseResistanceOhm,
      };
    },
  );

  const plotBundles = selectedGittProfiles.map((item) =>
    buildGittPlotSourceForProfile({
      item,
      selectedDatasetId,
      selectedGittPulseId,
      gittYMetricMode,
      hideTwoPhasePlateaus,
      hideSphericalFoExceeded,
      includeSqrtFitRows: false,
    }),
  );

  const directGittPlotRows = buildDirectGittPlotRowsV1(plotBundles, {
    xAxisMode: gittXAxisMode,
    yMetricMode: gittYMetricMode,
    includeTwoPhasePoints: !hideTwoPhasePlateaus,
    includeSphericalFoExceededPoints: !hideSphericalFoExceeded,
  });

  const firstSelectedGittSeq = selectedGittProfiles[0]?.sequenceProfile ?? null;
  const gittDiffusivitySheetColumns = firstSelectedGittSeq
    ? [
        gittXAxisMode === 'specific_capacity'
          ? 'Specific capacity / mAh·g^-1'
          : gittXAxisMode === 'soc'
            ? 'SOC / %'
            : gittXAxisMode === 'progress'
              ? 'Half-cycle progress / %'
              : 'Median voltage / V',
        gittYMetricMode === 'overpotential'
          ? 'Polarization overpotential η / mV'
          : gittYMetricMode === 'apparent_r'
            ? 'Apparent pulse R / Ω'
            : `${firstSelectedGittSeq.diffusivitySymbolPlain} / cm²·s^-1`,
      ]
    : undefined;
  const dcrSheetColumns =
    dcrYAxisMode === 'asr_ohm_cm2' ? ['Time / min', 'ASR / Ω·cm²'] : undefined;

  const cfxProfile = exportedAnalyzedEntries
    .filter(
      (entry) =>
        entry.analysis?.cfxLiterature1200s !== null &&
        entry.analysis?.cfxLiterature1200s !== undefined,
    )
    .flatMap((entry) =>
      (releaseByEntry.get(entry.loaded.id)?.cfxProfileRows ?? []).map((row) => ({
        fileName: entry.loaded.fileName,
        ...row,
      })),
    );
  const manifest = exportedAnalyzedEntries.flatMap((entry) =>
    (releaseByEntry.get(entry.loaded.id)?.manifestRows ?? []).map((row) => ({
      fileName: entry.loaded.fileName,
      key: row.key,
      value: row.value,
    })),
  );

  return {
    projectOverview,
    dcrResults,
    dcrTimeVoltage: dcrPlotRows.timeVoltage,
    dcrTimeDcr: dcrPlotRows.timeDcr,
    gittSummary: [...gittSummaryByFile, ...gittSummary],
    gittTimeVoltage: directGittPlotRows.timeVoltage,
    gittPulseResponse: directGittPlotRows.pulseResponse,
    gittTauVoltage: directGittPlotRows.tauVoltage,
    gittMedianDli: directGittPlotRows.medianDli,
    gittMedianDliCommon: directGittPlotRows.medianDliCommon,
    cfxProfile,
    manifest,
    gittDiffusivitySheetColumns,
    dcrSheetColumns,
  };
}

export function buildSelectedDatasetXlsxSheets(params: {
  selectedEntry: BatchAnalysisEntryV1;
  selectedGittPulseId: string | null;
  gittXAxisMode: GittPlotXAxisModeV1;
  gittYMetricMode: GittYMetricMode;
  hideTwoPhasePlateaus: boolean;
  hideSphericalFoExceeded: boolean;
}): { sheets: XlsxSheet[]; isGittPlotBundle: boolean; auditRowCount: number } {
  const {
    selectedEntry,
    selectedGittPulseId,
    gittXAxisMode,
    gittYMetricMode,
    hideTwoPhasePlateaus,
    hideSphericalFoExceeded,
  } = params;
  const analysis = selectedEntry.analysis;
  if (!analysis) throw new Error('no_exportable_results');

  const release = buildReleaseExportModel({
    loaded: selectedEntry.loaded,
    analysis,
    resolvedSettings: selectedEntry.resolvedSettings,
    recipePlan: selectedEntry.recipePlan,
    exportedAtIso: new Date().toISOString(),
  });
  const rows = release.auditRows;
  if (rows.length === 0) throw new Error('no_exportable_results');

  const selectedSeq = analysis.gittSequenceProfile ?? null;
  const selectedCfxLit = analysis.cfxLiterature1200s ?? null;
  const selectedPulseOrderById = new Map<string, number>(
    selectedSeq
      ? selectedSeq.pulses.map((pulse) => [pulse.pulseId, pulse.sourceOrder])
      : (selectedCfxLit?.comparativeProfile.pulses ?? []).map((pulse) => [
          pulse.sourcePulseId,
          pulse.sourceOrder,
        ]),
  );
  const retainedSelectedRows =
    selectedCfxLit !== null && (selectedSeq?.isCfxComparative ?? true)
      ? rowsThroughCfxMedianVoltageFloor(
          selectedEntry.loaded.canonical.rows,
          selectedCfxLit.programExecution,
          selectedCfxLit.comparativeProfile,
        )
      : selectedEntry.loaded.canonical.rows;
  const fullPlotBundle =
    selectedEntry.classification.analysisKind === 'gitt'
      ? buildGittPlotExportBundleV1(retainedSelectedRows, analysis.gittResults, selectedPulseOrderById)
      : null;

  if (fullPlotBundle === null) {
    return {
      isGittPlotBundle: false,
      auditRowCount: rows.length,
      sheets: [
        { name: 'Calculation results', columns: Object.keys(rows[0]), rows },
        { name: 'Manifest', columns: ['key', 'value'], rows: release.manifestRows },
        ...(release.cfxProfileRows.length > 0
          ? [
              {
                name: 'CFx1200 profile',
                columns: Object.keys(release.cfxProfileRows[0]),
                rows: release.cfxProfileRows,
              },
            ]
          : []),
      ],
    };
  }

  const diagnosticPulseId = selectedSeq
    ? diagnosticPulseIdForUniversal(selectedSeq, selectedCfxLit, selectedGittPulseId)
    : diagnosticPulseIdForProfile(selectedCfxLit?.comparativeProfile, selectedGittPulseId);
  const plotBundle = {
    ...fullPlotBundle,
    pulseResponseRows:
      diagnosticPulseId === null
        ? []
        : fullPlotBundle.pulseResponseRows.filter((row) => row.pulseId === diagnosticPulseId),
    tauVoltageRows:
      diagnosticPulseId === null
        ? []
        : fullPlotBundle.tauVoltageRows.filter((row) => row.pulseId === diagnosticPulseId),
  };
  const selectedEligibleIds = selectedSeq
    ? collectEligibleGittMedianPulseIds({
        sequenceProfile: selectedSeq,
        cfxLit: selectedCfxLit,
        gittResults: analysis.gittResults,
        gittYMetricMode,
        hideTwoPhasePlateaus,
        hideSphericalFoExceeded,
      })
    : new Set(
        analysis.gittResults
          .filter((result) => isWhVoltageMetricPointEligible(result))
          .map((result) => result.pulseId),
      );
  const selectedGittPlotRows = buildDirectGittPlotRowsV1(
    [
      {
        sourceId: selectedEntry.loaded.id,
        fileName: selectedEntry.loaded.fileName,
        bundle: plotBundle,
        eligibleMedianPulseIds: selectedEligibleIds,
        mobileIon: selectedSeq?.mobileIon,
        sequenceProfile: selectedSeq,
      },
    ],
    {
      xAxisMode: gittXAxisMode,
      yMetricMode: gittYMetricMode,
      includeTwoPhasePoints: !hideTwoPhasePlateaus,
      includeSphericalFoExceededPoints: !hideSphericalFoExceeded,
    },
  );
  const selectedXFallback =
    gittXAxisMode === 'specific_capacity'
      ? 'Specific capacity / mAh·g^-1'
      : gittXAxisMode === 'soc'
        ? 'SOC / %'
        : gittXAxisMode === 'progress'
          ? 'Half-cycle progress / %'
          : 'Median voltage / V';
  const selectedYFallback =
    gittYMetricMode === 'overpotential'
      ? 'Polarization overpotential η / mV'
      : gittYMetricMode === 'apparent_r'
        ? 'Apparent pulse R / Ω'
        : `${selectedSeq?.diffusivitySymbolPlain ?? 'D_Li'} / cm²·s^-1`;

  return {
    isGittPlotBundle: true,
    auditRowCount: rows.length,
    sheets: [
      {
        name: 'GITT 时间-电压',
        columns: Object.keys(
          selectedGittPlotRows.timeVoltage[0] ?? { 'Time / min': 0, 'Voltage / V': 0 },
        ),
        rows: selectedGittPlotRows.timeVoltage,
      },
      {
        name: 'GITT 静置-脉冲-静置',
        columns: Object.keys(
          selectedGittPlotRows.pulseResponse[0] ?? { 'Time / min': 0, 'Voltage / V': 0 },
        ),
        rows: selectedGittPlotRows.pulseResponse,
      },
      {
        name: 'GITT τ-电压',
        columns: Object.keys(
          selectedGittPlotRows.tauVoltage[0] ?? { 'τ¹ᐟ² / s¹ᐟ²': 0, 'Voltage / V': 0 },
        ),
        rows: selectedGittPlotRows.tauVoltage,
      },
      {
        name: 'Full_Eligible_Data',
        columns: Object.keys(
          selectedGittPlotRows.medianDli[0] ?? { [selectedXFallback]: 0, [selectedYFallback]: 0 },
        ),
        rows: selectedGittPlotRows.medianDli,
      },
      {
        name: 'Common_Voltage_Range',
        columns: Object.keys(
          selectedGittPlotRows.medianDliCommon[0] ?? {
            [selectedXFallback]: 0,
            [selectedYFallback]: 0,
          },
        ),
        rows: selectedGittPlotRows.medianDliCommon,
      },
    ],
  };
}

export function buildPulseOriginSources(params: {
  analyzedDcrEntries: readonly BatchAnalysisEntryV1[];
  gittAnalyzedProfiles: readonly GittAnalyzedProfileEntry[];
  resolvedDcrIds: ReadonlySet<string>;
  resolvedGittIds: ReadonlySet<string>;
  dcrEvents: readonly DcrBatchEventV1[];
  resolveConfirmedDcrAreaCm2: (sourceFileHash: string) => number | null;
  dcrMetric: DcrBatchPointKeyV1;
  selectedDatasetId: string | null;
  selectedGittPulseId: string | null;
  gittYMetricMode: GittYMetricMode;
  hideTwoPhasePlateaus: boolean;
  hideSphericalFoExceeded: boolean;
}): { dcrSources: DcrDirectPlotSourceV1[]; gittSources: GittDirectPlotSourceV1[] } {
  const {
    analyzedDcrEntries,
    gittAnalyzedProfiles,
    resolvedDcrIds,
    resolvedGittIds,
    dcrEvents,
    resolveConfirmedDcrAreaCm2,
    dcrMetric,
    selectedDatasetId,
    selectedGittPulseId,
    gittYMetricMode,
    hideTwoPhasePlateaus,
    hideSphericalFoExceeded,
  } = params;

  const dcrSources: DcrDirectPlotSourceV1[] = analyzedDcrEntries
    .filter((entry) => resolvedDcrIds.has(entry.loaded.id))
    .map((entry) => ({
      sourceId: entry.loaded.id,
      fileName: entry.loaded.fileName,
      canonicalRows: entry.loaded.canonical.rows,
      events: dcrEvents.filter((event) => event.dataset.datasetId === entry.loaded.id),
      electrodeAreaCm2: resolveConfirmedDcrAreaCm2(entry.loaded.canonical.sourceFileHash),
      dcrMetricKey: dcrMetric,
    }));

  const gittSources: GittDirectPlotSourceV1[] = gittAnalyzedProfiles
    .filter(({ entry }) => resolvedGittIds.has(entry.loaded.id))
    .map((item) =>
      buildGittPlotSourceForProfile({
        item,
        selectedDatasetId,
        selectedGittPulseId,
        gittYMetricMode,
        hideTwoPhasePlateaus,
        hideSphericalFoExceeded,
        includeSqrtFitRows: true,
      }),
    );

  return { dcrSources, gittSources };
}
