import type { NewareProfileClassification } from '../adapters/neware/events';
import type { NewareCanonicalDataset } from '../adapters/neware/normalize';
import type {
  DiffusionGeometryModeV1,
  MaterialPresetV1,
  SocBasisV1,
} from '../science/contracts';
import {
  getMaterialProfileById,
  type BuiltinMaterialProfileIdV1,
} from '../science/materialPresets';
import {
  buildMinimalExperimentRecipe,
  createMinimalExperimentRecipeInputFromNeware,
  type MinimalExperimentRecipeResultV1,
  type MinimalRecipeAutoResolvedV1,
  type MinimalRecipeBlockingV1,
  type MinimalRecipeQuestionV1,
  type MinimalRecipeResolvedFactsV1,
  type RecipeCellConfigurationV1,
  type RecipeGeometryInputModeV1,
  type RecipeGeometryInputV1,
  type RecipeMaterialPhysicalParametersV1,
  type RecipeMaterialProfileIdV1,
  type RecipeMaterialSelectionV1,
  type RecipeProtocolOverrideV1,
  type RecipeSocInputV1,
} from '../product/recipe';
import type { WorkbenchSettings } from './analyze';

/**
 * Persisted user choices sit above the scientific-core settings.  It stores
 * only facts that a user can legitimately know or confirm; the product recipe
 * module continues to own all material inference and conflict rules.
 */
export const WORKBENCH_RECIPE_SCHEMA_V1 = 'gitt-dcr-workbench-recipe-v1' as const;
export const WORKBENCH_RECIPE_VERSION_V1 = '1.2.0' as const;

export type WorkbenchDatasetRecipeSelectionV1 = {
  /** Explicit confirmation wins over the helper's filename/Remark inference. */
  materialConfirmation: RecipeMaterialSelectionV1 | null;
  /** Selected only when Neware metadata and other mass evidence conflict. */
  selectedActiveMassSourceId: string | null;
  /** Optional operator correction; null keeps the file-derived value. */
  activeMassOverrideMg: number | null;
  /** Optional dataset-specific SOC facts; omitted facts remain unknown. */
  soc: RecipeSocInputV1 | null;
  /** Optional per-file GITT geometry & coating override (used in mixed-material or custom files). */
  geometry?: RecipeGeometryInputV1 | null;
  /** Optional per-file confirmed active electrode area (cm²) for DCR ASR normalization. */
  dcrAreaCm2?: number | null;
  /** Optional per-file calibrated DCR SOC basis (persisted across project save/open). */
  dcrSocBasis?: { qrefAh: number; initialSocPct: number } | null;
};

export type WorkbenchRecipeV1 = {
  schema: typeof WORKBENCH_RECIPE_SCHEMA_V1;
  recipeVersion: typeof WORKBENCH_RECIPE_VERSION_V1;
  /** null preserves the per-file material choices of older saved projects. */
  cfxSystem: boolean | null;
  /** One geometry value is shared by a project until the user changes it. */
  geometryInputMode: RecipeGeometryInputModeV1;
  electrodeDiameterMm: number | null;
  electrodeAreaCm2: number | null;
  /** Shared physical defaults per material profile; null fields use preset values. */
  materialParametersByProfileId: Partial<
    Record<RecipeMaterialProfileIdV1, RecipeMaterialPhysicalParametersV1>
  >;
  /** SOC is opt-in because it is not required to analyze DCR or CFx GITT. */
  soc: RecipeSocInputV1;
  /** User selections are isolated by immutable source-file identity. */
  datasetSelectionsBySourceFileHash: Record<string, WorkbenchDatasetRecipeSelectionV1>;
  /** Optional multi-chemistry defaults; omitted from CFx defaults to keep legacy compatibility. */
  defaultMaterialProfileId?: BuiltinMaterialProfileIdV1 | null;
  cellConfiguration?: RecipeCellConfigurationV1;
  diffusionGeometryMode?: DiffusionGeometryModeV1;
  coatedSides?: 1 | 2;
  particleRadiusUm?: number | null;
  particleRadiusSource?: 'preset_example' | 'user_input' | null;
  protocolOverride?: RecipeProtocolOverrideV1;
  /** Preset catalog version active when this project was saved (absent => legacy v1.0.0). */
  presetCatalogVersion?: '1.0.0' | '1.1.0';
  /** Preserved historical preset snapshots so legacy projects reproduce exact prior constants until upgraded. */
  materialPresetSnapshotsByProfileId?: Partial<
    Record<RecipeMaterialProfileIdV1, MaterialPresetV1>
  >;
};

