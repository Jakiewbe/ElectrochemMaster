import { AlertTriangle, Download, FilePlus2, LoaderCircle, RotateCcw } from 'lucide-react';
import type { DcrPlotXAxisModeV1, DcrPlotYAxisModeV1 } from '../../app/dcrPlotExport';
import type { BatchAnalysisEntryV1 } from '../../app/useBatchAnalysis';
import {
  formatLocalizedNumber as formatNumber,
  formatResistanceOhm as formatResistance,
  formatShortFileName as shortFileName,
} from '../../components/formatters';
import { BatchTrendPlot, type BatchTrendPoint } from '../../components/workbench/BatchTrendPlot';
import {
  SeriesVisibilityBar,
  type SeriesVisibilityItem,
} from '../../components/workbench/SeriesVisibilityBar';
import {
  ORIGIN_STYLE_PRESET_OPTIONS,
  type OriginStylePreset,
} from '../../platform/originBridge';
import { isTauriRuntime } from '../../platform/tauriRuntime';
import type {
  DcrBatchDatasetInputV1,
  DcrBatchEventV1,
  DcrBatchPointKeyV1,
  DcrBatchPointStateV1,
  DcrBatchWorkbenchViewModelV1,
} from '../../product/dcr';
import {
  resolveExportDatasetIdsV1,
  type ExportSelectionModeV1,
} from '../../product/seriesSelection';
import { PulseEmptyState } from './PulseEmptyState';
import {
  ALL_DCR_METRIC_SPECS,
  formatExportCountBadge,
  formatSeconds,
  pointStateLabel,
  positiveOrNull,
  type AuditFocus,
  type BusyAction,
  type DcrFilter,
} from './pulseHelpers';

type ExportSelectionSummary = ReturnType<typeof resolveExportDatasetIdsV1>;

export interface PulseDcrPageProps {
  entries: readonly BatchAnalysisEntryV1[];
  dcrInputs: readonly DcrBatchDatasetInputV1[];
  analyzedDcrEntries: readonly BatchAnalysisEntryV1[];
  selectedDcrEntry: BatchAnalysisEntryV1 | null;
  dcrModel: DcrBatchWorkbenchViewModelV1;
  dcrMetric: DcrBatchPointKeyV1;
  dcrMetricSelection: 'auto' | DcrBatchPointKeyV1;
  selectedMetricSpec: { displayLabel: string };
  availableDcrMetricKeys: readonly DcrBatchPointKeyV1[];
  dcrFilter: DcrFilter;
  dcrShowAllFiles: boolean;
  dcrTraceWindow: 'full' | 'pulse_zoom';
  dcrTrimInitialRest: boolean;
  dcrXAxisMode: DcrPlotXAxisModeV1;
  dcrYAxisMode: DcrPlotYAxisModeV1;
  dcrAreaOverrideInput: string;
  dcrAvailableIds: readonly string[];
  effectiveDcrVisibleIds: ReadonlySet<string>;
  dcrHiddenIds: ReadonlySet<string>;
  dcrTrendHiddenIds: ReadonlySet<string>;
  dcrVisibilityItems: SeriesVisibilityItem[];
  dcrExportSelection: ExportSelectionSummary;
  exportSelectionMode: ExportSelectionModeV1;
  dcrOverviewBundle: { points: BatchTrendPoint[]; pulseZoomEndMin: number };
  dcrTrendBundle: {
    points: BatchTrendPoint[];
    effectiveXMode: string;
    xLabel: string;
    yLabel: string;
    hasMissingAreaForAsr: boolean;
    eventByPointId: ReadonlyMap<string, DcrBatchEventV1>;
  };
  filteredDcrEvents: readonly DcrBatchEventV1[];
  dcrEventOrderByKey: ReadonlyMap<string, number>;
  auditFocus: AuditFocus;
  originStylePreset: OriginStylePreset;
  isBusy: boolean;
  busyAction: BusyAction | null;
  analysisPending: boolean;
  settingsPending: boolean;
  resolveConfirmedDcrAreaCm2: (sourceFileHash: string) => number | null;
  onTriggerImport: () => void;
  onRetryKeys: (keys: Array<string | null>) => void;
  onSelectDatasetId: (id: string) => void;
  onSetDcrShowAllFiles: (showAll: boolean) => void;
  onSetDcrTraceWindow: (window: 'full' | 'pulse_zoom') => void;
  onToggleDcrTrimInitialRest: () => void;
  onSetDcrFilter: (filter: DcrFilter) => void;
  onSetDcrMetricSelection: (selection: 'auto' | DcrBatchPointKeyV1) => void;
  onSetDcrXAxisMode: (mode: DcrPlotXAxisModeV1) => void;
  onSetDcrYAxisMode: (mode: DcrPlotYAxisModeV1) => void;
  onChangeDcrAreaOverride: (raw: string) => void;
  onApplyDcrAreaToAll: (areaCm2: number) => void;
  onToggleDcrSeries: (id: string, solo?: boolean) => void;
  onSelectAllDcr: () => void;
  onInvertDcr: () => void;
  onOpenDcrAudit: (event: DcrBatchEventV1) => void;
  onSetOriginStylePreset: (preset: OriginStylePreset) => void;
  onExportOriginDcr: () => void;
}

