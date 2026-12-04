import type {
  AnalysisVersionsV1,
  CanonicalRowV1,
  DcrMetricResultV1,
  DiffusionGeometryModeV1,
  GittPulseInputV1,
  GittResultV1,
  GittRegressionWindowSpecV1,
  MaterialPresetV1,
  MeasurementResolutionSetV1,
  QcStatus,
  SocBasisV1,
} from '../science/contracts';
import { analyzeDcrEventV1 } from '../science/dcr';
import {
  analyzeGittPulse,
  DEFAULT_GITT_REGRESSION_WINDOWS,
} from '../science/gitt';
import {
  aggregatePulseUniqueTicks,
  buildPulseTimeline,
} from '../science/gitt/aggregation';
import { arrayMax } from '../science/math/statistics';
import { resolveEffectiveGittQcPolicyId } from '../science/gitt/policy';
import {
  hashAnalysisConfig,
  hashAnalysisInput,
  hashScientificResult,
} from '../science/hash';
import {
  DCR_ALGORITHM,
  GITT_ALGORITHM,
  GITT_AUXILIARY_FIT,
  GITT_MULTI_CHEM_ALGORITHM,
  createVersionSet,
} from '../science/versions';
import { computeSocTrajectory, type SocTrajectoryResultV1 } from '../science/soc';
import { chooseResolutionEvidence } from '../science/measurementResolution';
import {
  buildNewareDcrEvents,
  buildNewareGittPulses,
  classifyNewareProfile,
  type NewareProfileClassification,
} from '../adapters/neware/events';
import {
  buildNewareCfxGitt1200sProfile,
  NEWARE_CFX_GITT_1200S_PROGRAM_PROFILE_V1,
  type NewareGitt1200sProfileResultV1,
} from '../adapters/neware/gitt1200sProfile';
import type { NewareCanonicalDataset } from '../adapters/contracts';
import {
  deriveAdapterMeasurementResolution,
  resolveStepScopedLandCexCurrentEvidence,
} from '../adapters/resolution';
import {
  analyzeCfxLiterature1200sGittProfile,
  CFX_LITERATURE_GITT_1200S_PROFILE_V1,
  type CfxLiterature1200sGittProfileResultV1,
} from '../product/cfx';
import {
  buildUniversalGittSequenceProfileV1,
  type UniversalGittCellConfigurationV1,
  type UniversalGittSequenceProfileV1,
} from '../product/gitt';
import { APP_VERSION, BUILD_COMMIT } from './buildInfo';

export type WorkbenchSettings = {
  electrodeDiameterCm: number;
  electrodeDiameterStandardUncertaintyCm: number | null;
  activeMassStandardUncertaintyG: number | null;
  currentResolutionA: number | null;
  voltageResolutionV: number | null;
  material: MaterialPresetV1;
  initialSocPct: number | null;
  initialSocSource: SocBasisV1['initialSocSource'];
  datasetStartsAtFreshCell: boolean;
  /**
   * Per-file mass selected by the minimal experiment recipe.  It is optional
   * for legacy projects; when absent Neware SCQ metadata remains the fallback.
   */
  activeMassOverrideG?: number | null;
  activeMassSourceId?: string | null;
  /** Recipe provenance is scientific input, never UI-only display state. */
  recipeVersion?: string | null;
  recipeSourceFileHash?: string | null;
  recipeAnalysisKind?: 'dcr' | 'gitt' | null;
  recipeMaterialProfileId?: string | null;
  recipeGeometryInputMode?: 'diameter' | 'area' | 'spherical_particle' | null;
  recipeElectrodeAreaCm2?: number | null;
  socRequested?: boolean;
  /** Optional multi-chemistry geometry / protocol extensions. */
  diffusionGeometryMode?: DiffusionGeometryModeV1;
  coatedSides?: 1 | 2;
  particleRadiusUm?: number | null;
  particleRadiusSource?: 'preset_example' | 'user_input' | null;
  cellConfiguration?: UniversalGittCellConfigurationV1;
  protocolOverride?: 'auto' | 'gitt' | 'dcr' | 'hppc';
  /** Optional half-cell anode initial lithiation/sodiation degree (%). */
  initialLithiationPct?: number | null;
  /** Optional seconds-based manual regression validation window. */
  regressionManualWindow?: {
    startS: number | null;
    endS: number | null;
  };
};