export type DatasetRecipePlanAnalysisKindV1 = 'dcr' | 'gitt' | 'unknown';

export type UnsupportedDatasetRecipeBlockingV1 = {
  code: 'analysis_kind_not_supported' | 'cfx_system_not_confirmed';
  message: string;
  questionId: null;
};

export type DatasetRecipePlanV1 = {
  recipeVersion: typeof WORKBENCH_RECIPE_VERSION_V1;
  sourceFileHash: string;
  analysisKind: DatasetRecipePlanAnalysisKindV1;
  readyToAnalyze: boolean;
  questions: MinimalRecipeQuestionV1[];
  blocking: Array<MinimalRecipeBlockingV1 | UnsupportedDatasetRecipeBlockingV1>;
  autoResolved: MinimalRecipeAutoResolvedV1[];
  /** Facts passed to the per-dataset analysis settings only after readiness. */
  resolved: MinimalRecipeResolvedFactsV1;
  /** Retained for UI audit without rebuilding the plan. */
  recipeResult: MinimalExperimentRecipeResultV1 | null;
};

/**
 * The analyzer consumes these fields as per-file scientific facts.  Keeping
 * them named here makes the recipe-to-analysis handoff explicit and prevents
 * a selected mass from being misreported as raw Neware metadata.
 */
export type RecipeResolvedWorkbenchSettingsV1 = WorkbenchSettings & {
  recipeSourceFileHash: string;
  recipeAnalysisKind: Exclude<DatasetRecipePlanAnalysisKindV1, 'unknown'>;
  recipeVersion: typeof WORKBENCH_RECIPE_VERSION_V1;
  recipeMaterialProfileId: string | null;
  recipeGeometryInputMode: RecipeGeometryInputModeV1 | null;
  recipeElectrodeAreaCm2: number | null;
  activeMassOverrideG: number | null;
  activeMassSourceId: string | null;
  socRequested: boolean;
};

export class RecipePlanNotReadyError extends Error {
  readonly code = 'recipe_plan_not_ready';
  readonly sourceFileHash: string;

  constructor(plan: DatasetRecipePlanV1) {
    super(`recipe_plan_not_ready:${plan.sourceFileHash}`);
    this.name = 'RecipePlanNotReadyError';
    this.sourceFileHash = plan.sourceFileHash;
  }
}

function createDefaultSocInput(): RecipeSocInputV1 {
  return {
    requested: false,
    initialSocPct: null,
    initialSocSource: 'unknown',
    datasetStartsAtFreshCell: false,
  };
}

function createEmptyResolvedFacts(): MinimalRecipeResolvedFactsV1 {
  return {
    material: null,
    activeMassG: null,
    activeMassSourceId: null,
    electrodeDiameterCm: null,
    electrodeAreaCm2: null,
    geometryInputMode: null,
    qrefAh: null,
    soc: {
      requested: false,
      initialSocPct: null,
      initialSocSource: 'unknown',
      available: false,
    },
    diffusionGeometryMode: null,
    coatedSides: null,
    particleRadiusUm: null,
    cellConfiguration: null,
    protocolOverride: null,
  };
}

function resolveDatasetSelection(
  recipe: WorkbenchRecipeV1,
  sourceFileHash: string,
): WorkbenchDatasetRecipeSelectionV1 | null {
  return recipe.datasetSelectionsBySourceFileHash[sourceFileHash] ?? null;
}

export type EffectiveDatasetGeometryV1 = {
  inputMode: RecipeGeometryInputModeV1;
  diffusionGeometryMode: DiffusionGeometryModeV1;
  electrodeDiameterMm: number | null;
  electrodeAreaCm2: number | null;
  coatedSides: 1 | 2;
  particleRadiusUm: number | null;
  particleRadiusSource?: 'preset_example' | 'user_input' | null;
};

/**
 * Resolves effective GITT geometry for one file by layering any per-file
 * `geometry` override above project-level defaults without cross-file leakage.
 */
