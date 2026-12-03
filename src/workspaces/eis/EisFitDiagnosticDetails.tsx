import { CheckCircle2, Download, ShieldCheck } from 'lucide-react';
import { CircuitDiagram } from '../../components/eis/CircuitDiagram';
import { CollapsibleChevron, CollapsibleSection } from '../../components/ui/motionPrimitives';
import type { FitOutcome, InspectDataResult, LinKkResult, SpectrumData } from '../../eis/types';
import { fmtEisVal } from './eisShared';

export interface EisFitDiagnosticDetailsProps {
  selected: SpectrumData;
  modelKey: string;
  currentFit: FitOutcome | null;
  currentLinKk: LinKkResult | null;
  inspectInfo: InspectDataResult | null;
  exportFmt: 'xlsx' | 'csv' | 'txt';
  busyText: string | null;
  showSecondaryPanel: boolean;
  onToggleSecondaryPanel: () => void;
  onExportFmtChange: (fmt: 'xlsx' | 'csv' | 'txt') => void;
  onExportSingle: () => void;
  onRunLinKk: () => void;
}

export function EisFitDiagnosticDetails({
  selected,
  modelKey,
  currentFit,
  currentLinKk,
  inspectInfo,
  exportFmt,
  busyText,
  showSecondaryPanel,
  onToggleSecondaryPanel,
  onExportFmtChange,
  onExportSingle,
  onRunLinKk,
}: EisFitDiagnosticDetailsProps) {
  return (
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
        <div className="ecm-stack" style={{ marginTop: 8 }}>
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
              <CircuitDiagram modelKey={modelKey} fit={currentFit} />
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
                    const isUnidentifiable = currentFit.statistics?.[`unidentifiable_${k}`] === 1;
                    const ci = !isUnidentifiable ? currentFit.confidence_intervals?.[k] : undefined;
                    const sePct = !isUnidentifiable ? currentFit.statistics?.[`se_pct_${k}`] : undefined;
                    const isPrimary = ['Rs', 'Rsei', 'Rct', 'R_ion', 'R_ct'].includes(k);
                    return (
                      <tr key={k}>
                        <td style={{ fontWeight: isPrimary ? 700 : 500 }}>{k}</td>
                        <td className="is-num">{fmtEisVal(val, 5)}</td>
                        <td className="is-num">
                          {isUnidentifiable
                            ? '不可辨识'
                            : sePct !== undefined
                              ? `${fmtEisVal(sePct, 2)}%`
                              : '—'}
                        </td>
                        <td className="is-num">
                          {isUnidentifiable ? (
                            <span className="ecm-mini-pill is-warn">共线/秩亏</span>
                          ) : ci ? (
                            `[${fmtEisVal(ci[0], 3)}, ${fmtEisVal(ci[1], 3)}]`
                          ) : (
                            '—'
                          )}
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
                      <span>C_HM(SEI)</span>
                      <strong>{fmtEisVal(currentFit.statistics.c_eff_sei_f * 1e6, 3)} μF</strong>
                    </div>
                    {currentFit.statistics.c_brug_sei_f !== undefined && (
                      <div>
                        <span>C_Brug(SEI)</span>
                        <strong>{fmtEisVal(currentFit.statistics.c_brug_sei_f * 1e6, 3)} μF</strong>
                      </div>
                    )}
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
                      <span>C_HM(ct)</span>
                      <strong>
                        {fmtEisVal(
                          (currentFit.statistics.c_eff_ct_f ?? currentFit.statistics.c_eff_f) * 1e6,
                          3,
                        )}{' '}
                        μF
                      </strong>
                    </div>
                    {(currentFit.statistics.c_brug_ct_f !== undefined ||
                      currentFit.statistics.c_brug_f !== undefined) && (
                      <div>
                        <span>C_Brug(ct)</span>
                        <strong>
                          {fmtEisVal(
                            (currentFit.statistics.c_brug_ct_f ?? currentFit.statistics.c_brug_f) *
                              1e6,
                            3,
                          )}{' '}
                          μF
                        </strong>
                      </div>
                    )}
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
              <CheckCircle2 size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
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
  );
}
