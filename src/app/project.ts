import type { NewareCanonicalDataset } from '../adapters/neware/normalize';
import type {
  CanonicalRowV1,
  MaterialFamilyV1,
  MaterialPresetV1,
  MobileIonSpeciesV1,
} from '../science/contracts';
import { hashCanonicalDataset } from '../science/hash';
import {
  inferMaterialProfileFromText,
  LEGACY_MATERIAL_PRESET_SNAPSHOTS_V1_0,
  listBuiltinMaterialProfiles,
  MATERIAL_PRESET_CATALOG_VERSION,
  resolveMaterialProfile,
  type BuiltinMaterialProfileIdV1,
} from '../science/materialPresets';
import type { WorkbenchSettings } from './analyze';
import { APP_VERSION } from './buildInfo';
import {
  createDefaultWorkbenchRecipe,
  WORKBENCH_RECIPE_SCHEMA_V1,
  WORKBENCH_RECIPE_VERSION_V1,
  type WorkbenchDatasetRecipeSelectionV1,
  type WorkbenchRecipeV1,
} from './recipe';

export const WORKBENCH_PROJECT_SCHEMA = 'gitt-dcr-workbench-project-v1' as const;

export type WorkbenchDatasetV1 = {
  id: string;
  fileName: string;
  fileSize: number;
  importedAtIso: string;
  canonical: NewareCanonicalDataset;
  displayColor?: string;
};

export type WorkbenchProjectV1 = {
  schema: typeof WORKBENCH_PROJECT_SCHEMA;
  /** Version that wrote this project, retained when a compatible project opens. */
  appVersion: string;
  savedAtIso: string;
  sourceFilesEmbedded: false;
  /** Built-in material preset catalog version active when saved (absent => legacy v1.0.0). */
  presetCatalogVersion?: '1.0.0' | '1.1.0';
  settings: WorkbenchSettings;
  /**
   * Deliberately separate from the old global settings. A recipe represents
   * facts confirmed by the user, whereas legacy settings may contain a former
   * UI default such as a 1.2 cm diameter.
   */
  recipe: WorkbenchRecipeV1;
  datasets: WorkbenchDatasetV1[];
};

const PROJECT_STRUCTURE_RECOVERY =
  '请使用当前版本重新保存项目；如果文件来自其他版本，请保留原文件并使用对应版本或受支持的迁移工具处理。';
const PROJECT_SETTINGS_RECOVERY =
  '请在当前版本中重新设置该参数并保存新项目；不要直接修改 Canonical 行或科学哈希。';
const PROJECT_DATASET_RECOVERY =
  '请重新导入原始 NDAX 并保存新项目，或从未经修改的项目备份恢复。';

const BUILTIN_MATERIAL_PROFILE_IDS = listBuiltinMaterialProfiles().map(
  (profile) => profile.profileId,
);

const ALL_MATERIAL_FAMILIES = [
  'cfx_conversion',
  'primary_conversion',
  'dissolution_conversion',
  'layered_insertion',
  'spinel_insertion',
  'polyanion_solid_solution',
  'two_phase_insertion',
  'staged_insertion',
  'alloying_composite',
  'disordered_carbon',
  'solid_state_composite',
  'multivalent_insertion',
  'custom',
] as const satisfies readonly MaterialFamilyV1[];

const ALL_MOBILE_IONS = [
  'Li+',
  'Na+',
  'K+',
  'Zn2+',
  'Mg2+',
  'H+',
  'app',
] as const satisfies readonly MobileIonSpeciesV1[];

export class WorkbenchProjectValidationError extends Error {
  readonly code: string;
  readonly recovery: string;

  constructor(code: string, recovery: string) {
    super(`${code}。恢复建议：${recovery}`);
    this.name = 'WorkbenchProjectValidationError';
    this.code = code;
    this.recovery = recovery;
  }
}

function failProjectValidation(code: string, recovery: string): never {
  throw new WorkbenchProjectValidationError(code, recovery);
}

function serializeBigInt(_key: string, value: unknown) {
  return typeof value === 'bigint' ? value.toString() : value;
}

function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    failProjectValidation(`${name}_must_be_an_object`, PROJECT_STRUCTURE_RECOVERY);
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string') {
    failProjectValidation(`${name}_must_be_a_string`, PROJECT_STRUCTURE_RECOVERY);
  }
  return value;
}

function requireNonemptyString(value: unknown, name: string): string {
  const string = requireString(value, name);
  if (string.trim() === '') {
    failProjectValidation(`${name}_must_not_be_empty`, PROJECT_STRUCTURE_RECOVERY);
  }
  return string;
}

function requireFiniteNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    failProjectValidation(`${name}_must_be_a_finite_number`, PROJECT_STRUCTURE_RECOVERY);
  }
  return value;
}

function requirePositiveFiniteNumber(value: unknown, name: string): number {
  const number = requireFiniteNumber(value, name);
  if (number <= 0) {
    failProjectValidation(`${name}_must_be_positive`, PROJECT_SETTINGS_RECOVERY);
  }
  return number;
}

function requireNonnegativeFiniteNumber(value: unknown, name: string): number {
  const number = requireFiniteNumber(value, name);
  if (number < 0) {
    failProjectValidation(`${name}_must_be_nonnegative`, PROJECT_SETTINGS_RECOVERY);
  }
  return number;
}

function requireNullablePositiveFiniteNumber(value: unknown, name: string): number | null {
  return value === null ? null : requirePositiveFiniteNumber(value, name);
}