export function resolveEffectiveDatasetGeometry(
  recipe: WorkbenchRecipeV1,
  sourceFileHash: string | null,
): EffectiveDatasetGeometryV1 {
  const selection = sourceFileHash ? resolveDatasetSelection(recipe, sourceFileHash) : null;
  const perFileGeom = selection?.geometry ?? null;
  const projectInputMode = recipe.geometryInputMode;
  const projectDiffusionMode: DiffusionGeometryModeV1 =
    recipe.diffusionGeometryMode ??
    (projectInputMode === 'spherical_particle' ? 'spherical_particle' : 'planar_equivalent');

  const inputMode: RecipeGeometryInputModeV1 =
    perFileGeom?.inputMode !== undefined
      ? perFileGeom.inputMode
      : perFileGeom?.diffusionGeometryMode === 'planar_equivalent' && projectInputMode === 'spherical_particle'
        ? (perFileGeom.electrodeAreaCm2 !== undefined && perFileGeom.electrodeAreaCm2 !== null
            ? 'area'
            : 'diameter')
        : perFileGeom?.diffusionGeometryMode === 'spherical_particle'
          ? 'spherical_particle'
          : projectInputMode;

  const diffusionGeometryMode: DiffusionGeometryModeV1 =
    perFileGeom?.diffusionGeometryMode !== undefined
      ? perFileGeom.diffusionGeometryMode
      : perFileGeom?.inputMode === 'spherical_particle'
        ? 'spherical_particle'
        : perFileGeom?.inputMode !== undefined
          ? 'planar_equivalent'
          : projectDiffusionMode;

  return {
    inputMode,
    diffusionGeometryMode,
    electrodeDiameterMm:
      perFileGeom && perFileGeom.electrodeDiameterMm !== undefined
        ? perFileGeom.electrodeDiameterMm
        : recipe.electrodeDiameterMm,
    electrodeAreaCm2:
      perFileGeom && perFileGeom.electrodeAreaCm2 !== undefined
        ? perFileGeom.electrodeAreaCm2
        : recipe.electrodeAreaCm2,
    coatedSides:
      perFileGeom && perFileGeom.coatedSides !== undefined
        ? perFileGeom.coatedSides
        : (recipe.coatedSides === 2 ? 2 : 1),
    particleRadiusUm:
      perFileGeom && perFileGeom.particleRadiusUm !== undefined
        ? perFileGeom.particleRadiusUm
        : (recipe.particleRadiusUm ?? null),
    ...(perFileGeom?.particleRadiusSource !== undefined
      ? { particleRadiusSource: perFileGeom.particleRadiusSource }
      : recipe.particleRadiusSource !== undefined
        ? { particleRadiusSource: recipe.particleRadiusSource }
        : {}),
  };
}

function mergeSocInput(
  projectSoc: RecipeSocInputV1,
  datasetSoc: RecipeSocInputV1 | null,
): RecipeSocInputV1 {
  const initialLithiationPct =
    datasetSoc?.initialLithiationPct !== undefined
      ? datasetSoc.initialLithiationPct
      : projectSoc.initialLithiationPct;
  return {
    requested: datasetSoc?.requested ?? projectSoc.requested ?? false,
    initialSocPct: datasetSoc?.initialSocPct ?? projectSoc.initialSocPct ?? null,
    initialSocSource: datasetSoc?.initialSocSource ?? projectSoc.initialSocSource ?? 'unknown',
    datasetStartsAtFreshCell:
      datasetSoc?.datasetStartsAtFreshCell ?? projectSoc.datasetStartsAtFreshCell ?? false,
    ...(initialLithiationPct !== undefined ? { initialLithiationPct } : {}),
  };
}

function resetSocSettings(): Pick<
  WorkbenchSettings,
  'initialSocPct' | 'initialSocSource' | 'datasetStartsAtFreshCell'
> {
  return {
    initialSocPct: null,
    initialSocSource: 'unknown',
    datasetStartsAtFreshCell: false,
  };
}

function resolvedSocSettings(
  resolved: MinimalRecipeResolvedFactsV1['soc'],
): Pick<WorkbenchSettings, 'initialSocPct' | 'initialSocSource' | 'datasetStartsAtFreshCell'> {
  if (!resolved.requested || !resolved.available || resolved.initialSocPct === null) {
    return resetSocSettings();
  }

  return {
    initialSocPct: resolved.initialSocPct,
    initialSocSource: resolved.initialSocSource,
    datasetStartsAtFreshCell: resolved.initialSocSource === 'fresh_cell_assumption',
  };
}

