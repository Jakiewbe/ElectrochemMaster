import { classifyNewareProfile, type NewareProfileClassification } from '../../adapters/neware/events';
import type { NewareCanonicalDataset } from '../../adapters/neware/normalize';
import {
  resolveEffectiveDatasetGeometry,
  type DatasetRecipePlanV1,
  type WorkbenchRecipeV1,
} from '../../app/recipe';
import type {
  RecipeCellConfigurationV1,
  RecipeGeometryInputV1,
  RecipeMaterialProfileIdV1,
} from './minimalExperimentRecipe';
import {
  getMaterialProfileById,
  inferMaterialProfileFromText,
  type BuiltinMaterialProfileIdV1,
} from '../../science/materialPresets';

export type GeometrySwitchOptionsV1 = {
  hasActiveMass: boolean;
};

export type ProjectMaterialScopeV1 = {
  isMixedChemistry: boolean;
  distinctProfileIds: RecipeMaterialProfileIdV1[];
  hasUnconfirmedFiles: boolean;
};

export type SphericalRecommendationV1 = {
  recommended: boolean;
  typicalRadiusUm: number | null;
  shortLabel: string;
};

function ensurePlanarGeometryFields(geometry: RecipeGeometryInputV1): RecipeGeometryInputV1 {
  if (geometry.inputMode !== 'spherical_particle' && geometry.diffusionGeometryMode !== 'spherical_particle') {
    return geometry.diffusionGeometryMode === 'planar_equivalent'
      ? geometry
      : { ...geometry, diffusionGeometryMode: 'planar_equivalent' };
  }
  const hasExplicitArea =
    geometry.electrodeAreaCm2 !== null &&
    geometry.electrodeAreaCm2 !== undefined &&
    Number.isFinite(geometry.electrodeAreaCm2) &&
    geometry.electrodeAreaCm2 > 0;
  const hasExplicitDiameter =
    geometry.electrodeDiameterMm !== null &&
    geometry.electrodeDiameterMm !== undefined &&
    Number.isFinite(geometry.electrodeDiameterMm) &&
    geometry.electrodeDiameterMm > 0;
  if (hasExplicitArea && !hasExplicitDiameter) {
    return {
      ...geometry,
      inputMode: 'area',
      diffusionGeometryMode: 'planar_equivalent',
    };
  }
  return {
    ...geometry,
    inputMode: 'diameter',
    diffusionGeometryMode: 'planar_equivalent',
    electrodeDiameterMm: hasExplicitDiameter ? geometry.electrodeDiameterMm : 12,
  };
}

/**
 * Computes geometry fields for a single dataset or template when switching to a
 * material profile, without mutating project-wide fields for unrelated files.
 */
export function resolveGeometryFieldsForMaterialSwitch(
  baseGeometry: RecipeGeometryInputV1,
  profileId: RecipeMaterialProfileIdV1,
  options: GeometrySwitchOptionsV1,
): RecipeGeometryInputV1 {
  const profile = getMaterialProfileById(profileId);
  if (!profile) return baseGeometry;

  if (profile.recommendedGeometry === 'planar_equivalent') {
    return ensurePlanarGeometryFields(baseGeometry);
  }

  const hasParticleRadius =
    baseGeometry.particleRadiusUm !== null &&
    baseGeometry.particleRadiusUm !== undefined &&
    Number.isFinite(baseGeometry.particleRadiusUm) &&
    baseGeometry.particleRadiusUm > 0;

  if (hasParticleRadius || !options.hasActiveMass) {
    return {
      ...baseGeometry,
      inputMode: 'spherical_particle',
      diffusionGeometryMode: 'spherical_particle',
    };
  }

  return ensurePlanarGeometryFields(baseGeometry);
}

/**
 * Adapts project-level diffusion geometry when switching materials in single-chemistry mode.
 */
