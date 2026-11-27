import { describe, expect, it } from 'vitest';

import type { GeometryInputV1, MaterialPresetV1 } from './contracts';
import {
  assessActiveMassConsistency,
  calculateEquivalentThickness,
  calculateTheoreticalQrefAh,
  CF1_MATERIAL_PRESET_V1,
  createCf1MaterialPreset,
} from './material';
import {
  createPresetFromProfileId,
  formatDiffusivitySymbol,
  getMaterialProfileById,
  inferMaterialProfileFromText,
  listBuiltinMaterialProfiles,
  resolveMobileIon,
  suggestMaterialProfilesFromTextHints,
} from './materialPresets';

const geometry: GeometryInputV1 = {
  activeMassG: 0.001,
  electrodeDiameterCm: 1,
  activeMassStandardUncertaintyG: 0.000_001,
  electrodeDiameterStandardUncertaintyCm: 0.001,
};

function approvedMaterial(overrides: Partial<MaterialPresetV1> = {}): MaterialPresetV1 {
  return {
    materialPresetId: 'TEST',
    materialFamily: 'custom',
    displayName: 'Test material',
    molarMassGPerMol: 10,
    densityGPerCm3: 2,
    densitySource: 'measured on sample batch',
    densityMethod: 'helium pycnometry',
    densityStandardUncertainty: 0.01,
    molarVolumeCm3PerMol: 5,
    molarVolumeAuthority: 'derived_from_density',
    theoreticalSpecificCapacityMahPerG: null,
    presetVersion: '1.0.0',
    userOverridden: false,
    ...overrides,
  };
}

describe('CF1 material preset', () => {
  it('records the user-provided density without inventing method or uncertainty', () => {
    expect(CF1_MATERIAL_PRESET_V1.molarMassGPerMol).toBe(31.01);
    expect(CF1_MATERIAL_PRESET_V1.theoreticalSpecificCapacityMahPerG).toBe(865);
    expect(CF1_MATERIAL_PRESET_V1.densityGPerCm3).toBe(2.25);
    expect(CF1_MATERIAL_PRESET_V1.densitySource).toBe('user_provided_value_2026-07-17');
    expect(CF1_MATERIAL_PRESET_V1.densityMethod).toBeNull();
    expect(CF1_MATERIAL_PRESET_V1.densityStandardUncertainty).toBeNull();
    expect(CF1_MATERIAL_PRESET_V1.userOverridden).toBe(true);
    expect(CF1_MATERIAL_PRESET_V1.presetVersion).toBe('1.0.0-beta.1');
    expect(createCf1MaterialPreset()).not.toBe(CF1_MATERIAL_PRESET_V1);
    expect(calculateTheoreticalQrefAh(createCf1MaterialPreset(), 0.001)).toBeCloseTo(0.000_865, 15);
  });

  it('limits CF1 geometry to review while method and uncertainty remain unknown', () => {
    const result = calculateEquivalentThickness(createCf1MaterialPreset(), geometry);
    expect(result.calculationState).toBe('computed');
    expect(result.qcStatus).toBe('review');
    expect(result.qcCodes).toEqual(expect.arrayContaining(['density_method_missing', 'density_uncertainty_unknown']));
    expect(result.activeMaterialEquivalentThicknessCm).toBeCloseTo(
      geometry.activeMassG / (2.25 * Math.PI * 0.5 ** 2),
      15,
    );
  });
});

