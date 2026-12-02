import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  Database,
  Download,
  FileArchive,
  FilePlus2,
  FileSearch,
  FlaskConical,
  FolderOpen,
  Gauge,
  Hash,
  Info,
  LoaderCircle,
  Microscope,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { NotifyOptions } from '../app/workbenchTypes';
import {
  SlidingIndicator,
  usePresence,
  useSlidingIndicator,
} from '../components/ui/motionPrimitives';
import type { CfxLiterature1200sAnalysisV1, WorkbenchSettings } from '../app/analyze';
import {
  MAXIMUM_CONCURRENT_ANALYSES,
  useBatchAnalysis,
  type BatchAnalysisEntryV1,
} from '../app/useBatchAnalysis';
import {
  buildDatasetRecipePlan,
  createDefaultWorkbenchRecipe,
  detectOutdatedMaterialSnapshots,
  resolveEffectiveDatasetGeometry,
  upgradeRecipeMaterialSnapshots,
  type WorkbenchRecipeV1,
} from '../app/recipe';
import {
  applyCellConfigurationAdaptation,
  detectProjectMaterialScope,
  getSphericalGeometryRecommendation,
  reconcileRecipeAfterFileImport,
  resolveGeometryFieldsForMaterialSwitch,
  resolveGeometryForMaterialSwitch,
} from '../app/materialAdaptation';
import type {
  MinimalRecipeAutoResolvedV1,
  RecipeCellConfigurationV1,
  RecipeGeometryInputModeV1,
  RecipeGeometryInputV1,
  RecipeMaterialPhysicalParametersV1,
  RecipeMaterialProfileIdV1,
  RecipeProtocolOverrideV1,
} from '../product/recipe';
import { classifyNewareProfile } from '../adapters/neware/events';
import {
  getMultiChemistryDemoScenario,
  listMultiChemistryDemoScenarios,
  type MultiChemistryDemoIdV1,
} from '../app/demo/multiChemistryDemos';
import type {
  DiffusionGeometryModeV1,
  ElectrodeRoleV1,
  MobileIonSpeciesV1,
} from '../science/contracts';
import {
  formatDiffusivitySymbol,
  formatDiffusivitySymbolForMaterial,
  getMaterialProfileById,
  listBuiltinMaterialProfiles,
  resolveMaterialProfile,
  suggestMaterialProfilesFromElectrochemistry,
  suggestMaterialProfilesFromTextHints,
  type BuiltinMaterialProfileIdV1,
} from '../science/materialPresets';
import { type WorkbenchDatasetV1 } from '../app/project';
import { assignDatasetColors, nextDatasetColor, removeDatasetsFromProject } from '../app/datasetManagement';
import { FileRemovalDialog } from '../components/workbench/FileRemovalDialog';
import { runProjectWorker } from '../app/projectWorker';
import type {
  NormalizeWorkerRequest,
  NormalizeWorkerResponse,
} from '../app/normalizeWorkerProtocol';
import { buildReleaseExportModel, serializeAuditRowsToCsv } from '../app/exportRows';
import {
  ORIGIN_STYLE_PRESET_OPTIONS,
  exportPulseOriginOpju,
  isTauriRuntime,
  saveBlobWithNativeDialog,
  type OriginStylePreset,
} from '../eis/bridge';
import { buildPulseOriginExportPayloadV1, type PulseOriginScopeV1 } from '../app/pulseOriginExport';
import type { PulseCrossModalPayload } from './CrossModalWorkbench';
import {
  DCR_PLOT_TIME_MINUTES_V1,
  buildDirectDcrPlotRowsV1,
  downsampleDcrOverviewPointsV1,
  prepareDcrTraceRowsV1,
  resolveBatchDcrEffectiveXModeV1,
  resolveDcrPulseZoomWindowMinV1,
  resolveDcrSeriesForExportV1,
  type DcrDirectPlotSourceV1,
  type DcrPlotXAxisModeV1,
  type DcrPlotYAxisModeV1,
} from '../app/dcrPlotExport';
import { buildDirectGittPlotRowsV1, type GittPlotXAxisModeV1 } from '../app/gittPlotExport';
import { buildReportSheets, type ReportRowV1, type ReportSheetInputV1 } from '../app/reportExport';
import { canonicalizeScientificJson } from '../science/hash';
import { createCf1MaterialPreset } from '../science/material';
import { summarizeProjectAnalysisStatusV1 } from '../product/projectStatus';
import {
  DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1,
  DCR_BATCH_EXTENDED_POINT_SPECS_V1,
  buildDcrBatchWorkbenchViewModelV1,
  type DcrBatchEventV1,
  type DcrBatchPointKeyV1,
  type DcrBatchPointStateV1,
} from '../product/dcr';
import { BatchTrendPlot, type BatchTrendPoint } from '../components/workbench/BatchTrendPlot';
import {
  SeriesVisibilityBar,
  type SeriesVisibilityItem,
} from '../components/workbench/SeriesVisibilityBar';
import { GittLiteratureDiagnostics } from '../components/workbench/GittLiteratureDiagnostics';
import { ResultsTable } from '../components/workbench/ResultsTable';
import { StatusBadge } from '../components/workbench/StatusBadge';
import { TimelinePlot } from '../components/workbench/TimelinePlot';
import {
  applySeriesSelectionActionV1,
  reconcileVisibleSeriesIdsV1,
  resolveExportDatasetIdsV1,
  type ExportSelectionModeV1,
} from '../product/seriesSelection';
import {
  buildGittOverviewVoltagePointsV1,
  buildGittPlotExportBundleV1,
  buildGittPulsePlotModelV1,
  isWhVoltageMetricPointEligible,
  rowsThroughCfxMedianVoltageFloor,
  visibleGittOverviewEntryIds,
  type UniversalGittPulseProfileV1,
  type UniversalGittSequenceProfileV1,
} from '../product/gitt';
import '../product-workbench.css';

type WorkspacePage = 'data' | 'dcr' | 'gitt' | 'report';
type BusyAction =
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
type DcrFilter = 'all' | DcrBatchPointStateV1;
type GittEventFilter = 'all' | 'main' | 'two_phase' | 'cutoff' | 'rest';
type GittYMetricMode = 'd_app' | 'overpotential' | 'apparent_r';

const RAW_PULSE_FILE_REGEX = /\.(ndax|cex|mpt|csv|txt|tsv|xlsx)$/i;

const ALL_MOBILE_IONS: ReadonlyArray<{ value: MobileIonSpeciesV1; label: string }> = [
  { value: 'Li+', label: 'Li⁺ (锂离子)' },
  { value: 'Na+', label: 'Na⁺ (钠离子)' },
  { value: 'K+', label: 'K⁺ (钾离子)' },
  { value: 'Zn2+', label: 'Zn²⁺ (锌离子)' },
  { value: 'Mg2+', label: 'Mg²⁺ (镁离子)' },
  { value: 'H+', label: 'H⁺ (质子/水系)' },
  { value: 'app', label: 'D_app (其他多价/表观载流子)' },
];

const ALL_DCR_METRIC_SPECS = [
  { ...DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1, displayLabel: '两电流差分终止点' },
  ...DCR_BATCH_EXTENDED_POINT_SPECS_V1,
] as const;

const BRANCH_CHARGE_COLORS = ['#d5a755', '#eb7359', '#a998f2', '#ef9fce', '#c4cf64', '#f2b65c'] as const;

type AuditFocus = {
  eventKey?: string;
  metricKey?: DcrBatchPointKeyV1;
  pulseId?: string;
} | null;

type GittDiagnosticPulseProfile = {
  pulses: ReadonlyArray<{
    sourcePulseId: string;
    sourceOrder: number;
    eventClassification: string;
  }>;
};

function diagnosticPulseIdForProfile(
  profile: GittDiagnosticPulseProfile | null | undefined,
  preferredPulseId: string | null,
): string | null {
  if (!profile) return null;
  return profile.pulses.find((pulse) => pulse.sourcePulseId === preferredPulseId)?.sourcePulseId
    ?? profile.pulses.find((pulse) => pulse.eventClassification === 'complete_1200s_standard_rest' && pulse.sourceOrder > 1)?.sourcePulseId
    ?? profile.pulses.find((pulse) => pulse.eventClassification === 'complete_1200s_standard_rest')?.sourcePulseId
    ?? profile.pulses[0]?.sourcePulseId
    ?? null;
}

function diagnosticPulseIdForUniversal(
  sequenceProfile: UniversalGittSequenceProfileV1,
  cfxLit: CfxLiterature1200sAnalysisV1 | null,
  preferredPulseId: string | null,
): string | null {
  if (preferredPulseId && sequenceProfile.pulses.some((pulse) => pulse.pulseId === preferredPulseId)) {
    return preferredPulseId;
  }
  if (cfxLit !== null) {
    return diagnosticPulseIdForProfile(cfxLit.comparativeProfile, preferredPulseId);
  }
  return sequenceProfile.pulses.find((pulse) => pulse.displayEligible && pulse.sourceOrder > 1)?.pulseId
    ?? sequenceProfile.pulses.find((pulse) => pulse.displayEligible)?.pulseId
    ?? sequenceProfile.pulses[0]?.pulseId
    ?? null;
}

type GittAnalyzedProfileEntry = {
  entry: BatchAnalysisEntryV1;
  sequenceProfile: UniversalGittSequenceProfileV1;
  cfxLit: CfxLiterature1200sAnalysisV1 | null;
};

const DEFAULT_SETTINGS: WorkbenchSettings = {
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

const PAGE_COPY: Record<WorkspacePage, { label: string }> = {
  data: { label: '项目数据' },
  dcr: { label: 'DCR 内阻' },
  gitt: { label: 'GITT 扩散' },
  report: { label: '报告与导出' },
};

function shortHash(hash: string) {
  return `${hash.slice(0, 10)}…${hash.slice(-8)}`;
}

function shortFileName(fileName: string, maximum = 28) {
  if (fileName.length <= maximum) return fileName;
  const extensionIndex = fileName.lastIndexOf('.');
  const extension = extensionIndex >= 0 ? fileName.slice(extensionIndex) : '';
  return `${fileName.slice(0, Math.max(6, maximum - extension.length - 1))}…${extension}`;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function formatNumber(value: number | null | undefined, digits = 4) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: digits }).format(value);
}

function formatScientific(value: number | null | undefined, digits = 4) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const absolute = Math.abs(value);
  if (absolute !== 0 && (absolute < 0.001 || absolute >= 10_000)) {
    return value.toExponential(Math.max(0, digits - 1));
  }
  return formatNumber(value, digits);
}

function formatPotential(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${formatNumber(value * 1000, 4)} mV`;
}

function formatPercent(value: number | null | undefined, digits = 3) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${formatNumber(value * 100, digits)}%`;
}

function formatResistance(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const absolute = Math.abs(value);
  if (absolute > 0 && absolute < 1) return `${formatNumber(value * 1000, 4)} mΩ`;
  if (absolute >= 1000) return `${formatNumber(value / 1000, 4)} kΩ`;
  return `${formatNumber(value, 4)} Ω`;
}

function formatSeconds(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (value >= 3600) return `${formatNumber(value / 3600, 4)} h`;
  if (value >= 60) return `${formatNumber(value / 60, 4)} min`;
  return `${formatNumber(value, 4)} s`;
}

function formatRecipeFactValue(fact: MinimalRecipeAutoResolvedV1) {
  if (fact.value === null) return '—';
  const numeric = typeof fact.value === 'number' ? formatNumber(fact.value, 5) : fact.value;
  if (fact.id === 'cf1_density_reference_2_25_g_per_cm3' || fact.id === 'material_density_default' || fact.id === 'material_density_user_override') {
    return `${numeric} g/cm³`;
  }
  if (fact.id === 'material_molar_mass_user_override') return `${numeric} g/mol`;
  if (fact.id === 'cf1_theoretical_capacity_865_mah_per_g' || fact.id === 'material_theoretical_capacity_default' || fact.id === 'material_theoretical_capacity_user_override') {
    return `${numeric} mAh/g`;
  }
  if (fact.id === 'electrode_diameter_project_value') return `${numeric} mm`;
  if (fact.id === 'electrode_area_project_value') return `${numeric} cm²`;
  if (fact.id === 'particle_radius_project_value') return `${numeric} μm`;
  if (fact.id === 'coated_sides_double') return '双面涂布 (2)';
  if (fact.id === 'neware_active_mass_metadata' || fact.id === 'active_mass_user_override') return `${numeric} mg`;
  return numeric;
}

function pointStateLabel(state: DcrBatchPointStateV1) {
  if (state === 'usable') return '已计算';
  if (state === 'review') return '已计算 · 有提示';
  return '目标点缺失';
}

function pointStateForTrend(state: DcrBatchPointStateV1): BatchTrendPoint['state'] {
  if (state === 'usable') return 'valid';
  if (state === 'review') return 'review';
  return 'not_computable';
}

function cfxGittEventLabel(eventClassification: string): string {
  if (eventClassification === 'complete_1200s_standard_rest') return '主比较序列';
  if (eventClassification === 'post_protocol_cutoff') return '协议截止后数据';
  if (eventClassification === 'excluded_cutoff_early') return '1.5 V 截止早停';
  if (eventClassification === 'excluded_post_rest_truncated') return '静置未完成';
  if (eventClassification === 'excluded_nonstandard_post_rest') return '非标准静置';
  return '未达到完整工步';
}

function cfxGittEventTone(eventClassification: string): 'comparative' | 'review' | 'missing' {
  if (eventClassification === 'complete_1200s_standard_rest') return 'comparative';
  if (eventClassification === 'excluded_cutoff_early' || eventClassification === 'post_protocol_cutoff') return 'review';
  return 'missing';
}

function cfxDisplayEligibilityLabel(eligibility: string): string {
  if (eligibility === 'included') return '进入主图';
  if (eligibility === 'excluded_comparison_target_median') return '低于中值电压比较目标';
  if (eligibility === 'excluded_protocol_cutoff') return '协议截止后审计';
  if (eligibility === 'excluded_not_computable') return '不可计算';
  return '协议/过程不匹配';
}

function newareTerminationLabel(termination: string | null | undefined, isCfx = true): string {
  if (termination === 'time_limit_reached') return isCfx ? '达到 1200 s 上限' : '达到工步时间上限';
  if (termination === 'stop_voltage_terminated') return isCfx ? '触发 1.5 V 截止' : '触发截止电压提前结束';
  if (termination === 'unknown_early_termination') return '提前结束，原因未知';
  return '未识别程序证据';
}

function newareRestLabel(postRestState: string | null | undefined, isCfx = true): string {
  if (postRestState === 'completed_standard_rest') return '4 h 静置完成';
  if (postRestState === 'completed_rest') return '后静置完成';
  if (postRestState === 'file_end_truncated') return '文件末尾静置截断';
  if (postRestState === 'ended_before_standard_rest') return isCfx ? '静置未达到 4 h' : '静置未达设定时长';
  return '后静置缺失';
}

function universalProtocolLabel(status: UniversalGittPulseProfileV1['protocolStatus']): string {
  if (status === 'compatible') return '主序列';
  if (status === 'post_protocol_cutoff') return '协议截止后数据';
  if (status === 'excluded_cutoff_early') return '截止早停';
  if (status === 'incomplete_pulse') return '未达到完整工步';
  if (status === 'insufficient_rest') return '静置不足';
  return '需复核';
}

function universalProtocolTone(status: UniversalGittPulseProfileV1['protocolStatus']): 'comparative' | 'review' | 'missing' {
  if (status === 'compatible') return 'comparative';
  if (status === 'review' || status === 'excluded_cutoff_early' || status === 'post_protocol_cutoff') return 'review';
  return 'missing';
}

function cellConfigLabel(cfg: RecipeCellConfigurationV1 | null | undefined): string {
  if (cfg === 'three_electrode') return '三电极';
  if (cfg === 'full_cell') return '全电池';
  return '扣式半电池';
}

function electrodeRoleLabel(role: ElectrodeRoleV1 | null | undefined): string {
  if (role === 'cathode') return '正极';
  if (role === 'anode') return '负极';
  return '未指定极性';
}

function resolveDatasetIdFromSeriesId(seriesId: string, candidateIds: readonly string[]): string {
  return candidateIds.find((candidate) => seriesId === candidate || seriesId.startsWith(`${candidate}:`)) ?? seriesId;
}

function positiveOrNull(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && Number.isFinite(value) && value > 0 ? value : null;
}

