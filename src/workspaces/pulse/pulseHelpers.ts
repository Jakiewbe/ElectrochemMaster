import type { CfxLiterature1200sAnalysisV1, WorkbenchSettings } from '../../app/analyze';
import type { WorkbenchDatasetV1 } from '../../app/project';
import type { WorkbenchRecipeV1 } from '../../app/recipe';
import type { BatchAnalysisEntryV1 } from '../../app/useBatchAnalysis';
import { formatLocalizedNumber as formatNumber } from '../../components/formatters';
import type { BatchTrendPoint } from '../../components/workbench/BatchTrendPlot';
import { saveBlobWithNativeDialog } from '../../platform/nativeFiles';
import {
  DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1,
  DCR_BATCH_EXTENDED_POINT_SPECS_V1,
  type DcrBatchPointKeyV1,
  type DcrBatchPointStateV1,
} from '../../product/dcr';
import type { UniversalGittPulseProfileV1, UniversalGittSequenceProfileV1 } from '../../product/gitt';
import type {
  MinimalRecipeAutoResolvedV1,
  RecipeCellConfigurationV1,
  RecipeMaterialProfileIdV1,
} from '../../product/recipe';
import type { ExportSelectionModeV1 } from '../../product/seriesSelection';
import type { ElectrodeRoleV1, MobileIonSpeciesV1 } from '../../science/contracts';
import { createCf1MaterialPreset } from '../../science/material';
import { getMaterialProfileById, resolveMaterialProfile } from '../../science/materialPresets';

export type WorkspacePage = 'data' | 'dcr' | 'gitt' | 'report';
export type BusyAction =
  | 'import'
  | 'open-project'
  | 'save-project'
  | 'export-csv'
  | 'export-xlsx'
  | 'export-manifest'
  | 'export-dcr'
  | 'export-gitt'
  | 'export-project'
  | 'export-origin-dcr'
  | 'export-origin-gitt'
  | 'export-origin-project';
export type DcrFilter = 'all' | DcrBatchPointStateV1;
export type GittEventFilter = 'all' | 'main' | 'two_phase' | 'cutoff' | 'rest';
export type GittYMetricMode = 'd_app' | 'overpotential' | 'apparent_r';

export const RAW_PULSE_FILE_REGEX = /\.(ndax|cex|mpt|csv|txt|tsv|xlsx)$/i;

export const ALL_MOBILE_IONS: ReadonlyArray<{ value: MobileIonSpeciesV1; label: string }> = [
  { value: 'Li+', label: 'Li⁺ (锂离子)' },
  { value: 'Na+', label: 'Na⁺ (钠离子)' },
  { value: 'K+', label: 'K⁺ (钾离子)' },
  { value: 'Zn2+', label: 'Zn²⁺ (锌离子)' },
  { value: 'Mg2+', label: 'Mg²⁺ (镁离子)' },
  { value: 'H+', label: 'H⁺ (质子/水系)' },
  { value: 'app', label: 'D_app (其他多价/表观载流子)' },
];

export const ALL_DCR_METRIC_SPECS = [
  { ...DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1, displayLabel: '两电流差分终止点' },
  ...DCR_BATCH_EXTENDED_POINT_SPECS_V1,
] as const;

export const BRANCH_CHARGE_COLORS = [
  '#d5a755',
  '#eb7359',
  '#a998f2',
  '#ef9fce',
  '#c4cf64',
  '#f2b65c',
] as const;

export type AuditFocus = {
  eventKey?: string;
  metricKey?: DcrBatchPointKeyV1;
  pulseId?: string;
} | null;

export type GittDiagnosticPulseProfile = {
  pulses: ReadonlyArray<{
    sourcePulseId: string;
    sourceOrder: number;
    eventClassification: string;
  }>;
};

export type GittAnalyzedProfileEntry = {
  entry: BatchAnalysisEntryV1;
  sequenceProfile: UniversalGittSequenceProfileV1;
  cfxLit: CfxLiterature1200sAnalysisV1 | null;
};