function requireNullableNonnegativeFiniteNumber(value: unknown, name: string): number | null {
  return value === null ? null : requireNonnegativeFiniteNumber(value, name);
}

function requireNullableFiniteNumber(value: unknown, name: string): number | null {
  return value === null ? null : requireFiniteNumber(value, name);
}

function requireNullableString(value: unknown, name: string): string | null {
  return value === null ? null : requireString(value, name);
}

function requireNullableStringUnion<const T extends readonly string[]>(
  value: unknown,
  name: string,
  allowed: T,
): T[number] | null {
  if (value === null) return null;
  return requireStringUnion(value, name, allowed);
}

function requireBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') {
    failProjectValidation(`${name}_must_be_a_boolean`, PROJECT_SETTINGS_RECOVERY);
  }
  return value;
}

function requireStringUnion<const T extends readonly string[]>(
  value: unknown,
  name: string,
  allowed: T,
): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    failProjectValidation(
      `${name}_must_be_one_of_${allowed.join('_or_')}`,
      PROJECT_SETTINGS_RECOVERY,
    );
  }
  return value as T[number];
}

function requireCoatedSides(value: unknown, name: string): 1 | 2 {
  if (value !== 1 && value !== 2) {
    failProjectValidation(`${name}_must_be_1_or_2`, PROJECT_SETTINGS_RECOVERY);
  }
  return value;
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function reviveRecipeSoc(value: unknown, name: string): WorkbenchRecipeV1['soc'] {
  const soc = requireRecord(value, name);
  const initialSocPct = requireNullableFiniteNumber(
    soc.initialSocPct,
    `${name}_initialSocPct`,
  );
  if (initialSocPct !== null && (initialSocPct < 0 || initialSocPct > 100)) {
    failProjectValidation(`${name}_initialSocPct_must_be_between_0_and_100`, PROJECT_SETTINGS_RECOVERY);
  }
  let initialLithiationPct: number | null | undefined;
  if (hasOwn(soc, 'initialLithiationPct') && soc.initialLithiationPct !== undefined) {
    initialLithiationPct = requireNullableFiniteNumber(
      soc.initialLithiationPct,
      `${name}_initialLithiationPct`,
    );
    if (initialLithiationPct !== null && (initialLithiationPct < 0 || initialLithiationPct > 100)) {
      failProjectValidation(
        `${name}_initialLithiationPct_must_be_between_0_and_100`,
        PROJECT_SETTINGS_RECOVERY,
      );
    }
  }
  return {
    requested: requireBoolean(soc.requested, `${name}_requested`),
    initialSocPct,
    initialSocSource: requireStringUnion(
      soc.initialSocSource,
      `${name}_initialSocSource`,
      ['fresh_cell_assumption', 'user_input', 'preceding_dataset', 'unknown'] as const,
    ),
    datasetStartsAtFreshCell: requireBoolean(
      soc.datasetStartsAtFreshCell,
      `${name}_datasetStartsAtFreshCell`,
    ),
    ...(initialLithiationPct !== undefined ? { initialLithiationPct } : {}),
  };
}

function reviveRecipeMaterialConfirmation(
  value: unknown,
  name: string,
): WorkbenchDatasetRecipeSelectionV1['materialConfirmation'] {
  if (value === null) return null;
  const confirmation = requireRecord(value, name);
  const normalizedRawProfileId =
    typeof confirmation.profileId === 'string' && confirmation.profileId.endsWith('_cf1_reference')
      ? 'mod_cf1_reference'
      : confirmation.profileId;
  const profileId = requireNullableStringUnion(
    normalizedRawProfileId,
    `${name}_profileId`,
    BUILTIN_MATERIAL_PROFILE_IDS,
  );

  const revived: NonNullable<WorkbenchDatasetRecipeSelectionV1['materialConfirmation']> = {
    profileId,
  };
  if (hasOwn(confirmation, 'confidence')) {
    revived.confidence = requireStringUnion(
      confirmation.confidence,
      `${name}_confidence`,
      ['confirmed', 'inferred', 'uncertain', 'unknown'] as const,
    );
  }
  if (hasOwn(confirmation, 'evidence')) {
    if (!Array.isArray(confirmation.evidence)) {
      failProjectValidation(`${name}_evidence_must_be_an_array`, PROJECT_SETTINGS_RECOVERY);
    }
    revived.evidence = confirmation.evidence.map((item, index) =>
      requireString(item, `${name}_evidence_${index}`),
    );
  }
  return revived;
}

function reviveRecipeGeometryInput(
  value: unknown,
  name: string,
): WorkbenchDatasetRecipeSelectionV1['geometry'] {
  if (value === null) return null;
  const geom = requireRecord(value, name);
  const revived: NonNullable<WorkbenchDatasetRecipeSelectionV1['geometry']> = {};
  if (hasOwn(geom, 'inputMode') && geom.inputMode !== undefined) {
    revived.inputMode = requireStringUnion(
      geom.inputMode,
      `${name}_inputMode`,
      ['diameter', 'area', 'spherical_particle'] as const,
    );
  }
  if (hasOwn(geom, 'diffusionGeometryMode') && geom.diffusionGeometryMode !== undefined) {
    revived.diffusionGeometryMode = requireStringUnion(
      geom.diffusionGeometryMode,
      `${name}_diffusionGeometryMode`,
      ['planar_equivalent', 'spherical_particle'] as const,
    );
  }
  if (hasOwn(geom, 'electrodeDiameterMm') && geom.electrodeDiameterMm !== undefined) {
    revived.electrodeDiameterMm = requireNullablePositiveFiniteNumber(
      geom.electrodeDiameterMm,
      `${name}_electrodeDiameterMm`,
    );
  }
  if (hasOwn(geom, 'electrodeAreaCm2') && geom.electrodeAreaCm2 !== undefined) {
    revived.electrodeAreaCm2 = requireNullablePositiveFiniteNumber(
      geom.electrodeAreaCm2,
      `${name}_electrodeAreaCm2`,
    );
  }
  if (hasOwn(geom, 'coatedSides') && geom.coatedSides !== undefined) {
    revived.coatedSides = requireCoatedSides(geom.coatedSides, `${name}_coatedSides`);
  }
  if (hasOwn(geom, 'particleRadiusUm') && geom.particleRadiusUm !== undefined) {
    revived.particleRadiusUm = requireNullablePositiveFiniteNumber(
      geom.particleRadiusUm,
      `${name}_particleRadiusUm`,
    );
  }
  if (hasOwn(geom, 'particleRadiusSource') && geom.particleRadiusSource !== undefined) {
    revived.particleRadiusSource = requireNullableStringUnion(
      geom.particleRadiusSource,
      `${name}_particleRadiusSource`,
      ['preset_example', 'user_input'] as const,
    );
  }
  return revived;
}

function reviveRecipeDatasetSelection(
  value: unknown,
  name: string,
  legacyRecipe: boolean,
): WorkbenchDatasetRecipeSelectionV1 {
  const selection = requireRecord(value, name);
  const revived: WorkbenchDatasetRecipeSelectionV1 = {
    materialConfirmation: reviveRecipeMaterialConfirmation(
      selection.materialConfirmation,
      `${name}_materialConfirmation`,
    ),
    selectedActiveMassSourceId: requireNullableString(
      selection.selectedActiveMassSourceId,
      `${name}_selectedActiveMassSourceId`,
    ),
    activeMassOverrideMg:
      legacyRecipe && !hasOwn(selection, 'activeMassOverrideMg')
        ? null
        : requireNullablePositiveFiniteNumber(
          selection.activeMassOverrideMg,
          `${name}_activeMassOverrideMg`,
        ),
    soc: selection.soc === null ? null : reviveRecipeSoc(selection.soc, `${name}_soc`),
  };
  if (hasOwn(selection, 'geometry') && selection.geometry !== undefined) {
    revived.geometry = reviveRecipeGeometryInput(selection.geometry, `${name}_geometry`);
  }
  if (hasOwn(selection, 'dcrAreaCm2') && selection.dcrAreaCm2 !== undefined) {
    revived.dcrAreaCm2 = requireNullablePositiveFiniteNumber(
      selection.dcrAreaCm2,
      `${name}_dcrAreaCm2`,
    );
  }
  if (hasOwn(selection, 'dcrSocBasis') && selection.dcrSocBasis !== undefined) {
    if (selection.dcrSocBasis === null) {
      revived.dcrSocBasis = null;
    } else {
      const basis = requireRecord(selection.dcrSocBasis, `${name}_dcrSocBasis`);
      const qrefAh = requirePositiveFiniteNumber(basis.qrefAh, `${name}_dcrSocBasis_qrefAh`);
      const initialSocPct = requireFiniteNumber(
        basis.initialSocPct,
        `${name}_dcrSocBasis_initialSocPct`,
      );
      if (initialSocPct < 0 || initialSocPct > 100) {
        failProjectValidation(
          `${name}_dcrSocBasis_initialSocPct_out_of_range`,
          PROJECT_SETTINGS_RECOVERY,
        );
      }
      revived.dcrSocBasis = { qrefAh, initialSocPct };
    }
  }
  return revived;
}

function reviveRecipeMaterialParameters(value: unknown): WorkbenchRecipeV1['materialParametersByProfileId'] {
  const parametersByProfile = requireRecord(value, 'project_recipe_materialParametersByProfileId');
  const revived: WorkbenchRecipeV1['materialParametersByProfileId'] = {};
  for (const [rawProfileId, parametersValue] of Object.entries(parametersByProfile)) {
    const profileId = rawProfileId.endsWith('_cf1_reference') ? 'mod_cf1_reference' : rawProfileId;
    if (!BUILTIN_MATERIAL_PROFILE_IDS.includes(profileId as (typeof BUILTIN_MATERIAL_PROFILE_IDS)[number])) {
      failProjectValidation(
        'project_recipe_materialParametersByProfileId_key_must_be_a_valid_builtin_profile',
        PROJECT_SETTINGS_RECOVERY,
      );
    }
    const typedProfileId = profileId as (typeof BUILTIN_MATERIAL_PROFILE_IDS)[number];
    const parameters = requireRecord(
      parametersValue,
      `project_recipe_materialParametersByProfileId_${typedProfileId}`,
    );
    const entry: NonNullable<WorkbenchRecipeV1['materialParametersByProfileId'][typeof typedProfileId]> = {
      densityGPerCm3: hasOwn(parameters, 'densityGPerCm3')
        ? requireNullablePositiveFiniteNumber(
          parameters.densityGPerCm3,
          `project_recipe_materialParametersByProfileId_${typedProfileId}_densityGPerCm3`,
        )
        : null,
      molarMassGPerMol: hasOwn(parameters, 'molarMassGPerMol')
        ? requireNullablePositiveFiniteNumber(
          parameters.molarMassGPerMol,
          `project_recipe_materialParametersByProfileId_${typedProfileId}_molarMassGPerMol`,
        )
        : null,
    };
    if (hasOwn(parameters, 'theoreticalSpecificCapacityMahPerG') && parameters.theoreticalSpecificCapacityMahPerG !== undefined) {
      entry.theoreticalSpecificCapacityMahPerG = requireNullablePositiveFiniteNumber(
        parameters.theoreticalSpecificCapacityMahPerG,
        `project_recipe_materialParametersByProfileId_${typedProfileId}_theoreticalSpecificCapacityMahPerG`,
      );
    }
    if (hasOwn(parameters, 'mobileIon') && parameters.mobileIon !== undefined) {
      entry.mobileIon = requireStringUnion(
        parameters.mobileIon,
        `project_recipe_materialParametersByProfileId_${typedProfileId}_mobileIon`,
        ALL_MOBILE_IONS,
      );
    }
    if (hasOwn(parameters, 'customDisplayName') && parameters.customDisplayName !== undefined) {
      entry.customDisplayName = requireNullableString(
        parameters.customDisplayName,
        `project_recipe_materialParametersByProfileId_${typedProfileId}_customDisplayName`,
      );
    }
    revived[typedProfileId] = entry;
  }
  return revived;
}

function reviveWorkbenchRecipe(value: unknown): WorkbenchRecipeV1 {
  const recipe = requireRecord(value, 'project_recipe');
  if (recipe.schema !== WORKBENCH_RECIPE_SCHEMA_V1) {
    failProjectValidation('unsupported_project_recipe_schema', PROJECT_STRUCTURE_RECOVERY);
  }
  const legacyRecipe = recipe.recipeVersion === '1.0.0';
  if (!legacyRecipe && recipe.recipeVersion !== '1.1.0' && recipe.recipeVersion !== WORKBENCH_RECIPE_VERSION_V1) {
    failProjectValidation('unsupported_project_recipe_version', PROJECT_STRUCTURE_RECOVERY);
  }
  const electrodeDiameterMm = requireNullablePositiveFiniteNumber(
    recipe.electrodeDiameterMm,
    'project_recipe_electrodeDiameterMm',
  );
  const selectionsValue = requireRecord(
    recipe.datasetSelectionsBySourceFileHash,
    'project_recipe_datasetSelectionsBySourceFileHash',
  );
  const datasetSelectionsBySourceFileHash: Record<string, WorkbenchDatasetRecipeSelectionV1> =
    Object.create(null) as Record<string, WorkbenchDatasetRecipeSelectionV1>;
  for (const [sourceFileHash, selection] of Object.entries(selectionsValue)) {
    if (!/^[a-f0-9]{64}$/.test(sourceFileHash)) {
      failProjectValidation(
        'project_recipe_datasetSelectionsBySourceFileHash_key_must_be_a_lowercase_sha256',
        PROJECT_SETTINGS_RECOVERY,
      );
    }
    datasetSelectionsBySourceFileHash[sourceFileHash] = reviveRecipeDatasetSelection(
      selection,
      `project_recipe_datasetSelection_${sourceFileHash}`,
      legacyRecipe,
    );
  }
  const revived: WorkbenchRecipeV1 = {
    schema: WORKBENCH_RECIPE_SCHEMA_V1,
    recipeVersion: WORKBENCH_RECIPE_VERSION_V1,
    cfxSystem: recipe.recipeVersion !== WORKBENCH_RECIPE_VERSION_V1
      ? null
      : recipe.cfxSystem === null ? null : requireBoolean(recipe.cfxSystem, 'project_recipe_cfxSystem'),
    geometryInputMode: legacyRecipe
      ? 'diameter'
      : requireStringUnion(
        recipe.geometryInputMode,
        'project_recipe_geometryInputMode',
        ['diameter', 'area', 'spherical_particle'] as const,
      ),
    electrodeDiameterMm,
    electrodeAreaCm2: legacyRecipe
      ? null
      : requireNullablePositiveFiniteNumber(
        recipe.electrodeAreaCm2,
        'project_recipe_electrodeAreaCm2',
      ),
    materialParametersByProfileId: legacyRecipe
      ? {}
      : reviveRecipeMaterialParameters(recipe.materialParametersByProfileId),
    soc: reviveRecipeSoc(recipe.soc, 'project_recipe_soc'),
    datasetSelectionsBySourceFileHash,
  };

  if (hasOwn(recipe, 'defaultMaterialProfileId') && recipe.defaultMaterialProfileId !== undefined) {
    revived.defaultMaterialProfileId = requireNullableStringUnion(
      recipe.defaultMaterialProfileId,
      'project_recipe_defaultMaterialProfileId',
      BUILTIN_MATERIAL_PROFILE_IDS,
    );
  }
  if (hasOwn(recipe, 'cellConfiguration') && recipe.cellConfiguration !== undefined) {
    revived.cellConfiguration = requireStringUnion(
      recipe.cellConfiguration,
      'project_recipe_cellConfiguration',
      ['half_cell', 'three_electrode', 'full_cell'] as const,
    );
  }
  if (hasOwn(recipe, 'diffusionGeometryMode') && recipe.diffusionGeometryMode !== undefined) {
    revived.diffusionGeometryMode = requireStringUnion(
      recipe.diffusionGeometryMode,
      'project_recipe_diffusionGeometryMode',
      ['planar_equivalent', 'spherical_particle'] as const,
    );
  }
  if (hasOwn(recipe, 'coatedSides') && recipe.coatedSides !== undefined) {
    revived.coatedSides = requireCoatedSides(recipe.coatedSides, 'project_recipe_coatedSides');
  }
  if (hasOwn(recipe, 'particleRadiusUm') && recipe.particleRadiusUm !== undefined) {
    revived.particleRadiusUm = requireNullablePositiveFiniteNumber(
      recipe.particleRadiusUm,
      'project_recipe_particleRadiusUm',
    );
  }
  if (hasOwn(recipe, 'particleRadiusSource') && recipe.particleRadiusSource !== undefined) {
    revived.particleRadiusSource = requireNullableStringUnion(
      recipe.particleRadiusSource,
      'project_recipe_particleRadiusSource',
      ['preset_example', 'user_input'] as const,
    );
  }
  if (hasOwn(recipe, 'protocolOverride') && recipe.protocolOverride !== undefined) {
    revived.protocolOverride = requireStringUnion(
      recipe.protocolOverride,
      'project_recipe_protocolOverride',
      ['auto', 'gitt', 'dcr', 'hppc'] as const,
    );
  }
  if (hasOwn(recipe, 'presetCatalogVersion') && recipe.presetCatalogVersion !== undefined) {
    revived.presetCatalogVersion = requireStringUnion(
      recipe.presetCatalogVersion,
      'project_recipe_presetCatalogVersion',
      ['1.0.0', '1.1.0'] as const,
    );
  }
  if (
    hasOwn(recipe, 'materialPresetSnapshotsByProfileId') &&
    recipe.materialPresetSnapshotsByProfileId !== undefined
  ) {
    const rawSnapshots = requireRecord(
      recipe.materialPresetSnapshotsByProfileId,
      'project_recipe_materialPresetSnapshotsByProfileId',
    );
    const snapshots: Partial<Record<BuiltinMaterialProfileIdV1, MaterialPresetV1>> = {};
    for (const [rawId, presetVal] of Object.entries(rawSnapshots)) {
      if (!BUILTIN_MATERIAL_PROFILE_IDS.includes(rawId as BuiltinMaterialProfileIdV1)) {
        failProjectValidation(
          'project_recipe_materialPresetSnapshotsByProfileId_key_invalid',
          PROJECT_SETTINGS_RECOVERY,
        );
      }
      snapshots[rawId as BuiltinMaterialProfileIdV1] = reviveMaterialPreset(presetVal);
    }
    if (Object.keys(snapshots).length > 0) {
      revived.materialPresetSnapshotsByProfileId = snapshots;
    }
  }

  return revived;
}

/**
 * Projects saved before the minimal-recipe flow have no recipe field. Do not
 * infer confirmation from `settings.electrodeDiameterCm`: that value was a
 * former global default, not evidence of a known physical geometry.
 */
function reviveOrMigrateWorkbenchRecipe(root: Record<string, unknown>): WorkbenchRecipeV1 {
  return hasOwn(root, 'recipe')
    ? reviveWorkbenchRecipe(root.recipe)
    : { ...createDefaultWorkbenchRecipe(), cfxSystem: null, electrodeDiameterMm: null };
}

function reviveMaterialPreset(value: unknown): WorkbenchSettings['material'] {
  const material = requireRecord(value, 'project_settings_material');
  const revived: WorkbenchSettings['material'] = {
    materialPresetId: requireString(
      material.materialPresetId,
      'project_settings_material_materialPresetId',
    ),
    materialFamily: requireStringUnion(
      material.materialFamily,
      'project_settings_material_materialFamily',
      ALL_MATERIAL_FAMILIES,
    ),
    displayName: requireString(material.displayName, 'project_settings_material_displayName'),
    molarMassGPerMol: requirePositiveFiniteNumber(
      material.molarMassGPerMol,
      'project_settings_material_molarMassGPerMol',
    ),
    densityGPerCm3: requireNullablePositiveFiniteNumber(
      material.densityGPerCm3,
      'project_settings_material_densityGPerCm3',
    ),
    densitySource: requireNullableString(
      material.densitySource,
      'project_settings_material_densitySource',
    ),
    densityMethod: requireNullableString(
      material.densityMethod,
      'project_settings_material_densityMethod',
    ),
    densityStandardUncertainty: requireNullableNonnegativeFiniteNumber(
      material.densityStandardUncertainty,
      'project_settings_material_densityStandardUncertainty',
    ),
    molarVolumeCm3PerMol: requirePositiveFiniteNumber(
      material.molarVolumeCm3PerMol,
      'project_settings_material_molarVolumeCm3PerMol',
    ),
    molarVolumeAuthority: requireStringUnion(
      material.molarVolumeAuthority,
      'project_settings_material_molarVolumeAuthority',
      ['derived_from_density', 'explicit_override'] as const,
    ),
    theoreticalSpecificCapacityMahPerG: requireNullablePositiveFiniteNumber(
      material.theoreticalSpecificCapacityMahPerG,
      'project_settings_material_theoreticalSpecificCapacityMahPerG',
    ),
    presetVersion: requireString(
      material.presetVersion,
      'project_settings_material_presetVersion',
    ),
    userOverridden: requireBoolean(
      material.userOverridden,
      'project_settings_material_userOverridden',
    ),
  };

  if (hasOwn(material, 'mobileIon') && material.mobileIon !== undefined) {
    revived.mobileIon = requireStringUnion(
      material.mobileIon,
      'project_settings_material_mobileIon',
      ALL_MOBILE_IONS,
    );
  }
  if (hasOwn(material, 'electrodeRole') && material.electrodeRole !== undefined) {
    revived.electrodeRole = requireStringUnion(
      material.electrodeRole,
      'project_settings_material_electrodeRole',
      ['cathode', 'anode', 'unspecified'] as const,
    );
  }
  if (hasOwn(material, 'twoPhaseDominant') && material.twoPhaseDominant !== undefined) {
    revived.twoPhaseDominant = requireBoolean(
      material.twoPhaseDominant,
      'project_settings_material_twoPhaseDominant',
    );
  }
  if (hasOwn(material, 'whModelApplicability') && material.whModelApplicability !== undefined) {
    revived.whModelApplicability = requireStringUnion(
      material.whModelApplicability,
      'project_settings_material_whModelApplicability',
      ['supported', 'limited', 'unsupported'] as const,
    );
  }
  if (hasOwn(material, 'whInterpretationScope') && material.whInterpretationScope !== undefined) {
    revived.whInterpretationScope = requireStringUnion(
      material.whInterpretationScope,
      'project_settings_material_whInterpretationScope',
      [
        'solid_state_chemical_diffusivity',
        'model_dependent_apparent_transport',
        'comparative_index_only',
      ] as const,
    );
  }

  return revived;
}

function reviveWorkbenchSettings(value: unknown): WorkbenchSettings {
  const settings = requireRecord(value, 'project_settings');
  const revived: WorkbenchSettings = {
    electrodeDiameterCm: requirePositiveFiniteNumber(
      settings.electrodeDiameterCm,
      'project_settings_electrodeDiameterCm',
    ),
    electrodeDiameterStandardUncertaintyCm: requireNullableNonnegativeFiniteNumber(
      settings.electrodeDiameterStandardUncertaintyCm,
      'project_settings_electrodeDiameterStandardUncertaintyCm',
    ),
    activeMassStandardUncertaintyG: requireNullableNonnegativeFiniteNumber(
      settings.activeMassStandardUncertaintyG,
      'project_settings_activeMassStandardUncertaintyG',
    ),
    currentResolutionA: requireNullablePositiveFiniteNumber(
      settings.currentResolutionA,
      'project_settings_currentResolutionA',
    ),
    voltageResolutionV: requireNullablePositiveFiniteNumber(
      settings.voltageResolutionV,
      'project_settings_voltageResolutionV',
    ),
    material: reviveMaterialPreset(settings.material),
    initialSocPct: requireNullableFiniteNumber(
      settings.initialSocPct,
      'project_settings_initialSocPct',
    ),
    initialSocSource: requireStringUnion(
      settings.initialSocSource,
      'project_settings_initialSocSource',
      ['fresh_cell_assumption', 'user_input', 'preceding_dataset', 'unknown'] as const,
    ),
    datasetStartsAtFreshCell: requireBoolean(
      settings.datasetStartsAtFreshCell,
      'project_settings_datasetStartsAtFreshCell',
    ),
  };
  if (hasOwn(settings, 'regressionManualWindow') && settings.regressionManualWindow !== undefined) {
    const manual = requireRecord(settings.regressionManualWindow, 'project_settings_regressionManualWindow');
    revived.regressionManualWindow = {
      startS: requireNullableFiniteNumber(
        manual.startS,
        'project_settings_regressionManualWindow_startS',
      ),
      endS: requireNullableFiniteNumber(
        manual.endS,
        'project_settings_regressionManualWindow_endS',
      ),
    };
  }
  if (hasOwn(settings, 'diffusionGeometryMode') && settings.diffusionGeometryMode !== undefined) {
    revived.diffusionGeometryMode = requireStringUnion(
      settings.diffusionGeometryMode,
      'project_settings_diffusionGeometryMode',
      ['planar_equivalent', 'spherical_particle'] as const,
    );
  }
  if (hasOwn(settings, 'coatedSides') && settings.coatedSides !== undefined) {
    revived.coatedSides = requireCoatedSides(settings.coatedSides, 'project_settings_coatedSides');
  }
  if (hasOwn(settings, 'particleRadiusUm') && settings.particleRadiusUm !== undefined) {
    revived.particleRadiusUm = requireNullablePositiveFiniteNumber(
      settings.particleRadiusUm,
      'project_settings_particleRadiusUm',
    );
  }
  if (hasOwn(settings, 'cellConfiguration') && settings.cellConfiguration !== undefined) {
    revived.cellConfiguration = requireStringUnion(
      settings.cellConfiguration,
      'project_settings_cellConfiguration',
      ['half_cell', 'three_electrode', 'full_cell'] as const,
    );
  }
  if (hasOwn(settings, 'protocolOverride') && settings.protocolOverride !== undefined) {
    revived.protocolOverride = requireStringUnion(
      settings.protocolOverride,
      'project_settings_protocolOverride',
      ['auto', 'gitt', 'dcr', 'hppc'] as const,
    );
  }
  return revived;
}

function parseBigIntField(value: unknown, name: string): bigint {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) {
    failProjectValidation(`${name}_must_be_a_decimal_string`, PROJECT_DATASET_RECOVERY);
  }
  return BigInt(value);
}