/** Build provenance retained in manifests but excluded from scientific hashes. */
export type AppBuildMetadata = Pick<AnalysisVersionsV1, 'appVersion' | 'buildCommit'>;

const DEFAULT_APP_BUILD_METADATA: AppBuildMetadata = {
  appVersion: APP_VERSION,
  buildCommit: BUILD_COMMIT,
};

export function buildGittRegressionWindowSpecs(
  settings: Pick<WorkbenchSettings, 'regressionManualWindow'>,
): GittRegressionWindowSpecV1[] {
  const presets: GittRegressionWindowSpecV1[] = [...DEFAULT_GITT_REGRESSION_WINDOWS];
  const manual = settings.regressionManualWindow;
  if (
    manual &&
    manual.startS !== null &&
    manual.endS !== null &&
    Number.isFinite(manual.startS) &&
    Number.isFinite(manual.endS)
  ) {
    presets.push({
      kind: 'fixed_time',
      id: 'manual',
      label: 'Manual window',
      startS: manual.startS,
      endS: manual.endS,
    });
  }
  return presets;
}

export function buildPulseRegressionWindowSpecs(
  settings: Pick<WorkbenchSettings, 'regressionManualWindow' | 'material'>,
  pulseDurationS: number | null,
): GittRegressionWindowSpecV1[] {
  const base = buildGittRegressionWindowSpecs(settings);
  if (
    settings.material.materialFamily === 'cfx_conversion' ||
    pulseDurationS === null ||
    !Number.isFinite(pulseDurationS) ||
    pulseDurationS <= 0
  ) {
    return base;
  }
  const minFloorS = Math.min(5, pulseDurationS);
  const adaptiveEndS = Math.min(64, pulseDurationS, Math.max(minFloorS, 0.25 * pulseDurationS));
  const adaptiveEndLabel = Number(adaptiveEndS.toPrecision(6));
  const adaptiveWindow: GittRegressionWindowSpecV1 = {
    kind: 'fixed_time',
    id: 'adaptive_early_sqrt_t',
    label: `Early √t (0 < t ≤ ${adaptiveEndLabel} s)`,
    startS: 0,
    endS: adaptiveEndS,
    startBoundary: 'exclusive',
  };
  const manualIdx = base.findIndex((spec) => spec.id === 'manual');
  if (manualIdx >= 0) {
    return [...base.slice(0, manualIdx), adaptiveWindow, ...base.slice(manualIdx)];
  }
  return [...base, adaptiveWindow];
}

export type AnalysisCounts = {
  total: number;
  valid: number;
  review: number;
  rejected: number;
  notComputable: number;
};

/**
 * Records the exact active-material mass used by the calculation.  The
 * source is retained independently of the raw Neware metadata so a recipe
 * selection cannot be mistaken for an automatic parser inference.
 */
export type ResolvedActiveMassProvenanceV1 = {
  activeMassG: number | null;
  sourceId: string | null;
  resolution: 'recipe_override' | 'neware_metadata' | 'land_cex_metadata' | 'unavailable';
};

/**
 * CFx's fixed 1200 s program semantics and model-limited comparative profile
 * are part of the analyzed scientific result, rather than a UI-only view.
 */
export type CfxLiterature1200sAnalysisV1 = {
  programExecution: NewareGitt1200sProfileResultV1;
  comparativeProfile: CfxLiterature1200sGittProfileResultV1;
  activeMassProvenance: ResolvedActiveMassProvenanceV1;
  recipe: {
    recipeVersion: string | null;
    materialProfileId: string | null;
    geometryInputMode: 'diameter' | 'area' | 'spherical_particle' | null;
    electrodeAreaCm2: number | null;
  };
};

export type NewareAnalysisBundle = {
  classification: NewareProfileClassification;
  dcrResults: DcrMetricResultV1[];
  gittResults: GittResultV1[];
  cfxLiterature1200s: CfxLiterature1200sAnalysisV1 | null;
  gittSequenceProfile: UniversalGittSequenceProfileV1 | null;
  activeMassProvenance: ResolvedActiveMassProvenanceV1 | null;
  socTrajectory: SocTrajectoryResultV1 | null;
  measurementResolution: MeasurementResolutionSetV1;
  counts: AnalysisCounts;
  configHash: string;
  analysisInputHash: string;
  resultHash: string;
  versions: AnalysisVersionsV1;
};

