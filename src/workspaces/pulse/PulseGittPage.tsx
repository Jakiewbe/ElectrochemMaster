import type { ReactNode } from 'react';
import {
  AlertTriangle,
  Download,
  FilePlus2,
  FlaskConical,
  Info,
  LoaderCircle,
  RotateCcw,
} from 'lucide-react';
import type { GittPlotXAxisModeV1 } from '../../app/gittPlotExport';
import {
  detectOutdatedMaterialSnapshots,
  type WorkbenchRecipeV1,
} from '../../app/recipe';
import type { BatchAnalysisEntryV1 } from '../../app/useBatchAnalysis';
import {
  formatLocalizedNumber as formatNumber,
  formatOverpotentialMv as formatPotential,
  formatResistanceOhm as formatResistance,
  formatScientificLocalized as formatScientific,
} from '../../components/formatters';
import { BatchTrendPlot, type BatchTrendPoint } from '../../components/workbench/BatchTrendPlot';
import { GittLiteratureDiagnostics } from '../../components/workbench/GittLiteratureDiagnostics';
import {
  SeriesVisibilityBar,
  type SeriesVisibilityItem,
} from '../../components/workbench/SeriesVisibilityBar';
import {
  ORIGIN_STYLE_PRESET_OPTIONS,
  type OriginStylePreset,
} from '../../platform/originBridge';
import { isTauriRuntime } from '../../platform/tauriRuntime';
import { buildGittPulsePlotModelV1 } from '../../product/gitt';
import {
  resolveExportDatasetIdsV1,
  type ExportSelectionModeV1,
} from '../../product/seriesSelection';
import { PulseEmptyState } from './PulseEmptyState';
import {
  cellConfigLabel,
  cfxGittEventLabel,
  cfxGittEventTone,
  diagnosticPulseIdForUniversal,
  electrodeRoleLabel,
  formatExportCountBadge,
  formatSeconds,
  newareRestLabel,
  newareTerminationLabel,
  resolveSequenceMaterialShortLabel,
  universalProtocolLabel,
  universalProtocolTone,
  type BusyAction,
  type GittAnalyzedProfileEntry,
  type GittEventFilter,
  type GittYMetricMode,
} from './pulseHelpers';

type ExportSelectionSummary = ReturnType<typeof resolveExportDatasetIdsV1>;

export interface PulseGittPageProps {
  entries: readonly BatchAnalysisEntryV1[];
  recipe: WorkbenchRecipeV1;
  selectedGittProfile: GittAnalyzedProfileEntry | null;
  selectedGittDraftRecipePlan: {
    entry: BatchAnalysisEntryV1;
    plan: BatchAnalysisEntryV1['recipePlan'];
  } | null;
  selectedGittPulseId: string | null;
  gittAnalyzedProfiles: readonly GittAnalyzedProfileEntry[];
  gittAvailableIds: readonly string[];
  effectiveGittVisibleIds: ReadonlySet<string>;
  gittHiddenIds: ReadonlySet<string>;
  gittComparisonHiddenIds: ReadonlySet<string>;
  gittVisibilityItems: SeriesVisibilityItem[];
  gittExportSelection: ExportSelectionSummary;
  exportSelectionMode: ExportSelectionModeV1;
  gittOverviewPoints: BatchTrendPoint[];
  gittOverviewStepInfoByEntryId: ReadonlyMap<string, ReadonlyMap<string, { pulseId: string }>>;
  gittComparisonChart: {
    points: BatchTrendPoint[];
    reverseX: boolean;
    yScale: 'linear' | 'log10';
    yLabel: string;
    xLabel: string;
    diffusivitySymbolUi: string;
    ownerByPulseId: ReadonlyMap<string, string>;
  };
  gittShowAllFiles: boolean;
  gittVoltageMetricReverseY: boolean;
  gittXAxisMode: GittPlotXAxisModeV1;
  gittYMetricMode: GittYMetricMode;
  hideTwoPhasePlateaus: boolean;
  hideSphericalFoExceeded: boolean;
  gittEventFilter: GittEventFilter;
  originStylePreset: OriginStylePreset;
  isBusy: boolean;
  busyAction: BusyAction | null;
  analysisPending: boolean;
  settingsPending: boolean;
  gittScopedExportPending: boolean;
  recipeSetupFallback: ReactNode;
  onTriggerImport: () => void;
  onRetryKeys: (keys: Array<string | null>) => void;
  onSelectGittDatasetId: (id: string) => void;
  onSelectGittDiagnostic: (datasetId: string, pulseId: string) => void;
  onOpenPulseAudit: (datasetId: string, pulseId: string) => void;
  onUpgradeMaterialSnapshots: () => void;
  onToggleGittShowAllFiles: () => void;
  onToggleGittReverseY: () => void;
  onSetGittXAxisMode: (mode: GittPlotXAxisModeV1) => void;
  onSetGittYMetricMode: (mode: GittYMetricMode) => void;
  onToggleHideTwoPhase: () => void;
  onToggleHideSphericalFo: () => void;
  onSetGittEventFilter: (filter: GittEventFilter) => void;
  onToggleGittSeries: (id: string, solo?: boolean) => void;
  onSelectAllGitt: () => void;
  onInvertGitt: () => void;
  onSetOriginStylePreset: (preset: OriginStylePreset) => void;
  onExportOriginGitt: () => void;
}