export function diagnosticPulseIdForProfile(
  profile: GittDiagnosticPulseProfile | null | undefined,
  preferredPulseId: string | null,
): string | null {
  if (!profile) return null;
  return (
    profile.pulses.find((pulse) => pulse.sourcePulseId === preferredPulseId)?.sourcePulseId ??
    profile.pulses.find(
      (pulse) => pulse.eventClassification === 'complete_1200s_standard_rest' && pulse.sourceOrder > 1,
    )?.sourcePulseId ??
    profile.pulses.find((pulse) => pulse.eventClassification === 'complete_1200s_standard_rest')
      ?.sourcePulseId ??
    profile.pulses[0]?.sourcePulseId ??
    null
  );
}

export function diagnosticPulseIdForUniversal(
  sequenceProfile: UniversalGittSequenceProfileV1,
  cfxLit: CfxLiterature1200sAnalysisV1 | null,
  preferredPulseId: string | null,
): string | null {
  if (
    preferredPulseId &&
    sequenceProfile.pulses.some((pulse) => pulse.pulseId === preferredPulseId)
  ) {
    return preferredPulseId;
  }
  if (cfxLit !== null) {
    return diagnosticPulseIdForProfile(cfxLit.comparativeProfile, preferredPulseId);
  }
  return (
    sequenceProfile.pulses.find((pulse) => pulse.displayEligible && pulse.sourceOrder > 1)
      ?.pulseId ??
    sequenceProfile.pulses.find((pulse) => pulse.displayEligible)?.pulseId ??
    sequenceProfile.pulses[0]?.pulseId ??
    null
  );
}

export const DEFAULT_SETTINGS: WorkbenchSettings = {
  // Legacy base value only. The recipe gate never allows this field to reach
  // a GITT worker until a project geometry has been explicitly confirmed.
  electrodeDiameterCm: 1.2,
  electrodeDiameterStandardUncertaintyCm: null,
  activeMassStandardUncertaintyG: null,
  currentResolutionA: null,
  voltageResolutionV: null,
  material: createCf1MaterialPreset(),
  initialSocPct: null,
  initialSocSource: 'unknown',
  datasetStartsAtFreshCell: false,
};

export const PAGE_COPY: Record<WorkspacePage, { label: string }> = {
  data: { label: '项目数据' },
  dcr: { label: 'DCR 内阻' },
  gitt: { label: 'GITT 扩散' },
  report: { label: '报告与导出' },
};

export function formatSeconds(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (value >= 3600) return `${formatNumber(value / 3600, 4)} h`;
  if (value >= 60) return `${formatNumber(value / 60, 4)} min`;
  return `${formatNumber(value, 4)} s`;
}

export function formatRecipeFactValue(fact: MinimalRecipeAutoResolvedV1) {
  if (fact.value === null) return '—';
  const numeric = typeof fact.value === 'number' ? formatNumber(fact.value, 5) : fact.value;
  if (
    fact.id === 'cf1_density_reference_2_25_g_per_cm3' ||
    fact.id === 'material_density_default' ||
    fact.id === 'material_density_user_override'
  ) {
    return `${numeric} g/cm³`;
  }
  if (fact.id === 'material_molar_mass_user_override') return `${numeric} g/mol`;
  if (
    fact.id === 'cf1_theoretical_capacity_865_mah_per_g' ||
    fact.id === 'material_theoretical_capacity_default' ||
    fact.id === 'material_theoretical_capacity_user_override'
  ) {
    return `${numeric} mAh/g`;
  }
  if (fact.id === 'electrode_diameter_project_value') return `${numeric} mm`;
  if (fact.id === 'electrode_area_project_value') return `${numeric} cm²`;
  if (fact.id === 'particle_radius_project_value') return `${numeric} μm`;
  if (fact.id === 'coated_sides_double') return '双面涂布 (2)';
  if (fact.id === 'neware_active_mass_metadata' || fact.id === 'active_mass_user_override') {
    return `${numeric} mg`;
  }
  return numeric;
}

export function pointStateLabel(state: DcrBatchPointStateV1) {
  if (state === 'usable') return '已计算';
  if (state === 'review') return '已计算 · 有提示';
  return '目标点缺失';
}

export function pointStateForTrend(state: DcrBatchPointStateV1): BatchTrendPoint['state'] {
  if (state === 'usable') return 'valid';
  if (state === 'review') return 'review';
  return 'not_computable';
}

export function cfxGittEventLabel(eventClassification: string): string {
  if (eventClassification === 'complete_1200s_standard_rest') return '主比较序列';
  if (eventClassification === 'post_protocol_cutoff') return '协议截止后数据';
  if (eventClassification === 'excluded_cutoff_early') return '1.5 V 截止早停';
  if (eventClassification === 'excluded_post_rest_truncated') return '静置未完成';
  if (eventClassification === 'excluded_nonstandard_post_rest') return '非标准静置';
  return '未达到完整工步';
}