function hasExtendedGittSettings(settings: WorkbenchSettings): boolean {
  return (
    settings.material.materialFamily !== 'cfx_conversion' ||
    settings.diffusionGeometryMode === 'spherical_particle' ||
    settings.coatedSides === 2 ||
    (settings.particleRadiusUm !== undefined && settings.particleRadiusUm !== null) ||
    (settings.initialLithiationPct !== undefined && settings.initialLithiationPct !== null) ||
    (settings.protocolOverride !== undefined && settings.protocolOverride !== 'auto') ||
    (settings.cellConfiguration !== undefined && settings.cellConfiguration !== 'half_cell')
  );
}

function createWorkbenchConfigSnapshot(
  analysisKind: NewareProfileClassification['analysisKind'],
  settings: WorkbenchSettings,
  measurementResolution: MeasurementResolutionSetV1,
  activeMassProvenance: ResolvedActiveMassProvenanceV1 | null,
) {
  const base = { schema: 'workbench-analysis-config-v4', analysisKind } as const;
  if (analysisKind === 'dcr') {
    return {
      ...base,
      dcr: {
        currentResolution: measurementResolution.currentA,
        voltageResolution: measurementResolution.voltageV,
        ...(settings.protocolOverride !== undefined && settings.protocolOverride !== 'auto'
          ? { protocolOverride: settings.protocolOverride }
          : {}),
      },
    };
  }
  if (analysisKind === 'gitt') {
    const includeExtended = hasExtendedGittSettings(settings);
    return {
      ...base,
      gitt: {
        auxiliaryFitMethod: `${GITT_AUXILIARY_FIT.id}@${GITT_AUXILIARY_FIT.version}`,
        regressionValidationWindows: buildGittRegressionWindowSpecs(settings).map((window) => window.id),
        analysisPreset: settings.material.materialFamily === 'cfx_conversion' ? 'CFx_10s' : 'generic_gitt',
        samplingAssumption: settings.material.materialFamily === 'cfx_conversion'
          ? 'approximately 10 s pulse recording'
          : null,
        regressionRequestedWindow: settings.material.materialFamily === 'cfx_conversion'
          ? '0 < t <= 64 s'
          : null,
        primaryMetric: 'endpoint_WH',
        secondaryMetric: settings.material.materialFamily === 'cfx_conversion'
          ? 'slope_WH_CFx_10s'
          : null,
        regressionManualWindow: settings.regressionManualWindow ?? null,
        electrodeDiameterCm: settings.electrodeDiameterCm,
        electrodeDiameterStandardUncertaintyCm:
          settings.electrodeDiameterStandardUncertaintyCm,
        activeMassStandardUncertaintyG: settings.activeMassStandardUncertaintyG,
        activeMass: activeMassProvenance === null
          ? null
          : {
            valueG: activeMassProvenance.activeMassG,
            sourceId: activeMassProvenance.sourceId,
            resolution: activeMassProvenance.resolution,
          },
        voltageResolution: measurementResolution.voltageV,
        currentResolution: measurementResolution.currentA,
        material: settings.material,
        initialSocPct: settings.initialSocPct,
        initialSocSource: settings.initialSocSource,
        datasetStartsAtFreshCell: settings.datasetStartsAtFreshCell,
        recipe: {
          recipeVersion: settings.recipeVersion ?? null,
          sourceFileHash: settings.recipeSourceFileHash ?? null,
          analysisKind: settings.recipeAnalysisKind ?? null,
          materialProfileId: settings.recipeMaterialProfileId ?? null,
          geometryInputMode: settings.recipeGeometryInputMode ?? null,
          electrodeAreaCm2: settings.recipeElectrodeAreaCm2 ?? null,
          socRequested: settings.socRequested ?? false,
        },
        cfxLiterature1200sProfile:
          settings.material.materialFamily === 'cfx_conversion'
            ? {
              profileId: CFX_LITERATURE_GITT_1200S_PROFILE_V1.profileId,
              profileVersion: CFX_LITERATURE_GITT_1200S_PROFILE_V1.profileVersion,
              newareProgramProfileId: NEWARE_CFX_GITT_1200S_PROGRAM_PROFILE_V1.profileId,
              newareProgramProfileVersion:
                NEWARE_CFX_GITT_1200S_PROGRAM_PROFILE_V1.profileVersion,
            }
            : null,
        ...(includeExtended
          ? {
              diffusionGeometryMode: settings.diffusionGeometryMode ?? 'planar_equivalent',
              coatedSides: settings.coatedSides ?? 1,
              particleRadiusUm: settings.particleRadiusUm ?? null,
              ...(settings.diffusionGeometryMode === 'spherical_particle' &&
              settings.particleRadiusSource !== undefined
                ? { particleRadiusSource: settings.particleRadiusSource }
                : {}),
              ...(settings.initialLithiationPct !== undefined
                ? { initialLithiationPct: settings.initialLithiationPct }
                : {}),
              cellConfiguration: settings.cellConfiguration ?? 'half_cell',
              protocolOverride: settings.protocolOverride ?? 'auto',
            }
          : {}),
      },
    };
  }
  return { ...base, analysis: 'not_requested' as const };
}

