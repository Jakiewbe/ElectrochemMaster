import { useRef } from 'react';
import { RotateCcw, ShieldCheck } from 'lucide-react';
import { BodeChart } from '../../components/eis/BodeChart';
import { NyquistChart } from '../../components/eis/NyquistChart';
import { ResidualChart } from '../../components/eis/ResidualChart';
import {
  SlidingIndicator,
  useSlidingIndicator,
} from '../../components/ui/motionPrimitives';
import { computeSplitSliderMaxIndex } from '../../eis/spectrumState';
import type {
  EisSpectrumSettings,
  FitOutcome,
  LinKkResult,
  SpectrumData,
} from '../../eis/types';
import { fmtEisVal, type BottomChartTab } from './eisShared';

export interface EisSingleCanvasProps {
  selected: SpectrumData;
  selectedKey: string | null;
  selectedSettings: EisSpectrumSettings;
  currentFit: FitOutcome | null;
  currentLinKk: LinKkResult | null;
  activeSplits: number[];
  activeFitMask: boolean[];
  currentExcludedSet: ReadonlySet<number>;
  equalAspect: boolean;
  overlayMode: boolean;
  overlaySeries: SpectrumData[];
  totalSpectraCount: number;
  fitsByKey: Record<string, FitOutcome>;
  selectedPointIdx: number | null;
  bottomChartTab: BottomChartTab;
  busyText: string | null;
  onUpdateSplit: (splitPos: number, pointIndex: number) => void;
  onResetManualSplits: () => void;
  onToggleEqualAspect: () => void;
  onToggleOverlayMode: () => void;
  onToggleOverlayKey: (key: string) => void;
  onSelectAllOverlay: () => void;
  onClearOverlay: () => void;
  onToggleExcludePoint: (ptIdx: number) => void;
  onSelectPoint: (idx: number | null) => void;
  onSelectBottomChartTab: (tab: BottomChartTab) => void;
  onRunLinKk: () => void;
}

