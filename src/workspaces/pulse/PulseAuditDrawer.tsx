import type { RefObject } from 'react';
import {
  AlertTriangle,
  Download,
  Hash,
  Info,
  LoaderCircle,
  RotateCcw,
  X,
} from 'lucide-react';
import type { CfxLiterature1200sAnalysisV1 } from '../../app/analyze';
import type { BatchAnalysisEntryV1 } from '../../app/useBatchAnalysis';
import {
  formatLocalizedNumber as formatNumber,
  formatOverpotentialMv as formatPotential,
  formatPercentRatio as formatPercent,
  formatResistanceOhm as formatResistance,
  formatScientificLocalized as formatScientific,
  formatShortFileName as shortFileName,
  formatShortHash as shortHash,
} from '../../components/formatters';
import { usePresence } from '../../components/ui/motionPrimitives';
import { ResultsTable } from '../../components/workbench/ResultsTable';
import { StatusBadge } from '../../components/workbench/StatusBadge';
import { TimelinePlot } from '../../components/workbench/TimelinePlot';
import type { DcrBatchEventV1 } from '../../product/dcr';
import type {
  UniversalGittPulseProfileV1,
  UniversalGittSequenceProfileV1,
} from '../../product/gitt';
import {
  cfxGittEventLabel,
  formatSeconds,
  interpretationScopeLabel,
  modelApplicabilityLabel,
  newareRestLabel,
  newareTerminationLabel,
  pointStateLabel,
  primaryComparisonLabel,
  sciCalculationStateLabel,
  sciQcStatusLabel,
  universalProtocolLabel,
} from './pulseHelpers';

export interface FocusedGittUniversalEventInfo {
  sequenceProfile: UniversalGittSequenceProfileV1;
  pulseProfile: UniversalGittPulseProfileV1 | null;
  programEvent: CfxLiterature1200sAnalysisV1['programExecution']['allEvents'][number] | null;
  cfxPulse: CfxLiterature1200sAnalysisV1['comparativeProfile']['pulses'][number] | null;
}

export interface PulseAuditDrawerProps {
  open: boolean;
  selectedEntry: BatchAnalysisEntryV1 | null;
  focusedDcrPoint: DcrBatchEventV1['points'][number] | null;
  focusedGittResult: NonNullable<BatchAnalysisEntryV1['analysis']>['gittResults'][number] | null;
  focusedGittUniversalEvent: FocusedGittUniversalEventInfo | null;
  showAuditCandidates: boolean;
  isBusy: boolean;
  closeBtnRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onRetryKeys: (keys: Array<string | null>) => void;
  onToggleShowAuditCandidates: (checked: boolean) => void;
  onExportCsv: () => void;
  onExportXlsx: () => void;
  onExportManifest: () => void;
}