function resolveGittActiveMass(
  dataset: NewareCanonicalDataset,
  settings: WorkbenchSettings,
): ResolvedActiveMassProvenanceV1 {
  if (settings.activeMassOverrideG !== null && settings.activeMassOverrideG !== undefined) {
    return {
      activeMassG: settings.activeMassOverrideG,
      sourceId: settings.activeMassSourceId ?? 'recipe_active_mass_override_unattributed',
      resolution: 'recipe_override',
    };
  }

  if (dataset.metadata.activeMassMg !== null) {
    const isLandCex = dataset.metadata.parserProfileId === 'land-cex-binary-v1';
    return {
      activeMassG: dataset.metadata.activeMassMg / 1000,
      sourceId: isLandCex ? 'land_cex_metadata' : 'neware_metadata',
      resolution: isLandCex ? 'land_cex_metadata' : 'neware_metadata',
    };
  }

  return {
    activeMassG: null,
    sourceId: null,
    resolution: 'unavailable',
  };
}

function theoreticalQrefAh(
  activeMassG: number | null,
  material: MaterialPresetV1,
): number {
  if (
    activeMassG === null ||
    !Number.isFinite(activeMassG) ||
    !Number.isFinite(material.theoreticalSpecificCapacityMahPerG) ||
    material.theoreticalSpecificCapacityMahPerG === null
  ) {
    return Number.NaN;
  }
  return (activeMassG * material.theoreticalSpecificCapacityMahPerG) / 1000;
}

/**
 * Fallback pulse extractor used only when `protocolOverride === 'gitt'` forces
 * GITT analysis on a dataset that `classifyNewareProfile` without override
 * would not recognize as GITT.
 */
function buildForcedGittPulsesFallback(
  dataset: NewareCanonicalDataset,
  material: MaterialPresetV1,
  electrodeDiameterCm: number,
  activeMassProvenance: ResolvedActiveMassProvenanceV1 | null,
): GittPulseInputV1[] {
  const steps: CanonicalRowV1[][] = [];
  let current: CanonicalRowV1[] = [];
  let currentId: string | null = null;
  for (const row of dataset.rows) {
    if (currentId !== row.analysisStepId) {
      if (current.length > 0) steps.push(current);
      current = [];
      currentId = row.analysisStepId;
    }
    current.push(row);
  }
  if (current.length > 0) steps.push(current);

  const measurementResolution = deriveAdapterMeasurementResolution(dataset.metadata);
  const activeMassG = activeMassProvenance?.activeMassG ?? Number.NaN;
  const activeMassSourceId = activeMassProvenance?.sourceId ?? null;
  const pulses: GittPulseInputV1[] = [];
  for (let index = 1; index < steps.length - 1; index += 1) {
    const preRestRows = steps[index - 1];
    const pulseRows = steps[index];
    const postRestRows = steps[index + 1];
    const pulseType = pulseRows[0]?.canonicalStepType;
    if (
      preRestRows[0]?.canonicalStepType !== 'rest' ||
      postRestRows[0]?.canonicalStepType !== 'rest' ||
      (pulseType !== 'charge' && pulseType !== 'discharge')
    ) {
      continue;
    }
    const scopedCurrentEvidence =
      resolveStepScopedLandCexCurrentEvidence(dataset, [pulseRows[0]?.analysisStepId]) ??
      measurementResolution.currentA;
    pulses.push({
      pulseId: `${dataset.sourceFileHash}:gitt:${pulseRows[0].analysisStepId}`,
      preRestRows,
      pulseRows,
      postRestRows,
      material,
      config: {
        qcPolicyId: resolveEffectiveGittQcPolicyId({ materialFamily: material.materialFamily }),
        currentResolutionA: scopedCurrentEvidence.value,
        currentResolutionEvidence: scopedCurrentEvidence,
        voltageResolutionV: measurementResolution.voltageV.value,
        voltageResolutionEvidence: measurementResolution.voltageV,
        fitWindowOverride: null,
        qrefAh:
          Number.isFinite(activeMassG) && material.theoreticalSpecificCapacityMahPerG != null
            ? (activeMassG * material.theoreticalSpecificCapacityMahPerG) / 1000
            : null,
        activeMassG,
        activeMassSourceId,
        electrodeDiameterCm,
        activeMassStandardUncertaintyG: null,
        electrodeDiameterStandardUncertaintyCm: null,
      },
    });
  }
  return pulses;
}

