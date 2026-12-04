import { useRef } from 'react';
import { Download, Sparkles } from 'lucide-react';
import { NativeDrtChart } from '../../components/eis/NativeDrtChart';
import { NyquistChart } from '../../components/eis/NyquistChart';
import {
  CollapsibleSection,
  SlidingIndicator,
  useSlidingIndicator,
} from '../../components/ui/motionPrimitives';
import type {
  FitOutcome,
  MatlabDrtResult,
  NativeDrtLambdaMode,
  NativeDrtResult,
  SpectrumData,
} from '../../eis/types';
import { EisMatlabDrtSection } from './EisMatlabDrtSection';
import { fmtEisVal, type DrtEngineMode, type NativeDrtEntry } from './eisShared';
import type { MatlabDrtBridgeState } from './useMatlabDrtBridge';

export interface EisDrtCanvasProps {
  drtMode: DrtEngineMode;
  nativeDrtEntries: NativeDrtEntry[];
  nativeDrtResults: NativeDrtResult[];
  currentDrtOptionTag?: string;
  matlabResult: MatlabDrtResult | null;
  matlabLambda: string;
  selected: SpectrumData;
  currentFit: FitOutcome | null;
  activeSplits: number[];
  equalAspect: boolean;
  fitsByKey: Record<string, FitOutcome>;
  currentExcludedSet: ReadonlySet<number>;
  onToggleEqualAspect: () => void;
}

function formatLambdaSourceLabel(src: string): string {
  switch (src) {
    case 'gcv':
      return 'GCV 自动选参';
    case 'l_curve':
      return 'L-curve 拐角';
    case 'l_curve_no_corner':
      return 'L-curve 未检出拐点';
    case 'manual':
      return '手动 λ';
    default:
      return '默认 1e-3';
  }
}

