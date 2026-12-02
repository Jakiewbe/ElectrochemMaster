import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  Play,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { CircuitDiagram } from '../../components/eis/CircuitDiagram';
import {
  CollapsibleChevron,
  CollapsibleSection,
} from '../../components/ui/motionPrimitives';
import {
  describeAppliedConditions,
  expectedSplitCountForModel,
  getSpectrumFitBadgeState,
  normalizePositiveHz,
} from '../../eis/spectrumState';
import type {
  EisSpectrumSettings,
  FitOutcome,
  InspectDataResult,
  LinKkResult,
  SpectrumData,
} from '../../eis/types';
import { fmtEisVal } from './eisShared';

export interface EisSingleInspectorProps {
  selected: SpectrumData | null;
  selectedKey: string | null;
  selectedSettings: EisSpectrumSettings;
  currentFit: FitOutcome | null;
  currentBadge: ReturnType<typeof getSpectrumFitBadgeState>;
  currentLinKk: LinKkResult | null;
  currentExcludedSet: ReadonlySet<number>;
  inspectInfo: InspectDataResult | null;
  activePointCounts: { used: number; total: number };
  fMinDraft: string;
  fMaxDraft: string;
  freqValidationError: string | null;
  selectedPointIdx: number | null;
  exportFmt: 'xlsx' | 'csv' | 'txt';
  busyText: string | null;
  copiedSummary: boolean;
  showOutliersList: boolean;
  showSecondaryPanel: boolean;
  onToggleOutliersList: () => void;
  onToggleSecondaryPanel: () => void;
  onFMinDraftChange: (raw: string) => void;
  onFMaxDraftChange: (raw: string) => void;
  onUpdateSettings: (key: string, updater: (prev: EisSpectrumSettings) => EisSpectrumSettings) => void;
  onRunSingleFit: () => void;
  onSelectPoint: (ptIdx: number) => void;
  onToggleExcludePoint: (ptIdx: number) => void;
  onCopyFitSummary: () => void;
  onExportFmtChange: (fmt: 'xlsx' | 'csv' | 'txt') => void;
  onExportSingle: () => void;
  onRunLinKk: () => void;
}