export function resolveNewareMeasurementResolution(
  dataset: NewareCanonicalDataset,
  settings: Pick<WorkbenchSettings, 'currentResolutionA' | 'voltageResolutionV'>,
): MeasurementResolutionSetV1 {
  const automatic = deriveAdapterMeasurementResolution(dataset.metadata);
  return {
    currentA: chooseResolutionEvidence(settings.currentResolutionA, automatic.currentA, 'Current'),
    voltageV: chooseResolutionEvidence(settings.voltageResolutionV, automatic.voltageV, 'Voltage'),
  };
}

function countResults(
  results: Array<DcrMetricResultV1 | GittResultV1>,
): AnalysisCounts {
  return results.reduce<AnalysisCounts>(
    (counts, result) => {
      counts.total += 1;
      if (result.calculationState === 'not_computable') counts.notComputable += 1;
      const visibleStatus = 'primaryEndpointQcStatus' in result
        ? result.primaryEndpointQcStatus
        : result.qcStatus;
      if (visibleStatus === 'valid') counts.valid += 1;
      if (visibleStatus === 'review') counts.review += 1;
      if (visibleStatus === 'rejected') counts.rejected += 1;
      return counts;
    },
    { total: 0, valid: 0, review: 0, rejected: 0, notComputable: 0 },
  );
}

function algorithmFor(
  classification: NewareProfileClassification,
  settings: Pick<WorkbenchSettings, 'material' | 'diffusionGeometryMode'>,
) {
  if (classification.analysisKind === 'gitt') {
    const isLegacyCfxPlanar =
      settings.material.materialFamily === 'cfx_conversion' &&
      settings.diffusionGeometryMode !== 'spherical_particle';
    return isLegacyCfxPlanar ? GITT_ALGORITHM : GITT_MULTI_CHEM_ALGORITHM;
  }
  if (classification.analysisKind === 'dcr') return DCR_ALGORITHM;
  return {
    id: 'NOT_REQUESTED',
    version: '1.0.0',
    qcPolicyId: 'NOT_REQUESTED',
  } as const;
}