export function resolveGeometryForMaterialSwitch(
  recipe: WorkbenchRecipeV1,
  profileId: RecipeMaterialProfileIdV1,
  options: GeometrySwitchOptionsV1,
): WorkbenchRecipeV1 {
  const resolved = resolveGeometryFieldsForMaterialSwitch(
    {
      inputMode: recipe.geometryInputMode,
      electrodeDiameterMm: recipe.electrodeDiameterMm,
      electrodeAreaCm2: recipe.electrodeAreaCm2,
      ...(recipe.coatedSides !== undefined ? { coatedSides: recipe.coatedSides } : {}),
      ...(recipe.particleRadiusUm !== undefined ? { particleRadiusUm: recipe.particleRadiusUm } : {}),
      ...(recipe.diffusionGeometryMode !== undefined
        ? { diffusionGeometryMode: recipe.diffusionGeometryMode }
        : {}),
    },
    profileId,
    options,
  );
  return {
    ...recipe,
    geometryInputMode: resolved.inputMode ?? recipe.geometryInputMode,
    electrodeDiameterMm: resolved.electrodeDiameterMm ?? null,
    electrodeAreaCm2: resolved.electrodeAreaCm2 ?? null,
    ...(resolved.coatedSides !== undefined ? { coatedSides: resolved.coatedSides } : {}),
    ...(resolved.particleRadiusUm !== undefined ? { particleRadiusUm: resolved.particleRadiusUm } : {}),
    ...(resolved.diffusionGeometryMode !== undefined
      ? { diffusionGeometryMode: resolved.diffusionGeometryMode }
      : {}),
  };
}

/**
 * Updates cell configuration strictly without overwriting the user's measured
 * physical electrode coatedSides (half-cell/full-cell distinction affects
 * voltage reference scope, not a single electrode's physical coating).
 */
export function applyCellConfigurationAdaptation(
  recipe: WorkbenchRecipeV1,
  cellConfiguration: RecipeCellConfigurationV1,
): WorkbenchRecipeV1 {
  return { ...recipe, cellConfiguration };
}

/**
 * Detects whether the active project contains multiple distinct material systems
 * or a mix of confirmed and unconfirmed GITT files.
 */
export function detectProjectMaterialScope(
  gittPlans: readonly { plan: DatasetRecipePlanV1 }[],
): ProjectMaterialScopeV1 {
  const profileSet = new Set<RecipeMaterialProfileIdV1>();
  let hasUnconfirmedFiles = false;
  for (const { plan } of gittPlans) {
    const pid = plan.resolved.material?.profileId ?? null;
    if (pid === null) {
      hasUnconfirmedFiles = true;
    } else {
      profileSet.add(pid);
    }
  }
  const distinctProfileIds = [...profileSet];
  const isMixedChemistry =
    distinctProfileIds.length > 1 || (distinctProfileIds.length >= 1 && hasUnconfirmedFiles);
  return {
    isMixedChemistry,
    distinctProfileIds,
    hasUnconfirmedFiles,
  };
}

function inferProfileForDataset(dataset: NewareCanonicalDataset): BuiltinMaterialProfileIdV1 | null {
  const texts = [
    dataset.rows[0]?.sourceFileId ?? '',
    dataset.metadata.remark ?? '',
  ].filter((t) => t.trim() !== '');
  const matched = new Set<BuiltinMaterialProfileIdV1>();
  for (const text of texts) {
    const hit = inferMaterialProfileFromText(text);
    if (hit !== null) matched.add(hit);
  }
  if (matched.size === 1) return [...matched][0];
  if (matched.size > 1) return null;
  return inferMaterialProfileFromText(texts.join(' '));
}

function datasetHasActiveMassEvidence(dataset: NewareCanonicalDataset): boolean {
  if (dataset.metadata.activeMassMg !== null && Number.isFinite(dataset.metadata.activeMassMg) && dataset.metadata.activeMassMg > 0) {
    return true;
  }
  const fileText = `${dataset.rows[0]?.sourceFileId ?? ''} ${dataset.metadata.remark ?? ''}`;
  return /(?:\d+(?:\.\d+)?)\s*(?:mg|µg|μg|ug|毫克|微克)/i.test(fileText);
}