export function PulseGittPage({
  entries,
  recipe,
  selectedGittProfile,
  selectedGittDraftRecipePlan,
  selectedGittPulseId,
  gittAnalyzedProfiles,
  gittAvailableIds,
  effectiveGittVisibleIds,
  gittHiddenIds,
  gittComparisonHiddenIds,
  gittVisibilityItems,
  gittExportSelection,
  exportSelectionMode,
  gittOverviewPoints,
  gittOverviewStepInfoByEntryId,
  gittComparisonChart,
  gittShowAllFiles,
  gittVoltageMetricReverseY,
  gittXAxisMode,
  gittYMetricMode,
  hideTwoPhasePlateaus,
  hideSphericalFoExceeded,
  gittEventFilter,
  originStylePreset,
  isBusy,
  busyAction,
  analysisPending,
  settingsPending,
  gittScopedExportPending,
  recipeSetupFallback,
  onTriggerImport,
  onRetryKeys,
  onSelectGittDatasetId,
  onSelectGittDiagnostic,
  onOpenPulseAudit,
  onUpgradeMaterialSnapshots,
  onToggleGittShowAllFiles,
  onToggleGittReverseY,
  onSetGittXAxisMode,
  onSetGittYMetricMode,
  onToggleHideTwoPhase,
  onToggleHideSphericalFo,
  onSetGittEventFilter,
  onToggleGittSeries,
  onSelectAllGitt,
  onInvertGitt,
  onSetOriginStylePreset,
  onExportOriginGitt,
}: PulseGittPageProps) {
  const gittEntries = entries.filter((entry) => entry.classification.analysisKind === 'gitt');
  if (gittEntries.length === 0) {
    return (
      <PulseEmptyState
        title="还没有识别到 GITT 文件"
        detail="导入 .ndax / .cex / .mpt / .csv / .txt / .tsv / .xlsx 格式的 GITT 实验数据即可分析。"
        action={
          <button
            className="product-button product-button--primary"
            onClick={onTriggerImport}
            disabled={isBusy}
          >
            <FilePlus2 aria-hidden="true" />
            导入数据文件
          </button>
        }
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
            <p>
              请确认材料体系预设、电极构型与扩散特征长度口径（平面等效单/双面涂布或球形颗粒 R_s/3）后开始计算。
            </p>
          </div>
        </section>
        {recipeSetupFallback}
        {selectedPlan !== null &&
          selectedPlan.readyToAnalyze &&
          (!gittPending && failedGitt.length > 0 ? (
            <section className="product-callout product-callout--danger">
              <AlertTriangle aria-hidden="true" />
              <div style={{ flex: 1 }}>
                <strong>GITT 计算失败</strong>
                <p>
                  {failedGitt[0].loaded.fileName}: {failedGitt[0].error}
                </p>
              </div>
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={() => onRetryKeys(failedGitt.map((entry) => entry.cacheKey))}
              >
                <RotateCcw aria-hidden="true" />
                重试计算
              </button>
            </section>
          ) : (
            <section className="product-loading" aria-live="polite">
              <LoaderCircle className="spinner" aria-hidden="true" />
              <div>
                <strong>正在按已确认多化学配方分析 GITT</strong>
                <p>正在生成充放电分支、WH 表观扩散系数及两相平台标定结果。</p>
              </div>
            </section>
          ))}
      </>
    );
  }

  const { entry, sequenceProfile, cfxLit } = selectedGittProfile;
  const isCfx = cfxLit !== null && sequenceProfile.isCfxComparative;
  const activeMassProvenance =
    cfxLit?.activeMassProvenance ?? entry.analysis?.activeMassProvenance ?? null;
  const activeMassMg =
    activeMassProvenance?.activeMassG === null || activeMassProvenance?.activeMassG === undefined
      ? null
      : activeMassProvenance.activeMassG * 1000;
  const resolvedGittSettings = entry.resolvedSettings;
  const singleFaceAreaCm2 =
    entry.analysis?.gittResults.find((result) => result.singleFaceAreaCm2 !== null)
      ?.singleFaceAreaCm2 ??
    resolvedGittSettings?.recipeElectrodeAreaCm2 ??
    null;
  const cfxProgram = cfxLit?.programExecution ?? null;
  const cfxComparativeProfile = cfxLit?.comparativeProfile ?? null;
  const programEventByPulseId = new Map(
    (cfxProgram?.allEvents ?? []).map((event) => [event.sourcePulseId, event]),
  );
  const cfxPulseById = new Map(
    (cfxComparativeProfile?.pulses ?? []).map((pulse) => [pulse.sourcePulseId, pulse]),
  );
  const resultByPulseId = new Map(
    (entry.analysis?.gittResults ?? []).map((result) => [result.pulseId, result]),
  );
  const primaryProgram = cfxProgram?.allEvents[0]?.program ?? null;
  const diagnosticPulseId = diagnosticPulseIdForUniversal(
    sequenceProfile,
    cfxLit,
    selectedGittPulseId,
  );
  const diagnosticUniversalPulse =
    sequenceProfile.pulses.find((p) => p.pulseId === diagnosticPulseId) ??
    sequenceProfile.pulses[0] ??
    null;
  const diagnosticResult =
    diagnosticUniversalPulse === null
      ? null
      : resultByPulseId.get(diagnosticUniversalPulse.pulseId) ?? null;
  const diagnosticPlotModel =
    diagnosticResult === null
      ? null
      : buildGittPulsePlotModelV1(entry.loaded.canonical.rows, diagnosticResult);
  const visiblePulses = sequenceProfile.pulses.filter((pulse) => {
    if (gittEventFilter === 'main') {
      const base = hideTwoPhasePlateaus
        ? pulse.displayEligibleExcludingTwoPhase
        : pulse.displayEligible;
      return hideSphericalFoExceeded ? base && pulse.sphericalFoBoundaryExceeded !== true : base;
    }
    if (gittEventFilter === 'two_phase') return pulse.twoPhasePlateauSuspected;
    if (gittEventFilter === 'cutoff') return pulse.termination === 'stop_voltage_terminated';
    if (gittEventFilter === 'rest') {
      return (
        pulse.postRestState !== 'completed_standard_rest' &&
        pulse.postRestState !== 'completed_rest'
      );
    }
    return true;
  });
  const outdatedSnapshots = detectOutdatedMaterialSnapshots(recipe);
  const gittBadge = formatExportCountBadge(
    exportSelectionMode,
    gittExportSelection.gittSelectedCount,
    gittAvailableIds.length,
  );
  const gittZeroExportSelected =
    gittAvailableIds.length > 0 && gittExportSelection.gittSelectedCount === 0;
  const protocolVerdictReady = isCfx
    ? Boolean(cfxProgram?.programRecognized)
    : sequenceProfile.pulses.length > 0;

  return (
    <>
      <section className="product-page-header">
        <div>
          <h2>GITT 脉冲扩散动力学分析</h2>
          <p>
            {isCfx
              ? 'CFₓ 体系按端点公式 D = 4/(πτ) × (mVₘ/(MS))² × (ΔEs/ΔEₜ)² 计算；主图按中值电压 ≥ 1.5 V 筛选可比点，其余结果保留于下表及导出。'
              : `${sequenceProfile.materialDisplayName}（${cellConfigLabel(sequenceProfile.cellConfiguration)} · ${electrodeRoleLabel(sequenceProfile.electrodeRole)}）按 ${
                  sequenceProfile.diffusionGeometryMode === 'spherical_particle'
                    ? '球形颗粒 L = R_s/3'
                    : `平面等效 (${sequenceProfile.coatedSides} 面涂布)`
                } 计算 ${sequenceProfile.diffusivitySymbolUi}，并自动标定疑似两相平台与扩散极化 η_diff。`}
          </p>
        </div>
        <div className="product-section-heading__actions">
          <label className="product-select-field">
            <span>当前文件</span>
            <select
              value={entry.loaded.id}
              onChange={(event) => onSelectGittDatasetId(event.target.value)}
            >
              {gittEntries.map((candidate) => (
                <option key={candidate.loaded.id} value={candidate.loaded.id}>
                  {candidate.loaded.fileName}
                </option>
              ))}
            </select>
          </label>
          <label className="product-select-field">
            <span>Origin 风格</span>
            <select
              value={originStylePreset}
              onChange={(event) => onSetOriginStylePreset(event.target.value as OriginStylePreset)}
              title={ORIGIN_STYLE_PRESET_OPTIONS.find((o) => o.value === originStylePreset)?.hint}
              disabled={isBusy}
            >
              {ORIGIN_STYLE_PRESET_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="product-button product-button--secondary"
            onClick={onExportOriginGitt}
            disabled={
              gittExportSelection.gittSelectedCount === 0 ||
              gittAnalyzedProfiles.length === 0 ||
              isBusy ||
              analysisPending ||
              settingsPending ||
              gittScopedExportPending ||
              !isTauriRuntime()
            }
            title={
              gittZeroExportSelected
                ? '请至少勾选 1 条要导出的曲线'
                : '调用本机 OriginPro 导出 GITT 工程 (.opju)：全时程 E-t + 单脉冲三段解剖 + τ¹ᐟ²-V + 动力学曲线'
            }
          >
            {busyAction === 'export-origin-gitt' ? (
              <LoaderCircle className="spinner" aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
            {`导出 GITT Origin (.opju)${gittBadge}`}
          </button>
        </div>
      </section>

      <section
        className={`product-protocol-verdict ${
          protocolVerdictReady
            ? 'product-protocol-verdict--ready'
            : 'product-protocol-verdict--failed'
        }`}
      >
        <FlaskConical aria-hidden="true" />
        <div>
          <h3>
            {isCfx
              ? cfxProgram?.programRecognized
                ? cfxComparativeProfile?.headline
                : '未能从该文件识别有效的恒流脉冲–静置 GITT 工步循环'
              : `${sequenceProfile.materialDisplayName} (${cellConfigLabel(sequenceProfile.cellConfiguration)}) · 已识别 ${sequenceProfile.summary.totalPulseCount} 个脉冲 (${sequenceProfile.summary.branchCount} 个分支)`}
          </h3>
          <p>
            {isCfx
              ? cfxProgram?.programRecognized
                ? '达到时间上限并完成静置的脉冲进入主结果；首次触及截止电压后的协议截止与后续循环单独标记，保留用于审计与导出。'
                : '该文件仍可查看原始曲线，但在工步语义确认前不会自动生成 GITT 结果序列。'
              : sequenceProfile.advisories[0] ??
                '充放电双向分支已自动拆分，疑似两相平台点保留完整审计并在图中以复核态高亮提示。'}
          </p>
        </div>
      </section>

      <section className="product-kpi-row" aria-label="GITT 动力学摘要">
        <div>
          <strong>{sequenceProfile.summary.displayEligibleCount}</strong>
          <span>主图可比点</span>
        </div>
        <div>
          <strong>{sequenceProfile.summary.stopVoltageTerminatedCount}</strong>
          <span>触及截止脉冲</span>
        </div>
        <div>
          <strong>{sequenceProfile.summary.twoPhaseSuspectedCount}</strong>
          <span>疑似两相平台</span>
        </div>
        <div>
          <strong>
            {sequenceProfile.summary.dischargePulseCount} /{' '}
            {sequenceProfile.summary.chargePulseCount}
          </strong>
          <span>放电 / 充电脉冲</span>
        </div>
        <div>
          <strong>{formatScientific(sequenceProfile.summary.medianDAppCm2PerS)}</strong>
          <span>中位 {sequenceProfile.diffusivitySymbolUi} / cm²·s⁻¹</span>
        </div>
        <div>
          {sequenceProfile.summary.medianPolarizationOverpotentialMv !== null ? (
            <>
              <strong>
                {`${formatNumber(sequenceProfile.summary.medianPolarizationOverpotentialMv, 4)} mV`}
              </strong>
              <span title="脉冲非欧姆扩散极化增量 |ΔEₜ − ΔEs|，不含瞬态 iR 压降">
                中位扩散极化 η_diff
              </span>
            </>
          ) : cfxComparativeProfile?.summary.medianAbsolutePulseEndPolarizationV !== null &&
            cfxComparativeProfile?.summary.medianAbsolutePulseEndPolarizationV !== undefined ? (
            <>
              <strong>
                {formatPotential(
                  cfxComparativeProfile.summary.medianAbsolutePulseEndPolarizationV,
                )}
              </strong>
              <span title="CFx 脉冲加载端电压变化幅值 |ΔEₜ| = |E_end − E(t0⁺)|（不含瞬态 iR 压降）">
                中位脉冲端压降 |ΔEₜ|
              </span>
            </>
          ) : (
            <>
              <strong>暂无</strong>
              <span title="脉冲非欧姆扩散极化增量 |ΔEₜ − ΔEs|，不含瞬态 iR 压降">
                中位扩散极化 η_diff
              </span>
            </>
          )}
        </div>
      </section>

      <section className="product-section product-section--two-column">
        <div style={{ minWidth: 0 }}>
          <div className="product-section-heading">
            <div>
              <h3>完整电压与时间曲线</h3>
            </div>
            <div className="product-section-heading__actions">
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={onToggleGittShowAllFiles}
                aria-pressed={gittShowAllFiles}
                title="切换完整电压与时间曲线的文件范围"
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
              onToggle={(id, options) => onToggleGittSeries(id, options?.solo)}
              onSelectAll={onSelectAllGitt}
              onInvert={onInvertGitt}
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
            onToggleSeries={
              gittShowAllFiles ? (id, ev) => onToggleGittSeries(id, ev.altKey) : undefined
            }
            onPointClick={(point) => {
              const sepIndex = point.id.indexOf(':');
              if (sepIndex <= 0) return;
              const entryId = point.id.slice(0, sepIndex);
              const rowId = point.id.slice(sepIndex + 1);
              const owner = gittAnalyzedProfiles.find((item) => item.entry.loaded.id === entryId);
              if (!owner) return;
              const clickedRow = owner.entry.loaded.canonical.rows.find(
                (row) => row.rowId === rowId,
              );
              if (!clickedRow) return;
              const stepInfo = gittOverviewStepInfoByEntryId
                .get(entryId)
                ?.get(clickedRow.analysisStepId);
              if (stepInfo) onSelectGittDiagnostic(entryId, stepInfo.pulseId);
            }}
            emptyMessage={
              gittShowAllFiles && effectiveGittVisibleIds.size === 0
                ? '当前已隐藏全部 GITT 曲线，点击上方标签或下方图例可恢复显示。'
                : '没有可绘制的完整 GITT 电压时间记录。'
            }
          />
          <p className="product-insight product-insight--information">
            鼠标移入曲线可查看实时时间、电压、电流与所属脉冲阶段，点击脉冲段可直接切换下方单段过程图。总览图按原始文件分别从
            0 min 复现电压轨迹，不把多个文件拼接。
          </p>
        </div>
        <aside className="product-assumption-panel">
          <h3>模型口径与已确认物理参数</h3>
          {outdatedSnapshots.length > 0 && (
            <div className="product-callout product-callout--caution" role="status">
              <Info aria-hidden="true" />
              <div>
                <strong>旧工程历史材料预设快照复现中</strong>
                <p>
                  {outdatedSnapshots.map((s) => `${s.shortLabel} (${s.changesSummary})`).join('；')}
                  。当前仍按原档常数复现，用户手动覆写值将自动保留。
                </p>
                <button
                  type="button"
                  className="product-recipe__suggestion-chip"
                  onClick={onUpgradeMaterialSnapshots}
                >
                  一键升级至 v1.1.0 并重算
                </button>
              </div>
            </div>
          )}
          <dl>
            <div>
              <dt>材料体系</dt>
              <dd>
                {resolveSequenceMaterialShortLabel(
                  sequenceProfile,
                  entry.resolvedSettings?.recipeMaterialProfileId,
                )}{' '}
                ({cellConfigLabel(sequenceProfile.cellConfiguration)})
              </dd>
            </div>
            <div>
              <dt>活性质量</dt>
              <dd>
                {activeMassMg === null
                  ? sequenceProfile.diffusionGeometryMode === 'spherical_particle'
                    ? '球形模式可选'
                    : '文件中未提供'
                  : `${formatNumber(activeMassMg, 6)} mg`}
              </dd>
            </div>
            <div>
              <dt>特征尺度模式</dt>
              <dd>
                {sequenceProfile.diffusionGeometryMode === 'spherical_particle'
                  ? `球形颗粒 L=R_s/3 (r=${sequenceProfile.particleRadiusUm ?? '—'} μm)`
                  : `平面等效 (${sequenceProfile.coatedSides} 面涂布)`}
              </dd>
            </div>
            <div>
              <dt>极片单面面积</dt>
              <dd>
                {singleFaceAreaCm2 === null
                  ? '不适用 / 未填'
                  : `${formatNumber(singleFaceAreaCm2, 6)} cm²`}
              </dd>
            </div>
            <div>
              <dt>材料密度</dt>
              <dd>
                {resolvedGittSettings?.material.densityGPerCm3 === null ||
                resolvedGittSettings?.material.densityGPerCm3 === undefined
                  ? '未提供'
                  : `${formatNumber(resolvedGittSettings.material.densityGPerCm3, 6)} g/cm³`}
              </dd>
            </div>
            <div>
              <dt>有效载流子</dt>
              <dd>
                {sequenceProfile.diffusivitySymbolUi} ({sequenceProfile.mobileIon})
              </dd>
            </div>
            <div>
              <dt title="脉冲开启带符号瞬态跃变 E(t0⁺) − E_pre（充电为正、放电为负）">
                中位瞬态 iR 压降
              </dt>
              <dd>
                {sequenceProfile.summary.medianIrDropMv !== null
                  ? `${formatNumber(sequenceProfile.summary.medianIrDropMv, 4)} mV`
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>中位极化电阻 R_app</dt>
              <dd>{formatResistance(sequenceProfile.summary.medianApparentPulseResistanceOhm)}</dd>
            </div>
            {primaryProgram && (
              <>
                <div>
                  <dt>脉冲上限 / 后静置</dt>
                  <dd>
                    {formatSeconds(primaryProgram.plannedPulseDurationS)} /{' '}
                    {formatSeconds(primaryProgram.plannedPostRestDurationS)}
                  </dd>
                </div>
                <div>
                  <dt>电压截止</dt>
                  <dd>
                    {primaryProgram.stopVoltageV === null
                      ? '未读取到'
                      : `${formatNumber(primaryProgram.stopVoltageV, 4)} V`}
                  </dd>
                </div>
              </>
            )}
          </dl>
          <p>
            工步时间与电压来自导入文件；球形模式直接采用特征扩散长度 L = R_s / 3，平面模式采用 L =
            m / (ρ·S·N_sides)；小扰动比 Q_ref 默认基于理论比容量（LCO/NCM 等可在材料栏覆写实际可逆容量）。
          </p>
        </aside>
      </section>

      <div id="gitt-pulse-diagnostics">
        {diagnosticUniversalPulse !== null &&
        diagnosticResult !== null &&
        diagnosticPlotModel !== null ? (
          <GittLiteratureDiagnostics
            model={diagnosticPlotModel}
            result={diagnosticResult}
            pulseOrder={diagnosticUniversalPulse.sourceOrder}
            sourceLabel={entry.loaded.fileName}
            onOpenAudit={() => onOpenPulseAudit(entry.loaded.id, diagnosticUniversalPulse.pulseId)}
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
              onClick={onToggleGittShowAllFiles}
              aria-pressed={gittShowAllFiles}
              title="切换对比图的文件范围"
            >
              {gittShowAllFiles ? '仅显示当前文件' : '显示全部文件'}
            </button>
            {gittYMetricMode === 'd_app' && (
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={onToggleGittReverseY}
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
                onClick={() => onSetGittYMetricMode('d_app')}
                aria-pressed={gittYMetricMode === 'd_app'}
              >
                扩散系数 D
              </button>
              <button
                type="button"
                className={gittYMetricMode === 'overpotential' ? 'is-active' : ''}
                onClick={() => onSetGittYMetricMode('overpotential')}
                aria-pressed={gittYMetricMode === 'overpotential'}
                title="脉冲非欧姆极化增量 |ΔEₜ − ΔEs|，不含瞬态 iR 压降"
              >
                扩散极化 η_diff
              </button>
              <button
                type="button"
                className={gittYMetricMode === 'apparent_r' ? 'is-active' : ''}
                onClick={() => onSetGittYMetricMode('apparent_r')}
                aria-pressed={gittYMetricMode === 'apparent_r'}
              >
                脉冲内阻 R_app
              </button>
            </div>
            <div className="product-filter-group" role="group" aria-label="切换 GITT 横轴坐标">
              <button
                type="button"
                className={gittXAxisMode === 'voltage' ? 'is-active' : ''}
                onClick={() => onSetGittXAxisMode('voltage')}
                aria-pressed={gittXAxisMode === 'voltage'}
              >
                中值电压 (V)
              </button>
              <button
                type="button"
                className={gittXAxisMode === 'specific_capacity' ? 'is-active' : ''}
                onClick={() => onSetGittXAxisMode('specific_capacity')}
                aria-pressed={gittXAxisMode === 'specific_capacity'}
              >
                比容量 (mAh/g)
              </button>
              <button
                type="button"
                className={gittXAxisMode === 'soc' ? 'is-active' : ''}
                onClick={() => onSetGittXAxisMode('soc')}
                aria-pressed={gittXAxisMode === 'soc'}
              >
                SOC (%)
              </button>
              <button
                type="button"
                className={gittXAxisMode === 'progress' ? 'is-active' : ''}
                onClick={() => onSetGittXAxisMode('progress')}
                aria-pressed={gittXAxisMode === 'progress'}
              >
                半周进度 (%)
              </button>
            </div>
          </div>
          <button
            type="button"
            className={`product-toggle-pill ${hideTwoPhasePlateaus ? 'is-active' : ''}`}
            onClick={onToggleHideTwoPhase}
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
              onClick={onToggleHideSphericalFo}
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
          onToggleSeries={
            gittShowAllFiles ? (id, ev) => onToggleGittSeries(id, ev.altKey) : undefined
          }
          selectedId={diagnosticUniversalPulse?.pulseId ?? null}
          formatX={(value) =>
            gittXAxisMode === 'specific_capacity'
              ? `${formatNumber(value, 4)} mAh/g`
              : gittXAxisMode === 'soc' || gittXAxisMode === 'progress'
                ? `${formatNumber(value, 4)}%`
                : `${formatNumber(value, 5)} V`
          }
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
            if (ownerId) onSelectGittDiagnostic(ownerId, point.id);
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
          <div>
            <h3>逐脉冲文件适配结果</h3>
          </div>
          <div className="product-filter-group" role="group" aria-label="筛选 GITT 脉冲事件">
            {(
              [
                [
                  'main',
                  `主序列 ${
                    sequenceProfile.pulses.filter((pulse) => {
                      const base = hideTwoPhasePlateaus
                        ? pulse.displayEligibleExcludingTwoPhase
                        : pulse.displayEligible;
                      return hideSphericalFoExceeded
                        ? base && pulse.sphericalFoBoundaryExceeded !== true
                        : base;
                    }).length
                  }`,
                ],
                ['two_phase', `疑似两相 ${sequenceProfile.summary.twoPhaseSuspectedCount}`],
                ['cutoff', `截止早停 ${sequenceProfile.summary.stopVoltageTerminatedCount}`],
                [
                  'rest',
                  `静置截断 ${sequenceProfile.summary.postRestAbsentOrTruncatedCount}`,
                ],
                ['all', `全部 ${sequenceProfile.pulses.length}`],
              ] as const
            ).map(([filter, label]) => (
              <button
                type="button"
                key={filter}
                className={gittEventFilter === filter ? 'is-active' : ''}
                onClick={() => onSetGittEventFilter(filter)}
                aria-pressed={gittEventFilter === filter}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="product-table-wrap" role="region" aria-label="GITT 脉冲适配结果" tabIndex={0}>
          <table className="product-table">
            <thead>
              <tr>
                <th className="product-table__number">脉冲</th>
                <th>方向</th>
                <th className="product-table__number">实际时长</th>
                <th className="product-table__number">中值电压</th>
                <th className="product-table__number">比容量</th>
                <th className="product-table__number">校准 SOC</th>
                <th className="product-table__number">半周进度</th>
                <th>工步结束</th>
                <th>后静置</th>
                <th>协议 / 物相状态</th>
                <th className="product-table__number">{sequenceProfile.diffusivitySymbolUi}</th>
                <th className="product-table__number">过电位 η</th>
                <th className="product-table__number">拟合 R²</th>
              </tr>
            </thead>
            <tbody>
              {visiblePulses.map((pulse) => {
                const programEvent = programEventByPulseId.get(pulse.pulseId) ?? null;
                const cfxPulse = cfxPulseById.get(pulse.pulseId) ?? null;
                return (
                  <tr
                    key={pulse.pulseId}
                    className={
                      diagnosticUniversalPulse?.pulseId === pulse.pulseId ? 'is-selected' : ''
                    }
                    aria-selected={diagnosticUniversalPulse?.pulseId === pulse.pulseId}
                    onClick={() => onSelectGittDiagnostic(entry.loaded.id, pulse.pulseId)}
                    tabIndex={0}
                    onKeyDown={(eventKey) => {
                      if (eventKey.key === 'Enter' || eventKey.key === ' ') {
                        eventKey.preventDefault();
                        onSelectGittDiagnostic(entry.loaded.id, pulse.pulseId);
                      }
                    }}
                  >
                    <td className="product-table__number">#{pulse.sourceOrder}</td>
                    <td>
                      <span
                        className={`product-badge-pill ${
                          pulse.polarity === 'charge' ? 'product-badge-pill--accent' : ''
                        }`}
                      >
                        {pulse.polarity === 'charge' ? 'Chg' : 'DChg'}
                      </span>
                    </td>
                    <td className="product-table__number">
                      {formatSeconds(programEvent?.actualPulseDurationS ?? pulse.pulseDurationS)}
                    </td>
                    <td className="product-table__number">
                      {formatPotential(pulse.medianVoltageV)}
                    </td>
                    <td className="product-table__number">
                      {pulse.cumulativeSpecificCapacityMahPerG !== null
                        ? `${formatNumber(pulse.cumulativeSpecificCapacityMahPerG, 4)} mAh/g`
                        : '—'}
                    </td>
                    <td className="product-table__number">
                      {pulse.socPct !== null ? `${formatNumber(pulse.socPct, 4)}%` : '—'}
                    </td>
                    <td className="product-table__number">
                      {pulse.halfCycleProgressPct !== null
                        ? `${formatNumber(pulse.halfCycleProgressPct, 4)}%`
                        : '—'}
                    </td>
                    <td>
                      {newareTerminationLabel(
                        programEvent?.termination ?? pulse.termination,
                        isCfx,
                      )}
                    </td>
                    <td>
                      {newareRestLabel(programEvent?.postRestState ?? pulse.postRestState, isCfx)}
                    </td>
                    <td>
                      {cfxPulse ? (
                        <span
                          className={`product-state product-state--${cfxGittEventTone(cfxPulse.eventClassification)}`}
                        >
                          {cfxGittEventLabel(cfxPulse.eventClassification)}
                        </span>
                      ) : (
                        <span
                          className={`product-state product-state--${universalProtocolTone(pulse.protocolStatus)}`}
                        >
                          {universalProtocolLabel(pulse.protocolStatus)}
                        </span>
                      )}
                      {pulse.twoPhasePlateauSuspected && (
                        <span
                          className="product-badge-pill product-badge-pill--caution"
                          style={{ marginLeft: '4px' }}
                        >
                          两相平台
                        </span>
                      )}
                    </td>
                    <td className="product-table__number">
                      {formatScientific(pulse.dAppCm2PerS)}
                    </td>
                    <td className="product-table__number">
                      {pulse.polarizationOverpotentialMv !== null
                        ? `${formatNumber(pulse.polarizationOverpotentialMv, 4)} mV`
                        : '—'}
                    </td>
                    <td className="product-table__number">
                      {pulse.rSquared === null ? '—' : pulse.rSquared.toFixed(5)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