function resolveSequenceMaterialShortLabel(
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

function sanitizeRecipeForPersistence(recipe: WorkbenchRecipeV1): WorkbenchRecipeV1 {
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
            geometry: sel.geometry === null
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

function attachDcrSocBasisToRecipe(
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

function activeMassSourceLabel(sourceId: string | null | undefined): string {
  if (!sourceId) return '未提供';
  if (sourceId === 'neware_active_mass_metadata') return '读取自测试文件头活性质量';
  if (sourceId === 'active_mass_user_override') return '手动输入 / 项目确认值';
  if (sourceId === 'recipe_active_mass_override') return '工作台配方指定值';
  if (sourceId === 'none' || sourceId === 'missing') return '未提供';
  return sourceId;
}

function primaryComparisonLabel(value: string | null | undefined): string {
  if (value === 'included') return '纳入主比较';
  if (value === 'included_with_warnings') return '纳入（有提示）';
  if (value === 'excluded') return '不纳入主比较';
  return value ?? '—';
}

function sciCalculationStateLabel(value: string | null | undefined): string {
  if (value === 'computed') return '已计算';
  if (value === 'not_computable') return '不可计算';
  if (value === 'not_requested') return '未请求';
  return value ?? '—';
}

function sciQcStatusLabel(value: string | null | undefined): string {
  if (value === 'valid') return '通过';
  if (value === 'review') return '需复核';
  if (value === 'rejected') return '拒绝';
  return value ?? '—';
}

function modelApplicabilityLabel(value: string | null | undefined): string {
  if (value === 'supported') return '适用';
  if (value === 'limited') return '模型受限';
  if (value === 'unsupported') return '不适用';
  return value ?? '—';
}

function interpretationScopeLabel(value: string | null | undefined): string {
  if (value === 'solid_state_chemical_diffusivity') return '单电极固相化学扩散';
  if (value === 'model_dependent_apparent_transport') return '模型依赖表观输运';
  if (value === 'comparative_index_only') return '同条件比较口径（非本征扩散）';
  if (value === 'full_cell_apparent_response') return '整芯表观动力学响应（含双极叠加）';
  if (value === 'comparative') return '可用于同条件相对比较';
  if (value === 'restricted' || value === 'limited') return '仅作协议诊断，不跨材料直接对比';
  return value ?? '—';
}

function resultStatus(entry: BatchAnalysisEntryV1): { label: string; tone: string } {
  if (entry.classification.analysisKind === 'gitt' && !entry.recipePlan.readyToAnalyze) {
    return { label: '等待确认实验信息', tone: 'caution' };
  }
  if (entry.pending) return { label: '分析中', tone: 'neutral' };
  if (entry.error) return { label: '分析失败', tone: 'negative' };
  if (!entry.analysis) return { label: '未分析', tone: 'neutral' };
  const { counts } = entry.analysis;
  const computedCount = counts.valid + counts.review + counts.rejected;
  if (computedCount > 0 && counts.notComputable > 0) return { label: '部分完成计算', tone: 'caution' };
  if (computedCount > 0) return { label: '已完成计算', tone: 'positive' };
  return { label: '没有可计算结果', tone: 'neutral' };
}

async function downloadText(fileName: string, text: string, type = 'application/json'): Promise<boolean> {
  const blob = new Blob([text], { type });
  return downloadBlob(fileName, blob);
}

async function downloadBlob(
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

function jsonWithBigInt(value: unknown) {
  return JSON.stringify(value, (_key, entry) => (typeof entry === 'bigint' ? entry.toString() : entry), 2);
}

function readableError(error: unknown, fallback: string): string {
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

function nextPaint() {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
  });
}

function areStringSetsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function formatExportCountBadge(
  mode: ExportSelectionModeV1,
  selectedCount: number,
  totalCount: number,
): string {
  if (mode === 'selected_curves' && totalCount > 0 && selectedCount < totalCount) {
    return ` (${selectedCount}/${totalCount})`;
  }
  return '';
}

function EmptyState({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: React.ReactNode;
}) {
  return (
    <section className="product-empty-state">
      <div className="product-empty-state__trace" aria-hidden="true">
        <span /><span /><span /><span />
      </div>
      <h2>{title}</h2>
      <p>{detail}</p>
      {action}
    </section>
  );
}

export interface PulseProjectBridge {
  hasDatasets: () => boolean;
  exportArchiveBlob: () => Promise<Blob | null>;
  resetProject: () => void;
}

export interface PulseFileBatchHandoff {
  id: number;
  epoch: number;
  files: File[];
}

export interface PulseProjectHandoff {
  id: number;
  epoch: number;
  file: File;
}

export interface PulseWorkbenchProps {
  projectEpoch?: number;
  externalPulseBatches?: PulseFileBatchHandoff[];
  externalProjectHandoffs?: PulseProjectHandoff[];
  onConsumePulseBatch?: (id: number) => void;
  onConsumeProjectHandoff?: (id: number) => void;
  externalPulseFiles?: File[];
  externalProjectFile?: File | null;
  onPulseFilesConsumed?: () => void;
  onProjectFileConsumed?: () => void;
  onExternalConsumed?: () => void;
  onStatsChange?: (stats: { total: number; gitt: number; dcr: number }) => void;
  onCrossModalChange?: (payload: PulseCrossModalPayload) => void;
  projectBridgeRef?: React.MutableRefObject<PulseProjectBridge | null>;
  onNotify?: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

export function PulseWorkbench({
  projectEpoch = 0,
  externalPulseBatches,
  externalProjectHandoffs,
  onConsumePulseBatch,
  onConsumeProjectHandoff,
  externalPulseFiles,
  externalProjectFile,
  onPulseFilesConsumed,
  onProjectFileConsumed,
  onExternalConsumed,
  onStatsChange,
  onCrossModalChange,
  projectBridgeRef,
  onNotify,
}: PulseWorkbenchProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const navBarRef = useRef<HTMLElement | null>(null);
  const geometryModeRef = useRef<HTMLDivElement | null>(null);
  const pendingAutoRouteRef = useRef(false);
  const lastAuditFocusTriggerRef = useRef<HTMLElement | null>(null);
  const auditCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const openSeqRef = useRef(0);
  const [page, setPage] = useState<WorkspacePage>('data');
  const [datasets, setDatasets] = useState<WorkbenchDatasetV1[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checkedDatasetIds, setCheckedDatasetIds] = useState<Set<string>>(() => new Set());
  const [pendingRemovalIds, setPendingRemovalIds] = useState<ReadonlySet<string> | null>(null);
  const [settings, setSettings] = useState<WorkbenchSettings>(DEFAULT_SETTINGS);
  const [analysisSettings, setAnalysisSettings] = useState<WorkbenchSettings>(DEFAULT_SETTINGS);
  // `recipe` is a draft. Persist only operator geometry/parameter habits under v2 so
  // new sessions always start with clean per-file material recognition.
  const [recipe, setRecipe] = useState<WorkbenchRecipeV1>(() => {
    const base = createDefaultWorkbenchRecipe();
    try {
      const saved = window.localStorage?.getItem('ecm.pulseRecipe.v2');
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<WorkbenchRecipeV1>;
        return {
          ...base,
          ...(parsed.geometryInputMode ? { geometryInputMode: parsed.geometryInputMode } : {}),
          ...(parsed.electrodeDiameterMm !== undefined ? { electrodeDiameterMm: parsed.electrodeDiameterMm } : {}),
          ...(parsed.electrodeAreaCm2 !== undefined ? { electrodeAreaCm2: parsed.electrodeAreaCm2 } : {}),
          ...(parsed.coatedSides ? { coatedSides: parsed.coatedSides } : {}),
          ...(parsed.particleRadiusUm !== undefined ? { particleRadiusUm: parsed.particleRadiusUm } : {}),
          ...(parsed.diffusionGeometryMode ? { diffusionGeometryMode: parsed.diffusionGeometryMode } : {}),
          ...(parsed.cellConfiguration ? { cellConfiguration: parsed.cellConfiguration } : {}),
          ...(parsed.materialParametersByProfileId
            ? { materialParametersByProfileId: parsed.materialParametersByProfileId }
            : {}),
        };
      }
    } catch {
      // Ignore storage error
    }
    return base;
  });
  const [analysisRecipe, setAnalysisRecipe] = useState<WorkbenchRecipeV1>(() => recipe);

  const persistUserRecipeHabits = (nextRecipe: WorkbenchRecipeV1) => {
    try {
      const habits = {
        geometryInputMode: nextRecipe.geometryInputMode,
        electrodeDiameterMm: nextRecipe.electrodeDiameterMm,
        electrodeAreaCm2: nextRecipe.electrodeAreaCm2,
        coatedSides: nextRecipe.coatedSides,
        particleRadiusUm: nextRecipe.particleRadiusUm,
        diffusionGeometryMode: nextRecipe.diffusionGeometryMode,
        cellConfiguration: nextRecipe.cellConfiguration,
        materialParametersByProfileId: nextRecipe.materialParametersByProfileId,
      };
      window.localStorage?.setItem('ecm.pulseRecipe.v2', JSON.stringify(habits));
    } catch {
      // Ignore storage error
    }
  };
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const [operationStatus, setOperationStatus] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const notifyUser = (
    message: string,
    tone: 'info' | 'ok' | 'warn' | 'err' = 'info',
    options?: NotifyOptions,
  ) => {
    if (onNotify) {
      setNotice(null);
      onNotify(message, tone, options);
    } else {
      setNotice(message);
    }
  };
  const demoScenarios = useMemo(() => listMultiChemistryDemoScenarios(), []);
  const builtinMaterialProfiles = useMemo(() => listBuiltinMaterialProfiles(), []);
  const materialProfileGroups = useMemo(() => {
    const groups = new Map<string, typeof builtinMaterialProfiles[number][]>();
    for (const profile of builtinMaterialProfiles) {
      const arr = groups.get(profile.group) ?? [];
      arr.push(profile);
      groups.set(profile.group, arr);
    }
    return [...groups.entries()];
  }, [builtinMaterialProfiles]);
  const [demoMenuOpen, setDemoMenuOpen] = useState(false);
  const demoMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!demoMenuOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (demoMenuRef.current && !demoMenuRef.current.contains(event.target as Node)) {
        setDemoMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDemoMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [demoMenuOpen]);
  const [dcrSocBasisByDatasetId, setDcrSocBasisByDatasetId] = useState<
    Record<string, { qrefAh: number; initialSocPct: number }>
  >({});
  const [dcrMetricSelection, setDcrMetricSelection] = useState<'auto' | DcrBatchPointKeyV1>('auto');
  const [dcrXAxisMode, setDcrXAxisMode] = useState<DcrPlotXAxisModeV1>('auto');
  const [dcrYAxisMode, setDcrYAxisMode] = useState<DcrPlotYAxisModeV1>('ohm');
  const [dcrAreaOverrideInput, setDcrAreaOverrideInput] = useState('');
  const [dcrFilter, setDcrFilter] = useState<DcrFilter>('all');
  const [dcrShowAllFiles, setDcrShowAllFiles] = useState(true);
  const [dcrTraceWindow, setDcrTraceWindow] = useState<'full' | 'pulse_zoom'>('full');
  const [dcrTrimInitialRest, setDcrTrimInitialRest] = useState(true);
  const [gittEventFilter, setGittEventFilter] = useState<GittEventFilter>('main');
  const [gittYMetricMode, setGittYMetricMode] = useState<GittYMetricMode>('d_app');
  const [gittXAxisMode, setGittXAxisMode] = useState<GittPlotXAxisModeV1>('voltage');
  const [hideTwoPhasePlateaus, setHideTwoPhasePlateaus] = useState(false);
  const [hideSphericalFoExceeded, setHideSphericalFoExceeded] = useState(false);
  const [gittVoltageMetricReverseY, setGittVoltageMetricReverseY] = useState(true);
  const [gittShowAllFiles, setGittShowAllFiles] = useState(true);
  const [d50InputDraft, setD50InputDraft] = useState<string>(() => (
    recipe.particleRadiusUm !== null &&
    recipe.particleRadiusUm !== undefined &&
    Number.isFinite(recipe.particleRadiusUm) &&
    recipe.particleRadiusUm > 0
      ? String(Number((recipe.particleRadiusUm * 2).toPrecision(6)))
      : ''
  ));
  const gittAutoShownMultiRef = useRef(false);
  const [gittVisibleIds, setGittVisibleIds] = useState<Set<string>>(() => new Set());
  const gittKnownIdsRef = useRef<Set<string>>(new Set());
  const [dcrVisibleIds, setDcrVisibleIds] = useState<Set<string>>(() => new Set());
  const dcrKnownIdsRef = useRef<Set<string>>(new Set());
  const [exportSelectionMode, setExportSelectionMode] = useState<ExportSelectionModeV1>('selected_curves');
  const prevProjectEpochRef = useRef(projectEpoch);
  const [selectedGittPulseId, setSelectedGittPulseId] = useState<string | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditFocus, setAuditFocus] = useState<AuditFocus>(null);
  const [showAuditCandidates, setShowAuditCandidates] = useState(false);
  const [originStylePreset, setOriginStylePreset] = useState<OriginStylePreset>(() => {
    try {
      const saved = window.localStorage?.getItem('ecm.originStylePreset.pulse.v2');
      if (saved === 'classic_heavy' || saved === 'acs_modern' || saved === 'nature_clean') {
        return saved;
      }
    } catch {
      // Ignore storage read error
    }
    return 'classic_heavy';
  });

  useEffect(() => {
    try {
      window.localStorage?.setItem('ecm.originStylePreset.pulse.v2', originStylePreset);
    } catch {
      // Ignore storage write error
    }
  }, [originStylePreset]);

  useEffect(() => {
    if (settings === analysisSettings) return undefined;
    const timer = window.setTimeout(() => setAnalysisSettings(settings), 250);
    return () => window.clearTimeout(timer);
  }, [analysisSettings, settings]);

  const { entries, pendingCount, retryKeys } = useBatchAnalysis(
    datasets, analysisSettings, analysisRecipe, busyAction === 'import' || busyAction === 'open-project',
  );
  const settingsPending = settings !== analysisSettings;
  const isBusy = busyAction !== null;
  const analysisPending = pendingCount > 0;

  const selectedEntry = useMemo(
    () => entries.find((entry) => entry.loaded.id === selectedId) ?? entries[0] ?? null,
    [entries, selectedId],
  );

  useEffect(() => {
    if (!auditOpen || !selectedEntry) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAuditOpen(false);
        setAuditFocus(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [auditOpen, selectedEntry]);

  // Render the next required fact from the draft recipe, rather than exposing
  // the science-core configuration. The running batch still uses
  // `analysisRecipe`, so editing a field cannot silently recalculate a file.
  const draftRecipePlans = useMemo(
    () => entries.map((entry) => {
      const draftClassification = classifyNewareProfile(entry.loaded.canonical, {
        protocolOverride: recipe.protocolOverride,
      });
      return {
        entry,
        draftClassification,
        plan: buildDatasetRecipePlan(entry.loaded.canonical, draftClassification, recipe),
      };
    }),
    [entries, recipe],
  );
  const draftPlanByDatasetId = useMemo(
    () => new Map(draftRecipePlans.map((item) => [item.entry.loaded.id, item])),
    [draftRecipePlans],
  );
  const gittDraftRecipePlans = useMemo(
    () => draftRecipePlans.filter(({ plan }) => plan.analysisKind === 'gitt'),
    [draftRecipePlans],
  );
  const blockedGittDraftRecipePlans = useMemo(
    () => gittDraftRecipePlans.filter(({ plan }) => !plan.readyToAnalyze),
    [gittDraftRecipePlans],
  );
  const recipeHasUncommittedChanges = useMemo(
    () => canonicalizeScientificJson(recipe) !== canonicalizeScientificJson(analysisRecipe),
    [analysisRecipe, recipe],
  );
  const gittRecipePending = blockedGittDraftRecipePlans.length > 0 ||
    (gittDraftRecipePlans.length > 0 && recipeHasUncommittedChanges);
  const projectAnalysisSummary = summarizeProjectAnalysisStatusV1({
    analysisPending,
    pendingAnalysisCount: pendingCount,
    blockedGittCount: blockedGittDraftRecipePlans.length,
    recipeHasUncommittedChanges,
    gittDatasetCount: gittDraftRecipePlans.length,
  });
  const selectedGittDraftRecipePlan = useMemo(
    () => gittDraftRecipePlans.find(({ entry }) => entry.loaded.id === selectedEntry?.loaded.id)
      ?? blockedGittDraftRecipePlans[0]
      ?? gittDraftRecipePlans[0]
      ?? null,
    [blockedGittDraftRecipePlans, gittDraftRecipePlans, selectedEntry?.loaded.id],
  );
  const effectiveSelectedGeometry = useMemo(
    () => resolveEffectiveDatasetGeometry(recipe, selectedGittDraftRecipePlan?.plan.sourceFileHash ?? null),
    [recipe, selectedGittDraftRecipePlan?.plan.sourceFileHash],
  );
  useEffect(() => {
    const activeRadius = effectiveSelectedGeometry.particleRadiusUm;
    const parsedD50 = d50InputDraft.trim() === '' ? null : Number(d50InputDraft.trim());
    if (activeRadius === null || activeRadius === undefined) {
      if (d50InputDraft !== '' && parsedD50 !== null && Number.isFinite(parsedD50) && parsedD50 > 0) {
        setD50InputDraft('');
      }
      return;
    }
    if (Number.isFinite(activeRadius) && activeRadius > 0) {
      if (parsedD50 === null || Math.abs(parsedD50 / 2 - activeRadius) > 1e-9) {
        setD50InputDraft(String(Number((activeRadius * 2).toPrecision(6))));
      }
    }
  }, [d50InputDraft, effectiveSelectedGeometry.particleRadiusUm]);

  // Auto-commit ready per-file or protocol recipe edits without waiting for unrelated pending files
  useEffect(() => {
    if (entries.length === 0 || !recipeHasUncommittedChanges) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setAnalysisRecipe(recipe);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [entries.length, recipe, recipeHasUncommittedChanges]);

  // First import into an empty workspace with DCR-only files lands straight on the DCR tab
  useEffect(() => {
    if (!pendingAutoRouteRef.current || entries.length === 0) return;
    pendingAutoRouteRef.current = false;
    const hasDcr = entries.some((e) => e.classification.analysisKind === 'dcr');
    const hasGitt = entries.some((e) => e.classification.analysisKind === 'gitt');
    if (hasDcr && !hasGitt) {
      setPage('dcr');
    }
  }, [entries]);

  const navIndicator = useSlidingIndicator(navBarRef, page, [datasets.length]);
  const geometryIndicator = useSlidingIndicator(
    geometryModeRef,
    page === 'data' && entries.length > 0 ? effectiveSelectedGeometry.inputMode : null,
    [page, selectedGittDraftRecipePlan?.entry.loaded.id, effectiveSelectedGeometry.inputMode],
  );
  const auditActive = auditOpen && Boolean(selectedEntry);
  const auditPresence = usePresence(auditActive, 170);

  useEffect(() => {
    if (auditActive) {
      lastAuditFocusTriggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const frame = window.requestAnimationFrame(() => auditCloseBtnRef.current?.focus());
      return () => window.cancelAnimationFrame(frame);
    }
    if (lastAuditFocusTriggerRef.current?.isConnected) {
      lastAuditFocusTriggerRef.current.focus();
      lastAuditFocusTriggerRef.current = null;
    }
    return undefined;
  }, [auditActive]);

  const dcrInputs = useMemo(
    () => entries.flatMap((entry) => (
      entry.classification.analysisKind === 'dcr' && entry.analysis !== null
        ? [{
            dataset: entry.loaded,
            analysis: entry.analysis,
            ...(dcrSocBasisByDatasetId[entry.loaded.id]
              ? { socBasis: dcrSocBasisByDatasetId[entry.loaded.id] }
              : {}),
          }]
        : []
    )),
    [dcrSocBasisByDatasetId, entries],
  );
  const dcrModel = useMemo(
    () => buildDcrBatchWorkbenchViewModelV1(dcrInputs),
    [dcrInputs],
  );

  const gittAnalyzedProfiles = useMemo<GittAnalyzedProfileEntry[]>(
    () => entries.flatMap((entry) => {
      const sequenceProfile = entry.analysis?.gittSequenceProfile ?? null;
      if (entry.classification.analysisKind !== 'gitt' || sequenceProfile === null) return [];
      return [{
        entry,
        sequenceProfile,
        cfxLit: entry.analysis?.cfxLiterature1200s ?? null,
      }];
    }),
    [entries],
  );

  const selectedGittProfile = useMemo(
    () => gittAnalyzedProfiles.find(({ entry }) => entry.loaded.id === selectedEntry?.loaded.id)
      ?? gittAnalyzedProfiles[0]
      ?? null,
    [gittAnalyzedProfiles, selectedEntry],
  );

  const gittAvailableIds = useMemo(
    () => gittAnalyzedProfiles.map((x) => x.entry.loaded.id),
    [gittAnalyzedProfiles],
  );

  useEffect(() => {
    if (!gittAutoShownMultiRef.current && gittAnalyzedProfiles.length >= 2) {
      gittAutoShownMultiRef.current = true;
      setGittShowAllFiles(true);
    }
  }, [gittAnalyzedProfiles.length]);

  useEffect(() => {
    if (prevProjectEpochRef.current !== projectEpoch) {
      prevProjectEpochRef.current = projectEpoch;
      gittKnownIdsRef.current = new Set();
      dcrKnownIdsRef.current = new Set();
      gittAutoShownMultiRef.current = false;
      setGittVisibleIds((prev) => (prev.size === 0 ? prev : new Set()));
      setDcrVisibleIds((prev) => (prev.size === 0 ? prev : new Set()));
      return;
    }
    if (datasets.length === 0) {
      gittKnownIdsRef.current = new Set();
      dcrKnownIdsRef.current = new Set();
      gittAutoShownMultiRef.current = false;
      setGittVisibleIds((prev) => (prev.size === 0 ? prev : new Set()));
      setDcrVisibleIds((prev) => (prev.size === 0 ? prev : new Set()));
    }
  }, [datasets.length, projectEpoch]);

  const effectiveGittVisibleIds = useMemo(
    () => reconcileVisibleSeriesIdsV1(gittVisibleIds, gittKnownIdsRef.current, gittAvailableIds).visibleIds,
    [gittAvailableIds, gittVisibleIds],
  );

  useEffect(() => {
    const knownPending = entries.some(
      (e) => e.classification.analysisKind === 'gitt' && e.pending && gittKnownIdsRef.current.has(e.loaded.id),
    );
    if (knownPending) return;
    const reconciled = reconcileVisibleSeriesIdsV1(gittVisibleIds, gittKnownIdsRef.current, gittAvailableIds);
    gittKnownIdsRef.current = reconciled.knownIds;
    if (!areStringSetsEqual(gittVisibleIds, reconciled.visibleIds)) {
      setGittVisibleIds(reconciled.visibleIds);
    }
  }, [entries, gittAvailableIds, gittVisibleIds]);

  const gittHiddenIds = useMemo(
    () => new Set(gittAvailableIds.filter((id) => !effectiveGittVisibleIds.has(id))),
    [effectiveGittVisibleIds, gittAvailableIds],
  );

  const gittComparisonHiddenIds = useMemo(() => {
    const hidden = new Set<string>();
    for (const { entry, sequenceProfile } of gittAnalyzedProfiles) {
      if (!gittHiddenIds.has(entry.loaded.id)) continue;
      hidden.add(entry.loaded.id);
      hidden.add(`${entry.loaded.id}:discharge`);
      hidden.add(`${entry.loaded.id}:charge`);
      for (const branch of sequenceProfile.branches) {
        hidden.add(`${entry.loaded.id}:${branch.branchId}`);
      }
    }
    return hidden;
  }, [gittAnalyzedProfiles, gittHiddenIds]);

  const gittVisibilityItems = useMemo<SeriesVisibilityItem[]>(
    () => gittAnalyzedProfiles.map(({ entry, sequenceProfile }) => {
      const materialLabel = resolveSequenceMaterialShortLabel(
        sequenceProfile,
        entry.resolvedSettings?.recipeMaterialProfileId,
      );
      const branchHint = sequenceProfile.branches.length > 1 ? ' · 双极性' : '';
      return {
        id: entry.loaded.id,
        label: `${materialLabel}${branchHint} · ${shortFileName(entry.loaded.fileName, 44)}`,
        fullTitle: `${sequenceProfile.materialDisplayName} (${cellConfigLabel(sequenceProfile.cellConfiguration)}) · ${entry.loaded.fileName}`,
        color: entry.loaded.displayColor ?? '#44B6C6',
      };
    }),
    [gittAnalyzedProfiles],
  );

  const gittOverviewStepInfoByEntryId = useMemo(() => {
    const byEntry = new Map<string, Map<string, { pulseId: string; order: number; phaseLabel: string }>>();
    for (const { entry, sequenceProfile, cfxLit } of gittAnalyzedProfiles) {
      const stepInfoById = new Map<string, { pulseId: string; order: number; phaseLabel: string }>();
      if (cfxLit !== null) {
        for (const ev of cfxLit.programExecution.allEvents) {
          stepInfoById.set(ev.pulseAnalysisStepId, {
            pulseId: ev.sourcePulseId,
            order: ev.sourceOrder,
            phaseLabel: ev.stepPolarity === 'charge' ? '恒流充电脉冲' : '恒流放电脉冲',
          });
          if (ev.postRestAnalysisStepId !== null) {
            stepInfoById.set(ev.postRestAnalysisStepId, {
              pulseId: ev.sourcePulseId,
              order: ev.sourceOrder,
              phaseLabel: '后静置弛豫',
            });
          }
        }
      } else {
        const stepOrder: string[] = [];
        const stepTypeById = new Map<string, string>();
        for (const row of entry.loaded.canonical.rows) {
          if (!stepTypeById.has(row.analysisStepId)) {
            stepOrder.push(row.analysisStepId);
            stepTypeById.set(row.analysisStepId, row.canonicalStepType);
          }
        }
        const activeStepIds = stepOrder.filter((id) => stepTypeById.get(id) !== 'rest');
        sequenceProfile.pulses.forEach((pulse, idx) => {
          const matchedStepId =
            stepOrder.find((id) => pulse.pulseId === id || pulse.pulseId.endsWith(`:${id}`))
            ?? activeStepIds[Math.max(0, pulse.sourceOrder - 1)]
            ?? activeStepIds[idx];
          if (!matchedStepId) return;
          stepInfoById.set(matchedStepId, {
            pulseId: pulse.pulseId,
            order: pulse.sourceOrder,
            phaseLabel: pulse.polarity === 'charge' ? '恒流充电脉冲' : '恒流放电脉冲',
          });
          const stepIdx = stepOrder.indexOf(matchedStepId);
          const nextStepId = stepIdx >= 0 ? stepOrder[stepIdx + 1] : undefined;
          if (nextStepId && stepTypeById.get(nextStepId) === 'rest' && !stepInfoById.has(nextStepId)) {
            stepInfoById.set(nextStepId, {
              pulseId: pulse.pulseId,
              order: pulse.sourceOrder,
              phaseLabel: '后静置弛豫',
            });
          }
        });
      }
      byEntry.set(entry.loaded.id, stepInfoById);
    }
    return byEntry;
  }, [gittAnalyzedProfiles]);

  const gittOverviewPoints = useMemo<BatchTrendPoint[]>(
    () => {
      const visibleEntryIds = new Set(visibleGittOverviewEntryIds(
        gittAvailableIds,
        selectedGittProfile?.entry.loaded.id ?? selectedEntry?.loaded.id ?? null,
        gittShowAllFiles,
      ));
      return gittAnalyzedProfiles.filter(({ entry }) => visibleEntryIds.has(entry.loaded.id)).flatMap(({ entry, sequenceProfile, cfxLit }) => {
        const materialLabel = resolveSequenceMaterialShortLabel(
          sequenceProfile,
          entry.resolvedSettings?.recipeMaterialProfileId,
        );
        const seriesColor = entry.loaded.displayColor;
        const seriesLabel = `${materialLabel} · ${entry.loaded.fileName}`;
        const retainedRows = cfxLit !== null && sequenceProfile.isCfxComparative
          ? rowsThroughCfxMedianVoltageFloor(
              entry.loaded.canonical.rows,
              cfxLit.programExecution,
              cfxLit.comparativeProfile,
            )
          : entry.loaded.canonical.rows;
        const rowById = new Map(retainedRows.map((row) => [row.rowId, row]));
        const stepInfoById = gittOverviewStepInfoByEntryId.get(entry.loaded.id) ?? new Map();
        return buildGittOverviewVoltagePointsV1(retainedRows, 1600).map((point) => {
          const sourceRow = rowById.get(point.id);
          const stepInfo = sourceRow ? stepInfoById.get(sourceRow.analysisStepId) : undefined;
          const fallbackPhase = sourceRow?.canonicalStepType === 'rest'
            ? '静置段'
            : sourceRow?.canonicalStepType === 'charge'
              ? '充电段'
              : '放电段';
          const timeDisplay = point.timeMinutes >= 60
            ? `${formatNumber(point.timeMinutes, 5)} min (${(point.timeMinutes / 60).toFixed(2)} h)`
            : `${formatNumber(point.timeMinutes, 5)} min`;
          return {
            id: `${entry.loaded.id}:${point.id}`,
            x: point.timeMinutes,
            y: point.voltageV,
            label: `${seriesLabel} · ${point.timeMinutes.toFixed(1)} min`,
            seriesLabel,
            seriesId: entry.loaded.id,
            seriesColor,
            state: 'neutral' as const,
            tooltipTitle: seriesLabel,
            tooltipRows: [
              { label: '时间', value: timeDisplay },
              { label: '电压', value: `${point.voltageV.toFixed(4)} V` },
              ...(sourceRow !== undefined
                ? [
                  { label: '电流', value: `${(sourceRow.currentA * 1000).toFixed(4)} mA` },
                  {
                    label: '工步阶段',
                    value: stepInfo !== undefined
                      ? `脉冲 #${stepInfo.order} (${stepInfo.phaseLabel})`
                      : fallbackPhase,
                  },
                ]
                : []),
            ],
            tooltipHint: stepInfo !== undefined ? '点击切换至该脉冲单段诊断图' : null,
          };
        });
      });
    },
    [
      gittAnalyzedProfiles,
      gittAvailableIds,
      gittOverviewStepInfoByEntryId,
      gittShowAllFiles,
      selectedEntry?.loaded.id,
      selectedGittProfile?.entry.loaded.id,
    ],
  );

  const gittComparisonChart = useMemo(() => {
    const visibleEntryIds = new Set(visibleGittOverviewEntryIds(
      gittAvailableIds,
      selectedGittProfile?.entry.loaded.id ?? selectedEntry?.loaded.id ?? null,
      gittShowAllFiles,
    ));
    const activeEntries = gittAnalyzedProfiles.filter(({ entry }) => visibleEntryIds.has(entry.loaded.id));
    const unhiddenActiveEntries = activeEntries.filter(({ entry }) => !gittShowAllFiles || !gittHiddenIds.has(entry.loaded.id));
    const directionEntries = unhiddenActiveEntries.length > 0 ? unhiddenActiveEntries : activeEntries;

    const visibleSymbols = new Set(directionEntries.map(({ sequenceProfile }) => sequenceProfile.diffusivitySymbolUi));
    const diffusivitySymbolUi = visibleSymbols.size === 1
      ? Array.from(visibleSymbols)[0]
      : 'D_app';

    const hasAnode = directionEntries.some(({ sequenceProfile }) => sequenceProfile.electrodeRole === 'anode');
    const hasCharge = directionEntries.some(({ sequenceProfile }) => sequenceProfile.summary.chargePulseCount > 0);
    const reverseX = gittXAxisMode === 'voltage' && !hasAnode && !hasCharge && directionEntries.length > 0;

    const points: BatchTrendPoint[] = [];
    const ownerByPulseId = new Map<string, string>();

    activeEntries.forEach(({ entry, sequenceProfile, cfxLit }, entryIdx) => {
      const materialLabel = resolveSequenceMaterialShortLabel(
        sequenceProfile,
        entry.resolvedSettings?.recipeMaterialProfileId,
      );
      const resultById = new Map((entry.analysis?.gittResults ?? []).map((result) => [result.pulseId, result]));
      const hasMultiBranches = sequenceProfile.branches.length > 1
        || (sequenceProfile.summary.chargePulseCount > 0 && sequenceProfile.summary.dischargePulseCount > 0);

      for (const pulse of sequenceProfile.pulses) {
        const result = resultById.get(pulse.pulseId);
        const baseEligible = gittYMetricMode === 'd_app'
          ? pulse.displayEligible
          : pulse.overpotentialEligible;
        const eligibleByPlateau = hideTwoPhasePlateaus
          ? baseEligible && !pulse.twoPhasePlateauSuspected
          : baseEligible;
        const eligibleBySphericalFo =
          gittYMetricMode === 'd_app' && hideSphericalFoExceeded
            ? eligibleByPlateau && pulse.sphericalFoBoundaryExceeded !== true
            : eligibleByPlateau;
        if (!eligibleBySphericalFo) continue;
        if (
          gittYMetricMode === 'd_app' &&
          cfxLit !== null &&
          sequenceProfile.isCfxComparative &&
          result !== undefined &&
          !isWhVoltageMetricPointEligible(result)
        ) {
          continue;
        }

        const xVal = gittXAxisMode === 'voltage'
          ? pulse.medianVoltageV
          : gittXAxisMode === 'specific_capacity'
            ? pulse.cumulativeSpecificCapacityMahPerG
            : gittXAxisMode === 'soc'
              ? pulse.socPct
              : pulse.halfCycleProgressPct;
        if (xVal === null || !Number.isFinite(xVal)) continue;

        const yVal = gittYMetricMode === 'd_app'
          ? pulse.dAppCm2PerS
          : gittYMetricMode === 'overpotential'
            ? pulse.polarizationOverpotentialMv
            : pulse.apparentPulseResistanceOhm;
        if (yVal === null || !Number.isFinite(yVal) || (gittYMetricMode === 'd_app' && yVal <= 0)) {
          continue;
        }

        const branchTag = pulse.polarity === 'charge' ? 'Chg' : 'DChg';
        const seriesId = hasMultiBranches ? `${entry.loaded.id}:${pulse.branchId}` : entry.loaded.id;
        const seriesLabel = hasMultiBranches
          ? `${materialLabel} · ${shortFileName(entry.loaded.fileName, 20)} (${branchTag})`
          : `${materialLabel} · ${entry.loaded.fileName}`;
        const seriesColor = hasMultiBranches && pulse.polarity === 'charge'
          ? BRANCH_CHARGE_COLORS[entryIdx % BRANCH_CHARGE_COLORS.length]
          : entry.loaded.displayColor;

        ownerByPulseId.set(pulse.pulseId, entry.loaded.id);
        points.push({
          id: pulse.pulseId,
          x: xVal,
          y: yVal,
          label: `${seriesLabel} · 脉冲 #${pulse.sourceOrder}`,
          seriesLabel,
          seriesId,
          seriesColor,
          seriesOrder: pulse.sourceOrder,
          state:
            pulse.twoPhasePlateauSuspected || pulse.sphericalFoBoundaryExceeded
              ? ('review' as const)
              : ('neutral' as const),
          tooltipTitle: `${materialLabel} · ${shortFileName(entry.loaded.fileName, 30)}`,
          tooltipRows: [
            { label: '脉冲序号', value: `#${pulse.sourceOrder}${hasMultiBranches ? ` (${branchTag})` : ''}` },
            ...(pulse.medianVoltageV !== null
              ? [{ label: '中值电压', value: `${pulse.medianVoltageV.toFixed(4)} V` }]
              : []),
            ...(pulse.cumulativeSpecificCapacityMahPerG !== null
              ? [{ label: '比容量', value: `${formatNumber(pulse.cumulativeSpecificCapacityMahPerG, 4)} mAh·g⁻¹` }]
              : []),
            ...(pulse.socPct !== null
              ? [{ label: '校准 SOC', value: `${formatNumber(pulse.socPct, 4)}%` }]
              : []),
            ...(pulse.halfCycleProgressPct !== null
              ? [{ label: '半周进度', value: `${formatNumber(pulse.halfCycleProgressPct, 4)}%` }]
              : []),
            { label: `${sequenceProfile.diffusivitySymbolUi} (WH)`, value: `${formatScientific(pulse.dAppCm2PerS)} cm²·s⁻¹` },
            ...(pulse.polarizationOverpotentialMv !== null
              ? [{ label: '扩散极化 η_diff', value: `${formatNumber(pulse.polarizationOverpotentialMv, 4)} mV` }]
              : []),
            ...(pulse.irDropMv !== null
              ? [{ label: '瞬态 iR 压降', value: `${formatNumber(pulse.irDropMv, 4)} mV` }]
              : []),
            ...(pulse.apparentPulseResistanceOhm !== null
              ? [{ label: '表观脉冲电阻', value: formatResistance(pulse.apparentPulseResistanceOhm) }]
              : []),
            ...(pulse.twoPhasePlateauSuspected
              ? [{ label: '物相提示', value: '疑似两相平台 (ΔEs/ΔEt 微弱，扩散表观值仅供趋势参考)' }]
              : []),
            ...(pulse.sphericalFoBoundaryExceeded
              ? [{ label: '球形 Fo 预警', value: '自洽 Fo > 0.05（超出短时近似边界，WH 球形值偏低；中位数已默认剔除）' }]
              : []),
          ],
          tooltipHint: '点击切换上方单脉冲过程图',
        });
      }
    });

    const xLabel = gittXAxisMode === 'specific_capacity'
      ? 'Specific Capacity / mAh·g⁻¹'
      : gittXAxisMode === 'soc'
        ? 'SOC / %'
        : gittXAxisMode === 'progress'
          ? 'Half-cycle Progress / %'
          : 'Voltage / V';
    const yScale: 'linear' | 'log10' = gittYMetricMode === 'd_app' ? 'log10' : 'linear';
    const yLabel = gittYMetricMode === 'd_app'
      ? `${diffusivitySymbolUi} / cm²·s⁻¹`
      : gittYMetricMode === 'overpotential'
        ? 'Overpotential η / mV'
        : 'Pulse R_app / Ω';

    return { points, reverseX, yScale, yLabel, xLabel, diffusivitySymbolUi, ownerByPulseId };
  }, [
    gittAnalyzedProfiles,
    gittAvailableIds,
    gittHiddenIds,
    gittShowAllFiles,
    gittXAxisMode,
    gittYMetricMode,
    hideSphericalFoExceeded,
    hideTwoPhasePlateaus,
    selectedEntry?.loaded.id,
    selectedGittProfile?.entry.loaded.id,
  ]);

  const availableDcrMetricKeys = useMemo<DcrBatchPointKeyV1[]>(() => {
    const present = new Set<DcrBatchPointKeyV1>();
    for (const ev of dcrModel.events) {
      for (const pt of ev.points) {
        if (pt.reportedResistanceOhm !== null || pt.state !== 'missing') {
          present.add(pt.key);
        }
      }
    }
    if (present.size === 0) {
      for (const ev of dcrModel.events) {
        for (const pt of ev.points) present.add(pt.key);
      }
    }
    return ALL_DCR_METRIC_SPECS.map((spec) => spec.key).filter((key) => present.has(key));
  }, [dcrModel.events]);

  const dcrMetric = useMemo<DcrBatchPointKeyV1>(() => {
    if (dcrMetricSelection !== 'auto') {
      if (availableDcrMetricKeys.length === 0 || availableDcrMetricKeys.includes(dcrMetricSelection)) {
        return dcrMetricSelection;
      }
    }
    const priority: readonly DcrBatchPointKeyV1[] = [
      'terminal',
      '10s',
      'pulse_end',
      '5s',
      '30s',
      '1s',
      '2s',
      '18s',
      'first_sample',
    ];
    return priority.find((key) => availableDcrMetricKeys.includes(key)) ?? 'terminal';
  }, [availableDcrMetricKeys, dcrMetricSelection]);

  const selectedMetricSpec = useMemo(
    () => ALL_DCR_METRIC_SPECS.find((spec) => spec.key === dcrMetric) ?? DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1,
    [dcrMetric],
  );

  const resolveConfirmedDcrAreaCm2 = (sourceFileHash: string): number | null =>
    positiveOrNull(recipe.datasetSelectionsBySourceFileHash[sourceFileHash]?.dcrAreaCm2 ?? null);

  const analyzedDcrEntries = useMemo(
    () => entries.filter((entry) => entry.classification.analysisKind === 'dcr' && entry.analysis !== null),
    [entries],
  );

  const dcrAvailableIds = useMemo(
    () => analyzedDcrEntries.map((e) => e.loaded.id),
    [analyzedDcrEntries],
  );

  const effectiveDcrVisibleIds = useMemo(
    () => reconcileVisibleSeriesIdsV1(dcrVisibleIds, dcrKnownIdsRef.current, dcrAvailableIds).visibleIds,
    [dcrAvailableIds, dcrVisibleIds],
  );

  useEffect(() => {
    const knownPending = entries.some(
      (e) => e.classification.analysisKind === 'dcr' && e.pending && dcrKnownIdsRef.current.has(e.loaded.id),
    );
    if (knownPending) return;
    const reconciled = reconcileVisibleSeriesIdsV1(dcrVisibleIds, dcrKnownIdsRef.current, dcrAvailableIds);
    dcrKnownIdsRef.current = reconciled.knownIds;
    if (!areStringSetsEqual(dcrVisibleIds, reconciled.visibleIds)) {
      setDcrVisibleIds(reconciled.visibleIds);
    }
  }, [dcrAvailableIds, dcrVisibleIds, entries]);

  const dcrHiddenIds = useMemo(
    () => new Set(dcrAvailableIds.filter((id) => !effectiveDcrVisibleIds.has(id))),
    [dcrAvailableIds, effectiveDcrVisibleIds],
  );

  const dcrTrendHiddenIds = useMemo(() => {
    const hidden = new Set<string>();
    for (const id of dcrHiddenIds) {
      hidden.add(id);
      hidden.add(`${id}:discharge`);
      hidden.add(`${id}:charge`);
    }
    return hidden;
  }, [dcrHiddenIds]);

  const dcrVisibilityItems = useMemo<SeriesVisibilityItem[]>(
    () => analyzedDcrEntries.map((entry) => ({
      id: entry.loaded.id,
      label: shortFileName(entry.loaded.fileName, 44),
      fullTitle: entry.loaded.fileName,
      color: entry.loaded.displayColor ?? '#44B6C6',
    })),
    [analyzedDcrEntries],
  );

  const dcrExportSelection = useMemo(
    () => resolveExportDatasetIdsV1({
      scope: 'dcr',
      exportSelectionMode,
      gittAvailableIds,
      gittVisibleIds: effectiveGittVisibleIds,
      dcrAvailableIds,
      dcrVisibleIds: effectiveDcrVisibleIds,
    }),
    [dcrAvailableIds, effectiveDcrVisibleIds, effectiveGittVisibleIds, exportSelectionMode, gittAvailableIds],
  );

  const gittExportSelection = useMemo(
    () => resolveExportDatasetIdsV1({
      scope: 'gitt',
      exportSelectionMode,
      gittAvailableIds,
      gittVisibleIds: effectiveGittVisibleIds,
      dcrAvailableIds,
      dcrVisibleIds: effectiveDcrVisibleIds,
    }),
    [dcrAvailableIds, effectiveDcrVisibleIds, effectiveGittVisibleIds, exportSelectionMode, gittAvailableIds],
  );

  const projectExportSelection = useMemo(
    () => resolveExportDatasetIdsV1({
      scope: 'project',
      exportSelectionMode,
      gittAvailableIds,
      gittVisibleIds: effectiveGittVisibleIds,
      dcrAvailableIds,
      dcrVisibleIds: effectiveDcrVisibleIds,
    }),
    [dcrAvailableIds, effectiveDcrVisibleIds, effectiveGittVisibleIds, exportSelectionMode, gittAvailableIds],
  );

  const isGittExportScopePending = (gittIds: ReadonlySet<string>): boolean => {
    for (const id of gittIds) {
      const item = draftPlanByDatasetId.get(id);
      if (!item) continue;
      if (!item.plan.readyToAnalyze || !item.entry.analysis || item.entry.pending) {
        return true;
      }
      const analysisPlan = buildDatasetRecipePlan(
        item.entry.loaded.canonical,
        item.entry.classification,
        analysisRecipe,
      );
      if (canonicalizeScientificJson(item.plan) !== canonicalizeScientificJson(analysisPlan)) {
        return true;
      }
    }
    return false;
  };
  const gittScopedExportPending = isGittExportScopePending(gittExportSelection.gittIds);
  const projectScopedExportPending = isGittExportScopePending(projectExportSelection.gittIds);

  const selectedDcrEntry = useMemo(
    () => analyzedDcrEntries.find((entry) => entry.loaded.id === selectedEntry?.loaded.id)
      ?? analyzedDcrEntries[0]
      ?? null,
    [analyzedDcrEntries, selectedEntry?.loaded.id],
  );
  const selectedDcrAreaCm2 = selectedDcrEntry
    ? resolveConfirmedDcrAreaCm2(selectedDcrEntry.loaded.canonical.sourceFileHash)
    : null;
  useEffect(() => {
    if (!selectedDcrEntry) {
      setDcrAreaOverrideInput('');
      return;
    }
    const nextStr = selectedDcrAreaCm2 !== null ? String(selectedDcrAreaCm2) : '';
    setDcrAreaOverrideInput((prev) => {
      const prevNum = prev.trim() === '' ? null : Number(prev.trim());
      if (selectedDcrAreaCm2 === null) return prevNum !== null && Number.isFinite(prevNum) && prevNum > 0 ? '' : prev;
      if (prevNum !== null && Math.abs(prevNum - selectedDcrAreaCm2) <= 1e-12) return prev;
      return nextStr;
    });
  }, [selectedDcrAreaCm2, selectedDcrEntry]);

  const dcrEventOrderByKey = useMemo(() => {
    const perDataset = new Map<string, number>();
    const byKey = new Map<string, number>();
    for (const event of dcrModel.events) {
      const next = (perDataset.get(event.dataset.datasetId) ?? 0) + 1;
      perDataset.set(event.dataset.datasetId, next);
      byKey.set(event.eventKey, next);
    }
    return byKey;
  }, [dcrModel.events]);

  const dcrOverviewBundle = useMemo(() => {
    const candidateEntries = dcrShowAllFiles
      ? analyzedDcrEntries
      : (selectedDcrEntry ? [selectedDcrEntry] : []);
    if (candidateEntries.length === 0) {
      return {
        points: [] as BatchTrendPoint[],
        trimmedCount: 0,
        pulseZoomEndMin: 0,
      };
    }

    const preparedItems = candidateEntries.map((entry) => {
      const entryEvents = dcrModel.events.filter((ev) => ev.dataset.datasetId === entry.loaded.id);
      const prepared = prepareDcrTraceRowsV1(entry.loaded.canonical.rows, { trimInitialRest: dcrTrimInitialRest });
      const pulseZoomEndMin = resolveDcrPulseZoomWindowMinV1(prepared, entryEvents);
      return { entry, entryEvents, prepared, pulseZoomEndMin };
    });

    const zoomSourceItems = dcrShowAllFiles
      ? (() => {
        const visiblePrepared = preparedItems.filter((item) =>
          effectiveDcrVisibleIds.has(item.entry.loaded.id),
        );
        return visiblePrepared.length > 0 ? visiblePrepared : preparedItems;
      })()
      : preparedItems;

    const sharedPulseZoomEndMin = zoomSourceItems.reduce(
      (maxVal, item) => Math.max(maxVal, item.pulseZoomEndMin),
      0,
    );
    const trimmedCount = zoomSourceItems.filter((item) => item.prepared.trimmedInitialRest).length;

    const points = preparedItems.flatMap(({ entry, entryEvents, prepared }) => {
      const seriesLabel = shortFileName(entry.loaded.fileName, 28);
      const seriesColor = entry.loaded.displayColor;

      const stepOrder: string[] = [];
      const stepTypeById = new Map<string, string>();
      for (const row of entry.loaded.canonical.rows) {
        if (!stepTypeById.has(row.analysisStepId)) {
          stepOrder.push(row.analysisStepId);
          stepTypeById.set(row.analysisStepId, row.canonicalStepType);
        }
      }
      const stepIndexById = new Map(stepOrder.map((id, idx) => [id, idx]));
      const stepMetaById = new Map<string, { label: string; event?: DcrBatchEventV1 }>();

      entryEvents.forEach((ev, idx) => {
        const orderNum = dcrEventOrderByKey.get(ev.eventKey) ?? idx + 1;
        const marker = ':dcr:';
        const mIdx = ev.eventId.lastIndexOf(marker);
        const largeStepId = mIdx >= 0 ? ev.eventId.slice(mIdx + marker.length) : null;
        if (!largeStepId) return;
        const largeStepIdx = stepIndexById.get(largeStepId);
        const activePt = ev.points.find((p) => p.key === dcrMetric)
          ?? ev.points.find((p) => p.reportedResistanceOhm !== null);
        const dcrText = activePt?.reportedResistanceOhm !== null && activePt?.reportedResistanceOhm !== undefined
          ? ` · ${activePt.displayLabel} ${formatResistance(activePt.reportedResistanceOhm)}`
          : '';
        const pulseDesc = ev.pulsePolarity === 'charge'
          ? '充电 / 回充脉冲'
          : ev.protocolKind === 'two_current_differential'
            ? '大电流脉冲放电'
            : '恒流脉冲放电';
        stepMetaById.set(largeStepId, {
          label: `脉冲 #${orderNum}（${pulseDesc}${dcrText}）`,
          event: ev,
        });
        if (largeStepIdx !== undefined) {
          let cursor = largeStepIdx - 1;
          while (cursor >= 0 && stepTypeById.get(stepOrder[cursor]) === 'rest') {
            stepMetaById.set(stepOrder[cursor], {
              label: `脉冲 #${orderNum}（脉冲前静置）`,
              event: ev,
            });
            cursor -= 1;
          }
          if (cursor >= 0 && stepTypeById.get(stepOrder[cursor]) === 'discharge' && !stepMetaById.has(stepOrder[cursor])) {
            stepMetaById.set(stepOrder[cursor], {
              label: `脉冲 #${orderNum}（小电流基准放电）`,
              event: ev,
            });
          }
          const postStepId = stepOrder[largeStepIdx + 1];
          if (postStepId && stepTypeById.get(postStepId) === 'rest' && !stepMetaById.has(postStepId)) {
            stepMetaById.set(postStepId, {
              label: `脉冲 #${orderNum}（脉冲后弛豫恢复）`,
              event: ev,
            });
          }
        }
      });

      const sampled = downsampleDcrOverviewPointsV1(prepared, sharedPulseZoomEndMin, {
        windowMode: dcrTraceWindow,
        maxPoints: candidateEntries.length > 3 ? 1300 : 1800,
      });

      return sampled.map<BatchTrendPoint>(({ row, timeMinutes, voltageV }) => {
        const meta = stepMetaById.get(row.analysisStepId);
        const stepIdx = stepIndexById.get(row.analysisStepId) ?? -1;
        const fallbackPhase = row.canonicalStepType === 'rest'
          ? (stepIdx === 0 ? '首段开路静置' : '静置段')
          : row.canonicalStepType === 'charge'
            ? '恒流充电段'
            : '恒流放电段';
        const timeDisplay = timeMinutes >= 60
          ? `${formatNumber(timeMinutes, 5)} min (${(timeMinutes / 60).toFixed(2)} h)`
          : `${formatNumber(timeMinutes, 5)} min`;
        return {
          id: `${entry.loaded.id}:${row.rowId}`,
          x: timeMinutes,
          y: voltageV,
          label: `${seriesLabel} · ${timeMinutes.toFixed(1)} min`,
          seriesLabel,
          seriesId: entry.loaded.id,
          seriesColor,
          state: 'neutral',
          tooltipTitle: entry.loaded.fileName,
          tooltipRows: [
            { label: dcrTrimInitialRest && prepared.trimmedInitialRest ? '放电计时' : '总时间', value: timeDisplay },
            ...(dcrTrimInitialRest && prepared.trimmedInitialRest
              ? [{ label: '原始总时间', value: `${formatNumber(row.elapsedTimeS / 60, 5)} min` }]
              : []),
            { label: '电压', value: `${voltageV.toFixed(4)} V` },
            { label: '电流', value: `${(row.currentA * 1000).toFixed(4)} mA` },
            { label: '工步阶段', value: meta?.label ?? fallbackPhase },
          ],
          tooltipHint: meta?.event ? '点击查看该脉冲审计详情' : null,
        };
      });
    });

    return {
      points,
      trimmedCount,
      pulseZoomEndMin: sharedPulseZoomEndMin,
    };
  }, [analyzedDcrEntries, dcrEventOrderByKey, dcrMetric, dcrModel.events, dcrShowAllFiles, dcrTraceWindow, dcrTrimInitialRest, effectiveDcrVisibleIds, selectedDcrEntry]);

  const dcrPlotCandidateEvents = useMemo(
    () => dcrModel.events.filter((event) => {
      if (!dcrShowAllFiles && selectedDcrEntry && event.dataset.datasetId !== selectedDcrEntry.loaded.id) {
        return false;
      }
      const point = event.points.find((candidate) => candidate.key === dcrMetric);
      return dcrFilter === 'all' || point?.state === dcrFilter;
    }),
    [dcrFilter, dcrMetric, dcrModel.events, dcrShowAllFiles, selectedDcrEntry],
  );

  const filteredDcrEvents = useMemo(
    () => dcrPlotCandidateEvents.filter(
      (event) => !dcrShowAllFiles || effectiveDcrVisibleIds.has(event.dataset.datasetId),
    ),
    [dcrPlotCandidateEvents, dcrShowAllFiles, effectiveDcrVisibleIds],
  );

  const dcrTrendBundle = useMemo(() => {
    const empty = {
      points: [] as BatchTrendPoint[],
      effectiveXMode: 'actual_time' as Exclude<DcrPlotXAxisModeV1, 'auto'>,
      xLabel: 'Time / min',
      yLabel: dcrYAxisMode === 'asr_ohm_cm2' ? 'ASR / Ω·cm²' : 'DCR / Ω',
      hasMissingAreaForAsr: false,
      eventByPointId: new Map<string, DcrBatchEventV1>(),
    };
    const candidateEntries = dcrShowAllFiles
      ? analyzedDcrEntries
      : (selectedDcrEntry ? [selectedDcrEntry] : []);
    if (candidateEntries.length === 0) return empty;

    const preparedEntries = candidateEntries.flatMap((entry) => {
      const entryEvents = dcrModel.events.filter((ev) => ev.dataset.datasetId === entry.loaded.id);
      if (entryEvents.length === 0) return [];
      const prepared = prepareDcrTraceRowsV1(entry.loaded.canonical.rows, { trimInitialRest: dcrTrimInitialRest });
      const entryAreaCm2 = resolveConfirmedDcrAreaCm2(entry.loaded.canonical.sourceFileHash);
      const source: DcrDirectPlotSourceV1 = {
        sourceId: entry.loaded.id,
        fileName: entry.loaded.fileName,
        canonicalRows: entry.loaded.canonical.rows,
        events: entryEvents,
        electrodeAreaCm2: entryAreaCm2,
        dcrMetricKey: dcrMetric,
      };
      return [{ entry, entryEvents, prepared, source, entryAreaCm2 }];
    });
    if (preparedEntries.length === 0) return empty;

    const batchEffectiveXMode = resolveBatchDcrEffectiveXModeV1(
      preparedEntries.map((item) => item.source),
      {
        trimInitialRest: dcrTrimInitialRest,
        dcrXAxisMode,
        dcrMetricKey: dcrMetric,
        dcrYAxisMode,
      },
    );

    const points: BatchTrendPoint[] = [];
    const eventByPointId = new Map<string, DcrBatchEventV1>();
    let hasMissingAreaForAsr = false;

    preparedEntries.forEach(({ entry, entryEvents, prepared, source, entryAreaCm2 }, dsIdx) => {
      const resolved = resolveDcrSeriesForExportV1(
        source,
        prepared,
        {
          trimInitialRest: dcrTrimInitialRest,
          dcrXAxisMode: batchEffectiveXMode,
          dcrMetricKey: dcrMetric,
          dcrYAxisMode,
        },
      );
      if (dcrYAxisMode === 'asr_ohm_cm2' && entryAreaCm2 === null) {
        hasMissingAreaForAsr = true;
      }

      const baseLabel = shortFileName(entry.loaded.fileName, 24);
      entryEvents.forEach((event, idx) => {
        const resolvedPt = resolved.points[idx];
        if (!resolvedPt) return;
        const point = event.points.find((candidate) => candidate.key === dcrMetric);
        if (dcrFilter !== 'all' && point?.state !== dcrFilter) return;

        const xVal = resolvedPt.x;
        if (xVal === null || !Number.isFinite(xVal)) return;

        const order = dcrEventOrderByKey.get(event.eventKey) ?? (idx + 1);
        const polarity = resolvedPt.polarity;
        const isBidirectional = resolved.hasBidirectional;
        const seriesId = isBidirectional
          ? `${entry.loaded.id}:${polarity === 'charge' ? 'charge' : 'discharge'}`
          : entry.loaded.id;
        const seriesLabel = isBidirectional
          ? `${baseLabel} (${polarity === 'charge' ? 'Regen Chg' : 'DChg'})`
          : baseLabel;
        const seriesColor = isBidirectional && polarity === 'charge'
          ? BRANCH_CHARGE_COLORS[dsIdx % BRANCH_CHARGE_COLORS.length]
          : entry.loaded.displayColor;

        const trendState: BatchTrendPoint['state'] = event.earlyCutoffTerminated && point?.state !== 'missing'
          ? 'review'
          : pointStateForTrend(point?.state ?? 'missing');

        const pointId = `${event.eventKey}:${dcrMetric}`;
        eventByPointId.set(pointId, event);

        const xDisplay = resolved.effectiveXMode === 'soc'
          ? `${formatNumber(xVal, 4)}%`
          : resolved.effectiveXMode === 'ocv'
            ? `${formatNumber(xVal, 4)} V`
            : resolved.effectiveXMode === 'pulse_index'
              ? `#${Math.round(xVal)}`
              : `${formatNumber(xVal, 4)} min`;

        points.push({
          id: pointId,
          x: xVal,
          y: resolvedPt.y,
          label: `${shortFileName(event.dataset.fileName, 30)} · 脉冲 #${order}`,
          seriesLabel,
          seriesId,
          seriesColor,
          state: trendState,
          tooltipTitle: shortFileName(event.dataset.fileName, 34),
          tooltipRows: [
            { label: resolved.xHeaderBase, value: `${xDisplay}（脉冲 #${order}）` },
            ...(isBidirectional
              ? [{ label: '脉冲方向', value: polarity === 'charge' ? '充电 / 回充 (Regen Chg)' : '放电 (DChg)' }]
              : []),
            {
              label: dcrYAxisMode === 'asr_ohm_cm2' ? `${selectedMetricSpec.displayLabel} ASR` : selectedMetricSpec.displayLabel,
              value: dcrYAxisMode === 'asr_ohm_cm2'
                ? (resolvedPt.y !== null ? `${formatNumber(resolvedPt.y, 4)} Ω·cm²` : '待填写极片面积')
                : formatResistance(resolvedPt.rawOhm),
            },
            ...(dcrYAxisMode === 'asr_ohm_cm2'
              ? [{ label: '原始内阻', value: formatResistance(resolvedPt.rawOhm) }]
              : []),
            ...(event.socPrePulsePct !== null && event.socPrePulsePct !== undefined
              ? [{ label: '脉冲前 SOC', value: `${formatNumber(event.socPrePulsePct, 4)}%` }]
              : []),
            ...(event.ocvBaselineV !== null && event.ocvBaselineV !== undefined
              ? [{ label: '静置基线 OCV', value: `${event.ocvBaselineV.toFixed(4)} V` }]
              : []),
            {
              label: '状态',
              value: event.earlyCutoffTerminated ? '触发早截断 · 需复核' : pointStateLabel(point?.state ?? 'missing'),
            },
            ...(point?.actualElapsedFromTransitionS !== null && point?.actualElapsedFromTransitionS !== undefined
              ? [{ label: '实际采样', value: formatSeconds(point.actualElapsedFromTransitionS) }]
              : []),
          ],
          tooltipHint: '点击打开脉冲审计详情',
        });
      });
    });

    const effectiveXMode = batchEffectiveXMode;
    const xLabel = effectiveXMode === 'soc'
      ? 'SOC / %'
      : effectiveXMode === 'ocv'
        ? 'OCV / V'
        : effectiveXMode === 'pulse_index'
          ? 'Pulse #'
          : effectiveXMode === 'legacy_cfx_time'
            ? 'Discharge Time / min'
            : 'Time / min';
    const yLabel = dcrYAxisMode === 'asr_ohm_cm2' ? 'ASR / Ω·cm²' : 'DCR / Ω';

    return { points, effectiveXMode, xLabel, yLabel, hasMissingAreaForAsr, eventByPointId };
  }, [
    analyzedDcrEntries,
    dcrEventOrderByKey,
    dcrFilter,
    dcrMetric,
    dcrModel.events,
    dcrShowAllFiles,
    dcrTrimInitialRest,
    dcrXAxisMode,
    dcrYAxisMode,
    recipe.datasetSelectionsBySourceFileHash,
    selectedDcrEntry,
    selectedMetricSpec.displayLabel,
  ]);

  const handleGittSeriesToggle = (rawId: string, solo = false) => {
    const id = resolveDatasetIdFromSeriesId(rawId, gittAvailableIds);
    const next = applySeriesSelectionActionV1(
      effectiveGittVisibleIds,
      gittAvailableIds,
      solo ? { type: 'solo', id } : { type: 'toggle', id },
    );
    gittKnownIdsRef.current = new Set(gittAvailableIds);
    setGittVisibleIds(next);
    if (next.size > 0) {
      const currentGittId = selectedGittProfile?.entry.loaded.id ?? null;
      if (solo && next.size === 1) {
        const soloId = Array.from(next)[0];
        if (soloId !== selectedId) {
          setSelectedId(soloId);
          setSelectedGittPulseId(null);
        }
      } else if (currentGittId === null || !next.has(currentGittId)) {
        const firstVisible = gittAvailableIds.find((candidateId) => next.has(candidateId));
        if (firstVisible) {
          setSelectedId(firstVisible);
          setSelectedGittPulseId(null);
        }
      }
    }
  };

  const handleGittSelectAll = () => {
    gittKnownIdsRef.current = new Set(gittAvailableIds);
    setGittVisibleIds(applySeriesSelectionActionV1(effectiveGittVisibleIds, gittAvailableIds, { type: 'select_all' }));
  };

  const handleGittInvert = () => {
    const next = applySeriesSelectionActionV1(effectiveGittVisibleIds, gittAvailableIds, { type: 'invert' });
    gittKnownIdsRef.current = new Set(gittAvailableIds);
    setGittVisibleIds(next);
    const currentGittId = selectedGittProfile?.entry.loaded.id ?? null;
    if (next.size > 0 && (currentGittId === null || !next.has(currentGittId))) {
      const firstVisible = gittAvailableIds.find((candidateId) => next.has(candidateId));
      if (firstVisible) {
        setSelectedId(firstVisible);
        setSelectedGittPulseId(null);
      }
    }
  };

  const handleDcrSeriesToggle = (rawId: string, solo = false) => {
    const id = resolveDatasetIdFromSeriesId(rawId, dcrAvailableIds);
    const next = applySeriesSelectionActionV1(
      effectiveDcrVisibleIds,
      dcrAvailableIds,
      solo ? { type: 'solo', id } : { type: 'toggle', id },
    );
    dcrKnownIdsRef.current = new Set(dcrAvailableIds);
    setDcrVisibleIds(next);
    if (next.size > 0) {
      const currentDcrId = selectedDcrEntry?.loaded.id ?? null;
      if (solo && next.size === 1) {
        const soloId = Array.from(next)[0];
        if (soloId !== selectedId) setSelectedId(soloId);
      } else if (currentDcrId === null || !next.has(currentDcrId)) {
        const firstVisible = dcrAvailableIds.find((candidateId) => next.has(candidateId));
        if (firstVisible) setSelectedId(firstVisible);
      }
    }
  };

  const handleDcrSelectAll = () => {
    dcrKnownIdsRef.current = new Set(dcrAvailableIds);
    setDcrVisibleIds(applySeriesSelectionActionV1(effectiveDcrVisibleIds, dcrAvailableIds, { type: 'select_all' }));
  };

  const handleDcrInvert = () => {
    const next = applySeriesSelectionActionV1(effectiveDcrVisibleIds, dcrAvailableIds, { type: 'invert' });
    dcrKnownIdsRef.current = new Set(dcrAvailableIds);
    setDcrVisibleIds(next);
    const currentDcrId = selectedDcrEntry?.loaded.id ?? null;
    if (next.size > 0 && (currentDcrId === null || !next.has(currentDcrId))) {
      const firstVisible = dcrAvailableIds.find((candidateId) => next.has(candidateId));
      if (firstVisible) setSelectedId(firstVisible);
    }
  };

  const focusedDcrEvent = useMemo(
    () => auditFocus?.eventKey === undefined
      ? null
      : dcrModel.events.find((event) => event.eventKey === auditFocus.eventKey) ?? null,
    [auditFocus, dcrModel.events],
  );
  const focusedDcrPoint = useMemo(
    () => focusedDcrEvent?.points.find((point) => point.key === auditFocus?.metricKey) ?? null,
    [auditFocus?.metricKey, focusedDcrEvent],
  );

  const focusedGittResult = useMemo(() => {
    if (auditFocus?.pulseId === undefined || selectedEntry?.analysis === null) return null;
    return selectedEntry.analysis.gittResults.find((result) => result.pulseId === auditFocus.pulseId) ?? null;
  }, [auditFocus?.pulseId, selectedEntry]);

  const focusedGittUniversalEvent = useMemo(() => {
    if (auditFocus?.pulseId === undefined || selectedEntry === null) return null;
    const profileEntry = gittAnalyzedProfiles.find(
      (candidate) => candidate.entry.loaded.id === selectedEntry.loaded.id,
    );
    if (!profileEntry) return null;
    return {
      sequenceProfile: profileEntry.sequenceProfile,
      pulseProfile: profileEntry.sequenceProfile.pulses.find(
        (pulse) => pulse.pulseId === auditFocus.pulseId,
      ) ?? null,
      programEvent: profileEntry.cfxLit?.programExecution.allEvents.find(
        (event) => event.sourcePulseId === auditFocus.pulseId,
      ) ?? null,
      cfxPulse: profileEntry.cfxLit?.comparativeProfile.pulses.find(
        (pulse) => pulse.sourcePulseId === auditFocus.pulseId,
      ) ?? null,
    };
  }, [auditFocus?.pulseId, gittAnalyzedProfiles, selectedEntry]);

  const selectPage = (nextPage: WorkspacePage) => {
    setPage(nextPage);
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    // Audit evidence is intentionally secondary. Do not let a previously
    // opened raw-record drawer obscure the next top-level task.
    setAuditOpen(false);
    setAuditFocus(null);
    const expectedKind = nextPage === 'dcr' ? 'dcr' : nextPage === 'gitt' ? 'gitt' : null;
    if (expectedKind !== null && selectedEntry?.classification.analysisKind !== expectedKind) {
      const first = entries.find((entry) => entry.classification.analysisKind === expectedKind);
      if (first) setSelectedId(first.loaded.id);
    }
  };

  const selectEntry = (entry: BatchAnalysisEntryV1, openAudit = false) => {
    setSelectedId(entry.loaded.id);
    setAuditFocus(null);
    setAuditOpen(openAudit);
  };

  const selectGittDiagnostic = (datasetId: string, pulseId: string, scrollToDiagnostic = true) => {
    setSelectedId(datasetId);
    setSelectedGittPulseId(pulseId);
    setAuditFocus(null);
    setAuditOpen(false);
    if (scrollToDiagnostic) {
      window.requestAnimationFrame(() => {
        document.getElementById('gitt-pulse-diagnostics')?.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'start',
        });
      });
    }
  };

  const updateRecipeSelection = (
    sourceFileHash: string,
    update: Partial<WorkbenchRecipeV1['datasetSelectionsBySourceFileHash'][string]>,
  ) => {
    setRecipe((current) => {
      const existing = current.datasetSelectionsBySourceFileHash[sourceFileHash] ?? {
        materialConfirmation: null,
        selectedActiveMassSourceId: null,
        activeMassOverrideMg: null,
        soc: null,
      };
      return {
        ...current,
        datasetSelectionsBySourceFileHash: {
          ...current.datasetSelectionsBySourceFileHash,
          [sourceFileHash]: { ...existing, ...update },
        },
      };
    });
  };

  const projectMaterialScope = useMemo(
    () => detectProjectMaterialScope(gittDraftRecipePlans),
    [gittDraftRecipePlans],
  );

  const isPerFileMaterialMode = useMemo(() => {
    if (projectMaterialScope.isMixedChemistry) return true;
    return (
      gittDraftRecipePlans.length > 0 &&
      selectedGittDraftRecipePlan !== null &&
      selectedGittDraftRecipePlan.plan.resolved.material === null
    );
  }, [gittDraftRecipePlans.length, projectMaterialScope.isMixedChemistry, selectedGittDraftRecipePlan]);

  const activeMaterialProfileId = useMemo<RecipeMaterialProfileIdV1 | ''>(() => {
    if (selectedGittDraftRecipePlan !== null) {
      const resolvedId = selectedGittDraftRecipePlan.plan.resolved.material?.profileId;
      if (resolvedId) return resolvedId;
      const selectionId = recipe.datasetSelectionsBySourceFileHash[
        selectedGittDraftRecipePlan.plan.sourceFileHash
      ]?.materialConfirmation?.profileId;
      if (selectionId) return selectionId;
      if (!isPerFileMaterialMode && recipe.defaultMaterialProfileId) {
        return recipe.defaultMaterialProfileId;
      }
      return recipe.cfxSystem === true ? 'cf1' : '';
    }
    if (recipe.defaultMaterialProfileId) return recipe.defaultMaterialProfileId;
    return recipe.cfxSystem === true ? 'cf1' : '';
  }, [isPerFileMaterialMode, recipe.cfxSystem, recipe.datasetSelectionsBySourceFileHash, recipe.defaultMaterialProfileId, selectedGittDraftRecipePlan]);

  const updateActiveGittGeometry = (
    transform: (geom: RecipeGeometryInputV1) => RecipeGeometryInputV1,
  ) => {
    const activeHash = isPerFileMaterialMode ? (selectedGittDraftRecipePlan?.plan.sourceFileHash ?? null) : null;
    if (activeHash !== null) {
      setRecipe((current) => {
        const currentEffective = resolveEffectiveDatasetGeometry(current, activeHash);
        const existingSel = current.datasetSelectionsBySourceFileHash[activeHash] ?? {
          materialConfirmation: null,
          selectedActiveMassSourceId: null,
          activeMassOverrideMg: null,
          soc: null,
        };
        const nextGeom = transform({
          inputMode: currentEffective.inputMode,
          diffusionGeometryMode: currentEffective.diffusionGeometryMode,
          electrodeDiameterMm: currentEffective.electrodeDiameterMm,
          electrodeAreaCm2: currentEffective.electrodeAreaCm2,
          coatedSides: currentEffective.coatedSides,
          particleRadiusUm: currentEffective.particleRadiusUm,
          ...(currentEffective.particleRadiusSource !== undefined
            ? { particleRadiusSource: currentEffective.particleRadiusSource }
            : {}),
        });
        return {
          ...current,
          datasetSelectionsBySourceFileHash: {
            ...current.datasetSelectionsBySourceFileHash,
            [activeHash]: {
              ...existingSel,
              geometry: nextGeom,
            },
          },
        };
      });
      return;
    }

    setRecipe((current) => {
      const nextGeom = transform({
        inputMode: current.geometryInputMode,
        diffusionGeometryMode:
          current.diffusionGeometryMode ??
          (current.geometryInputMode === 'spherical_particle' ? 'spherical_particle' : 'planar_equivalent'),
        electrodeDiameterMm: current.electrodeDiameterMm,
        electrodeAreaCm2: current.electrodeAreaCm2,
        coatedSides: current.coatedSides === 2 ? 2 : 1,
        particleRadiusUm: current.particleRadiusUm ?? null,
        ...(current.particleRadiusSource !== undefined
          ? { particleRadiusSource: current.particleRadiusSource }
          : {}),
      });
      const next: WorkbenchRecipeV1 = {
        ...current,
        geometryInputMode: nextGeom.inputMode ?? current.geometryInputMode,
        electrodeDiameterMm: nextGeom.electrodeDiameterMm !== undefined ? nextGeom.electrodeDiameterMm : current.electrodeDiameterMm,
        electrodeAreaCm2: nextGeom.electrodeAreaCm2 !== undefined ? nextGeom.electrodeAreaCm2 : current.electrodeAreaCm2,
        ...(nextGeom.diffusionGeometryMode !== undefined ? { diffusionGeometryMode: nextGeom.diffusionGeometryMode } : {}),
        ...(nextGeom.coatedSides !== undefined ? { coatedSides: nextGeom.coatedSides } : {}),
        ...(nextGeom.particleRadiusUm !== undefined ? { particleRadiusUm: nextGeom.particleRadiusUm } : {}),
        ...(nextGeom.particleRadiusSource !== undefined ? { particleRadiusSource: nextGeom.particleRadiusSource } : {}),
      };
      persistUserRecipeHabits(next);
      return next;
    });
  };

  const selectProjectMaterialProfile = (profileId: RecipeMaterialProfileIdV1, forceProjectWide = false) => {
    const selectedPlan = selectedGittDraftRecipePlan?.plan ?? null;
    const selectedSelection = selectedPlan
      ? recipe.datasetSelectionsBySourceFileHash[selectedPlan.sourceFileHash] ?? null
      : null;
    const hasActiveMass = selectedPlan
      ? (selectedPlan.resolved.activeMassG !== null ||
          (selectedSelection?.activeMassOverrideMg !== null && selectedSelection?.activeMassOverrideMg !== undefined))
      : entries.some((e) => {
          const m = e.loaded.canonical.metadata.activeMassMg;
          return m !== null && Number.isFinite(m) && m > 0;
        });

    if (!forceProjectWide && isPerFileMaterialMode && selectedPlan !== null) {
      const hash = selectedPlan.sourceFileHash;
      setRecipe((current) => {
        const currentEffective = resolveEffectiveDatasetGeometry(current, hash);
        const nextGeom = resolveGeometryFieldsForMaterialSwitch(
          {
            inputMode: currentEffective.inputMode,
            diffusionGeometryMode: currentEffective.diffusionGeometryMode,
            electrodeDiameterMm: currentEffective.electrodeDiameterMm,
            electrodeAreaCm2: currentEffective.electrodeAreaCm2,
            coatedSides: currentEffective.coatedSides,
            particleRadiusUm: currentEffective.particleRadiusUm,
            ...(currentEffective.particleRadiusSource !== undefined
              ? { particleRadiusSource: currentEffective.particleRadiusSource }
              : {}),
          },
          profileId,
          { hasActiveMass },
        );
        const prevSel = current.datasetSelectionsBySourceFileHash[hash] ?? {
          materialConfirmation: null,
          selectedActiveMassSourceId: null,
          activeMassOverrideMg: null,
          soc: null,
        };
        return {
          ...current,
          defaultMaterialProfileId: null,
          cfxSystem: null,
          datasetSelectionsBySourceFileHash: {
            ...current.datasetSelectionsBySourceFileHash,
            [hash]: {
              ...prevSel,
              geometry: nextGeom,
              materialConfirmation: {
                profileId,
                confidence: 'confirmed',
                evidence: ['user_per_file_selection'],
              },
            },
          },
        };
      });
      return;
    }

    const prevRecipeSnapshot = forceProjectWide ? recipe : null;
    const snapEpoch = projectEpochRef.current;
    const snapOpenSeq = openSeqRef.current;

    setRecipe((current) => {
      const adapted = resolveGeometryForMaterialSwitch(current, profileId, { hasActiveMass });
      const nextSelections: WorkbenchRecipeV1['datasetSelectionsBySourceFileHash'] = {};
      for (const [hash, sel] of Object.entries(adapted.datasetSelectionsBySourceFileHash)) {
        nextSelections[hash] = {
          ...sel,
          materialConfirmation: null,
          geometry: null,
        };
      }
      const next: WorkbenchRecipeV1 = {
        ...adapted,
        defaultMaterialProfileId: profileId,
        cfxSystem: profileId === 'cf1' || profileId === 'mod_cf1_reference',
        datasetSelectionsBySourceFileHash: nextSelections,
      };
      persistUserRecipeHabits(next);
      return next;
    });

    if (forceProjectWide && prevRecipeSnapshot !== null) {
      const targetLabel = getMaterialProfileById(profileId)?.shortLabel ?? profileId;
      notifyUser(
        `已将「${targetLabel}」及对应扩散模型应用到全部 ${gittDraftRecipePlans.length} 个 GITT 文件。`,
        'ok',
        {
          actionLabel: '撤销',
          durationMs: 6500,
          onAction: () => {
            if (projectEpochRef.current !== snapEpoch || openSeqRef.current !== snapOpenSeq) return;
            setRecipe(prevRecipeSnapshot);
          },
        },
      );
    }
  };

  const applySphericalRecommendation = (typicalRadiusUm: number | null) => {
    updateActiveGittGeometry((geom) => {
      const hasExistingRadius =
        geom.particleRadiusUm !== null &&
        geom.particleRadiusUm !== undefined &&
        Number.isFinite(geom.particleRadiusUm) &&
        geom.particleRadiusUm > 0;
      const nextRadius = hasExistingRadius ? geom.particleRadiusUm! : typicalRadiusUm;
      return {
        ...geom,
        inputMode: 'spherical_particle',
        diffusionGeometryMode: 'spherical_particle',
        ...(nextRadius !== null && nextRadius !== undefined
          ? {
              particleRadiusUm: nextRadius,
              particleRadiusSource: hasExistingRadius
                ? (geom.particleRadiusSource ?? 'user_input')
                : 'preset_example',
            }
          : {}),
      };
    });
  };

  const setRecipeCellConfiguration = (cellConfiguration: RecipeCellConfigurationV1) => {
    setRecipe((current) => {
      const next = applyCellConfigurationAdaptation(current, cellConfiguration);
      persistUserRecipeHabits(next);
      return next;
    });
  };

  const setRecipeProtocolOverride = (protocolOverride: RecipeProtocolOverrideV1) => {
    setRecipe((current) => ({ ...current, protocolOverride }));
  };

  const setRecipeDiameterMm = (rawValue: string) => {
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    const nextDiameter = Number.isFinite(value) ? value : null;
    updateActiveGittGeometry((geom) => ({ ...geom, electrodeDiameterMm: nextDiameter }));
  };

  const setRecipeAreaCm2 = (rawValue: string) => {
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    const nextArea = Number.isFinite(value) ? value : null;
    updateActiveGittGeometry((geom) => ({ ...geom, electrodeAreaCm2: nextArea }));
  };

  const setRecipeGeometryInputMode = (inputMode: RecipeGeometryInputModeV1) => {
    updateActiveGittGeometry((geom) => {
      if (inputMode === 'spherical_particle') {
        return {
          ...geom,
          inputMode: 'spherical_particle',
          diffusionGeometryMode: 'spherical_particle',
        };
      }
      if (inputMode === 'area') {
        const derivedArea = geom.electrodeAreaCm2 ?? (
          geom.electrodeDiameterMm === null || geom.electrodeDiameterMm === undefined
            ? null
            : Math.PI * (geom.electrodeDiameterMm / 20) ** 2
        );
        return {
          ...geom,
          inputMode: 'area',
          diffusionGeometryMode: 'planar_equivalent',
          electrodeAreaCm2: derivedArea,
        };
      }
      const derivedDiameterMm = geom.electrodeDiameterMm ?? (
        geom.electrodeAreaCm2 === null || geom.electrodeAreaCm2 === undefined
          ? null
          : 20 * Math.sqrt(geom.electrodeAreaCm2 / Math.PI)
      );
      return {
        ...geom,
        inputMode: 'diameter',
        diffusionGeometryMode: 'planar_equivalent',
        electrodeDiameterMm: derivedDiameterMm,
      };
    });
  };

  const setRecipeCoatedSides = (coatedSides: 1 | 2) => {
    updateActiveGittGeometry((geom) => ({ ...geom, coatedSides }));
  };

  const setRecipeParticleRadiusUm = (
    rawValue: string,
    source: 'preset_example' | 'user_input' = 'user_input',
  ) => {
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    const nextRadius = value !== null && Number.isFinite(value) ? value : null;
    updateActiveGittGeometry((geom) => ({
      ...geom,
      particleRadiusUm: nextRadius,
      particleRadiusSource: nextRadius !== null && nextRadius > 0 ? source : null,
    }));
    setD50InputDraft(
      nextRadius !== null && nextRadius > 0
        ? String(Number((nextRadius * 2).toPrecision(6)))
        : '',
    );
  };

  const setRecipeD50Um = (rawValue: string) => {
    setD50InputDraft(rawValue);
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    const nextRadius = value !== null && Number.isFinite(value) ? value / 2 : null;
    updateActiveGittGeometry((geom) => ({
      ...geom,
      particleRadiusUm: nextRadius,
      particleRadiusSource: nextRadius !== null && nextRadius > 0 ? 'user_input' : null,
    }));
  };

  const setRecipeActiveMassOverrideMg = (sourceFileHash: string, rawValue: string) => {
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    updateRecipeSelection(sourceFileHash, {
      activeMassOverrideMg: Number.isFinite(value) ? value : null,
    });
  };

  const setRecipeMaterialParameter = (
    profileId: RecipeMaterialProfileIdV1,
    field: 'densityGPerCm3' | 'molarMassGPerMol' | 'theoreticalSpecificCapacityMahPerG' | 'mobileIon' | 'customDisplayName',
    rawValue: string,
  ) => {
    setRecipe((current) => {
      const existing = current.materialParametersByProfileId[profileId] ?? {};
      let updated: RecipeMaterialPhysicalParametersV1;
      if (field === 'mobileIon') {
        updated = { ...existing, mobileIon: rawValue as MobileIonSpeciesV1 };
      } else if (field === 'customDisplayName') {
        updated = { ...existing, customDisplayName: rawValue.trim() === '' ? null : rawValue };
      } else {
        const trimmed = rawValue.trim();
        const value = trimmed === '' ? null : Number(trimmed);
        updated = {
          ...existing,
          [field]: value !== null && Number.isFinite(value) ? value : null,
        };
      }
      const next: WorkbenchRecipeV1 = {
        ...current,
        materialParametersByProfileId: {
          ...current.materialParametersByProfileId,
          [profileId]: updated,
        },
      };
      persistUserRecipeHabits(next);
      return next;
    });
  };

  const setRegressionManualWindowValue = (
    field: 'startS' | 'endS',
    rawValue: string,
  ) => {
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    setSettings((current) => ({
      ...current,
      regressionManualWindow: {
        startS: field === 'startS'
          ? (Number.isFinite(value) ? value : null)
          : current.regressionManualWindow?.startS ?? null,
        endS: field === 'endS'
          ? (Number.isFinite(value) ? value : null)
          : current.regressionManualWindow?.endS ?? null,
      },
    }));
  };

  const confirmGittRecipe = () => {
    if (blockedGittDraftRecipePlans.length > 0) {
      const first = blockedGittDraftRecipePlans[0];
      notifyUser(`请先完成 ${first.entry.loaded.fileName} 的必要确认，再开始 GITT 分析。`, 'warn');
      return;
    }
    if (gittDraftRecipePlans.length === 0) return;
    setAnalysisRecipe(recipe);
    notifyUser(`已确认 ${gittDraftRecipePlans.length} 个 GITT 文件的实验配方；正在按各文件已确认事实计算。`, 'ok');
  };

  const renderGlobalRecipeConfigBar = () => {
    const selectedPlan = selectedGittDraftRecipePlan?.plan ?? null;
    const selectedEntryForBar = selectedGittDraftRecipePlan?.entry ?? selectedEntry ?? null;
    const detectedProtocolText = selectedEntryForBar === null
      ? null
      : selectedEntryForBar.classification.analysisKind === 'dcr'
        ? (selectedEntryForBar.classification.dcrProtocolKind === 'hppc_bidirectional'
            ? '识别：双向 HPPC'
            : selectedEntryForBar.classification.dcrProtocolKind === 'single_pulse'
              ? '识别：单脉冲 DCIR'
              : '识别：DCR')
        : selectedEntryForBar.classification.analysisKind === 'gitt'
          ? (selectedEntryForBar.analysis?.gittSequenceProfile
              ? (selectedEntryForBar.analysis.gittSequenceProfile.summary.chargePulseCount > 0 &&
                  selectedEntryForBar.analysis.gittSequenceProfile.summary.dischargePulseCount > 0
                  ? '识别：双向 GITT'
                  : '识别：单向 GITT')
              : '识别：GITT')
          : '未识别工步';
    const applyAllProfileId = activeMaterialProfileId || null;
    const showApplyAllButton =
      gittDraftRecipePlans.length > 1 && isPerFileMaterialMode && applyAllProfileId !== null;
    const unconfirmedPlan = selectedPlan !== null && selectedPlan.resolved.material === null
      ? selectedGittDraftRecipePlan
      : null;
    const textHintSuggestions = unconfirmedPlan !== null
      ? suggestMaterialProfilesFromTextHints(
          `${unconfirmedPlan.entry.loaded.fileName} ${unconfirmedPlan.entry.loaded.canonical.metadata.remark ?? ''}`,
        )
      : [];
    const fingerprint = unconfirmedPlan !== null
      ? suggestMaterialProfilesFromElectrochemistry(unconfirmedPlan.entry.loaded.canonical.rows)
      : null;
    const mergedSuggestions = (() => {
      const combined = [...textHintSuggestions, ...(fingerprint?.suggestions ?? [])];
      const out: typeof combined = [];
      for (const item of combined) {
        if (out.length >= 3 || out.some((existing) => existing.profileId === item.profileId)) continue;
        out.push(item);
      }
      return out;
    })();
    const resolvedMaterial = selectedPlan?.resolved.material ?? null;
    const activeSelection = selectedPlan
      ? recipe.datasetSelectionsBySourceFileHash[selectedPlan.sourceFileHash] ?? null
      : null;
    const matchSourceText = resolvedMaterial === null
      ? null
      : activeSelection?.materialConfirmation
        ? '已确认（当前文件）'
        : selectedPlan?.autoResolved.some((item) => item.id === 'material_profile_inferred')
          ? '自动识别（文件名/备注）'
          : isPerFileMaterialMode
            ? '已匹配（当前文件）'
            : '全项目共享口径';
    const activeGeomText =
      effectiveSelectedGeometry.diffusionGeometryMode === 'spherical_particle'
        ? (effectiveSelectedGeometry.particleRadiusUm ? `球形 R_s=${effectiveSelectedGeometry.particleRadiusUm} μm` : '球形 R_s/3（待填半径）')
        : `平面等效 (${effectiveSelectedGeometry.coatedSides === 2 ? '双面' : '单面'})`;

    return (
      <>
        <div className="product-recipe__config-bar">
          <label className="product-select-field">
            <span className="product-select-field__head">
              <span>材料体系预设</span>
              {showApplyAllButton && applyAllProfileId !== null && (
                <button
                  type="button"
                  className="product-inline-link-btn"
                  disabled={isBusy}
                  onClick={(e) => {
                    e.preventDefault();
                    selectProjectMaterialProfile(applyAllProfileId, true);
                  }}
                >
                  应用到全部文件
                </button>
              )}
            </span>
            <select
              aria-label="材料体系预设"
              value={activeMaterialProfileId}
              disabled={isBusy}
              onChange={(event) => {
                const val = event.target.value;
                if (val) selectProjectMaterialProfile(val as RecipeMaterialProfileIdV1);
              }}
            >
              {activeMaterialProfileId === '' && (
                <option value="" disabled>
                  请选择材料体系（待确认）
                </option>
              )}
              {materialProfileGroups.map(([groupName, profiles]) => (
                <optgroup key={groupName} label={groupName}>
                  {profiles.map((profile) => (
                    <option key={profile.profileId} value={profile.profileId}>
                      {profile.shortLabel} · {profile.compactLabel ?? profile.preset.displayName} ({formatDiffusivitySymbol(profile.preset.mobileIon ?? 'Li+', 'ui')})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="product-select-field">
            <span>电池构型</span>
            <select
              aria-label="电池构型"
              value={recipe.cellConfiguration ?? 'half_cell'}
              disabled={isBusy}
              onChange={(event) => setRecipeCellConfiguration(event.target.value as RecipeCellConfigurationV1)}
            >
              <option value="half_cell">扣式半电池 (Half-cell)</option>
              <option value="three_electrode">三电极体系 (Three-electrode)</option>
              <option value="full_cell">全电池 (Full-cell)</option>
            </select>
          </label>
          <label className="product-select-field">
            <span className="product-select-field__head">
              <span>协议识别模式</span>
              {detectedProtocolText && <small>{detectedProtocolText}</small>}
            </span>
            <select
              aria-label="协议模式"
              value={recipe.protocolOverride ?? 'auto'}
              disabled={isBusy}
              onChange={(event) => setRecipeProtocolOverride(event.target.value as RecipeProtocolOverrideV1)}
            >
              <option value="auto">自动识别 (Auto)</option>
              <option value="gitt">强制 GITT</option>
              <option value="dcr">强制 DCR</option>
              <option value="hppc">强制 HPPC</option>
            </select>
          </label>
        </div>

        {unconfirmedPlan !== null && (
          <div className="product-recipe__suggestion-bar" role="region" aria-label="材料体系候选建议">
            <span className="product-recipe__suggestion-summary">
              {shortFileName(unconfirmedPlan.entry.loaded.fileName, 32)} 待确认材料
              {fingerprint && fingerprint.minVoltageV !== null && fingerprint.maxVoltageV !== null
                ? ` · 实测${fingerprint.isDischargeOnly ? '单向放电' : '充放电'} ${fingerprint.minVoltageV.toFixed(2)}–${fingerprint.maxVoltageV.toFixed(2)} V`
                : ''}
            </span>
            {mergedSuggestions.length > 0 && (
              <div className="product-recipe__suggestion-chips">
                {mergedSuggestions.map((sug) => {
                  const prof = getMaterialProfileById(sug.profileId);
                  if (!prof) return null;
                  return (
                    <div className="product-recipe__suggestion-item" key={sug.profileId}>
                      <button
                        type="button"
                        className="product-recipe__suggestion-chip"
                        title={sug.reason}
                        onClick={() => selectProjectMaterialProfile(sug.profileId)}
                      >
                        采用 {prof.shortLabel}
                      </button>
                      <span className="product-recipe__suggestion-reason">{sug.reason}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {resolvedMaterial !== null && (
          <div className="product-recipe__match-strip">
            <span>
              <strong>{getMaterialProfileById(resolvedMaterial.profileId)?.shortLabel ?? resolvedMaterial.preset.displayName}</strong>
              {' · '}
              {matchSourceText}
            </span>
            <span>作用域：{isPerFileMaterialMode ? '仅当前文件' : '全项目共享'}</span>
            <span>模型：{activeGeomText}</span>
            <span>载流子：{formatDiffusivitySymbolForMaterial(resolvedMaterial.preset, 'ui')}</span>
            {recipe.cellConfiguration === 'full_cell' && resolvedMaterial.preset.materialFamily !== 'cfx_conversion' && (
              <span className="product-recipe__match-note">全电池口径：仅作整芯表观动力学响应</span>
            )}
            {resolvedMaterial.preset.twoPhaseDominant && (
              <span className="product-recipe__match-note">两相平台敏感 · 建议结合过电位判读</span>
            )}
          </div>
        )}
      </>
    );
  };

  const renderGittRecipeSetup = (options?: {
    hideGlobalConfigBar?: boolean;
    hideBatchMassGrid?: boolean;
    focusedLayout?: boolean;
  }) => {
    if (entries.length === 0) return null;
    const hideGlobalConfigBar = options?.hideGlobalConfigBar ?? false;
    const hideBatchMassGrid = options?.hideBatchMassGrid ?? false;
    const focusedLayout = options?.focusedLayout ?? false;
    const selected = selectedGittDraftRecipePlan;
    const activePreset = activeMaterialProfileId ? getMaterialProfileById(activeMaterialProfileId) : null;
    const customMaterialParams = recipe.materialParametersByProfileId.custom ?? null;

    if (selected === null) {
      if (focusedLayout) {
        const dcrCount = entries.filter((e) => e.classification.analysisKind === 'dcr').length;
        return (
          <section className="product-section product-recipe product-recipe--focused" aria-label="DCR / HPPC 参数就绪状态">
            <div className="product-section-heading">
              <div>
                <h3>脉冲参数就绪</h3>
              </div>
              <span>{dcrCount > 0 ? `${dcrCount} 个 DCR / HPPC 文件` : `${entries.length} 个文件`}</span>
            </div>
            <div className="product-recipe__questions">
              <div className="product-recipe__ready" aria-live="polite">
                <ShieldCheck aria-hidden="true" />
                <div>
                  <strong>{dcrCount > 0 ? 'DCR / HPPC 已自动完成识别与计算' : '等待识别脉冲工步'}</strong>
                  <p>DCR / HPPC 不依赖活性物质质量即可输出脉冲内阻与极化曲线，如需面积归一化 ASR 可在分析页直接设置极片面积。</p>
                </div>
              </div>
              {dcrCount > 0 && (
                <div className="product-recipe__action">
                  <button
                    type="button"
                    className="product-button product-button--primary"
                    onClick={() => selectPage('dcr')}
                  >
                    <Gauge aria-hidden="true" />前往 DCR / HPPC 分析
                  </button>
                </div>
              )}
            </div>
          </section>
        );
      }
      return (
        <section className="product-section product-recipe" aria-label="实验体系与协议配置">
          <div className="product-section-heading">
            <div>
              <h3>实验体系、构型与协议设置</h3>
            </div>
            <span>{entries.length} 个数据文件</span>
          </div>
          {!hideGlobalConfigBar && renderGlobalRecipeConfigBar()}
        </section>
      );
    }

    const { entry, plan } = selected;
    const selection = recipe.datasetSelectionsBySourceFileHash[plan.sourceFileHash] ?? null;
    const hasBlocking = plan.blocking.length > 0;
    const recipeChangedSinceAnalysis = recipeHasUncommittedChanges;
    const hasPreviousAnalysis = entry.analysis !== null;
    const analysisIsCurrent =
      hasPreviousAnalysis && entry.recipePlan.readyToAnalyze && !recipeChangedSinceAnalysis;
    const requiredQuestions = plan.questions.filter((question) => question.required);
    const blockingCodes = new Set(plan.blocking.map((blocking) => blocking.code));
    const materialProfileId: RecipeMaterialProfileIdV1 | null = plan.resolved.material?.profileId
      ?? selection?.materialConfirmation?.profileId
      ?? (activeMaterialProfileId === '' ? null : activeMaterialProfileId);
    const materialPreset = plan.resolved.material?.preset ?? activePreset?.preset ?? null;
    const materialProfileDef = materialProfileId === null ? null : getMaterialProfileById(materialProfileId);
    const sphericalRecommendation = getSphericalGeometryRecommendation(effectiveSelectedGeometry, materialProfileId);
    const materialParameters = materialProfileId === null
      ? null
      : recipe.materialParametersByProfileId[materialProfileId] ?? null;
    const isCustomMaterial = materialProfileId === 'custom';
    const isSphericalMode =
      effectiveSelectedGeometry.diffusionGeometryMode === 'spherical_particle';
    const activeCoatedSides: 1 | 2 = effectiveSelectedGeometry.coatedSides;
    const activeMassMg = selection?.activeMassOverrideMg
      ?? (plan.resolved.activeMassG === null ? null : plan.resolved.activeMassG * 1000);
    const densityGPerCm3 = isCustomMaterial
      ? (materialParameters?.densityGPerCm3 ?? null)
      : (materialParameters?.densityGPerCm3 ?? materialPreset?.densityGPerCm3 ?? null);
    const molarMassGPerMol = isCustomMaterial
      ? (materialParameters?.molarMassGPerMol ?? null)
      : (materialParameters?.molarMassGPerMol ?? materialPreset?.molarMassGPerMol ?? null);
    const theoreticalCapacityMahPerG = isCustomMaterial
      ? (materialParameters?.theoreticalSpecificCapacityMahPerG ?? null)
      : (materialParameters?.theoreticalSpecificCapacityMahPerG ?? materialPreset?.theoreticalSpecificCapacityMahPerG ?? null);
    const activeMobileIon: MobileIonSpeciesV1 = materialParameters?.mobileIon
      ?? materialPreset?.mobileIon
      ?? 'Li+';
    const activeDiffusivitySymbolUi = materialPreset
      ? formatDiffusivitySymbolForMaterial(
          {
            mobileIon: activeMobileIon,
            materialFamily: materialPreset.materialFamily,
            whInterpretationScope: materialPreset.whInterpretationScope,
          },
          'ui',
        )
      : formatDiffusivitySymbol(activeMobileIon, 'ui');
    const isCfxMaterial = materialProfileId === 'cf1' || materialProfileId === 'mod_cf1_reference';
    const automaticFacts = plan.autoResolved.filter((item) => ![
      'cf1_density_reference_2_25_g_per_cm3',
      'material_density_default',
      'material_density_user_override',
      'material_molar_mass_user_override',
      'material_theoretical_capacity_default',
      'material_theoretical_capacity_user_override',
      'electrode_diameter_project_value',
      'electrode_area_project_value',
      'particle_radius_project_value',
      'active_mass_user_override',
    ].includes(item.id));

    return (
      <section
        className={`product-section product-recipe ${focusedLayout ? 'product-recipe--focused' : ''}`}
        aria-label="多化学实验配置与 GITT 参数"
      >
        <div className="product-section-heading">
          <div>
            <h3>{hasBlocking ? '确认用于计算的实验参数' : '实验计算参数微调'}</h3>
          </div>
          <span title={entry.loaded.fileName}>{shortFileName(entry.loaded.fileName, 40)}</span>
        </div>

        {!hideGlobalConfigBar && renderGlobalRecipeConfigBar()}

        {!hideBatchMassGrid && (
          <div className="product-recipe__batch-mass" aria-label="批量 GITT 文件与活性物质质量">
            <div>
              <strong>{isSphericalMode ? '批量 GITT 文件（球形颗粒模型按 R_s / 3 计算）' : '批量文件的活性物质质量分别计算'}</strong>
              <p>{isSphericalMode
                ? '球形颗粒模式下，WH 特征长度直接取 R_s / 3；活性物质质量仅用于比电流换算（可选）。'
                : '每个数据文件独立使用自己的质量与涂布参数；仅进入对应文件的 qref 与 WH 归一化，不会跨文件取平均。'}</p>
            </div>
            <div className="product-recipe__batch-mass-list">
              {gittDraftRecipePlans.map(({ entry: fileEntry, plan: filePlan }) => {
                const fileSelection = recipe.datasetSelectionsBySourceFileHash[filePlan.sourceFileHash] ?? null;
                const fileMassMg = fileSelection?.activeMassOverrideMg
                  ?? (filePlan.resolved.activeMassG === null ? null : filePlan.resolved.activeMassG * 1000);
                const fileIsSelected = fileEntry.loaded.id === entry.loaded.id;
                return (
                  <button
                    type="button"
                    className={`product-recipe__batch-mass-item ${fileIsSelected ? 'is-selected' : ''}`}
                    key={fileEntry.loaded.id}
                    onClick={() => selectEntry(fileEntry)}
                    disabled={isBusy}
                    title="切换到此文件并确认它的实验参数"
                  >
                    <span>
                      <strong title={fileEntry.loaded.fileName}>{fileEntry.loaded.fileName}</strong>
                      <small>{filePlan.resolved.activeMassSourceId === null
                        ? (isSphericalMode ? '球形模式不强制质量' : '质量待确认')
                        : `来源：${filePlan.resolved.activeMassSourceId}`}</small>
                    </span>
                    <b>{fileMassMg === null ? (isSphericalMode ? '可选' : '待确认') : `${formatNumber(fileMassMg, 6)} mg`}</b>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className={focusedLayout ? 'product-recipe__layout product-recipe__layout--focused' : 'product-recipe__layout'}>
          {!focusedLayout && (
            <div className="product-recipe__facts">
              <strong>软件自动识别</strong>
              <ul>
                {automaticFacts.map((item) => (
                  <li key={item.id}>
                    <span>{item.label}</span>
                    <b>{formatRecipeFactValue(item)}</b>
                  </li>
                ))}
                <li>
                  <span>有效载流子与特征尺度</span>
                  <b>{activeDiffusivitySymbolUi} · {isSphericalMode ? '球形 R_s/3' : `平面等效 (${activeCoatedSides === 2 ? '双面' : '单面'})`}</b>
                </li>
              </ul>
              <p>
                {isCfxMaterial
                  ? 'CFₓ 体系按 WH 平面端点口径输出；结果用于同条件比较，不标注为本征固相扩散系数。'
                  : recipe.cellConfiguration === 'full_cell'
                    ? `当前按 ${materialPreset?.displayName ?? '所选体系'} 全电池端电压口径计算，结果仅作整芯表观动力学响应 ${activeDiffusivitySymbolUi}，不直接等同单电极固相扩散。`
                    : `当前按 ${materialPreset?.displayName ?? '所选体系'} (${cellConfigLabel(recipe.cellConfiguration)}) 口径计算表观化学扩散系数 ${activeDiffusivitySymbolUi}；疑似两相平台脉冲将自动加注警示提示。`}
              </p>
            </div>
          )}

          <div className="product-recipe__questions">
            {requiredQuestions.map((question) => {
              if (question.id === 'confirm_material_profile') {
                return <p key={question.id}>请在上方材料体系预设下拉框中确认当前材料。</p>;
              }

              if (question.id === 'confirm_active_mass_source') {
                return (
                  <fieldset className="product-recipe__question" key={question.id}>
                    <legend>{question.title}</legend>
                    <p>{question.prompt}</p>
                    <div className="product-recipe__choices">
                      {question.choices?.map((choice) => {
                        const checked = selection?.selectedActiveMassSourceId === choice.value;
                        return (
                          <label className={`product-recipe__choice ${checked ? 'is-selected' : ''}`} key={choice.value}>
                            <input
                              type="radio"
                              name={`recipe-mass-${plan.sourceFileHash}`}
                              value={choice.value}
                              checked={checked}
                              onChange={() => updateRecipeSelection(plan.sourceFileHash, {
                                selectedActiveMassSourceId: choice.value,
                              })}
                            />
                            <span><strong>{choice.label}</strong><small>{choice.detail}</small></span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                );
              }

              return null;
            })}

            <div className="product-recipe__physical">
              <div className="product-recipe__physical-heading">
                <div>
                  <strong>可确认或修改的物理与几何参数</strong>
                  <p>支持平面极片（单/双面涂布）与颗粒半径 R_s/3 两种经典 WH 几何模型。</p>
                </div>
              </div>

              <div
                ref={geometryModeRef}
                className="product-recipe__geometry-mode ecm-has-sliding-pill"
                role="group"
                aria-label="极片与颗粒几何输入方式"
              >
                <SlidingIndicator metrics={geometryIndicator} />
                <button
                  type="button"
                  data-tab-key="diameter"
                  className={effectiveSelectedGeometry.inputMode === 'diameter' ? 'is-active' : ''}
                  onClick={() => setRecipeGeometryInputMode('diameter')}
                  aria-pressed={effectiveSelectedGeometry.inputMode === 'diameter'}
                >
                  按圆片直径
                </button>
                <button
                  type="button"
                  data-tab-key="area"
                  className={effectiveSelectedGeometry.inputMode === 'area' ? 'is-active' : ''}
                  onClick={() => setRecipeGeometryInputMode('area')}
                  aria-pressed={effectiveSelectedGeometry.inputMode === 'area'}
                >
                  直接输入面积
                </button>
                <button
                  type="button"
                  data-tab-key="spherical_particle"
                  className={effectiveSelectedGeometry.inputMode === 'spherical_particle' ? 'is-active' : ''}
                  onClick={() => setRecipeGeometryInputMode('spherical_particle')}
                  aria-pressed={effectiveSelectedGeometry.inputMode === 'spherical_particle'}
                >
                  球形颗粒半径 (R_s)
                </button>
              </div>

              {sphericalRecommendation !== null && (
                <div className="product-recipe__geometry-hint">
                  <span>
                    {sphericalRecommendation.shortLabel} 推荐颗粒模型（当前暂用平面等效实时出图）
                  </span>
                  <button
                    type="button"
                    className="product-recipe__suggestion-chip"
                    onClick={() => applySphericalRecommendation(sphericalRecommendation.typicalRadiusUm)}
                  >
                    {sphericalRecommendation.typicalRadiusUm !== null
                      ? `切为球形模型（参考 R_s = ${sphericalRecommendation.typicalRadiusUm} μm）`
                      : '切为球形模型'}
                  </button>
                </div>
              )}

              {isSphericalMode ? (
                <div className="product-recipe__field-grid">
                  <label className="product-recipe__field">
                    <span>活性颗粒半径 R_s</span>
                    <div className="product-recipe__number-input">
                      <input
                        id="recipe-particle-radius-um"
                        type="number"
                        min="0.000001"
                        step="any"
                        inputMode="decimal"
                        value={effectiveSelectedGeometry.particleRadiusUm ?? ''}
                        placeholder="例如 5.0"
                        aria-invalid={blockingCodes.has('particle_radius_required') || blockingCodes.has('particle_radius_invalid')}
                        onChange={(event) => setRecipeParticleRadiusUm(event.target.value)}
                      />
                      <span>μm</span>
                    </div>
                    <small>球形颗粒模型按 D = (4/πτ)·(R_s/3)²·(ΔEs/ΔEt)² 计算（当前未量化粒径误差）；多晶材料需区分一次晶粒与二次团聚体半径（D ∝ R_s²），石墨/LFP 球形属等效近似。</small>
                    {(effectiveSelectedGeometry.particleRadiusUm === null || effectiveSelectedGeometry.particleRadiusUm === undefined) &&
                      materialProfileDef?.typicalParticleRadiusUm !== null &&
                      materialProfileDef?.typicalParticleRadiusUm !== undefined && (
                        <button
                          type="button"
                          className="product-recipe__suggestion-chip"
                          onClick={() => setRecipeParticleRadiusUm(String(materialProfileDef.typicalParticleRadiusUm), 'preset_example')}
                        >
                          填入示例参考 R_s = {materialProfileDef.typicalParticleRadiusUm} μm
                        </button>
                      )}
                  </label>
                  <label className="product-recipe__field">
                    <span>中位粒径 D_50（便捷换算 R_s = D_50 / 2）</span>
                    <div className="product-recipe__number-input">
                      <input
                        id="recipe-particle-d50-um"
                        type="number"
                        min="0.000001"
                        step="any"
                        inputMode="decimal"
                        value={d50InputDraft}
                        placeholder="例如 10.0"
                        onChange={(event) => setRecipeD50Um(event.target.value)}
                      />
                      <span>μm</span>
                    </div>
                    <small>输入 SEM / 激光粒度 D_50 后自动同步写入 R_s = D_50 / 2。</small>
                  </label>
                </div>
              ) : (
                <div className="product-recipe__field-grid">
                  <label className="product-recipe__field">
                    <span>{effectiveSelectedGeometry.inputMode === 'area' ? '极片单面几何面积' : '圆片直径'}</span>
                    <div className="product-recipe__number-input">
                      <input
                        id={effectiveSelectedGeometry.inputMode === 'area'
                          ? 'recipe-electrode-area-cm2'
                          : 'recipe-electrode-diameter-mm'}
                        type="number"
                        min="0.000001"
                        step="any"
                        inputMode="decimal"
                        value={effectiveSelectedGeometry.inputMode === 'area'
                          ? effectiveSelectedGeometry.electrodeAreaCm2 ?? ''
                          : effectiveSelectedGeometry.electrodeDiameterMm ?? ''}
                        placeholder={effectiveSelectedGeometry.inputMode === 'area' ? '例如 1.131' : '例如 12.0'}
                        aria-invalid={effectiveSelectedGeometry.inputMode === 'area'
                          ? blockingCodes.has('electrode_area_required') || blockingCodes.has('electrode_area_invalid')
                          : blockingCodes.has('electrode_diameter_required') || blockingCodes.has('electrode_diameter_invalid')}
                        onChange={(event) => (
                          effectiveSelectedGeometry.inputMode === 'area'
                            ? setRecipeAreaCm2(event.target.value)
                            : setRecipeDiameterMm(event.target.value)
                        )}
                      />
                      <span>{effectiveSelectedGeometry.inputMode === 'area' ? 'cm²' : 'mm'}</span>
                    </div>
                    <small>使用几何接触面积（非 BET 比表面积）；涂布面数决定有效固液界面 S。</small>
                  </label>

                  <div className="product-recipe__field">
                    <span>极片涂布面数</span>
                    <div className="product-recipe__coated-toggle" role="group" aria-label="极片涂布面数">
                      <button
                        type="button"
                        className={activeCoatedSides === 1 ? 'is-active' : ''}
                        onClick={() => setRecipeCoatedSides(1)}
                        aria-pressed={activeCoatedSides === 1}
                      >
                        单面涂布 (1)
                      </button>
                      <button
                        type="button"
                        className={activeCoatedSides === 2 ? 'is-active' : ''}
                        onClick={() => setRecipeCoatedSides(2)}
                        aria-pressed={activeCoatedSides === 2}
                      >
                        双面涂布 (2)
                      </button>
                    </div>
                    <small>
                      双面涂布全电池/叠片极片有效接触面积按 2×S_单面 计。
                      {recipe.cellConfiguration === 'full_cell' && activeCoatedSides === 1 && (
                        <>
                          {' '}
                          <button
                            type="button"
                            className="product-inline-link-btn"
                            onClick={() => setRecipeCoatedSides(2)}
                          >
                            全电池若为双面涂布，点此切换双面
                          </button>
                        </>
                      )}
                    </small>
                  </div>

                  <label className="product-recipe__field">
                    <span>活性物质质量</span>
                    <div className="product-recipe__number-input">
                      <input
                        type="number"
                        min="0.000001"
                        step="any"
                        inputMode="decimal"
                        value={activeMassMg ?? ''}
                        placeholder="从测试文件自动读取"
                        aria-invalid={blockingCodes.has('active_mass_override_invalid')}
                        onChange={(event) => setRecipeActiveMassOverrideMg(
                          plan.sourceFileHash,
                          event.target.value,
                        )}
                      />
                      <span>mg</span>
                    </div>
                    <small>{selection?.activeMassOverrideMg === null || selection?.activeMassOverrideMg === undefined
                      ? `当前来源：${plan.resolved.activeMassSourceId ?? '文件证据待确认'}；清空保持自动值。`
                      : '当前为用户修改值；清空可恢复文件自动值。'}</small>
                  </label>
                </div>
              )}

              <div className="product-recipe__field-grid">
                <label className="product-recipe__field">
                  <span>材料晶体/骨架密度</span>
                  <div className="product-recipe__number-input">
                    <input
                      type="number"
                      min="0.000001"
                      step="any"
                      inputMode="decimal"
                      value={densityGPerCm3 ?? ''}
                      disabled={materialProfileId === null}
                      placeholder={isCustomMaterial ? (isSphericalMode ? '可选（球形模型按 R_s/3）' : '必填（g/cm³）') : '输入密度'}
                      aria-invalid={blockingCodes.has('material_density_invalid') || blockingCodes.has('custom_material_density_required')}
                      onChange={(event) => {
                        if (materialProfileId !== null) {
                          setRecipeMaterialParameter(
                            materialProfileId,
                            'densityGPerCm3',
                            event.target.value,
                          );
                        }
                      }}
                    />
                    <span>g/cm³</span>
                  </div>
                  <small>{isCustomMaterial
                    ? (materialParameters?.densityGPerCm3 ? '自定义实填密度已生效。' : (isSphericalMode ? '球形模型不依赖密度。' : '自定义材料在平面等效模式下需实填密度。'))
                    : (materialParameters?.densityGPerCm3 === null || materialParameters?.densityGPerCm3 === undefined
                      ? '当前使用材料默认值；修改后进入配置哈希。'
                      : '当前为用户覆盖值；清空恢复预设默认。')}</small>
                </label>

                <label className="product-recipe__field">
                  <span>材料摩尔质量</span>
                  <div className="product-recipe__number-input">
                    <input
                      type="number"
                      min="0.000001"
                      step="any"
                      inputMode="decimal"
                      value={molarMassGPerMol ?? ''}
                      disabled={materialProfileId === null}
                      placeholder={isCustomMaterial ? (isSphericalMode ? '可选（g/mol）' : '必填（g/mol）') : '输入摩尔质量'}
                      aria-invalid={blockingCodes.has('material_molar_mass_invalid') || blockingCodes.has('custom_material_molar_mass_required')}
                      onChange={(event) => {
                        if (materialProfileId !== null) {
                          setRecipeMaterialParameter(
                            materialProfileId,
                            'molarMassGPerMol',
                            event.target.value,
                          );
                        }
                      }}
                    />
                    <span>g/mol</span>
                  </div>
                  <small>{isCustomMaterial
                    ? (materialParameters?.molarMassGPerMol ? '自定义实填摩尔质量已生效。' : (isSphericalMode ? '球形模型可留空。' : '自定义材料在平面等效模式下需实填摩尔质量。'))
                    : '当摩尔体积按 Vₘ=M/ρ 派生时，M 用于化学计量定义与审计。'}</small>
                </label>

                <label className="product-recipe__field">
                  <span>理论比容量</span>
                  <div className="product-recipe__number-input">
                    <input
                      type="number"
                      min="0.000001"
                      step="any"
                      inputMode="decimal"
                      value={theoreticalCapacityMahPerG ?? ''}
                      disabled={materialProfileId === null}
                      placeholder={isCustomMaterial ? '可选（留空跳过 Qref）' : '输入比容量'}
                      onChange={(event) => {
                        if (materialProfileId !== null) {
                          setRecipeMaterialParameter(
                            materialProfileId,
                            'theoreticalSpecificCapacityMahPerG',
                            event.target.value,
                          );
                        }
                      }}
                    />
                    <span>mAh/g</span>
                  </div>
                  <small>{isCustomMaterial
                    ? '自定义材料未填实测/理论比容量时，自动停用 Qref 归一化，不使用模板值。'
                    : '用于按 活性质量 × 理论比容量 计算 Q_ref（小扰动判据与 SOC 进度参考）。'}</small>
                </label>

                {materialProfileId === 'custom' && (
                  <>
                    <label className="product-recipe__field">
                      <span>自定义材料名称</span>
                      <div className="product-recipe__number-input">
                        <input
                          type="text"
                          value={customMaterialParams?.customDisplayName ?? ''}
                          placeholder="例如 LiFe0.5Mn0.5PO4 / K-PBA"
                          onChange={(event) => setRecipeMaterialParameter('custom', 'customDisplayName', event.target.value)}
                        />
                      </div>
                      <small>将显示在图表标签、审计报告及 Origin 导出的系列前缀中。</small>
                    </label>
                    <label className="product-recipe__field">
                      <span>迁移载流子类型</span>
                      <select
                        className="ecm-select"
                        aria-label="自定义材料迁移离子"
                        value={activeMobileIon}
                        onChange={(event) => setRecipeMaterialParameter('custom', 'mobileIon', event.target.value)}
                      >
                        {ALL_MOBILE_IONS.map((ion) => (
                          <option key={ion.value} value={ion.value}>{ion.label}</option>
                        ))}
                      </select>
                      <small>决定图谱纵轴与报告输出的扩散符号（如 D_Li⁺、D_Na⁺、D_Zn²⁺）。</small>
                    </label>
                  </>
                )}
              </div>

              <div className="product-recipe__physical-heading">
                <div>
                  <strong>回归验证窗口（可选）</strong>
                  <p>只影响 E–√t 回归诊断，不影响 endpoint、τ、中值电压、协议筛选或 DCR。</p>
                </div>
                <span>单位：pulse elapsed time / s</span>
              </div>
              <div className="product-recipe__field-grid">
                <label className="product-recipe__field">
                  <span>手动回归起点</span>
                  <div className="product-recipe__number-input">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      inputMode="decimal"
                      value={settings.regressionManualWindow?.startS ?? ''}
                      onChange={(event) => setRegressionManualWindowValue('startS', event.target.value)}
                    />
                    <span>s</span>
                  </div>
                  <small>留空则不启用手动窗口。</small>
                </label>
                <label className="product-recipe__field">
                  <span>手动回归终点</span>
                  <div className="product-recipe__number-input">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      inputMode="decimal"
                      value={settings.regressionManualWindow?.endS ?? ''}
                      onChange={(event) => setRegressionManualWindowValue('endS', event.target.value)}
                    />
                    <span>s</span>
                  </div>
                  <small>终点必须大于起点；不满足时只标记回归不可计算。</small>
                </label>
              </div>
            </div>

            {!hasBlocking && (
              <div className="product-recipe__ready" aria-live="polite">
                <ShieldCheck aria-hidden="true" />
                <div>
                  <strong>计算参数完整</strong>
                  <p>当前文件参数完整，调整后将自动同步重算。</p>
                </div>
              </div>
            )}

            {plan.blocking.length > 0 && (
              <div className="product-recipe__blocking" role="alert">
                {plan.blocking.map((blocking) => <p key={blocking.code}>{blocking.message}</p>)}
              </div>
            )}

            <div className="product-recipe__action">
              <button
                className="product-button product-button--primary"
                onClick={confirmGittRecipe}
                disabled={
                  blockedGittDraftRecipePlans.length > 0 ||
                  gittDraftRecipePlans.length === 0 ||
                  isBusy ||
                  analysisIsCurrent
                }
              >
                <FlaskConical aria-hidden="true" />
                {analysisIsCurrent
                  ? '已按当前配方完成分析'
                  : hasPreviousAnalysis && recipeChangedSinceAnalysis
                    ? '确认并重新分析 GITT'
                    : '确认并开始 GITT 分析'}
              </button>
              <small>
                {analysisIsCurrent
                  ? '如需重算，请更改任意参数，结果将自动同步。'
                  : blockedGittDraftRecipePlans.length > 1
                    ? `还有 ${blockedGittDraftRecipePlans.length - 1} 个 GITT 文件需确认，可在右侧文件栏切换。`
                    : 'DCR / HPPC 不受此步骤阻塞，已自动分析。'}
              </small>
            </div>
          </div>

          {focusedLayout && (
            <details className="product-recipe__facts-fold">
              <summary>
                <span>软件自动识别与口径依据</span>
                <b>{activeDiffusivitySymbolUi} · {isSphericalMode ? '球形 R_s/3' : `平面等效 (${activeCoatedSides === 2 ? '双面' : '单面'})`}</b>
              </summary>
              <div className="product-recipe__facts product-recipe__facts--folded">
                <ul>
                  {automaticFacts.map((item) => (
                    <li key={item.id}>
                      <span>{item.label}</span>
                      <b>{formatRecipeFactValue(item)}</b>
                    </li>
                  ))}
                </ul>
                <p>
                  {isCfxMaterial
                    ? 'CFₓ 体系按 WH 平面端点口径输出；结果用于同条件比较，不标注为本征固相扩散系数。'
                    : `当前按 ${materialPreset?.displayName ?? '所选体系'} (${cellConfigLabel(recipe.cellConfiguration)}) 口径计算表观化学扩散系数 ${activeDiffusivitySymbolUi}；疑似两相平台脉冲将自动加注警示提示。`}
                </p>
              </div>
            </details>
          )}
        </div>
      </section>
    );
  };

  const openDcrAudit = (event: DcrBatchEventV1) => {
    setSelectedId(event.dataset.datasetId);
    setAuditFocus({ eventKey: event.eventKey, metricKey: dcrMetric });
    setAuditOpen(true);
  };

  const loadDemoScenario = (demoId: MultiChemistryDemoIdV1) => {
    if (isBusy) return;
    const scenario = getMultiChemistryDemoScenario(demoId);
    if (!scenario) return;

    const prevDatasets = datasets;
    const prevRecipe = recipe;
    const prevAnalysisRecipe = analysisRecipe;
    const prevSocBasis = dcrSocBasisByDatasetId;
    const prevSelectedId = selectedId;
    const prevPage = page;
    const snapEpoch = projectEpochRef.current;
    const snapOpenSeq = openSeqRef.current;

    openSeqRef.current += 1;
    const demoDatasets = assignDatasetColors([scenario.dataset]);
    setDatasets(demoDatasets);
    setRecipe(scenario.recommendedRecipe);
    setAnalysisRecipe(scenario.recommendedRecipe);
    setDcrSocBasisByDatasetId(
      scenario.socBasis ? { [scenario.dataset.id]: scenario.socBasis } : {},
    );
    gittKnownIdsRef.current = new Set();
    dcrKnownIdsRef.current = new Set();
    gittAutoShownMultiRef.current = false;
    setGittVisibleIds(new Set());
    setDcrVisibleIds(new Set());
    setCheckedDatasetIds(new Set());
    setPendingRemovalIds(null);
    setAuditOpen(false);
    setAuditFocus(null);
    setSelectedGittPulseId(null);
    setDcrMetricSelection('auto');
    setDcrXAxisMode('auto');
    setDcrYAxisMode('ohm');
    setDcrAreaOverrideInput('');
    setGittYMetricMode('d_app');
    setGittXAxisMode('voltage');
    setHideTwoPhasePlateaus(false);
    setSelectedId(scenario.dataset.id);
    pendingAutoRouteRef.current = false;
    setPage('data');

    notifyUser(
      `已加载内置示例「${scenario.title}」(${scenario.analysisKind === 'dcr' ? 'DCR / HPPC' : 'GITT'})`,
      'ok',
      prevDatasets.length > 0
        ? {
            actionLabel: '撤销',
            durationMs: 6500,
            onAction: () => {
              if (projectEpochRef.current !== snapEpoch || openSeqRef.current !== snapOpenSeq + 1) return;
              setDatasets(prevDatasets);
              setRecipe(prevRecipe);
              setAnalysisRecipe(prevAnalysisRecipe);
              setDcrSocBasisByDatasetId(prevSocBasis);
              setSelectedId(prevSelectedId);
              setPage(prevPage);
            },
          }
        : undefined,
    );
  };

  const importFiles = async (files: FileList | File[] | null) => {
    const selectedFiles = files ? Array.from(files) : [];
    if (!selectedFiles.length || isBusy) return;
    const startedEpoch = projectEpochRef.current;
    const startedOpenSeq = openSeqRef.current;
    const wasEmpty = datasets.length === 0;
    setBusyAction('import');
    setNotice(null);
    try {
      await nextPaint();
      const imported: WorkbenchDatasetV1[] = [];
      const messages: string[] = [];
      const existingIds = new Set(datasets.map((dataset) => dataset.id));
      const usedColors = new Set(datasets.flatMap((dataset) => dataset.displayColor ? [dataset.displayColor] : []));

      type SlotResult =
        | { status: 'unsupported'; file: File }
        | { status: 'ok'; file: File; canonical: NonNullable<NormalizeWorkerResponse['canonical']> }
        | { status: 'error'; file: File; message: string };

      const slotResults = new Array<SlotResult>(selectedFiles.length);
      const poolSize = Math.min(MAXIMUM_CONCURRENT_ANALYSES, selectedFiles.length);
      const workers = Array.from({ length: poolSize }, () =>
        new Worker(new URL('../workers/normalize.worker.ts', import.meta.url), {
          type: 'module',
          name: 'gitt-dcr-file-normalizer',
        }),
      );

      let nextIdx = 0;
      let finishedCount = 0;

      const runSlot = async (worker: Worker) => {
        while (nextIdx < selectedFiles.length) {
          const index = nextIdx;
          nextIdx += 1;
          const file = selectedFiles[index];
          if (!RAW_PULSE_FILE_REGEX.test(file.name)) {
            slotResults[index] = { status: 'unsupported', file };
            finishedCount += 1;
            continue;
          }
          setOperationStatus(
            `正在并行解析 (${finishedCount + 1}/${selectedFiles.length} · ${poolSize} 线程)：${file.name}`,
          );
          try {
            const requestId = `${index}:${file.name}:${file.size}`;
            const bytes = await file.arrayBuffer();
            const canonical = await new Promise<NonNullable<NormalizeWorkerResponse['canonical']>>(
              (resolve, reject) => {
                const handleMessage = (event: MessageEvent<NormalizeWorkerResponse>) => {
                  if (event.data.requestId !== requestId) return;
                  worker.removeEventListener('message', handleMessage);
                  worker.removeEventListener('error', handleError);
                  if (event.data.canonical === null) reject(new Error(event.data.error));
                  else resolve(event.data.canonical);
                };
                const handleError = (event: ErrorEvent) => {
                  worker.removeEventListener('message', handleMessage);
                  worker.removeEventListener('error', handleError);
                  reject(new Error(event.message || 'normalization_worker_failed'));
                };
                worker.addEventListener('message', handleMessage);
                worker.addEventListener('error', handleError);
                const request: NormalizeWorkerRequest = { requestId, fileName: file.name, bytes };
                worker.postMessage(request, [bytes]);
              },
            );
            slotResults[index] = { status: 'ok', file, canonical };
          } catch (error) {
            slotResults[index] = {
              status: 'error',
              file,
              message: error instanceof Error ? error.message : '导入失败',
            };
          } finally {
            finishedCount += 1;
          }
        }
      };

      try {
        await Promise.all(workers.map((w) => runSlot(w)));
      } finally {
        for (const w of workers) w.terminate();
      }

      for (const item of slotResults) {
        if (!item) continue;
        if (item.status === 'unsupported') {
          messages.push(`${item.file.name}：目前仅支持 .ndax / .cex / .mpt / .csv / .txt / .tsv / .xlsx 脉冲数据。`);
        } else if (item.status === 'error') {
          messages.push(`${item.file.name}：${item.message}`);
        } else {
          const { file, canonical } = item;
          if (existingIds.has(canonical.sourceFileHash)) {
            messages.push(`${file.name}：已存在相同内容的文件，已跳过重复导入。`);
            continue;
          }
          existingIds.add(canonical.sourceFileHash);
          const displayColor = nextDatasetColor(usedColors);
          usedColors.add(displayColor);
          imported.push({
            id: canonical.sourceFileHash,
            fileName: file.name,
            fileSize: file.size,
            importedAtIso: new Date().toISOString(),
            canonical,
            displayColor,
          });
        }
      }

      if (projectEpochRef.current !== startedEpoch || openSeqRef.current !== startedOpenSeq) {
        return;
      }

      if (imported.length > 0) {
        pendingAutoRouteRef.current = wasEmpty;
        const seenExisting = new Set(datasets.map((d) => d.id));
        const uniqueImported = imported.filter((d) => !seenExisting.has(d.id));
        const nextDatasets = uniqueImported.length > 0 ? [...datasets, ...uniqueImported] : datasets;
        const reconciledRecipe = reconcileRecipeAfterFileImport(recipe, nextDatasets, imported, wasEmpty);
        setDatasets(nextDatasets);
        setRecipe(reconciledRecipe);
        setAnalysisRecipe(reconciledRecipe);
        setSelectedId(imported.at(-1)?.id ?? null);
        setPage('data');
      }
      notifyUser(
        messages.length > 0 ? messages.join('\n') : `已导入 ${imported.length} 个数据文件；后台正在分析。`,
        messages.length > 0 ? 'warn' : 'ok',
      );
      setOperationStatus(`导入完成：${imported.length} 个数据集。`);
    } catch (error) {
      if (projectEpochRef.current === startedEpoch && openSeqRef.current === startedOpenSeq) {
        notifyUser(`导入失败：${error instanceof Error ? error.message : 'import_failed'}`, 'err');
      }
    } finally {
      setBusyAction(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const performRemoveDatasets = (ids: ReadonlySet<string>) => {
    const removedItems = datasets
      .map((d, idx) => ({ dataset: d, idx }))
      .filter(({ dataset }) => ids.has(dataset.id));
    const removedDraftSelections: Record<
      string,
      (typeof recipe.datasetSelectionsBySourceFileHash)[string]
    > = {};
    const removedAnalysisSelections: Record<
      string,
      (typeof analysisRecipe.datasetSelectionsBySourceFileHash)[string]
    > = {};
    const removedSocBasis: Record<string, { qrefAh: number; initialSocPct: number }> = {};
    for (const { dataset } of removedItems) {
      const h = dataset.canonical.sourceFileHash;
      if (recipe.datasetSelectionsBySourceFileHash[h]) {
        removedDraftSelections[h] = recipe.datasetSelectionsBySourceFileHash[h];
      }
      if (analysisRecipe.datasetSelectionsBySourceFileHash[h]) {
        removedAnalysisSelections[h] = analysisRecipe.datasetSelectionsBySourceFileHash[h];
      }
      if (dcrSocBasisByDatasetId[dataset.id]) {
        removedSocBasis[dataset.id] = dcrSocBasisByDatasetId[dataset.id];
      }
    }
    const snapSelectedId = selectedId;
    const prevDraftCfxSystem = recipe.cfxSystem;
    const prevDraftDefaultProfile = recipe.defaultMaterialProfileId;
    const prevAnalysisCfxSystem = analysisRecipe.cfxSystem;
    const prevAnalysisDefaultProfile = analysisRecipe.defaultMaterialProfileId;
    const remaining = removeDatasetsFromProject(datasets, recipe, ids);
    const cleanedDraftRecipe: WorkbenchRecipeV1 = remaining.datasets.length === 0
      ? {
          ...remaining.recipe,
          cfxSystem: null,
          defaultMaterialProfileId: null,
          datasetSelectionsBySourceFileHash: {},
        }
      : remaining.recipe;
    const remainingAnalysis = removeDatasetsFromProject(datasets, analysisRecipe, ids);
    const cleanedAnalysisRecipe: WorkbenchRecipeV1 = remainingAnalysis.datasets.length === 0
      ? {
          ...remainingAnalysis.recipe,
          cfxSystem: null,
          defaultMaterialProfileId: null,
          datasetSelectionsBySourceFileHash: {},
        }
      : remainingAnalysis.recipe;
    setDatasets(remaining.datasets);
    setRecipe(cleanedDraftRecipe);
    setAnalysisRecipe(cleanedAnalysisRecipe);
    setDcrSocBasisByDatasetId((current) => {
      const next = { ...current };
      for (const id of ids) delete next[id];
      return next;
    });
    setCheckedDatasetIds(new Set());
    if (selectedId === null || ids.has(selectedId)) {
      setSelectedId(remaining.datasets[0]?.id ?? null);
      setAuditOpen(false);
      setAuditFocus(null);
      setSelectedGittPulseId(null);
    }
    const removedEpoch = projectEpochRef.current;
    const removedOpenSeq = openSeqRef.current;
    const targetName = removedItems[0]?.dataset.fileName;
    notifyUser(
      ids.size === 1 && targetName
        ? `已移除 ${targetName}`
        : `已从项目移除 ${ids.size} 个文件，原始文件保留。`,
      'info',
      {
        actionLabel: '撤销',
        durationMs: 6500,
        onAction: () => {
          if (projectEpochRef.current !== removedEpoch || openSeqRef.current !== removedOpenSeq) {
            return;
          }
          setDatasets((cur) => {
            const seen = new Set(cur.map((d) => d.id));
            const next = [...cur];
            for (const { dataset, idx } of removedItems) {
              if (seen.has(dataset.id)) continue;
              next.splice(Math.min(idx, next.length), 0, dataset);
            }
            return next;
          });
          setRecipe((cur) => ({
            ...cur,
            cfxSystem: cur.cfxSystem === null ? prevDraftCfxSystem : cur.cfxSystem,
            defaultMaterialProfileId: cur.defaultMaterialProfileId ?? prevDraftDefaultProfile,
            datasetSelectionsBySourceFileHash: {
              ...removedDraftSelections,
              ...cur.datasetSelectionsBySourceFileHash,
            },
          }));
          setAnalysisRecipe((cur) => ({
            ...cur,
            cfxSystem: cur.cfxSystem === null ? prevAnalysisCfxSystem : cur.cfxSystem,
            defaultMaterialProfileId: cur.defaultMaterialProfileId ?? prevAnalysisDefaultProfile,
            datasetSelectionsBySourceFileHash: {
              ...removedAnalysisSelections,
              ...cur.datasetSelectionsBySourceFileHash,
            },
          }));
          setDcrSocBasisByDatasetId((cur) => ({ ...removedSocBasis, ...cur }));
          setSelectedId((cur) => cur ?? snapSelectedId);
        },
      },
    );
  };

  const removeDatasets = (ids: ReadonlySet<string>) => {
    if (isBusy || ids.size === 0) return;
    if (ids.size === 1) {
      performRemoveDatasets(ids);
      return;
    }
    setPendingRemovalIds(new Set(ids));
  };

  const confirmRemoveDatasets = () => {
    if (isBusy || pendingRemovalIds === null) return;
    const ids = pendingRemovalIds;
    setPendingRemovalIds(null);
    performRemoveDatasets(ids);
  };

  const saveProject = async () => {
    if (datasets.length === 0 || isBusy) return;
    const startedEpoch = projectEpochRef.current;
    const startedOpenSeq = openSeqRef.current;
    const canCommit = () =>
      projectEpochRef.current === startedEpoch && openSeqRef.current === startedOpenSeq;
    const effectiveRecipe = attachDcrSocBasisToRecipe(
      sanitizeRecipeForPersistence(recipe),
      datasets,
      dcrSocBasisByDatasetId,
    );
    if (effectiveRecipe !== analysisRecipe) setAnalysisRecipe(effectiveRecipe);
    if (settings !== analysisSettings) setAnalysisSettings(settings);
    setBusyAction('save-project');
    setOperationStatus(`正在保存 ${datasets.length} 个 Canonical 数据集…`);
    try {
      await nextPaint();
      const response = await runProjectWorker({ action: 'save', settings, datasets, recipe: effectiveRecipe });
      if (response.action !== 'save') throw new Error('project_worker_response_mismatch');
      if (!canCommit()) return;
      const saved = await downloadBlob(
        `pulselab-gitt-dcr-project-${new Date().toISOString().slice(0, 10)}.pulselab`,
        response.blob,
        canCommit,
      );
      if (saved && canCommit()) {
        notifyUser(`项目已保存：${datasets.length} 个数据集。恢复时将重新校验 Canonical hash。`, 'ok');
      }
    } catch (error) {
      if (canCommit()) {
        notifyUser(`项目保存失败：${error instanceof Error ? error.message : 'project_save_failed'}`, 'err');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const openProject = async (files: FileList | File[] | null) => {
    const file = files?.[0];
    if (!file || isBusy) return;
    const startedEpoch = projectEpochRef.current;
    const startedOpenSeq = ++openSeqRef.current;
    setBusyAction('open-project');
    setOperationStatus(`正在校验项目：${file.name}`);
    try {
      await nextPaint();
      const response = await runProjectWorker({ action: 'open', file });
      if (response.action !== 'open') throw new Error('project_worker_response_mismatch');
      if (projectEpochRef.current !== startedEpoch || openSeqRef.current !== startedOpenSeq) {
        return;
      }
      const project = response.project;
      const restoredDatasets = assignDatasetColors(project.datasets);
      const restoredDcrSocBasis: Record<string, { qrefAh: number; initialSocPct: number }> = {};
      for (const ds of restoredDatasets) {
        const savedBasis =
          project.recipe.datasetSelectionsBySourceFileHash[ds.canonical.sourceFileHash]?.dcrSocBasis;
        if (savedBasis) {
          restoredDcrSocBasis[ds.id] = {
            qrefAh: savedBasis.qrefAh,
            initialSocPct: savedBasis.initialSocPct,
          };
        }
      }
      setSettings(project.settings);
      setAnalysisSettings(project.settings);
      setRecipe(project.recipe);
      setAnalysisRecipe(project.recipe);
      setDatasets(restoredDatasets);
      setDcrSocBasisByDatasetId(restoredDcrSocBasis);
      setDcrMetricSelection('auto');
      setDcrXAxisMode('auto');
      setDcrYAxisMode('ohm');
      setDcrAreaOverrideInput('');
      setGittYMetricMode('d_app');
      setGittXAxisMode('voltage');
      setHideTwoPhasePlateaus(false);
      setHideSphericalFoExceeded(false);
      gittKnownIdsRef.current = new Set();
      dcrKnownIdsRef.current = new Set();
      gittAutoShownMultiRef.current = false;
      setGittVisibleIds(new Set());
      setDcrVisibleIds(new Set());
      setCheckedDatasetIds(new Set());
      setPendingRemovalIds(null);
      setAuditOpen(false);
      setAuditFocus(null);
      setSelectedGittPulseId(null);
      setSelectedId(project.datasets[0]?.id ?? null);
      setPage('data');
      notifyUser(`项目已恢复：${project.datasets.length} 个数据集将按当前科学内核重新分析。`, 'ok');
    } catch (error) {
      if (projectEpochRef.current === startedEpoch && openSeqRef.current === startedOpenSeq) {
        notifyUser(`项目打开失败：${error instanceof Error ? error.message : 'invalid_project'}`, 'err');
      }
    } finally {
      setBusyAction(null);
      if (projectInputRef.current) projectInputRef.current.value = '';
    }
  };

  useEffect(() => {
    if (!onStatsChange) return;
    const dcr = entries.filter((e) => e.classification.analysisKind === 'dcr').length;
    const gitt = entries.filter((e) => e.classification.analysisKind === 'gitt').length;
    onStatsChange({ total: entries.length, gitt, dcr });
  }, [entries, onStatsChange]);

  useEffect(() => {
    if (!onCrossModalChange) return;
    const gittSeries = gittAnalyzedProfiles.flatMap(({ entry, sequenceProfile }, dsIdx) => {
      const baseColor = entry.loaded.displayColor ?? '#44B6C6';
      const hasBranches = sequenceProfile.branches.length > 1
        || (sequenceProfile.summary.chargePulseCount > 0 && sequenceProfile.summary.dischargePulseCount > 0);
      if (hasBranches) {
        return sequenceProfile.branches.map((branch) => {
          const pts = sequenceProfile.pulses
            .filter((pulse) => pulse.branchId === branch.branchId)
            .flatMap((pulse) => {
              if (
                !pulse.displayEligible ||
                (hideTwoPhasePlateaus && pulse.twoPhasePlateauSuspected) ||
                (hideSphericalFoExceeded && pulse.sphericalFoBoundaryExceeded === true) ||
                pulse.medianVoltageV === null ||
                pulse.dAppCm2PerS === null ||
                pulse.dAppCm2PerS <= 0
              ) {
                return [];
              }
              return [{
                pulseOrder: pulse.sourceOrder,
                medianVoltageV: pulse.medianVoltageV,
                dAppCm2PerS: pulse.dAppCm2PerS,
              }];
            });
          const branchTag = branch.polarity === 'charge' ? 'Chg' : 'DChg';
          return {
            seriesId: `${entry.loaded.id}:${branch.branchId}`,
            datasetId: entry.loaded.id,
            visibleInPulse: effectiveGittVisibleIds.has(entry.loaded.id),
            seriesLabel: `${entry.loaded.fileName} (${branchTag})`,
            color: branch.polarity === 'charge'
              ? BRANCH_CHARGE_COLORS[dsIdx % BRANCH_CHARGE_COLORS.length]
              : baseColor,
            polarity: branch.polarity,
            mobileIon: sequenceProfile.mobileIon,
            diffusivityLabel: sequenceProfile.diffusivitySymbolUi,
            electrodeRole: sequenceProfile.electrodeRole,
            metricKind: sequenceProfile.metricKind,
            modelApplicability: sequenceProfile.modelApplicability,
            interpretationScope: sequenceProfile.interpretationScope,
            cellConfiguration: sequenceProfile.cellConfiguration,
            points: pts,
          };
        }).filter((s) => s.points.length > 0);
      }

      const points = sequenceProfile.pulses.flatMap((pulse) => {
        if (
          !pulse.displayEligible ||
          (hideTwoPhasePlateaus && pulse.twoPhasePlateauSuspected) ||
          (hideSphericalFoExceeded && pulse.sphericalFoBoundaryExceeded === true) ||
          pulse.medianVoltageV === null ||
          pulse.dAppCm2PerS === null ||
          pulse.dAppCm2PerS <= 0
        ) {
          return [];
        }
        return [{
          pulseOrder: pulse.sourceOrder,
          medianVoltageV: pulse.medianVoltageV,
          dAppCm2PerS: pulse.dAppCm2PerS,
        }];
      });
      return points.length > 0
        ? [{
            seriesId: entry.loaded.id,
            datasetId: entry.loaded.id,
            visibleInPulse: effectiveGittVisibleIds.has(entry.loaded.id),
            seriesLabel: entry.loaded.fileName,
            color: baseColor,
            polarity: sequenceProfile.pulses[0]?.polarity,
            mobileIon: sequenceProfile.mobileIon,
            diffusivityLabel: sequenceProfile.diffusivitySymbolUi,
            electrodeRole: sequenceProfile.electrodeRole,
            metricKind: sequenceProfile.metricKind,
            modelApplicability: sequenceProfile.modelApplicability,
            interpretationScope: sequenceProfile.interpretationScope,
            cellConfiguration: sequenceProfile.cellConfiguration,
            points,
          }]
        : [];
    });

    const perDsCount = new Map<string, number>();
    const dcrRows = dcrModel.events.map((ev) => {
      const idx = (perDsCount.get(ev.dataset.datasetId) ?? 0) + 1;
      perDsCount.set(ev.dataset.datasetId, idx);
      const term = ev.points.find((p) => p.key === 'terminal');
      const activePt = ev.points.find((p) => p.key === dcrMetric)
        ?? term
        ?? ev.points.find((p) => p.reportedResistanceOhm !== null);
      return {
        fileName: ev.dataset.fileName,
        eventIndex: idx,
        terminalOhm: term?.reportedResistanceOhm ?? activePt?.reportedResistanceOhm ?? null,
        activeResistanceOhm: activePt?.reportedResistanceOhm ?? null,
        pulsePolarity: ev.pulsePolarity,
        socPrePulsePct: ev.socPrePulsePct ?? null,
        ocvBaselineV: ev.ocvBaselineV ?? null,
      };
    });

    onCrossModalChange({ gittSeries, dcrRows });
  }, [
    dcrMetric,
    dcrModel.events,
    effectiveGittVisibleIds,
    gittAnalyzedProfiles,
    hideSphericalFoExceeded,
    hideTwoPhasePlateaus,
    onCrossModalChange,
  ]);

  useEffect(() => {
    if (!projectBridgeRef) return undefined;
    const effectiveRecipe = attachDcrSocBasisToRecipe(
      sanitizeRecipeForPersistence(recipe),
      datasets,
      dcrSocBasisByDatasetId,
    );
    projectBridgeRef.current = {
      hasDatasets: () => datasets.length > 0,
      exportArchiveBlob: async () => {
        if (datasets.length === 0) return null;
        if (effectiveRecipe !== analysisRecipe) setAnalysisRecipe(effectiveRecipe);
        if (settings !== analysisSettings) setAnalysisSettings(settings);
        const response = await runProjectWorker({
          action: 'save',
          settings,
          datasets,
          recipe: effectiveRecipe,
        });
        if (response.action !== 'save') {
          throw new Error('project_worker_response_mismatch');
        }
        return response.blob;
      },
      resetProject: () => {
        openSeqRef.current += 1;
        const freshRecipe = createDefaultWorkbenchRecipe();
        setDatasets([]);
        setDcrSocBasisByDatasetId({});
        gittKnownIdsRef.current = new Set();
        dcrKnownIdsRef.current = new Set();
        gittAutoShownMultiRef.current = false;
        setGittVisibleIds(new Set());
        setDcrVisibleIds(new Set());
        setSelectedId(null);
        setCheckedDatasetIds(new Set());
        setPendingRemovalIds(null);
        setSettings(DEFAULT_SETTINGS);
        setAnalysisSettings(DEFAULT_SETTINGS);
        setRecipe(freshRecipe);
        setAnalysisRecipe(freshRecipe);
        setAuditOpen(false);
        setAuditFocus(null);
        setSelectedGittPulseId(null);
        setDcrMetricSelection('auto');
        setDcrXAxisMode('auto');
        setDcrYAxisMode('ohm');
        setDcrAreaOverrideInput('');
        setGittYMetricMode('d_app');
        setGittXAxisMode('voltage');
        setHideTwoPhasePlateaus(false);
        setHideSphericalFoExceeded(false);
        setPage('data');
        setNotice(null);
      },
    };
    return () => {
      projectBridgeRef.current = null;
    };
  }, [
    projectBridgeRef,
    datasets,
    dcrSocBasisByDatasetId,
    settings,
    analysisSettings,
    recipe,
    analysisRecipe,
    blockedGittDraftRecipePlans.length,
  ]);

  useEffect(() => {
    if (isBusy) return;
    const activeEpoch = projectEpochRef.current;
    if (externalProjectHandoffs && externalProjectHandoffs.length > 0) {
      const obsolete = externalProjectHandoffs.filter((h) => h.epoch !== activeEpoch);
      if (obsolete.length > 0) {
        for (const h of obsolete) onConsumeProjectHandoff?.(h.id);
        return;
      }
      const latest = externalProjectHandoffs[externalProjectHandoffs.length - 1];
      for (const h of externalProjectHandoffs) {
        if (h.id !== latest.id) onConsumeProjectHandoff?.(h.id);
      }
      void openProject([latest.file]).finally(() => {
        onConsumeProjectHandoff?.(latest.id);
      });
      return;
    }

    if (externalPulseBatches && externalPulseBatches.length > 0) {
      const first = externalPulseBatches[0];
      if (first.epoch !== activeEpoch) {
        onConsumePulseBatch?.(first.id);
        return;
      }
      void importFiles(first.files).finally(() => {
        onConsumePulseBatch?.(first.id);
      });
      return;
    }

    if (externalPulseFiles && externalPulseFiles.length > 0) {
      void importFiles(externalPulseFiles).finally(() => {
        if (onPulseFilesConsumed) onPulseFilesConsumed();
        else onExternalConsumed?.();
      });
    } else if (externalProjectFile) {
      void openProject([externalProjectFile]).finally(() => {
        if (onProjectFileConsumed) onProjectFileConsumed();
        else onExternalConsumed?.();
      });
    }
  }, [
    projectEpoch,
    externalPulseBatches,
    externalProjectHandoffs,
    externalPulseFiles,
    externalProjectFile,
    isBusy,
    onConsumePulseBatch,
    onConsumeProjectHandoff,
    onPulseFilesConsumed,
    onProjectFileConsumed,
    onExternalConsumed,
  ]);

  const exportManifest = async () => {
    if (!selectedEntry?.analysis || isBusy || selectedEntry.pending) return;
    setBusyAction('export-manifest');
    setOperationStatus(`正在生成审计 Manifest：${selectedEntry.loaded.fileName}`);
    try {
      await nextPaint();
      const release = buildReleaseExportModel({
        loaded: selectedEntry.loaded,
        analysis: selectedEntry.analysis,
        resolvedSettings: selectedEntry.resolvedSettings,
        recipePlan: selectedEntry.recipePlan,
        exportedAtIso: new Date().toISOString(),
      });
      const saved = await downloadText(
        `${selectedEntry.loaded.fileName}.manifest.json`,
        jsonWithBigInt(release.manifest),
      );
      if (saved) {
        notifyUser('已导出所选文件的审计 Manifest。', 'ok');
      }
    } catch (error) {
      notifyUser(`Manifest 导出失败：${readableError(error, 'manifest_export_failed')}`, 'err');
    } finally {
      setBusyAction(null);
    }
  };

  const exportSelectedCsv = async () => {
    if (!selectedEntry?.analysis || isBusy || selectedEntry.pending) return;
    setBusyAction('export-csv');
    setOperationStatus(`正在生成 CSV：${selectedEntry.loaded.fileName}`);
    try {
      await nextPaint();
      const release = buildReleaseExportModel({
        loaded: selectedEntry.loaded,
        analysis: selectedEntry.analysis,
        resolvedSettings: selectedEntry.resolvedSettings,
        recipePlan: selectedEntry.recipePlan,
        exportedAtIso: new Date().toISOString(),
      });
      const rows = release.auditRows;
      if (rows.length === 0) throw new Error('no_exportable_results');
      const csv = serializeAuditRowsToCsv(rows);
      const saved = await downloadText(
        `${selectedEntry.loaded.fileName}.audit.csv`,
        `\ufeff${csv}`,
        'text/csv;charset=utf-8',
      );
      if (saved) {
        notifyUser(`已导出 ${rows.length} 行原始审计结果。`, 'ok');
      }
    } catch (error) {
      notifyUser(`CSV 导出失败：${readableError(error, 'csv_export_failed')}`, 'err');
    } finally {
      setBusyAction(null);
    }
  };

  const buildReportData = (
    scope: 'dcr' | 'gitt' | 'project' = 'project',
  ): Omit<ReportSheetInputV1, 'scope'> & { projectOverview: ReportRowV1[] } => {
    const resolved = resolveExportDatasetIdsV1({
      scope,
      exportSelectionMode,
      gittAvailableIds,
      gittVisibleIds: effectiveGittVisibleIds,
      dcrAvailableIds,
      dcrVisibleIds: effectiveDcrVisibleIds,
    });
    const selectedDcrEntries = analyzedDcrEntries.filter((entry) => resolved.dcrIds.has(entry.loaded.id));
    const selectedGittProfiles = gittAnalyzedProfiles.filter(({ entry }) => resolved.gittIds.has(entry.loaded.id));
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
      activeMassMg: entry.analysis?.activeMassProvenance?.activeMassG === null ||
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
      exportedAnalyzedEntries.map((entry) => [entry.loaded.id, buildReleaseExportModel({
        loaded: entry.loaded,
        analysis: entry.analysis as NonNullable<typeof entry.analysis>,
        resolvedSettings: entry.resolvedSettings,
        recipePlan: entry.recipePlan,
        exportedAtIso: new Date().toISOString(),
      })]),
    );
    const dcrResults = selectedDcrEntries
      .flatMap((entry) => (releaseByEntry.get(entry.loaded.id)?.auditRows ?? []).map((row) => ({
        fileName: entry.loaded.fileName,
        ...row,
      })));
    const dcrPlotRows = buildDirectDcrPlotRowsV1(
      selectedDcrEntries
        .map((entry) => ({
          sourceId: entry.loaded.id,
          fileName: entry.loaded.fileName,
          canonicalRows: entry.loaded.canonical.rows,
          events: dcrModel.events.filter((event) => event.dataset.datasetId === entry.loaded.id),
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
    const gittSummary = selectedGittProfiles.flatMap<ReportRowV1>(({ entry, sequenceProfile, cfxLit }) => {
      const resultByPulseId = new Map((entry.analysis?.gittResults ?? []).map((result) => [result.pulseId, result]));
      if (cfxLit !== null) {
        const program = cfxLit.programExecution;
        const profile = cfxLit.comparativeProfile;
        const programEventByPulseId = new Map(program.allEvents.map((event) => [event.sourcePulseId, event]));
        const universalByPulseId = new Map(sequenceProfile.pulses.map((p) => [p.pulseId, p]));
        return profile.pulses.map((pulse) => {
          const programEvent = programEventByPulseId.get(pulse.sourcePulseId) ?? null;
          const result = resultByPulseId.get(pulse.sourcePulseId) ?? null;
          const uPulse = universalByPulseId.get(pulse.sourcePulseId) ?? null;
          const regressionWindow = (windowId: string) =>
            (result?.regressionWindows ?? []).find((window) => window.windowId === windowId) ?? null;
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
            'CFx 10 s actual window / s': cfx10sWindow === null || cfx10sWindow.actualStartS === null || cfx10sWindow.actualEndS === null
              ? null
              : `${cfx10sWindow.actualStartS}–${cfx10sWindow.actualEndS}`,
            'CFx 10 s sampling coverage': cfx10sWindow?.samplingCoverage ?? null,
            'CFx 10 s linearity': cfx10sWindow?.linearityClass ?? null,
            'Window stability / decade': result?.windowStabilityDecades ?? null,
            'Endpoint–slope divergence / decade': result?.methodDivergenceDecades ?? null,
            'Absolute Endpoint–slope divergence / decade': result?.absMethodDivergenceDecades ?? null,
            'Endpoint start temporal resolution / s': result?.endpointStartTemporalResolutionS ?? null,
            'Initial observed voltage drop / V': result?.initialObservedDropV ?? null,
            'CFx 4–25 s D_app / cm²·s^-1': cfx425Window?.metricValueCm2PerS ?? null,
            'CFx 4–25 s slope / V·s^-1/2': cfx425Window?.slopeVPerSqrtS ?? null,
            'CFx 4–25 s R²': cfx425Window?.rSquared ?? null,
            'CFx 4–25 s n': cfx425Window?.uniqueTimePointCount ?? null,
            'CFx 4–25 s actual window / s': cfx425Window === null || cfx425Window.actualStartS === null || cfx425Window.actualEndS === null
              ? null
              : `${cfx425Window.actualStartS}–${cfx425Window.actualEndS}`,
            'CFx 4–25 s status': cfx425Window?.status ?? null,
            'CFx 1–64 s D_app / cm²·s^-1': cfx164Window?.metricValueCm2PerS ?? null,
            'CFx 1–64 s slope / V·s^-1/2': cfx164Window?.slopeVPerSqrtS ?? null,
            'CFx 1–64 s R²': cfx164Window?.rSquared ?? null,
            'CFx 1–64 s n': cfx164Window?.uniqueTimePointCount ?? null,
            'CFx 1–64 s actual window / s': cfx164Window === null || cfx164Window.actualStartS === null || cfx164Window.actualEndS === null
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
            'Legacy first-positive Endpoint D_app / cm²·s^-1': result?.legacyFirstPositiveEndpointMetricValueCm2PerS ?? null,
            'Endpoint D ratio new/legacy': result?.endpointDRatioVsLegacy ?? null,
            'Fit slope / V·s^-1/2': result?.fitDiagnostics.slopeVPerSqrtS ?? null,
            'Fit intercept / V': result?.fitDiagnostics.interceptV ?? null,
            'Fit R²': result?.fitDiagnostics.rSquared ?? null,
            'Pulse-end polarization / V': pulse.polarization.absolutePulseEndPolarizationV,
            'Rest-end shift / V': pulse.polarization.restEndPotentialShiftV,
            'Pulse capacity fraction': pulse.polarization.pulseCapacityFraction,
            'Equivalent specific current / mA·g^-1': pulse.polarization.equivalentSpecificCurrentMahPerG,
            protocolCutoffState: programEvent?.isPostProtocolCutoff
              ? 'post_protocol_cutoff'
              : programEvent?.termination === 'stop_voltage_terminated'
                ? 'first_protocol_cutoff_event'
                : 'before_first_protocol_cutoff',
            genericCalculationState: pulse.sourceGenericState.calculationState,
            genericQcStatus: pulse.sourceGenericState.qcStatus,
            genericQcCodes: pulse.sourceGenericState.qcCodes.join(' | '),
            primaryEndpointQcStatus: pulse.sourceGenericState.primaryEndpointQcStatus,
            primaryEndpointQcReasons: JSON.stringify(pulse.sourceGenericState.primaryEndpointQcReasons),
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
    });
    const gittSummaryByFile = selectedGittProfiles.map<ReportRowV1>(({ entry, sequenceProfile, cfxLit }) => {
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
          genericSmallPerturbationExceededCount: profile.summary.genericSmallPerturbationExceededCount,
          primaryComparisonIncludedCount: profile.summary.primaryComparisonIncludedCount,
          primaryComparisonIncludedWithWarningsCount: profile.summary.primaryComparisonIncludedWithWarningsCount,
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
    });
    const plotBundles = selectedGittProfiles.map(({ entry, sequenceProfile, cfxLit }) => {
      const results = entry.analysis?.gittResults ?? [];
      const resultById = new Map(results.map((result) => [result.pulseId, result]));
      const diagnosticPulseId = diagnosticPulseIdForUniversal(
        sequenceProfile,
        cfxLit,
        entry.loaded.id === selectedEntry?.loaded.id ? selectedGittPulseId : null,
      );
      const eligibleMedianPulseIds = new Set(
        sequenceProfile.pulses.flatMap((pulse) => {
          const result = resultById.get(pulse.pulseId);
          const baseEligible = gittYMetricMode === 'd_app'
            ? pulse.displayEligible
            : pulse.overpotentialEligible;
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
            result !== undefined &&
            !isWhVoltageMetricPointEligible(result)
          ) {
            return [];
          }
          return [pulse.pulseId];
        }),
      );
      const retainedRows = cfxLit !== null && sequenceProfile.isCfxComparative
        ? rowsThroughCfxMedianVoltageFloor(
            entry.loaded.canonical.rows,
            cfxLit.programExecution,
            cfxLit.comparativeProfile,
          )
        : entry.loaded.canonical.rows;
      const pulseOrderById = new Map<string, number>(
        sequenceProfile.pulses.map((pulse) => [pulse.pulseId, pulse.sourceOrder]),
      );
      const fullBundle = buildGittPlotExportBundleV1(
        retainedRows,
        results,
        pulseOrderById,
      );
      return {
        sourceId: entry.loaded.id,
        fileName: entry.loaded.fileName,
        mobileIon: sequenceProfile.mobileIon,
        sequenceProfile,
        // The literature E–t and τ¹ᐟ²–V panels describe one diagnostic pulse.
        // Keep the full trace and all D–V points, but do not concatenate every
        // pulse into one curve that resets its x-axis repeatedly.
        bundle: {
          ...fullBundle,
          pulseResponseRows: diagnosticPulseId === null
            ? []
            : fullBundle.pulseResponseRows.filter((row) => row.pulseId === diagnosticPulseId),
          tauVoltageRows: diagnosticPulseId === null
            ? []
            : fullBundle.tauVoltageRows.filter((row) => row.pulseId === diagnosticPulseId),
        },
        eligibleMedianPulseIds,
      };
    });
    const directGittPlotRows = buildDirectGittPlotRowsV1(plotBundles, {
      xAxisMode: gittXAxisMode,
      yMetricMode: gittYMetricMode,
      includeTwoPhasePoints: !hideTwoPhasePlateaus,
      includeSphericalFoExceededPoints: !hideSphericalFoExceeded,
    });
    const gittTimeVoltage = directGittPlotRows.timeVoltage;
    const gittPulseResponse = directGittPlotRows.pulseResponse;
    const gittTauVoltage = directGittPlotRows.tauVoltage;
    const gittMedianDli = directGittPlotRows.medianDli;
    const gittMedianDliCommon = directGittPlotRows.medianDliCommon;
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
    const dcrSheetColumns = dcrYAxisMode === 'asr_ohm_cm2'
      ? ['Time / min', 'ASR / Ω·cm²']
      : undefined;
    const cfxProfile = exportedAnalyzedEntries
      .filter((entry) => entry.analysis?.cfxLiterature1200s !== null && entry.analysis?.cfxLiterature1200s !== undefined)
      .flatMap((entry) => (releaseByEntry.get(entry.loaded.id)?.cfxProfileRows ?? []).map((row) => ({
        fileName: entry.loaded.fileName,
        ...row,
      })));
    const manifest = exportedAnalyzedEntries.flatMap((entry) => (releaseByEntry.get(entry.loaded.id)?.manifestRows ?? []).map((row) => ({
      fileName: entry.loaded.fileName,
      key: row.key,
      value: row.value,
    })));
    return {
      projectOverview,
      dcrResults,
      dcrTimeVoltage: dcrPlotRows.timeVoltage,
      dcrTimeDcr: dcrPlotRows.timeDcr,
      gittSummary: [...gittSummaryByFile, ...gittSummary],
      gittTimeVoltage,
      gittPulseResponse,
      gittTauVoltage,
      gittMedianDli,
      gittMedianDliCommon,
      cfxProfile,
      manifest,
      gittDiffusivitySheetColumns,
      dcrSheetColumns,
    };
  };

  const exportSelectedXlsx = async () => {
    if (!selectedEntry?.analysis || isBusy || selectedEntry.pending) return;
    const startedEpoch = projectEpochRef.current;
    const startedOpenSeq = openSeqRef.current;
    const canCommit = () =>
      projectEpochRef.current === startedEpoch && openSeqRef.current === startedOpenSeq;
    setBusyAction('export-xlsx');
    setOperationStatus(`正在生成 XLSX：${selectedEntry.loaded.fileName}`);
    let exportStage = 'prepare';
    try {
      await nextPaint();
      exportStage = 'build_report_data';
      const release = buildReleaseExportModel({
        loaded: selectedEntry.loaded,
        analysis: selectedEntry.analysis,
        resolvedSettings: selectedEntry.resolvedSettings,
        recipePlan: selectedEntry.recipePlan,
        exportedAtIso: new Date().toISOString(),
      });
      const rows = release.auditRows;
      if (rows.length === 0) throw new Error('no_exportable_results');
      const selectedSeq = selectedEntry.analysis.gittSequenceProfile ?? null;
      const selectedCfxLit = selectedEntry.analysis.cfxLiterature1200s ?? null;
      const selectedPulseOrderById = new Map<string, number>(
        selectedSeq
          ? selectedSeq.pulses.map((pulse) => [pulse.pulseId, pulse.sourceOrder])
          : (selectedCfxLit?.comparativeProfile.pulses ?? []).map(
              (pulse) => [pulse.sourcePulseId, pulse.sourceOrder],
            ),
      );
      const retainedSelectedRows = selectedCfxLit !== null && (selectedSeq?.isCfxComparative ?? true)
        ? rowsThroughCfxMedianVoltageFloor(
            selectedEntry.loaded.canonical.rows,
            selectedCfxLit.programExecution,
            selectedCfxLit.comparativeProfile,
          )
        : selectedEntry.loaded.canonical.rows;
      const fullPlotBundle = selectedEntry.classification.analysisKind === 'gitt'
        ? buildGittPlotExportBundleV1(
          retainedSelectedRows,
          selectedEntry.analysis.gittResults,
          selectedPulseOrderById,
        )
        : null;
      const diagnosticPulseId = selectedSeq
        ? diagnosticPulseIdForUniversal(selectedSeq, selectedCfxLit, selectedGittPulseId)
        : diagnosticPulseIdForProfile(selectedCfxLit?.comparativeProfile, selectedGittPulseId);
      const plotBundle = fullPlotBundle === null
        ? null
        : {
          ...fullPlotBundle,
          pulseResponseRows: diagnosticPulseId === null
            ? []
            : fullPlotBundle.pulseResponseRows.filter((row) => row.pulseId === diagnosticPulseId),
          tauVoltageRows: diagnosticPulseId === null
            ? []
            : fullPlotBundle.tauVoltageRows.filter((row) => row.pulseId === diagnosticPulseId),
        };
      const selectedResultById = new Map(selectedEntry.analysis.gittResults.map((r) => [r.pulseId, r]));
      const selectedEligibleIds = selectedSeq
        ? new Set(
          selectedSeq.pulses.flatMap((pulse) => {
            const res = selectedResultById.get(pulse.pulseId);
            const baseEligible = gittYMetricMode === 'd_app'
              ? pulse.displayEligible
              : pulse.overpotentialEligible;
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
              selectedCfxLit !== null &&
              selectedSeq.isCfxComparative &&
              res !== undefined &&
              !isWhVoltageMetricPointEligible(res)
            ) {
              return [];
            }
            return [pulse.pulseId];
          }),
        )
        : new Set(
          selectedEntry.analysis.gittResults
            .filter((result) => isWhVoltageMetricPointEligible(result))
            .map((result) => result.pulseId),
        );
      const selectedGittPlotRows = plotBundle === null
        ? null
        : buildDirectGittPlotRowsV1(
          [{
            sourceId: selectedEntry.loaded.id,
            fileName: selectedEntry.loaded.fileName,
            bundle: plotBundle,
            eligibleMedianPulseIds: selectedEligibleIds,
            mobileIon: selectedSeq?.mobileIon,
            sequenceProfile: selectedSeq,
          }],
          {
            xAxisMode: gittXAxisMode,
            yMetricMode: gittYMetricMode,
            includeTwoPhasePoints: !hideTwoPhasePlateaus,
            includeSphericalFoExceededPoints: !hideSphericalFoExceeded,
          },
        );
      const selectedGittTimeVoltage = selectedGittPlotRows?.timeVoltage ?? [];
      const selectedGittPulseResponse = selectedGittPlotRows?.pulseResponse ?? [];
      const selectedGittTauVoltage = selectedGittPlotRows?.tauVoltage ?? [];
      const selectedGittMedianDli = selectedGittPlotRows?.medianDli ?? [];
      const selectedGittMedianDliCommon = selectedGittPlotRows?.medianDliCommon ?? [];
      const selectedXFallback = gittXAxisMode === 'specific_capacity'
        ? 'Specific capacity / mAh·g^-1'
        : gittXAxisMode === 'soc'
          ? 'SOC / %'
          : gittXAxisMode === 'progress'
            ? 'Half-cycle progress / %'
            : 'Median voltage / V';
      const selectedYFallback = gittYMetricMode === 'overpotential'
        ? 'Polarization overpotential η / mV'
        : gittYMetricMode === 'apparent_r'
          ? 'Apparent pulse R / Ω'
          : `${selectedSeq?.diffusivitySymbolPlain ?? 'D_Li'} / cm²·s^-1`;
      exportStage = 'build_xlsx';
      const { createXlsxWorkbook } = await import('../app/xlsx');
      const blob = await createXlsxWorkbook(plotBundle === null
        ? [
          { name: 'Calculation results', columns: Object.keys(rows[0]), rows },
          { name: 'Manifest', columns: ['key', 'value'], rows: release.manifestRows },
          ...(release.cfxProfileRows.length > 0
            ? [{ name: 'CFx1200 profile', columns: Object.keys(release.cfxProfileRows[0]), rows: release.cfxProfileRows }]
            : []),
        ]
        : [
          { name: 'GITT 时间-电压', columns: Object.keys(selectedGittTimeVoltage[0] ?? { 'Time / min': 0, 'Voltage / V': 0 }), rows: selectedGittTimeVoltage },
          { name: 'GITT 静置-脉冲-静置', columns: Object.keys(selectedGittPulseResponse[0] ?? { 'Time / min': 0, 'Voltage / V': 0 }), rows: selectedGittPulseResponse },
          { name: 'GITT τ-电压', columns: Object.keys(selectedGittTauVoltage[0] ?? { 'τ¹ᐟ² / s¹ᐟ²': 0, 'Voltage / V': 0 }), rows: selectedGittTauVoltage },
          { name: 'Full_Eligible_Data', columns: Object.keys(selectedGittMedianDli[0] ?? { [selectedXFallback]: 0, [selectedYFallback]: 0 }), rows: selectedGittMedianDli },
          { name: 'Common_Voltage_Range', columns: Object.keys(selectedGittMedianDliCommon[0] ?? { [selectedXFallback]: 0, [selectedYFallback]: 0 }), rows: selectedGittMedianDliCommon },
        ]);
      exportStage = 'save_file';
      const saved = await downloadBlob(`${selectedEntry.loaded.fileName}.analysis.xlsx`, blob, canCommit);
      if (saved && canCommit()) {
        notifyUser(
          plotBundle === null
            ? `已导出 ${rows.length} 行计算结果和 Manifest。`
            : '已导出 GITT 作图数据：时间–电压、静置–脉冲–静置、τ¹ᐟ²–电压、完整合格数据和共同区间范围。',
          'ok',
        );
      }
    } catch (error) {
      if (canCommit()) {
        notifyUser(`XLSX 导出失败（${exportStage}）：${readableError(error, 'xlsx_export_failed')}`, 'err');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const exportScopedWorkbook = async (scope: 'dcr' | 'gitt') => {
    if (isBusy || analysisPending || settingsPending || entries.length === 0) return;
    const resolved = resolveExportDatasetIdsV1({
      scope,
      exportSelectionMode,
      gittAvailableIds,
      gittVisibleIds: effectiveGittVisibleIds,
      dcrAvailableIds,
      dcrVisibleIds: effectiveDcrVisibleIds,
    });
    if ((scope === 'dcr' ? resolved.dcrSelectedCount : resolved.gittSelectedCount) === 0) {
      notifyUser('请至少勾选 1 条要导出的曲线。', 'warn');
      return;
    }
    if (scope === 'gitt' && isGittExportScopePending(resolved.gittIds)) {
      notifyUser('所选导出 GITT 曲线尚有未确认或待重算参数，请确认后再导出。', 'warn');
      return;
    }
    const startedEpoch = projectEpochRef.current;
    const startedOpenSeq = openSeqRef.current;
    const canCommit = () =>
      projectEpochRef.current === startedEpoch && openSeqRef.current === startedOpenSeq;
    setBusyAction(scope === 'dcr' ? 'export-dcr' : 'export-gitt');
    setOperationStatus(`正在生成 ${scope === 'dcr' ? 'DCR' : 'GITT'} XLSX…`);
    let exportStage = 'prepare';
    try {
      await nextPaint();
      if (!canCommit()) return;
      exportStage = 'build_report_data';
      const data = buildReportData(scope);
      exportStage = 'build_xlsx';
      const { createXlsxWorkbook } = await import('../app/xlsx');
      if (!canCommit()) return;
      const blob = await createXlsxWorkbook(buildReportSheets({
        ...data,
        scope,
      }));
      exportStage = 'save_file';
      const saved = await downloadBlob(`pulselab-${scope}-${new Date().toISOString().slice(0, 10)}.xlsx`, blob, canCommit);
      if (saved && canCommit()) {
        notifyUser(`已单独导出 ${scope === 'dcr' ? 'DCR' : 'GITT'} 结果和可直接作图数据。`, 'ok');
      }
    } catch (error) {
      if (canCommit()) {
        notifyUser(`${scope === 'dcr' ? 'DCR' : 'GITT'} 导出失败（${exportStage}）：${readableError(error, 'scoped_export_failed')}`, 'err');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const exportProjectWorkbook = async () => {
    if (isBusy || analysisPending || settingsPending || entries.length === 0) return;
    const resolved = resolveExportDatasetIdsV1({
      scope: 'project',
      exportSelectionMode,
      gittAvailableIds,
      gittVisibleIds: effectiveGittVisibleIds,
      dcrAvailableIds,
      dcrVisibleIds: effectiveDcrVisibleIds,
    });
    if (exportSelectionMode === 'selected_curves' && resolved.totalSelectedCount === 0) {
      notifyUser('请至少勾选 1 条要导出的曲线。', 'warn');
      return;
    }
    if (isGittExportScopePending(resolved.gittIds)) {
      notifyUser('所选导出范围内存在未确认或待重算的 GITT 曲线，请先完成确认。', 'warn');
      return;
    }
    const startedEpoch = projectEpochRef.current;
    const startedOpenSeq = openSeqRef.current;
    const canCommit = () =>
      projectEpochRef.current === startedEpoch && openSeqRef.current === startedOpenSeq;
    setBusyAction('export-project');
    setOperationStatus('正在生成项目汇总 XLSX…');
    let exportStage = 'prepare';
    try {
      await nextPaint();
      if (!canCommit()) return;
      exportStage = 'build_report_data';
      const { createXlsxWorkbook } = await import('../app/xlsx');
      if (!canCommit()) return;
      const data = buildReportData('project');
      exportStage = 'build_xlsx';
      const blob = await createXlsxWorkbook(buildReportSheets({ ...data, scope: 'project' }));
      exportStage = 'save_file';
      const saved = await downloadBlob(`pulselab-gitt-dcr-report-${new Date().toISOString().slice(0, 10)}.xlsx`, blob, canCommit);
      if (saved && canCommit()) {
        notifyUser('已导出项目 XLSX：DCR、GITT 和各组可直接作图数据已分 Sheet 保存。', 'ok');
      }
    } catch (error) {
      if (canCommit()) {
        notifyUser(`项目报告导出失败（${exportStage}）：${readableError(error, 'project_export_failed')}`, 'err');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const exportPulseOrigin = async (scope: PulseOriginScopeV1) => {
    if (isBusy || analysisPending || settingsPending || entries.length === 0) return;
    const resolved = resolveExportDatasetIdsV1({
      scope,
      exportSelectionMode,
      gittAvailableIds,
      gittVisibleIds: effectiveGittVisibleIds,
      dcrAvailableIds,
      dcrVisibleIds: effectiveDcrVisibleIds,
    });
    const selectedScopeCount = scope === 'dcr'
      ? resolved.dcrSelectedCount
      : scope === 'gitt'
        ? resolved.gittSelectedCount
        : resolved.totalSelectedCount;
    if (selectedScopeCount === 0) {
      notifyUser('请至少勾选 1 条要导出的曲线。', 'warn');
      return;
    }
    if (scope !== 'dcr' && isGittExportScopePending(resolved.gittIds)) {
      notifyUser('所选导出范围内存在未确认或待重算的 GITT 曲线，请先完成确认。', 'warn');
      return;
    }
    const startedEpoch = projectEpochRef.current;
    const startedOpenSeq = openSeqRef.current;
    const canCommit = () =>
      projectEpochRef.current === startedEpoch && openSeqRef.current === startedOpenSeq;
    const actionKey: BusyAction = scope === 'dcr'
      ? 'export-origin-dcr'
      : scope === 'gitt'
        ? 'export-origin-gitt'
        : 'export-origin-project';
    const scopeLabel = scope === 'dcr' ? 'DCR' : scope === 'gitt' ? 'GITT' : 'GITT + DCR';
    setBusyAction(actionKey);
    setOperationStatus(`正在调用本机 OriginPro 生成 ${scopeLabel} 工程 (.opju)…`);
    try {
      await nextPaint();
      if (!canCommit()) return;
      const dcrSources = analyzedDcrEntries
        .filter((entry) => resolved.dcrIds.has(entry.loaded.id))
        .map((entry) => ({
          sourceId: entry.loaded.id,
          fileName: entry.loaded.fileName,
          canonicalRows: entry.loaded.canonical.rows,
          events: dcrModel.events.filter((event) => event.dataset.datasetId === entry.loaded.id),
          electrodeAreaCm2: resolveConfirmedDcrAreaCm2(entry.loaded.canonical.sourceFileHash),
          dcrMetricKey: dcrMetric,
        }));
      const gittSources = gittAnalyzedProfiles
        .filter(({ entry }) => resolved.gittIds.has(entry.loaded.id))
        .map(({ entry, sequenceProfile, cfxLit }) => {
        const results = entry.analysis?.gittResults ?? [];
        const resultById = new Map(results.map((result) => [result.pulseId, result]));
        const diagnosticPulseId = diagnosticPulseIdForUniversal(
          sequenceProfile,
          cfxLit,
          entry.loaded.id === selectedEntry?.loaded.id ? selectedGittPulseId : null,
        );
        const eligibleMedianPulseIds = new Set(
          sequenceProfile.pulses.flatMap((pulse) => {
            const res = resultById.get(pulse.pulseId);
            const baseEligible = gittYMetricMode === 'd_app'
              ? pulse.displayEligible
              : pulse.overpotentialEligible;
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
        const pulseOrderById = new Map<string, number>(
          sequenceProfile.pulses.map((pulse) => [pulse.pulseId, pulse.sourceOrder]),
        );
        const retainedRows = cfxLit !== null && sequenceProfile.isCfxComparative
          ? rowsThroughCfxMedianVoltageFloor(
              entry.loaded.canonical.rows,
              cfxLit.programExecution,
              cfxLit.comparativeProfile,
            )
          : entry.loaded.canonical.rows;
        const fullBundle = buildGittPlotExportBundleV1(
          retainedRows,
          results,
          pulseOrderById,
        );
        const diagnosticResult = diagnosticPulseId === null
          ? null
          : results.find((result) => result.pulseId === diagnosticPulseId) ?? null;
        const diagnosticBundle = diagnosticResult === null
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
      });

      const payload = buildPulseOriginExportPayloadV1({
        scope,
        stylePreset: originStylePreset,
        reverseDliY: gittYMetricMode === 'd_app' ? gittVoltageMetricReverseY : false,
        dcrTrimInitialRest,
        gittXAxisMode,
        gittYMetricMode,
        includeTwoPhasePoints: !hideTwoPhasePlateaus,
        includeSphericalFoExceededPoints: !hideSphericalFoExceeded,
        dcrXAxisMode,
        dcrMetricKey: dcrMetric,
        dcrYAxisMode,
        gittSources,
        dcrSources,
      });

      if (payload.gitt_samples.length === 0 && payload.dcr_samples.length === 0) {
        throw new Error(`没有可导出的 ${scopeLabel} 数据集。`);
      }

      const stem = `ElectrochemMaster_${scope === 'project' ? 'GITT_DCR' : scope.toUpperCase()}_Origin_${new Date().toISOString().slice(0, 10)}`;
      const saved = await exportPulseOriginOpju(payload, stem, canCommit);
      if (saved && canCommit()) {
        notifyUser(`已生成 ${scopeLabel} Origin 工程 (.opju)：${saved}`, 'ok');
      }
    } catch (error) {
      if (canCommit()) {
        notifyUser(`${scopeLabel} Origin (.opju) 导出失败：${readableError(error, 'origin_export_failed')}`, 'err');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const renderDataPage = () => {
    if (entries.length === 0) {
      return (
        <EmptyState
          title="导入测试数据，开始分析"
          detail="支持 Neware NDAX、LAND CEX（含 1–7 档电流）、BioLogic EC-Lab .mpt 及标准化 CSV / TXT / TSV / XLSX 脉冲表。"
          action={(
            <button className="product-button product-button--primary" onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
              <FilePlus2 aria-hidden="true" />导入脉冲数据
            </button>
          )}
        />
      );
    }
    const dcrCount = entries.filter((entry) => entry.classification.analysisKind === 'dcr').length;
    const gittCount = entries.filter((entry) => entry.classification.analysisKind === 'gitt').length;
    const gittPlanByDatasetId = new Map(
      gittDraftRecipePlans.map(({ entry: fileEntry, plan: filePlan }) => [fileEntry.loaded.id, filePlan]),
    );
    const activeFocusedId = selectedGittDraftRecipePlan?.entry.loaded.id ?? selectedEntry?.loaded.id ?? null;

    return (
      <>
        <section className="product-page-header product-page-header--compact">
          <div>
            <h2>实验参数与项目数据</h2>
            <div className="product-data-inline-stats" aria-label="项目数据摘要">
              <span><strong>{entries.length}</strong> 个文件</span>
              <span><strong>{gittCount}</strong> GITT</span>
              <span><strong>{dcrCount}</strong> DCR / HPPC</span>
              <span>{projectAnalysisSummary.label} · <strong>{projectAnalysisSummary.value}</strong></span>
            </div>
          </div>
          <div className="product-section-heading__actions">
            <button type="button" className="product-button product-button--primary" onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
              <FilePlus2 aria-hidden="true" />继续导入
            </button>
          </div>
        </section>

        <section className="product-data-config-bar" aria-label="实验体系、构型与协议设置">
          {renderGlobalRecipeConfigBar()}
        </section>

        <div className="product-data-workspace">
          <div className="product-data-workspace__params">
            {renderGittRecipeSetup({
              hideGlobalConfigBar: true,
              hideBatchMassGrid: true,
              focusedLayout: true,
            })}
          </div>

          <aside className="product-data-workspace__files" aria-label="数据文件列表">
            <div className="product-data-files__header">
              <div>
                <h3>数据文件</h3>
                <span className="product-nav-count">{entries.length}</span>
              </div>
              <div className="product-data-files__batch">
                <label className="product-file-selection product-file-selection--compact">
                  <input
                    type="checkbox"
                    aria-label="选择全部文件"
                    disabled={isBusy}
                    checked={datasets.length > 0 && checkedDatasetIds.size === datasets.length}
                    onChange={(event) => setCheckedDatasetIds(
                      event.target.checked ? new Set(datasets.map((dataset) => dataset.id)) : new Set(),
                    )}
                  />
                  <span>全选</span>
                </label>
                <div className="product-data-files__batch-actions">
                  <button
                    type="button"
                    className="product-button product-button--secondary product-button--xs"
                    disabled={isBusy || checkedDatasetIds.size === 0}
                    onClick={() => removeDatasets(checkedDatasetIds)}
                  >
                    移除 ({checkedDatasetIds.size})
                  </button>
                  <button
                    type="button"
                    className="product-button product-button--secondary product-button--xs"
                    disabled={isBusy || datasets.length === 0}
                    onClick={() => removeDatasets(new Set(datasets.map((dataset) => dataset.id)))}
                  >
                    清空
                  </button>
                </div>
              </div>
            </div>

            <div className="product-dataset-list product-dataset-list--compact">
              {entries.map((entry) => {
                const status = resultStatus(entry);
                const isSelected = entry.loaded.id === activeFocusedId;
                const kindLabel = entry.classification.analysisKind === 'dcr'
                  ? (entry.classification.dcrProtocolKind === 'hppc_bidirectional'
                      ? 'HPPC'
                      : entry.classification.dcrProtocolKind === 'single_pulse'
                        ? 'DCIR'
                        : 'DCR')
                  : entry.classification.analysisKind === 'gitt'
                    ? 'GITT'
                    : '未识别';
                const filePlan = gittPlanByDatasetId.get(entry.loaded.id) ?? null;
                const fileSelection = filePlan
                  ? recipe.datasetSelectionsBySourceFileHash[filePlan.sourceFileHash] ?? null
                  : null;
                const fileMassMg = filePlan
                  ? (fileSelection?.activeMassOverrideMg
                    ?? (filePlan.resolved.activeMassG === null ? null : filePlan.resolved.activeMassG * 1000))
                  : null;
                const fileMaterialId = filePlan?.resolved.material?.profileId ?? null;
                const fileMaterialShort = fileMaterialId
                  ? (getMaterialProfileById(fileMaterialId)?.shortLabel ?? fileMaterialId)
                  : null;
                const secondaryMeta = filePlan
                  ? `${fileMaterialShort ?? '待确认材料'} · ${fileMassMg !== null ? `${formatNumber(fileMassMg, 4)} mg` : '质量待确认'}`
                  : `${formatBytes(entry.loaded.fileSize)} · ${status.label}`;

                return (
                  <article className={`product-dataset-row product-dataset-row--compact ${isSelected ? 'is-selected' : ''}`} key={entry.loaded.id}>
                    <input
                      type="checkbox"
                      aria-label={`选择文件 ${entry.loaded.fileName}`}
                      disabled={isBusy}
                      checked={checkedDatasetIds.has(entry.loaded.id)}
                      onChange={(event) => setCheckedDatasetIds((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(entry.loaded.id); else next.delete(entry.loaded.id);
                        return next;
                      })}
                    />
                    <button
                      type="button"
                      className="product-dataset-row__select"
                      onClick={() => selectEntry(entry, false)}
                      disabled={isBusy}
                      title={`${entry.loaded.fileName}（点击在左侧微调参数）`}
                    >
                      <span className="product-dataset-row__dot" style={{ backgroundColor: entry.loaded.displayColor }} aria-hidden="true" />
                      <span className="product-dataset-row__copy">
                        <strong title={entry.loaded.fileName}>{entry.loaded.fileName}</strong>
                        <small className={filePlan && !fileMaterialShort ? 'is-pending-material' : undefined}>
                          {kindLabel} · {secondaryMeta}
                        </small>
                      </span>
                    </button>
                    <div className="product-dataset-row__actions">
                      <button
                        type="button"
                        className="product-icon-button product-icon-button--compact"
                        onClick={() => selectEntry(entry, true)}
                        aria-label={`查看 ${entry.loaded.fileName} 详情与审计`}
                        title="查看详情与审计"
                        disabled={isBusy}
                      >
                        <FileSearch aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="product-icon-button product-icon-button--compact product-icon-button--danger"
                        onClick={() => removeDatasets(new Set([entry.loaded.id]))}
                        aria-label={`移除 ${entry.loaded.fileName}`}
                        title="移除文件"
                        disabled={isBusy}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </aside>
        </div>
      </>
    );
  };

  const renderDcrPage = () => {
    const dcrEntries = entries.filter((entry) => entry.classification.analysisKind === 'dcr');
    if (dcrEntries.length === 0) {
      return (
        <EmptyState
          title="还没有识别到 DCR 文件"
          detail="导入包含小电流放电 → 静置 → 大电流放电的 Neware NDAX 或 LAND CEX 后，这里按论文公式汇总两电流终止点 DCR。"
          action={(
            <button className="product-button product-button--primary" onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
              <FilePlus2 aria-hidden="true" />导入数据文件
            </button>
          )}
        />
      );
    }
    if (dcrInputs.length === 0) {
      const dcrPending = dcrEntries.some((entry) => entry.pending);
      const failedDcr = dcrEntries.filter((entry) => entry.error !== null);
      if (!dcrPending && failedDcr.length > 0) {
        return (
          <section className="product-callout product-callout--danger">
            <AlertTriangle aria-hidden="true" />
            <div style={{ flex: 1 }}>
              <strong>DCR 批次计算失败</strong>
              <p>{failedDcr[0].loaded.fileName}: {failedDcr[0].error}</p>
            </div>
            <button
              type="button"
              className="product-button product-button--secondary"
              onClick={() => retryKeys(failedDcr.map((entry) => entry.cacheKey))}
            >
              <RotateCcw aria-hidden="true" />
              重试计算
            </button>
          </section>
        );
      }
      return <section className="product-loading"><LoaderCircle className="spinner" aria-hidden="true" /><div><strong>正在分析 DCR 批次</strong><p>完成后会生成可筛选的脉冲趋势，而不是逐文件表格。</p></div></section>;
    }
    const visibleScopeEvents = dcrModel.events.filter((event) => (
      dcrShowAllFiles
        ? effectiveDcrVisibleIds.has(event.dataset.datasetId)
        : event.dataset.datasetId === selectedDcrEntry?.loaded.id
    ));
    const pointCounts = visibleScopeEvents.reduce(
      (accumulator, event) => {
        const point = event.points.find((candidate) => candidate.key === dcrMetric);
        if (point) accumulator[point.state] += 1;
        return accumulator;
      },
      { usable: 0, review: 0, missing: 0 } as Record<DcrBatchPointStateV1, number>,
    );
    const dcrBadge = formatExportCountBadge(
      exportSelectionMode,
      dcrExportSelection.dcrSelectedCount,
      dcrAvailableIds.length,
    );
    const dcrZeroExportSelected = dcrAvailableIds.length > 0 && dcrExportSelection.dcrSelectedCount === 0;
    const visibleDcrDatasetCount = dcrShowAllFiles
      ? effectiveDcrVisibleIds.size
      : (selectedDcrEntry ? 1 : 0);
    const hasHppc = dcrModel.events.some((event) => event.protocolKind === 'hppc_bidirectional');
    return (
      <>
        <section className="product-page-header">
          <div>
            <h2>{hasHppc ? '脉冲内阻 (DCR / HPPC) 分析' : '脉冲内阻 (DCR) 分析'}</h2>
            <p>支持两电流差分、静置–单脉冲 DCIR 与整芯双向 HPPC；按目标时间点直接计算，缺失点保持留空不插值。</p>
          </div>
          <div className="product-section-heading__actions">
            <span className="product-method-pill" title="当前统计与演变对比的 DCR 脉冲采样点口径">
              计算口径 · {selectedMetricSpec.displayLabel}
            </span>
            <select
              className="ecm-select ecm-select--compact"
              aria-label="DCR Origin 导出期刊风格"
              value={originStylePreset}
              onChange={(e) => setOriginStylePreset(e.target.value as OriginStylePreset)}
              title={ORIGIN_STYLE_PRESET_OPTIONS.find((o) => o.value === originStylePreset)?.hint}
              disabled={isBusy}
            >
              {ORIGIN_STYLE_PRESET_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  Origin 风格: {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="product-button product-button--secondary"
              onClick={() => void exportPulseOrigin('dcr')}
              disabled={dcrExportSelection.dcrSelectedCount === 0 || dcrModel.counts.eventCount === 0 || isBusy || analysisPending || settingsPending || !isTauriRuntime()}
              title={
                dcrZeroExportSelected
                  ? '请至少勾选 1 条要导出的曲线'
                  : '调用本机 OriginPro 导出 DCR 工程 (.opju)：完整放电电压曲线 + 脉冲区放大电压图 + 分组柱状图 + 演变折线图'
              }
            >
              {busyAction === 'export-origin-dcr' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
              {`导出 DCR Origin (.opju)${dcrBadge}`}
            </button>
          </div>
        </section>

        <section className="product-kpi-row" aria-label="DCR 批量摘要">
          <div>
            <strong>
              {dcrShowAllFiles && visibleDcrDatasetCount < dcrModel.counts.datasetCount
                ? `${visibleDcrDatasetCount} / ${dcrModel.counts.datasetCount}`
                : dcrModel.counts.datasetCount}
            </strong>
            <span>{dcrShowAllFiles && visibleDcrDatasetCount < dcrModel.counts.datasetCount ? '显示 / 已分析文件' : '已分析文件'}</span>
          </div>
          <div><strong>{visibleScopeEvents.length}</strong><span>识别脉冲</span></div>
          <div><strong>{pointCounts.usable}</strong><span>直接结果</span></div>
          <div><strong>{pointCounts.review}</strong><span>结果含提示</span></div>
          <div><strong>{pointCounts.missing}</strong><span>目标点缺失</span></div>
        </section>

        <section className="product-section product-section--trend">
          <div className="product-section-heading product-section-heading--toolbar">
            <div>
              <h3>DCR 时间–电压曲线对比</h3>
            </div>
            <div className="product-section-heading__actions" style={{ flexWrap: 'wrap', gap: '8px' }}>
              {!dcrShowAllFiles && analyzedDcrEntries.length > 1 && selectedDcrEntry && (
                <label className="product-select-field">
                  <span>当前文件</span>
                  <select
                    value={selectedDcrEntry.loaded.id}
                    onChange={(ev) => setSelectedId(ev.target.value)}
                  >
                    {analyzedDcrEntries.map((candidate) => (
                      <option key={candidate.loaded.id} value={candidate.loaded.id}>
                        {candidate.loaded.fileName}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {analyzedDcrEntries.length > 1 && (
                <div className="product-filter-group" role="group" aria-label="切换 DCR 曲线文件范围">
                  <button
                    type="button"
                    className={dcrShowAllFiles ? 'is-active' : ''}
                    onClick={() => setDcrShowAllFiles(true)}
                    aria-pressed={dcrShowAllFiles}
                  >
                    全部文件叠加 ({analyzedDcrEntries.length})
                  </button>
                  <button
                    type="button"
                    className={!dcrShowAllFiles ? 'is-active' : ''}
                    onClick={() => setDcrShowAllFiles(false)}
                    aria-pressed={!dcrShowAllFiles}
                  >
                    仅当前文件
                  </button>
                </div>
              )}
              <div className="product-filter-group" role="group" aria-label="切换 DCR 时间窗口范围">
                <button
                  type="button"
                  className={dcrTraceWindow === 'full' ? 'is-active' : ''}
                  onClick={() => setDcrTraceWindow('full')}
                  aria-pressed={dcrTraceWindow === 'full'}
                >
                  完整放电全程
                </button>
                <button
                  type="button"
                  className={dcrTraceWindow === 'pulse_zoom' ? 'is-active' : ''}
                  onClick={() => setDcrTraceWindow('pulse_zoom')}
                  aria-pressed={dcrTraceWindow === 'pulse_zoom'}
                  title="仅聚焦前 4 次高低倍率脉冲与弛豫阶段，放大对比电压降幅度"
                >
                  脉冲区放大
                </button>
              </div>
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={() => setDcrTrimInitialRest((current) => !current)}
                aria-pressed={dcrTrimInitialRest}
                title="切换是否扣除首段开路静置（如 90 min / 120 min），Origin 与 XLSX 导出同步跟随此设置"
              >
                {dcrTrimInitialRest ? '零点：首次放电起算 (已对齐)' : '零点：含首段静置原始时间'}
              </button>
            </div>
          </div>
          {dcrShowAllFiles && analyzedDcrEntries.length >= 1 && (
            <SeriesVisibilityBar
              items={dcrVisibilityItems}
              visibleIds={effectiveDcrVisibleIds}
              onToggle={(id, options) => handleDcrSeriesToggle(id, options?.solo)}
              onSelectAll={handleDcrSelectAll}
              onInvert={handleDcrInvert}
              hint="勾选状态同步用于 DCR 时间–电压图、演变图及导出"
            />
          )}
          <BatchTrendPlot
            points={dcrOverviewBundle.points}
            ariaLabel="DCR 多样品时间电压对比曲线"
            xLabel="Time / min"
            yLabel="Voltage / V"
            minimumX={0}
            showMarkers={false}
            markerColorMode="series"
            hiddenSeriesIds={dcrShowAllFiles ? dcrHiddenIds : undefined}
            onToggleSeries={dcrShowAllFiles ? (id, ev) => handleDcrSeriesToggle(id, ev.altKey) : undefined}
            formatX={(value) => `${formatNumber(value, 5)} min`}
            formatY={(value) => `${formatNumber(value, 4)} V`}
            onPointClick={(point) => {
              const sepIndex = point.id.indexOf(':');
              if (sepIndex <= 0) return;
              const entryId = point.id.slice(0, sepIndex);
              const rowId = point.id.slice(sepIndex + 1);
              const owner = analyzedDcrEntries.find((item) => item.loaded.id === entryId);
              if (!owner) return;
              const clickedRow = owner.loaded.canonical.rows.find((row) => row.rowId === rowId);
              if (!clickedRow) {
                setSelectedId(entryId);
                return;
              }
              const matchedEvent = dcrModel.events.find(
                (ev) =>
                  ev.dataset.datasetId === entryId &&
                  ev.eventId.endsWith(`:dcr:${clickedRow.analysisStepId}`),
              );
              if (matchedEvent) {
                openDcrAudit(matchedEvent);
              } else {
                setSelectedId(entryId);
              }
            }}
            emptyMessage={
              dcrShowAllFiles && effectiveDcrVisibleIds.size === 0
                ? '当前已隐藏全部 DCR 曲线，点击上方标签或下方图例可恢复显示。'
                : '当前没有可绘制的 DCR 时间–电压曲线数据。'
            }
          />
          <p className="product-insight product-insight--information">
            {dcrTrimInitialRest
              ? `当前以首次放电为 t = 0 min（已自动扣除首段开路静置，使不同通道脉冲时刻对齐）；导出 DCR Origin (.opju) 与 XLSX 时同步沿用此零点，且 Origin 会同时输出完整放电图与前 ${Math.round(dcrOverviewBundle.pulseZoomEndMin || 400)} min 脉冲放大图。`
              : '当前显示含首段开路静置的原始总时间；可点击右上角切换为「首次放电起算」对齐不同设备脉冲时刻，Origin 与 XLSX 导出会同步跟随。'}
          </p>
        </section>

        <section className="product-section product-section--trend">
          <div className="product-section-heading product-section-heading--toolbar">
            <div>
              <h3>{selectedMetricSpec.displayLabel} {dcrYAxisMode === 'asr_ohm_cm2' ? 'ASR' : 'DCR'} 演变对比</h3>
            </div>
            <div className="product-filter-group" role="group" aria-label="筛选 DCR 结果">
              {([
                ['all', '全部'],
                ['usable', '直接结果'],
                ['review', '含提示'],
                ['missing', '缺失'],
              ] as const).map(([value, label]) => (
                <button
                  type="button"
                  key={value}
                  className={dcrFilter === value ? 'is-active' : ''}
                  onClick={() => setDcrFilter(value)}
                  aria-pressed={dcrFilter === value}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="product-axis-toolbar" aria-label="DCR 坐标与采样时间控制">
            <div className="product-axis-toolbar__group">
              <label className="product-select-field">
                <span>采样口径</span>
                <select
                  aria-label="选择 DCR 指标时间点"
                  value={dcrMetricSelection}
                  onChange={(ev) => setDcrMetricSelection(ev.target.value as 'auto' | DcrBatchPointKeyV1)}
                >
                  <option value="auto">自动匹配 ({selectedMetricSpec.displayLabel})</option>
                  {ALL_DCR_METRIC_SPECS.map((spec) => (
                    <option key={spec.key} value={spec.key}>
                      {spec.displayLabel}{availableDcrMetricKeys.includes(spec.key) ? '' : ' (无数据)'}
                    </option>
                  ))}
                </select>
              </label>
              <label className="product-select-field">
                <span>横轴</span>
                <select
                  aria-label="选择 DCR 横轴"
                  value={dcrXAxisMode}
                  onChange={(ev) => setDcrXAxisMode(ev.target.value as DcrPlotXAxisModeV1)}
                >
                  <option value="auto">自动（HPPC→SOC / 多脉冲→时间）</option>
                  <option value="actual_time">实际时间 (min)</option>
                  <option value="soc">SOC (%)</option>
                  <option value="ocv">静置基线 OCV (V)</option>
                  <option value="pulse_index">脉冲序号 (#)</option>
                  <option value="legacy_cfx_time">CFₓ 固定时刻 (50–350 min)</option>
                </select>
              </label>
            </div>
            <div className="product-axis-toolbar__group">
              <div className="product-filter-group" role="group" aria-label="切换 DCR 纵轴单位">
                <button
                  type="button"
                  className={dcrYAxisMode === 'ohm' ? 'is-active' : ''}
                  onClick={() => setDcrYAxisMode('ohm')}
                  aria-pressed={dcrYAxisMode === 'ohm'}
                >
                  R / Ω
                </button>
                <button
                  type="button"
                  className={dcrYAxisMode === 'asr_ohm_cm2' ? 'is-active' : ''}
                  onClick={() => setDcrYAxisMode('asr_ohm_cm2')}
                  aria-pressed={dcrYAxisMode === 'asr_ohm_cm2'}
                >
                  ASR / Ω·cm²
                </button>
              </div>
              {dcrYAxisMode === 'asr_ohm_cm2' && (
                <label className="product-area-inline-input">
                  <span>{selectedDcrEntry ? `${shortFileName(selectedDcrEntry.loaded.fileName, 16)} 面积` : '极片面积'}</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    aria-label="DCR 极片面积 cm2"
                    placeholder="必填"
                    value={dcrAreaOverrideInput}
                    onChange={(ev) => {
                      const raw = ev.target.value;
                      setDcrAreaOverrideInput(raw);
                      if (!selectedDcrEntry) return;
                      const trimmed = raw.trim();
                      const num = trimmed === '' ? null : Number(trimmed);
                      const validArea = num !== null && Number.isFinite(num) && num > 0 ? num : null;
                      updateRecipeSelection(selectedDcrEntry.loaded.canonical.sourceFileHash, {
                        dcrAreaCm2: validArea,
                      });
                    }}
                  />
                  <span>cm²</span>
                  {analyzedDcrEntries.length > 1 && positiveOrNull(Number(dcrAreaOverrideInput)) !== null && (
                    <button
                      type="button"
                      className="product-inline-link-btn"
                      onClick={() => {
                        const validArea = positiveOrNull(Number(dcrAreaOverrideInput));
                        if (validArea === null) return;
                        setRecipe((current) => {
                          const nextSelections = { ...current.datasetSelectionsBySourceFileHash };
                          for (const dcrItem of analyzedDcrEntries) {
                            const hash = dcrItem.loaded.canonical.sourceFileHash;
                            const existing = nextSelections[hash] ?? {
                              materialConfirmation: null,
                              selectedActiveMassSourceId: null,
                              activeMassOverrideMg: null,
                              soc: null,
                            };
                            nextSelections[hash] = { ...existing, dcrAreaCm2: validArea };
                          }
                          return { ...current, datasetSelectionsBySourceFileHash: nextSelections };
                        });
                        notifyUser(`已将面积 ${validArea} cm² 应用到全部 ${analyzedDcrEntries.length} 个 DCR 文件。`, 'ok');
                      }}
                    >
                      应用到全部 DCR
                    </button>
                  )}
                </label>
              )}
            </div>
          </div>
          <BatchTrendPlot
            points={dcrTrendBundle.points}
            ariaLabel={`${selectedMetricSpec.displayLabel} DCR 批量预览趋势`}
            xLabel={dcrTrendBundle.xLabel}
            yLabel={dcrTrendBundle.yLabel}
            markerColorMode={dcrModel.counts.datasetCount > 1 || hasHppc ? 'series' : 'state'}
            hiddenSeriesIds={dcrShowAllFiles ? dcrTrendHiddenIds : undefined}
            onToggleSeries={dcrShowAllFiles ? (id, ev) => handleDcrSeriesToggle(id, ev.altKey) : undefined}
            formatX={(value) => (
              dcrTrendBundle.effectiveXMode === 'soc'
                ? `${formatNumber(value, 4)}%`
                : dcrTrendBundle.effectiveXMode === 'ocv'
                  ? `${formatNumber(value, 4)} V`
                  : dcrTrendBundle.effectiveXMode === 'pulse_index'
                    ? `#${Math.round(value)}`
                    : `${Math.round(value)} min`
            )}
            formatY={(value) => (
              dcrYAxisMode === 'asr_ohm_cm2'
                ? `${formatNumber(value, 4)} Ω·cm²`
                : formatResistance(value)
            )}
            selectedId={auditFocus?.eventKey ? `${auditFocus.eventKey}:${auditFocus.metricKey}` : null}
            onPointClick={(point) => {
              const event = dcrTrendBundle.eventByPointId.get(point.id);
              if (event) openDcrAudit(event);
            }}
            emptyMessage={
              dcrYAxisMode === 'asr_ohm_cm2' && dcrTrendBundle.hasMissingAreaForAsr
                ? '计算 ASR (Ω·cm²) 需要有效的极片几何面积，请在上方填写极片面积（cm²）。'
                : dcrShowAllFiles && effectiveDcrVisibleIds.size === 0
                  ? '当前已隐藏全部 DCR 曲线，点击下方图例或上方曲线栏可恢复显示。'
                  : '此筛选或当前坐标轴下没有可显示的数值点。缺失点保留在下方表格中，未被插值或替换。'
            }
          />
          {dcrYAxisMode === 'asr_ohm_cm2' && dcrTrendBundle.hasMissingAreaForAsr && (
            <p className="product-insight product-insight--caution">尚未设置有效极片几何面积，ASR 数值将暂缺；可在右上角直接输入面积或回项目数据页确认。</p>
          )}
          {dcrModel.insights.map((insight) => (
            <p className={`product-insight product-insight--${insight.tone}`} key={insight.code}>{insight.message}</p>
          ))}
        </section>

        <section className="product-section">
          <div className="product-section-heading">
            <div>
              <h3>脉冲清单</h3>
            </div>
            <span>点击任一行查看原始曲线与审计原因</span>
          </div>
          <div className="product-table-wrap" role="region" aria-label="DCR 脉冲清单" tabIndex={0}>
            <table className="product-table">
              <thead><tr><th>文件</th><th className="product-table__number">脉冲</th><th>方向</th><th className="product-table__number">SOC / OCV</th><th className="product-table__number">{selectedMetricSpec.displayLabel}{dcrYAxisMode === 'asr_ohm_cm2' ? ' ASR' : ''}</th><th>状态</th><th className="product-table__number">实际采样</th><th>原因</th></tr></thead>
              <tbody>
                {filteredDcrEvents.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      {dcrShowAllFiles && effectiveDcrVisibleIds.size === 0
                        ? '当前已隐藏全部 DCR 曲线；请在上方勾选至少 1 条曲线查看脉冲明细。'
                        : '当前筛选条件下没有脉冲记录。'}
                    </td>
                  </tr>
                ) : filteredDcrEvents.map((event, index) => {
                  const point = event.points.find((candidate) => candidate.key === dcrMetric)
                    ?? event.points.find((candidate) => candidate.reportedResistanceOhm !== null)
                    ?? event.points[0];
                  if (!point) return null;
                  const pulseOrder = dcrEventOrderByKey.get(event.eventKey) ?? (index + 1);
                  const eventAreaCm2 = resolveConfirmedDcrAreaCm2(event.dataset.sourceFileHash);
                  const displayVal = dcrYAxisMode === 'asr_ohm_cm2' && point.reportedResistanceOhm !== null && eventAreaCm2 !== null
                    ? `${formatNumber(point.reportedResistanceOhm * eventAreaCm2, 4)} Ω·cm²`
                    : formatResistance(point.reportedResistanceOhm);
                  const socOcvText = event.socPrePulsePct !== null && event.socPrePulsePct !== undefined
                    ? `${formatNumber(event.socPrePulsePct, 4)}%${event.ocvBaselineV !== null && event.ocvBaselineV !== undefined ? ` · ${event.ocvBaselineV.toFixed(3)} V` : ''}`
                    : (event.ocvBaselineV !== null && event.ocvBaselineV !== undefined ? `${event.ocvBaselineV.toFixed(4)} V` : '—');
                  return (
                    <tr key={event.eventKey} onClick={() => openDcrAudit(event)} tabIndex={0} onKeyDown={(eventKey) => {
                      if (eventKey.key === 'Enter' || eventKey.key === ' ') {
                        eventKey.preventDefault();
                        openDcrAudit(event);
                      }
                    }}>
                      <td title={event.dataset.fileName}>{shortFileName(event.dataset.fileName)}</td>
                      <td className="product-table__number">#{pulseOrder}</td>
                      <td>
                        <span className={`product-badge-pill ${event.pulsePolarity === 'charge' ? 'product-badge-pill--accent' : ''}`}>
                          {event.pulsePolarity === 'charge' ? 'Regen Chg' : 'DChg'}
                        </span>
                      </td>
                      <td className="product-table__number">{socOcvText}</td>
                      <td className="product-table__number">{displayVal}</td>
                      <td>
                        <span className={`product-state product-state--${point.state}`}>{pointStateLabel(point.state)}</span>
                        {event.earlyCutoffTerminated && (
                          <span className="product-badge-pill product-badge-pill--caution" style={{ marginLeft: '4px' }}>触发早截断</span>
                        )}
                      </td>
                      <td className="product-table__number">{formatSeconds(point.actualElapsedFromTransitionS)}</td>
                      <td title={point.qcCodes.join(' · ')}>{point.qcCodes.length > 0 ? point.qcCodes.slice(0, 2).join(' · ') : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </>
    );
  };

  const renderGittPage = () => {
    const gittEntries = entries.filter((entry) => entry.classification.analysisKind === 'gitt');
    if (gittEntries.length === 0) {
      return (
        <EmptyState
          title="还没有识别到 GITT 文件"
          detail="导入 .ndax / .cex / .mpt / .csv / .txt / .tsv / .xlsx 格式的 GITT 实验数据即可分析。"
          action={(
            <button className="product-button product-button--primary" onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
              <FilePlus2 aria-hidden="true" />导入数据文件
            </button>
          )}
        />
      );
    }
    if (!selectedGittProfile) {
      const selectedPlan = selectedGittDraftRecipePlan?.plan ?? null;
      const gittPending = gittEntries.some((entry) => entry.pending);
      const failedGitt = gittEntries.filter((entry) => entry.error !== null);
      return (
        <>
          <section className="product-page-header">
            <div>
              <h2>确认 GITT 实验参数</h2>
              <p>请确认材料体系预设、电极构型与扩散特征长度口径（平面等效单/双面涂布或球形颗粒 R_s/3）后开始计算。</p>
            </div>
          </section>
          {renderGittRecipeSetup()}
          {selectedPlan !== null && selectedPlan.readyToAnalyze && (
            !gittPending && failedGitt.length > 0 ? (
              <section className="product-callout product-callout--danger">
                <AlertTriangle aria-hidden="true" />
                <div style={{ flex: 1 }}>
                  <strong>GITT 计算失败</strong>
                  <p>{failedGitt[0].loaded.fileName}: {failedGitt[0].error}</p>
                </div>
                <button
                  type="button"
                  className="product-button product-button--secondary"
                  onClick={() => retryKeys(failedGitt.map((entry) => entry.cacheKey))}
                >
                  <RotateCcw aria-hidden="true" />
                  重试计算
                </button>
              </section>
            ) : (
              <section className="product-loading" aria-live="polite">
                <LoaderCircle className="spinner" aria-hidden="true" />
                <div><strong>正在按已确认多化学配方分析 GITT</strong><p>正在生成充放电分支、WH 表观扩散系数及两相平台标定结果。</p></div>
              </section>
            )
          )}
        </>
      );
    }
    const { entry, sequenceProfile, cfxLit } = selectedGittProfile;
    const isCfx = cfxLit !== null && sequenceProfile.isCfxComparative;
    const activeMassProvenance = cfxLit?.activeMassProvenance
      ?? entry.analysis?.activeMassProvenance
      ?? null;
    const activeMassMg = activeMassProvenance?.activeMassG === null ||
      activeMassProvenance?.activeMassG === undefined
      ? null
      : activeMassProvenance.activeMassG * 1000;
    const resolvedGittSettings = entry.resolvedSettings;
    const singleFaceAreaCm2 = entry.analysis?.gittResults.find(
      (result) => result.singleFaceAreaCm2 !== null,
    )?.singleFaceAreaCm2 ?? resolvedGittSettings?.recipeElectrodeAreaCm2 ?? null;
    const cfxProgram = cfxLit?.programExecution ?? null;
    const cfxComparativeProfile = cfxLit?.comparativeProfile ?? null;
    const programEventByPulseId = new Map((cfxProgram?.allEvents ?? []).map((event) => [event.sourcePulseId, event]));
    const cfxPulseById = new Map((cfxComparativeProfile?.pulses ?? []).map((pulse) => [pulse.sourcePulseId, pulse]));
    const resultByPulseId = new Map(
      (entry.analysis?.gittResults ?? []).map((result) => [result.pulseId, result]),
    );
    const primaryProgram = cfxProgram?.allEvents[0]?.program ?? null;
    const diagnosticPulseId = diagnosticPulseIdForUniversal(sequenceProfile, cfxLit, selectedGittPulseId);
    const diagnosticUniversalPulse = sequenceProfile.pulses.find((p) => p.pulseId === diagnosticPulseId)
      ?? sequenceProfile.pulses[0]
      ?? null;
    const diagnosticResult = diagnosticUniversalPulse === null
      ? null
      : resultByPulseId.get(diagnosticUniversalPulse.pulseId) ?? null;
    const diagnosticPlotModel = diagnosticResult === null
      ? null
      : buildGittPulsePlotModelV1(entry.loaded.canonical.rows, diagnosticResult);
    const visiblePulses = sequenceProfile.pulses.filter((pulse) => {
      if (gittEventFilter === 'main') {
        const base = hideTwoPhasePlateaus ? pulse.displayEligibleExcludingTwoPhase : pulse.displayEligible;
        return hideSphericalFoExceeded ? base && pulse.sphericalFoBoundaryExceeded !== true : base;
      }
      if (gittEventFilter === 'two_phase') return pulse.twoPhasePlateauSuspected;
      if (gittEventFilter === 'cutoff') return pulse.termination === 'stop_voltage_terminated';
      if (gittEventFilter === 'rest') return pulse.postRestState !== 'completed_standard_rest' && pulse.postRestState !== 'completed_rest';
      return true;
    });
    const outdatedSnapshots = detectOutdatedMaterialSnapshots(recipe);
    const gittBadge = formatExportCountBadge(
      exportSelectionMode,
      gittExportSelection.gittSelectedCount,
      gittAvailableIds.length,
    );
    const gittZeroExportSelected = gittAvailableIds.length > 0 && gittExportSelection.gittSelectedCount === 0;
    const protocolVerdictReady = isCfx ? Boolean(cfxProgram?.programRecognized) : sequenceProfile.pulses.length > 0;
    return (
      <>
        <section className="product-page-header">
          <div>
            <h2>GITT 脉冲扩散动力学分析</h2>
            <p>
              {isCfx
                ? 'CFₓ 体系按端点公式 D = 4/(πτ) × (mVₘ/(MS))² × (ΔEs/ΔEₜ)² 计算；主图按中值电压 ≥ 1.5 V 筛选可比点，其余结果保留于下表及导出。'
                : `${sequenceProfile.materialDisplayName}（${cellConfigLabel(sequenceProfile.cellConfiguration)} · ${electrodeRoleLabel(sequenceProfile.electrodeRole)}）按 ${sequenceProfile.diffusionGeometryMode === 'spherical_particle' ? '球形颗粒 L = R_s/3' : `平面等效 (${sequenceProfile.coatedSides} 面涂布)`} 计算 ${sequenceProfile.diffusivitySymbolUi}，并自动标定疑似两相平台与扩散极化 η_diff。`}
            </p>
          </div>
          <div className="product-section-heading__actions">
            <label className="product-select-field">
              <span>当前文件</span>
              <select value={entry.loaded.id} onChange={(event) => {
                setSelectedId(event.target.value);
                setSelectedGittPulseId(null);
                setAuditFocus(null);
                setAuditOpen(false);
              }}>
                {gittEntries.map((candidate) => <option key={candidate.loaded.id} value={candidate.loaded.id}>{candidate.loaded.fileName}</option>)}
              </select>
            </label>
            <label className="product-select-field">
              <span>Origin 风格</span>
              <select
                value={originStylePreset}
                onChange={(event) => setOriginStylePreset(event.target.value as OriginStylePreset)}
                title={ORIGIN_STYLE_PRESET_OPTIONS.find((o) => o.value === originStylePreset)?.hint}
                disabled={isBusy}
              >
                {ORIGIN_STYLE_PRESET_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="product-button product-button--secondary"
              onClick={() => void exportPulseOrigin('gitt')}
              disabled={gittExportSelection.gittSelectedCount === 0 || gittAnalyzedProfiles.length === 0 || isBusy || analysisPending || settingsPending || gittScopedExportPending || !isTauriRuntime()}
              title={
                gittZeroExportSelected
                  ? '请至少勾选 1 条要导出的曲线'
                  : '调用本机 OriginPro 导出 GITT 工程 (.opju)：全时程 E-t + 单脉冲三段解剖 + τ¹ᐟ²-V + 动力学曲线'
              }
            >
              {busyAction === 'export-origin-gitt' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
              {`导出 GITT Origin (.opju)${gittBadge}`}
            </button>
          </div>
        </section>

        <section className={`product-protocol-verdict ${protocolVerdictReady ? 'product-protocol-verdict--ready' : 'product-protocol-verdict--failed'}`}>
          <FlaskConical aria-hidden="true" />
          <div>
            <h3>
              {isCfx
                ? (cfxProgram?.programRecognized ? cfxComparativeProfile?.headline : '未能从该文件识别有效的恒流脉冲–静置 GITT 工步循环')
                : `${sequenceProfile.materialDisplayName} (${cellConfigLabel(sequenceProfile.cellConfiguration)}) · 已识别 ${sequenceProfile.summary.totalPulseCount} 个脉冲 (${sequenceProfile.summary.branchCount} 个分支)`}
            </h3>
            <p>
              {isCfx
                ? (cfxProgram?.programRecognized
                    ? '达到时间上限并完成静置的脉冲进入主结果；首次触及截止电压后的协议截止与后续循环单独标记，保留用于审计与导出。'
                    : '该文件仍可查看原始曲线，但在工步语义确认前不会自动生成 GITT 结果序列。')
                : (sequenceProfile.advisories[0] ?? '充放电双向分支已自动拆分，疑似两相平台点保留完整审计并在图中以复核态高亮提示。')}
            </p>
          </div>
        </section>

        <section className="product-kpi-row" aria-label="GITT 动力学摘要">
          <div><strong>{sequenceProfile.summary.displayEligibleCount}</strong><span>主图可比点</span></div>
          <div><strong>{sequenceProfile.summary.stopVoltageTerminatedCount}</strong><span>触及截止脉冲</span></div>
          <div><strong>{sequenceProfile.summary.twoPhaseSuspectedCount}</strong><span>疑似两相平台</span></div>
          <div><strong>{sequenceProfile.summary.dischargePulseCount} / {sequenceProfile.summary.chargePulseCount}</strong><span>放电 / 充电脉冲</span></div>
          <div><strong>{formatScientific(sequenceProfile.summary.medianDAppCm2PerS)}</strong><span>中位 {sequenceProfile.diffusivitySymbolUi} / cm²·s⁻¹</span></div>
          <div>
            {sequenceProfile.summary.medianPolarizationOverpotentialMv !== null ? (
              <>
                <strong>{`${formatNumber(sequenceProfile.summary.medianPolarizationOverpotentialMv, 4)} mV`}</strong>
                <span title="脉冲非欧姆扩散极化增量 |ΔEₜ − ΔEs|，不含瞬态 iR 压降">中位扩散极化 η_diff</span>
              </>
            ) : cfxComparativeProfile?.summary.medianAbsolutePulseEndPolarizationV !== null &&
              cfxComparativeProfile?.summary.medianAbsolutePulseEndPolarizationV !== undefined ? (
              <>
                <strong>{formatPotential(cfxComparativeProfile.summary.medianAbsolutePulseEndPolarizationV)}</strong>
                <span title="CFx 脉冲加载端电压变化幅值 |ΔEₜ| = |E_end − E(t0⁺)|（不含瞬态 iR 压降）">中位脉冲端压降 |ΔEₜ|</span>
              </>
            ) : (
              <>
                <strong>—</strong>
                <span title="脉冲非欧姆扩散极化增量 |ΔEₜ − ΔEs|，不含瞬态 iR 压降">中位扩散极化 η_diff</span>
              </>
            )}
          </div>
        </section>

        <section className="product-section product-section--two-column">
          <div style={{ minWidth: 0 }}>
            <div className="product-section-heading">
              <div><h3>完整电压–时间曲线</h3></div>
              <div className="product-section-heading__actions">
                <button
                  type="button"
                  className="product-button product-button--secondary"
                  onClick={() => setGittShowAllFiles((current) => !current)}
                  aria-pressed={gittShowAllFiles}
                  title="切换完整电压–时间曲线的文件范围"
                >
                  {gittShowAllFiles ? '仅显示当前文件' : '显示全部文件'}
                </button>
                <span>{gittShowAllFiles ? '已分析文件叠加' : '当前文件；时间从 0 min 开始'}</span>
              </div>
            </div>
            {gittShowAllFiles && gittAnalyzedProfiles.length >= 1 && (
              <SeriesVisibilityBar
                items={gittVisibilityItems}
                visibleIds={effectiveGittVisibleIds}
                onToggle={(id, options) => handleGittSeriesToggle(id, options?.solo)}
                onSelectAll={handleGittSelectAll}
                onInvert={handleGittInvert}
                hint="勾选状态同步用于 GITT 对比图及导出"
              />
            )}
            <BatchTrendPlot
              points={gittOverviewPoints}
              ariaLabel="已分析 GITT 文件的完整电压时间曲线"
              xLabel="Time / min"
              yLabel="Voltage / V"
              formatX={(value) => `${formatNumber(value, 5)} min`}
              formatY={(value) => `${formatNumber(value, 5)} V`}
              minimumX={0}
              showMarkers={false}
              hiddenSeriesIds={gittShowAllFiles ? gittHiddenIds : undefined}
              onToggleSeries={gittShowAllFiles ? (id, ev) => handleGittSeriesToggle(id, ev.altKey) : undefined}
              onPointClick={(point) => {
                const sepIndex = point.id.indexOf(':');
                if (sepIndex <= 0) return;
                const entryId = point.id.slice(0, sepIndex);
                const rowId = point.id.slice(sepIndex + 1);
                const owner = gittAnalyzedProfiles.find((item) => item.entry.loaded.id === entryId);
                if (!owner) return;
                const clickedRow = owner.entry.loaded.canonical.rows.find((row) => row.rowId === rowId);
                if (!clickedRow) return;
                const stepInfo = gittOverviewStepInfoByEntryId.get(entryId)?.get(clickedRow.analysisStepId);
                if (stepInfo) {
                  selectGittDiagnostic(entryId, stepInfo.pulseId);
                }
              }}
              emptyMessage={
                gittShowAllFiles && effectiveGittVisibleIds.size === 0
                  ? '当前已隐藏全部 GITT 曲线，点击上方标签或下方图例可恢复显示。'
                  : '没有可绘制的完整 GITT 电压时间记录。'
              }
            />
            <p className="product-insight product-insight--information">鼠标移入曲线可查看实时时间、电压、电流与所属脉冲阶段，点击脉冲段可直接切换下方单段过程图。总览图按原始文件分别从 0 min 复现电压轨迹，不把多个文件拼接。</p>
          </div>
          <aside className="product-assumption-panel">
            <h3>模型口径与已确认物理参数</h3>
            {outdatedSnapshots.length > 0 && (
              <div className="product-callout product-callout--caution" role="status">
                <Info aria-hidden="true" />
                <div>
                  <strong>旧工程历史材料预设快照复现中</strong>
                  <p>
                    {outdatedSnapshots.map((s) => `${s.shortLabel} (${s.changesSummary})`).join('；')}。当前仍按原档常数复现，用户手动覆写值将自动保留。
                  </p>
                  <button
                    type="button"
                    className="product-recipe__suggestion-chip"
                    onClick={() => {
                      setRecipe((cur) => upgradeRecipeMaterialSnapshots(cur));
                      setAnalysisRecipe((cur) => upgradeRecipeMaterialSnapshots(cur));
                      notifyUser('已升级至 v1.1.0 材料预设目录并触发重算（保留全部手动覆写）。', 'ok');
                    }}
                  >
                    一键升级至 v1.1.0 并重算
                  </button>
                </div>
              </div>
            )}
            <dl>
              <div><dt>材料体系</dt><dd>{resolveSequenceMaterialShortLabel(sequenceProfile, entry.resolvedSettings?.recipeMaterialProfileId)} ({cellConfigLabel(sequenceProfile.cellConfiguration)})</dd></div>
              <div><dt>活性质量</dt><dd>{activeMassMg === null ? (sequenceProfile.diffusionGeometryMode === 'spherical_particle' ? '球形模式可选' : '文件中未提供') : `${formatNumber(activeMassMg, 6)} mg`}</dd></div>
              <div><dt>特征尺度模式</dt><dd>{sequenceProfile.diffusionGeometryMode === 'spherical_particle' ? `球形颗粒 L=R_s/3 (r=${sequenceProfile.particleRadiusUm ?? '—'} μm)` : `平面等效 (${sequenceProfile.coatedSides} 面涂布)`}</dd></div>
              <div><dt>极片单面面积</dt><dd>{singleFaceAreaCm2 === null ? '不适用 / 未填' : `${formatNumber(singleFaceAreaCm2, 6)} cm²`}</dd></div>
              <div><dt>材料密度</dt><dd>{resolvedGittSettings?.material.densityGPerCm3 === null || resolvedGittSettings?.material.densityGPerCm3 === undefined ? '未提供' : `${formatNumber(resolvedGittSettings.material.densityGPerCm3, 6)} g/cm³`}</dd></div>
              <div><dt>有效载流子</dt><dd>{sequenceProfile.diffusivitySymbolUi} ({sequenceProfile.mobileIon})</dd></div>
              <div><dt title="脉冲开启带符号瞬态跃变 E(t0⁺) − E_pre（充电为正、放电为负）">中位瞬态 iR 压降</dt><dd>{sequenceProfile.summary.medianIrDropMv !== null ? `${formatNumber(sequenceProfile.summary.medianIrDropMv, 4)} mV` : '—'}</dd></div>
              <div><dt>中位极化电阻 R_app</dt><dd>{formatResistance(sequenceProfile.summary.medianApparentPulseResistanceOhm)}</dd></div>
              {primaryProgram && (
                <>
                  <div><dt>脉冲上限 / 后静置</dt><dd>{formatSeconds(primaryProgram.plannedPulseDurationS)} / {formatSeconds(primaryProgram.plannedPostRestDurationS)}</dd></div>
                  <div><dt>电压截止</dt><dd>{primaryProgram.stopVoltageV === null ? '未读取到' : `${formatNumber(primaryProgram.stopVoltageV, 4)} V`}</dd></div>
                </>
              )}
            </dl>
            <p>工步时间与电压来自导入文件；球形模式直接采用特征扩散长度 L = R_s / 3，平面模式采用 L = m / (ρ·S·N_sides)；小扰动比 Q_ref 默认基于理论比容量（LCO/NCM 等可在材料栏覆写实际可逆容量）。</p>
          </aside>
        </section>

        <div id="gitt-pulse-diagnostics">
          {diagnosticUniversalPulse !== null && diagnosticResult !== null && diagnosticPlotModel !== null ? (
            <GittLiteratureDiagnostics
              model={diagnosticPlotModel}
              result={diagnosticResult}
              pulseOrder={diagnosticUniversalPulse.sourceOrder}
              sourceLabel={entry.loaded.fileName}
              onOpenAudit={() => {
                setSelectedId(entry.loaded.id);
                setAuditFocus({ pulseId: diagnosticUniversalPulse.pulseId });
                setAuditOpen(true);
              }}
            />
          ) : (
            <section className="product-callout product-callout--danger">
              <AlertTriangle aria-hidden="true" />
              <div>
                <strong>当前脉冲没有可复现的过程图</strong>
                <p>软件未能把该结果重新定位到原始 Pulse 工步，或当前文件不含可绘制的弛豫过程。</p>
              </div>
            </section>
          )}
        </div>

        <section className="product-section">
          <div className="product-section-heading product-section-heading--toolbar">
            <div>
              <h3>
                {gittYMetricMode === 'd_app'
                  ? `WH 端点法结果 (${gittComparisonChart.diffusivitySymbolUi}) 对比`
                  : gittYMetricMode === 'overpotential'
                    ? '扩散极化 η_diff (|ΔEₜ − ΔEs|) 演变对比'
                    : '脉冲表观内阻 R_app 演变对比'}
              </h3>
            </div>
            <div className="product-section-heading__actions">
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={() => setGittShowAllFiles((current) => !current)}
                aria-pressed={gittShowAllFiles}
                title="切换对比图的文件范围"
              >
                {gittShowAllFiles ? '仅显示当前文件' : '显示全部文件'}
              </button>
              {gittYMetricMode === 'd_app' && (
                <button
                  type="button"
                  className="product-button product-button--secondary"
                  onClick={() => setGittVoltageMetricReverseY((current) => !current)}
                  aria-pressed={gittVoltageMetricReverseY}
                  title="切换扩散系数纵轴刻度方向"
                >
                  {gittVoltageMetricReverseY ? '恢复常规 Y 轴' : '翻转 Y 轴'}
                </button>
              )}
            </div>
          </div>
          <div className="product-axis-toolbar" aria-label="GITT 坐标与两相过滤控制">
            <div className="product-axis-toolbar__group">
              <div className="product-filter-group" role="group" aria-label="切换 GITT 纵轴物理量">
                <button
                  type="button"
                  className={gittYMetricMode === 'd_app' ? 'is-active' : ''}
                  onClick={() => setGittYMetricMode('d_app')}
                  aria-pressed={gittYMetricMode === 'd_app'}
                >
                  扩散系数 D
                </button>
                <button
                  type="button"
                  className={gittYMetricMode === 'overpotential' ? 'is-active' : ''}
                  onClick={() => setGittYMetricMode('overpotential')}
                  aria-pressed={gittYMetricMode === 'overpotential'}
                  title="脉冲非欧姆极化增量 |ΔEₜ − ΔEs|，不含瞬态 iR 压降"
                >
                  扩散极化 η_diff
                </button>
                <button
                  type="button"
                  className={gittYMetricMode === 'apparent_r' ? 'is-active' : ''}
                  onClick={() => setGittYMetricMode('apparent_r')}
                  aria-pressed={gittYMetricMode === 'apparent_r'}
                >
                  脉冲内阻 R_app
                </button>
              </div>
              <div className="product-filter-group" role="group" aria-label="切换 GITT 横轴坐标">
                <button
                  type="button"
                  className={gittXAxisMode === 'voltage' ? 'is-active' : ''}
                  onClick={() => setGittXAxisMode('voltage')}
                  aria-pressed={gittXAxisMode === 'voltage'}
                >
                  中值电压 (V)
                </button>
                <button
                  type="button"
                  className={gittXAxisMode === 'specific_capacity' ? 'is-active' : ''}
                  onClick={() => setGittXAxisMode('specific_capacity')}
                  aria-pressed={gittXAxisMode === 'specific_capacity'}
                >
                  比容量 (mAh/g)
                </button>
                <button
                  type="button"
                  className={gittXAxisMode === 'soc' ? 'is-active' : ''}
                  onClick={() => setGittXAxisMode('soc')}
                  aria-pressed={gittXAxisMode === 'soc'}
                >
                  SOC (%)
                </button>
                <button
                  type="button"
                  className={gittXAxisMode === 'progress' ? 'is-active' : ''}
                  onClick={() => setGittXAxisMode('progress')}
                  aria-pressed={gittXAxisMode === 'progress'}
                >
                  半周进度 (%)
                </button>
              </div>
            </div>
            <button
              type="button"
              className={`product-toggle-pill ${hideTwoPhasePlateaus ? 'is-active' : ''}`}
              onClick={() => setHideTwoPhasePlateaus((prev) => !prev)}
              aria-pressed={hideTwoPhasePlateaus}
            >
              {hideTwoPhasePlateaus ? '已隐藏疑似两相平台点' : '隐藏疑似两相平台点'}
            </button>
            {(sequenceProfile.diffusionGeometryMode === 'spherical_particle' ||
              gittAnalyzedProfiles.some(
                (item) => (item.sequenceProfile.summary.sphericalFoExceededCount ?? 0) > 0,
              )) && (
              <button
                type="button"
                className={`product-toggle-pill ${hideSphericalFoExceeded ? 'is-active' : ''}`}
                onClick={() => setHideSphericalFoExceeded((prev) => !prev)}
                aria-pressed={hideSphericalFoExceeded}
                title="球形颗粒自洽傅里叶数 Fo > 0.05 已超出短时半无限近似边界；中位数汇总默认剔除"
              >
                {hideSphericalFoExceeded ? '已隐藏球形超 Fo 点' : '隐藏球形超 Fo 点'}
              </button>
            )}
          </div>
          <BatchTrendPlot
            points={gittComparisonChart.points}
            ariaLabel="GITT 扩散动力学与极化对比图"
            xLabel={gittComparisonChart.xLabel}
            yLabel={gittComparisonChart.yLabel}
            yScale={gittComparisonChart.yScale}
            reverseX={gittComparisonChart.reverseX}
            reverseY={gittYMetricMode === 'd_app' ? gittVoltageMetricReverseY : false}
            showLines
            markerColorMode="series"
            hiddenSeriesIds={gittShowAllFiles ? gittComparisonHiddenIds : undefined}
            onToggleSeries={gittShowAllFiles ? (id, ev) => handleGittSeriesToggle(id, ev.altKey) : undefined}
            selectedId={diagnosticUniversalPulse?.pulseId ?? null}
            formatX={(value) => (
              gittXAxisMode === 'specific_capacity'
                ? `${formatNumber(value, 4)} mAh/g`
                : gittXAxisMode === 'soc' || gittXAxisMode === 'progress'
                  ? `${formatNumber(value, 4)}%`
                  : `${formatNumber(value, 5)} V`
            )}
            formatY={(value) => {
              if (gittYMetricMode === 'overpotential') return `${formatNumber(value, 4)} mV`;
              if (gittYMetricMode === 'apparent_r') return formatResistance(value);
              const exp = Math.log10(value);
              return Number.isFinite(exp) && Math.abs(exp - Math.round(exp)) < 1e-9
                ? `1E${Math.round(exp)}`
                : value.toExponential(2);
            }}
            onPointClick={(point) => {
              const ownerId = gittComparisonChart.ownerByPulseId.get(point.id);
              if (ownerId) selectGittDiagnostic(ownerId, point.id);
            }}
            emptyMessage={
              gittShowAllFiles && effectiveGittVisibleIds.size === 0
                ? '当前已隐藏全部 GITT 曲线，点击下方图例或上方曲线栏可恢复显示。'
                : '当前筛选下没有可显示的 GITT 数据点（可尝试取消“隐藏疑似两相平台点”或切换横/纵轴）。'
            }
          />
          <p className="product-insight product-insight--information">
            {sequenceProfile.summary.twoPhaseSuspectedCount > 0
              ? `当前文件检测到 ${sequenceProfile.summary.twoPhaseSuspectedCount} 个疑似两相平坦区（ΔEs/ΔEt 微弱，图中以橙色提示态显示），Fick 固相扩散表观值仅供相对参考；可切换查看“扩散极化 η_diff”追踪真实相变极化峰。`
              : '点击数据点可切换上方单脉冲过程图。主图只显示 ΔEs 与 ΔEt 方向一致的合格点；充放电双向数据已自动拆分为独立极性曲线。'}
          </p>
        </section>

        <section className="product-section">
          <div className="product-section-heading product-section-heading--toolbar">
            <div><h3>逐脉冲文件适配结果</h3></div>
            <div className="product-filter-group" role="group" aria-label="筛选 GITT 脉冲事件">
              {([
                ['main', `主序列 ${sequenceProfile.pulses.filter((pulse) => {
                  const base = hideTwoPhasePlateaus ? pulse.displayEligibleExcludingTwoPhase : pulse.displayEligible;
                  return hideSphericalFoExceeded ? base && pulse.sphericalFoBoundaryExceeded !== true : base;
                }).length}`],
                ['two_phase', `疑似两相 ${sequenceProfile.summary.twoPhaseSuspectedCount}`],
                ['cutoff', `截止早停 ${sequenceProfile.summary.stopVoltageTerminatedCount}`],
                ['rest', `静置截断 ${sequenceProfile.summary.postRestAbsentOrTruncatedCount}`],
                ['all', `全部 ${sequenceProfile.pulses.length}`],
              ] as const).map(([filter, label]) => (
                <button
                  type="button"
                  key={filter}
                  className={gittEventFilter === filter ? 'is-active' : ''}
                  onClick={() => setGittEventFilter(filter)}
                  aria-pressed={gittEventFilter === filter}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="product-table-wrap" role="region" aria-label="GITT 脉冲适配结果" tabIndex={0}>
            <table className="product-table">
              <thead><tr><th className="product-table__number">脉冲</th><th>方向</th><th className="product-table__number">实际时长</th><th className="product-table__number">中值电压</th><th className="product-table__number">比容量</th><th className="product-table__number">校准 SOC</th><th className="product-table__number">半周进度</th><th>工步结束</th><th>后静置</th><th>协议 / 物相状态</th><th className="product-table__number">{sequenceProfile.diffusivitySymbolUi}</th><th className="product-table__number">过电位 η</th><th className="product-table__number">拟合 R²</th></tr></thead>
              <tbody>
                {visiblePulses.map((pulse) => {
                  const programEvent = programEventByPulseId.get(pulse.pulseId) ?? null;
                  const cfxPulse = cfxPulseById.get(pulse.pulseId) ?? null;
                  return (
                  <tr
                    key={pulse.pulseId}
                    className={diagnosticUniversalPulse?.pulseId === pulse.pulseId ? 'is-selected' : ''}
                    aria-selected={diagnosticUniversalPulse?.pulseId === pulse.pulseId}
                    onClick={() => selectGittDiagnostic(entry.loaded.id, pulse.pulseId)}
                    tabIndex={0}
                    onKeyDown={(eventKey) => {
                    if (eventKey.key === 'Enter' || eventKey.key === ' ') {
                      eventKey.preventDefault();
                      selectGittDiagnostic(entry.loaded.id, pulse.pulseId);
                    }
                  }}>
                    <td className="product-table__number">#{pulse.sourceOrder}</td>
                    <td>
                      <span className={`product-badge-pill ${pulse.polarity === 'charge' ? 'product-badge-pill--accent' : ''}`}>
                        {pulse.polarity === 'charge' ? 'Chg' : 'DChg'}
                      </span>
                    </td>
                    <td className="product-table__number">{formatSeconds(programEvent?.actualPulseDurationS ?? pulse.pulseDurationS)}</td>
                    <td className="product-table__number">{formatPotential(pulse.medianVoltageV)}</td>
                    <td className="product-table__number">
                      {pulse.cumulativeSpecificCapacityMahPerG !== null
                        ? `${formatNumber(pulse.cumulativeSpecificCapacityMahPerG, 4)} mAh/g`
                        : '—'}
                    </td>
                    <td className="product-table__number">
                      {pulse.socPct !== null ? `${formatNumber(pulse.socPct, 4)}%` : '—'}
                    </td>
                    <td className="product-table__number">
                      {pulse.halfCycleProgressPct !== null ? `${formatNumber(pulse.halfCycleProgressPct, 4)}%` : '—'}
                    </td>
                    <td>{newareTerminationLabel(programEvent?.termination ?? pulse.termination, isCfx)}</td>
                    <td>{newareRestLabel(programEvent?.postRestState ?? pulse.postRestState, isCfx)}</td>
                    <td>
                      {cfxPulse ? (
                        <span className={`product-state product-state--${cfxGittEventTone(cfxPulse.eventClassification)}`}>{cfxGittEventLabel(cfxPulse.eventClassification)}</span>
                      ) : (
                        <span className={`product-state product-state--${universalProtocolTone(pulse.protocolStatus)}`}>{universalProtocolLabel(pulse.protocolStatus)}</span>
                      )}
                      {pulse.twoPhasePlateauSuspected && (
                        <span className="product-badge-pill product-badge-pill--caution" style={{ marginLeft: '4px' }}>两相平台</span>
                      )}
                    </td>
                    <td className="product-table__number">{formatScientific(pulse.dAppCm2PerS)}</td>
                    <td className="product-table__number">
                      {pulse.polarizationOverpotentialMv !== null ? `${formatNumber(pulse.polarizationOverpotentialMv, 4)} mV` : '—'}
                    </td>
                    <td className="product-table__number">{pulse.rSquared === null ? '—' : pulse.rSquared.toFixed(5)}</td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </>
    );
  };

  const renderReportPage = () => {
    const hasAnyResult = entries.some((entry) => entry.analysis !== null);
    const totalExportableCurves = dcrAvailableIds.length + gittAvailableIds.length;
    const dcrBadge = formatExportCountBadge(
      exportSelectionMode,
      dcrExportSelection.dcrSelectedCount,
      dcrAvailableIds.length,
    );
    const gittBadge = formatExportCountBadge(
      exportSelectionMode,
      gittExportSelection.gittSelectedCount,
      gittAvailableIds.length,
    );
    const projectBadge = formatExportCountBadge(
      exportSelectionMode,
      projectExportSelection.totalSelectedCount,
      totalExportableCurves,
    );
    const dcrZeroExportSelected = dcrAvailableIds.length > 0 && dcrExportSelection.dcrSelectedCount === 0;
    const gittZeroExportSelected = gittAvailableIds.length > 0 && gittExportSelection.gittSelectedCount === 0;
    const projectZeroExportSelected = totalExportableCurves > 0 && projectExportSelection.totalSelectedCount === 0;
    const projectNoDataForMode =
      exportSelectionMode === 'selected_curves'
        ? projectExportSelection.totalSelectedCount === 0
        : !hasAnyResult;

    return (
      <>
        <section className="product-page-header">
          <div>
            <h2>汇总报告与出版级导出</h2>
            <p>支持差分 DCR、单脉冲 DCIR、整芯双向 HPPC 与多体系 GITT 分表导出；单文件审计附件可从数据页详情抽屉导出。</p>
          </div>
          <div className="product-section-heading__actions">
            <button
              type="button"
              className="product-button product-button--secondary"
              onClick={() => void exportScopedWorkbook('dcr')}
              disabled={dcrExportSelection.dcrSelectedCount === 0 || dcrModel.counts.eventCount === 0 || isBusy || analysisPending || settingsPending}
              title={dcrZeroExportSelected ? '请至少勾选 1 条要导出的曲线' : '单独导出 DCR 结果与可直接作图数据'}
            >
              {busyAction === 'export-dcr' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
              {`单独导出 DCR${dcrBadge}`}
            </button>
            <button
              type="button"
              className="product-button product-button--secondary"
              onClick={() => void exportScopedWorkbook('gitt')}
              disabled={gittExportSelection.gittSelectedCount === 0 || gittAnalyzedProfiles.length === 0 || isBusy || analysisPending || settingsPending || gittScopedExportPending}
              title={gittZeroExportSelected ? '请至少勾选 1 条要导出的曲线' : '单独导出 GITT 结果与可直接作图数据'}
            >
              {busyAction === 'export-gitt' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
              {`单独导出 GITT${gittBadge}`}
            </button>
            <button
              type="button"
              className="product-button product-button--primary"
              onClick={() => void exportProjectWorkbook()}
              disabled={projectNoDataForMode || isBusy || analysisPending || settingsPending || projectScopedExportPending}
              title={projectZeroExportSelected ? '请至少勾选 1 条要导出的曲线' : '导出项目汇总 XLSX'}
            >
              {busyAction === 'export-project' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
              {`导出项目 XLSX${projectBadge}`}
            </button>
          </div>
        </section>

        <section className="product-section">
          <div className="product-section-heading product-section-heading--toolbar">
            <div>
              <h3>导出曲线范围选择</h3>
            </div>
            <div className="product-filter-group" role="group" aria-label="切换导出曲线范围">
              <button
                type="button"
                className={exportSelectionMode === 'selected_curves' ? 'is-active' : ''}
                onClick={() => setExportSelectionMode('selected_curves')}
                aria-pressed={exportSelectionMode === 'selected_curves'}
              >
                仅导出已勾选曲线（与对比图同步）
              </button>
              <button
                type="button"
                className={exportSelectionMode === 'all_analyzed' ? 'is-active' : ''}
                onClick={() => setExportSelectionMode('all_analyzed')}
                aria-pressed={exportSelectionMode === 'all_analyzed'}
              >
                导出全部已分析文件
              </button>
            </div>
          </div>
          {exportSelectionMode === 'selected_curves' ? (
            <>
              {analyzedDcrEntries.length > 0 && (
                <SeriesVisibilityBar
                  label="DCR 导出曲线"
                  items={dcrVisibilityItems}
                  visibleIds={effectiveDcrVisibleIds}
                  onToggle={(id, options) => handleDcrSeriesToggle(id, options?.solo)}
                  onSelectAll={handleDcrSelectAll}
                  onInvert={handleDcrInvert}
                  hint="与 DCR 页面对比图勾选状态实时同步"
                />
              )}
              {gittAnalyzedProfiles.length > 0 && (
                <SeriesVisibilityBar
                  label="GITT 导出曲线"
                  items={gittVisibilityItems}
                  visibleIds={effectiveGittVisibleIds}
                  onToggle={(id, options) => handleGittSeriesToggle(id, options?.solo)}
                  onSelectAll={handleGittSelectAll}
                  onInvert={handleGittInvert}
                  hint="与 GITT 页面对比图勾选状态实时同步；共同区间按已选曲线重算"
                />
              )}
              {analyzedDcrEntries.length === 0 && gittAnalyzedProfiles.length === 0 && (
                <p className="product-insight product-insight--information">
                  完成 GITT 或 DCR 数据分析后，可在此直接勾选要导出的曲线（与对比图显隐状态实时同步）。
                </p>
              )}
            </>
          ) : (
            <p className="product-insight product-insight--information">
              {`当前将导出全部已分析文件（DCR ${dcrAvailableIds.length} 个，GITT ${gittAvailableIds.length} 个），不受对比图隐藏状态影响。`}
            </p>
          )}
        </section>

        <section className="product-section">
          <div className="product-section-heading product-section-heading--toolbar">
            <div>
              <h3>OriginPro 出版级工程导出（内置多风格预设）</h3>
            </div>
            <div className="product-section-heading__actions">
              <select
                className="ecm-select ecm-select--compact"
                aria-label="Origin 导出期刊风格预设"
                value={originStylePreset}
                onChange={(e) => setOriginStylePreset(e.target.value as OriginStylePreset)}
                title={ORIGIN_STYLE_PRESET_OPTIONS.find((o) => o.value === originStylePreset)?.hint}
                disabled={isBusy}
              >
                {ORIGIN_STYLE_PRESET_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    风格: {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={() => void exportPulseOrigin('dcr')}
                disabled={dcrExportSelection.dcrSelectedCount === 0 || dcrModel.counts.eventCount === 0 || isBusy || analysisPending || settingsPending || !isTauriRuntime()}
                title={
                  dcrZeroExportSelected
                    ? '请至少勾选 1 条要导出的曲线'
                    : '导出 DCR Origin 工程：完整放电电压曲线 + 脉冲区放大电压图 + 分组柱状图 + 演变折线图'
                }
              >
                {busyAction === 'export-origin-dcr' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
                {`DCR Origin (.opju)${dcrBadge}`}
              </button>
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={() => void exportPulseOrigin('gitt')}
                disabled={gittExportSelection.gittSelectedCount === 0 || gittAnalyzedProfiles.length === 0 || isBusy || analysisPending || settingsPending || gittScopedExportPending || !isTauriRuntime()}
                title={
                  gittZeroExportSelected
                    ? '请至少勾选 1 条要导出的曲线'
                    : '导出 GITT Origin 工程：完整时间-电压 + 单脉冲三段解剖 + τ¹ᐟ²-电压 + 中值电压-D_Li（无公共电压重复图）'
                }
              >
                {busyAction === 'export-origin-gitt' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
                {`GITT Origin (.opju)${gittBadge}`}
              </button>
              <button
                type="button"
                className="product-button product-button--primary"
                onClick={() => void exportPulseOrigin('project')}
                disabled={projectExportSelection.totalSelectedCount === 0 || !hasAnyResult || isBusy || analysisPending || settingsPending || projectScopedExportPending || !isTauriRuntime()}
                title={
                  projectZeroExportSelected
                    ? '请至少勾选 1 条要导出的曲线'
                    : '在一个 Origin 工程内同时生成 GITT 与 DCR 全部数据工作簿与出版级图谱'
                }
              >
                {busyAction === 'export-origin-project' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
                {`全部 Origin (.opju)${projectBadge}`}
              </button>
            </div>
          </div>
          <p className="product-insight product-insight--information">
            当前风格：{ORIGIN_STYLE_PRESET_OPTIONS.find((o) => o.value === originStylePreset)?.hint}。导出将同步当前选定的纵/横轴口径、双向充放电拆分、两相过滤与 ASR 面积设置。
          </p>
        </section>
        {analysisPending && (
          <section className="product-callout product-callout--information"><LoaderCircle className="spinner" aria-hidden="true" /><div><strong>正在等待 {pendingCount} 个文件完成分析</strong><p>为了避免把半批数据导出为完整报告，项目汇总导出暂时锁定。</p></div></section>
        )}
        {!analysisPending && projectScopedExportPending && (
          <section className="product-callout product-callout--caution"><AlertTriangle aria-hidden="true" /><div><strong>所选导出范围内存在待确认的 GITT 参数</strong><p>请回到“项目数据”确认该曲线的材料体系与几何参数，或先取消勾选未就绪曲线。</p></div></section>
        )}
        <section className="product-report-grid">
          <article>
            <h3>DCR / HPPC 内阻汇总 · {dcrModel.counts.eventCount} 个脉冲事件</h3>
            <p>支持差分 DCR、单脉冲 DCIR 与整芯双向 HPPC，同时保留 SOC、基线 OCV、极性与早截断标记。</p>
          </article>
          <article>
            <h3>GITT 扩散汇总 · {gittAnalyzedProfiles.reduce((sum, item) => sum + item.sequenceProfile.summary.totalPulseCount, 0)} 个脉冲</h3>
            <p>支持各离子体系（D_Li⁺ / D_Na⁺ / D_Zn²⁺ / D_app）双向充放电拆分及两相平台标注；同时保留 CFₓ 兼容视图。</p>
          </article>
          <article>
            <h3>单文件审计附件 · 逐文件可复算</h3>
            <p>在右侧“详情 / 审计”中导出单文件 CSV、XLSX 或 Manifest，其中包含完整哈希和版本。</p>
          </article>
        </section>
        <section className="product-support-note">
          <ShieldCheck aria-hidden="true" />
          <p><strong>报告边界：</strong>DCR / HPPC 描述指定时间点下的脉冲表观电阻或 ASR；GITT 扩散系数严格标注几何假设与疑似两相平台范围。</p>
        </section>
      </>
    );
  };

  return (
    <div
      className="product-shell"
      onDragOver={(ev) => {
        ev.preventDefault();
      }}
      onDrop={(ev) => {
        const list = ev.dataTransfer?.files;
        if (!list || list.length === 0) return;
        const files = Array.from(list);
        const isPureRawPulse = files.every((f) => RAW_PULSE_FILE_REGEX.test(f.name));
        const isSinglePulseArchive =
          files.length === 1 && /\.(pulselab|ecmaster|gittdcr)$/i.test(files[0].name);
        if (!isPureRawPulse && !isSinglePulseArchive) {
          return;
        }
        ev.preventDefault();
        if (isSinglePulseArchive) {
          void openProject(list);
        } else {
          void importFiles(list);
        }
      }}
    >
      <a className="skip-link" href="#product-workspace">跳到主工作区</a>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {operationStatus || (analysisPending ? `正在分析 ${pendingCount} 个数据文件。` : '')}
      </div>
      <header className="product-topbar product-topbar--embedded">
        <button type="button" className="product-brand" onClick={() => selectPage('data')} aria-label="前往项目数据">
          <span className="product-brand__mark" aria-hidden="true"><Activity /></span>
          <span>
            <strong>脉冲动力学 GITT / DCR</strong>
            <small>{datasets.length > 0 ? `已加载 ${datasets.length} 个文件` : 'GITT / DCR / HPPC 工作台'}</small>
          </span>
        </button>
        <nav ref={navBarRef} className="product-navigation ecm-has-sliding-pill" aria-label="主导航">
          <SlidingIndicator metrics={navIndicator} />
          {(['data', 'dcr', 'gitt', 'report'] as const).map((item) => {
            const icon = item === 'data' ? <Database aria-hidden="true" /> : item === 'dcr' ? <Gauge aria-hidden="true" /> : item === 'gitt' ? <Microscope aria-hidden="true" /> : <Download aria-hidden="true" />;
            const navCount =
              item === 'data'
                ? datasets.length
                : item === 'dcr'
                  ? entries.filter((e) => e.classification.analysisKind === 'dcr').length
                  : item === 'gitt'
                    ? entries.filter((e) => e.classification.analysisKind === 'gitt').length
                    : 0;
            return (
              <button
                type="button"
                key={item}
                data-tab-key={item}
                className={page === item ? 'is-active' : ''}
                onClick={() => selectPage(item)}
                aria-current={page === item ? 'page' : undefined}
              >
                {icon}
                <span>{PAGE_COPY[item].label}</span>
                {navCount > 0 && <span className="product-nav-count">{navCount}</span>}
              </button>
            );
          })}
        </nav>
        <div className="product-topbar__actions">
          <input ref={fileInputRef} className="sr-only" type="file" accept=".ndax,.cex,.mpt,.csv,.txt,.tsv,.xlsx" multiple disabled={isBusy} tabIndex={-1} onChange={(event) => void importFiles(event.target.files)} />
          <input ref={projectInputRef} className="sr-only" type="file" accept=".pulselab,.ecmaster,.json,.gittdcr" disabled={isBusy} tabIndex={-1} onChange={(event) => void openProject(event.target.files)} />
          <div className="product-demo-menu" ref={demoMenuRef}>
            <button
              type="button"
              className="product-button product-button--ghost"
              aria-haspopup="menu"
              aria-expanded={demoMenuOpen}
              disabled={isBusy}
              onClick={() => setDemoMenuOpen((open) => !open)}
            >
              内置示例
              <ChevronDown aria-hidden="true" />
            </button>
            {demoMenuOpen && (
              <div className="product-demo-menu__panel" role="menu" aria-label="选择内置演示数据">
                {demoScenarios.map((scenario) => (
                  <button
                    key={scenario.id}
                    type="button"
                    role="menuitem"
                    className="product-demo-menu__item"
                    disabled={isBusy}
                    onClick={() => {
                      setDemoMenuOpen(false);
                      loadDemoScenario(scenario.id);
                    }}
                  >
                    <strong>{scenario.title}</strong>
                    <span>{scenario.analysisKind === 'dcr' ? 'DCR / HPPC' : 'GITT'}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            className="product-button product-button--secondary"
            onClick={() => projectInputRef.current?.click()}
            aria-label="打开单模块 .pulselab 归档"
            title="打开单模块 .pulselab 归档（全工作台工程请用左侧栏「打开工程」）"
            disabled={isBusy}
          >
            <FolderOpen aria-hidden="true" />打开归档
          </button>
          {datasets.length > 0 && (
            <button
              type="button"
              className="product-button product-button--secondary"
              onClick={() => void saveProject()}
              aria-label="保存单模块 .pulselab 归档"
              title="保存单模块 .pulselab 归档（全工作台工程请用左侧栏「保存工程」）"
              disabled={isBusy}
            >
              <Save aria-hidden="true" />保存归档
            </button>
          )}
          <button type="button" className="product-button product-button--primary" onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
            {busyAction === 'import' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <FilePlus2 aria-hidden="true" />}
            {busyAction === 'import' ? '正在导入' : '导入脉冲数据'}
          </button>
        </div>
      </header>

      {isBusy && <div className="product-operation-bar"><LoaderCircle className="spinner" aria-hidden="true" /><span>{operationStatus || '正在处理…'}</span></div>}
      {!onNotify && notice && <div className="product-notice" role="status"><Info aria-hidden="true" /><span>{notice}</span><button type="button" onClick={() => setNotice(null)} aria-label="关闭通知"><X aria-hidden="true" /></button></div>}

      <div className="product-main" id="product-workspace" aria-busy={isBusy || analysisPending || settingsPending}>
        <div key={page} className="ecm-view-panel">
          {page === 'data' && renderDataPage()}
          {page === 'dcr' && renderDcrPage()}
          {page === 'gitt' && renderGittPage()}
          {page === 'report' && renderReportPage()}
        </div>
      </div>

      {pendingRemovalIds !== null && <FileRemovalDialog count={pendingRemovalIds.size}
        onCancel={() => setPendingRemovalIds(null)} onConfirm={confirmRemoveDatasets} />}

      {auditPresence.mounted && selectedEntry && (
        <>
          <div
            className={`product-audit-backdrop is-${auditPresence.phase}`}
            style={auditPresence.phase === 'exit' ? { pointerEvents: 'none' } : undefined}
            aria-hidden="true"
            onClick={() => {
              setAuditOpen(false);
              setAuditFocus(null);
            }}
          />
          <aside
            className={`product-audit-drawer is-${auditPresence.phase}`}
            aria-label="详情与审计"
            aria-hidden={auditPresence.phase === 'exit' || undefined}
            ref={(el) => {
              if (el) {
                (el as HTMLElement & { inert: boolean }).inert = auditPresence.phase === 'exit';
              }
            }}
          >
            <div className="product-audit-drawer__header">
              <div><h2>{shortFileName(selectedEntry.loaded.fileName, 38)}</h2></div>
              <button
                ref={auditCloseBtnRef}
                type="button"
                className="product-icon-button"
                onClick={() => { setAuditOpen(false); setAuditFocus(null); }}
                aria-label="关闭详情"
              >
                <X aria-hidden="true" />
              </button>
            </div>
            {selectedEntry.pending ? (
              <div className="product-loading product-loading--drawer"><LoaderCircle className="spinner" aria-hidden="true" /><p>正在生成该文件的科学结果…</p></div>
            ) : selectedEntry.error ? (
              <section className="product-callout product-callout--danger">
                <AlertTriangle aria-hidden="true" />
                <div style={{ flex: 1 }}>
                  <strong>分析没有完成</strong>
                  <p>{selectedEntry.error}</p>
                </div>
                <button
                  type="button"
                  className="product-button product-button--secondary"
                  onClick={() => retryKeys([selectedEntry.cacheKey])}
                >
                  <RotateCcw aria-hidden="true" />
                  重试计算
                </button>
              </section>
            ) : selectedEntry.analysis ? (
              <>
                <section className="product-audit-summary">
                  <StatusBadge kind="approval" value={selectedEntry.classification.independentQualificationState} />
                  <StatusBadge kind="approval" value="provisional" />
                  <p>{selectedEntry.classification.analysisKind === 'dcr' ? 'DCR / HPPC 按目标采样点直接计算；诊断信息不替代原始数值。' : 'GITT 按 WH 端点公式直接输出；模型诊断与两相平台标记不隐藏原始计算结果。'}</p>
                </section>

                {focusedDcrPoint && (
                  <section className="product-audit-focus">
                    <h3>
                      {focusedDcrPoint.displayLabel} · {formatResistance(focusedDcrPoint.reportedResistanceOhm)}
                      {focusedDcrPoint.reportedResistanceOhm === null && focusedDcrPoint.auditCandidateResistanceOhm !== null
                        ? `（未纳入正式值，审计候选 ${formatResistance(focusedDcrPoint.auditCandidateResistanceOhm)}）`
                        : ''}
                    </h3>
                    <dl>
                      <div><dt>产品状态</dt><dd>{pointStateLabel(focusedDcrPoint.state)}</dd></div>
                      <div><dt>科学计算状态</dt><dd>{sciCalculationStateLabel(focusedDcrPoint.calculationState)}</dd></div>
                      <div><dt>诊断</dt><dd>{sciQcStatusLabel(focusedDcrPoint.qcStatus)}</dd></div>
                      <div><dt>实际采样</dt><dd>{formatSeconds(focusedDcrPoint.actualElapsedFromTransitionS)}</dd></div>
                    </dl>
                    {focusedDcrPoint.qcCodes.length > 0 && <code>{focusedDcrPoint.qcCodes.join(' · ')}</code>}
                  </section>
                )}

                {focusedGittResult && (
                  <section className="product-audit-focus">
                    <h3>脉冲 / Qref：{formatPercent(focusedGittResult.pulseCapacityFraction)}</h3>
                    <dl>
                      <div><dt>脉冲时长</dt><dd>{formatSeconds(focusedGittResult.pulseDurationS)}</dd></div>
                      <div><dt>文件结束原因</dt><dd>{newareTerminationLabel(focusedGittUniversalEvent?.programEvent?.termination ?? focusedGittUniversalEvent?.pulseProfile?.termination, focusedGittUniversalEvent?.sequenceProfile.isCfxComparative ?? true)}</dd></div>
                      <div><dt>后静置</dt><dd>{newareRestLabel(focusedGittUniversalEvent?.programEvent?.postRestState ?? focusedGittUniversalEvent?.pulseProfile?.postRestState, focusedGittUniversalEvent?.sequenceProfile.isCfxComparative ?? true)}</dd></div>
                      <div><dt>序列归属</dt><dd>{focusedGittUniversalEvent?.cfxPulse ? cfxGittEventLabel(focusedGittUniversalEvent.cfxPulse.eventClassification) : focusedGittUniversalEvent?.pulseProfile ? universalProtocolLabel(focusedGittUniversalEvent.pulseProfile.protocolStatus) : '—'}</dd></div>
                      <div><dt>WH 手算法结果</dt><dd>{formatScientific(focusedGittResult.metricValueCm2PerS)}</dd></div>
                      <div><dt>两相平台标志</dt><dd>{focusedGittResult.twoPhasePlateauSuspected ? '疑似两相平坦区' : '单相或渐变区'}</dd></div>
                      <div><dt title="脉冲开启带符号瞬态跃变 E(t0⁺) − E_pre（充电为正、放电为负）">瞬态 iR 压降</dt><dd>{focusedGittUniversalEvent?.pulseProfile?.irDropMv !== null && focusedGittUniversalEvent?.pulseProfile?.irDropMv !== undefined ? `${formatNumber(focusedGittUniversalEvent.pulseProfile.irDropMv, 4)} mV` : '—'}</dd></div>
                      <div><dt title="非欧姆极化增量 |ΔEₜ − ΔEs|">扩散极化 η_diff</dt><dd>{focusedGittUniversalEvent?.pulseProfile?.polarizationOverpotentialMv !== null && focusedGittUniversalEvent?.pulseProfile?.polarizationOverpotentialMv !== undefined ? `${formatNumber(focusedGittUniversalEvent.pulseProfile.polarizationOverpotentialMv, 4)} mV` : '—'}</dd></div>
                      <div><dt>表观脉冲电阻 R_app</dt><dd>{formatResistance(focusedGittUniversalEvent?.pulseProfile?.apparentPulseResistanceOhm)}</dd></div>
                      <div><dt>Pulse t=0（loaded）</dt><dd>{formatPotential(focusedGittResult.pulseT0VoltageV)}</dd></div>
                      <div><dt>Pulse end</dt><dd>{formatPotential(focusedGittResult.pulseEndVoltageV)}</dd></div>
                      <div><dt>ΔEₜ</dt><dd>{formatPotential(focusedGittResult.deltaEtV)}</dd></div>
                      <div><dt>ΔEs</dt><dd>{formatPotential(focusedGittResult.deltaEsV)}</dd></div>
                      <div><dt>辅助拟合 R²</dt><dd>{focusedGittResult.fitDiagnostics.rSquared?.toFixed(5) ?? '—'}</dd></div>
                      <div><dt>模型适用性</dt><dd>{modelApplicabilityLabel(focusedGittResult.modelApplicability)}</dd></div>
                      <div><dt>解释范围</dt><dd>{interpretationScopeLabel(focusedGittResult.interpretationScope)}</dd></div>
                      <div><dt>Endpoint QC</dt><dd>{sciQcStatusLabel(focusedGittResult.primaryEndpointQcStatus)}</dd></div>
                      <div>
                        <dt>
                          {focusedGittResult.activeAuxiliarySlopeWindowId
                            ? `早期 √t 辅助斜率 QC (${focusedGittResult.activeAuxiliarySlopeWindowId})`
                            : 'CFx10s QC'}
                        </dt>
                        <dd>{sciQcStatusLabel(focusedGittResult.auxiliarySlopeQcStatus ?? focusedGittResult.cfx10SlopeQcStatus)}</dd>
                      </div>
                      {focusedGittResult.sphericalFoBoundaryExceeded !== undefined && (
                        <div><dt>球形短时 Fo 筛查</dt><dd>{focusedGittResult.sphericalFoBoundaryExceeded ? '超出边界 (Fo > 0.05，中位数已剔除)' : '处于短时边界内'}</dd></div>
                      )}
                      <div><dt>主比较资格</dt><dd>{primaryComparisonLabel(focusedGittUniversalEvent?.pulseProfile?.primaryComparisonEligibility ?? focusedGittResult.primaryComparisonEligibility)}</dd></div>
                      <div><dt>兼容诊断状态</dt><dd>{sciQcStatusLabel(focusedGittResult.qcStatus)}</dd></div>
                    </dl>
                    {focusedGittResult.qcCodes.length > 0 && <code>{focusedGittResult.qcCodes.join(' · ')}</code>}
                    {(focusedGittResult.primaryEndpointQcReasons.length > 0 || (focusedGittResult.auxiliarySlopeQcReasons ?? focusedGittResult.cfx10SlopeQcReasons).length > 0) && (
                      <details className="product-audit-details">
                        <summary>查看 QC 原因、值和阈值</summary>
                        <code>{JSON.stringify([...focusedGittResult.primaryEndpointQcReasons, ...(focusedGittResult.auxiliarySlopeQcReasons ?? focusedGittResult.cfx10SlopeQcReasons)], null, 2)}</code>
                      </details>
                    )}
                  </section>
                )}

                <section className="product-audit-trace">
                  <div className="product-section-heading"><div><h3>原始电压与电流</h3></div><span>{selectedEntry.loaded.canonical.rows.length.toLocaleString('zh-CN')} 条记录</span></div>
                  <TimelinePlot rows={selectedEntry.loaded.canonical.rows} />
                </section>

                <details className="product-audit-details">
                  <summary>查看全部计算结果与高级诊断</summary>
                  {selectedEntry.classification.analysisKind === 'dcr' && <label className="product-check"><input type="checkbox" checked={showAuditCandidates} onChange={(event) => setShowAuditCandidates(event.target.checked)} />显示无法正式报告的诊断候选值</label>}
                  <ResultsTable dcrResults={selectedEntry.analysis.dcrResults} gittResults={selectedEntry.analysis.gittResults} showAuditCandidates={showAuditCandidates} />
                </details>

                <details className="product-audit-details">
                  <summary>来源、哈希与版本</summary>
                  <dl className="product-provenance-list">
                    <div><dt>Source</dt><dd title={selectedEntry.loaded.canonical.sourceFileHash}>{shortHash(selectedEntry.loaded.canonical.sourceFileHash)}</dd></div>
                    <div><dt>Canonical</dt><dd title={selectedEntry.loaded.canonical.canonicalDatasetHash}>{shortHash(selectedEntry.loaded.canonical.canonicalDatasetHash)}</dd></div>
                    <div><dt>Config</dt><dd title={selectedEntry.analysis.configHash}>{shortHash(selectedEntry.analysis.configHash)}</dd></div>
                    <div><dt>Result</dt><dd title={selectedEntry.analysis.resultHash}>{shortHash(selectedEntry.analysis.resultHash)}</dd></div>
                    <div><dt>Algorithm</dt><dd>{selectedEntry.analysis.versions.algorithmId} {selectedEntry.analysis.versions.algorithmVersion}</dd></div>
                    <div><dt>Diagnostic policy</dt><dd>{selectedEntry.analysis.versions.qcPolicyId}</dd></div>
                  </dl>
                </details>
                <div className="product-audit-actions">
                  <button type="button" className="product-button product-button--secondary" onClick={() => void exportSelectedCsv()} disabled={isBusy}><Download aria-hidden="true" />CSV</button>
                  <button type="button" className="product-button product-button--secondary" onClick={() => void exportSelectedXlsx()} disabled={isBusy}><Download aria-hidden="true" />XLSX</button>
                  <button type="button" className="product-button product-button--secondary" onClick={() => void exportManifest()} disabled={isBusy}><Hash aria-hidden="true" />Manifest</button>
                </div>
              </>
            ) : (
              <section className="product-callout product-callout--information"><Info aria-hidden="true" /><div><strong>尚无科学结果</strong><p>当前文件尚未匹配到已支持的协议，或分析尚未请求。</p></div></section>
            )}
          </aside>
        </>
      )}
    </div>
  );
}

export default PulseWorkbench;

