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
  NativeDrtResult,
  SpectrumData,
} from '../../eis/types';
import { pickDirectoryPath, pickExecutablePath } from '../../platform/nativeFiles';
import { fmtEisVal, type DrtEngineMode, type NativeDrtEntry } from './eisShared';
import type { MatlabDrtBridgeState } from './useMatlabDrtBridge';

export interface EisDrtCanvasProps {
  drtMode: DrtEngineMode;
  nativeDrtEntries: NativeDrtEntry[];
  nativeDrtResults: NativeDrtResult[];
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

export function EisDrtCanvas({
  drtMode,
  nativeDrtEntries,
  nativeDrtResults,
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
                ? 'Lawson–Hanson 非负最小二乘 · 多谱同图高对比展示'
                : '外部 MATLAB DRTtools 反演结果'
            }
          />
          {drtMode === 'native' && (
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
  drtAutoLambda: boolean;
  drtManualLambda: string;
  drtPpd: number;
  nativeDrtResultsCount: number;
  busyText: string | null;
  matlab: MatlabDrtBridgeState;
  onChangeDrtMode: (mode: DrtEngineMode) => void;
  onChangeDrtScope: (scope: 'selected' | 'all') => void;
  onChangeDrtAutoLambda: (auto: boolean) => void;
  onChangeDrtManualLambda: (val: string) => void;
  onChangeDrtPpd: (ppd: number) => void;
  onRunNativeDrt: () => void;
  onExportNativeDrt: () => void;
}

export function EisDrtInspector({
  spectraCount,
  drtMode,
  drtScope,
  drtAutoLambda,
  drtManualLambda,
  drtPpd,
  nativeDrtResultsCount,
  busyText,
  matlab,
  onChangeDrtMode,
  onChangeDrtScope,
  onChangeDrtAutoLambda,
  onChangeDrtManualLambda,
  onChangeDrtPpd,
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
            <label className="ecm-check-row">
              <input
                type="checkbox"
                checked={drtAutoLambda}
                onChange={(e) => onChangeDrtAutoLambda(e.target.checked)}
              />
              <span>使用离散 L-curve 最大曲率自动选择正则化参数 λ</span>
            </label>
            <CollapsibleSection open={!drtAutoLambda}>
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
              <span>每十倍频时间常数网格密度 ({drtPpd} pts/dec)</span>
              <input
                type="range"
                min={10}
                max={25}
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
          <>
            <label className="ecm-field">
              <span>MATLAB 可执行文件 (matlab.exe)</span>
              <div className="ecm-row-gap">
                <input
                  className="ecm-input"
                  value={matlab.matlabExe}
                  onChange={(e) => matlab.setMatlabExe(e.target.value)}
                  placeholder="C:\Program Files\MATLAB\...\bin\matlab.exe"
                />
                <button
                  type="button"
                  className="ecm-btn"
                  onClick={async () => {
                    const p = await pickExecutablePath();
                    if (p) matlab.setMatlabExe(p);
                  }}
                >
                  浏览
                </button>
              </div>
            </label>
            <label className="ecm-field">
              <span>DRTtools 脚本目录</span>
              <div className="ecm-row-gap">
                <input
                  className="ecm-input"
                  value={matlab.drttoolsDir}
                  onChange={(e) => matlab.setDrttoolsDir(e.target.value)}
                />
                <button
                  type="button"
                  className="ecm-btn"
                  onClick={async () => {
                    const p = await pickDirectoryPath();
                    if (p) matlab.setDrttoolsDir(p);
                  }}
                >
                  浏览
                </button>
              </div>
            </label>
            <label className="ecm-field">
              <span>结果输出目录</span>
              <div className="ecm-row-gap">
                <input
                  className="ecm-input"
                  value={matlab.matlabOutDir}
                  onChange={(e) => {
                    matlab.setMatlabOutDir(e.target.value);
                    matlab.setMatlabResult(null);
                  }}
                />
                <button
                  type="button"
                  className="ecm-btn"
                  onClick={async () => {
                    const p = await pickDirectoryPath();
                    if (p) {
                      matlab.setMatlabOutDir(p);
                      matlab.setMatlabResult(null);
                    }
                  }}
                >
                  浏览
                </button>
              </div>
            </label>
            <div className="ecm-two-col">
              <label className="ecm-field">
                <span>计算方法</span>
                <select
                  className="ecm-select"
                  value={matlab.matlabMethod}
                  onChange={(e) => matlab.setMatlabMethod(e.target.value)}
                >
                  <option value="simple">标准法 (Tikhonov RBF)</option>
                  <option value="credit">贝叶斯置信区间</option>
                  <option value="bht">Bayesian Hilbert (BHT)</option>
                  <option value="peak">峰拟合分析</option>
                </select>
              </label>
              <label className="ecm-field">
                <span>电感处理</span>
                <select
                  className="ecm-select"
                  value={matlab.matlabInductance}
                  onChange={(e) => matlab.setMatlabInductance(Number(e.target.value))}
                >
                  <option value={1}>保留电感</option>
                  <option value={2}>忽略电感</option>
                  <option value={3}>去除高频电感</option>
                </select>
              </label>
            </div>
            <div className="ecm-two-col">
              <label className="ecm-field">
                <span>正则化 λ</span>
                <input
                  className="ecm-input"
                  value={matlab.matlabLambda}
                  onChange={(e) => matlab.setMatlabLambda(e.target.value)}
                />
              </label>
              <label className="ecm-field">
                <span>FWHM Coeff</span>
                <input
                  className="ecm-input"
                  value={matlab.matlabCoeff}
                  onChange={(e) => matlab.setMatlabCoeff(e.target.value)}
                />
              </label>
            </div>
            <label className="ecm-field">
              <span>积分分区断点 log₁₀τ (逗号分隔)</span>
              <input
                className="ecm-input"
                value={matlab.matlabBreaks}
                onChange={(e) => matlab.setMatlabBreaks(e.target.value)}
              />
            </label>
            <div className="ecm-row-gap">
              <button
                type="button"
                className="ecm-btn ecm-btn--primary ecm-btn--grow"
                disabled={spectraCount === 0 || !!busyText}
                onClick={matlab.handleRunMatlabDrt}
              >
                运行 MATLAB DRT
              </button>
              <button
                type="button"
                className="ecm-btn"
                disabled={!matlab.matlabOutDir.trim()}
                onClick={matlab.handleReexportMatlabWorkbook}
              >
                重导三表
              </button>
            </div>
          </>
        )}
      </div>

      {drtMode === 'native' && nativeDrtResultsCount > 0 && (
        <div className="ecm-section-box">
          <div className="ecm-section-head">
            <strong>内置 DRT 计算结果</strong>
            <span className="ecm-mini-pill is-ok">{nativeDrtResultsCount} 条曲线</span>
          </div>
          <p className="ecm-diag-note">
            多谱弛豫分布曲线与特征峰积分表已在中央大画布全宽展示，可直接导出 Excel 工作簿，并在「批量与趋势」统一导出 Origin 工程 (.opju)。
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