/** Visible project defaults: automatic per-file material recognition with 12 mm planar fallback. */
export function createDefaultWorkbenchRecipe(): WorkbenchRecipeV1 {
  return {
    schema: WORKBENCH_RECIPE_SCHEMA_V1,
    recipeVersion: WORKBENCH_RECIPE_VERSION_V1,
    cfxSystem: null,
    geometryInputMode: 'diameter',
    electrodeDiameterMm: 12,
    electrodeAreaCm2: null,
    materialParametersByProfileId: {},
    soc: createDefaultSocInput(),
    datasetSelectionsBySourceFileHash: {},
  };
}

/**
 * Builds one dataset's minimal analysis plan.  Material inference and all
 * material/mass conflict decisions are delegated to `product/recipe`; this
 * bridge merely supplies persisted confirmations by source-file hash.
 */
export function buildDatasetRecipePlan(
  dataset: NewareCanonicalDataset,
  classification: Pick<NewareProfileClassification, 'analysisKind'>,
  recipe: WorkbenchRecipeV1,
): DatasetRecipePlanV1 {
  const analysisKind = classification.analysisKind;
  const selection = resolveDatasetSelection(recipe, dataset.sourceFileHash);
  const hasDefaultMaterialProfile =
    recipe.defaultMaterialProfileId !== undefined && recipe.defaultMaterialProfileId !== null;
  const hasPerFileMaterialConfirmation =
    selection?.materialConfirmation?.profileId !== undefined &&
    selection?.materialConfirmation?.profileId !== null;

  if (
    analysisKind === 'unknown' ||
    (analysisKind === 'gitt' &&
      recipe.cfxSystem === false &&
      !hasDefaultMaterialProfile &&
      !hasPerFileMaterialConfirmation)
  ) {
    return {
      recipeVersion: WORKBENCH_RECIPE_VERSION_V1,
      sourceFileHash: dataset.sourceFileHash,
      analysisKind,
      readyToAnalyze: false,
      questions: [],
      blocking: [
        {
          code: analysisKind === 'unknown' ? 'analysis_kind_not_supported' : 'cfx_system_not_confirmed',
          message: analysisKind === 'unknown'
            ? 'This file does not match an approved DCR or GITT analysis profile.'
            : '当前未确认材料体系：请开启 CFx 体系、选择默认材料体系或为文件确认材料后再开始 GITT 分析（DCR 不受影响）。',
          questionId: null,
        },
      ],
      autoResolved: [],
      resolved: createEmptyResolvedFacts(),
      recipeResult: null,
    };
  }

  const effectiveMaterialConfirmation: RecipeMaterialSelectionV1 | undefined =
    hasPerFileMaterialConfirmation
      ? selection!.materialConfirmation!
      : hasDefaultMaterialProfile
        ? {
            profileId: recipe.defaultMaterialProfileId!,
            confidence: 'confirmed',
            evidence: ['project_default_material_profile'],
          }
        : recipe.cfxSystem === true
          ? {
              profileId: 'cf1',
              confidence: 'confirmed',
              evidence: ['project_cfx_system_confirmation'],
            }
          : selection?.materialConfirmation ?? undefined;

  const effectiveGeometry = resolveEffectiveDatasetGeometry(recipe, dataset.sourceFileHash);
  const perFileGeom = selection?.geometry ?? null;

  const result = buildMinimalExperimentRecipe(
    createMinimalExperimentRecipeInputFromNeware(dataset, {
      analysisKind,
      materialConfirmation: effectiveMaterialConfirmation,
      selectedActiveMassSourceId: selection?.selectedActiveMassSourceId ?? undefined,
      userOverrideActiveMassMg: selection?.activeMassOverrideMg ?? undefined,
      geometry: {
        inputMode: effectiveGeometry.inputMode,
        electrodeDiameterMm: effectiveGeometry.electrodeDiameterMm,
        electrodeAreaCm2: effectiveGeometry.electrodeAreaCm2,
        ...(perFileGeom?.coatedSides !== undefined || recipe.coatedSides !== undefined
          ? { coatedSides: effectiveGeometry.coatedSides }
          : {}),
        ...(perFileGeom?.particleRadiusUm !== undefined || recipe.particleRadiusUm !== undefined
          ? { particleRadiusUm: effectiveGeometry.particleRadiusUm }
          : {}),
        ...(effectiveGeometry.particleRadiusSource !== undefined
          ? { particleRadiusSource: effectiveGeometry.particleRadiusSource }
          : {}),
        ...(perFileGeom?.diffusionGeometryMode !== undefined ||
        perFileGeom?.inputMode !== undefined ||
        recipe.diffusionGeometryMode !== undefined
          ? { diffusionGeometryMode: effectiveGeometry.diffusionGeometryMode }
          : {}),
      },
      materialParametersByProfileId: recipe.materialParametersByProfileId,
      ...(recipe.materialPresetSnapshotsByProfileId !== undefined
        ? { materialPresetSnapshotsByProfileId: recipe.materialPresetSnapshotsByProfileId }
        : {}),
      soc: mergeSocInput(recipe.soc, selection?.soc ?? null),
      ...(recipe.cellConfiguration !== undefined
        ? { cellConfiguration: recipe.cellConfiguration }
        : {}),
      ...(recipe.protocolOverride !== undefined
        ? { protocolOverride: recipe.protocolOverride }
        : {}),
    }),
  );

  return {
    recipeVersion: WORKBENCH_RECIPE_VERSION_V1,
    sourceFileHash: dataset.sourceFileHash,
    analysisKind,
    readyToAnalyze: result.readyToAnalyze,
    questions: result.questions,
    blocking: result.blocking,
    autoResolved: result.autoResolved,
    resolved: result.resolved,
    recipeResult: result,
  };
}