export function cfxGittEventTone(
  eventClassification: string,
): 'comparative' | 'review' | 'missing' {
  if (eventClassification === 'complete_1200s_standard_rest') return 'comparative';
  if (
    eventClassification === 'excluded_cutoff_early' ||
    eventClassification === 'post_protocol_cutoff'
  ) {
    return 'review';
  }
  return 'missing';
}

export function cfxDisplayEligibilityLabel(eligibility: string): string {
  if (eligibility === 'included') return '进入主图';
  if (eligibility === 'excluded_comparison_target_median') return '低于中值电压比较目标';
  if (eligibility === 'excluded_protocol_cutoff') return '协议截止后审计';
  if (eligibility === 'excluded_not_computable') return '不可计算';
  return '协议/过程不匹配';
}

export function newareTerminationLabel(
  termination: string | null | undefined,
  isCfx = true,
): string {
  if (termination === 'time_limit_reached') return isCfx ? '达到 1200 s 上限' : '达到工步时间上限';
  if (termination === 'stop_voltage_terminated') {
    return isCfx ? '触发 1.5 V 截止' : '触发截止电压提前结束';
  }
  if (termination === 'unknown_early_termination') return '提前结束，原因未知';
  return '未识别程序证据';
}

export function newareRestLabel(postRestState: string | null | undefined, isCfx = true): string {
  if (postRestState === 'completed_standard_rest') return '4 h 静置完成';
  if (postRestState === 'completed_rest') return '后静置完成';
  if (postRestState === 'file_end_truncated') return '文件末尾静置截断';
  if (postRestState === 'ended_before_standard_rest') {
    return isCfx ? '静置未达到 4 h' : '静置未达设定时长';
  }
  return '后静置缺失';
}

export function universalProtocolLabel(
  status: UniversalGittPulseProfileV1['protocolStatus'],
): string {
  if (status === 'compatible') return '主序列';
  if (status === 'post_protocol_cutoff') return '协议截止后数据';
  if (status === 'excluded_cutoff_early') return '截止早停';
  if (status === 'incomplete_pulse') return '未达到完整工步';
  if (status === 'insufficient_rest') return '静置不足';
  return '需复核';
}

export function universalProtocolTone(
  status: UniversalGittPulseProfileV1['protocolStatus'],
): 'comparative' | 'review' | 'missing' {
  if (status === 'compatible') return 'comparative';
  if (
    status === 'review' ||
    status === 'excluded_cutoff_early' ||
    status === 'post_protocol_cutoff'
  ) {
    return 'review';
  }
  return 'missing';
}

export function cellConfigLabel(cfg: RecipeCellConfigurationV1 | null | undefined): string {
  if (cfg === 'three_electrode') return '三电极';
  if (cfg === 'full_cell') return '全电池';
  return '扣式半电池';
}

export function electrodeRoleLabel(role: ElectrodeRoleV1 | null | undefined): string {
  if (role === 'cathode') return '正极';
  if (role === 'anode') return '负极';
  return '未指定极性';
}

export function resolveDatasetIdFromSeriesId(
  seriesId: string,
  candidateIds: readonly string[],
): string {
  return (
    candidateIds.find((candidate) => seriesId === candidate || seriesId.startsWith(`${candidate}:`)) ??
    seriesId
  );
}

export function positiveOrNull(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && Number.isFinite(value) && value > 0
    ? value
    : null;
}

export function resolveSequenceMaterialShortLabel(
  sequenceProfile: {
    materialProfileId?: string | null;
    materialPresetId: string;
    materialDisplayName: string;
  },
  recipeMaterialProfileId?: string | null,
): string {
  if (recipeMaterialProfileId === 'custom' || sequenceProfile.materialProfileId === 'custom') {
    return sequenceProfile.materialDisplayName;
  }
  const byRecipe = recipeMaterialProfileId ? getMaterialProfileById(recipeMaterialProfileId) : null;
  if (byRecipe) return byRecipe.shortLabel;
  const byProfileOrPreset = resolveMaterialProfile(
    sequenceProfile.materialProfileId ?? sequenceProfile.materialPresetId,
  );
  if (byProfileOrPreset) return byProfileOrPreset.shortLabel;
  return sequenceProfile.materialDisplayName;
}