function reviveRow(value: unknown, index: number): CanonicalRowV1 {
  const row = requireRecord(value, `row_${index}`);
  return {
    ...(row as unknown as CanonicalRowV1),
    elapsedTimeTicks: parseBigIntField(row.elapsedTimeTicks, `row_${index}_elapsedTimeTicks`),
    stepElapsedTimeTicks:
      row.stepElapsedTimeTicks === null
        ? null
        : parseBigIntField(row.stepElapsedTimeTicks, `row_${index}_stepElapsedTimeTicks`),
    timeResolutionNs: parseBigIntField(row.timeResolutionNs, `row_${index}_timeResolutionNs`),
    recordSequence: parseBigIntField(row.recordSequence, `row_${index}_recordSequence`),
    sourceRowIndex: parseBigIntField(row.sourceRowIndex, `row_${index}_sourceRowIndex`),
    sourceRecordSequence: parseBigIntField(
      row.sourceRecordSequence,
      `row_${index}_sourceRecordSequence`,
    ),
  };
}

function reviveDataset(value: unknown, index: number): WorkbenchDatasetV1 {
  const dataset = requireRecord(value, `dataset_${index}`);
  const canonicalValue = requireRecord(dataset.canonical, `dataset_${index}_canonical`);
  if (!Array.isArray(canonicalValue.rows)) {
    failProjectValidation(`dataset_${index}_rows_must_be_an_array`, PROJECT_DATASET_RECOVERY);
  }
  const metadataValue = requireRecord(canonicalValue.metadata, `dataset_${index}_metadata`);
  const rows = canonicalValue.rows.map(reviveRow);
  const canonical: NewareCanonicalDataset = {
    ...(canonicalValue as unknown as NewareCanonicalDataset),
    rows,
    metadata: {
      ...(metadataValue as unknown as NewareCanonicalDataset['metadata']),
      sourceTimeResolutionNs: parseBigIntField(
        metadataValue.sourceTimeResolutionNs,
        `dataset_${index}_sourceTimeResolutionNs`,
      ),
    },
    sourceFileHash: requireString(canonicalValue.sourceFileHash, `dataset_${index}_sourceFileHash`),
    canonicalDatasetHash: requireString(
      canonicalValue.canonicalDatasetHash,
      `dataset_${index}_canonicalDatasetHash`,
    ),
    normalizationReceiptHash: requireString(
      canonicalValue.normalizationReceiptHash,
      `dataset_${index}_normalizationReceiptHash`,
    ),
    warnings: Array.isArray(canonicalValue.warnings)
      ? canonicalValue.warnings.map((warning, warningIndex) =>
          requireString(warning, `dataset_${index}_warning_${warningIndex}`),
        )
      : [],
  };
  const computedHash = hashCanonicalDataset(rows);
  if (computedHash !== canonical.canonicalDatasetHash) {
    failProjectValidation(`dataset_${index}_canonical_hash_mismatch`, PROJECT_DATASET_RECOVERY);
  }
  if (rows.some((row) => row.sourceFileHash !== canonical.sourceFileHash)) {
    failProjectValidation(`dataset_${index}_source_hash_mismatch`, PROJECT_DATASET_RECOVERY);
  }

  return {
    id: requireString(dataset.id, `dataset_${index}_id`),
    fileName: requireString(dataset.fileName, `dataset_${index}_fileName`),
    fileSize: requireFiniteNumber(dataset.fileSize, `dataset_${index}_fileSize`),
    importedAtIso: requireString(dataset.importedAtIso, `dataset_${index}_importedAtIso`),
    canonical,
    ...(dataset.displayColor === undefined ? {} : {
      displayColor: requireString(dataset.displayColor, `dataset_${index}_displayColor`),
    }),
  };
}

