import { AlertTriangle, Download, LoaderCircle, ShieldCheck } from 'lucide-react';
import type { PulseOriginScopeV1 } from '../../app/pulseOriginExport';
import type { BatchAnalysisEntryV1 } from '../../app/useBatchAnalysis';
import {
  SeriesVisibilityBar,
  type SeriesVisibilityItem,
} from '../../components/workbench/SeriesVisibilityBar';
import {
  ORIGIN_STYLE_PRESET_OPTIONS,
  type OriginStylePreset,
} from '../../platform/originBridge';
import { isTauriRuntime } from '../../platform/tauriRuntime';
import {
  resolveExportDatasetIdsV1,
  type ExportSelectionModeV1,
} from '../../product/seriesSelection';
import {
  formatExportCountBadge,
  type BusyAction,
  type GittAnalyzedProfileEntry,
} from './pulseHelpers';

type ExportSelectionSummary = ReturnType<typeof resolveExportDatasetIdsV1>;

export interface PulseReportPageProps {
  entries: readonly BatchAnalysisEntryV1[];
  analyzedDcrCount: number;
  gittAnalyzedProfiles: readonly GittAnalyzedProfileEntry[];
  dcrEventCount: number;
  dcrAvailableIds: readonly string[];
  gittAvailableIds: readonly string[];
  dcrExportSelection: ExportSelectionSummary;
  gittExportSelection: ExportSelectionSummary;
  projectExportSelection: ExportSelectionSummary;
  exportSelectionMode: ExportSelectionModeV1;
  dcrVisibilityItems: SeriesVisibilityItem[];
  effectiveDcrVisibleIds: ReadonlySet<string>;
  gittVisibilityItems: SeriesVisibilityItem[];
  effectiveGittVisibleIds: ReadonlySet<string>;
  originStylePreset: OriginStylePreset;
  isBusy: boolean;
  busyAction: BusyAction | null;
  analysisPending: boolean;
  pendingCount: number;
  settingsPending: boolean;
  gittScopedExportPending: boolean;
  projectScopedExportPending: boolean;
  onSetExportSelectionMode: (mode: ExportSelectionModeV1) => void;
  onToggleDcrSeries: (id: string, solo?: boolean) => void;
  onSelectAllDcr: () => void;
  onInvertDcr: () => void;
  onToggleGittSeries: (id: string, solo?: boolean) => void;
  onSelectAllGitt: () => void;
  onInvertGitt: () => void;
  onSetOriginStylePreset: (preset: OriginStylePreset) => void;
  onExportScopedWorkbook: (scope: 'dcr' | 'gitt') => void;
  onExportProjectWorkbook: () => void;
  onExportPulseOrigin: (scope: PulseOriginScopeV1) => void;
}