export function createNewareAnalysisIdentity(
  dataset: NewareCanonicalDataset,
  settings: WorkbenchSettings,
  appBuildMetadata: AppBuildMetadata = DEFAULT_APP_BUILD_METADATA,
) {
  const classification = classifyNewareProfile(dataset, {
    protocolOverride: settings.protocolOverride,
  });
  const algorithm = algorithmFor(classification, settings);
  const measurementResolution = resolveNewareMeasurementResolution(dataset, settings);
  const activeMassProvenance =
    classification.analysisKind === 'gitt' ? resolveGittActiveMass(dataset, settings) : null;
  const configHash = hashAnalysisConfig(
    createWorkbenchConfigSnapshot(
      classification.analysisKind,
      settings,
      measurementResolution,
      activeMassProvenance,
    ),
  );
  const versions = createVersionSet({
    ...appBuildMetadata,
    parserVersion: dataset.metadata.parserProfileVersion,
    vendorProfileId: classification.vendorProfileId,
    vendorProfileVersion: dataset.metadata.parserProfileVersion,
    algorithmId: algorithm.id,
    algorithmVersion: algorithm.version,
    qcPolicyId: algorithm.qcPolicyId,
    materialPresetId:
      classification.analysisKind === 'gitt' ? settings.material.materialPresetId : 'NOT_APPLICABLE',
  });
  const rawSourceFileId = dataset.rows[0]?.sourceFileId ?? '';
  const baseFileName = rawSourceFileId.split(/[\\/]/).pop() ?? rawSourceFileId;
  const fileNameHints: string[] = [];
  if (/(?:^|[^a-z])gitt(?:[^a-z]|$)/i.test(baseFileName)) fileNameHints.push('gitt');
  if (/(?:^|[^a-z])hppc(?:[^a-z]|$)/i.test(baseFileName)) fileNameHints.push('hppc');
  if (/(?:^|[^a-z])(?:dcir|dcr)(?:[^a-z]|$)/i.test(baseFileName)) fileNameHints.push('dcir');
  const isLegacyCfx1200sBaseline =
    classification.vendorProfileId === 'neware-bts8-gitt-1200s-v1' &&
    settings.material.materialFamily === 'cfx_conversion' &&
    !hasExtendedGittSettings(settings);
  const hasProgramContext =
    !isLegacyCfx1200sBaseline &&
    ((dataset.metadata.programSteps?.length ?? 0) > 0 ||
      (dataset.metadata.remark !== null &&
        dataset.metadata.remark !== undefined &&
        dataset.metadata.remark !== '') ||
      fileNameHints.length > 0);
  const stepCurrentRanges =
    !isLegacyCfx1200sBaseline &&
    dataset.stepCurrentRangeMaByStepId &&
    Object.keys(dataset.stepCurrentRangeMaByStepId).length > 0
      ? dataset.stepCurrentRangeMaByStepId
      : null;
  const analysisInputHash = hashAnalysisInput({
    canonicalDatasetHash: dataset.canonicalDatasetHash,
    configHash,
    versions,
    ...(hasProgramContext
      ? {
          datasetProgramContext: {
            remark: dataset.metadata.remark ?? null,
            programSteps: dataset.metadata.programSteps ?? [],
            ...(fileNameHints.length > 0 ? { fileNameHints } : {}),
          },
        }
      : {}),
    ...(stepCurrentRanges !== null
      ? { stepCurrentRangeMaByStepId: stepCurrentRanges }
      : {}),
  });
  return {
    classification,
    configHash,
    versions,
    analysisInputHash,
    measurementResolution,
    activeMassProvenance,
  };
}