export function serializeWorkbenchProject(
  settings: WorkbenchSettings,
  datasets: WorkbenchDatasetV1[],
  committedRecipe: WorkbenchRecipeV1 = createDefaultWorkbenchRecipe(),
): string {
  return JSON.stringify(createWorkbenchProject(settings, datasets, committedRecipe), serializeBigInt, 2);
}

export function createWorkbenchProject(
  settings: WorkbenchSettings,
  datasets: WorkbenchDatasetV1[],
  committedRecipe: WorkbenchRecipeV1,
): WorkbenchProjectV1 {
  // Save only a structurally complete, explicit recipe snapshot. The caller
  // supplies the committed (not in-progress UI draft) value.
  const recipe = reviveWorkbenchRecipe(committedRecipe);
  const project: WorkbenchProjectV1 = {
    schema: WORKBENCH_PROJECT_SCHEMA,
    appVersion: APP_VERSION,
    savedAtIso: new Date().toISOString(),
    sourceFilesEmbedded: false,
    presetCatalogVersion:
      recipe.presetCatalogVersion ?? MATERIAL_PRESET_CATALOG_VERSION,
    settings,
    recipe,
    datasets,
  };
  return project;
}

function inferLegacyDatasetProfileId(
  dataset: WorkbenchDatasetV1,
): BuiltinMaterialProfileIdV1 | null {
  // Match createMinimalExperimentRecipeInputFromNeware: infer only from canonical
  // sourceFileId and remark so renaming the project display fileName never causes
  // a false conflict that skips legacy snapshot preservation.
  const texts = [
    dataset.canonical.rows[0]?.sourceFileId ?? '',
    dataset.canonical.metadata.remark ?? '',
  ].filter((text) => text.trim().length > 0);
  if (texts.length === 0) return null;
  const perTextMatches = texts
    .map((text) => inferMaterialProfileFromText(text))
    .filter((id): id is BuiltinMaterialProfileIdV1 => id !== null);
  const uniquePerText = [...new Set(perTextMatches)];
  if (uniquePerText.length > 1) return null;
  const combinedMatch = inferMaterialProfileFromText(texts.join(' '));
  if (combinedMatch !== null) {
    if (uniquePerText.length === 0 || uniquePerText[0] === combinedMatch) {
      return combinedMatch;
    }
    return null;
  }
  return texts.length === 1 && uniquePerText.length === 1 ? uniquePerText[0] : null;
}