export function EisSingleInspector({
  selected,
  selectedKey,
  selectedSettings,
  currentFit,
  currentBadge,
  currentLinKk,
  currentExcludedSet,
  inspectInfo,
  activePointCounts,
  fMinDraft,
  fMaxDraft,
  freqValidationError,
  selectedPointIdx,
  exportFmt,
  busyText,
  copiedSummary,
  showOutliersList,
  showSecondaryPanel,
  onToggleOutliersList,
  onToggleSecondaryPanel,
  onFMinDraftChange,
  onFMaxDraftChange,
  onUpdateSettings,
  onRunSingleFit,
  onSelectPoint,
  onToggleExcludePoint,
  onCopyFitSummary,
  onExportFmtChange,
  onExportSingle,
  onRunLinKk,
}: EisSingleInspectorProps) {
  const outlierIndices = inspectInfo?.quality.suspected_outlier_indices ?? [];

  return (
    <div className="ecm-stack">
      {/* PRIMARY FIRST-FOLD FIT PANEL (Visible cleanly beside Nyquist at 1366x768) */}
      <div className="ecm-section-box">
        <div className="ecm-section-head">
          <strong style={{ fontSize: 12.5 }}>等效电路模型与拟合</strong>
          {selectedKey && (
            <span
              className={`ecm-mini-pill is-${
                currentBadge.needsRefit
                  ? 'warn'
                  : currentBadge.state === 'ok'
                    ? 'ok'
                    : currentBadge.state === 'warn'
                      ? 'warn'
                      : currentBadge.state === 'failed'
                        ? 'err'
                        : 'warn'
              }`}
            >
              {currentBadge.needsRefit
                ? '待重算'
                : currentBadge.state === 'ok'
                  ? '已拟合'
                  : currentBadge.state === 'warn'
                    ? '警告'
                    : currentBadge.state === 'failed'
                      ? '失败'
                      : '未拟合'}
            </span>
          )}
        </div>

        <label className="ecm-field">
          <span>等效电路模型</span>
          <select
            className="ecm-select"
            aria-label="等效电路模板"
            value={selectedSettings.modelKey}
            disabled={!selectedKey}
            onChange={(e) => {
              if (!selectedKey) return;
              const nextModel = e.target.value;
              onUpdateSettings(selectedKey, (cur) => {
                const prevCount = expectedSplitCountForModel(cur.modelKey);
                const nextCount = expectedSplitCountForModel(nextModel);
                return {
                  ...cur,
                  modelKey: nextModel,
                  manualSplits: prevCount === nextCount && nextCount > 0 ? cur.manualSplits : null,
                };
              });
            }}
          >
            <option value="auto">Auto 自动识别单弧 / 双弧 (AICc + DRT)</option>
            <option value="zview_segmented_rq_rwo">单弧 Single-arc R(QRWo)</option>
            <option value="zview_double_rq_qrwo">双弧 Double-arc R(QR)(Q(RWo))</option>
            <option value="zview_inductive_double_lrqqrwo">高频电感双弧 L-R(QR)(Q(RWo))</option>
            <option value="zview_blocking_rq_q">阻塞/对称电极 R(QR)Q</option>
          </select>
        </label>

        <div className="ecm-two-col">
          <label className="ecm-field">
            <span>f_min (Hz)</span>
            <input
              className="ecm-input"
              placeholder="不限"
              disabled={!selectedKey}
              value={fMinDraft}
              onChange={(e) => {
                const raw = e.target.value;
                onFMinDraftChange(raw);
                if (!selectedKey) return;
                const trimmed = raw.trim();
                if (trimmed === '') {
                  onUpdateSettings(selectedKey, (cur) => ({ ...cur, fMinHz: null }));
                } else {
                  const parsed = Number(trimmed);
                  if (Number.isFinite(parsed) && parsed > 0) {
                    onUpdateSettings(selectedKey, (cur) => ({
                      ...cur,
                      fMinHz: normalizePositiveHz(parsed),
                    }));
                  }
                }
              }}
            />
          </label>
          <label className="ecm-field">
            <span>f_max (Hz)</span>
            <input
              className="ecm-input"
              placeholder="不限"
              disabled={!selectedKey}
              value={fMaxDraft}
              onChange={(e) => {
                const raw = e.target.value;
                onFMaxDraftChange(raw);
                if (!selectedKey) return;
                const trimmed = raw.trim();
                if (trimmed === '') {
                  onUpdateSettings(selectedKey, (cur) => ({ ...cur, fMaxHz: null }));
                } else {
                  const parsed = Number(trimmed);
                  if (Number.isFinite(parsed) && parsed > 0) {
                    onUpdateSettings(selectedKey, (cur) => ({
                      ...cur,
                      fMaxHz: normalizePositiveHz(parsed),
                    }));
                  }
                }
              }}
            />
          </label>
        </div>

        <div className="ecm-fit-meta-row">
          <span className="ecm-active-pts-badge" data-testid="active-fit-points">
            参与点数：<strong>{activePointCounts.used}</strong> / {activePointCounts.total}
          </span>
          <label className="ecm-check-row" style={{ margin: 0 }}>
            <input
              type="checkbox"
              disabled={!selectedKey}
              checked={selectedSettings.removeInductive}
              onChange={(e) => {
                if (!selectedKey) return;
                const checked = e.target.checked;
                onUpdateSettings(selectedKey, (cur) => ({
                  ...cur,
                  removeInductive: checked,
                }));
              }}
            />
            <span>剔除感抗点 (Z″&gt;0)</span>
          </label>
        </div>

        {freqValidationError && (
          <div className="ecm-busy-banner ecm-banner--stale">{freqValidationError}</div>
        )}

        <button
          type="button"
          className="ecm-btn ecm-btn--primary"
          style={{ width: '100%', justifyContent: 'center' }}
          disabled={!selected || !!busyText || Boolean(freqValidationError)}
          onClick={onRunSingleFit}
        >
          <Play size={15} />
          {currentBadge.needsRefit ? '重新拟合' : '开始拟合'}
        </button>

        {currentBadge.needsRefit && !freqValidationError && (
          <div className="ecm-busy-banner ecm-banner--stale">
            待重算：{currentBadge.reason ?? '分析条件已修改'}
          </div>
        )}

        {/* Clickable Suspected Outliers Toggle + Restore Excluded Button */}
        {selected && (
          <div className="ecm-row-gap" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`ecm-chip-btn ${showOutliersList ? 'is-active' : ''}`}
              disabled={outlierIndices.length === 0}
              aria-expanded={showOutliersList}
              onClick={onToggleOutliersList}
              title="点开逐个定位可能异常的频点，并在图上或列表中决定是否排除"
            >
              {outlierIndices.length > 0
                ? `${outlierIndices.length} 个可能异常点 (${showOutliersList ? '收起' : '点开定位'})`
                : '未检出明显飞点'}
            </button>
            {currentExcludedSet.size > 0 && selectedKey && (
              <button
                type="button"
                className="ecm-chip-btn"
                onClick={() =>
                  onUpdateSettings(selectedKey, (cur) => ({
                    ...cur,
                    excludedIndices: [],
                  }))
                }
              >
                <RotateCcw size={11} />
                恢复全部 ({currentExcludedSet.size})
              </button>
            )}
          </div>
        )}

        {selected && outlierIndices.length > 0 && (
          <CollapsibleSection open={showOutliersList}>
            <div className="ecm-outlier-list">
              {outlierIndices.map((ptIdx) => {
                const isEx = currentExcludedSet.has(ptIdx);
                const isSel = selectedPointIdx === ptIdx;
                const freq = selected.freq_hz[ptIdx];
                const zr = selected.z_real_ohm[ptIdx];
                const zim = -selected.z_imag_ohm[ptIdx];
                return (
                  <div
                    key={ptIdx}
                    className={`ecm-outlier-item ${isSel ? 'is-selected' : ''} ${isEx ? 'is-excluded' : ''}`}
                    onClick={() => onSelectPoint(ptIdx)}
                  >
                    <span className="ecm-outlier-item__info">
                      <strong>#{ptIdx + 1}</strong>
                      <span>{fmtEisVal(freq, 3)} Hz</span>
                      <small>Z′={fmtEisVal(zr, 3)}, −Z″={fmtEisVal(zim, 3)}</small>
                    </span>
                    <button
                      type="button"
                      className={`ecm-chip-btn ${isEx ? 'is-active' : ''}`}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onSelectPoint(ptIdx);
                        onToggleExcludePoint(ptIdx);
                      }}
                    >
                      {isEx ? '恢复' : '排除'}
                    </button>
                  </div>
                );
              })}
            </div>
          </CollapsibleSection>
        )}
      </div>

      {/* FIRST-FOLD POST-FIT SUMMARY: ACTUAL MODEL, KEY RESISTANCES & STATUS */}
      {currentFit && (
        <div className="ecm-section-box">
          <div className="ecm-section-head">
            <strong>{currentFit.model_label}</strong>
            <span
              className={`ecm-mini-pill is-${
                currentBadge.needsRefit
                  ? 'warn'
                  : currentFit.status === 'ok'
                    ? 'ok'
                    : currentFit.status === 'warn'
                      ? 'warn'
                      : 'err'
              }`}
            >
              {currentBadge.needsRefit
                ? '待重算'
                : currentFit.status === 'ok'
                  ? '正常'
                  : currentFit.status === 'warn'
                    ? '需复核'
                    : '失败'}
            </span>
          </div>
          <p className="ecm-diag-note">
            实效条件：{describeAppliedConditions(currentFit, selectedSettings)}
          </p>
          <div className="ecm-kpi-grid">
            {(['Rs', 'Rsei', 'Rct', 'Wo_R'] as const).map((k) =>
              currentFit.parameters[k] !== undefined ? (
                <div key={k} className="ecm-kpi-tile">
                  <small>{k}</small>
                  <strong>{fmtEisVal(currentFit.parameters[k], 4)} Ω</strong>
                  {currentFit.statistics[`se_pct_${k}`] !== undefined && (
                    <span>±{fmtEisVal(currentFit.statistics[`se_pct_${k}`], 2)}%</span>
                  )}
                </div>
              ) : null,
            )}
          </div>
          <div className="ecm-stat-inline">
            <span>χ²_red = {fmtEisVal(currentFit.statistics.chi2_reduced, 4)}</span>
            <span>max|ρ| = {fmtEisVal(currentFit.correlation_matrix_max, 3)}</span>
          </div>
          <div className="ecm-row-gap" style={{ marginTop: 4 }}>
            <button
              type="button"
              className={`ecm-chip-btn ${copiedSummary ? 'is-active' : ''}`}
              style={{ flex: 1, justifyContent: 'center' }}
              onClick={onCopyFitSummary}
              title="复制模型与 Rs / Rsei / Rct / Wo_R / χ²_red（制表符分隔，可直接粘进 Excel/Origin）"
            >
              {copiedSummary ? <Check size={12} className="ecm-icon-pop" /> : <Copy size={12} />}
              {copiedSummary ? '已复制参数' : '复制核心参数'}
            </button>
            <button
              type="button"
              className="ecm-chip-btn"
              style={{ flex: 1, justifyContent: 'center' }}
              disabled={!!busyText}
              onClick={onExportSingle}
            >
              <Download size={12} />
              导出 ({exportFmt.toUpperCase()})
            </button>
          </div>
        </div>
      )}

      {/* SECONDARY CONTROLS & FULL DETAILS (Export Format, Circuit Diagram, Full Table) */}
      {selected && (
        <div className="ecm-section-box">
          <div className="ecm-section-head">
            <button
              type="button"
              className={`ecm-chip-btn ${showSecondaryPanel ? 'is-active' : ''}`}
              style={{ width: '100%', justifyContent: 'space-between' }}
              aria-expanded={showSecondaryPanel}
              onClick={onToggleSecondaryPanel}
            >
              <span>导出设置与完整诊断明细</span>
              <CollapsibleChevron open={showSecondaryPanel} />
            </button>
          </div>

          <CollapsibleSection open={showSecondaryPanel}>
            <div className="ecm-stack" style={{ marginTop: 6 }}>
              <div className="ecm-row-gap">
                <select
                  className="ecm-select ecm-select--compact"
                  value={exportFmt}
                  onChange={(e) => onExportFmtChange(e.target.value as 'xlsx' | 'csv' | 'txt')}
                  aria-label="导出格式"
                >
                  <option value="xlsx">XLSX 工作簿</option>
                  <option value="csv">CSV 文本</option>
                  <option value="txt">TXT 文本</option>
                </select>
                <button
                  type="button"
                  className="ecm-btn ecm-btn--grow"
                  disabled={!selected || !!busyText}
                  onClick={onExportSingle}
                >
                  <Download size={14} />
                  导出当前谱数据
                </button>
              </div>

              {currentFit && (
                <>
                  <CircuitDiagram modelKey={selectedSettings.modelKey} fit={currentFit} />
                  <table className="ecm-data-table ecm-data-table--dense">
                    <thead>
                      <tr>
                        <th>参数</th>
                        <th className="is-num">拟合值</th>
                        <th className="is-num">SE%</th>
                        <th className="is-num">95% 区间</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(currentFit.parameters).map(([k, val]) => {
                        const ci = currentFit.confidence_intervals?.[k];
                        const sePct = currentFit.statistics?.[`se_pct_${k}`];
                        const isPrimary = ['Rs', 'Rsei', 'Rct'].includes(k);
                        return (
                          <tr key={k}>
                            <td style={{ fontWeight: isPrimary ? 700 : 500 }}>{k}</td>
                            <td className="is-num">{fmtEisVal(val, 5)}</td>
                            <td className="is-num">
                              {sePct !== undefined ? `${fmtEisVal(sePct, 2)}%` : '—'}
                            </td>
                            <td className="is-num">
                              {ci ? `[${fmtEisVal(ci[0], 3)}, ${fmtEisVal(ci[1], 3)}]` : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <div className="ecm-stat-pairs">
                    <div>
                      <span>AICc</span>
                      <strong>
                        {fmtEisVal(currentFit.statistics.aicc ?? currentFit.statistics.aic, 4)}
                      </strong>
                    </div>
                    <div>
                      <span>BIC</span>
                      <strong>{fmtEisVal(currentFit.statistics.bic, 4)}</strong>
                    </div>
                    {currentFit.statistics.c_eff_sei_f !== undefined && (
                      <>
                        <div>
                          <span>C_eff(SEI)</span>
                          <strong>{fmtEisVal(currentFit.statistics.c_eff_sei_f * 1e6, 3)} μF</strong>
                        </div>
                        <div>
                          <span>τ_SEI</span>
                          <strong>{fmtEisVal(currentFit.statistics.tau_sei_s, 3)} s</strong>
                        </div>
                      </>
                    )}
                    {(currentFit.statistics.c_eff_ct_f !== undefined ||
                      currentFit.statistics.c_eff_f !== undefined) && (
                      <>
                        <div>
                          <span>C_eff(ct)</span>
                          <strong>
                            {fmtEisVal(
                              (currentFit.statistics.c_eff_ct_f ?? currentFit.statistics.c_eff_f) *
                                1e6,
                              3,
                            )}{' '}
                            μF
                          </strong>
                        </div>
                        <div>
                          <span>τ_ct</span>
                          <strong>
                            {fmtEisVal(
                              currentFit.statistics.tau_ct_s ?? currentFit.statistics.tau_eff_s,
                              3,
                            )}{' '}
                            s
                          </strong>
                        </div>
                      </>
                    )}
                  </div>
                  <p className="ecm-diag-note">
                    {currentFit.diagnosis_explanation || currentFit.message}
                  </p>
                </>
              )}

              <div className="ecm-section-head">
                <strong>数据质量与线性 KK 校验</strong>
                <button
                  type="button"
                  className="ecm-chip-btn"
                  onClick={onRunLinKk}
                  disabled={!!busyText}
                >
                  <ShieldCheck size={13} />
                  运行 Lin-KK
                </button>
              </div>
              {inspectInfo && inspectInfo.quality.issues.length === 0 ? (
                <p className="ecm-diag-note">
                  <CheckCircle2 size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                  频点单调性与幅相数值检查未发现异常。
                </p>
              ) : (
                inspectInfo?.quality.issues.map((iss, idx) => (
                  <p key={idx} className="ecm-diag-note">
                    [{iss.severity === 'error' ? '异常' : iss.severity === 'warn' ? '警告' : '提示'}]{' '}
                    {iss.message}
                  </p>
                ))
              )}
              {currentLinKk && (
                <div className="ecm-kk-box">
                  <strong>{currentLinKk.message}</strong>
                </div>
              )}
            </div>
          </CollapsibleSection>
        </div>
      )}
    </div>
  );
}