describe('equivalent active-material thickness', () => {
  it('uses single-face geometric area and propagates independent input uncertainties', () => {
    const material = approvedMaterial();
    const result = calculateEquivalentThickness(material, geometry);
    const expectedLength = geometry.activeMassG / (2 * Math.PI * 0.5 ** 2);
    const expectedRelativeUncertainty = Math.sqrt((0.000_001 / 0.001) ** 2 + (2 * 0.001) ** 2 + (0.01 / 2) ** 2);

    expect(result.calculationState).toBe('computed');
    expect(result.qcStatus).toBe('valid');
    expect(result.singleFaceAreaCm2).toBeCloseTo(Math.PI * 0.5 ** 2, 15);
    expect(result.activeMaterialEquivalentThicknessCm).toBeCloseTo(expectedLength, 15);
    expect(result.relativeEquivalentThicknessUncertainty).toBeCloseTo(expectedRelativeUncertainty, 15);
    expect(result.equivalentThicknessStandardUncertaintyCm).toBeCloseTo(
      expectedLength * expectedRelativeUncertainty,
      15,
    );
  });

  it('reviews a 2-5% derived molar-volume inconsistency and rejects one above 5%', () => {
    const review = calculateEquivalentThickness(approvedMaterial({ molarVolumeCm3PerMol: 5.2 }), geometry);
    expect(review.qcStatus).toBe('review');
    expect(review.molarVolumeConsistencyRatio).toBeCloseTo(0.04);
    expect(review.activeMaterialEquivalentThicknessCm).not.toBeNull();

    const rejected = calculateEquivalentThickness(approvedMaterial({ molarVolumeCm3PerMol: 5.3 }), geometry);
    expect(rejected.qcStatus).toBe('rejected');
    expect(rejected.activeMaterialEquivalentThicknessCm).toBeNull();
  });

  it('honors an explicit molar-volume override but makes the mismatch and unknown uncertainty reviewable', () => {
    const result = calculateEquivalentThickness(
      approvedMaterial({ molarVolumeAuthority: 'explicit_override', molarVolumeCm3PerMol: 6 }),
      geometry,
    );
    expect(result.calculationState).toBe('computed');
    expect(result.qcStatus).toBe('review');
    expect(result.qcCodes).toEqual(
      expect.arrayContaining(['molar_volume_explicit_override_mismatch', 'molar_volume_uncertainty_unknown']),
    );
    expect(result.activeMaterialEquivalentThicknessCm).toBeCloseTo(
      (geometry.activeMassG * 6) / (10 * Math.PI * 0.5 ** 2),
    );
  });
});

describe('mass evidence', () => {
  it('requires manual resolution when evidence differs by more than max(0.01 mg, 1%)', () => {
    const consistent = assessActiveMassConsistency(0.001, [{ source: 'remark', valueG: 0.001_009 }]);
    expect(consistent.qcStatus).toBe('valid');
    expect(consistent.toleranceG).toBe(0.000_01);

    const conflict = assessActiveMassConsistency(0.001, [
      { source: 'filename', valueG: 0.001 },
      { source: 'neware_remark', valueG: 0.001_02 },
    ]);
    expect(conflict.calculationState).toBe('not_computable');
    expect(conflict.qcStatus).toBe('rejected');
    expect(conflict.conflictingSources).toEqual(['neware_remark']);
  });
});