/**
 * Preserves historical v1.0.0 material preset snapshots when opening a project
 * saved before catalog v1.1.0, so recomputation reproduces prior constants
 * faithfully until the user explicitly chooses to upgrade.
 */
function preserveLegacyMaterialSnapshots(
  recipe: WorkbenchRecipeV1,
  settings: WorkbenchSettings,
  datasets: readonly WorkbenchDatasetV1[],
  projectCatalogVersion: '1.0.0' | '1.1.0' | undefined,
): WorkbenchRecipeV1 {
  const effectiveCatalogVersion = projectCatalogVersion ?? recipe.presetCatalogVersion;
  if (
    effectiveCatalogVersion === MATERIAL_PRESET_CATALOG_VERSION ||
    recipe.materialPresetSnapshotsByProfileId !== undefined
  ) {
    return recipe;
  }
  const referenced = new Set<BuiltinMaterialProfileIdV1>();
  if (recipe.defaultMaterialProfileId) referenced.add(recipe.defaultMaterialProfileId);
  for (const selection of Object.values(recipe.datasetSelectionsBySourceFileHash)) {
    const pid = selection.materialConfirmation?.profileId;
    if (pid) referenced.add(pid);
  }
  const settingsProfile = resolveMaterialProfile(settings.material.materialPresetId);
  if (settingsProfile) referenced.add(settingsProfile.profileId);
  for (const dataset of datasets) {
    const inferred = inferLegacyDatasetProfileId(dataset);
    if (inferred) referenced.add(inferred);
  }

  const snapshots: Partial<Record<BuiltinMaterialProfileIdV1, MaterialPresetV1>> = {};
  for (const pid of referenced) {
    const legacyDefault = LEGACY_MATERIAL_PRESET_SNAPSHOTS_V1_0[pid];
    if (!legacyDefault) continue;
    if (
      settingsProfile?.profileId === pid &&
      settings.material.presetVersion === '1.0.0'
    ) {
      snapshots[pid] = { ...settings.material };
    } else {
      snapshots[pid] = { ...legacyDefault };
    }
  }
  if (Object.keys(snapshots).length === 0) return recipe;
  return {
    ...recipe,
    presetCatalogVersion: '1.0.0',
    materialPresetSnapshotsByProfileId: snapshots,
  };
}

