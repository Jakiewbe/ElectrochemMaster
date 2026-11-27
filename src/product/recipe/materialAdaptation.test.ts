import { describe, expect, it } from 'vitest';

import type { NewareCanonicalDataset } from '../../adapters/neware/normalize';
import { buildDatasetRecipePlan, createDefaultWorkbenchRecipe, type WorkbenchRecipeV1 } from '../../app/recipe';
import { suggestMaterialProfilesFromElectrochemistry } from '../../science/materialPresets';
import {
  applyCellConfigurationAdaptation,
  detectProjectMaterialScope,
  getSphericalGeometryRecommendation,
  reconcileRecipeAfterFileImport,
  resolveGeometryForMaterialSwitch,
} from './materialAdaptation';

function makeGittDataset(
  hash: string,
  fileName: string,
  activeMassMg: number | null = 2.0,
): NewareCanonicalDataset {
  return {
    sourceFileHash: hash,
    canonicalDatasetHash: `canon-${hash}`,
    normalizationReceiptHash: `rcpt-${hash}`,
    warnings: [],
    metadata: { activeMassMg, remark: null },
    rows: [
      {
        sourceFileId: fileName,
        sourceFileHash: hash,
        elapsedTimeS: 0,
        voltageV: 3.8,
        currentA: 0,
        canonicalStepType: 'rest',
        analysisStepId: '1',
      },
      {
        sourceFileId: fileName,
        sourceFileHash: hash,
        elapsedTimeS: 600,
        voltageV: 3.6,
        currentA: -0.0002,
        canonicalStepType: 'discharge',
        analysisStepId: '2',
      },
      {
        sourceFileId: fileName,
        sourceFileHash: hash,
        elapsedTimeS: 1200,
        voltageV: 3.7,
        currentA: 0,
        canonicalStepType: 'rest',
        analysisStepId: '3',
      },
      {
        sourceFileId: fileName,
        sourceFileHash: hash,
        elapsedTimeS: 1800,
        voltageV: 3.9,
        currentA: 0.0002,
        canonicalStepType: 'charge',
        analysisStepId: '4',
      },
    ],
  } as unknown as NewareCanonicalDataset;
}