/**
 * Resolves project-wide base settings into the facts for exactly one source
 * file. Calling this before a plan is ready is deliberately an error: falling
 * back to a stale project material, diameter, or SOC would be scientifically
 * unsafe.
 */
export function applyRecipePlanToWorkbenchSettings(
  baseSettings: WorkbenchSettings,
  plan: DatasetRecipePlanV1,
): RecipeResolvedWorkbenchSettingsV1 {
  if (!plan.readyToAnalyze || plan.analysisKind === 'unknown') {
    throw new RecipePlanNotReadyError(plan);
  }

  if (plan.analysisKind === 'dcr') {
    const protocolOverride = plan.resolved.protocolOverride ?? undefined;
    return {
      ...baseSettings,
      recipeSourceFileHash: plan.sourceFileHash,
      recipeAnalysisKind: 'dcr',
      recipeVersion: plan.recipeVersion,
      recipeMaterialProfileId: null,
      recipeGeometryInputMode: null,
      recipeElectrodeAreaCm2: null,
      activeMassOverrideG: null,
      activeMassSourceId: null,
      socRequested: false,
      ...(protocolOverride !== undefined && protocolOverride !== null && protocolOverride !== 'auto'
        ? { protocolOverride }
        : {}),
    };
  }

  const material = plan.resolved.material;
  const electrodeDiameterCm = plan.resolved.electrodeDiameterCm;
  const electrodeAreaCm2 = plan.resolved.electrodeAreaCm2;
  const activeMassG = plan.resolved.activeMassG;
  const activeMassSourceId = plan.resolved.activeMassSourceId;
  const diffusionGeometryMode = plan.resolved.diffusionGeometryMode ?? 'planar_equivalent';
  const isSphericalMode = diffusionGeometryMode === 'spherical_particle';
  const particleRadiusUm = plan.resolved.particleRadiusUm ?? null;

  if (material === null) {
    throw new RecipePlanNotReadyError(plan);
  }

  if (isSphericalMode) {
    if (particleRadiusUm === null || !Number.isFinite(particleRadiusUm) || particleRadiusUm <= 0) {
      throw new RecipePlanNotReadyError(plan);
    }
  } else if (
    electrodeDiameterCm === null ||
    electrodeAreaCm2 === null ||
    activeMassG === null ||
    activeMassSourceId === null
  ) {
    throw new RecipePlanNotReadyError(plan);
  }

  const coatedSides = plan.resolved.coatedSides ?? 1;
  const cellConfiguration = plan.resolved.cellConfiguration ?? undefined;
  const protocolOverride = plan.resolved.protocolOverride ?? undefined;

  return {
    ...baseSettings,
    material: material.preset,
    electrodeDiameterCm: electrodeDiameterCm ?? baseSettings.electrodeDiameterCm,
    ...resolvedSocSettings(plan.resolved.soc),
    recipeSourceFileHash: plan.sourceFileHash,
    recipeAnalysisKind: 'gitt',
    recipeVersion: plan.recipeVersion,
    recipeMaterialProfileId: material.profileId,
    recipeGeometryInputMode: plan.resolved.geometryInputMode,
    recipeElectrodeAreaCm2: electrodeAreaCm2,
    activeMassOverrideG: activeMassG,
    activeMassSourceId,
    socRequested: plan.resolved.soc.requested,
    diffusionGeometryMode,
    coatedSides,
    particleRadiusUm,
    ...(plan.resolved.particleRadiusSource !== undefined
      ? { particleRadiusSource: plan.resolved.particleRadiusSource }
      : {}),
    ...(plan.resolved.soc.initialLithiationPct !== undefined
      ? { initialLithiationPct: plan.resolved.soc.initialLithiationPct }
      : {}),
    ...(cellConfiguration !== undefined && cellConfiguration !== null
      ? { cellConfiguration }
      : {}),
    ...(protocolOverride !== undefined && protocolOverride !== null
      ? { protocolOverride }
      : {}),
  };
}