export function parseWorkbenchProject(serialized: string): WorkbenchProjectV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized) as unknown;
  } catch {
    failProjectValidation(
      'project_json_invalid',
      '请选择本软件导出的未修改 JSON 项目文件；如文件损坏，请重新导出或从备份恢复。',
    );
  }
  return validateWorkbenchProject(parsed);
}

/** Shared validation for legacy JSON and bounded-page project archives. */
export function validateWorkbenchProject(parsed: unknown): WorkbenchProjectV1 {
  const root = requireRecord(parsed, 'project');
  if (root.schema !== WORKBENCH_PROJECT_SCHEMA) {
    failProjectValidation('unsupported_project_schema', PROJECT_STRUCTURE_RECOVERY);
  }
  // App versions are build provenance, not a scientific schema. Compatible
  // projects must remain openable across UI/build updates; strict validation
  // continues below for the project schema, settings, recipe, and canonical
  // data integrity.
  const savedAppVersion = requireNonemptyString(root.appVersion, 'project_appVersion');
  if (root.sourceFilesEmbedded !== false) {
    failProjectValidation('unsupported_embedded_source_contract', PROJECT_STRUCTURE_RECOVERY);
  }
  if (!Array.isArray(root.datasets)) {
    failProjectValidation('project_datasets_must_be_an_array', PROJECT_STRUCTURE_RECOVERY);
  }
  const projectCatalogVersion =
    hasOwn(root, 'presetCatalogVersion') && root.presetCatalogVersion !== undefined
      ? requireStringUnion(
          root.presetCatalogVersion,
          'project_presetCatalogVersion',
          ['1.0.0', '1.1.0'] as const,
        )
      : undefined;
  const settings = reviveWorkbenchSettings(root.settings);
  const datasets = root.datasets.map(reviveDataset);
  const recipe = preserveLegacyMaterialSnapshots(
    reviveOrMigrateWorkbenchRecipe(root),
    settings,
    datasets,
    projectCatalogVersion,
  );
  return {
    schema: WORKBENCH_PROJECT_SCHEMA,
    appVersion: savedAppVersion,
    savedAtIso: requireString(root.savedAtIso, 'project_savedAtIso'),
    sourceFilesEmbedded: false,
    ...(projectCatalogVersion !== undefined ? { presetCatalogVersion: projectCatalogVersion } : {}),
    settings,
    recipe,
    datasets,
  };
}
