import { Download, Layers } from 'lucide-react';
import {
  BatchEisTrendChart,
  type TrendXAxisMode,
} from '../../components/eis/BatchEisTrendChart';
import { NyquistChart } from '../../components/eis/NyquistChart';
import {
  describeAppliedConditions,
  formatSpectrumConditionTag,
  type LiveBatchRowItem,
} from '../../eis/spectrumState';
import type {
  EisBatchConfig,
  FitOutcome,
  NativeDrtResult,
  SpectrumData,
} from '../../eis/types';
import {
  ORIGIN_STYLE_PRESET_OPTIONS,
  type OriginStylePreset,
} from '../../platform/originBridge';
import { fmtEisVal, shortEisName, spectrumDrtIdentity } from './eisShared';

export interface EisBatchCanvasProps {
  spectra: SpectrumData[];
  liveBatchItems: LiveBatchRowItem[];
  nativeDrtByIdentity: Record<string, NativeDrtResult>;
  nativeDrtTagByIdentity?: Record<string, string>;
  currentDrtOptionTag?: string;
  voltageOverrides: Record<string, string>;
  trendXAxisMode: TrendXAxisMode;
  trendParams: string[];
  selectedIdx: number | null;
  onChangeTrendXAxisMode: (mode: TrendXAxisMode) => void;
  onToggleTrendParam: (param: string, checked: boolean) => void;
  onSelectIndex: (idx: number) => void;
  onChangeVoltageOverride: (key: string, value: string) => void;
  onInspectSingle: (idx: number) => void;
}

export function resolveBatchDrtDisplayState(
  nativeDrtByIdentity: Record<string, NativeDrtResult>,
  nativeDrtTagByIdentity: Record<string, string> | undefined,
  identity: string,
  currentDrtOptionTag?: string,
): { row: NativeDrtResult | null; isStale: boolean } {
  const raw = nativeDrtByIdentity[identity] ?? null;
  if (!raw) return { row: null, isStale: false };
  if (currentDrtOptionTag !== undefined && nativeDrtTagByIdentity?.[identity] !== currentDrtOptionTag) {
    return { row: null, isStale: true };
  }
  return { row: raw, isStale: false };
}

