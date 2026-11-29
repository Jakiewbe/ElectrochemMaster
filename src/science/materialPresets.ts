import type {
  DiffusionGeometryModeV1,
  MaterialFamilyV1,
  MaterialPresetV1,
  MobileIonSpeciesV1,
} from './contracts';
import {
  CF1_MATERIAL_PRESET_V1,
  createCf1MaterialPreset,
  createLayeredOxidePreset,
} from './material';

export const MATERIAL_PRESET_CATALOG_VERSION = '1.1.0' as const;

export type BuiltinMaterialProfileIdV1 =
  | 'cf1'
  | 'mod_cf1_reference'
  | 'mno2_primary'
  | 'ncm811'
  | 'ncm622'
  | 'ncm523'
  | 'lco'
  | 'lmo'
  | 'li_rich_mn'
  | 'lfp'
  | 'lmfp'
  | 'graphite'
  | 'si_c'
  | 'lto'
  | 'na_layered_o3'
  | 'na_nvp'
  | 'na_nfpp'
  | 'na_prussian_white'
  | 'hard_carbon'
  | 'assb_cathode'
  | 'li_s_cathode'
  | 'zn_cathode'
  | 'zn_v2o5'
  | 'custom';

export type MaterialProfileGroupV1 =
  | '一次转化体系'
  | '锂电正极'
  | '锂电负极'
  | '钠电体系'
  | '固态·转化·多价水系'
  | '自定义';

export type MaterialProfileDefinitionV1 = {
  profileId: BuiltinMaterialProfileIdV1;
  group: MaterialProfileGroupV1;
  shortLabel: string;
  compactLabel?: string;
  preset: MaterialPresetV1;
  aliases: string[];
  recommendedGeometry: DiffusionGeometryModeV1;
  typicalParticleRadiusUm?: number | null;
  notes: string;
};

type LiteraturePresetSpec = {
  materialPresetId: string;
  materialFamily: MaterialFamilyV1;
  displayName: string;
  molarMassGPerMol: number;
  densityGPerCm3: number;
  theoreticalSpecificCapacityMahPerG: number;
  mobileIon: MobileIonSpeciesV1;
  electrodeRole: MaterialPresetV1['electrodeRole'];
  presetVersion?: string;
  twoPhaseDominant?: boolean;
  whModelApplicability?: MaterialPresetV1['whModelApplicability'];
  whInterpretationScope?: MaterialPresetV1['whInterpretationScope'];
  userOverridden?: boolean;
  densitySource?: string;
  densityMethod?: string | null;
};

function makeLiteraturePreset(spec: LiteraturePresetSpec): MaterialPresetV1 {
  return {
    materialPresetId: spec.materialPresetId,
    materialFamily: spec.materialFamily,
    displayName: spec.displayName,
    molarMassGPerMol: spec.molarMassGPerMol,
    densityGPerCm3: spec.densityGPerCm3,
    densitySource: spec.densitySource ?? 'literature_standard_reference',
    densityMethod: spec.densityMethod === undefined ? 'reference_literature_preset' : spec.densityMethod,
    densityStandardUncertainty: null,
    molarVolumeCm3PerMol: spec.molarMassGPerMol / spec.densityGPerCm3,
    molarVolumeAuthority: 'derived_from_density',
    theoreticalSpecificCapacityMahPerG: spec.theoreticalSpecificCapacityMahPerG,
    presetVersion: spec.presetVersion ?? '1.0.0',
    userOverridden: spec.userOverridden ?? false,
    mobileIon: spec.mobileIon,
    electrodeRole: spec.electrodeRole,
    ...(spec.twoPhaseDominant !== undefined ? { twoPhaseDominant: spec.twoPhaseDominant } : {}),
    ...(spec.whModelApplicability !== undefined
      ? { whModelApplicability: spec.whModelApplicability }
      : {}),
    ...(spec.whInterpretationScope !== undefined
      ? { whInterpretationScope: spec.whInterpretationScope }
      : {}),
  };
}