describe('material adaptation and electrochemical fingerprint suggestions', () => {
  it('suggests appropriate materials across 5 typical electrochemical curve fingerprints', () => {
    // 1. Primary discharge only (1.5-3.1V) -> CF1 / MnO2
    const cfxRows = [
      { voltageV: 3.1, currentA: 0, canonicalStepType: 'rest' },
      { voltageV: 2.35, currentA: -0.0002, canonicalStepType: 'discharge' },
      { voltageV: 1.55, currentA: -0.0002, canonicalStepType: 'discharge' },
    ];
    const cfxSug = suggestMaterialProfilesFromElectrochemistry(cfxRows);
    expect(cfxSug.isDischargeOnly).toBe(true);
    expect(cfxSug.suggestions[0]?.profileId).toBe('cf1');

    // 2. Bidirectional high-nickel layered cathode (2.8-4.3V) -> NCM811
    const ncmRows = [
      { voltageV: 2.85, currentA: -0.0003, canonicalStepType: 'discharge' },
      { voltageV: 3.75, currentA: 0, canonicalStepType: 'rest' },
      { voltageV: 4.3, currentA: 0.0003, canonicalStepType: 'charge' },
    ];
    expect(suggestMaterialProfilesFromElectrochemistry(ncmRows).suggestions[0]?.profileId).toBe('ncm811');

    // 3. ~3.4V flat plateau -> LFP
    const lfpRows = [
      { voltageV: 2.8, currentA: -0.0002, canonicalStepType: 'discharge' },
      { voltageV: 3.4, currentA: 0, canonicalStepType: 'rest' },
      { voltageV: 3.75, currentA: 0.0002, canonicalStepType: 'charge' },
    ];
    expect(suggestMaterialProfilesFromElectrochemistry(lfpRows).suggestions[0]?.profileId).toBe('lfp');

    // 4. Low-potential intercalation anode (0.02-1.5V) -> graphite
    const graphiteRows = [
      { voltageV: 0.02, currentA: -0.0002, canonicalStepType: 'discharge' },
      { voltageV: 0.18, currentA: 0, canonicalStepType: 'rest' },
      { voltageV: 1.45, currentA: 0.0002, canonicalStepType: 'charge' },
    ];
    expect(suggestMaterialProfilesFromElectrochemistry(graphiteRows).suggestions[0]?.profileId).toBe('graphite');

    // 5. ~1.55V plateau -> LTO
    const ltoRows = [
      { voltageV: 1.05, currentA: -0.0002, canonicalStepType: 'discharge' },
      { voltageV: 1.55, currentA: 0, canonicalStepType: 'rest' },
      { voltageV: 2.45, currentA: 0.0002, canonicalStepType: 'charge' },
    ];
    expect(suggestMaterialProfilesFromElectrochemistry(ltoRows).suggestions[0]?.profileId).toBe('lto');
  });

  it('adapts geometry on material switch without blocking active-mass planar fallback (A1)', () => {
    const base = createDefaultWorkbenchRecipe();

    // Particle material without R_s but with active mass -> stays planar so plots compute immediately
    const ncmPlanarFallback = resolveGeometryForMaterialSwitch(base, 'ncm811', { hasActiveMass: true });
    expect(ncmPlanarFallback.diffusionGeometryMode).toBe('planar_equivalent');
    expect(ncmPlanarFallback.geometryInputMode).toBe('diameter');
    expect(getSphericalGeometryRecommendation(ncmPlanarFallback, 'ncm811')).toEqual({
      recommended: true,
      typicalRadiusUm: 5,
      shortLabel: 'NCM811',
    });

    // Particle material without R_s and without active mass -> switches to spherical particle mode
    const ncmNoMass = resolveGeometryForMaterialSwitch(base, 'ncm811', { hasActiveMass: false });
    expect(ncmNoMass.diffusionGeometryMode).toBe('spherical_particle');
    expect(ncmNoMass.geometryInputMode).toBe('spherical_particle');

    // Particle material with existing R_s -> automatically switches to spherical particle mode
    const withRadius: WorkbenchRecipeV1 = { ...base, particleRadiusUm: 6 };
    const lfpSpherical = resolveGeometryForMaterialSwitch(withRadius, 'lfp', { hasActiveMass: true });
    expect(lfpSpherical.diffusionGeometryMode).toBe('spherical_particle');
    expect(lfpSpherical.geometryInputMode).toBe('spherical_particle');
    expect(getSphericalGeometryRecommendation(lfpSpherical, 'lfp')).toBeNull();

    // Switching back to conversion material -> returns to planar equivalent
    const backToCfx = resolveGeometryForMaterialSwitch(lfpSpherical, 'cf1', { hasActiveMass: true });
    expect(backToCfx.diffusionGeometryMode).toBe('planar_equivalent');
    expect(backToCfx.geometryInputMode).toBe('diameter');
  });

  it('preserves physical coatedSides when switching cell configuration', () => {
    const base = createDefaultWorkbenchRecipe();
    const full = applyCellConfigurationAdaptation(base, 'full_cell');
    expect(full.cellConfiguration).toBe('full_cell');
    expect(full.coatedSides).toBeUndefined();

    const doubled = { ...full, coatedSides: 2 as const };
    const half = applyCellConfigurationAdaptation(doubled, 'half_cell');
    expect(half.cellConfiguration).toBe('half_cell');
    expect(half.coatedSides).toBe(2);

    const three = applyCellConfigurationAdaptation(doubled, 'three_electrode');
    expect(three.cellConfiguration).toBe('three_electrode');
    expect(three.coatedSides).toBe(2);
  });

  it('reconciles empty import, unknown filename, and mixed-chemistry append (A2 + A3)', () => {
    const dsNcm = makeGittDataset('h1', 'NCM811-GITT-2mg.ndax', 2.0);
    const dsLfp = makeGittDataset('h2', 'LFP-GITT-3mg.ndax', 3.0);
    const dsUnknown = makeGittDataset('h3', '0.608mg-GITT-11_003_5.cex', 0.608);

    // Empty import of single recognized material with R_s pre-set -> adapts geometry cleanly
    const startWithRadius: WorkbenchRecipeV1 = { ...createDefaultWorkbenchRecipe(), particleRadiusUm: 5 };
    const afterNcm = reconcileRecipeAfterFileImport(
      startWithRadius,
      [{ canonical: dsNcm, classification: { analysisKind: 'gitt' } }],
      [{ canonical: dsNcm, classification: { analysisKind: 'gitt' } }],
      true,
    );
    expect(afterNcm.cfxSystem).toBeNull();
    expect(afterNcm.defaultMaterialProfileId).toBeNull();
    expect(afterNcm.diffusionGeometryMode).toBe('spherical_particle');

    // Generic filename stays unconfirmed (A2) instead of silently defaulting to CF1
    const afterUnknown = reconcileRecipeAfterFileImport(
      createDefaultWorkbenchRecipe(),
      [{ canonical: dsUnknown, classification: { analysisKind: 'gitt' } }],
      [{ canonical: dsUnknown, classification: { analysisKind: 'gitt' } }],
      true,
    );
    const unknownPlan = buildDatasetRecipePlan(dsUnknown, { analysisKind: 'gitt' }, afterUnknown);
    expect(unknownPlan.readyToAnalyze).toBe(false);
    expect(unknownPlan.resolved.material).toBeNull();
    expect(unknownPlan.blocking.map((b: { code: string }) => b.code)).toContain('material_profile_confirmation_required');

    // Appending LFP to a project locked to NCM811 switches cleanly to per-file mode while preserving NCM811
    const projectNcm: WorkbenchRecipeV1 = {
      ...createDefaultWorkbenchRecipe(),
      defaultMaterialProfileId: 'ncm811',
      cfxSystem: false,
    };
    const afterAppend = reconcileRecipeAfterFileImport(
      projectNcm,
      [
        { canonical: dsNcm, classification: { analysisKind: 'gitt' } },
        { canonical: dsLfp, classification: { analysisKind: 'gitt' } },
      ],
      [{ canonical: dsLfp, classification: { analysisKind: 'gitt' } }],
      false,
    );
    expect(afterAppend.defaultMaterialProfileId).toBeNull();
    expect(afterAppend.cfxSystem).toBeNull();
    expect(afterAppend.datasetSelectionsBySourceFileHash[dsNcm.sourceFileHash]?.materialConfirmation?.profileId).toBe('ncm811');

    const p1 = buildDatasetRecipePlan(dsNcm, { analysisKind: 'gitt' }, afterAppend);
    const p2 = buildDatasetRecipePlan(dsLfp, { analysisKind: 'gitt' }, afterAppend);
    expect(p1.resolved.material?.profileId).toBe('ncm811');
    expect(p2.resolved.material?.profileId).toBe('lfp');
    expect(detectProjectMaterialScope([{ plan: p1 }, { plan: p2 }]).isMixedChemistry).toBe(true);

    // Mixed import of CFx and NCM with 5 um radius keeps CFx planar and adapts NCM per file only
    const dsCfx = makeGittDataset('h-cfx', 'CFx-GITT-1mg.ndax', 1.0);
    const afterMixedRadius = reconcileRecipeAfterFileImport(
      { ...createDefaultWorkbenchRecipe(), particleRadiusUm: 5 },
      [
        { canonical: dsCfx, classification: { analysisKind: 'gitt' } },
        { canonical: dsNcm, classification: { analysisKind: 'gitt' } },
      ],
      [
        { canonical: dsCfx, classification: { analysisKind: 'gitt' } },
        { canonical: dsNcm, classification: { analysisKind: 'gitt' } },
      ],
      true,
    );
    expect(afterMixedRadius.geometryInputMode).toBe('diameter');
    expect(buildDatasetRecipePlan(dsCfx, { analysisKind: 'gitt' }, afterMixedRadius).resolved.diffusionGeometryMode).toBe('planar_equivalent');
    expect(buildDatasetRecipePlan(dsNcm, { analysisKind: 'gitt' }, afterMixedRadius).resolved.diffusionGeometryMode).toBe('spherical_particle');
  });
});