export function sanitizeRecipeForPersistence(recipe: WorkbenchRecipeV1): WorkbenchRecipeV1 {
  const cleanedParams: WorkbenchRecipeV1['materialParametersByProfileId'] = {};
  for (const [key, val] of Object.entries(recipe.materialParametersByProfileId)) {
    if (!val) continue;
    cleanedParams[key as RecipeMaterialProfileIdV1] = {
      densityGPerCm3: positiveOrNull(val.densityGPerCm3 ?? null),
      molarMassGPerMol: positiveOrNull(val.molarMassGPerMol ?? null),
      ...(val.theoreticalSpecificCapacityMahPerG !== undefined
        ? { theoreticalSpecificCapacityMahPerG: positiveOrNull(val.theoreticalSpecificCapacityMahPerG) }
        : {}),
      ...(val.mobileIon !== undefined ? { mobileIon: val.mobileIon } : {}),
      ...(val.customDisplayName !== undefined ? { customDisplayName: val.customDisplayName } : {}),
    };
  }
  const cleanedSelections: WorkbenchRecipeV1['datasetSelectionsBySourceFileHash'] = {};
  for (const [hash, sel] of Object.entries(recipe.datasetSelectionsBySourceFileHash)) {
    if (!sel) continue;
    cleanedSelections[hash] = {
      ...sel,
      activeMassOverrideMg: positiveOrNull(sel.activeMassOverrideMg ?? null),
      ...(sel.dcrAreaCm2 !== undefined ? { dcrAreaCm2: positiveOrNull(sel.dcrAreaCm2) } : {}),
      ...(sel.geometry !== undefined
        ? {
            geometry:
              sel.geometry === null
                ? null
                : {
                    ...sel.geometry,
                    ...(sel.geometry.electrodeDiameterMm !== undefined
                      ? { electrodeDiameterMm: positiveOrNull(sel.geometry.electrodeDiameterMm) }
                      : {}),
                    ...(sel.geometry.electrodeAreaCm2 !== undefined
                      ? { electrodeAreaCm2: positiveOrNull(sel.geometry.electrodeAreaCm2) }
                      : {}),
                    ...(sel.geometry.particleRadiusUm !== undefined
                      ? { particleRadiusUm: positiveOrNull(sel.geometry.particleRadiusUm) }
                      : {}),
                  },
          }
        : {}),
    };
  }
  return {
    ...recipe,
    electrodeDiameterMm: positiveOrNull(recipe.electrodeDiameterMm),
    electrodeAreaCm2: positiveOrNull(recipe.electrodeAreaCm2),
    particleRadiusUm: positiveOrNull(recipe.particleRadiusUm ?? null),
    materialParametersByProfileId: cleanedParams,
    datasetSelectionsBySourceFileHash: cleanedSelections,
  };
}

export function attachDcrSocBasisToRecipe(
  recipe: WorkbenchRecipeV1,
  datasets: readonly WorkbenchDatasetV1[],
  dcrSocBasisByDatasetId: Readonly<Record<string, { qrefAh: number; initialSocPct: number }>>,
): WorkbenchRecipeV1 {
  const nextSelections = { ...recipe.datasetSelectionsBySourceFileHash };
  let changed = false;
  for (const ds of datasets) {
    const basis = dcrSocBasisByDatasetId[ds.id];
    const hash = ds.canonical.sourceFileHash;
    if (
      basis &&
      Number.isFinite(basis.qrefAh) &&
      basis.qrefAh > 0 &&
      Number.isFinite(basis.initialSocPct) &&
      basis.initialSocPct >= 0 &&
      basis.initialSocPct <= 100
    ) {
      const existing = nextSelections[hash] ?? {
        materialConfirmation: null,
        selectedActiveMassSourceId: null,
        activeMassOverrideMg: null,
        soc: null,
      };
      nextSelections[hash] = {
        ...existing,
        dcrSocBasis: { qrefAh: basis.qrefAh, initialSocPct: basis.initialSocPct },
      };
      changed = true;
    } else if (nextSelections[hash]?.dcrSocBasis !== undefined) {
      const { dcrSocBasis: _removed, ...rest } = nextSelections[hash];
      nextSelections[hash] = rest;
      changed = true;
    }
  }
  return changed ? { ...recipe, datasetSelectionsBySourceFileHash: nextSelections } : recipe;
}