export function EisDrtCanvas({
  drtMode,
  nativeDrtEntries,
  nativeDrtResults,
  currentDrtOptionTag,
  matlabResult,
  matlabLambda,
  selected,
  currentFit,
  activeSplits,
  equalAspect,
  fitsByKey,
  currentExcludedSet,
  onToggleEqualAspect,
}: EisDrtCanvasProps) {
  const hasStaleNativeDrt =
    drtMode === 'native' &&
    currentDrtOptionTag !== undefined &&
    nativeDrtEntries.some((e) => e.optionTag !== currentDrtOptionTag);
  const matlabCurvesAsNative: NativeDrtResult[] =
    drtMode === 'matlab' && matlabResult?.curves?.length
      ? matlabResult.curves.map((c) => ({
          file_label: c.file_label,
          lambda_used: Number(matlabLambda) || 1e-3,
          lambda_source: 'matlab_drttools',
          rs_ohm: 0,
          tau_s: c.tau_s,
          log10_tau: c.log10_tau,
          gamma_ohm: c.gamma_ohm,
          pred_real_ohm: [],
          pred_imag_ohm: [],
          rms_rel_residual_pct: 0,
          peaks: [],
        }))
      : [];
  const activeDrtCurves = drtMode === 'native' ? nativeDrtResults : matlabCurvesAsNative;

  return (
    <div key="drt" className="ecm-view-panel">
      {hasStaleNativeDrt && (
        <div className="ecm-section-box ecm-banner--stale" style={{ marginBottom: 12 }}>
          <strong className="ecm-status-text--warn">DRT 反演参数已修改 · 待重新计算</strong>
          <p className="ecm-diag-note" style={{ margin: '4px 0 0' }}>
            右侧正则化、网格密度或电感模式已变更，下方曲线仍为旧配置结果，请点击「计算内置 DRT」更新。
          </p>
        </div>
      )}
      {activeDrtCurves.length > 0 ? (
        <>
          <NativeDrtChart
            results={activeDrtCurves}
            title={
              drtMode === 'native'
                ? '内置弛豫时间分布曲线 γ(ln τ)'
                : 'MATLAB DRTtools 弛豫分布曲线 γ(ln τ)'
            }
            subtitle={
              drtMode === 'native'
                ? 'Lawson–Hanson 非负最小二乘 · 支持 L-DRT 电感联合反演与 GCV/L-curve 选参'
                : '外部 MATLAB DRTtools 反演结果'
            }
          />
          {drtMode === 'native' && (
            <>
              <div className="ecm-chart-card ecm-table-scroll">
                <div className="ecm-chart-card__head">
                  <strong>反演正则化与高频欧姆/感抗摘要</strong>
                  <span>逐谱核查实效 λ、串联电阻 R_∞、电感 L 与选参边界诊断</span>
                </div>
                <table className="ecm-data-table ecm-data-table--dense">
                  <thead>
                    <tr>
                      <th>样品</th>
                      <th>选参来源</th>
                      <th className="is-num">实效 λ</th>
                      <th className="is-num">R_∞ / Ω</th>
                      <th className="is-num">串联 L / μH</th>
                      <th className="is-num">RMS 残差%</th>
                      <th>选参核查</th>
                    </tr>
                  </thead>
                  <tbody>
                    {nativeDrtEntries.map((entry) => {
                      const r = entry.result;
                      return (
                        <tr key={entry.identity}>
                          <td>{r.file_label}</td>
                          <td>{formatLambdaSourceLabel(r.lambda_source)}</td>
                          <td className="is-num">{fmtEisVal(r.lambda_used, 3)}</td>
                          <td className="is-num">{fmtEisVal(r.rs_ohm, 4)}</td>
                          <td className="is-num">
                            {r.inductance_mode === 2 && r.l_henry !== undefined
                              ? fmtEisVal(r.l_henry * 1e6, 4)
                              : '—'}
                          </td>
                          <td className="is-num">{fmtEisVal(r.rms_rel_residual_pct, 3)}%</td>
                          <td>
                            {r.selection_warning ? (
                              <span className="ecm-mini-pill is-warn" title={r.selection_warning}>
                                {r.selection_warning}
                              </span>
                            ) : (
                              <span className="ecm-mini-pill is-ok">内点稳定</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="ecm-chart-card ecm-table-scroll">
                <div className="ecm-chart-card__head">
                  <strong>识别到的弛豫特征峰汇总</strong>
                  <span>对应高频至低频各电化学极化过程</span>
                </div>
                <table className="ecm-data-table ecm-data-table--dense">
                  <thead>
                    <tr>
                      <th>样品</th>
                      <th className="is-num">特征时间 τ / s</th>
                      <th className="is-num">log₁₀(τ / s)</th>
                      <th className="is-num">特征频率 f / Hz</th>
                      <th className="is-num">峰积分极化电阻 R / Ω</th>
                      <th className="is-num">CPE 估算指数 n_est</th>
                    </tr>
                  </thead>
                  <tbody>
                    {nativeDrtEntries.flatMap((entry) =>
                      entry.result.peaks.map((pk, idx) => (
                        <tr key={`${entry.identity}-${idx}`}>
                          <td>{entry.result.file_label}</td>
                          <td className="is-num">{fmtEisVal(pk.tau_s, 4)}</td>
                          <td className="is-num">{pk.log10_tau.toFixed(2)}</td>
                          <td className="is-num">{fmtEisVal(pk.characteristic_freq_hz, 4)}</td>
                          <td className="is-num">{fmtEisVal(pk.area_r_ohm, 4)}</td>
                          <td className="is-num">{fmtEisVal(pk.cpe_n_est, 3)}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <div className="ecm-empty-inline">
            在右侧点击「{drtMode === 'native' ? '反演计算 DRT' : '运行 MATLAB DRT'}」后，将在此全宽大画布展示多谱弛豫分布曲线与特征峰积分表。
          </div>
          <NyquistChart
            spectrum={selected}
            fit={currentFit}
            splitIndices={activeSplits}
            canAdjustSplits={false}
            equalAspect={equalAspect}
            onToggleEqualAspect={onToggleEqualAspect}
            fitsByKey={fitsByKey}
            excludedIndices={currentExcludedSet}
          />
        </>
      )}
    </div>
  );
}

export interface EisDrtInspectorProps {
  spectraCount: number;
  drtMode: DrtEngineMode;
  drtScope: 'selected' | 'all';
  drtLambdaMode: NativeDrtLambdaMode;
  drtManualLambda: string;
  drtPpd: number;
  drtInductanceMode: number;
  nativeDrtResultsCount: number;
  nativeDrtGridPointCount?: number | null;
  busyText: string | null;
  matlab: MatlabDrtBridgeState;
  onChangeDrtMode: (mode: DrtEngineMode) => void;
  onChangeDrtScope: (scope: 'selected' | 'all') => void;
  onChangeDrtLambdaMode: (mode: NativeDrtLambdaMode) => void;
  onChangeDrtManualLambda: (val: string) => void;
  onChangeDrtPpd: (ppd: number) => void;
  onChangeDrtInductanceMode: (mode: number) => void;
  onRunNativeDrt: () => void;
  onExportNativeDrt: () => void;
}

export function EisDrtInspector({
  spectraCount,
  drtMode,
  drtScope,
  drtLambdaMode,
  drtManualLambda,
  drtPpd,
  drtInductanceMode,
  nativeDrtResultsCount,
  nativeDrtGridPointCount = null,
  busyText,
  matlab,
  onChangeDrtMode,
  onChangeDrtScope,
  onChangeDrtLambdaMode,
  onChangeDrtManualLambda,
  onChangeDrtPpd,
  onChangeDrtInductanceMode,
  onRunNativeDrt,
  onExportNativeDrt,
}: EisDrtInspectorProps) {
  const drtModeTabBarRef = useRef<HTMLDivElement | null>(null);
  const drtModeIndicator = useSlidingIndicator(drtModeTabBarRef, drtMode, [spectraCount]);

  return (
    <div className="ecm-stack">
      <div
        ref={drtModeTabBarRef}
        className="ecm-segmented-tabs ecm-has-sliding-pill"
        role="tablist"
        aria-label="DRT 反演引擎选择"
      >
        <SlidingIndicator metrics={drtModeIndicator} />
        <button
          type="button"
          role="tab"
          data-tab-key="native"
          aria-selected={drtMode === 'native'}
          className={drtMode === 'native' ? 'is-active' : ''}
          onClick={() => onChangeDrtMode('native')}
        >
          内置快速 DRT (免 MATLAB)
        </button>
        <button
          type="button"
          role="tab"
          data-tab-key="matlab"
          aria-selected={drtMode === 'matlab'}
          className={drtMode === 'matlab' ? 'is-active' : ''}
          onClick={() => onChangeDrtMode('matlab')}
        >
          MATLAB DRTtools
        </button>
      </div>

      <div className="ecm-section-box">
        <label className="ecm-field">
          <span>分析范围</span>
          <select
            className="ecm-select"
            value={drtScope}
            onChange={(e) => onChangeDrtScope(e.target.value as 'selected' | 'all')}
          >
            <option value="selected">仅当前选中谱图</option>
            <option value="all">队列全部谱图 ({spectraCount} 张对比)</option>
          </select>
        </label>

        {drtMode === 'native' ? (
          <>
            <label className="ecm-field">
              <span>高频电感处理 (L-DRT)</span>
              <select
                className="ecm-select"
                value={drtInductanceMode}
                onChange={(e) => onChangeDrtInductanceMode(Number(e.target.value))}
              >
                <option value={1}>标准模式（不含串联电感 L）</option>
                <option value={2}>L-DRT 联合反演串联电感 (jωL)</option>
                <option value={3}>直接剔除高频感抗点 (Z″&gt;0)</option>
              </select>
            </label>
            <label className="ecm-field">
              <span>正则化参数 λ 选择策略</span>
              <select
                className="ecm-select"
                value={drtLambdaMode}
                onChange={(e) => onChangeDrtLambdaMode(e.target.value as NativeDrtLambdaMode)}
              >
                <option value="gcv">GCV 广义交叉验证自动选参</option>
                <option value="l_curve">L-curve 离散曲率拐角选参</option>
                <option value="default">DRTtools 标准固定值 (1e-3)</option>
                <option value="manual">手动指定 λ</option>
              </select>
            </label>
            <CollapsibleSection open={drtLambdaMode === 'manual'}>
              <label className="ecm-field">
                <span>手动正则化系数 λ</span>
                <input
                  type="text"
                  className="ecm-input"
                  value={drtManualLambda}
                  onChange={(e) => onChangeDrtManualLambda(e.target.value)}
                />
              </label>
            </CollapsibleSection>
            <label className="ecm-field">
              <span>
                时间常数网格密度（基础 {drtPpd} pts/dec · 高精度 {Math.min(drtPpd * 2, 160)} pts/dec
                {nativeDrtGridPointCount ? ` · 实出 ${nativeDrtGridPointCount} 点` : ''}）
              </span>
              <input
                type="range"
                min={10}
                max={50}
                value={drtPpd}
                onChange={(e) => onChangeDrtPpd(Number(e.target.value))}
              />
            </label>
            <div className="ecm-row-gap">
              <button
                type="button"
                className="ecm-btn ecm-btn--primary ecm-btn--grow"
                disabled={spectraCount === 0 || !!busyText}
                onClick={onRunNativeDrt}
              >
                <Sparkles size={15} />
                反演计算 DRT
              </button>
              <button
                type="button"
                className="ecm-btn"
                disabled={nativeDrtResultsCount === 0}
                onClick={onExportNativeDrt}
              >
                <Download size={15} />
                导出 XLSX
              </button>
            </div>
          </>
        ) : (
          <EisMatlabDrtSection spectraCount={spectraCount} busyText={busyText} matlab={matlab} />
        )}
      </div>

      {drtMode === 'native' && nativeDrtResultsCount > 0 && (
        <div className="ecm-section-box">
          <div className="ecm-section-head">
            <strong>内置 DRT 计算结果</strong>
            <span className="ecm-mini-pill is-ok">{nativeDrtResultsCount} 条曲线</span>
          </div>
          <p className="ecm-diag-note">
            多谱弛豫分布曲线、串联电感 L 与特征峰积分表已在中央画布展示，可直接导出 Excel 工作簿，并在「批量与趋势」同步纳入汇总与 Origin 工程 (.opju)。
          </p>
        </div>
      )}

      {drtMode === 'matlab' && matlab.matlabResult && (
        <div className="ecm-section-box">
          <strong>MATLAB 执行输出 (返回码 {matlab.matlabResult.return_code ?? 'N/A'})</strong>
          {matlab.matlabResult.workbook_path && (
            <div className="ecm-status-text--ok" style={{ fontSize: 12, marginTop: 4 }}>
              已自动生成三表汇总工作簿: {matlab.matlabResult.workbook_path}
            </div>
          )}
          <pre className="ecm-log-pre">
            {(matlab.matlabResult.stdout || '') + '\n' + (matlab.matlabResult.stderr || '')}
          </pre>
        </div>
      )}
    </div>
  );
}