describe('multi-chemistry material presets and double-sided geometry', () => {
  it('preserves CF1_MATERIAL_PRESET_V1 exact keys so config hashes remain invariant', () => {
    expect(Object.keys(CF1_MATERIAL_PRESET_V1).sort()).toEqual([
      'densityGPerCm3',
      'densityMethod',
      'densitySource',
      'densityStandardUncertainty',
      'displayName',
      'materialFamily',
      'materialPresetId',
      'molarMassGPerMol',
      'molarVolumeAuthority',
      'molarVolumeCm3PerMol',
      'presetVersion',
      'theoreticalSpecificCapacityMahPerG',
      'userOverridden',
    ]);
    expect(Object.keys(createCf1MaterialPreset())).toEqual(Object.keys(CF1_MATERIAL_PRESET_V1));
    expect(resolveMobileIon(CF1_MATERIAL_PRESET_V1)).toBe('Li+');
  });

  it('registers all 23 built-in material profiles across 6 Chinese groups', () => {
    const profiles = listBuiltinMaterialProfiles();
    const groups = new Set(profiles.map((profile) => profile.group));
    expect(groups).toEqual(
      new Set([
        '一次转化体系',
        '锂电正极',
        '锂电负极',
        '钠电体系',
        '固态·转化·多价水系',
        '自定义',
      ]),
    );
    expect(profiles).toHaveLength(23);
    expect(getMaterialProfileById('ncm811')?.preset.molarMassGPerMol).toBe(97.28);
    expect(getMaterialProfileById('lfp')?.preset.twoPhaseDominant).toBe(true);
    expect(getMaterialProfileById('hard_carbon')?.preset.mobileIon).toBe('Na+');
    expect(getMaterialProfileById('zn_cathode')?.preset.mobileIon).toBe('Zn2+');
    expect(getMaterialProfileById('nonexistent')).toBeNull();
  });

  it('recomputes derived molar volume when overrides alter molar mass or density', () => {
    const overridden = createPresetFromProfileId('ncm811', {
      densityGPerCm3: 4.5,
    });
    expect(overridden.molarVolumeCm3PerMol).toBeCloseTo(97.28 / 4.5, 12);
    expect(overridden.userOverridden).toBe(true);
    expect(createPresetFromProfileId('cf1')).toEqual(CF1_MATERIAL_PRESET_V1);
  });

  it('infers unambiguous material profiles from filenames/remarks and rejects ambiguity', () => {
    expect(inferMaterialProfileFromText('ModCFx-GITT-1.00mg.ndax')).toBe('mod_cf1_reference');
    expect(inferMaterialProfileFromText('CFx-GITT-200mA.ndax')).toBe('cf1');
    expect(inferMaterialProfileFromText('NCM811_0.1C_GITT.ndax')).toBe('ncm811');
    expect(inferMaterialProfileFromText('cell-811-gitt.ndax')).toBeNull();
    expect(inferMaterialProfileFromText('sample_811_GITT_2mg.csv')).toBeNull();
    expect(inferMaterialProfileFromText('ASSB_GITT_2mg.csv')).toBeNull();
    expect(suggestMaterialProfilesFromTextHints('sample_811_GITT_2mg.csv').map((s) => s.profileId)).toContain('ncm811');
    expect(suggestMaterialProfilesFromTextHints('ASSB_GITT_2mg.csv').map((s) => s.profileId)).toContain('assb_cathode');
    expect(inferMaterialProfileFromText('LFP_3.4V_pulse.ndax')).toBe('lfp');
    expect(inferMaterialProfileFromText('LiFePO4-GITT.ndax')).toBe('lfp');
    expect(inferMaterialProfileFromText('LMFP_high_voltage.ndax')).toBe('lmfp');
    expect(inferMaterialProfileFromText('Graphite_0.08V_GITT.ndax')).toBe('graphite');
    expect(inferMaterialProfileFromText('人造石墨负极.ndax')).toBe('graphite');
    expect(inferMaterialProfileFromText('Si-C_anode.ndax')).toBe('si_c');
    expect(inferMaterialProfileFromText('硅碳负极测试.ndax')).toBe('si_c');
    expect(inferMaterialProfileFromText('LTO-halfcell.ndax')).toBe('lto');
    expect(inferMaterialProfileFromText('Hard Carbon Na-ion.ndax')).toBe('hard_carbon');
    expect(inferMaterialProfileFromText('HC_Na_0.05C.ndax')).toBe('hard_carbon');
    expect(inferMaterialProfileFromText('硬碳钠电.ndax')).toBe('hard_carbon');
    expect(inferMaterialProfileFromText('NVP_cathode.ndax')).toBe('na_nvp');
    expect(inferMaterialProfileFromText('NFPP_pulse.ndax')).toBe('na_nfpp');
    expect(inferMaterialProfileFromText('Zn-MnO2-aqueous.ndax')).toBe('zn_cathode');
    expect(inferMaterialProfileFromText('水系锌电池正极.ndax')).toBe('zn_cathode');
    expect(inferMaterialProfileFromText('NCM811_vs_LFP.ndax')).toBeNull();
    expect(suggestMaterialProfilesFromTextHints('NCM811_vs_LFP.ndax').map((s) => s.profileId)).toEqual(['lfp', 'ncm811']);
    expect(inferMaterialProfileFromText('sample-B-1.00mg.ndax')).toBeNull();
  });

  it('formats ion-specific diffusivity symbols for plain, UI, and Origin outputs', () => {
    expect(formatDiffusivitySymbol('Li+', 'plain')).toBe('D_Li');
    expect(formatDiffusivitySymbol('Li+', 'ui')).toBe('D_Li⁺');
    expect(formatDiffusivitySymbol('Li+', 'origin')).toBe('\\i(D)\\-(Li\\+(+))');
    expect(formatDiffusivitySymbol('Na+', 'plain')).toBe('D_Na');
    expect(formatDiffusivitySymbol('Na+', 'ui')).toBe('D_Na⁺');
    expect(formatDiffusivitySymbol('Na+', 'origin')).toBe('\\i(D)\\-(Na\\+(+))');
    expect(formatDiffusivitySymbol('Zn2+', 'plain')).toBe('D_Zn');
    expect(formatDiffusivitySymbol('Zn2+', 'ui')).toBe('D_Zn²⁺');
    expect(formatDiffusivitySymbol('Zn2+', 'origin')).toBe('\\i(D)\\-(Zn\\+(2+))');
    expect(formatDiffusivitySymbol('app', 'ui')).toBe('D_app');
    expect(formatDiffusivitySymbol('app', 'origin')).toBe('\\i(D)\\-(app)');
  });

  it('halves equivalent thickness for double-sided coating while preserving singleFaceAreaCm2', () => {
    const material = approvedMaterial();
    const single = calculateEquivalentThickness(material, geometry, 1);
    const double = calculateEquivalentThickness(material, geometry, 2);
    expect(double.singleFaceAreaCm2).toBeCloseTo(single.singleFaceAreaCm2 as number, 15);
    expect(double.activeMaterialEquivalentThicknessCm).toBeCloseTo(
      (single.activeMaterialEquivalentThicknessCm as number) / 2,
      15,
    );
  });
});