const BUILTIN_MATERIAL_PROFILES: readonly MaterialProfileDefinitionV1[] = [
  // 一次转化体系
  {
    profileId: 'cf1',
    group: '一次转化体系',
    shortLabel: 'CF₁',
    compactLabel: '参考密度 2.25 g/cm³',
    preset: CF1_MATERIAL_PRESET_V1,
    aliases: ['cf1', 'cfx', 'cf_x', 'cf-1', '氟化碳'],
    recommendedGeometry: 'planar_equivalent',
    typicalParticleRadiusUm: null,
    notes: '项目冻结 CF₁ 比较参考体系（沿用用户参考密度 2.25 g/cm³）；WH 扩散值仅作体系内比较指标。',
  },
  {
    profileId: 'mod_cf1_reference',
    group: '一次转化体系',
    shortLabel: '改性 CF₁ (参考)',
    compactLabel: '沿用 CF₁ 参考口径',
    preset: makeLiteraturePreset({
      materialPresetId: 'MOD_CF1_REFERENCE_V1',
      materialFamily: 'cfx_conversion',
      displayName: '改性 CF₁（沿用 CF₁ 参考常数；比较口径）',
      molarMassGPerMol: 31.01,
      densityGPerCm3: 2.25,
      theoreticalSpecificCapacityMahPerG: 865,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      userOverridden: true,
      densitySource: 'user_provided_value_2026-07-17',
      densityMethod: null,
    }),
    aliases: ['mod_cf1', 'mod-cf1', 'modcf1', 'mod_cfx', 'mod-cfx', 'modcfx', '改性cfx', '改性cf1', '改性氟化碳'],
    recommendedGeometry: 'planar_equivalent',
    typicalParticleRadiusUm: null,
    notes: '改性氟化碳样品沿用 CF₁ 参考常数进行同口径比较；不代表改性样品实测真密度。',
  },
  {
    profileId: 'mno2_primary',
    group: '一次转化体系',
    shortLabel: 'MnO₂ (一次)',
    preset: makeLiteraturePreset({
      materialPresetId: 'MNO2_PRIMARY_V1',
      materialFamily: 'primary_conversion',
      displayName: 'MnO₂（一次 Li/MnO₂ 体系）',
      molarMassGPerMol: 86.94,
      densityGPerCm3: 5.03,
      theoreticalSpecificCapacityMahPerG: 308,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      presetVersion: '1.1.0',
      twoPhaseDominant: true,
    }),
    aliases: ['mno2_primary', 'li-mno2', 'li/mno2', 'mno2', '二氧化锰'],
    recommendedGeometry: 'planar_equivalent',
    typicalParticleRadiusUm: null,
    notes: '一次锂/二氧化锰（β/γ-MnO₂ 参考密度 5.03 g/cm³），~2.8–3.0 V 平台常伴随相变或不可逆还原，WH 仅作表观传输指标。',
  },

  // 锂电正极
  {
    profileId: 'ncm811',
    group: '锂电正极',
    shortLabel: 'NCM811',
    compactLabel: 'LiNi₀.₈Co₀.₁Mn₀.₁O₂',
    preset: createLayeredOxidePreset('NCM811'),
    aliases: ['ncm811', 'nmc811', '811'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 5,
    notes: '高镍三元层状正极，单相固溶嵌入主导，推荐球形颗粒口径或平面等效厚度口径。',
  },
  {
    profileId: 'ncm622',
    group: '锂电正极',
    shortLabel: 'NCM622',
    compactLabel: 'LiNi₀.₆Co₀.₂Mn₀.₂O₂',
    preset: createLayeredOxidePreset('NCM622'),
    aliases: ['ncm622', 'nmc622', '622'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 5,
    notes: '中镍三元层状正极，单相固溶嵌入，适用 Weppner–Huggins 化学扩散系数模型。',
  },
  {
    profileId: 'ncm523',
    group: '锂电正极',
    shortLabel: 'NCM523',
    compactLabel: 'LiNi₀.₅Co₀.₂Mn₀.₃O₂',
    preset: createLayeredOxidePreset('NCM523'),
    aliases: ['ncm523', 'nmc523', '523'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 5,
    notes: '常规三元层状正极，单相固溶嵌入主导。',
  },
  {
    profileId: 'lco',
    group: '锂电正极',
    shortLabel: 'LCO',
    compactLabel: 'LiCoO₂',
    preset: createLayeredOxidePreset('LCO'),
    aliases: ['lco', 'licoo2', '钴酸锂'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 6,
    notes: '钴酸锂层状正极，主体固溶嵌入区间适用 WH 化学扩散系数。',
  },
  {
    profileId: 'lmo',
    group: '锂电正极',
    shortLabel: 'LMO',
    compactLabel: 'LiMn₂O₄',
    preset: createLayeredOxidePreset('LMO'),
    aliases: ['lmo', 'limn2o4', '锰酸锂'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 4,
    notes: '尖晶石锰酸锂三维锂离子通道正极；~4.0–4.15 V 存在立方-立方两相相变台阶，默认按模型受限表观输运判读。',
  },
  {
    profileId: 'li_rich_mn',
    group: '锂电正极',
    shortLabel: '富锂锰基',
    compactLabel: 'Li-rich Mn-based',
    preset: makeLiteraturePreset({
      materialPresetId: 'LI_RICH_MN_V1',
      materialFamily: 'layered_insertion',
      displayName: '富锂锰基 (Li-rich Mn-based)',
      molarMassGPerMol: 88.5,
      densityGPerCm3: 4.2,
      theoreticalSpecificCapacityMahPerG: 280,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      presetVersion: '1.1.0',
      whModelApplicability: 'limited',
      whInterpretationScope: 'model_dependent_apparent_transport',
    }),
    aliases: ['li_rich_mn', 'li-rich', 'lirich', 'llo', '富锂锰基', '富锂'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 4,
    notes: '富锂锰基层状正极；高电位（>4.4 V）氧阴离子氧化还原、过渡金属迁移与显著电压滞后偏离理想单相扩散，默认模型受限。',
  },
  {
    profileId: 'lfp',
    group: '锂电正极',
    shortLabel: 'LFP',
    compactLabel: 'LiFePO₄',
    preset: makeLiteraturePreset({
      materialPresetId: 'LFP_V1',
      materialFamily: 'two_phase_insertion',
      displayName: 'LFP (LiFePO₄)',
      molarMassGPerMol: 157.76,
      densityGPerCm3: 3.6,
      theoreticalSpecificCapacityMahPerG: 170,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      twoPhaseDominant: true,
    }),
    aliases: ['lfp', 'lifepo4', '磷酸铁锂'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 0.25,
    notes: '橄榄石磷酸铁锂，3.4 V 两相共存平台区 ΔEs 极小，需结合极化过电位与表观内阻综合判读。',
  },
  {
    profileId: 'lmfp',
    group: '锂电正极',
    shortLabel: 'LMFP',
    compactLabel: 'LiMnₓFe₁₋ₓPO₄',
    preset: makeLiteraturePreset({
      materialPresetId: 'LMFP_V1',
      materialFamily: 'two_phase_insertion',
      displayName: 'LMFP (LiMnₓFe₁₋ₓPO₄)',
      molarMassGPerMol: 156.92,
      densityGPerCm3: 3.55,
      theoreticalSpecificCapacityMahPerG: 171,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      twoPhaseDominant: true,
    }),
    aliases: ['lmfp', 'limnfepo4', '磷酸锰铁锂'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 0.3,
    notes: '磷酸锰铁锂存在 Fe²⁺/³⁺ 与 Mn²⁺/³⁺ 双平台两相行为，WH 扩散系数受平台效应影响显著。',
  },

  // 锂电负极
  {
    profileId: 'graphite',
    group: '锂电负极',
    shortLabel: '石墨 (LiC₆)',
    preset: makeLiteraturePreset({
      materialPresetId: 'GRAPHITE_V1',
      materialFamily: 'staged_insertion',
      displayName: '石墨负极 (Graphite / LiC₆)',
      molarMassGPerMol: 72.07,
      densityGPerCm3: 2.26,
      theoreticalSpecificCapacityMahPerG: 372,
      mobileIon: 'Li+',
      electrodeRole: 'anode',
      twoPhaseDominant: true,
    }),
    aliases: ['graphite', 'lic6', '石墨', '人造石墨', '天然石墨'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 8,
    notes: '石墨阶梯插层负极，低电位多级相变平台（~0.08–0.20 V）导致 ΔEs 接近平台平坦区。',
  },
  {
    profileId: 'si_c',
    group: '锂电负极',
    shortLabel: '硅碳 (Si/C)',
    compactLabel: 'Si/C 复合负极',
    preset: makeLiteraturePreset({
      materialPresetId: 'SI_C_V1',
      materialFamily: 'alloying_composite',
      displayName: '硅碳复合负极 (Si/C)',
      molarMassGPerMol: 45.0,
      densityGPerCm3: 2.28,
      theoreticalSpecificCapacityMahPerG: 1200,
      mobileIon: 'Li+',
      electrodeRole: 'anode',
    }),
    aliases: ['si_c', 'si-c', 'si/c', 'sic', 'silicon-carbon', '硅碳', '氧化亚硅'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 5,
    notes: '硅碳合金化复合负极，伴随体积膨胀与相变滞后，WH 扩散值为模型依赖表观传输系数。',
  },
  {
    profileId: 'lto',
    group: '锂电负极',
    shortLabel: 'LTO',
    compactLabel: 'Li₄Ti₅O₁₂',
    preset: makeLiteraturePreset({
      materialPresetId: 'LTO_V1',
      materialFamily: 'two_phase_insertion',
      displayName: 'LTO (Li₄Ti₅O₁₂)',
      molarMassGPerMol: 459.1,
      densityGPerCm3: 3.47,
      theoreticalSpecificCapacityMahPerG: 175,
      mobileIon: 'Li+',
      electrodeRole: 'anode',
      twoPhaseDominant: true,
    }),
    aliases: ['lto', 'li4ti5o12', '钛酸锂'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 0.5,
    notes: '钛酸锂零应变两相嵌入负极（~1.55 V 平台），平台区 ΔEs 极小时应参考极化过电位与表观内阻。',
  },

  // 钠电体系
  {
    profileId: 'na_layered_o3',
    group: '钠电体系',
    shortLabel: '钠电 O3 层状氧化物',
    compactLabel: 'O3 层状正极',
    preset: makeLiteraturePreset({
      materialPresetId: 'NA_LAYERED_O3_V1',
      materialFamily: 'layered_insertion',
      displayName: '钠电 O3 层状氧化物正极',
      molarMassGPerMol: 111.48,
      densityGPerCm3: 4.6,
      theoreticalSpecificCapacityMahPerG: 240,
      mobileIon: 'Na+',
      electrodeRole: 'cathode',
      presetVersion: '1.1.0',
      whModelApplicability: 'limited',
      whInterpretationScope: 'model_dependent_apparent_transport',
    }),
    aliases: ['na_layered_o3', 'na-o3', 'o3-na', 'nfm', 'nfmo', '钠电层状', 'o3层状'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 5,
    notes: '钠离子 O3 型层状氧化物参考（按 O3-NaNFM111 一电子理论 240 mAh/g）；充放电伴随多步 O3↔P3 相变平台，默认模型受限。',
  },
  {
    profileId: 'na_nvp',
    group: '钠电体系',
    shortLabel: 'NVP (磷酸钒钠)',
    compactLabel: 'Na₃V₂(PO₄)₃',
    preset: makeLiteraturePreset({
      materialPresetId: 'NA_NVP_V1',
      materialFamily: 'two_phase_insertion',
      displayName: 'NVP (Na₃V₂(PO₄)₃)',
      molarMassGPerMol: 455.77,
      densityGPerCm3: 3.16,
      theoreticalSpecificCapacityMahPerG: 117.6,
      mobileIon: 'Na+',
      electrodeRole: 'cathode',
      twoPhaseDominant: true,
    }),
    aliases: ['na_nvp', 'nvp', 'na3v2(po4)3', '磷酸钒钠'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 0.5,
    notes: 'NASICON 结构磷酸钒钠正极，存在明显 3.4 V 两相平台特征（载流子 Na⁺）。',
  },
  {
    profileId: 'na_nfpp',
    group: '钠电体系',
    shortLabel: 'NFPP',
    compactLabel: 'Na₄Fe₃(PO₄)₂P₂O₇',
    preset: makeLiteraturePreset({
      materialPresetId: 'NA_NFPP_V1',
      materialFamily: 'polyanion_solid_solution',
      displayName: 'NFPP (Na₄Fe₃(PO₄)₂P₂O₇)',
      molarMassGPerMol: 623.38,
      densityGPerCm3: 3.29,
      theoreticalSpecificCapacityMahPerG: 129,
      mobileIon: 'Na+',
      electrodeRole: 'cathode',
      presetVersion: '1.1.0',
      whModelApplicability: 'supported',
      whInterpretationScope: 'solid_state_chemical_diffusivity',
    }),
    aliases: ['na_nfpp', 'nfpp', 'na4fe3(po4)2p2o7', '焦磷酸磷酸铁钠'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 0.4,
    notes: '3D 混合聚阴离子焦磷酸磷酸铁钠（正交 Pn2₁a 晶体密度 ~3.29 g/cm³，3e⁻ 129 mAh/g），以低应变（<4%）单相固溶反应为主。',
  },
  {
    profileId: 'na_prussian_white',
    group: '钠电体系',
    shortLabel: '普鲁士白',
    compactLabel: 'Prussian White',
    preset: makeLiteraturePreset({
      materialPresetId: 'NA_PRUSSIAN_WHITE_V1',
      materialFamily: 'two_phase_insertion',
      displayName: '普鲁士白 (Prussian White)',
      molarMassGPerMol: 313.78,
      densityGPerCm3: 1.95,
      theoreticalSpecificCapacityMahPerG: 170.8,
      mobileIon: 'Na+',
      electrodeRole: 'cathode',
      presetVersion: '1.1.0',
      twoPhaseDominant: true,
    }),
    aliases: ['na_prussian_white', 'prussian_white', 'prussian-white', '普鲁士白'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 1.5,
    notes: '无水化学计量普鲁士白 Na₂Fe[Fe(CN)₆] 参考（2e⁻ 170.8 mAh/g，骨架密度 ~1.95 g/cm³）；~3.0–3.3 V 平台具两相特征，含水或缺陷样品请实测覆写。',
  },
  {
    profileId: 'hard_carbon',
    group: '钠电体系',
    shortLabel: '硬碳 (HC)',
    compactLabel: 'Hard Carbon 负极',
    preset: makeLiteraturePreset({
      materialPresetId: 'HARD_CARBON_V1',
      materialFamily: 'disordered_carbon',
      displayName: '硬碳负极 (Hard Carbon)',
      molarMassGPerMol: 12.01,
      densityGPerCm3: 1.55,
      theoreticalSpecificCapacityMahPerG: 300,
      mobileIon: 'Na+',
      electrodeRole: 'anode',
      twoPhaseDominant: true,
    }),
    aliases: ['hard_carbon', 'hard-carbon', 'hard carbon', 'hc', '硬碳'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 6,
    notes: '钠电无序硬碳负极（载流子 Na⁺），高电位斜坡吸附与低电位闭孔填充/准金属钠团簇双机制并存；低压平台提示用于辅助筛选，不等同经典晶体两相共存。',
  },

  // 固态·转化·多价水系
  {
    profileId: 'assb_cathode',
    group: '固态·转化·多价水系',
    shortLabel: '全固态复合正极',
    compactLabel: 'ASSB Composite',
    preset: makeLiteraturePreset({
      materialPresetId: 'ASSB_CATHODE_V1',
      materialFamily: 'solid_state_composite',
      displayName: '全固态复合正极 (ASSB Composite)',
      molarMassGPerMol: 97.28,
      densityGPerCm3: 4.75,
      theoreticalSpecificCapacityMahPerG: 200,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
    }),
    aliases: ['assb_cathode', 'assb', 'all-solid-state', '全固态', '固态正极'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 4,
    notes: '全固态复合正极（默认按 NCM811 活性相常数与 200 mAh/g 可逆容量参考）；受固-固有效接触面积与化学-力学脱接触限制，仅作表观动力学参考，请记录实际活性相与接触条件。',
  },
  {
    profileId: 'li_s_cathode',
    group: '固态·转化·多价水系',
    shortLabel: '锂硫正极 (Li-S)',
    compactLabel: 'Sulfur / Li₂S',
    preset: makeLiteraturePreset({
      materialPresetId: 'LI_S_CATHODE_V1',
      materialFamily: 'dissolution_conversion',
      displayName: '锂硫正极 (Sulfur / Li₂S)',
      molarMassGPerMol: 32.06,
      densityGPerCm3: 2.07,
      theoreticalSpecificCapacityMahPerG: 1675,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      presetVersion: '1.1.0',
      twoPhaseDominant: true,
      whModelApplicability: 'limited',
      whInterpretationScope: 'comparative_index_only',
    }),
    aliases: ['li_s_cathode', 'li-s', 'li/s', 'lithium-sulfur', '锂硫'],
    recommendedGeometry: 'planar_equivalent',
    typicalParticleRadiusUm: null,
    notes: '锂硫多步液相溶解-沉积转化正极，受多硫化物穿梭、静置自放电与成核过电位影响，WH 仅作同条件表观比较指标。',
  },
  {
    profileId: 'zn_cathode',
    group: '固态·转化·多价水系',
    shortLabel: '水系锌电 MnO₂',
    compactLabel: 'Zn/MnO₂ (Zn²⁺/H⁺)',
    preset: makeLiteraturePreset({
      materialPresetId: 'ZN_CATHODE_V1',
      materialFamily: 'multivalent_insertion',
      displayName: '水系锌电 MnO₂ 正极 (Zn²⁺/H⁺)',
      molarMassGPerMol: 86.94,
      densityGPerCm3: 5.03,
      theoreticalSpecificCapacityMahPerG: 308,
      mobileIon: 'Zn2+',
      electrodeRole: 'cathode',
      presetVersion: '1.1.0',
      whModelApplicability: 'limited',
      whInterpretationScope: 'model_dependent_apparent_transport',
    }),
    aliases: ['zn_cathode', 'zn-mno2', 'zn/mno2', '锌锰'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 0.5,
    notes: '水系锌电 MnO₂ 正极（默认 β/γ-MnO₂ 参考密度 5.03 g/cm³，1e⁻ 308 mAh/g；δ-MnO₂ 请覆写密度）；含 H⁺/Zn²⁺ 共嵌及副产物沉积，WH 仅作表观输运指标。',
  },
  {
    profileId: 'zn_v2o5',
    group: '固态·转化·多价水系',
    shortLabel: '水系锌电 V₂O₅',
    compactLabel: 'Zn/V₂O₅ (Zn²⁺/H⁺)',
    preset: makeLiteraturePreset({
      materialPresetId: 'ZN_V2O5_V1',
      materialFamily: 'multivalent_insertion',
      displayName: '水系锌电 V₂O₅ 正极 (Zn²⁺/H⁺)',
      molarMassGPerMol: 181.88,
      densityGPerCm3: 3.36,
      theoreticalSpecificCapacityMahPerG: 294.7,
      mobileIon: 'Zn2+',
      electrodeRole: 'cathode',
      presetVersion: '1.1.0',
      whModelApplicability: 'limited',
      whInterpretationScope: 'model_dependent_apparent_transport',
    }),
    aliases: ['zn_v2o5', 'zn-v2o5', 'zn/v2o5', 'v2o5', '锌钒', '五氧化二钒'],
    recommendedGeometry: 'spherical_particle',
    typicalParticleRadiusUm: 0.5,
    notes: '水系锌电 V₂O₅ 正极（参考密度 3.36 g/cm³，按 2e⁻ / 1 Zn²⁺ 理论 294.7 mAh/g）；含 H⁺/Zn²⁺ 共嵌与多相层间演化，WH 仅作表观输运指标。',
  },

  // 自定义
  {
    profileId: 'custom',
    group: '自定义',
    shortLabel: '自定义材料',
    compactLabel: '自定义密度与摩尔质量',
    preset: makeLiteraturePreset({
      materialPresetId: 'CUSTOM_MATERIAL_V1',
      materialFamily: 'custom',
      displayName: '自定义材料体系',
      molarMassGPerMol: 100,
      densityGPerCm3: 3.0,
      theoreticalSpecificCapacityMahPerG: 200,
      mobileIon: 'Li+',
      electrodeRole: 'unspecified',
      userOverridden: true,
      densitySource: 'custom_default_template',
      densityMethod: null,
    }),
    aliases: ['custom', '自定义'],
    recommendedGeometry: 'planar_equivalent',
    typicalParticleRadiusUm: null,
    notes: '自定义材料模板（默认示例 M=100 g/mol, ρ=3.0 g/cm³, Qth=200 mAh/g），请按实际体系核改参数。',
  },
];

const PROFILE_BY_ID = new Map<BuiltinMaterialProfileIdV1, MaterialProfileDefinitionV1>(
  BUILTIN_MATERIAL_PROFILES.map((profile) => [profile.profileId, profile]),
);

const PROFILE_BY_PRESET_ID = new Map<string, MaterialProfileDefinitionV1>(
  BUILTIN_MATERIAL_PROFILES.map((profile) => [profile.preset.materialPresetId, profile]),
);

/**
 * Historical v1.0.0 snapshots for presets whose physical constants or reaction
 * classifications were updated in catalog v1.1.0. Used only to faithfully
 * reproduce legacy `.ecproject` / `.pulselab` files until the user explicitly
 * chooses to upgrade and recompute.
 */
export const LEGACY_MATERIAL_PRESET_SNAPSHOTS_V1_0: Readonly<
  Partial<Record<BuiltinMaterialProfileIdV1, Readonly<MaterialPresetV1>>>
> = Object.freeze({
  ncm523: Object.freeze(
    makeLiteraturePreset({
      materialPresetId: 'NCM523_V1',
      materialFamily: 'layered_insertion',
      displayName: 'NCM523 (LiNi₀.₅Co₀.₂Mn₀.₃O₂)',
      molarMassGPerMol: 96.46,
      densityGPerCm3: 4.7,
      theoreticalSpecificCapacityMahPerG: 278,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      presetVersion: '1.0.0',
    }),
  ),
  lmo: Object.freeze(
    makeLiteraturePreset({
      materialPresetId: 'LMO_V1',
      materialFamily: 'layered_insertion',
      displayName: 'LMO (LiMn₂O₄)',
      molarMassGPerMol: 180.81,
      densityGPerCm3: 4.2,
      theoreticalSpecificCapacityMahPerG: 148,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      presetVersion: '1.0.0',
    }),
  ),
  li_rich_mn: Object.freeze(
    makeLiteraturePreset({
      materialPresetId: 'LI_RICH_MN_V1',
      materialFamily: 'layered_insertion',
      displayName: '富锂锰基 (Li-rich Mn-based)',
      molarMassGPerMol: 88.5,
      densityGPerCm3: 4.2,
      theoreticalSpecificCapacityMahPerG: 280,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      presetVersion: '1.0.0',
    }),
  ),
  na_layered_o3: Object.freeze(
    makeLiteraturePreset({
      materialPresetId: 'NA_LAYERED_O3_V1',
      materialFamily: 'layered_insertion',
      displayName: '钠电 O3 层状氧化物正极',
      molarMassGPerMol: 105.0,
      densityGPerCm3: 4.6,
      theoreticalSpecificCapacityMahPerG: 240,
      mobileIon: 'Na+',
      electrodeRole: 'cathode',
      presetVersion: '1.0.0',
    }),
  ),
  na_nfpp: Object.freeze(
    makeLiteraturePreset({
      materialPresetId: 'NA_NFPP_V1',
      materialFamily: 'two_phase_insertion',
      displayName: 'NFPP (Na₄Fe₃(PO₄)₂P₂O₇)',
      molarMassGPerMol: 596.65,
      densityGPerCm3: 3.2,
      theoreticalSpecificCapacityMahPerG: 129,
      mobileIon: 'Na+',
      electrodeRole: 'cathode',
      presetVersion: '1.0.0',
      twoPhaseDominant: true,
    }),
  ),
  na_prussian_white: Object.freeze(
    makeLiteraturePreset({
      materialPresetId: 'NA_PRUSSIAN_WHITE_V1',
      materialFamily: 'two_phase_insertion',
      displayName: '普鲁士白 (Prussian White)',
      molarMassGPerMol: 332.0,
      densityGPerCm3: 1.95,
      theoreticalSpecificCapacityMahPerG: 170,
      mobileIon: 'Na+',
      electrodeRole: 'cathode',
      presetVersion: '1.0.0',
    }),
  ),
  li_s_cathode: Object.freeze(
    makeLiteraturePreset({
      materialPresetId: 'LI_S_CATHODE_V1',
      materialFamily: 'primary_conversion',
      displayName: '锂硫正极 (Sulfur / Li₂S)',
      molarMassGPerMol: 32.06,
      densityGPerCm3: 2.07,
      theoreticalSpecificCapacityMahPerG: 1675,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      presetVersion: '1.0.0',
      twoPhaseDominant: true,
    }),
  ),
  zn_cathode: Object.freeze(
    makeLiteraturePreset({
      materialPresetId: 'ZN_CATHODE_V1',
      materialFamily: 'multivalent_insertion',
      displayName: '水系锌电正极 (Zn²⁺)',
      molarMassGPerMol: 86.94,
      densityGPerCm3: 5.03,
      theoreticalSpecificCapacityMahPerG: 308,
      mobileIon: 'Zn2+',
      electrodeRole: 'cathode',
      presetVersion: '1.0.0',
    }),
  ),
  mno2_primary: Object.freeze(
    makeLiteraturePreset({
      materialPresetId: 'MNO2_PRIMARY_V1',
      materialFamily: 'primary_conversion',
      displayName: 'MnO₂（一次 Li/MnO₂ 体系）',
      molarMassGPerMol: 86.94,
      densityGPerCm3: 5.03,
      theoreticalSpecificCapacityMahPerG: 308,
      mobileIon: 'Li+',
      electrodeRole: 'cathode',
      presetVersion: '1.0.0',
    }),
  ),
});

export function listBuiltinMaterialProfiles(): readonly MaterialProfileDefinitionV1[] {
  return BUILTIN_MATERIAL_PROFILES;
}

export function getMaterialProfileById(id: string): MaterialProfileDefinitionV1 | null {
  return PROFILE_BY_ID.get(id as BuiltinMaterialProfileIdV1) ?? null;
}

export function getMaterialProfileByPresetId(
  materialPresetId: string,
): MaterialProfileDefinitionV1 | null {
  return PROFILE_BY_PRESET_ID.get(materialPresetId) ?? null;
}

export function resolveMaterialProfile(
  profileOrPresetId: string | null | undefined,
): MaterialProfileDefinitionV1 | null {
  if (!profileOrPresetId) return null;
  return getMaterialProfileById(profileOrPresetId) ?? getMaterialProfileByPresetId(profileOrPresetId);
}

export function createPresetFromProfileId(
  id: BuiltinMaterialProfileIdV1,
  overrides?: Partial<MaterialPresetV1>,
): MaterialPresetV1 {
  if (id === 'cf1' && (!overrides || Object.keys(overrides).length === 0)) {
    return createCf1MaterialPreset();
  }
  const profile = PROFILE_BY_ID.get(id);
  if (!profile) {
    throw new RangeError(`Unknown built-in material profile id: ${String(id)}`);
  }
  const base = id === 'cf1' ? createCf1MaterialPreset() : { ...profile.preset };
  if (!overrides || Object.keys(overrides).length === 0) {
    return base;
  }

  const merged: MaterialPresetV1 = {
    ...base,
    ...overrides,
  };

  if (
    merged.molarVolumeAuthority === 'derived_from_density' &&
    overrides.molarVolumeCm3PerMol === undefined &&
    (overrides.molarMassGPerMol !== undefined || overrides.densityGPerCm3 !== undefined) &&
    merged.densityGPerCm3 !== null &&
    Number.isFinite(merged.densityGPerCm3) &&
    merged.densityGPerCm3 > 0 &&
    Number.isFinite(merged.molarMassGPerMol) &&
    merged.molarMassGPerMol > 0
  ) {
    merged.molarVolumeCm3PerMol = merged.molarMassGPerMol / merged.densityGPerCm3;
  }

  if (overrides.userOverridden === undefined) {
    merged.userOverridden = true;
  }
  return merged;
}

type InferenceRule = {
  profileId: BuiltinMaterialProfileIdV1;
  pattern: RegExp;
};

const NON_WORD_PREFIX = '(?:^|[^a-z0-9])';
const NON_WORD_SUFFIX = '(?:$|[^a-z0-9])';

const INFERENCE_RULES: readonly InferenceRule[] = [
  {
    profileId: 'lmfp',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:lmfp|limnfepo4|limnxfe)${NON_WORD_SUFFIX}|磷酸锰铁锂`),
  },
  {
    profileId: 'lfp',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:lfp|lifepo4)${NON_WORD_SUFFIX}|磷酸铁锂`),
  },
  {
    profileId: 'ncm811',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:ncm[-_]?811|nmc[-_]?811)${NON_WORD_SUFFIX}`),
  },
  {
    profileId: 'ncm622',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:ncm[-_]?622|nmc[-_]?622)${NON_WORD_SUFFIX}`),
  },
  {
    profileId: 'ncm523',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:ncm[-_]?523|nmc[-_]?523)${NON_WORD_SUFFIX}`),
  },
  {
    profileId: 'lco',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:lco|licoo2)${NON_WORD_SUFFIX}|钴酸锂`),
  },
  {
    profileId: 'lmo',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:lmo|limn2o4)${NON_WORD_SUFFIX}|锰酸锂`),
  },
  {
    profileId: 'li_rich_mn',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:li[-_]?rich(?:[-_]?mn)?|lirich|llo)${NON_WORD_SUFFIX}|富锂锰基|富锂`),
  },
  {
    profileId: 'graphite',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:graphite|lic6)${NON_WORD_SUFFIX}|人造石墨|天然石墨|石墨`),
  },
  {
    profileId: 'si_c',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:si[-_/]?c|silicon[-_]?carbon)${NON_WORD_SUFFIX}|硅碳`),
  },
  {
    profileId: 'lto',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:lto|li4ti5o12)${NON_WORD_SUFFIX}|钛酸锂`),
  },
  {
    profileId: 'na_layered_o3',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:na[-_]?layered[-_]?o3|na[-_]?o3|o3[-_]?na|nfmo?)${NON_WORD_SUFFIX}|钠电层状|o3层状`),
  },
  {
    profileId: 'na_nvp',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:na[-_]?nvp|nvp)${NON_WORD_SUFFIX}|磷酸钒钠`),
  },
  {
    profileId: 'na_nfpp',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:na[-_]?nfpp|nfpp)${NON_WORD_SUFFIX}|焦磷酸磷酸铁钠`),
  },
  {
    profileId: 'na_prussian_white',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:na[-_]?prussian[-_]?white|prussian[-_]?white)${NON_WORD_SUFFIX}|普鲁士白`),
  },
  {
    profileId: 'hard_carbon',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:hard[-_\\s]?carbon|hc)${NON_WORD_SUFFIX}|硬碳`),
  },
  {
    profileId: 'assb_cathode',
    pattern: new RegExp(`${NON_WORD_PREFIX}assb[-_]?cathode${NON_WORD_SUFFIX}|固态正极`),
  },
  {
    profileId: 'li_s_cathode',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:li[-_/]?s(?:[-_]?cathode)?|lithium[-_]?sulfur)${NON_WORD_SUFFIX}|锂硫`),
  },
  {
    profileId: 'zn_v2o5',
    pattern: new RegExp(`${NON_WORD_PREFIX}(?:zn[-_/]?v2o5|v2o5)${NON_WORD_SUFFIX}|锌钒|五氧化二钒`),
  },
  {
    profileId: 'zn_cathode',
    pattern: new RegExp(`${NON_WORD_PREFIX}zn[-_/]?mno2${NON_WORD_SUFFIX}|锌锰`),
  },
];

const MOD_CFX_PATTERN = /(?:^|[^a-z0-9])mod[-_]?cf(?:x|1)(?:$|[^a-z0-9])|改性[-_\s]*(?:cf[x1]|氟化碳)/g;
const CFX_PATTERN = /(?:^|[^a-z0-9])cf(?:x|1)(?:$|[^a-z0-9])|氟化碳/;
const ZN_MNO2_SPAN_PATTERN = /(?:^|[^a-z0-9])zn[-_/]?mno2(?:$|[^a-z0-9])/g;
const EXPLICIT_LI_MNO2_PRIMARY_PATTERN = /(?:^|[^a-z0-9])(?:mno2[-_]?primary|li[-_/]?mno2)(?:$|[^a-z0-9])/;
const MNO2_PRIMARY_PATTERN = /(?:^|[^a-z0-9])(?:mno2[-_]?primary|li[-_/]?mno2|mno2)(?:$|[^a-z0-9])|二氧化锰/;
const AMBIGUOUS_NUMERIC_NCM_RULES: readonly { pattern: RegExp; profileId: BuiltinMaterialProfileIdV1; code: string }[] = [
  { pattern: /(?:^|[^a-z0-9])811(?:$|[^a-z0-9])/, profileId: 'ncm811', code: '811' },
  { pattern: /(?:^|[^a-z0-9])622(?:$|[^a-z0-9])/, profileId: 'ncm622', code: '622' },
  { pattern: /(?:^|[^a-z0-9])523(?:$|[^a-z0-9])/, profileId: 'ncm523', code: '523' },
];
const SOLID_STATE_ARCH_HINT_PATTERN = /(?:^|[^a-z0-9])(?:assb|all[-_]?solid[-_]?state)(?:$|[^a-z0-9])|全固态/;
const GENERIC_ZN_HINT_PATTERN = /(?:^|[^a-z0-9])(?:aqueous[-_]?zn|zn[-_]?cathode|zn(?:2\+)?)(?:$|[^a-z0-9])|水系锌|锌电/;
const PRUSSIAN_BLUE_HINT_PATTERN = /(?:^|[^a-z0-9])prussian[-_]?blue(?:$|[^a-z0-9])|普鲁士蓝/;

function collectStrictMaterialMatches(text: string): BuiltinMaterialProfileIdV1[] {
  const normalized = text.normalize('NFKC').toLowerCase().trim();
  if (!normalized) return [];

  const matched = new Set<BuiltinMaterialProfileIdV1>();
  let remaining = normalized;

  if (MOD_CFX_PATTERN.test(remaining)) {
    matched.add('mod_cf1_reference');
    remaining = remaining.replace(MOD_CFX_PATTERN, ' ');
  }
  MOD_CFX_PATTERN.lastIndex = 0;

  if (CFX_PATTERN.test(remaining)) {
    matched.add('cf1');
  }

  for (const rule of INFERENCE_RULES) {
    if (rule.pattern.test(remaining)) {
      matched.add(rule.profileId);
    }
  }

  const hasGenericZnContext = GENERIC_ZN_HINT_PATTERN.test(remaining);
  const mno2Scan = remaining.replace(ZN_MNO2_SPAN_PATTERN, ' ');
  if (MNO2_PRIMARY_PATTERN.test(mno2Scan) && !matched.has('zn_cathode')) {
    if (hasGenericZnContext && !EXPLICIT_LI_MNO2_PRIMARY_PATTERN.test(mno2Scan)) {
      matched.add('zn_cathode');
    } else {
      matched.add('mno2_primary');
    }
  }

  return [...matched];
}

/**
 * Infers a single unambiguous built-in material profile from text such as a
 * filename or remark. Returns null when no profile matches or multiple distinct
 * profiles conflict.
 */
export function inferMaterialProfileFromText(text: string): BuiltinMaterialProfileIdV1 | null {
  const matched = collectStrictMaterialMatches(text);
  return matched.length === 1 ? matched[0] : null;
}

/**
 * Surfaces non-binding material candidates with explicit reasons when text
 * contains ambiguous numeric tokens (e.g. `811`), solid-state architecture
 * labels (`ASSB`), or multiple conflicting material keywords.
 */
export function suggestMaterialProfilesFromTextHints(
  text: string,
): ElectrochemicalFingerprintSuggestionV1[] {
  const normalized = text.normalize('NFKC').toLowerCase().trim();
  if (!normalized) return [];

  const suggestions: ElectrochemicalFingerprintSuggestionV1[] = [];
  const push = (
    profileId: BuiltinMaterialProfileIdV1,
    reason: string,
    confidence: 'medium' | 'low',
  ) => {
    if (suggestions.length >= 3 || suggestions.some((s) => s.profileId === profileId)) return;
    suggestions.push({ profileId, reason, confidence });
  };

  const strictMatches = collectStrictMaterialMatches(normalized);
  if (strictMatches.length > 1) {
    for (const pid of strictMatches) {
      push(pid, '文件名或备注同时包含多个材料关键词，请确认目标体系', 'medium');
    }
    return suggestions;
  }

  if (strictMatches.length === 0) {
    for (const rule of AMBIGUOUS_NUMERIC_NCM_RULES) {
      if (rule.pattern.test(normalized)) {
        push(rule.profileId, `文件名含数字 "${rule.code}"，请确认是否为对应三元正极`, 'medium');
      }
    }
    if (SOLID_STATE_ARCH_HINT_PATTERN.test(normalized)) {
      push('assb_cathode', '文件名含固态电池构型词，请确认实际正极体系', 'medium');
    }
    if (GENERIC_ZN_HINT_PATTERN.test(normalized)) {
      push('zn_cathode', '文件名含通用锌电关键词，请确认具体正极（MnO₂ 或 V₂O₅）', 'medium');
      push('zn_v2o5', '水系锌电 V₂O₅ 正极候选（密度与 MnO₂ 差异显著）', 'medium');
    }
    if (PRUSSIAN_BLUE_HINT_PATTERN.test(normalized)) {
      push('na_prussian_white', '文件名含普鲁士蓝关键词，请确认是否采用无水普鲁士白常数或覆写实测值', 'low');
    }
  }

  return suggestions;
}

export function resolveMobileIon(
  material: Pick<MaterialPresetV1, 'mobileIon'>,
): MobileIonSpeciesV1 {
  return material.mobileIon ?? 'Li+';
}

const SYMBOL_BY_ION: Record<
  MobileIonSpeciesV1,
  { plain: string; ui: string; origin: string }
> = {
  'Li+': {
    plain: 'D_Li',
    ui: 'D_Li⁺',
    origin: '\\i(D)\\-(Li\\+(+))',
  },
  'Na+': {
    plain: 'D_Na',
    ui: 'D_Na⁺',
    origin: '\\i(D)\\-(Na\\+(+))',
  },
  'K+': {
    plain: 'D_K',
    ui: 'D_K⁺',
    origin: '\\i(D)\\-(K\\+(+))',
  },
  'Zn2+': {
    plain: 'D_Zn',
    ui: 'D_Zn²⁺',
    origin: '\\i(D)\\-(Zn\\+(2+))',
  },
  'Mg2+': {
    plain: 'D_Mg',
    ui: 'D_Mg²⁺',
    origin: '\\i(D)\\-(Mg\\+(2+))',
  },
  'H+': {
    plain: 'D_H',
    ui: 'D_H⁺',
    origin: '\\i(D)\\-(H\\+(+))',
  },
  app: {
    plain: 'D_app',
    ui: 'D_app',
    origin: '\\i(D)\\-(app)',
  },
};

export function formatDiffusivitySymbol(
  ion: MobileIonSpeciesV1,
  target: 'plain' | 'ui' | 'origin',
): string {
  return SYMBOL_BY_ION[ion][target];
}

/**
 * Formats the diffusivity label with chemistry-aware guardrails:
 * aqueous multivalent co-intercalation systems (e.g. Zn2+/H+) and
 * dissolution-conversion systems (Li-S) report apparent transport labels
 * rather than implying single-species bulk diffusivity (such as D_Zn2+).
 */
export function formatDiffusivitySymbolForMaterial(
  material: Pick<MaterialPresetV1, 'mobileIon' | 'materialFamily' | 'whInterpretationScope'>,
  target: 'plain' | 'ui' | 'origin',
): string {
  if (material.materialFamily === 'multivalent_insertion') {
    if (target === 'plain') return 'D_app';
    if (target === 'ui') return 'D_app (Zn²⁺/H⁺)';
    return '\\i(D)\\-(app)';
  }
  if (
    material.materialFamily === 'dissolution_conversion' ||
    material.whInterpretationScope === 'comparative_index_only'
  ) {
    if (material.materialFamily !== 'cfx_conversion') {
      return SYMBOL_BY_ION.app[target];
    }
  }
  return SYMBOL_BY_ION[resolveMobileIon(material)][target];
}

export type ElectrochemicalFingerprintSuggestionV1 = {
  profileId: BuiltinMaterialProfileIdV1;
  reason: string;
  confidence: 'medium' | 'low';
};

export type ElectrochemicalFingerprintSummaryV1 = {
  minVoltageV: number | null;
  maxVoltageV: number | null;
  medianVoltageV: number | null;
  hasChargePulse: boolean;
  hasDischargePulse: boolean;
  isDischargeOnly: boolean;
  suggestions: ElectrochemicalFingerprintSuggestionV1[];
};

/**
 * Infers 1–3 candidate material profiles purely from measured electrochemical
 * voltage range and pulse polarity. Used only as user-selectable suggestions
 * when filenames or remarks do not explicitly identify the material.
 */
export function suggestMaterialProfilesFromElectrochemistry(
  rows: readonly { voltageV: number; currentA: number; canonicalStepType?: string }[],
): ElectrochemicalFingerprintSummaryV1 {
  const voltages: number[] = [];
  let hasChargePulse = false;
  let hasDischargePulse = false;

  for (const row of rows) {
    if (Number.isFinite(row.voltageV)) {
      voltages.push(row.voltageV);
    }
    const step = row.canonicalStepType;
    if (step === 'charge' || (step !== 'rest' && Number.isFinite(row.currentA) && row.currentA > 1e-7)) {
      hasChargePulse = true;
    } else if (step === 'discharge' || (step !== 'rest' && Number.isFinite(row.currentA) && row.currentA < -1e-7)) {
      hasDischargePulse = true;
    }
  }

  if (voltages.length === 0) {
    return {
      minVoltageV: null,
      maxVoltageV: null,
      medianVoltageV: null,
      hasChargePulse,
      hasDischargePulse,
      isDischargeOnly: hasDischargePulse && !hasChargePulse,
      suggestions: [],
    };
  }

  const sortedV = [...voltages].sort((a, b) => a - b);
  const minVoltageV = sortedV[0];
  const maxVoltageV = sortedV[sortedV.length - 1];
  const medianVoltageV = sortedV[Math.floor(sortedV.length / 2)];
  const isDischargeOnly = hasDischargePulse && !hasChargePulse;

  const suggestions: ElectrochemicalFingerprintSuggestionV1[] = [];
  const pushSuggestion = (
    profileId: BuiltinMaterialProfileIdV1,
    reason: string,
    confidence: 'medium' | 'low',
  ) => {
    if (suggestions.length >= 3 || suggestions.some((s) => s.profileId === profileId)) return;
    suggestions.push({ profileId, reason, confidence });
  };

  if (isDischargeOnly && maxVoltageV >= 2.5 && minVoltageV >= 0.8 && minVoltageV <= 2.3) {
    pushSuggestion(
      'cf1',
      `单向放电 ${minVoltageV.toFixed(2)}–${maxVoltageV.toFixed(2)} V（符合一次转化体系）`,
      'medium',
    );
    pushSuggestion('mno2_primary', '单向放电一次锂体系候选', 'low');
  }

  if (maxVoltageV <= 2.2 && minVoltageV <= 0.35) {
    if (medianVoltageV <= 0.5 || maxVoltageV <= 1.6) {
      pushSuggestion(
        'graphite',
        `低电位 ${minVoltageV.toFixed(2)}–${maxVoltageV.toFixed(2)} V（插层/碳负极特征）`,
        'medium',
      );
      pushSuggestion('si_c', '低电位硅碳复合负极候选', 'low');
      pushSuggestion('hard_carbon', '低电位钠电硬碳负极候选', 'low');
    } else {
      pushSuggestion(
        'hard_carbon',
        `宽电压负极窗 ${minVoltageV.toFixed(2)}–${maxVoltageV.toFixed(2)} V`,
        'medium',
      );
      pushSuggestion('graphite', '石墨负极候选', 'low');
      pushSuggestion('si_c', '硅碳负极候选', 'low');
    }
  } else if (minVoltageV >= 0.9 && maxVoltageV <= 2.7 && medianVoltageV >= 1.35 && medianVoltageV <= 1.85) {
    pushSuggestion(
      'lto',
      `~${medianVoltageV.toFixed(2)} V 平台（LTO 钛酸锂特征）`,
      'medium',
    );
    pushSuggestion('zn_cathode', '水系锌电正极候选', 'low');
  } else if (minVoltageV >= 1.5 && maxVoltageV <= 2.9 && medianVoltageV > 1.85 && medianVoltageV <= 2.45) {
    pushSuggestion(
      'li_s_cathode',
      `1.7–2.6 V 转化窗口（Li-S 锂硫特征）`,
      'medium',
    );
    pushSuggestion('cf1', '氟化碳比较体系候选', 'low');
  }

  if (
    maxVoltageV >= 3.45 &&
    maxVoltageV <= 4.05 &&
    minVoltageV >= 2.0 &&
    medianVoltageV >= 3.1 &&
    medianVoltageV <= 3.6
  ) {
    pushSuggestion(
      'lfp',
      `电压窗 ${minVoltageV.toFixed(2)}–${maxVoltageV.toFixed(2)} V（中位 ${medianVoltageV.toFixed(2)} V，接近 LFP 区间）`,
      'medium',
    );
    pushSuggestion('na_nvp', '磷酸钒钠（3.4 V 钠电正极）候选', 'low');
    pushSuggestion('na_layered_o3', '钠电 O3 层状正极候选', 'low');
  } else if (maxVoltageV >= 4.05) {
    if (maxVoltageV >= 4.45) {
      pushSuggestion(
        'li_rich_mn',
        `高截止电位 ${maxVoltageV.toFixed(2)} V（富锂锰基特征）`,
        'medium',
      );
      pushSuggestion('lco', '高压 LCO 正极候选', 'low');
      pushSuggestion('ncm811', '高镍三元正极候选', 'low');
    } else if (minVoltageV >= 3.0 && medianVoltageV >= 3.85) {
      pushSuggestion(
        'lco',
        `3.0–${maxVoltageV.toFixed(2)} V 高电位区间（LCO 特征）`,
        'medium',
      );
      pushSuggestion('ncm811', 'NCM811 高镍三元候选', 'low');
      pushSuggestion('ncm622', 'NCM622 三元候选', 'low');
    } else {
      pushSuggestion(
        'ncm811',
        `高电位 ${minVoltageV.toFixed(2)}–${maxVoltageV.toFixed(2)} V（层状三元正极特征）`,
        'medium',
      );
      pushSuggestion('ncm622', 'NCM622 三元候选', 'low');
      pushSuggestion('lco', 'LCO 钴酸锂候选', 'low');
    }
  }

  return {
    minVoltageV,
    maxVoltageV,
    medianVoltageV,
    hasChargePulse,
    hasDischargePulse,
    isDischargeOnly,
    suggestions,
  };
}