export function PulseDcrPage({
  entries,
  dcrInputs,
  analyzedDcrEntries,
  selectedDcrEntry,
  dcrModel,
  dcrMetric,
  dcrMetricSelection,
  selectedMetricSpec,
  availableDcrMetricKeys,
  dcrFilter,
  dcrShowAllFiles,
  dcrTraceWindow,
  dcrTrimInitialRest,
  dcrXAxisMode,
  dcrYAxisMode,
  dcrAreaOverrideInput,
  dcrAvailableIds,
  effectiveDcrVisibleIds,
  dcrHiddenIds,
  dcrTrendHiddenIds,
  dcrVisibilityItems,
  dcrExportSelection,
  exportSelectionMode,
  dcrOverviewBundle,
  dcrTrendBundle,
  filteredDcrEvents,
  dcrEventOrderByKey,
  auditFocus,
  originStylePreset,
  isBusy,
  busyAction,
  analysisPending,
  settingsPending,
  resolveConfirmedDcrAreaCm2,
  onTriggerImport,
  onRetryKeys,
  onSelectDatasetId,
  onSetDcrShowAllFiles,
  onSetDcrTraceWindow,
  onToggleDcrTrimInitialRest,
  onSetDcrFilter,
  onSetDcrMetricSelection,
  onSetDcrXAxisMode,
  onSetDcrYAxisMode,
  onChangeDcrAreaOverride,
  onApplyDcrAreaToAll,
  onToggleDcrSeries,
  onSelectAllDcr,
  onInvertDcr,
  onOpenDcrAudit,
  onSetOriginStylePreset,
  onExportOriginDcr,
}: PulseDcrPageProps) {
  const dcrEntries = entries.filter((entry) => entry.classification.analysisKind === 'dcr');
  if (dcrEntries.length === 0) {
    return (
      <PulseEmptyState
        title="还没有识别到 DCR 文件"
        detail="导入包含小电流放电 → 静置 → 大电流放电的 Neware NDAX 或 LAND CEX 后，这里按论文公式汇总两电流终止点 DCR。"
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
  if (dcrInputs.length === 0) {
    const dcrPending = dcrEntries.some((entry) => entry.pending);
    const failedDcr = dcrEntries.filter((entry) => entry.error !== null);
    if (!dcrPending && failedDcr.length > 0) {
      return (
        <section className="product-callout product-callout--danger">
          <AlertTriangle aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <strong>DCR 批次计算失败</strong>
            <p>
              {failedDcr[0].loaded.fileName}: {failedDcr[0].error}
            </p>
          </div>
          <button
            type="button"
            className="product-button product-button--secondary"
            onClick={() => onRetryKeys(failedDcr.map((entry) => entry.cacheKey))}
          >
            <RotateCcw aria-hidden="true" />
            重试计算
          </button>
        </section>
      );
    }
    return (
      <section className="product-loading">
        <LoaderCircle className="spinner" aria-hidden="true" />
        <div>
          <strong>正在分析 DCR 批次</strong>
          <p>完成后会生成可筛选的脉冲趋势，而不是逐文件表格。</p>
        </div>
      </section>
    );
  }

  const visibleScopeEvents = dcrModel.events.filter((event) =>
    dcrShowAllFiles
      ? effectiveDcrVisibleIds.has(event.dataset.datasetId)
      : event.dataset.datasetId === selectedDcrEntry?.loaded.id,
  );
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
  const dcrZeroExportSelected =
    dcrAvailableIds.length > 0 && dcrExportSelection.dcrSelectedCount === 0;
  const visibleDcrDatasetCount = dcrShowAllFiles
    ? effectiveDcrVisibleIds.size
    : selectedDcrEntry
      ? 1
      : 0;
  const hasHppc = dcrModel.events.some((event) => event.protocolKind === 'hppc_bidirectional');

  return (
    <>
      <section className="product-page-header">
        <div>
          <h2>{hasHppc ? '脉冲内阻 (DCR / HPPC) 分析' : '脉冲内阻 (DCR) 分析'}</h2>
          <p>
            支持两电流差分、静置转单脉冲 DCIR 与整芯双向 HPPC；按目标时间点直接计算，缺失点保持留空不插值。
          </p>
        </div>
        <div className="product-section-heading__actions">
          <span className="product-method-pill" title="当前统计与演变对比的 DCR 脉冲采样点口径">
            计算口径 · {selectedMetricSpec.displayLabel}
          </span>
          <select
            className="ecm-select ecm-select--compact"
            aria-label="DCR Origin 导出期刊风格"
            value={originStylePreset}
            onChange={(e) => onSetOriginStylePreset(e.target.value as OriginStylePreset)}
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
            onClick={onExportOriginDcr}
            disabled={
              dcrExportSelection.dcrSelectedCount === 0 ||
              dcrModel.counts.eventCount === 0 ||
              isBusy ||
              analysisPending ||
              settingsPending ||
              !isTauriRuntime()
            }
            title={
              dcrZeroExportSelected
                ? '请至少勾选 1 条要导出的曲线'
                : '调用本机 OriginPro 导出 DCR 工程 (.opju)：完整放电电压曲线 + 脉冲区放大电压图 + 分组柱状图 + 演变折线图'
            }
          >
            {busyAction === 'export-origin-dcr' ? (
              <LoaderCircle className="spinner" aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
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
          <span>
            {dcrShowAllFiles && visibleDcrDatasetCount < dcrModel.counts.datasetCount
              ? '显示 / 已分析文件'
              : '已分析文件'}
          </span>
        </div>
        <div>
          <strong>{visibleScopeEvents.length}</strong>
          <span>识别脉冲</span>
        </div>
        <div>
          <strong>{pointCounts.usable}</strong>
          <span>直接结果</span>
        </div>
        <div>
          <strong>{pointCounts.review}</strong>
          <span>结果含提示</span>
        </div>
        <div>
          <strong>{pointCounts.missing}</strong>
          <span>目标点缺失</span>
        </div>
      </section>

      <section className="product-section product-section--trend">
        <div className="product-section-heading product-section-heading--toolbar">
          <div>
            <h3>DCR 时间与电压曲线对比</h3>
          </div>
          <div className="product-section-heading__actions" style={{ flexWrap: 'wrap', gap: '8px' }}>
            {!dcrShowAllFiles && analyzedDcrEntries.length > 1 && selectedDcrEntry && (
              <label className="product-select-field">
                <span>当前文件</span>
                <select
                  value={selectedDcrEntry.loaded.id}
                  onChange={(ev) => onSelectDatasetId(ev.target.value)}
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
                  onClick={() => onSetDcrShowAllFiles(true)}
                  aria-pressed={dcrShowAllFiles}
                >
                  全部文件叠加 ({analyzedDcrEntries.length})
                </button>
                <button
                  type="button"
                  className={!dcrShowAllFiles ? 'is-active' : ''}
                  onClick={() => onSetDcrShowAllFiles(false)}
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
                onClick={() => onSetDcrTraceWindow('full')}
                aria-pressed={dcrTraceWindow === 'full'}
              >
                完整放电全程
              </button>
              <button
                type="button"
                className={dcrTraceWindow === 'pulse_zoom' ? 'is-active' : ''}
                onClick={() => onSetDcrTraceWindow('pulse_zoom')}
                aria-pressed={dcrTraceWindow === 'pulse_zoom'}
                title="仅聚焦前 4 次高低倍率脉冲与弛豫阶段，放大对比电压降幅度"
              >
                脉冲区放大
              </button>
            </div>
            <button
              type="button"
              className="product-button product-button--secondary"
              onClick={onToggleDcrTrimInitialRest}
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
            onToggle={(id, options) => onToggleDcrSeries(id, options?.solo)}
            onSelectAll={onSelectAllDcr}
            onInvert={onInvertDcr}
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
          onToggleSeries={
            dcrShowAllFiles ? (id, ev) => onToggleDcrSeries(id, ev.altKey) : undefined
          }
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
              onSelectDatasetId(entryId);
              return;
            }
            const matchedEvent = dcrModel.events.find(
              (ev) =>
                ev.dataset.datasetId === entryId &&
                ev.eventId.endsWith(`:dcr:${clickedRow.analysisStepId}`),
            );
            if (matchedEvent) onOpenDcrAudit(matchedEvent);
            else onSelectDatasetId(entryId);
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
            <h3>
              {selectedMetricSpec.displayLabel}{' '}
              {dcrYAxisMode === 'asr_ohm_cm2' ? 'ASR' : 'DCR'} 演变对比
            </h3>
          </div>
          <div className="product-filter-group" role="group" aria-label="筛选 DCR 结果">
            {(
              [
                ['all', '全部'],
                ['usable', '直接结果'],
                ['review', '含提示'],
                ['missing', '缺失'],
              ] as const
            ).map(([value, label]) => (
              <button
                type="button"
                key={value}
                className={dcrFilter === value ? 'is-active' : ''}
                onClick={() => onSetDcrFilter(value)}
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
                onChange={(ev) =>
                  onSetDcrMetricSelection(ev.target.value as 'auto' | DcrBatchPointKeyV1)
                }
              >
                <option value="auto">自动匹配 ({selectedMetricSpec.displayLabel})</option>
                {ALL_DCR_METRIC_SPECS.map((spec) => (
                  <option key={spec.key} value={spec.key}>
                    {spec.displayLabel}
                    {availableDcrMetricKeys.includes(spec.key) ? '' : ' (无数据)'}
                  </option>
                ))}
              </select>
            </label>
            <label className="product-select-field">
              <span>横轴</span>
              <select
                aria-label="选择 DCR 横轴"
                value={dcrXAxisMode}
                onChange={(ev) => onSetDcrXAxisMode(ev.target.value as DcrPlotXAxisModeV1)}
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
                onClick={() => onSetDcrYAxisMode('ohm')}
                aria-pressed={dcrYAxisMode === 'ohm'}
              >
                R / Ω
              </button>
              <button
                type="button"
                className={dcrYAxisMode === 'asr_ohm_cm2' ? 'is-active' : ''}
                onClick={() => onSetDcrYAxisMode('asr_ohm_cm2')}
                aria-pressed={dcrYAxisMode === 'asr_ohm_cm2'}
              >
                ASR / Ω·cm²
              </button>
            </div>
            {dcrYAxisMode === 'asr_ohm_cm2' && (
              <label className="product-area-inline-input">
                <span>
                  {selectedDcrEntry
                    ? `${shortFileName(selectedDcrEntry.loaded.fileName, 16)} 面积`
                    : '极片面积'}
                </span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  aria-label="DCR 极片面积 cm2"
                  placeholder="必填"
                  value={dcrAreaOverrideInput}
                  onChange={(ev) => onChangeDcrAreaOverride(ev.target.value)}
                />
                <span>cm²</span>
                {analyzedDcrEntries.length > 1 &&
                  positiveOrNull(Number(dcrAreaOverrideInput)) !== null && (
                    <button
                      type="button"
                      className="product-inline-link-btn"
                      onClick={() => {
                        const validArea = positiveOrNull(Number(dcrAreaOverrideInput));
                        if (validArea !== null) onApplyDcrAreaToAll(validArea);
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
          onToggleSeries={
            dcrShowAllFiles ? (id, ev) => onToggleDcrSeries(id, ev.altKey) : undefined
          }
          formatX={(value) =>
            dcrTrendBundle.effectiveXMode === 'soc'
              ? `${formatNumber(value, 4)}%`
              : dcrTrendBundle.effectiveXMode === 'ocv'
                ? `${formatNumber(value, 4)} V`
                : dcrTrendBundle.effectiveXMode === 'pulse_index'
                  ? `#${Math.round(value)}`
                  : `${Math.round(value)} min`
          }
          formatY={(value) =>
            dcrYAxisMode === 'asr_ohm_cm2'
              ? `${formatNumber(value, 4)} Ω·cm²`
              : formatResistance(value)
          }
          selectedId={auditFocus?.eventKey ? `${auditFocus.eventKey}:${auditFocus.metricKey}` : null}
          onPointClick={(point) => {
            const event = dcrTrendBundle.eventByPointId.get(point.id);
            if (event) onOpenDcrAudit(event);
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
          <p className="product-insight product-insight--caution">
            尚未设置有效极片几何面积，ASR 数值将暂缺；可在右上角直接输入面积或回项目数据页确认。
          </p>
        )}
        {dcrModel.insights.map((insight) => (
          <p className={`product-insight product-insight--${insight.tone}`} key={insight.code}>
            {insight.message}
          </p>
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
            <thead>
              <tr>
                <th>文件</th>
                <th className="product-table__number">脉冲</th>
                <th>方向</th>
                <th className="product-table__number">SOC / OCV</th>
                <th className="product-table__number">
                  {selectedMetricSpec.displayLabel}
                  {dcrYAxisMode === 'asr_ohm_cm2' ? ' ASR' : ''}
                </th>
                <th>状态</th>
                <th className="product-table__number">实际采样</th>
                <th>原因</th>
              </tr>
            </thead>
            <tbody>
              {filteredDcrEvents.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    {dcrShowAllFiles && effectiveDcrVisibleIds.size === 0
                      ? '当前已隐藏全部 DCR 曲线；请在上方勾选至少 1 条曲线查看脉冲明细。'
                      : '当前筛选条件下没有脉冲记录。'}
                  </td>
                </tr>
              ) : (
                filteredDcrEvents.map((event, index) => {
                  const point =
                    event.points.find((candidate) => candidate.key === dcrMetric) ??
                    event.points.find((candidate) => candidate.reportedResistanceOhm !== null) ??
                    event.points[0];
                  if (!point) return null;
                  const pulseOrder = dcrEventOrderByKey.get(event.eventKey) ?? index + 1;
                  const eventAreaCm2 = resolveConfirmedDcrAreaCm2(event.dataset.sourceFileHash);
                  const displayVal =
                    dcrYAxisMode === 'asr_ohm_cm2' &&
                    point.reportedResistanceOhm !== null &&
                    eventAreaCm2 !== null
                      ? `${formatNumber(point.reportedResistanceOhm * eventAreaCm2, 4)} Ω·cm²`
                      : formatResistance(point.reportedResistanceOhm);
                  const socOcvText =
                    event.socPrePulsePct !== null && event.socPrePulsePct !== undefined
                      ? `${formatNumber(event.socPrePulsePct, 4)}%${
                          event.ocvBaselineV !== null && event.ocvBaselineV !== undefined
                            ? ` · ${event.ocvBaselineV.toFixed(3)} V`
                            : ''
                        }`
                      : event.ocvBaselineV !== null && event.ocvBaselineV !== undefined
                        ? `${event.ocvBaselineV.toFixed(4)} V`
                        : '—';
                  return (
                    <tr
                      key={event.eventKey}
                      onClick={() => onOpenDcrAudit(event)}
                      tabIndex={0}
                      onKeyDown={(eventKey) => {
                        if (eventKey.key === 'Enter' || eventKey.key === ' ') {
                          eventKey.preventDefault();
                          onOpenDcrAudit(event);
                        }
                      }}
                    >
                      <td title={event.dataset.fileName}>{shortFileName(event.dataset.fileName)}</td>
                      <td className="product-table__number">#{pulseOrder}</td>
                      <td>
                        <span
                          className={`product-badge-pill ${
                            event.pulsePolarity === 'charge' ? 'product-badge-pill--accent' : ''
                          }`}
                        >
                          {event.pulsePolarity === 'charge' ? 'Regen Chg' : 'DChg'}
                        </span>
                      </td>
                      <td className="product-table__number">{socOcvText}</td>
                      <td className="product-table__number">{displayVal}</td>
                      <td>
                        <span className={`product-state product-state--${point.state}`}>
                          {pointStateLabel(point.state)}
                        </span>
                        {event.earlyCutoffTerminated && (
                          <span
                            className="product-badge-pill product-badge-pill--caution"
                            style={{ marginLeft: '4px' }}
                          >
                            触发早截断
                          </span>
                        )}
                      </td>
                      <td className="product-table__number">
                        {formatSeconds(point.actualElapsedFromTransitionS)}
                      </td>
                      <td title={point.qcCodes.join(' · ')}>
                        {point.qcCodes.length > 0 ? point.qcCodes.slice(0, 2).join(' · ') : '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