export function PulseReportPage({
  entries,
  analyzedDcrCount,
  gittAnalyzedProfiles,
  dcrEventCount,
  dcrAvailableIds,
  gittAvailableIds,
  dcrExportSelection,
  gittExportSelection,
  projectExportSelection,
  exportSelectionMode,
  dcrVisibilityItems,
  effectiveDcrVisibleIds,
  gittVisibilityItems,
  effectiveGittVisibleIds,
  originStylePreset,
  isBusy,
  busyAction,
  analysisPending,
  pendingCount,
  settingsPending,
  gittScopedExportPending,
  projectScopedExportPending,
  onSetExportSelectionMode,
  onToggleDcrSeries,
  onSelectAllDcr,
  onInvertDcr,
  onToggleGittSeries,
  onSelectAllGitt,
  onInvertGitt,
  onSetOriginStylePreset,
  onExportScopedWorkbook,
  onExportProjectWorkbook,
  onExportPulseOrigin,
}: PulseReportPageProps) {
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
  const dcrZeroExportSelected =
    dcrAvailableIds.length > 0 && dcrExportSelection.dcrSelectedCount === 0;
  const gittZeroExportSelected =
    gittAvailableIds.length > 0 && gittExportSelection.gittSelectedCount === 0;
  const projectZeroExportSelected =
    totalExportableCurves > 0 && projectExportSelection.totalSelectedCount === 0;
  const projectNoDataForMode =
    exportSelectionMode === 'selected_curves'
      ? projectExportSelection.totalSelectedCount === 0
      : !hasAnyResult;

  return (
    <>
      <section className="product-page-header">
        <div>
          <h2>汇总报告与出版级导出</h2>
          <p>
            支持差分 DCR、单脉冲 DCIR、整芯双向 HPPC 与多体系 GITT 分表导出；单文件审计附件可从数据页详情抽屉导出。
          </p>
        </div>
        <div className="product-section-heading__actions">
          <button
            type="button"
            className="product-button product-button--secondary"
            onClick={() => onExportScopedWorkbook('dcr')}
            disabled={
              dcrExportSelection.dcrSelectedCount === 0 ||
              dcrEventCount === 0 ||
              isBusy ||
              analysisPending ||
              settingsPending
            }
            title={
              dcrZeroExportSelected
                ? '请至少勾选 1 条要导出的曲线'
                : '单独导出 DCR 结果与可直接作图数据'
            }
          >
            {busyAction === 'export-dcr' ? (
              <LoaderCircle className="spinner" aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
            {`单独导出 DCR${dcrBadge}`}
          </button>
          <button
            type="button"
            className="product-button product-button--secondary"
            onClick={() => onExportScopedWorkbook('gitt')}
            disabled={
              gittExportSelection.gittSelectedCount === 0 ||
              gittAnalyzedProfiles.length === 0 ||
              isBusy ||
              analysisPending ||
              settingsPending ||
              gittScopedExportPending
            }
            title={
              gittZeroExportSelected
                ? '请至少勾选 1 条要导出的曲线'
                : '单独导出 GITT 结果与可直接作图数据'
            }
          >
            {busyAction === 'export-gitt' ? (
              <LoaderCircle className="spinner" aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
            {`单独导出 GITT${gittBadge}`}
          </button>
          <button
            type="button"
            className="product-button product-button--primary"
            onClick={onExportProjectWorkbook}
            disabled={
              projectNoDataForMode ||
              isBusy ||
              analysisPending ||
              settingsPending ||
              projectScopedExportPending
            }
            title={projectZeroExportSelected ? '请至少勾选 1 条要导出的曲线' : '导出项目汇总 XLSX'}
          >
            {busyAction === 'export-project' ? (
              <LoaderCircle className="spinner" aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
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
              onClick={() => onSetExportSelectionMode('selected_curves')}
              aria-pressed={exportSelectionMode === 'selected_curves'}
            >
              仅导出已勾选曲线（与对比图同步）
            </button>
            <button
              type="button"
              className={exportSelectionMode === 'all_analyzed' ? 'is-active' : ''}
              onClick={() => onSetExportSelectionMode('all_analyzed')}
              aria-pressed={exportSelectionMode === 'all_analyzed'}
            >
              导出全部已分析文件
            </button>
          </div>
        </div>
        {exportSelectionMode === 'selected_curves' ? (
          <>
            {analyzedDcrCount > 0 && (
              <SeriesVisibilityBar
                label="DCR 导出曲线"
                items={dcrVisibilityItems}
                visibleIds={effectiveDcrVisibleIds}
                onToggle={(id, options) => onToggleDcrSeries(id, options?.solo)}
                onSelectAll={onSelectAllDcr}
                onInvert={onInvertDcr}
                hint="与 DCR 页面对比图勾选状态实时同步"
              />
            )}
            {gittAnalyzedProfiles.length > 0 && (
              <SeriesVisibilityBar
                label="GITT 导出曲线"
                items={gittVisibilityItems}
                visibleIds={effectiveGittVisibleIds}
                onToggle={(id, options) => onToggleGittSeries(id, options?.solo)}
                onSelectAll={onSelectAllGitt}
                onInvert={onInvertGitt}
                hint="与 GITT 页面对比图勾选状态实时同步；共同区间按已选曲线重算"
              />
            )}
            {analyzedDcrCount === 0 && gittAnalyzedProfiles.length === 0 && (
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
              onChange={(e) => onSetOriginStylePreset(e.target.value as OriginStylePreset)}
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
              onClick={() => onExportPulseOrigin('dcr')}
              disabled={
                dcrExportSelection.dcrSelectedCount === 0 ||
                dcrEventCount === 0 ||
                isBusy ||
                analysisPending ||
                settingsPending ||
                !isTauriRuntime()
              }
              title={
                dcrZeroExportSelected
                  ? '请至少勾选 1 条要导出的曲线'
                  : '导出 DCR Origin 工程：完整放电电压曲线 + 脉冲区放大电压图 + 分组柱状图 + 演变折线图'
              }
            >
              {busyAction === 'export-origin-dcr' ? (
                <LoaderCircle className="spinner" aria-hidden="true" />
              ) : (
                <Download aria-hidden="true" />
              )}
              {`DCR Origin (.opju)${dcrBadge}`}
            </button>
            <button
              type="button"
              className="product-button product-button--secondary"
              onClick={() => onExportPulseOrigin('gitt')}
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
                  : '导出 GITT Origin 工程：完整时间-电压 + 单脉冲三段解剖 + τ¹ᐟ²-电压 + 中值电压-D_Li（无公共电压重复图）'
              }
            >
              {busyAction === 'export-origin-gitt' ? (
                <LoaderCircle className="spinner" aria-hidden="true" />
              ) : (
                <Download aria-hidden="true" />
              )}
              {`GITT Origin (.opju)${gittBadge}`}
            </button>
            <button
              type="button"
              className="product-button product-button--primary"
              onClick={() => onExportPulseOrigin('project')}
              disabled={
                projectExportSelection.totalSelectedCount === 0 ||
                !hasAnyResult ||
                isBusy ||
                analysisPending ||
                settingsPending ||
                projectScopedExportPending ||
                !isTauriRuntime()
              }
              title={
                projectZeroExportSelected
                  ? '请至少勾选 1 条要导出的曲线'
                  : '在一个 Origin 工程内同时生成 GITT 与 DCR 全部数据工作簿与出版级图谱'
              }
            >
              {busyAction === 'export-origin-project' ? (
                <LoaderCircle className="spinner" aria-hidden="true" />
              ) : (
                <Download aria-hidden="true" />
              )}
              {`全部 Origin (.opju)${projectBadge}`}
            </button>
          </div>
        </div>
        <p className="product-insight product-insight--information">
          当前风格：{ORIGIN_STYLE_PRESET_OPTIONS.find((o) => o.value === originStylePreset)?.hint}
          。导出将同步当前选定的纵/横轴口径、双向充放电拆分、两相过滤与 ASR 面积设置。
        </p>
      </section>

      {analysisPending && (
        <section className="product-callout product-callout--information">
          <LoaderCircle className="spinner" aria-hidden="true" />
          <div>
            <strong>正在等待 {pendingCount} 个文件完成分析</strong>
            <p>为了避免把半批数据导出为完整报告，项目汇总导出暂时锁定。</p>
          </div>
        </section>
      )}
      {!analysisPending && projectScopedExportPending && (
        <section className="product-callout product-callout--caution">
          <AlertTriangle aria-hidden="true" />
          <div>
            <strong>所选导出范围内存在待确认的 GITT 参数</strong>
            <p>请回到“项目数据”确认该曲线的材料体系与几何参数，或先取消勾选未就绪曲线。</p>
          </div>
        </section>
      )}
      <section className="product-report-grid">
        <article>
          <h3>DCR / HPPC 内阻汇总 · {dcrEventCount} 个脉冲事件</h3>
          <p>
            支持差分 DCR、单脉冲 DCIR 与整芯双向 HPPC，同时保留 SOC、基线 OCV、极性与早截断标记。
          </p>
        </article>
        <article>
          <h3>
            GITT 扩散汇总 ·{' '}
            {gittAnalyzedProfiles.reduce(
              (sum, item) => sum + item.sequenceProfile.summary.totalPulseCount,
              0,
            )}{' '}
            个脉冲
          </h3>
          <p>
            支持各离子体系（D_Li⁺ / D_Na⁺ / D_Zn²⁺ / D_app）双向充放电拆分及两相平台标注；同时保留
            CFₓ 兼容视图。
          </p>
        </article>
        <article>
          <h3>单文件审计附件 · 逐文件可复算</h3>
          <p>在右侧“详情 / 审计”中导出单文件 CSV、XLSX 或 Manifest，其中包含完整哈希和版本。</p>
        </article>
      </section>
      <section className="product-support-note">
        <ShieldCheck aria-hidden="true" />
        <p>
          <strong>报告边界：</strong>DCR / HPPC 描述指定时间点下的脉冲表观电阻或 ASR；GITT
          扩散系数严格标注几何假设与疑似两相平台范围。
        </p>
      </section>
    </>
  );
}
