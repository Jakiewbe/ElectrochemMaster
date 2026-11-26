import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Database,
  Download,
  FileArchive,
  FilePlus2,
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
import type { NotifyOptions } from '../App';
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
  type WorkbenchRecipeV1,
} from '../app/recipe';
import type {
  CfxRecipeMaterialProfileIdV1,
  MinimalRecipeAutoResolvedV1,
  RecipeGeometryInputModeV1,
} from '../product/recipe';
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
import { isUnifiedProjectFileName } from '../eis/unifiedProject';
import {
  DCR_PLOT_TIME_MINUTES_V1,
  buildDirectDcrPlotRowsV1,
  downsampleDcrOverviewPointsV1,
  prepareDcrTraceRowsV1,
  resolveDcrPulseZoomWindowMinV1,
} from '../app/dcrPlotExport';
import { buildDirectGittPlotRowsV1 } from '../app/gittPlotExport';
import { buildReportSheets, type ReportRowV1, type ReportSheetInputV1 } from '../app/reportExport';
import { canonicalizeScientificJson } from '../science/hash';
import { createCf1MaterialPreset } from '../science/material';
import { summarizeProjectAnalysisStatusV1 } from '../product/projectStatus';
import {
  DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1,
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
  isCfxDisplayComparisonPointEligible,
  isWhVoltageMetricPointEligible,
  rowsThroughCfxMedianVoltageFloor,
  visibleGittOverviewEntryIds,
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
type GittEventFilter = 'all' | 'main' | 'cutoff' | 'rest';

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

type GittLiteratureProfileEntry = {
  entry: BatchAnalysisEntryV1;
  program: CfxLiterature1200sAnalysisV1['programExecution'];
  profile: CfxLiterature1200sAnalysisV1['comparativeProfile'];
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
  if (fact.id === 'cf1_density_reference_2_25_g_per_cm3') return `${numeric} g/cm³`;
  if (fact.id === 'material_density_user_override') return `${numeric} g/cm³`;
  if (fact.id === 'material_molar_mass_user_override') return `${numeric} g/mol`;
  if (fact.id === 'cf1_theoretical_capacity_865_mah_per_g') return `${numeric} mAh/g`;
  if (fact.id === 'electrode_diameter_project_value') return `${numeric} mm`;
  if (fact.id === 'electrode_area_project_value') return `${numeric} cm²`;
  if (fact.id === 'neware_active_mass_metadata') return `${numeric} mg`;
  if (fact.id === 'active_mass_user_override') return `${numeric} mg`;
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

function newareTerminationLabel(termination: string | null | undefined): string {
  if (termination === 'time_limit_reached') return '达到 1200 s 上限';
  if (termination === 'stop_voltage_terminated') return '触发 1.5 V 截止';
  if (termination === 'unknown_early_termination') return '提前结束，原因未知';
  return '未识别程序证据';
}

function newareRestLabel(postRestState: string | null | undefined): string {
  if (postRestState === 'completed_standard_rest') return '4 h 静置完成';
  if (postRestState === 'file_end_truncated') return '文件末尾静置截断';
  if (postRestState === 'ended_before_standard_rest') return '静置未达到 4 h';
  return '后静置缺失';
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
  // `recipe` is a draft. A GITT worker sees it only after pressing Confirm; persist geometry/material defaults cleanly.
  const [recipe, setRecipe] = useState<WorkbenchRecipeV1>(() => {
    try {
      const saved = window.localStorage?.getItem('ecm.pulseRecipe.v1');
      if (saved) return { ...createDefaultWorkbenchRecipe(), ...JSON.parse(saved) };
    } catch {
      // Ignore storage error
    }
    return createDefaultWorkbenchRecipe();
  });
  const [analysisRecipe, setAnalysisRecipe] = useState<WorkbenchRecipeV1>(() => recipe);

  useEffect(() => {
    try {
      window.localStorage?.setItem('ecm.pulseRecipe.v1', JSON.stringify(recipe));
    } catch {
      // Ignore storage error
    }
  }, [recipe]);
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
  const [dcrMetric, setDcrMetric] = useState<DcrBatchPointKeyV1>('terminal');
  const [dcrFilter, setDcrFilter] = useState<DcrFilter>('all');
  const [dcrShowAllFiles, setDcrShowAllFiles] = useState(true);
  const [dcrTraceWindow, setDcrTraceWindow] = useState<'full' | 'pulse_zoom'>('full');
  const [dcrTrimInitialRest, setDcrTrimInitialRest] = useState(true);
  const [gittEventFilter, setGittEventFilter] = useState<GittEventFilter>('main');
  const [gittVoltageMetricReverseY, setGittVoltageMetricReverseY] = useState(true);
  const [gittShowAllFiles, setGittShowAllFiles] = useState(true);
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
    () => entries.map((entry) => ({
      entry,
      plan: buildDatasetRecipePlan(entry.loaded.canonical, entry.classification, recipe),
    })),
    [entries, recipe],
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

  // Auto-commit non-blocking GITT recipe adjustments after short debounce while keeping blocking conflicts explicit
  useEffect(() => {
    if (
      gittDraftRecipePlans.length === 0 ||
      blockedGittDraftRecipePlans.length > 0 ||
      !recipeHasUncommittedChanges
    ) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setAnalysisRecipe(recipe);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    gittDraftRecipePlans.length,
    blockedGittDraftRecipePlans.length,
    recipeHasUncommittedChanges,
    recipe,
  ]);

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
    page === 'data' && selectedGittDraftRecipePlan ? recipe.geometryInputMode : null,
    [page, selectedGittDraftRecipePlan?.entry.loaded.id],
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
        ? [{ dataset: entry.loaded, analysis: entry.analysis }]
        : []
    )),
    [entries],
  );
  const dcrModel = useMemo(
    () => buildDcrBatchWorkbenchViewModelV1(dcrInputs),
    [dcrInputs],
  );

  const gittLiteratureProfiles = useMemo<GittLiteratureProfileEntry[]>(
    () => entries.flatMap((entry) => {
      const cfxLiterature1200s = entry.analysis?.cfxLiterature1200s ?? null;
      if (entry.classification.analysisKind !== 'gitt' || cfxLiterature1200s === null) return [];
      return [{
        entry,
        program: cfxLiterature1200s.programExecution,
        profile: cfxLiterature1200s.comparativeProfile,
      }];
    }),
    [entries],
  );

  const selectedGittLiteratureProfile = useMemo(
    () => gittLiteratureProfiles.find(({ entry }) => entry.loaded.id === selectedEntry?.loaded.id)
      ?? gittLiteratureProfiles[0]
      ?? null,
    [gittLiteratureProfiles, selectedEntry],
  );

  const gittAvailableIds = useMemo(
    () => gittLiteratureProfiles.map((x) => x.entry.loaded.id),
    [gittLiteratureProfiles],
  );

  useEffect(() => {
    if (!gittAutoShownMultiRef.current && gittLiteratureProfiles.length >= 2) {
      gittAutoShownMultiRef.current = true;
      setGittShowAllFiles(true);
    }
  }, [gittLiteratureProfiles.length]);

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

  const gittVisibilityItems = useMemo<SeriesVisibilityItem[]>(
    () => gittLiteratureProfiles.map(({ entry }) => {
      const materialLabel = entry.resolvedSettings?.recipeMaterialProfileId === 'mod_cf1_reference'
        ? 'Mod-CFₓ'
        : 'CFₓ';
      return {
        id: entry.loaded.id,
        label: `${materialLabel} · ${shortFileName(entry.loaded.fileName, 26)}`,
        fullTitle: entry.loaded.fileName,
        color: entry.loaded.displayColor ?? '#44B6C6',
      };
    }),
    [gittLiteratureProfiles],
  );

  const gittOverviewPoints = useMemo<BatchTrendPoint[]>(
    () => {
      const visibleEntryIds = new Set(visibleGittOverviewEntryIds(
        gittAvailableIds,
        selectedGittLiteratureProfile?.entry.loaded.id ?? selectedEntry?.loaded.id ?? null,
        gittShowAllFiles,
      ));
      return gittLiteratureProfiles.filter(({ entry }) => visibleEntryIds.has(entry.loaded.id)).flatMap(({ entry, program, profile }) => {
      const materialLabel = entry.resolvedSettings?.recipeMaterialProfileId === 'mod_cf1_reference'
        ? 'Mod-CFₓ'
        : 'CFₓ';
      const seriesColor = entry.loaded.displayColor;
      const seriesLabel = `${materialLabel} · ${entry.loaded.fileName}`;
      const retainedRows = rowsThroughCfxMedianVoltageFloor(
        entry.loaded.canonical.rows,
        program,
        profile,
      );
      const rowById = new Map(retainedRows.map((row) => [row.rowId, row]));
      const stepInfoById = new Map<string, { pulseId: string; order: number; phaseLabel: string }>();
      for (const ev of program.allEvents) {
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
    [gittAvailableIds, gittLiteratureProfiles, gittShowAllFiles, selectedEntry?.loaded.id, selectedGittLiteratureProfile?.entry.loaded.id],
  );

  const gittVoltageMetricPoints = useMemo<BatchTrendPoint[]>(
    () => {
      const visibleEntryIds = new Set(visibleGittOverviewEntryIds(
        gittAvailableIds,
        selectedGittLiteratureProfile?.entry.loaded.id ?? selectedEntry?.loaded.id ?? null,
        gittShowAllFiles,
      ));
      return gittLiteratureProfiles.filter(({ entry }) => visibleEntryIds.has(entry.loaded.id)).flatMap(({ entry, profile }) => {
        const pulseById = new Map(profile.pulses.map((pulse) => [pulse.sourcePulseId, pulse]));
      const materialLabel = entry.resolvedSettings?.recipeMaterialProfileId === 'mod_cf1_reference'
        ? 'Mod-CFₓ'
        : 'CFₓ';
      const seriesColor = entry.loaded.displayColor;
      const seriesLabel = `${materialLabel} · ${entry.loaded.fileName}`;
      return (entry.analysis?.gittResults ?? []).flatMap((result) => {
        const pulse = pulseById.get(result.pulseId);
        const voltageV = result.medianVoltageV;
        const candidate = result.metricValueCm2PerS;
        const endpointPoint = (
          !isCfxDisplayComparisonPointEligible(pulse) ||
          pulse === undefined ||
          voltageV === null ||
          candidate === null ||
          !isWhVoltageMetricPointEligible(result)
        )
          ? []
          : [{
            id: result.pulseId,
            x: voltageV,
            y: candidate,
            label: `${seriesLabel} · Endpoint · 脉冲 ${pulse.sourceOrder}`,
            seriesLabel: `${seriesLabel} · Endpoint WH`,
            seriesId: entry.loaded.id,
            seriesColor,
            seriesOrder: pulse.sourceOrder,
            state: 'neutral' as const,
            tooltipTitle: seriesLabel,
            tooltipRows: [
              { label: '脉冲序号', value: `#${pulse.sourceOrder}` },
              { label: '中值电压', value: `${voltageV.toFixed(4)} V` },
              { label: 'D_Li (WH)', value: `${formatScientific(candidate)} cm²·s⁻¹` },
              ...(result.deltaEsV !== null && result.deltaEtV !== null
                ? [{
                  label: 'ΔEs / ΔEt',
                  value: `${(result.deltaEsV * 1000).toFixed(2)} / ${(result.deltaEtV * 1000).toFixed(2)} mV`,
                }]
                : []),
            ],
            tooltipHint: '点击切换上方单脉冲过程图',
          }];
        return endpointPoint;
      });
      });
    },
    [gittAvailableIds, gittLiteratureProfiles, gittShowAllFiles, selectedEntry?.loaded.id, selectedGittLiteratureProfile?.entry.loaded.id],
  );

  const selectedMetricSpec = DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1;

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

  const dcrVisibilityItems = useMemo<SeriesVisibilityItem[]>(
    () => analyzedDcrEntries.map((entry) => ({
      id: entry.loaded.id,
      label: shortFileName(entry.loaded.fileName, 28),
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

  const selectedDcrEntry = useMemo(
    () => analyzedDcrEntries.find((entry) => entry.loaded.id === selectedEntry?.loaded.id)
      ?? analyzedDcrEntries[0]
      ?? null,
    [analyzedDcrEntries, selectedEntry?.loaded.id],
  );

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
      const prepared = prepareDcrTraceRowsV1(entry.loaded.canonical.rows, {
        trimInitialRest: dcrTrimInitialRest,
      });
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

      // Build step-level phase labels & clickable DCR event map for rich hover tooltips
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
        const terminalPt = ev.points.find((p) => p.key === 'terminal');
        const dcrText = terminalPt?.reportedResistanceOhm !== null && terminalPt?.reportedResistanceOhm !== undefined
          ? ` · DCR ${formatResistance(terminalPt.reportedResistanceOhm)}`
          : '';
        stepMetaById.set(largeStepId, {
          label: `脉冲 #${orderNum}（大电流脉冲放电${dcrText}）`,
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
            : '末段恒流放电';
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
  }, [analyzedDcrEntries, dcrEventOrderByKey, dcrModel.events, dcrShowAllFiles, dcrTraceWindow, dcrTrimInitialRest, effectiveDcrVisibleIds, selectedDcrEntry]);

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

  const dcrTrendPoints = useMemo<BatchTrendPoint[]>(() => {
    const colorByDatasetId = new Map(entries.map((entry) => [entry.loaded.id, entry.loaded.displayColor]));
    return dcrPlotCandidateEvents.map((event, fallbackIdx) => {
      const index = dcrEventOrderByKey.get(event.eventKey) ?? (fallbackIdx + 1);
      const timeMin = DCR_PLOT_TIME_MINUTES_V1[index - 1] ?? (350 + (index - 4) * 100);
      const point = event.points.find((candidate) => candidate.key === dcrMetric);
      return {
        id: `${event.eventKey}:${dcrMetric}`,
        x: timeMin,
        y: point?.reportedResistanceOhm ?? null,
        label: `${shortFileName(event.dataset.fileName, 34)} · 脉冲 ${index} (${timeMin} min)`,
        seriesLabel: shortFileName(event.dataset.fileName, 26),
        seriesId: event.dataset.datasetId,
        seriesColor: colorByDatasetId.get(event.dataset.datasetId),
        state: pointStateForTrend(point?.state ?? 'missing'),
        tooltipTitle: shortFileName(event.dataset.fileName, 34),
        tooltipRows: [
          { label: '比较时间点', value: `${timeMin} min（脉冲 #${index}）` },
          { label: selectedMetricSpec.displayLabel, value: formatResistance(point?.reportedResistanceOhm) },
          { label: '状态', value: pointStateLabel(point?.state ?? 'missing') },
          ...(point?.actualElapsedFromTransitionS !== null && point?.actualElapsedFromTransitionS !== undefined
            ? [{ label: '实际采样', value: formatSeconds(point.actualElapsedFromTransitionS) }]
            : []),
        ],
        tooltipHint: '点击打开脉冲审计详情',
      };
    });
  }, [dcrEventOrderByKey, dcrMetric, dcrPlotCandidateEvents, entries, selectedMetricSpec.displayLabel]);

  const handleGittSeriesToggle = (id: string, solo = false) => {
    const next = applySeriesSelectionActionV1(
      effectiveGittVisibleIds,
      gittAvailableIds,
      solo ? { type: 'solo', id } : { type: 'toggle', id },
    );
    gittKnownIdsRef.current = new Set(gittAvailableIds);
    setGittVisibleIds(next);
    if (next.size > 0) {
      const currentGittId = selectedGittLiteratureProfile?.entry.loaded.id ?? null;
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
    const currentGittId = selectedGittLiteratureProfile?.entry.loaded.id ?? null;
    if (next.size > 0 && (currentGittId === null || !next.has(currentGittId))) {
      const firstVisible = gittAvailableIds.find((candidateId) => next.has(candidateId));
      if (firstVisible) {
        setSelectedId(firstVisible);
        setSelectedGittPulseId(null);
      }
    }
  };

  const handleDcrSeriesToggle = (id: string, solo = false) => {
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

  const focusedGittLiteratureEvent = useMemo(() => {
    if (auditFocus?.pulseId === undefined || selectedEntry === null) return null;
    const profileEntry = gittLiteratureProfiles.find(
      (candidate) => candidate.entry.loaded.id === selectedEntry.loaded.id,
    );
    if (!profileEntry) return null;
    return {
      programEvent: profileEntry.program.allEvents.find(
        (event) => event.sourcePulseId === auditFocus.pulseId,
      ) ?? null,
      profilePulse: profileEntry.profile.pulses.find(
        (pulse) => pulse.sourcePulseId === auditFocus.pulseId,
      ) ?? null,
    };
  }, [auditFocus?.pulseId, gittLiteratureProfiles, selectedEntry]);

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

  const setRecipeDiameterMm = (rawValue: string) => {
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    setRecipe((current) => ({
      ...current,
      electrodeDiameterMm: Number.isFinite(value) ? value : null,
    }));
  };

  const setRecipeAreaCm2 = (rawValue: string) => {
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    setRecipe((current) => ({
      ...current,
      electrodeAreaCm2: Number.isFinite(value) ? value : null,
    }));
  };

  const setRecipeGeometryInputMode = (inputMode: RecipeGeometryInputModeV1) => {
    setRecipe((current) => {
      if (inputMode === current.geometryInputMode) return current;
      if (inputMode === 'area') {
        const derivedArea = current.electrodeAreaCm2 ?? (
          current.electrodeDiameterMm === null
            ? null
            : Math.PI * (current.electrodeDiameterMm / 20) ** 2
        );
        return { ...current, geometryInputMode: inputMode, electrodeAreaCm2: derivedArea };
      }
      const derivedDiameterMm = current.electrodeDiameterMm ?? (
        current.electrodeAreaCm2 === null
          ? null
          : 20 * Math.sqrt(current.electrodeAreaCm2 / Math.PI)
      );
      return { ...current, geometryInputMode: inputMode, electrodeDiameterMm: derivedDiameterMm };
    });
  };

  const setRecipeActiveMassOverrideMg = (sourceFileHash: string, rawValue: string) => {
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    updateRecipeSelection(sourceFileHash, {
      activeMassOverrideMg: Number.isFinite(value) ? value : null,
    });
  };

  const setRecipeMaterialParameter = (
    profileId: CfxRecipeMaterialProfileIdV1,
    field: 'densityGPerCm3' | 'molarMassGPerMol',
    rawValue: string,
  ) => {
    const trimmed = rawValue.trim();
    const value = trimmed === '' ? null : Number(trimmed);
    setRecipe((current) => ({
      ...current,
      materialParametersByProfileId: {
        ...current.materialParametersByProfileId,
        [profileId]: {
          densityGPerCm3:
            current.materialParametersByProfileId[profileId]?.densityGPerCm3 ?? null,
          molarMassGPerMol:
            current.materialParametersByProfileId[profileId]?.molarMassGPerMol ?? null,
          [field]: Number.isFinite(value) ? value : null,
        },
      },
    }));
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
    notifyUser(`已确认 ${gittDraftRecipePlans.length} 个 GITT 文件的最小实验配方；正在按每个文件的已确认事实进行分析。`, 'ok');
  };

  const renderGittRecipeSetup = () => {
    const selected = selectedGittDraftRecipePlan;
    if (selected === null) return null;
    const { entry, plan } = selected;
    const selection = recipe.datasetSelectionsBySourceFileHash[plan.sourceFileHash] ?? null;
    const hasBlocking = plan.blocking.length > 0;
    const recipeChangedSinceAnalysis = recipeHasUncommittedChanges;
    const hasPreviousAnalysis = entry.analysis !== null;
    const analysisIsCurrent =
      hasPreviousAnalysis && entry.recipePlan.readyToAnalyze && !recipeChangedSinceAnalysis;
    const requiredQuestions = plan.questions.filter((question) => question.required);
    const blockingCodes = new Set(plan.blocking.map((blocking) => blocking.code));
    const materialProfileId = plan.resolved.material?.profileId
      ?? selection?.materialConfirmation?.profileId
      ?? null;
    const materialPreset = plan.resolved.material?.preset ?? null;
    const materialParameters = materialProfileId === null
      ? null
      : recipe.materialParametersByProfileId[materialProfileId] ?? null;
    const activeMassMg = selection?.activeMassOverrideMg
      ?? (plan.resolved.activeMassG === null ? null : plan.resolved.activeMassG * 1000);
    const densityGPerCm3 = materialParameters?.densityGPerCm3
      ?? materialPreset?.densityGPerCm3
      ?? null;
    const molarMassGPerMol = materialParameters?.molarMassGPerMol
      ?? materialPreset?.molarMassGPerMol
      ?? null;
    const automaticFacts = plan.autoResolved.filter((item) => ![
      'cf1_density_reference_2_25_g_per_cm3',
      'material_density_user_override',
      'material_molar_mass_user_override',
      'electrode_diameter_project_value',
      'electrode_area_project_value',
      'active_mass_user_override',
    ].includes(item.id));

    return (
      <section className="product-section product-recipe" aria-label="GITT 实验参数">
        <div className="product-section-heading">
          <div>
            <h3>{hasBlocking ? '确认用于计算的实验参数' : 'GITT 分析参数已就绪'}</h3>
          </div>
          <span>{entry.loaded.fileName}</span>
        </div>

        <div className="product-recipe__batch-mass" aria-label="批量 GITT 文件活性物质质量">
          <label className="product-recipe__system">
            <input type="checkbox" checked={recipe.cfxSystem === true} disabled={isBusy}
              onChange={(event) => setRecipe((current) => ({ ...current, cfxSystem: event.target.checked }))} />
            <span><strong>本项目为 CFx 体系</strong><small>不同样品文件名仅用于区分电极批次，统一使用 CFx 参考参数；取消后不套用 CFx GITT 模型。旧项目需明确确认。</small></span>
          </label>
          <div>
            <strong>批量文件的活性物质质量分别计算</strong>
            <p>每个 NDAX 文件独立使用自己的质量；该质量只进入对应文件的 qref 和 WH 归一化，不会在多个文件之间取平均。</p>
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
                  title="切换到此文件并确认它的活性物质质量"
                >
                  <span>
                    <strong title={fileEntry.loaded.fileName}>{fileEntry.loaded.fileName}</strong>
                    <small>{filePlan.resolved.activeMassSourceId === null ? '质量待确认' : `来源：${filePlan.resolved.activeMassSourceId}`}</small>
                  </span>
                  <b>{fileMassMg === null ? '待确认' : `${formatNumber(fileMassMg, 6)} mg`}</b>
                </button>
              );
            })}
          </div>
        </div>

        <div className="product-recipe__layout">
          <div className="product-recipe__facts">
            <strong>软件自动识别</strong>
            <ul>
              {automaticFacts.map((item) => (
                <li key={item.id}>
                  <span>{item.label}</span>
                  <b>{formatRecipeFactValue(item)}</b>
                </li>
              ))}
            </ul>
            <p>
              CFₓ 体系按 WH 平面端点口径输出；结果用于同条件比较，不标注为本征固相扩散系数。
            </p>
          </div>

          <div className="product-recipe__questions">
            {requiredQuestions.map((question) => {
              if (question.id === 'confirm_material_profile') {
                return <p key={question.id}>请在上方确认是否为 CFx 体系；不再根据文件名要求单独选择材料子型。</p>;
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
                  <strong>可确认或修改的物理参数</strong>
                  <p>软件提供已识别值和材料默认值；这些是实际参与计算的参数。</p>
                </div>
                <span>不确定度与仪器误差不在此处填写</span>
              </div>

              <div
                ref={geometryModeRef}
                className="product-recipe__geometry-mode ecm-has-sliding-pill"
                role="group"
                aria-label="极片几何输入方式"
              >
                <SlidingIndicator metrics={geometryIndicator} />
                <button
                  type="button"
                  data-tab-key="diameter"
                  className={recipe.geometryInputMode === 'diameter' ? 'is-active' : ''}
                  onClick={() => setRecipeGeometryInputMode('diameter')}
                  aria-pressed={recipe.geometryInputMode === 'diameter'}
                >
                  按圆片直径
                </button>
                <button
                  type="button"
                  data-tab-key="area"
                  className={recipe.geometryInputMode === 'area' ? 'is-active' : ''}
                  onClick={() => setRecipeGeometryInputMode('area')}
                  aria-pressed={recipe.geometryInputMode === 'area'}
                >
                  直接输入面积
                </button>
              </div>

              <div className="product-recipe__field-grid">
                <label className="product-recipe__field">
                  <span>{recipe.geometryInputMode === 'area' ? '极片单面几何面积' : '圆片直径'}</span>
                  <div className="product-recipe__number-input">
                    <input
                      id={recipe.geometryInputMode === 'area'
                        ? 'recipe-electrode-area-cm2'
                        : 'recipe-electrode-diameter-mm'}
                      type="number"
                      min="0.000001"
                      step="any"
                      inputMode="decimal"
                      value={recipe.geometryInputMode === 'area'
                        ? recipe.electrodeAreaCm2 ?? ''
                        : recipe.electrodeDiameterMm ?? ''}
                      placeholder={recipe.geometryInputMode === 'area' ? '例如 1.131' : '例如 12.0'}
                      aria-invalid={recipe.geometryInputMode === 'area'
                        ? blockingCodes.has('electrode_area_required') || blockingCodes.has('electrode_area_invalid')
                        : blockingCodes.has('electrode_diameter_required') || blockingCodes.has('electrode_diameter_invalid')}
                      onChange={(event) => (
                        recipe.geometryInputMode === 'area'
                          ? setRecipeAreaCm2(event.target.value)
                          : setRecipeDiameterMm(event.target.value)
                      )}
                    />
                    <span>{recipe.geometryInputMode === 'area' ? 'cm²' : 'mm'}</span>
                  </div>
                  <small>仅使用单面几何面积，不使用 BET 比表面积。</small>
                </label>

                <label className="product-recipe__field">
                  <span>活性物质质量</span>
                  <div className="product-recipe__number-input">
                    <input
                      type="number"
                      min="0.000001"
                      step="any"
                      inputMode="decimal"
                      value={activeMassMg ?? ''}
                      placeholder="从 Neware SCQ 自动读取"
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

                <label className="product-recipe__field">
                  <span>材料密度</span>
                  <div className="product-recipe__number-input">
                    <input
                      type="number"
                      min="0.000001"
                      step="any"
                      inputMode="decimal"
                      value={densityGPerCm3 ?? ''}
                      disabled={materialProfileId === null}
                      placeholder="先确认材料"
                      aria-invalid={blockingCodes.has('material_density_invalid')}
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
                  <small>{materialParameters?.densityGPerCm3 === null || materialParameters?.densityGPerCm3 === undefined
                    ? '当前使用材料默认值；修改后将作为用户确认值进入配置哈希。'
                    : '当前为用户修改值；清空可恢复材料默认值。'}</small>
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
                      placeholder="先确认材料"
                      aria-invalid={blockingCodes.has('material_molar_mass_invalid')}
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
                  <small>当摩尔体积按 Vₘ=M/ρ 派生时，M 会与等效长度公式中的 M 相消；仍保留为材料定义与审计参数。</small>
                </label>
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
                  <p>{recipeChangedSinceAnalysis
                    ? '参数已完整，正在自动同步并重新计算（也可点击下方按钮立即触发）。'
                    : '误差传播和仪器分辨率由底层证据管理，不要求用户主观填写。'}</p>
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
                  ? '如需重算，请先更改一项实验事实；软件会保留原结果的配置与版本。'
                  : blockedGittDraftRecipePlans.length > 1
                    ? `还有 ${blockedGittDraftRecipePlans.length - 1} 个 GITT 文件需要确认。点击数据文件可逐一处理。`
                    : 'DCR 不受此步骤影响，已自动分析。'}
              </small>
            </div>
          </div>
        </div>
      </section>
    );
  };

  const openDcrAudit = (event: DcrBatchEventV1) => {
    setSelectedId(event.dataset.datasetId);
    setAuditFocus({ eventKey: event.eventKey, metricKey: dcrMetric });
    setAuditOpen(true);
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
          const lowerFileName = file.name.toLowerCase();
          if (!lowerFileName.endsWith('.ndax') && !lowerFileName.endsWith('.cex')) {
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

      // Commit in exact original selection order so deduplication and colors remain deterministic
      for (const item of slotResults) {
        if (!item) continue;
        if (item.status === 'unsupported') {
          messages.push(`${item.file.name}：目前仅支持 Neware NDAX 和 LAND CEX。`);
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
        setDatasets((current) => {
          const seen = new Set(current.map((d) => d.id));
          const unique = imported.filter((d) => !seen.has(d.id));
          return unique.length > 0 ? [...current, ...unique] : current;
        });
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
    for (const { dataset } of removedItems) {
      const h = dataset.canonical.sourceFileHash;
      if (recipe.datasetSelectionsBySourceFileHash[h]) {
        removedDraftSelections[h] = recipe.datasetSelectionsBySourceFileHash[h];
      }
      if (analysisRecipe.datasetSelectionsBySourceFileHash[h]) {
        removedAnalysisSelections[h] = analysisRecipe.datasetSelectionsBySourceFileHash[h];
      }
    }
    const snapSelectedId = selectedId;
    const remaining = removeDatasetsFromProject(datasets, recipe, ids);
    setDatasets(remaining.datasets);
    setRecipe(remaining.recipe);
    setAnalysisRecipe((current) => removeDatasetsFromProject(datasets, current, ids).recipe);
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
            datasetSelectionsBySourceFileHash: {
              ...removedDraftSelections,
              ...cur.datasetSelectionsBySourceFileHash,
            },
          }));
          setAnalysisRecipe((cur) => ({
            ...cur,
            datasetSelectionsBySourceFileHash: {
              ...removedAnalysisSelections,
              ...cur.datasetSelectionsBySourceFileHash,
            },
          }));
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
    const effectiveRecipe = blockedGittDraftRecipePlans.length === 0 ? recipe : analysisRecipe;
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
      setSettings(project.settings);
      setAnalysisSettings(project.settings);
      setRecipe(project.recipe);
      setAnalysisRecipe(project.recipe);
      setDatasets(assignDatasetColors(project.datasets));
      gittKnownIdsRef.current = new Set();
      dcrKnownIdsRef.current = new Set();
      gittAutoShownMultiRef.current = false;
      setGittVisibleIds(new Set());
      setDcrVisibleIds(new Set());
      setCheckedDatasetIds(new Set());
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
    const gittSeries = gittLiteratureProfiles.map(({ entry, profile }) => {
      const pulseById = new Map(profile.pulses.map((p) => [p.sourcePulseId, p]));
      const points = (entry.analysis?.gittResults ?? []).flatMap((res) => {
        const pulse = pulseById.get(res.pulseId);
        if (
          !isCfxDisplayComparisonPointEligible(pulse) ||
          !pulse ||
          res.medianVoltageV === null ||
          res.metricValueCm2PerS === null ||
          !isWhVoltageMetricPointEligible(res)
        ) {
          return [];
        }
        return [
          {
            pulseOrder: pulse.sourceOrder,
            medianVoltageV: res.medianVoltageV,
            dAppCm2PerS: res.metricValueCm2PerS,
          },
        ];
      });
      return {
        seriesId: entry.loaded.id,
        seriesLabel: entry.loaded.fileName,
        color: entry.loaded.displayColor ?? '#44B6C6',
        points,
      };
    }).filter((s) => s.points.length > 0);

    const perDsCount = new Map<string, number>();
    const dcrRows = dcrModel.events.map((ev) => {
      const idx = (perDsCount.get(ev.dataset.datasetId) ?? 0) + 1;
      perDsCount.set(ev.dataset.datasetId, idx);
      const term = ev.points.find((p) => p.key === 'terminal');
      return {
        fileName: ev.dataset.fileName,
        eventIndex: idx,
        terminalOhm: term?.reportedResistanceOhm ?? null,
      };
    });

    onCrossModalChange({ gittSeries, dcrRows });
  }, [gittLiteratureProfiles, dcrModel.events, onCrossModalChange]);

  useEffect(() => {
    if (!projectBridgeRef) return undefined;
    const effectiveRecipe = blockedGittDraftRecipePlans.length === 0 ? recipe : analysisRecipe;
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
    const selectedGittProfiles = gittLiteratureProfiles.filter(({ entry }) => resolved.gittIds.has(entry.loaded.id));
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
        })),
      { trimInitialRest: dcrTrimInitialRest },
    );
    const gittSummary = selectedGittProfiles.flatMap(({ entry, program, profile }) => {
      const programEventByPulseId = new Map(program.allEvents.map((event) => [event.sourcePulseId, event]));
      const resultByPulseId = new Map((entry.analysis?.gittResults ?? []).map((result) => [result.pulseId, result]));
      return profile.pulses.map((pulse) => {
        const programEvent = programEventByPulseId.get(pulse.sourcePulseId) ?? null;
        const result = resultByPulseId.get(pulse.sourcePulseId) ?? null;
        const regressionWindow = (windowId: string) =>
          (result?.regressionWindows ?? []).find((window) => window.windowId === windowId) ?? null;
        const legacyWindow = regressionWindow('legacy_first_5');
        const cfx10sWindow = regressionWindow('cfx_10s');
        const cfx425Window = regressionWindow('cfx_4_25s');
        const cfx164Window = regressionWindow('cfx_1_64s');
        const manualWindow = regressionWindow('manual');
        return {
          fileName: entry.loaded.fileName,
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
    });
    const gittSummaryByFile = selectedGittProfiles.map(({ entry, program, profile }) => ({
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
    }));
    const plotBundles = selectedGittProfiles.map(({ entry, program, profile }) => {
      const results = entry.analysis?.gittResults ?? [];
      const pulseById = new Map(profile.pulses.map((pulse) => [pulse.sourcePulseId, pulse]));
      const diagnosticPulseId = diagnosticPulseIdForProfile(
        profile,
        entry.loaded.id === selectedEntry?.loaded.id ? selectedGittPulseId : null,
      );
      const eligibleMedianPulseIds = new Set(
        results.flatMap((result) => {
          const pulse = pulseById.get(result.pulseId);
          return isCfxDisplayComparisonPointEligible(pulse) && isWhVoltageMetricPointEligible(result)
            ? [result.pulseId]
            : [];
        }),
      );
      const fullBundle = buildGittPlotExportBundleV1(
        rowsThroughCfxMedianVoltageFloor(
          entry.loaded.canonical.rows,
          program,
          profile,
        ),
        results,
        new Map(profile.pulses.map((pulse) => [pulse.sourcePulseId, pulse.sourceOrder])),
      );
      return {
        sourceId: entry.loaded.id,
        fileName: entry.loaded.fileName,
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
    const directGittPlotRows = buildDirectGittPlotRowsV1(plotBundles);
    const gittTimeVoltage = directGittPlotRows.timeVoltage;
    const gittPulseResponse = directGittPlotRows.pulseResponse;
    const gittTauVoltage = directGittPlotRows.tauVoltage;
    const gittMedianDli = directGittPlotRows.medianDli;
    const gittMedianDliCommon = directGittPlotRows.medianDliCommon;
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
      const selectedPulseOrderById = new Map(
        (selectedEntry.analysis.cfxLiterature1200s?.comparativeProfile.pulses ?? []).map(
          (pulse) => [pulse.sourcePulseId, pulse.sourceOrder],
        ),
      );
      const fullPlotBundle = selectedEntry.classification.analysisKind === 'gitt'
        ? buildGittPlotExportBundleV1(
          rowsThroughCfxMedianVoltageFloor(
            selectedEntry.loaded.canonical.rows,
            selectedEntry.analysis.cfxLiterature1200s?.programExecution,
            selectedEntry.analysis.cfxLiterature1200s?.comparativeProfile,
          ),
          selectedEntry.analysis.gittResults,
          selectedPulseOrderById,
        )
        : null;
      const diagnosticPulseId = diagnosticPulseIdForProfile(
        selectedGittLiteratureProfile?.profile,
        selectedGittPulseId,
      );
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
      const selectedGittPlotRows = plotBundle === null
        ? null
        : buildDirectGittPlotRowsV1([{
          sourceId: selectedEntry.loaded.id,
          fileName: selectedEntry.loaded.fileName,
          bundle: plotBundle,
          eligibleMedianPulseIds: new Set(
            selectedEntry.analysis.gittResults.flatMap((result) => {
              const pulse = selectedGittLiteratureProfile?.profile.pulses.find(
                (candidate) => candidate.sourcePulseId === result.pulseId,
              );
              return isCfxDisplayComparisonPointEligible(pulse) && isWhVoltageMetricPointEligible(result)
                ? [result.pulseId]
                : [];
            }),
          ),
        }]);
      const selectedGittTimeVoltage = selectedGittPlotRows?.timeVoltage ?? [];
      const selectedGittPulseResponse = selectedGittPlotRows?.pulseResponse ?? [];
      const selectedGittTauVoltage = selectedGittPlotRows?.tauVoltage ?? [];
      const selectedGittMedianDli = selectedGittPlotRows?.medianDli ?? [];
      const selectedGittMedianDliCommon = selectedGittPlotRows?.medianDliCommon ?? [];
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
          { name: 'Full_Eligible_Data', columns: Object.keys(selectedGittMedianDli[0] ?? { 'Median voltage / V': 0, 'D_Li / cm²·s^-1': 0 }), rows: selectedGittMedianDli },
          { name: 'Common_Voltage_Range', columns: Object.keys(selectedGittMedianDliCommon[0] ?? { 'Median voltage / V': 0, 'D_Li / cm²·s^-1': 0 }), rows: selectedGittMedianDliCommon },
        ]);
      exportStage = 'save_file';
      const saved = await downloadBlob(`${selectedEntry.loaded.fileName}.analysis.xlsx`, blob, canCommit);
      if (saved && canCommit()) {
        notifyUser(
          plotBundle === null
            ? `已导出 ${rows.length} 行计算结果和 Manifest。`
            : '已导出 GITT 作图数据：时间–电压、静置–脉冲–静置、τ¹ᐟ²–电压、完整合格数据和共同电压范围。',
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
    if (scope === 'gitt' && gittRecipePending) return;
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
    if (isBusy || analysisPending || settingsPending || gittRecipePending || entries.length === 0) return;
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
    if (scope !== 'dcr' && gittRecipePending) return;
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
        }));
      const gittSources = gittLiteratureProfiles
        .filter(({ entry }) => resolved.gittIds.has(entry.loaded.id))
        .map(({ entry, program, profile }) => {
        const results = entry.analysis?.gittResults ?? [];
        const pulseById = new Map(profile.pulses.map((pulse) => [pulse.sourcePulseId, pulse]));
        const diagnosticPulseId = diagnosticPulseIdForProfile(
          profile,
          entry.loaded.id === selectedEntry?.loaded.id ? selectedGittPulseId : null,
        );
        const eligibleMedianPulseIds = new Set(
          results.flatMap((result) => {
            const pulse = pulseById.get(result.pulseId);
            return isCfxDisplayComparisonPointEligible(pulse) && isWhVoltageMetricPointEligible(result)
              ? [result.pulseId]
              : [];
          }),
        );
        const pulseOrderById = new Map(profile.pulses.map((pulse) => [pulse.sourcePulseId, pulse.sourceOrder]));
        const fullBundle = buildGittPlotExportBundleV1(
          rowsThroughCfxMedianVoltageFloor(
            entry.loaded.canonical.rows,
            program,
            profile,
          ),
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
        reverseDliY: gittVoltageMetricReverseY,
        dcrTrimInitialRest,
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
          detail="导入后软件会自动识别 Neware NDAX 或 LAND CEX，在后台规范化并分析整批文件；不需要先填写不确定度或仪器分辨率。"
          action={(
            <button className="product-button product-button--primary" onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
              <FilePlus2 aria-hidden="true" />选择 NDAX / CEX 文件
            </button>
          )}
        />
      );
    }
    const dcrCount = entries.filter((entry) => entry.classification.analysisKind === 'dcr').length;
    const gittCount = entries.filter((entry) => entry.classification.analysisKind === 'gitt').length;
    return (
      <>
        <section className="product-page-header">
          <div>
            <h2>项目数据与自动识别</h2>
            <p>自动识别 Neware NDAX / LAND CEX 工步并保留原始文件身份；仅在主动同组对比时合并绘入趋势图。</p>
          </div>
          <button type="button" className="product-button product-button--primary" onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
            <FilePlus2 aria-hidden="true" />继续导入
          </button>
        </section>

        <section className="product-data-summary" aria-label="项目数据摘要">
          <div><strong>{entries.length}</strong><span>原始文件</span></div>
          <div><strong>{dcrCount}</strong><span>DCR 文件</span></div>
          <div><strong>{gittCount}</strong><span>GITT 文件</span></div>
          <div>
            <strong>{projectAnalysisSummary.value}</strong>
            <span>{projectAnalysisSummary.label}</span>
          </div>
        </section>

        <section className="product-section">
          <div className="product-section-heading">
            <div>
              <h3>数据文件</h3>
            </div>
            <div className="product-file-management" aria-label="文件管理">
              <span>{entries.length} 个文件</span>
              <button type="button" className="product-button product-button--secondary" disabled={isBusy || checkedDatasetIds.size === 0}
                onClick={() => removeDatasets(checkedDatasetIds)}>移除所选 ({checkedDatasetIds.size})</button>
              <button type="button" className="product-button product-button--secondary" disabled={isBusy || datasets.length === 0}
                onClick={() => removeDatasets(new Set(datasets.map((dataset) => dataset.id)))}>清空项目</button>
            </div>
          </div>
          <label className="product-file-selection">
            <input type="checkbox" aria-label="选择全部文件" disabled={isBusy}
              checked={datasets.length > 0 && checkedDatasetIds.size === datasets.length}
              onChange={(event) => setCheckedDatasetIds(event.target.checked ? new Set(datasets.map((dataset) => dataset.id)) : new Set())} />
            全选 · 移除仅影响当前项目，不删除原始文件
          </label>
          <div className="product-dataset-list">
            {entries.map((entry) => {
              const status = resultStatus(entry);
              const isSelected = entry.loaded.id === selectedEntry?.loaded.id;
              const kindLabel = entry.classification.analysisKind === 'dcr'
                ? 'DCR'
                : entry.classification.analysisKind === 'gitt'
                  ? 'GITT'
                  : '未识别';
              return (
                <article className={`product-dataset-row ${isSelected ? 'is-selected' : ''}`} key={entry.loaded.id}>
                  <input type="checkbox" aria-label={`选择文件 ${entry.loaded.fileName}`} disabled={isBusy}
                    checked={checkedDatasetIds.has(entry.loaded.id)}
                    onChange={(event) => setCheckedDatasetIds((current) => {
                      const next = new Set(current);
                      if (event.target.checked) next.add(entry.loaded.id); else next.delete(entry.loaded.id);
                      return next;
                    })} />
                  <button className="product-dataset-row__select" onClick={() => selectEntry(entry, true)} disabled={isBusy}>
                    <FileArchive aria-hidden="true" style={{ color: entry.loaded.displayColor }} />
                    <span className="product-dataset-row__copy">
                      <strong title={entry.loaded.fileName}>{entry.loaded.fileName}</strong>
                      <small>{kindLabel} · {formatBytes(entry.loaded.fileSize)} · {entry.loaded.canonical.rows.length.toLocaleString('zh-CN')} 条记录</small>
                    </span>
                    <span className={`product-state product-state--${status.tone}`}>{status.label}</span>
                  </button>
                  <button
                    className="product-icon-button product-icon-button--danger"
                    onClick={() => removeDatasets(new Set([entry.loaded.id]))}
                    aria-label={`移除 ${entry.loaded.fileName}`}
                    disabled={isBusy}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </article>
              );
            })}
          </div>
        </section>

        {renderGittRecipeSetup()}

        <section className="product-support-note">
          <Info aria-hidden="true" />
          <p><strong>当前输入范围：</strong>Neware NDAX 和 LAND CEX 均可直接读取；LAND CEX 的时间、电压码和原始电流码已与官方 LAND 结果对照，电流按已验证的代码比例进入计算。电压分辨率证据仍会使结果保留复核提示，但不再因电流分辨率缺失而没有 Endpoint 数值。</p>
        </section>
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
    return (
      <>
        <section className="product-page-header">
          <div>
            <h2>差分脉冲内阻 (DCR) 分析</h2>
            <p>按两电流终止点公式 R = ΔV / ΔI 计算差分 DCR；缺少目标采样点时不插值，点击数据点或表格行可查看详情与审计。</p>
          </div>
          <div className="product-section-heading__actions">
            <span className="product-method-pill" title="差分 DCR：脉冲末端电压与切换前基准压差公式 R = ΔV / ΔI">
              计算口径 · {DCR_BATCH_DIFFERENTIAL_POINT_SPEC_V1.displayLabel}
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
              <h3>{selectedMetricSpec.displayLabel} DCR 演变对比</h3>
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
          <BatchTrendPlot
            points={dcrTrendPoints}
            ariaLabel={`${selectedMetricSpec.displayLabel} DCR 批量预览趋势`}
            xLabel="Discharge Time / min"
            yLabel="DCR / Ω"
            markerColorMode={dcrModel.counts.datasetCount > 1 ? 'series' : 'state'}
            hiddenSeriesIds={dcrShowAllFiles ? dcrHiddenIds : undefined}
            onToggleSeries={dcrShowAllFiles ? (id, ev) => handleDcrSeriesToggle(id, ev.altKey) : undefined}
            formatX={(value) => `${Math.round(value)} min`}
            formatY={formatResistance}
            selectedId={auditFocus?.eventKey ? `${auditFocus.eventKey}:${auditFocus.metricKey}` : null}
            onPointClick={(point) => {
              const [eventKey] = point.id.split(`:${dcrMetric}`);
              const event = dcrModel.events.find((candidate) => candidate.eventKey === eventKey);
              if (event) openDcrAudit(event);
            }}
            emptyMessage={
              dcrShowAllFiles && effectiveDcrVisibleIds.size === 0
                ? '当前已隐藏全部 DCR 曲线，点击下方图例或上方曲线栏可恢复显示。'
                : '此筛选下没有可显示的数值点。缺失点保留在下方表格中，未被插值或替换。'
            }
          />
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
              <thead><tr><th>文件</th><th className="product-table__number">脉冲</th><th className="product-table__number">{selectedMetricSpec.displayLabel}</th><th>状态</th><th className="product-table__number">实际采样</th><th>原因</th></tr></thead>
              <tbody>
                {filteredDcrEvents.length === 0 ? (
                  <tr>
                    <td colSpan={6}>
                      {dcrShowAllFiles && effectiveDcrVisibleIds.size === 0
                        ? '当前已隐藏全部 DCR 曲线；请在上方勾选至少 1 条曲线查看脉冲明细。'
                        : '当前筛选条件下没有脉冲记录。'}
                    </td>
                  </tr>
                ) : filteredDcrEvents.map((event, index) => {
                  const point = event.points.find((candidate) => candidate.key === dcrMetric);
                  if (!point) return null;
                  const pulseOrder = dcrEventOrderByKey.get(event.eventKey) ?? (index + 1);
                  return (
                    <tr key={event.eventKey} onClick={() => openDcrAudit(event)} tabIndex={0} onKeyDown={(eventKey) => {
                      if (eventKey.key === 'Enter' || eventKey.key === ' ') {
                        eventKey.preventDefault();
                        openDcrAudit(event);
                      }
                    }}>
                      <td title={event.dataset.fileName}>{shortFileName(event.dataset.fileName)}</td>
                      <td className="product-table__number">#{pulseOrder}</td>
                      <td className="product-table__number">{formatResistance(point.reportedResistanceOhm)}</td>
                      <td><span className={`product-state product-state--${point.state}`}>{pointStateLabel(point.state)}</span></td>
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
          detail="导入 Neware 或 LAND 的 GITT 实验文件后，软件会按已识别的阶段序列分析；标准程序继续支持 1200 s 上限、1.5 V 截止和 4 h 静置语义。"
          action={(
            <button className="product-button product-button--primary" onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
              <FilePlus2 aria-hidden="true" />导入数据文件
            </button>
          )}
        />
      );
    }
    if (!selectedGittLiteratureProfile) {
      const selectedPlan = selectedGittDraftRecipePlan?.plan ?? null;
      const gittPending = gittEntries.some((entry) => entry.pending);
      const failedGitt = gittEntries.filter((entry) => entry.error !== null);
      return (
        <>
          <section className="product-page-header">
            <div>
              <h2>确认 GITT 实验参数</h2>
              <p>软件已预填文件证据与材料默认值；请确认极片几何、活性质量、密度和摩尔质量后开始计算。</p>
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
                <div><strong>正在按已确认配方分析 GITT</strong><p>结果会保留 CFₓ 体系的模型受限比较边界。</p></div>
              </section>
            )
          )}
        </>
      );
    }
    const { entry, program, profile } = selectedGittLiteratureProfile;
    const activeMassProvenance = entry.analysis?.cfxLiterature1200s?.activeMassProvenance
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
    const programEventByPulseId = new Map(program.allEvents.map((event) => [event.sourcePulseId, event]));
    const resultByPulseId = new Map(
      (entry.analysis?.gittResults ?? []).map((result) => [result.pulseId, result]),
    );
    const primaryProgram = program.allEvents[0]?.program ?? null;
    const diagnosticProfilePulse = profile.pulses.find(
      (pulse) => pulse.sourcePulseId === selectedGittPulseId,
    ) ?? profile.pulses.find(
      (pulse) => pulse.eventClassification === 'complete_1200s_standard_rest' && pulse.sourceOrder > 1,
    ) ?? profile.pulses.find(
      (pulse) => pulse.eventClassification === 'complete_1200s_standard_rest',
    ) ?? profile.pulses[0] ?? null;
    const diagnosticResult = diagnosticProfilePulse === null
      ? null
      : entry.analysis?.gittResults.find(
        (result) => result.pulseId === diagnosticProfilePulse.sourcePulseId,
      ) ?? null;
    const diagnosticPlotModel = diagnosticResult === null
      ? null
      : buildGittPulsePlotModelV1(entry.loaded.canonical.rows, diagnosticResult);
    const visibleProfilePulses = profile.pulses.filter((pulse) => {
      if (gittEventFilter === 'main') {
        return isCfxDisplayComparisonPointEligible(pulse);
      }
      if (gittEventFilter === 'cutoff') return pulse.eventClassification === 'excluded_cutoff_early';
      if (gittEventFilter === 'rest') {
        const event = programEventByPulseId.get(pulse.sourcePulseId) ?? null;
        return event !== null && event.postRestState !== 'completed_standard_rest';
      }
      return true;
    });
    const gittBadge = formatExportCountBadge(
      exportSelectionMode,
      gittExportSelection.gittSelectedCount,
      gittAvailableIds.length,
    );
    const gittZeroExportSelected = gittAvailableIds.length > 0 && gittExportSelection.gittSelectedCount === 0;
    return (
      <>
        <section className="product-page-header">
          <div>
            <h2>GITT 脉冲扩散动力学分析</h2>
            <p>主值按端点公式 D = 4/(πτ) × (nₘVₘ/S)² × (ΔEs/ΔEₜ)² 计算（ΔEₜ 取 loaded t=0 至脉冲末端）；主图按中值电压 ≥ 1.5 V 筛选可比点，其余结果保留于下表及导出中。</p>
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
              disabled={gittExportSelection.gittSelectedCount === 0 || gittLiteratureProfiles.length === 0 || isBusy || analysisPending || settingsPending || gittRecipePending || !isTauriRuntime()}
              title={
                gittZeroExportSelected
                  ? '请至少勾选 1 条要导出的曲线'
                  : '调用本机 OriginPro 导出 GITT 工程 (.opju)：全时程 E-t + 单脉冲三段解剖 + τ¹ᐟ²-V + 中值电压-D_Li'
              }
            >
              {busyAction === 'export-origin-gitt' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
              {`导出 GITT Origin (.opju)${gittBadge}`}
            </button>
          </div>
        </section>

        <section className={`product-protocol-verdict ${program.programRecognized ? 'product-protocol-verdict--ready' : 'product-protocol-verdict--failed'}`}>
          <FlaskConical aria-hidden="true" />
          <div>
            <h3>{program.programRecognized ? profile.headline : '未能从该文件识别有效的恒流脉冲–静置 GITT 工步循环'}</h3>
            <p>{program.programRecognized
              ? '达到时间上限并完成静置的脉冲进入主结果；首次触及截止电压后的协议截止与后续循环单独标记，保留用于审计与导出。'
              : '该文件仍可查看原始曲线，但在工步语义确认前不会自动生成 GITT 结果序列。'}</p>
          </div>
        </section>

        <section className="product-kpi-row" aria-label="CFx 文献 GITT 摘要">
          <div><strong>{profile.summary.displayComparisonIncludedCount}</strong><span>主图比较点</span></div>
          <div><strong>{program.summary.stopVoltageTerminatedCount}</strong><span>首次 1.5 V 截止脉冲</span></div>
          <div><strong>{program.summary.postProtocolCutoffEventCount}</strong><span>截止后保留审计脉冲</span></div>
          <div><strong>{profile.summary.comparisonTargetMedianExcludedCount}</strong><span>低于中值电压比较目标</span></div>
          <div><strong>{formatScientific(profile.summary.medianDAppCandidateCm2PerS)}</strong><span>中位 WH 手算法结果 / cm²·s⁻¹</span></div>
          <div><strong>{formatPotential(profile.summary.medianAbsolutePulseEndPolarizationV)}</strong><span>中位末端极化绝对值</span></div>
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
            {gittShowAllFiles && gittLiteratureProfiles.length >= 1 && (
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
                const owner = gittLiteratureProfiles.find((item) => item.entry.loaded.id === entryId);
                if (!owner) return;
                const clickedRow = owner.entry.loaded.canonical.rows.find((row) => row.rowId === rowId);
                if (!clickedRow) return;
                const matchedEvent = owner.program.allEvents.find(
                  (ev) =>
                    ev.pulseAnalysisStepId === clickedRow.analysisStepId ||
                    ev.postRestAnalysisStepId === clickedRow.analysisStepId,
                );
                if (matchedEvent) {
                  selectGittDiagnostic(owner.entry.loaded.id, matchedEvent.sourcePulseId);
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
            <h3>程序自动读取，物理参数按确认值计算</h3>
            <dl>
              <div><dt>活性质量</dt><dd>{activeMassMg === null ? '文件中未提供' : `${formatNumber(activeMassMg, 6)} mg`}</dd></div>
              <div><dt>质量依据</dt><dd>{activeMassSourceLabel(activeMassProvenance?.sourceId)}</dd></div>
              <div><dt>极片单面面积</dt><dd>{singleFaceAreaCm2 === null ? '未提供' : `${formatNumber(singleFaceAreaCm2, 6)} cm²`}</dd></div>
              <div><dt>几何输入方式</dt><dd>{resolvedGittSettings?.recipeGeometryInputMode === 'area' ? '直接面积' : '圆片直径'}</dd></div>
              <div><dt>材料密度</dt><dd>{resolvedGittSettings?.material.densityGPerCm3 === null || resolvedGittSettings?.material.densityGPerCm3 === undefined ? '未提供' : `${formatNumber(resolvedGittSettings.material.densityGPerCm3, 6)} g/cm³`}</dd></div>
              <div><dt>材料摩尔质量</dt><dd>{resolvedGittSettings?.material.molarMassGPerMol === undefined ? '未提供' : `${formatNumber(resolvedGittSettings.material.molarMassGPerMol, 6)} g/mol`}</dd></div>
              <div><dt>脉冲上限</dt><dd>{formatSeconds(primaryProgram?.plannedPulseDurationS)}</dd></div>
              <div><dt>电压截止</dt><dd>{primaryProgram?.stopVoltageV === null || primaryProgram?.stopVoltageV === undefined ? '未读取到' : `${formatNumber(primaryProgram.stopVoltageV, 4)} V`}</dd></div>
              <div><dt>后静置</dt><dd>{formatSeconds(primaryProgram?.plannedPostRestDurationS)}</dd></div>
              <div><dt>等效比电流</dt><dd>{formatNumber(profile.summary.medianEquivalentSpecificCurrentMahPerG)} mA/g</dd></div>
            </dl>
            <p>工步时间来自导入文件；质量、几何和材料参数使用已确认值。摩尔体积由 Vₘ=M/ρ 派生时，nₘVₘ 等价于 m/ρ。</p>
          </aside>
        </section>

        {diagnosticProfilePulse !== null && diagnosticResult !== null && diagnosticPlotModel !== null ? (
          <GittLiteratureDiagnostics
            model={diagnosticPlotModel}
            result={diagnosticResult}
            pulseOrder={diagnosticProfilePulse.sourceOrder}
            sourceLabel={entry.loaded.fileName}
            onOpenAudit={() => {
              setSelectedId(entry.loaded.id);
              setAuditFocus({ pulseId: diagnosticProfilePulse.sourcePulseId });
              setAuditOpen(true);
            }}
          />
        ) : (
          <section className="product-callout product-callout--danger">
            <AlertTriangle aria-hidden="true" />
            <div>
              <strong>当前脉冲没有可复现的过程图</strong>
              <p>软件未能把该结果重新定位到原始 Pulse 工步，或生产分析没有留下拟合收据。该脉冲不会生成推测性的回归图。</p>
            </div>
          </section>
        )}

        <section className="product-section">
          <div className="product-section-heading">
            <div><h3>WH 手算法结果–放电中值电压</h3></div>
            <div className="product-section-heading__actions">
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={() => setGittShowAllFiles((current) => !current)}
                aria-pressed={gittShowAllFiles}
                title="切换电压–Dli图的文件范围"
              >
                {gittShowAllFiles ? '仅显示当前文件' : '显示全部文件'}
              </button>
              <span>{gittShowAllFiles ? '各文件按脉冲顺序分别连线' : '当前文件；按脉冲顺序连线'}</span>
            </div>
            <div className="product-section-heading__actions">
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={() => setGittVoltageMetricReverseY((current) => !current)}
                aria-pressed={gittVoltageMetricReverseY}
                title="切换 Dli 纵轴刻度方向"
              >
                {gittVoltageMetricReverseY ? '恢复常规 Y 轴' : '翻转 Y 轴'}
              </button>
              <span>正式 WH Endpoint；纵轴 log₁₀；D_Li 刻度{gittVoltageMetricReverseY ? '上小下大（已翻转）' : '下小上大（常规）'}；横轴按高电压到低电压排列</span>
            </div>
          </div>
          <BatchTrendPlot
            points={gittVoltageMetricPoints}
            ariaLabel="WH 端点法表观扩散系数对放电中值电压对比图"
            xLabel="Voltage / V"
            yLabel="D_Li / cm²·s⁻¹"
            yScale="log10"
            reverseX
            reverseY={gittVoltageMetricReverseY}
            showLines
            markerColorMode="series"
            hiddenSeriesIds={gittShowAllFiles ? gittHiddenIds : undefined}
            onToggleSeries={gittShowAllFiles ? (id, ev) => handleGittSeriesToggle(id, ev.altKey) : undefined}
            selectedId={diagnosticProfilePulse?.sourcePulseId ?? null}
            formatX={(value) => `${formatNumber(value, 5)} V`}
            formatY={(value) => {
              const exp = Math.log10(value);
              return Number.isFinite(exp) && Math.abs(exp - Math.round(exp)) < 1e-9
                ? `1E${Math.round(exp)}`
                : value.toExponential(2);
            }}
            onPointClick={(point) => {
              const owner = gittLiteratureProfiles.find(({ profile: candidateProfile }) =>
                candidateProfile.pulses.some((pulse) => pulse.sourcePulseId === point.id),
              );
              if (owner) selectGittDiagnostic(owner.entry.loaded.id, point.id);
            }}
            emptyMessage={
              gittShowAllFiles && effectiveGittVisibleIds.size === 0
                ? '当前已隐藏全部 GITT 曲线，点击下方图例或上方曲线栏可恢复显示。'
                : '当前已分析文件中没有满足协议、方向和中值电压比较目标的 WH 手算法结果。'
            }
          />
          <p className="product-insight product-insight--information">点击数据点可切换上方单脉冲图。主图只显示 ΔEs 与 ΔEt 方向一致的可比较点；方向冲突点仍保留在逐脉冲结果和导出表中。CFₓ结果按同一公式完整输出，但名称保持“表观比较结果”，不宣称为本征固相扩散系数。</p>
        </section>

        <section className="product-section">
          <div className="product-section-heading product-section-heading--toolbar">
            <div><h3>逐脉冲文件适配结果</h3></div>
            <div className="product-filter-group" role="group" aria-label="筛选 CFx GITT 工步事件">
              {([
                ['main', `主序列 ${profile.summary.displayComparisonIncludedCount}`],
                ['cutoff', `截止早停 ${program.summary.stopVoltageTerminatedCount}`],
                ['rest', `静置截断 ${program.summary.noncompletedRestCount}`],
                ['all', `全部 ${profile.pulses.length}`],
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
          <div className="product-table-wrap" role="region" aria-label="CFx GITT 脉冲适配结果" tabIndex={0}>
            <table className="product-table">
              <thead><tr><th className="product-table__number">脉冲</th><th className="product-table__number">实际时长</th><th className="product-table__number">中值电压</th><th>工步结束原因</th><th>后静置</th><th>协议状态</th><th>Endpoint资格</th><th>中值电压比较资格</th><th className="product-table__number">WH 手算法结果</th><th className="product-table__number">|ΔEₜ|</th><th className="product-table__number">辅助拟合 R²</th></tr></thead>
              <tbody>
                {visibleProfilePulses.map((pulse) => {
                  const programEvent = programEventByPulseId.get(pulse.sourcePulseId) ?? null;
                  const result = resultByPulseId.get(pulse.sourcePulseId) ?? null;
                  return (
                  <tr
                    key={pulse.sourcePulseId}
                    className={diagnosticProfilePulse?.sourcePulseId === pulse.sourcePulseId ? 'is-selected' : ''}
                    aria-selected={diagnosticProfilePulse?.sourcePulseId === pulse.sourcePulseId}
                    onClick={() => selectGittDiagnostic(entry.loaded.id, pulse.sourcePulseId)}
                    tabIndex={0}
                    onKeyDown={(eventKey) => {
                    if (eventKey.key === 'Enter' || eventKey.key === ' ') {
                      eventKey.preventDefault();
                      selectGittDiagnostic(entry.loaded.id, pulse.sourcePulseId);
                    }
                  }}>
                    <td className="product-table__number">#{pulse.sourceOrder}</td>
                    <td className="product-table__number">{formatSeconds(programEvent?.actualPulseDurationS ?? null)}</td>
                    <td className="product-table__number">{formatPotential(pulse.medianVoltageV)}</td>
                    <td>{newareTerminationLabel(programEvent?.termination)}</td>
                    <td>{newareRestLabel(programEvent?.postRestState)}</td>
                    <td><span className={`product-state product-state--${cfxGittEventTone(pulse.eventClassification)}`}>{cfxGittEventLabel(pulse.eventClassification)}</span></td>
                    <td>{primaryComparisonLabel(pulse.primaryComparisonEligibility)}</td>
                    <td>{cfxDisplayEligibilityLabel(pulse.displayComparisonEligibility)}</td>
                    <td className="product-table__number">{formatScientific(pulse.transportComparison.dAppCandidateCm2PerS)}</td>
                    <td className="product-table__number">{formatPotential(pulse.polarization.absolutePulseEndPolarizationV)}</td>
                    <td className="product-table__number">{result?.fitDiagnostics.rSquared === null || result?.fitDiagnostics.rSquared === undefined ? '—' : result.fitDiagnostics.rSquared.toFixed(5)}</td>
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
            <p>将 DCR 差分内阻与 CFₓ 1200 s 文献口径 GITT 结果分表导出；单文件审计附件可从数据页详情抽屉导出。</p>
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
              disabled={gittExportSelection.gittSelectedCount === 0 || gittLiteratureProfiles.length === 0 || isBusy || analysisPending || settingsPending || gittRecipePending}
              title={gittZeroExportSelected ? '请至少勾选 1 条要导出的曲线' : '单独导出 GITT 结果与可直接作图数据'}
            >
              {busyAction === 'export-gitt' ? <LoaderCircle className="spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}
              {`单独导出 GITT${gittBadge}`}
            </button>
            <button
              type="button"
              className="product-button product-button--primary"
              onClick={() => void exportProjectWorkbook()}
              disabled={projectNoDataForMode || isBusy || analysisPending || settingsPending || gittRecipePending}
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
              {gittLiteratureProfiles.length > 0 && (
                <SeriesVisibilityBar
                  label="GITT 导出曲线"
                  items={gittVisibilityItems}
                  visibleIds={effectiveGittVisibleIds}
                  onToggle={(id, options) => handleGittSeriesToggle(id, options?.solo)}
                  onSelectAll={handleGittSelectAll}
                  onInvert={handleGittInvert}
                  hint="与 GITT 页面对比图勾选状态实时同步；共同电压范围按已选曲线重算"
                />
              )}
              {analyzedDcrEntries.length === 0 && gittLiteratureProfiles.length === 0 && (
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
                disabled={gittExportSelection.gittSelectedCount === 0 || gittLiteratureProfiles.length === 0 || isBusy || analysisPending || settingsPending || gittRecipePending || !isTauriRuntime()}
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
                disabled={projectExportSelection.totalSelectedCount === 0 || !hasAnyResult || isBusy || analysisPending || settingsPending || gittRecipePending || !isTauriRuntime()}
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
            当前风格：{ORIGIN_STYLE_PRESET_OPTIONS.find((o) => o.value === originStylePreset)?.hint}。GITT 扩散系数图仅输出中值电压 – D_Li（采用离散高对比色板与差异化几何符号），DCR 额外提供分组柱状图与演变折线图。
          </p>
        </section>
        {analysisPending && (
          <section className="product-callout product-callout--information"><LoaderCircle className="spinner" aria-hidden="true" /><div><strong>正在等待 {pendingCount} 个文件完成分析</strong><p>为了避免把半批数据导出为完整报告，项目汇总导出暂时锁定。</p></div></section>
        )}
        {!analysisPending && gittRecipePending && (
          <section className="product-callout product-callout--caution"><AlertTriangle aria-hidden="true" /><div><strong>GITT 参数尚未确认</strong><p>请回到“项目数据”，确认极片几何和文件中存在冲突的实验事实后再导出完整项目报告。</p></div></section>
        )}
        <section className="product-report-grid">
          <article>
            <h3>DCR 内阻汇总 · {dcrModel.counts.eventCount} 个脉冲事件</h3>
            <p>包含小电流和大电流放电阶段终止电压、对应电流以及差分 DCR 结果和诊断提示。</p>
          </article>
          <article>
            <h3>GITT 扩散汇总 · {gittLiteratureProfiles.reduce((sum, item) => sum + item.profile.summary.submittedPulseCount, 0)} 个脉冲</h3>
            <p>CFₓ 部分只导出三组可直接作图数据：完整时间–电压、去掉 loaded t=0 后的 τ¹ᐟ²–电压原始点、中值电压–正式 D_Li。</p>
          </article>
          <article>
            <h3>单文件审计附件 · 逐文件可复算</h3>
            <p>在右侧“详情 / 审计”中导出单文件 CSV、XLSX 或 Manifest，其中包含完整哈希和版本。</p>
          </article>
        </section>
        <section className="product-support-note">
          <ShieldCheck aria-hidden="true" />
          <p><strong>报告边界：</strong>DCR 仅描述给定协议和时间点下的表观脉冲电阻；CFₓ GITT 仅作模型受限的协议诊断和同条件比较，不以数值精度暗示物理模型已经被证明。</p>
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
        const isPureRawPulse = files.every((f) => /\.(ndax|cex)$/i.test(f.name));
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
            <small>{datasets.length > 0 ? `已加载 ${datasets.length} 个文件` : 'NDAX / CEX 工作台'}</small>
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
          <input ref={fileInputRef} className="sr-only" type="file" accept=".ndax,.cex" multiple disabled={isBusy} tabIndex={-1} onChange={(event) => void importFiles(event.target.files)} />
          <input ref={projectInputRef} className="sr-only" type="file" accept=".pulselab,.ecmaster,.json,.gittdcr" disabled={isBusy} tabIndex={-1} onChange={(event) => void openProject(event.target.files)} />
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
            {busyAction === 'import' ? '正在导入' : '导入 .ndax / .cex'}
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
                  <p>{selectedEntry.classification.analysisKind === 'dcr' ? 'DCR 按目标采样点直接计算；诊断信息不替代原始数值。' : 'CFₓ 按端点手算法直接输出；高级诊断不拦截可计算结果。'}</p>
                </section>

                {focusedDcrPoint && (
                  <section className="product-audit-focus">
                    <h3>{focusedDcrPoint.displayLabel} · {formatResistance(focusedDcrPoint.reportedResistanceOhm)}</h3>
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
                      <div><dt>文件结束原因</dt><dd>{newareTerminationLabel(focusedGittLiteratureEvent?.programEvent?.termination)}</dd></div>
                      <div><dt>后静置</dt><dd>{newareRestLabel(focusedGittLiteratureEvent?.programEvent?.postRestState)}</dd></div>
                      <div><dt>CFₓ 序列归属</dt><dd>{focusedGittLiteratureEvent?.profilePulse ? cfxGittEventLabel(focusedGittLiteratureEvent.profilePulse.eventClassification) : '—'}</dd></div>
                      <div><dt>WH 手算法结果</dt><dd>{formatScientific(focusedGittResult.metricValueCm2PerS)}</dd></div>
                      <div><dt>Pulse t=0（loaded）</dt><dd>{formatPotential(focusedGittResult.pulseT0VoltageV)}</dd></div>
                      <div><dt>Pulse end</dt><dd>{formatPotential(focusedGittResult.pulseEndVoltageV)}</dd></div>
                      <div><dt>ΔEₜ</dt><dd>{formatPotential(focusedGittResult.deltaEtV)}</dd></div>
                      <div><dt>ΔEs</dt><dd>{formatPotential(focusedGittResult.deltaEsV)}</dd></div>
                      <div><dt>辅助拟合 R²</dt><dd>{focusedGittResult.fitDiagnostics.rSquared?.toFixed(5) ?? '—'}</dd></div>
                      <div><dt>模型适用性</dt><dd>{modelApplicabilityLabel(focusedGittResult.modelApplicability)}</dd></div>
                      <div><dt>解释范围</dt><dd>{interpretationScopeLabel(focusedGittResult.interpretationScope)}</dd></div>
                      <div><dt>Endpoint QC</dt><dd>{sciQcStatusLabel(focusedGittResult.primaryEndpointQcStatus)}</dd></div>
                      <div><dt>CFx10s QC</dt><dd>{sciQcStatusLabel(focusedGittResult.cfx10SlopeQcStatus)}</dd></div>
                      <div><dt>主比较资格</dt><dd>{primaryComparisonLabel(focusedGittLiteratureEvent?.profilePulse?.primaryComparisonEligibility ?? focusedGittResult.primaryComparisonEligibility)}</dd></div>
                      <div><dt>兼容诊断状态</dt><dd>{sciQcStatusLabel(focusedGittResult.qcStatus)}</dd></div>
                    </dl>
                    {focusedGittResult.qcCodes.length > 0 && <code>{focusedGittResult.qcCodes.join(' · ')}</code>}
                    {(focusedGittResult.primaryEndpointQcReasons.length > 0 || focusedGittResult.cfx10SlopeQcReasons.length > 0) && (
                      <details className="product-audit-details">
                        <summary>查看 QC 原因、值和阈值</summary>
                        <code>{JSON.stringify([...focusedGittResult.primaryEndpointQcReasons, ...focusedGittResult.cfx10SlopeQcReasons], null, 2)}</code>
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