export function PulseAuditDrawer({
  open,
  selectedEntry,
  focusedDcrPoint,
  focusedGittResult,
  focusedGittUniversalEvent,
  showAuditCandidates,
  isBusy,
  closeBtnRef,
  onClose,
  onRetryKeys,
  onToggleShowAuditCandidates,
  onExportCsv,
  onExportXlsx,
  onExportManifest,
}: PulseAuditDrawerProps) {
  const auditPresence = usePresence(open && Boolean(selectedEntry), 170);
  if (!auditPresence.mounted || !selectedEntry) return null;

  return (
    <>
      <div
        className={`product-audit-backdrop is-${auditPresence.phase}`}
        style={auditPresence.phase === 'exit' ? { pointerEvents: 'none' } : undefined}
        aria-hidden="true"
        onClick={onClose}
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
          <div>
            <h2>{shortFileName(selectedEntry.loaded.fileName, 38)}</h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="product-icon-button"
            onClick={onClose}
            aria-label="关闭详情"
          >
            <X aria-hidden="true" />
          </button>
        </div>
        {selectedEntry.pending ? (
          <div className="product-loading product-loading--drawer">
            <LoaderCircle className="spinner" aria-hidden="true" />
            <p>正在生成该文件的科学结果…</p>
          </div>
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
              onClick={() => onRetryKeys([selectedEntry.cacheKey])}
            >
              <RotateCcw aria-hidden="true" />
              重试计算
            </button>
          </section>
        ) : selectedEntry.analysis ? (
          <>
            <section className="product-audit-summary">
              <StatusBadge
                kind="approval"
                value={selectedEntry.classification.independentQualificationState}
              />
              <StatusBadge kind="approval" value="provisional" />
              <p>
                {selectedEntry.classification.analysisKind === 'dcr'
                  ? 'DCR / HPPC 按目标采样点直接计算；诊断信息不替代原始数值。'
                  : 'GITT 按 WH 端点公式直接输出；模型诊断与两相平台标记不隐藏原始计算结果。'}
              </p>
            </section>

            {focusedDcrPoint && (
              <section className="product-audit-focus">
                <h3>
                  {focusedDcrPoint.displayLabel} ·{' '}
                  {formatResistance(focusedDcrPoint.reportedResistanceOhm)}
                  {focusedDcrPoint.reportedResistanceOhm === null &&
                  focusedDcrPoint.auditCandidateResistanceOhm !== null
                    ? `（未纳入正式值，审计候选 ${formatResistance(focusedDcrPoint.auditCandidateResistanceOhm)}）`
                    : ''}
                </h3>
                <dl>
                  <div>
                    <dt>产品状态</dt>
                    <dd>{pointStateLabel(focusedDcrPoint.state)}</dd>
                  </div>
                  <div>
                    <dt>科学计算状态</dt>
                    <dd>{sciCalculationStateLabel(focusedDcrPoint.calculationState)}</dd>
                  </div>
                  <div>
                    <dt>诊断</dt>
                    <dd>{sciQcStatusLabel(focusedDcrPoint.qcStatus)}</dd>
                  </div>
                  <div>
                    <dt>实际采样</dt>
                    <dd>{formatSeconds(focusedDcrPoint.actualElapsedFromTransitionS)}</dd>
                  </div>
                </dl>
                {focusedDcrPoint.qcCodes.length > 0 && (
                  <code>{focusedDcrPoint.qcCodes.join(' · ')}</code>
                )}
              </section>
            )}

            {focusedGittResult && (
              <section className="product-audit-focus">
                <h3>脉冲 / Qref：{formatPercent(focusedGittResult.pulseCapacityFraction)}</h3>
                <dl>
                  <div>
                    <dt>脉冲时长</dt>
                    <dd>{formatSeconds(focusedGittResult.pulseDurationS)}</dd>
                  </div>
                  <div>
                    <dt>文件结束原因</dt>
                    <dd>
                      {newareTerminationLabel(
                        focusedGittUniversalEvent?.programEvent?.termination ??
                          focusedGittUniversalEvent?.pulseProfile?.termination,
                        focusedGittUniversalEvent?.sequenceProfile.isCfxComparative ?? true,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>后静置</dt>
                    <dd>
                      {newareRestLabel(
                        focusedGittUniversalEvent?.programEvent?.postRestState ??
                          focusedGittUniversalEvent?.pulseProfile?.postRestState,
                        focusedGittUniversalEvent?.sequenceProfile.isCfxComparative ?? true,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>序列归属</dt>
                    <dd>
                      {focusedGittUniversalEvent?.cfxPulse
                        ? cfxGittEventLabel(focusedGittUniversalEvent.cfxPulse.eventClassification)
                        : focusedGittUniversalEvent?.pulseProfile
                          ? universalProtocolLabel(
                              focusedGittUniversalEvent.pulseProfile.protocolStatus,
                            )
                          : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>WH 手算法结果</dt>
                    <dd>{formatScientific(focusedGittResult.metricValueCm2PerS)}</dd>
                  </div>
                  <div>
                    <dt>两相平台标志</dt>
                    <dd>
                      {focusedGittResult.twoPhasePlateauSuspected
                        ? '疑似两相平坦区'
                        : '单相或渐变区'}
                    </dd>
                  </div>
                  <div>
                    <dt title="脉冲开启带符号瞬态跃变 E(t0⁺) − E_pre（充电为正、放电为负）">
                      瞬态 iR 压降
                    </dt>
                    <dd>
                      {focusedGittUniversalEvent?.pulseProfile?.irDropMv !== null &&
                      focusedGittUniversalEvent?.pulseProfile?.irDropMv !== undefined
                        ? `${formatNumber(focusedGittUniversalEvent.pulseProfile.irDropMv, 4)} mV`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt title="非欧姆极化增量 |ΔEₜ − ΔEs|">扩散极化 η_diff</dt>
                    <dd>
                      {focusedGittUniversalEvent?.pulseProfile?.polarizationOverpotentialMv !==
                        null &&
                      focusedGittUniversalEvent?.pulseProfile?.polarizationOverpotentialMv !==
                        undefined
                        ? `${formatNumber(focusedGittUniversalEvent.pulseProfile.polarizationOverpotentialMv, 4)} mV`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>表观脉冲电阻 R_app</dt>
                    <dd>
                      {formatResistance(
                        focusedGittUniversalEvent?.pulseProfile?.apparentPulseResistanceOhm,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Pulse t=0（loaded）</dt>
                    <dd>{formatPotential(focusedGittResult.pulseT0VoltageV)}</dd>
                  </div>
                  <div>
                    <dt>Pulse end</dt>
                    <dd>{formatPotential(focusedGittResult.pulseEndVoltageV)}</dd>
                  </div>
                  <div>
                    <dt>ΔEₜ</dt>
                    <dd>{formatPotential(focusedGittResult.deltaEtV)}</dd>
                  </div>
                  <div>
                    <dt>ΔEs</dt>
                    <dd>{formatPotential(focusedGittResult.deltaEsV)}</dd>
                  </div>
                  <div>
                    <dt>辅助拟合 R²</dt>
                    <dd>{focusedGittResult.fitDiagnostics.rSquared?.toFixed(5) ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>模型适用性</dt>
                    <dd>{modelApplicabilityLabel(focusedGittResult.modelApplicability)}</dd>
                  </div>
                  <div>
                    <dt>解释范围</dt>
                    <dd>{interpretationScopeLabel(focusedGittResult.interpretationScope)}</dd>
                  </div>
                  <div>
                    <dt>Endpoint QC</dt>
                    <dd>{sciQcStatusLabel(focusedGittResult.primaryEndpointQcStatus)}</dd>
                  </div>
                  <div>
                    <dt>
                      {focusedGittResult.activeAuxiliarySlopeWindowId
                        ? `早期 √t 辅助斜率 QC (${focusedGittResult.activeAuxiliarySlopeWindowId})`
                        : 'CFx10s QC'}
                    </dt>
                    <dd>
                      {sciQcStatusLabel(
                        focusedGittResult.auxiliarySlopeQcStatus ??
                          focusedGittResult.cfx10SlopeQcStatus,
                      )}
                    </dd>
                  </div>
                  {focusedGittResult.sphericalFoBoundaryExceeded !== undefined && (
                    <div>
                      <dt>球形短时 Fo 筛查</dt>
                      <dd>
                        {focusedGittResult.sphericalFoBoundaryExceeded
                          ? '超出边界 (Fo > 0.05，中位数已剔除)'
                          : '处于短时边界内'}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>主比较资格</dt>
                    <dd>
                      {primaryComparisonLabel(
                        focusedGittUniversalEvent?.pulseProfile?.primaryComparisonEligibility ??
                          focusedGittResult.primaryComparisonEligibility,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>兼容诊断状态</dt>
                    <dd>{sciQcStatusLabel(focusedGittResult.qcStatus)}</dd>
                  </div>
                </dl>
                {focusedGittResult.qcCodes.length > 0 && (
                  <code>{focusedGittResult.qcCodes.join(' · ')}</code>
                )}
                {(focusedGittResult.primaryEndpointQcReasons.length > 0 ||
                  (
                    focusedGittResult.auxiliarySlopeQcReasons ??
                    focusedGittResult.cfx10SlopeQcReasons
                  ).length > 0) && (
                  <details className="product-audit-details">
                    <summary>查看 QC 原因、值和阈值</summary>
                    <code>
                      {JSON.stringify(
                        [
                          ...focusedGittResult.primaryEndpointQcReasons,
                          ...(focusedGittResult.auxiliarySlopeQcReasons ??
                            focusedGittResult.cfx10SlopeQcReasons),
                        ],
                        null,
                        2,
                      )}
                    </code>
                  </details>
                )}
              </section>
            )}

            <section className="product-audit-trace">
              <div className="product-section-heading">
                <div>
                  <h3>原始电压与电流</h3>
                </div>
                <span>{selectedEntry.loaded.canonical.rows.length.toLocaleString('zh-CN')} 条记录</span>
              </div>
              <TimelinePlot rows={selectedEntry.loaded.canonical.rows} />
            </section>

            <details className="product-audit-details">
              <summary>查看全部计算结果与高级诊断</summary>
              {selectedEntry.classification.analysisKind === 'dcr' && (
                <label className="product-check">
                  <input
                    type="checkbox"
                    checked={showAuditCandidates}
                    onChange={(event) => onToggleShowAuditCandidates(event.target.checked)}
                  />
                  显示无法正式报告的诊断候选值
                </label>
              )}
              <ResultsTable
                dcrResults={selectedEntry.analysis.dcrResults}
                gittResults={selectedEntry.analysis.gittResults}
                showAuditCandidates={showAuditCandidates}
              />
            </details>

            <details className="product-audit-details">
              <summary>来源、哈希与版本</summary>
              <dl className="product-provenance-list">
                <div>
                  <dt>Source</dt>
                  <dd title={selectedEntry.loaded.canonical.sourceFileHash}>
                    {shortHash(selectedEntry.loaded.canonical.sourceFileHash)}
                  </dd>
                </div>
                <div>
                  <dt>Canonical</dt>
                  <dd title={selectedEntry.loaded.canonical.canonicalDatasetHash}>
                    {shortHash(selectedEntry.loaded.canonical.canonicalDatasetHash)}
                  </dd>
                </div>
                <div>
                  <dt>Config</dt>
                  <dd title={selectedEntry.analysis.configHash}>
                    {shortHash(selectedEntry.analysis.configHash)}
                  </dd>
                </div>
                <div>
                  <dt>Result</dt>
                  <dd title={selectedEntry.analysis.resultHash}>
                    {shortHash(selectedEntry.analysis.resultHash)}
                  </dd>
                </div>
                <div>
                  <dt>Algorithm</dt>
                  <dd>
                    {selectedEntry.analysis.versions.algorithmId}{' '}
                    {selectedEntry.analysis.versions.algorithmVersion}
                  </dd>
                </div>
                <div>
                  <dt>Diagnostic policy</dt>
                  <dd>{selectedEntry.analysis.versions.qcPolicyId}</dd>
                </div>
              </dl>
            </details>
            <div className="product-audit-actions">
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={onExportCsv}
                disabled={isBusy}
              >
                <Download aria-hidden="true" />
                CSV
              </button>
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={onExportXlsx}
                disabled={isBusy}
              >
                <Download aria-hidden="true" />
                XLSX
              </button>
              <button
                type="button"
                className="product-button product-button--secondary"
                onClick={onExportManifest}
                disabled={isBusy}
              >
                <Hash aria-hidden="true" />
                Manifest
              </button>
            </div>
          </>
        ) : (
          <section className="product-callout product-callout--information">
            <Info aria-hidden="true" />
            <div>
              <strong>尚无科学结果</strong>
              <p>当前文件尚未匹配到已支持的协议，或分析尚未请求。</p>
            </div>
          </section>
        )}
      </aside>
    </>
  );
}