export function EisSingleCanvas({
  selected,
  selectedKey,
  selectedSettings,
  currentFit,
  currentLinKk,
  activeSplits,
  activeFitMask,
  currentExcludedSet,
  equalAspect,
  overlayMode,
  overlaySeries,
  totalSpectraCount,
  fitsByKey,
  selectedPointIdx,
  bottomChartTab,
  busyText,
  onUpdateSplit,
  onResetManualSplits,
  onToggleEqualAspect,
  onToggleOverlayMode,
  onToggleOverlayKey,
  onSelectAllOverlay,
  onClearOverlay,
  onToggleExcludePoint,
  onSelectPoint,
  onSelectBottomChartTab,
  onRunLinKk,
}: EisSingleCanvasProps) {
  const bottomTabBarRef = useRef<HTMLDivElement | null>(null);
  const bottomTabIndicator = useSlidingIndicator(bottomTabBarRef, bottomChartTab, [
    totalSpectraCount,
  ]);

  return (
    <div key="single" className="ecm-view-panel">
      {/* Nyquist Main Plot */}
      <NyquistChart
        spectrum={selected}
        fit={currentFit}
        splitIndices={activeSplits}
        canAdjustSplits={selected.freq_hz.length >= 10 && activeSplits.length >= 1}
        onSetSplitAtPoint={onUpdateSplit}
        equalAspect={equalAspect}
        onToggleEqualAspect={onToggleEqualAspect}
        overlayMode={overlayMode}
        onToggleOverlayMode={onToggleOverlayMode}
        overlaySeries={overlaySeries}
        totalSpectraCount={totalSpectraCount}
        onToggleOverlayKey={onToggleOverlayKey}
        onSelectAllOverlay={onSelectAllOverlay}
        onClearOverlay={onClearOverlay}
        fitsByKey={fitsByKey}
        excludedIndices={currentExcludedSet}
        onToggleExcludePoint={onToggleExcludePoint}
        selectedPointIdx={selectedPointIdx}
        onSelectPoint={onSelectPoint}
      />

      {/* Permanent Frequency-Segment Split Sliders Directly Below Nyquist */}
      {selected.freq_hz.length >= 10 && activeSplits.length >= 1 && selectedKey && (
        <div className="ecm-split-bar">
          <div className="ecm-split-sliders">
            <div className="ecm-split-slider-row is-arc1">
              <span>
                <i className="ecm-split-dot ecm-split-dot--arc1" aria-hidden="true" />
                分界 1: #{activeSplits[0] + 1} ({fmtEisVal(selected.freq_hz[activeSplits[0]], 3)} Hz)
              </span>
              <div className="ecm-split-stepper">
                <button
                  type="button"
                  className="ecm-chip-btn"
                  disabled={activeSplits[0] <= 2}
                  onClick={() => onUpdateSplit(0, Math.max(2, activeSplits[0] - 1))}
                  title="向高频微调 1 个频点"
                >
                  ◀ -1点
                </button>
                <input
                  type="range"
                  min={2}
                  max={
                    activeSplits.length > 1
                      ? Math.max(3, activeSplits[1] - 2)
                      : computeSplitSliderMaxIndex(selected, activeSplits)
                  }
                  value={activeSplits[0]}
                  onChange={(e) => onUpdateSplit(0, Number(e.target.value))}
                />
                <button
                  type="button"
                  className="ecm-chip-btn"
                  disabled={
                    activeSplits[0] >=
                    (activeSplits.length > 1
                      ? Math.max(3, activeSplits[1] - 2)
                      : Math.max(3, selected.freq_hz.length - 4))
                  }
                  onClick={() =>
                    onUpdateSplit(
                      0,
                      Math.min(
                        activeSplits.length > 1
                          ? Math.max(3, activeSplits[1] - 2)
                          : Math.max(3, selected.freq_hz.length - 4),
                        activeSplits[0] + 1,
                      ),
                    )
                  }
                  title="向低频微调 1 个频点"
                >
                  +1点 ▶
                </button>
              </div>
            </div>
            {activeSplits.length > 1 && (
              <div className="ecm-split-slider-row is-arc2">
                <span>
                  <i className="ecm-split-dot ecm-split-dot--arc2" aria-hidden="true" />
                  分界 2: #{activeSplits[1] + 1} ({fmtEisVal(selected.freq_hz[activeSplits[1]], 3)} Hz)
                </span>
                <div className="ecm-split-stepper">
                  <button
                    type="button"
                    className="ecm-chip-btn"
                    disabled={activeSplits[1] <= activeSplits[0] + 2}
                    onClick={() =>
                      onUpdateSplit(1, Math.max(activeSplits[0] + 2, activeSplits[1] - 1))
                    }
                    title="向高频微调 1 个频点"
                  >
                    ◀ -1点
                  </button>
                  <input
                    type="range"
                    min={Math.min(selected.freq_hz.length - 4, activeSplits[0] + 2)}
                    max={computeSplitSliderMaxIndex(selected, activeSplits)}
                    value={activeSplits[1]}
                    onChange={(e) => onUpdateSplit(1, Number(e.target.value))}
                  />
                  <button
                    type="button"
                    className="ecm-chip-btn"
                    disabled={activeSplits[1] >= Math.max(4, selected.freq_hz.length - 3)}
                    onClick={() =>
                      onUpdateSplit(
                        1,
                        Math.min(Math.max(4, selected.freq_hz.length - 3), activeSplits[1] + 1),
                      )
                    }
                    title="向低频微调 1 个频点"
                  >
                    +1点 ▶
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Bottom Tabbed Diagnostics: Residual Default, Bode / Lin-KK / Table on Demand */}
      <div className="ecm-bottom-tabs-bar">
        <div
          ref={bottomTabBarRef}
          className="ecm-bottom-tabs ecm-has-sliding-pill"
          role="tablist"
          aria-label="单谱附图表切换"
        >
          <SlidingIndicator metrics={bottomTabIndicator} />
          <button
            type="button"
            role="tab"
            data-tab-key="residual"
            aria-selected={bottomChartTab === 'residual'}
            className={bottomChartTab === 'residual' ? 'is-active' : ''}
            onClick={() => onSelectBottomChartTab('residual')}
          >
            电路拟合残差
          </button>
          <button
            type="button"
            role="tab"
            data-tab-key="bode"
            aria-selected={bottomChartTab === 'bode'}
            className={bottomChartTab === 'bode' ? 'is-active' : ''}
            onClick={() => onSelectBottomChartTab('bode')}
          >
            Bode 幅相图
          </button>
          <button
            type="button"
            role="tab"
            data-tab-key="linkk"
            aria-selected={bottomChartTab === 'linkk'}
            className={bottomChartTab === 'linkk' ? 'is-active' : ''}
            onClick={() => onSelectBottomChartTab('linkk')}
          >
            Lin-KK 校验
          </button>
          <button
            type="button"
            role="tab"
            data-tab-key="table"
            aria-selected={bottomChartTab === 'table'}
            className={bottomChartTab === 'table' ? 'is-active' : ''}
            onClick={() => onSelectBottomChartTab('table')}
          >
            频点明细 ({selected.freq_hz.length})
          </button>
        </div>
        {selected.freq_hz.length >= 10 &&
          activeSplits.length >= 1 &&
          selectedKey &&
          selectedSettings.manualSplits && (
            <div className="ecm-row-gap">
              <button type="button" className="ecm-chip-btn" onClick={onResetManualSplits}>
                <RotateCcw size={11} />
                重置分界
              </button>
            </div>
          )}
      </div>

      {bottomChartTab === 'residual' &&
        (currentFit ? (
          <ResidualChart
            spectrum={selected}
            fit={currentFit}
            activeMask={activeFitMask}
            selectedPointIdx={selectedPointIdx}
            onSelectPoint={onSelectPoint}
          />
        ) : (
          <div className="ecm-empty-inline">
            点击右侧「开始拟合」后在此显示电路拟合相对残差；点击残差曲线可反向定位主图频点。
          </div>
        ))}

      {bottomChartTab === 'bode' && (
        <div className="ecm-bode-grid">
          <BodeChart
            spectrum={selected}
            fit={currentFit}
            mode="magnitude"
            selectedPointIdx={selectedPointIdx}
            onSelectPoint={onSelectPoint}
          />
          <BodeChart
            spectrum={selected}
            fit={currentFit}
            mode="phase"
            selectedPointIdx={selectedPointIdx}
            onSelectPoint={onSelectPoint}
          />
        </div>
      )}

      {bottomChartTab === 'linkk' &&
        (currentLinKk ? (
          <ResidualChart
            spectrum={selected}
            fit={null}
            linKk={currentLinKk}
            selectedPointIdx={selectedPointIdx}
            onSelectPoint={onSelectPoint}
          />
        ) : (
          <div
            className="ecm-empty-inline"
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <span>尚未运行 Schönleber Lin-KK 线性稳健性检验。</span>
            <button
              type="button"
              className="ecm-chip-btn"
              onClick={onRunLinKk}
              disabled={!!busyText}
            >
              <ShieldCheck size={12} />
              运行 Lin-KK
            </button>
          </div>
        ))}

      {bottomChartTab === 'table' && (
        <div className="ecm-chart-card ecm-table-scroll">
          <table className="ecm-data-table">
            <thead>
              <tr>
                <th className="is-num">#</th>
                <th className="is-num">Freq / Hz</th>
                <th className="is-num">Z′ / Ω</th>
                <th className="is-num">−Z″ / Ω</th>
                <th className="is-num">|Z| / Ω</th>
                <th className="is-num">Phase / °</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {selected.freq_hz.map((f, i) => {
                const isExcluded = currentExcludedSet.has(i);
                const isSelectedRow = selectedPointIdx === i;
                return (
                  <tr
                    key={i}
                    className={isSelectedRow ? 'is-selected' : undefined}
                    onClick={() => onSelectPoint(isSelectedRow ? null : i)}
                    style={{ cursor: 'pointer', opacity: isExcluded ? 0.55 : 1 }}
                  >
                    <td className="is-num">{i + 1}</td>
                    <td className="is-num">{fmtEisVal(f, 5)}</td>
                    <td className="is-num">{fmtEisVal(selected.z_real_ohm[i], 5)}</td>
                    <td className="is-num">{fmtEisVal(-selected.z_imag_ohm[i], 5)}</td>
                    <td className="is-num">{fmtEisVal(selected.z_mod_ohm[i], 5)}</td>
                    <td className="is-num">{fmtEisVal(selected.phase_deg[i], 4)}</td>
                    <td>{isExcluded ? '已排除' : activeFitMask[i] ? '参与' : '频段外'}</td>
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