export type OutdatedMaterialSnapshotInfoV1 = {
  profileId: BuiltinMaterialProfileIdV1;
  shortLabel: string;
  savedPresetVersion: string;
  currentPresetVersion: string;
  changesSummary: string;
};

/**
 * Inspects preserved historical material preset snapshots on a loaded recipe
 * and reports which ones differ from the current built-in catalog.
 */
export function detectOutdatedMaterialSnapshots(
  recipe: Pick<WorkbenchRecipeV1, 'materialPresetSnapshotsByProfileId'>,
): OutdatedMaterialSnapshotInfoV1[] {
  const snapshots = recipe.materialPresetSnapshotsByProfileId;
  if (!snapshots) return [];
  const outdated: OutdatedMaterialSnapshotInfoV1[] = [];
  for (const [rawId, snapshot] of Object.entries(snapshots)) {
    if (!snapshot) continue;
    const current = getMaterialProfileById(rawId);
    if (!current) continue;
    const diffs: string[] = [];
    if (Math.abs((snapshot.densityGPerCm3 ?? 0) - (current.preset.densityGPerCm3 ?? 0)) > 1e-9) {
      diffs.push(`密度 ${snapshot.densityGPerCm3}→${current.preset.densityGPerCm3} g/cm³`);
    }
    if (Math.abs(snapshot.molarMassGPerMol - current.preset.molarMassGPerMol) > 1e-9) {
      diffs.push(`摩尔质量 ${snapshot.molarMassGPerMol}→${current.preset.molarMassGPerMol} g/mol`);
    }
    if (
      Math.abs(
        (snapshot.theoreticalSpecificCapacityMahPerG ?? 0) -
          (current.preset.theoreticalSpecificCapacityMahPerG ?? 0),
      ) > 1e-9
    ) {
      diffs.push(
        `理论比容量 ${snapshot.theoreticalSpecificCapacityMahPerG}→${current.preset.theoreticalSpecificCapacityMahPerG} mAh/g`,
      );
    }
    if (
      snapshot.materialFamily !== current.preset.materialFamily ||
      snapshot.whModelApplicability !== current.preset.whModelApplicability ||
      snapshot.twoPhaseDominant !== current.preset.twoPhaseDominant
    ) {
      diffs.push('机理分类与适用性口径更新');
    }
    if (diffs.length > 0 || snapshot.presetVersion !== current.preset.presetVersion) {
      outdated.push({
        profileId: current.profileId,
        shortLabel: current.shortLabel,
        savedPresetVersion: snapshot.presetVersion,
        currentPresetVersion: current.preset.presetVersion,
        changesSummary: diffs.join('、') || `版本 ${snapshot.presetVersion}→${current.preset.presetVersion}`,
      });
    }
  }
  return outdated;
}

/**
 * Drops preserved historical snapshots on user confirmation so the recipe
 * recomputes against the latest built-in catalog while preserving all explicit
 * user overrides in `materialParametersByProfileId`.
 */
export function upgradeRecipeMaterialSnapshots(recipe: WorkbenchRecipeV1): WorkbenchRecipeV1 {
  const next: WorkbenchRecipeV1 = {
    ...recipe,
    presetCatalogVersion: '1.1.0',
  };
  delete next.materialPresetSnapshotsByProfileId;
  return next;
}

/** Useful to project serializers that want a named source for this enum. */
export type RecipeInitialSocSourceV1 = SocBasisV1['initialSocSource'];