export type ReconciledImportDatasetV1 = {
  canonical: NewareCanonicalDataset;
  classification?: Pick<NewareProfileClassification, 'analysisKind'>;
};

/**
 * Reconciles the workbench recipe immediately after importing GITT/DCR files:
 * - Empty workspace import clears any leftover project-level material lock, lets
 *   filename/remark inference run per file, and adapts geometry if all GITT files
 *   unambiguously match one material.
 * - Appending a different recognized material to an existing single-material project
 *   materializes prior files' material selections per source hash and switches to
 *   per-file matching without overwriting existing files.
 */
export function reconcileRecipeAfterFileImport(
  currentRecipe: WorkbenchRecipeV1,
  allDatasets: readonly ReconciledImportDatasetV1[],
  newlyImportedDatasets: readonly ReconciledImportDatasetV1[],
  wasEmpty: boolean,
): WorkbenchRecipeV1 {
  const classifyKind = (item: ReconciledImportDatasetV1) =>
    (item.classification ?? classifyNewareProfile(item.canonical)).analysisKind;

  const newGitt = newlyImportedDatasets.filter((item) => classifyKind(item) === 'gitt');
  const allGitt = allDatasets.filter((item) => classifyKind(item) === 'gitt');

  if (wasEmpty) {
    const base: WorkbenchRecipeV1 = {
      ...currentRecipe,
      cfxSystem: null,
      defaultMaterialProfileId: null,
    };
    if (newGitt.length === 0) return base;

    const inferredIds = newGitt.map((item) => inferProfileForDataset(item.canonical));
    const uniqueKnown = [...new Set(inferredIds.filter((id): id is BuiltinMaterialProfileIdV1 => id !== null))];
    const allMatchedSame =
      uniqueKnown.length === 1 && inferredIds.every((id) => id === uniqueKnown[0]);

    if (allMatchedSame) {
      const hasAnyMass = newGitt.some((item) => datasetHasActiveMassEvidence(item.canonical));
      return resolveGeometryForMaterialSwitch(base, uniqueKnown[0], { hasActiveMass: hasAnyMass });
    }

    if (uniqueKnown.length > 0) {
      const nextSelections = { ...base.datasetSelectionsBySourceFileHash };
      for (let i = 0; i < newGitt.length; i += 1) {
        const item = newGitt[i];
        const pid = inferredIds[i];
        if (!pid) continue;
        const hash = item.canonical.sourceFileHash;
        const prevSel = nextSelections[hash] ?? {
          materialConfirmation: null,
          selectedActiveMassSourceId: null,
          activeMassOverrideMg: null,
          soc: null,
        };
        const baseGeom = resolveEffectiveDatasetGeometry(base, hash);
        nextSelections[hash] = {
          ...prevSel,
          geometry: resolveGeometryFieldsForMaterialSwitch(baseGeom, pid, {
            hasActiveMass: datasetHasActiveMassEvidence(item.canonical),
          }),
        };
      }
      return { ...base, datasetSelectionsBySourceFileHash: nextSelections };
    }
    return base;
  }

  if (newGitt.length === 0) return currentRecipe;

  const newHashes = new Set(newGitt.map((item) => item.canonical.sourceFileHash));
  const currentProjectProfile: RecipeMaterialProfileIdV1 | null =
    currentRecipe.defaultMaterialProfileId ?? (currentRecipe.cfxSystem === true ? 'cf1' : null);

  if (currentProjectProfile === null) {
    const nextSelections = { ...currentRecipe.datasetSelectionsBySourceFileHash };
    let changed = false;
    for (const item of newGitt) {
      const pid = inferProfileForDataset(item.canonical);
      if (!pid) continue;
      const hash = item.canonical.sourceFileHash;
      const prevSel = nextSelections[hash] ?? {
        materialConfirmation: null,
        selectedActiveMassSourceId: null,
        activeMassOverrideMg: null,
        soc: null,
      };
      if (!prevSel.geometry) {
        const baseGeom = resolveEffectiveDatasetGeometry(currentRecipe, hash);
        nextSelections[hash] = {
          ...prevSel,
          geometry: resolveGeometryFieldsForMaterialSwitch(baseGeom, pid, {
            hasActiveMass: datasetHasActiveMassEvidence(item.canonical),
          }),
        };
        changed = true;
      }
    }
    return changed ? { ...currentRecipe, datasetSelectionsBySourceFileHash: nextSelections } : currentRecipe;
  }

  const newInferred = newGitt.map((item) => inferProfileForDataset(item.canonical));
  const introducesDifferentOrUnknown = newInferred.some(
    (id) => id === null || id !== currentProjectProfile,
  );
  if (!introducesDifferentOrUnknown) return currentRecipe;

  const nextSelections = { ...currentRecipe.datasetSelectionsBySourceFileHash };

  for (const existingItem of allGitt) {
    const hash = existingItem.canonical.sourceFileHash;
    if (newHashes.has(hash)) continue;
    const prevSel = nextSelections[hash] ?? {
      materialConfirmation: null,
      selectedActiveMassSourceId: null,
      activeMassOverrideMg: null,
      soc: null,
    };
    const preservedGeom = prevSel.geometry ?? resolveEffectiveDatasetGeometry(currentRecipe, hash);
    nextSelections[hash] = {
      ...prevSel,
      materialConfirmation: prevSel.materialConfirmation ?? {
        profileId: currentProjectProfile,
        confidence: 'confirmed',
        evidence: ['preserved_before_mixed_import'],
      },
      geometry: preservedGeom,
    };
  }

  for (let i = 0; i < newGitt.length; i += 1) {
    const item = newGitt[i];
    const pid = newInferred[i];
    if (!pid) continue;
    const hash = item.canonical.sourceFileHash;
    const prevSel = nextSelections[hash] ?? {
      materialConfirmation: null,
      selectedActiveMassSourceId: null,
      activeMassOverrideMg: null,
      soc: null,
    };
    const baseGeom = resolveEffectiveDatasetGeometry(currentRecipe, hash);
    nextSelections[hash] = {
      ...prevSel,
      geometry: resolveGeometryFieldsForMaterialSwitch(baseGeom, pid, {
        hasActiveMass: datasetHasActiveMassEvidence(item.canonical),
      }),
    };
  }

  return {
    ...currentRecipe,
    cfxSystem: null,
    defaultMaterialProfileId: null,
    datasetSelectionsBySourceFileHash: nextSelections,
  };
}

/**
 * Returns whether switching to spherical particle mode is recommended for the
 * active material while currently running in planar mode.
 */
export function getSphericalGeometryRecommendation(
  geometry: Pick<RecipeGeometryInputV1, 'diffusionGeometryMode' | 'inputMode'> & {
    geometryInputMode?: RecipeGeometryInputV1['inputMode'];
  },
  profileId: RecipeMaterialProfileIdV1 | null,
): SphericalRecommendationV1 | null {
  if (!profileId) return null;
  const profile = getMaterialProfileById(profileId);
  if (!profile || profile.recommendedGeometry !== 'spherical_particle') return null;

  const activeInputMode = geometry.inputMode ?? geometry.geometryInputMode;
  const isSpherical =
    geometry.diffusionGeometryMode === 'spherical_particle' ||
    activeInputMode === 'spherical_particle';
  if (isSpherical) return null;

  return {
    recommended: true,
    typicalRadiusUm: profile.typicalParticleRadiusUm ?? null,
    shortLabel: profile.shortLabel,
  };
}