export function analyzeNewareDataset(
  dataset: NewareCanonicalDataset,
  settings: WorkbenchSettings,
  appBuildMetadata: AppBuildMetadata = DEFAULT_APP_BUILD_METADATA,
): NewareAnalysisBundle {
  const {
    classification,
    configHash,
    versions,
    analysisInputHash,
    measurementResolution,
    activeMassProvenance,
  } = createNewareAnalysisIdentity(dataset, settings, appBuildMetadata);

  let dcrResults: DcrMetricResultV1[] = [];
  let gittResults: GittResultV1[] = [];
  let cfxLiterature1200s: CfxLiterature1200sAnalysisV1 | null = null;
  let gittSequenceProfile: UniversalGittSequenceProfileV1 | null = null;
  let socTrajectory: SocTrajectoryResultV1 | null = null;

  if (classification.analysisKind === 'dcr') {
    dcrResults = buildNewareDcrEvents(dataset, {
      protocolOverride: settings.protocolOverride,
    }).flatMap((event) => {
      const eventCurrentEvidence =
        settings.currentResolutionA === null
          ? event.config.currentResolutionEvidence ?? measurementResolution.currentA
          : measurementResolution.currentA;
      return analyzeDcrEventV1({
        ...event,
        config: {
          ...event.config,
          currentResolutionA: eventCurrentEvidence.value,
          voltageResolutionV: measurementResolution.voltageV.value,
          currentResolutionEvidence: eventCurrentEvidence,
          voltageResolutionEvidence: measurementResolution.voltageV,
        },
      });
    });
  }

  if (classification.analysisKind === 'gitt') {
    const activeMassG = activeMassProvenance?.activeMassG ?? null;
    const qrefAh = theoreticalQrefAh(activeMassG, settings.material);
    const isLegacyCfxPlanar =
      settings.material.materialFamily === 'cfx_conversion' &&
      settings.diffusionGeometryMode !== 'spherical_particle';
    socTrajectory = computeSocTrajectory(
      dataset.rows,
      {
        qrefAh,
        qrefSource: 'theoretical',
        initialSocPct: settings.initialSocPct,
        initialSocSource: settings.initialSocSource,
        integrationMode: 'net_coulomb',
        chargeCoulombicEfficiency: 1,
        dischargeCoulombicEfficiency: 1,
        ...(!isLegacyCfxPlanar
          ? {
              ...(settings.material.electrodeRole !== undefined
                ? { electrodeRole: settings.material.electrodeRole }
                : {}),
              ...(settings.cellConfiguration !== undefined
                ? { cellConfiguration: settings.cellConfiguration }
                : {}),
              ...(settings.initialLithiationPct !== undefined
                ? { initialLithiationPct: settings.initialLithiationPct }
                : {}),
            }
          : {}),
      },
      { datasetStartsAtFreshCell: settings.datasetStartsAtFreshCell },
    );
    const socByRowId = new Map(socTrajectory.points.map((point) => [point.rowId, point]));
    const isSphericalMode = settings.diffusionGeometryMode === 'spherical_particle';
    const effectiveDiameterCm =
      isSphericalMode && settings.recipeElectrodeAreaCm2 === null
        ? 0
        : settings.electrodeDiameterCm;

    let rawPulses = buildNewareGittPulses(
      dataset,
      settings.material,
      effectiveDiameterCm,
      {
        // Keep the adapter's normal metadata path intact when the recipe did
        // not select an alternative source. A non-null recipe value wins.
        activeMassGOverride: settings.activeMassOverrideG ?? null,
        activeMassSourceId: settings.activeMassSourceId ?? null,
      },
    );
    if (rawPulses.length === 0 && settings.protocolOverride === 'gitt') {
      rawPulses = buildForcedGittPulsesFallback(
        dataset,
        settings.material,
        effectiveDiameterCm,
        activeMassProvenance,
      );
    }

    gittResults = rawPulses.map((pulse) => {
      const prePulseRowId = pulse.preRestRows.at(-1)?.rowId ?? null;
      const sanitizedQrefAh =
        pulse.config.qrefAh !== null && Number.isFinite(pulse.config.qrefAh) && pulse.config.qrefAh > 0
          ? pulse.config.qrefAh
          : null;
      const pulseCurrentEvidence =
        settings.currentResolutionA === null
          ? pulse.config.currentResolutionEvidence ?? measurementResolution.currentA
          : measurementResolution.currentA;
      const { ticks: pulseTicks } = aggregatePulseUniqueTicks(
        pulse.pulseRows,
        pulseCurrentEvidence.value,
      );
      const pulseTimeline = buildPulseTimeline(pulseTicks);
      const pulseDurationS = pulseTimeline.length
        ? arrayMax(pulseTimeline.map((point) => point.timeS))
        : null;
      const effectiveQcPolicyId = resolveEffectiveGittQcPolicyId({
        materialFamily: settings.material.materialFamily,
        diffusionGeometryMode: settings.diffusionGeometryMode,
      });
      return analyzeGittPulse({
        ...pulse,
        socPrePulse: prePulseRowId === null ? null : socByRowId.get(prePulseRowId) ?? null,
        config: {
          ...pulse.config,
          qcPolicyId: effectiveQcPolicyId,
          qrefAh: sanitizedQrefAh,
          currentResolutionA: pulseCurrentEvidence.value,
          currentResolutionEvidence: pulseCurrentEvidence,
          voltageResolutionV: measurementResolution.voltageV.value,
          voltageResolutionEvidence: measurementResolution.voltageV,
          activeMassStandardUncertaintyG:
            settings.activeMassStandardUncertaintyG,
          electrodeDiameterStandardUncertaintyCm:
            settings.electrodeDiameterStandardUncertaintyCm,
          regressionWindows: buildPulseRegressionWindowSpecs(settings, pulseDurationS),
          ...(settings.diffusionGeometryMode !== undefined
            ? { diffusionGeometryMode: settings.diffusionGeometryMode }
            : {}),
          ...(settings.coatedSides !== undefined
            ? { coatedSides: settings.coatedSides }
            : {}),
          ...(settings.particleRadiusUm !== undefined
            ? { particleRadiusUm: settings.particleRadiusUm }
            : {}),
          ...(isSphericalMode && settings.particleRadiusSource !== undefined
            ? { particleRadiusSource: settings.particleRadiusSource }
            : {}),
          ...(settings.cellConfiguration !== undefined
            ? { cellConfiguration: settings.cellConfiguration }
            : {}),
        },
      });
    });

    if (settings.material.materialFamily === 'cfx_conversion') {
      const programExecution = buildNewareCfxGitt1200sProfile(dataset, gittResults);
      // Stop_Volt remains an event/audit boundary. It no longer truncates the
      // post-processing input; comparison eligibility is decided later from
      // the pulse's median voltage target and its own completeness evidence.
      const eventsForAnalysis = programExecution.allEvents;
      const retainedPulseIds = new Set(
        eventsForAnalysis.map((event) => event.sourcePulseId),
      );
      gittResults = gittResults.filter((result) => retainedPulseIds.has(result.pulseId));
      const programEventByPulseId = new Map(
        eventsForAnalysis.map((event) => [event.sourcePulseId, event]),
      );
      cfxLiterature1200s = {
        programExecution,
        comparativeProfile: analyzeCfxLiterature1200sGittProfile({
          material: settings.material,
          activeMassG,
          pulseResults: gittResults.map((result) => {
            const programEvent = programEventByPulseId.get(result.pulseId) ?? null;
            return {
              ...result,
              postRestDurationS: programEvent?.actualPostRestDurationS ?? null,
              pulseEndVoltageV: programEvent?.pulseEndVoltageV ?? result.pulseEndVoltageV,
              programEvent,
            };
          }),
        }),
        activeMassProvenance: activeMassProvenance ?? {
          activeMassG: null,
          sourceId: null,
          resolution: 'unavailable',
        },
        recipe: {
          recipeVersion: settings.recipeVersion ?? null,
          materialProfileId: settings.recipeMaterialProfileId ?? null,
          geometryInputMode: settings.recipeGeometryInputMode ?? null,
          electrodeAreaCm2: settings.recipeElectrodeAreaCm2 ?? null,
        },
      };
    }

    gittSequenceProfile = buildUniversalGittSequenceProfileV1({
      dataset,
      material: settings.material,
      activeMassG,
      gittResults,
      cfxLiterature1200s,
      cellConfiguration: settings.cellConfiguration,
      diffusionGeometryMode: settings.diffusionGeometryMode,
      coatedSides: settings.coatedSides,
      particleRadiusUm: settings.particleRadiusUm,
    });
  }

  const allResults = [...dcrResults, ...gittResults];
  const resultHashPayload =
    cfxLiterature1200s !== null || gittSequenceProfile === null
      ? {
          schema: 'workbench-result-v1',
          analysisInputHash,
          classification,
          dcrResults,
          gittResults,
          cfxLiterature1200s,
          activeMassProvenance,
          socTrajectory,
        }
      : {
          schema: 'workbench-result-v1',
          analysisInputHash,
          classification,
          dcrResults,
          gittResults,
          cfxLiterature1200s,
          gittSequenceProfile,
          activeMassProvenance,
          socTrajectory,
        };
  const resultHash = hashScientificResult(resultHashPayload);

  return {
    classification,
    dcrResults,
    gittResults,
    cfxLiterature1200s,
    gittSequenceProfile,
    activeMassProvenance,
    socTrajectory,
    measurementResolution,
    counts: countResults(allResults),
    configHash,
    analysisInputHash,
    resultHash,
    versions,
  };
}

export function worstVisibleStatus(counts: AnalysisCounts): QcStatus | null {
  if (counts.rejected > 0) return 'rejected';
  if (counts.review > 0 || counts.notComputable > 0) return 'review';
  if (counts.valid > 0) return 'valid';
  return null;
}