export function EisBatchCanvas({
  spectra,
  liveBatchItems,
  nativeDrtByIdentity,
  nativeDrtTagByIdentity,
  currentDrtOptionTag,
  voltageOverrides,
  trendXAxisMode,
  trendParams,
  selectedIdx,
  onChangeTrendXAxisMode,
  onToggleTrendParam,
  onSelectIndex,
  onChangeVoltageOverride,
  onInspectSingle,
}: EisBatchCanvasProps) {
  return (
    <div key="batch" className="ecm-view-panel">
      <div className="ecm-chart-card ecm-batch-canvas">
        <div className="ecm-chart-card__head">
          <div>
            <strong>批量参数演变趋势</strong>
            <span>点击数据点可在右侧预览对应 Nyquist 拟合 · 横轴已按文件名特征自动匹配</span>
          </div>
          <div className="ecm-row-gap">
            <select
              className="ecm-select ecm-select--compact"
              value={trendXAxisMode}
              onChange={(e) => onChangeTrendXAxisMode(e.target.value as TrendXAxisMode)}
            >
              <option value="index">横轴: 样品序号</option>
              <option value="time">横轴: 测试时间 min</option>
              <option value="voltage">横轴: 测试偏压 V</option>
            </select>
            {(['Rs', 'Rsei', 'Rct', 'Wo_R'] as const).map((p) => (
              <label key={p} className="ecm-inline-check">
                <input
                  type="checkbox"
                  checked={trendParams.includes(p)}
                  onChange={(e) => onToggleTrendParam(p, e.target.checked)}
                />
                {p}
              </label>
            ))}
          </div>
        </div>
        <BatchEisTrendChart
          liveItems={liveBatchItems}
          spectra={spectra}
          xAxisMode={trendXAxisMode}
          activeParams={trendParams}
          selectedIdx={selectedIdx}
          onSelectIndex={onSelectIndex}
        />
      </div>

      {liveBatchItems.length > 0 && (
        <div className="ecm-chart-card ecm-table-scroll">
          <div className="ecm-chart-card__head">
            <div>
              <strong>批量拟合结果对照总表（{liveBatchItems.length} 张谱图）</strong>
              <span>点击任意行在右侧预览拟合曲线，点「精调」直接进入单谱拟合页</span>
            </div>
          </div>
          <table className="ecm-data-table ecm-data-table--dense">
            <thead>
              <tr>
                <th className="is-num">#</th>
                <th>谱图名称</th>
                <th>{trendXAxisMode === 'voltage' ? '测试偏压 (V)' : '实验标注'}</th>
                <th>采用模型</th>
                <th className="is-num">Rs (Ω)</th>
                <th className="is-num">Rsei (Ω)</th>
                <th className="is-num">Rct (Ω)</th>
                <th className="is-num">Wo_R (Ω)</th>
                <th className="is-num">χ²_red</th>
                <th className="is-num">DRT τ₁ (s)</th>
                <th className="is-num">R₁ (Ω)</th>
                <th className="is-num">τ₂ (s)</th>
                <th className="is-num">R₂ (Ω)</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {liveBatchItems.map((it) => {
                const stateText =
                  it.badgeState === 'stale'
                    ? '待重算'
                    : it.badgeState === 'ok'
                      ? '正常'
                      : it.badgeState === 'warn'
                        ? '警告'
                        : it.badgeState === 'failed'
                          ? '失败'
                          : '未拟合';
                const statusClassName =
                  it.needsRefit || it.badgeState === 'warn'
                    ? 'ecm-status-text--warn'
                    : it.badgeState === 'ok'
                      ? 'ecm-status-text--ok'
                      : it.badgeState === 'failed'
                        ? 'ecm-status-text--err'
                        : undefined;
                const condTag = formatSpectrumConditionTag(it.coords, it.potential);
                const drtId = spectrumDrtIdentity(it.spectrum);
                const drtDisp = resolveBatchDrtDisplayState(
                  { [drtId]: nativeDrtByIdentity[spectrumDrtIdentity(it.spectrum)] } as Record<string, NativeDrtResult>,
                  nativeDrtTagByIdentity,
                  drtId,
                  currentDrtOptionTag,
                );
                const p1 = drtDisp.row?.peaks?.[0];
                const p2 = drtDisp.row?.peaks?.[1];
                return (
                  <tr
                    key={it.key}
                    className={selectedIdx === it.index ? 'is-selected' : ''}
                    style={{ cursor: 'pointer' }}
                    onClick={() => onSelectIndex(it.index)}
                  >
                    <td className="is-num">{it.index + 1}</td>
                    <td title={it.fileName}>{it.fileName}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {trendXAxisMode === 'voltage' ? (
                        <input
                          type="number"
                          step="0.01"
                          className="ecm-input ecm-input--sm"
                          style={{ width: 78, padding: '2px 6px' }}
                          placeholder={
                            it.potential.source === 'filename' && it.potential.voltageV !== null
                              ? it.potential.voltageV.toFixed(2)
                              : '输入 V'
                          }
                          value={
                            voltageOverrides[it.key] ??
                            (it.potential.source === 'filename' && it.potential.voltageV !== null
                              ? String(it.potential.voltageV)
                              : '')
                          }
                          onChange={(e) => onChangeVoltageOverride(it.key, e.target.value)}
                        />
                      ) : (
                        <span className="ecm-mono">{condTag ?? '—'}</span>
                      )}
                    </td>
                    <td title={describeAppliedConditions(it.fit, it.settings)}>
                      {it.fit?.model_label ?? '—'}
                    </td>
                    <td className="is-num">{fmtEisVal(it.fit?.parameters.Rs, 4)}</td>
                    <td className="is-num">{fmtEisVal(it.fit?.parameters.Rsei, 4)}</td>
                    <td className="is-num">{fmtEisVal(it.fit?.parameters.Rct, 4)}</td>
                    <td className="is-num">{fmtEisVal(it.fit?.parameters.Wo_R, 4)}</td>
                    <td className="is-num">{fmtEisVal(it.fit?.statistics.chi2_reduced, 3)}</td>
                    <td className="is-num">{p1 ? fmtEisVal(p1.tau_s, 3) : drtDisp.isStale ? <span className="ecm-status-text--warn" title="DRT 反演参数已修改，请重新运行 DRT">待重算</span> : '—'}</td>
                    <td className="is-num">{p1 ? fmtEisVal(p1.area_r_ohm, 3) : '—'}</td>
                    <td className="is-num">{p2 ? fmtEisVal(p2.tau_s, 3) : '—'}</td>
                    <td className="is-num">{p2 ? fmtEisVal(p2.area_r_ohm, 3) : '—'}</td>
                    <td>
                      <span
                        className={statusClassName}
                        style={it.needsRefit ? { fontWeight: 600 } : undefined}
                      >
                        {stateText}
                      </span>
                      {it.fit?.applied_conditions && (
                        <small style={{ marginLeft: 5, opacity: 0.72, fontSize: 10 }}>
                          {it.fit.applied_conditions.used_points}/
                          {it.fit.applied_conditions.total_points}pt
                        </small>
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="ecm-chip-btn"
                        onClick={() => onInspectSingle(it.index)}
                      >
                        精调
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export interface EisBatchInspectorProps {
  spectra: SpectrumData[];
  selected: SpectrumData | null;
  selectedIdx: number | null;
  currentFit: FitOutcome | null;
  activeSplits: number[];
  equalAspect: boolean;
  fitsByKey: Record<string, FitOutcome>;
  currentExcludedSet: ReadonlySet<number>;
  batchConfig: EisBatchConfig;
  batchIncludeDrt: boolean;
  liveBatchItems: LiveBatchRowItem[];
  missingPotentialItems: LiveBatchRowItem[];
  staleOrUnfittedItems: LiveBatchRowItem[];
  trendXAxisMode: TrendXAxisMode;
  originStylePreset: OriginStylePreset;
  busyText: string | null;
  onChangeBatchConfig: (updater: (prev: EisBatchConfig) => EisBatchConfig) => void;
  onChangeBatchIncludeDrt: (checked: boolean) => void;
  onChangeOriginStylePreset: (preset: OriginStylePreset) => void;
  onRunBatchFit: () => void;
  onRefitStaleOnly: () => void;
  onExportBatch: () => void;
  onExportOriginOpju: () => void;
  onToggleEqualAspect: () => void;
  onSwitchToSingle: () => void;
}

export function EisBatchInspector({
  spectra,
  selected,
  selectedIdx,
  currentFit,
  activeSplits,
  equalAspect,
  fitsByKey,
  currentExcludedSet,
  batchConfig,
  batchIncludeDrt,
  liveBatchItems,
  missingPotentialItems,
  staleOrUnfittedItems,
  trendXAxisMode,
  originStylePreset,
  busyText,
  onChangeBatchConfig,
  onChangeBatchIncludeDrt,
  onChangeOriginStylePreset,
  onRunBatchFit,
  onRefitStaleOnly,
  onExportBatch,
  onExportOriginOpju,
  onToggleEqualAspect,
  onSwitchToSingle,
}: EisBatchInspectorProps) {
  return (
    <div className="ecm-stack">
      <div className="ecm-section-box">
        <label className="ecm-field">
          <span>批量拟合条件模式</span>
          <select
            className="ecm-select"
            value={batchConfig.mode}
            onChange={(e) =>
              onChangeBatchConfig((prev) => ({
                ...prev,
                mode: e.target.value === 'uniform' ? 'uniform' : 'per_spectrum',
              }))
            }
          >
            <option value="per_spectrum">
              默认：沿用各谱独立设置（模型 / 频段 / 剔除点 / 分界）
            </option>
            <option value="uniform">改用统一设定（指定统一模型或频段）</option>
          </select>
        </label>

        {batchConfig.mode === 'uniform' && (
          <>
            <label className="ecm-field">
              <span>统一等效电路模型</span>
              <select
                className="ecm-select"
                value={batchConfig.uniformModelKey}
                onChange={(e) =>
                  onChangeBatchConfig((prev) => ({
                    ...prev,
                    uniformModelKey: e.target.value,
                  }))
                }
              >
                <option value="auto">Auto 自动识别单 / 双弧</option>
                <option value="zview_segmented_rq_rwo">统一单弧 R(QRWo)</option>
                <option value="zview_double_rq_qrwo">统一双弧 R(QR)(Q(RWo))</option>
                <option value="zview_inductive_double_lrqqrwo">
                  统一电感双弧 L-R(QR)(Q(RWo))
                </option>
                <option value="zview_blocking_rq_q">统一阻塞/对称电极 R(QR)Q</option>
                <option value="zview_tlm_blocking">统一多孔阻塞传输线 TLM</option>
                <option value="zview_tlm_faradaic">统一多孔法拉第传输线 TLM</option>
              </select>
            </label>
            <label className="ecm-check-row">
              <input
                type="checkbox"
                checked={batchConfig.keepPerSpectrumMasks}
                onChange={(e) =>
                  onChangeBatchConfig((prev) => ({
                    ...prev,
                    keepPerSpectrumMasks: e.target.checked,
                  }))
                }
              />
              <span>保留各谱已设置的截断频段与手动剔除点</span>
            </label>
          </>
        )}

        <label className="ecm-check-row" style={{ marginBottom: 4 }}>
          <input
            type="checkbox"
            checked={batchIncludeDrt}
            onChange={(e) => onChangeBatchIncludeDrt(e.target.checked)}
          />
          <span>同时计算内置 DRT（自动写入下方总表与汇总导出）</span>
        </label>

        <div className="ecm-row-gap">
          <button
            type="button"
            className="ecm-btn ecm-btn--primary ecm-btn--grow"
            disabled={spectra.length === 0 || !!busyText}
            onClick={onRunBatchFit}
          >
            <Layers size={15} />
            批量拟合队列 ({spectra.length})
          </button>
          {staleOrUnfittedItems.length > 0 && staleOrUnfittedItems.length < spectra.length && (
            <button
              type="button"
              className="ecm-btn"
              disabled={!!busyText}
              onClick={onRefitStaleOnly}
              title="仅按逐谱设置重新计算待重算或未拟合的谱图"
            >
              重算待更新 ({staleOrUnfittedItems.length})
            </button>
          )}
          <button
            type="button"
            className="ecm-btn"
            disabled={spectra.length === 0 || !!busyText}
            onClick={onExportBatch}
          >
            <Download size={15} />
            导出汇总
          </button>
          <select
            className="ecm-select ecm-select--compact"
            aria-label="Origin 导出期刊样式预设"
            value={originStylePreset}
            onChange={(e) => onChangeOriginStylePreset(e.target.value as OriginStylePreset)}
            title={ORIGIN_STYLE_PRESET_OPTIONS.find((o) => o.value === originStylePreset)?.hint}
            disabled={!!busyText}
          >
            {ORIGIN_STYLE_PRESET_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                风格: {opt.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="ecm-btn"
            disabled={spectra.length < 2 || !!busyText}
            onClick={onExportOriginOpju}
            title="至少 2 张谱图可导出 OriginPro 工程 (.opju)：3D 原位阻抗 (横/竖) + 拟合 Rct + DRT 线/云图"
          >
            <Download size={15} />
            导出 Origin (.opju)
          </button>
        </div>
      </div>

      {liveBatchItems.length > 0 && (
        <>
          <div className="ecm-stat-pairs">
            <div>
              <span>队列总数</span>
              <strong>{liveBatchItems.length}</strong>
            </div>
            <div>
              <span>最新正常</span>
              <strong className="ecm-status-text--ok">
                {liveBatchItems.filter((it) => it.badgeState === 'ok').length}
              </strong>
            </div>
            <div>
              <span>待重算 / 警告</span>
              <strong className="ecm-status-text--warn">
                {
                  liveBatchItems.filter(
                    (it) => it.badgeState === 'stale' || it.badgeState === 'warn',
                  ).length
                }
              </strong>
            </div>
            <div>
              <span>未拟合 / 失败</span>
              <strong className="ecm-status-text--err">
                {
                  liveBatchItems.filter(
                    (it) => it.badgeState === 'unfitted' || it.badgeState === 'failed',
                  ).length
                }
              </strong>
            </div>
          </div>

          {trendXAxisMode === 'voltage' && missingPotentialItems.length > 0 && (
            <div className="ecm-section-box ecm-banner--stale">
              <div className="ecm-section-head">
                <strong className="ecm-status-text--warn">
                  {missingPotentialItems.length} 张谱图未含偏压标记
                </strong>
              </div>
              <p className="ecm-diag-note" style={{ fontWeight: 400 }}>
                当前趋势图横轴为「测试偏压 V」，请在中央对照表的「测试偏压 (V)」列直接补录对应电压，或切回「样品序号 / 测试时间」横轴。
              </p>
            </div>
          )}

          {selected && (
            <div className="ecm-stack">
              <NyquistChart
                spectrum={selected} fit={currentFit} splitIndices={activeSplits}
                canAdjustSplits={false} equalAspect={equalAspect} onToggleEqualAspect={onToggleEqualAspect}
                fitsByKey={fitsByKey} excludedIndices={currentExcludedSet} compact
              />
              <div className="ecm-section-box">
                <div className="ecm-section-head">
                  <strong title={selected.metadata.file_path} style={{ fontSize: 12 }}>
                    #{selectedIdx !== null ? selectedIdx + 1 : 1} {shortEisName(selected.metadata.file_path)}
                  </strong>
                  <button type="button" className="ecm-chip-btn is-active" onClick={onSwitchToSingle}>
                    进入单谱精调
                  </button>
                </div>
                {currentFit ? (
                  <div className="ecm-stat-inline">
                    <span>Rs={fmtEisVal(currentFit.parameters.Rs, 3)}Ω</span>
                    {currentFit.parameters.Rsei !== undefined && <span>Rsei={fmtEisVal(currentFit.parameters.Rsei, 3)}Ω</span>}
                    <span>Rct={fmtEisVal(currentFit.parameters.Rct, 3)}Ω</span>
                  </div>
                ) : (
                  <p className="ecm-diag-note">该谱尚未拟合，可点击上方「批量拟合队列」或进入单谱拟合。</p>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