export function activeMassSourceLabel(sourceId: string | null | undefined): string {
  if (!sourceId) return '未提供';
  if (sourceId === 'neware_active_mass_metadata') return '读取自测试文件头活性质量';
  if (sourceId === 'active_mass_user_override') return '手动输入 / 项目确认值';
  if (sourceId === 'recipe_active_mass_override') return '工作台配方指定值';
  if (sourceId === 'none' || sourceId === 'missing') return '未提供';
  return sourceId;
}

export function primaryComparisonLabel(value: string | null | undefined): string {
  if (value === 'included') return '纳入主比较';
  if (value === 'included_with_warnings') return '纳入（有提示）';
  if (value === 'excluded') return '不纳入主比较';
  return value ?? '—';
}

export function sciCalculationStateLabel(value: string | null | undefined): string {
  if (value === 'computed') return '已计算';
  if (value === 'not_computable') return '不可计算';
  if (value === 'not_requested') return '未请求';
  return value ?? '—';
}

export function sciQcStatusLabel(value: string | null | undefined): string {
  if (value === 'valid') return '通过';
  if (value === 'review') return '需复核';
  if (value === 'rejected') return '拒绝';
  return value ?? '—';
}

export function modelApplicabilityLabel(value: string | null | undefined): string {
  if (value === 'supported') return '适用';
  if (value === 'limited') return '模型受限';
  if (value === 'unsupported') return '不适用';
  return value ?? '—';
}

export function interpretationScopeLabel(value: string | null | undefined): string {
  if (value === 'solid_state_chemical_diffusivity') return '单电极固相化学扩散';
  if (value === 'model_dependent_apparent_transport') return '模型依赖表观输运';
  if (value === 'comparative_index_only') return '同条件比较口径（非本征扩散）';
  if (value === 'full_cell_apparent_response') return '整芯表观动力学响应（含双极叠加）';
  if (value === 'comparative') return '可用于同条件相对比较';
  if (value === 'restricted' || value === 'limited') return '仅作协议诊断，不跨材料直接对比';
  return value ?? '—';
}

export function resultStatus(entry: BatchAnalysisEntryV1): { label: string; tone: string } {
  if (entry.classification.analysisKind === 'gitt' && !entry.recipePlan.readyToAnalyze) {
    return { label: '等待确认实验信息', tone: 'caution' };
  }
  if (entry.pending) return { label: '分析中', tone: 'neutral' };
  if (entry.error) return { label: '分析失败', tone: 'negative' };
  if (!entry.analysis) return { label: '未分析', tone: 'neutral' };
  const { counts } = entry.analysis;
  const computedCount = counts.valid + counts.review + counts.rejected;
  if (computedCount > 0 && counts.notComputable > 0) {
    return { label: '部分完成计算', tone: 'caution' };
  }
  if (computedCount > 0) return { label: '已完成计算', tone: 'positive' };
  return { label: '没有可计算结果', tone: 'neutral' };
}

export async function downloadText(
  fileName: string,
  text: string,
  type = 'application/json',
): Promise<boolean> {
  const blob = new Blob([text], { type });
  return downloadBlob(fileName, blob);
}

export async function downloadBlob(
  fileName: string,
  blob: Blob,
  shouldContinue?: () => boolean,
): Promise<boolean> {
  const saved = await saveBlobWithNativeDialog(
    fileName,
    blob,
    undefined,
    undefined,
    undefined,
    shouldContinue,
  );
  return saved !== null;
}

export function jsonWithBigInt(value: unknown) {
  return JSON.stringify(
    value,
    (_key, entry) => (typeof entry === 'bigint' ? entry.toString() : entry),
    2,
  );
}

export function readableError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  try {
    const serialized = JSON.stringify(error);
    if (serialized && serialized !== '{}') return serialized;
  } catch {
    // Keep the stable fallback for values that cannot be serialized.
  }
  return fallback;
}

export function nextPaint() {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
  });
}

export function areStringSetsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export function formatExportCountBadge(
  mode: ExportSelectionModeV1,
  selectedCount: number,
  totalCount: number,
): string {
  if (mode === 'selected_curves' && totalCount > 0 && selectedCount < totalCount) {
    return ` (${selectedCount}/${totalCount})`;
  }
  return '';
}
