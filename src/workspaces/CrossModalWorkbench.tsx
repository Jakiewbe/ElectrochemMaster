import { useMemo, useRef, useState } from 'react';
import { Download, GitCompareArrows, Sparkles } from 'lucide-react';
import type { NotifyOptions } from '../app/workbenchTypes';
import { SlidingIndicator, useSlidingIndicator } from '../components/ui/motionPrimitives';
import { fitArrheniusActivationEnergy, type ArrheniusForm } from '../eis/arrhenius';
import { arrayMinMax } from '../eis/arrayBounds';
import { extractSpectrumCoords } from '../eis/metadata';
import { getSpectrumFitBadgeState, getSpectrumSettings } from '../eis/spectrumState';
import type { CCCurve, EisSpectrumSettings, FitOutcome, SpectrumData } from '../eis/types';
import { saveBlobWithNativeDialog } from '../platform/nativeFiles';
import { ArrheniusPanel } from './crossModal/ArrheniusPanel';
import {
  ConductivityArrheniusSection,
  DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE,
  buildConductivityArrheniusSheet,
  evaluateConductivityArrheniusFromCrossModal,
  type ConductivityArrheniusPanelState,
} from './crossModal/ConductivityArrheniusSection';
import { CrossModalCoordinateTable } from './crossModal/CrossModalCoordinateTable';
import {
  MultiDiffusivitySection,
  buildMultiDiffusivitySheet,
  collectMultiMethodDiffusivitySeries,
} from './crossModal/MultiDiffusivitySection';
import { SynchronizedKineticsCanvas } from './crossModal/SynchronizedKineticsCanvas';
import type { EisDerivedState } from './eis/EisDerivedViews';
import { createEmptyKineticsState, type KineticsPersistedStateV1 } from './kinetics/kineticsState';
import {
  buildJointWorkbookSheets,
  fmtCrossVal,
  type CrossModalDcrRow,
  type CrossModalEisMetric,
  type CrossModalEisPoint,
  type CrossModalGittSeries,
  type PulseCrossModalPayload,
} from './crossModal/crossModalExport';

export { fmtCrossVal };
export type { CrossModalDcrRow, CrossModalGittSeries, PulseCrossModalPayload };

export function mergeUndoOverrides(
  snapshot: Record<string, string>,
  currentAfterClear: Record<string, string>,
): Record<string, string> {
  return { ...snapshot, ...currentAfterClear };
}

export interface CrossModalWorkbenchProps {
  eisSpectra: SpectrumData[];
  eisFitsByKey: Record<string, FitOutcome>;
  eisSettingsByKey?: Record<string, EisSpectrumSettings>;
  eisDirtyByKey?: Record<string, boolean>;
  eisDerivedStateByKey?: Record<string, EisDerivedState>;
  ccCurves: CCCurve[];
  pulsePayload: PulseCrossModalPayload;
  kineticsState?: KineticsPersistedStateV1;
  voltageOverrides?: Record<string, string>;
  setVoltageOverrides?: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  tempOverrides?: Record<string, string>;
  setTempOverrides?: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  conductivityState?: ConductivityArrheniusPanelState;
  setConductivityState?: React.Dispatch<React.SetStateAction<ConductivityArrheniusPanelState>>;
  projectEpoch?: number;
  onLoadDemo: () => void;
  onJumpToModule: (mod: 'eis' | 'pulse' | 'cc' | 'kinetics') => void;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

export function CrossModalWorkbench({
  eisSpectra,
  eisFitsByKey,
  eisSettingsByKey = {},
  eisDirtyByKey = {},
  eisDerivedStateByKey = {},
  ccCurves,
  pulsePayload,
  kineticsState,
  voltageOverrides: externalVoltageOverrides,
  setVoltageOverrides: externalSetVoltageOverrides,
  tempOverrides: externalTempOverrides,
  setTempOverrides: externalSetTempOverrides,
  conductivityState: externalConductivityState,
  setConductivityState: externalSetConductivityState,
  projectEpoch = 0,
  onLoadDemo,
  onJumpToModule,
  onNotify,
}: CrossModalWorkbenchProps) {
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const [selectedView, setSelectedView] = useState<
    'potential' | 'arrhenius' | 'conductivity' | 'multi_d' | null
  >(null);
  const [arrheniusForm, setArrheniusForm] = useState<ArrheniusForm>('standard');
  const [eisMetric, setEisMetric] = useState<CrossModalEisMetric>('Rct');
  const [internalVoltageOverrides, setInternalVoltageOverrides] = useState<Record<string, string>>(
    {},
  );
  const [internalTempOverrides, setInternalTempOverrides] = useState<Record<string, string>>({});
  const [internalConductivityState, setInternalConductivityState] =
    useState<ConductivityArrheniusPanelState>(DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE);
  const voltageOverrides = externalVoltageOverrides ?? internalVoltageOverrides;
  const setVoltageOverrides = externalSetVoltageOverrides ?? setInternalVoltageOverrides;
  const tempOverrides = externalTempOverrides ?? internalTempOverrides;
  const setTempOverrides = externalSetTempOverrides ?? setInternalTempOverrides;
  const conductivityState = externalConductivityState ?? internalConductivityState;
  const setConductivityState = externalSetConductivityState ?? setInternalConductivityState;
  const [exportBusy, setExportBusy] = useState(false);
  const [bottomPanelMode, setBottomPanelMode] = useState<'auto' | 'gitt' | 'cc'>('auto');
  const [selectedGittScope, setSelectedGittScope] = useState<string>('synced');
  const [hiddenCrossGittIds, setHiddenCrossGittIds] = useState<Set<string>>(() => new Set());
  const [previewSingleModal, setPreviewSingleModal] = useState(false);
  const viewTabBarRef = useRef<HTMLDivElement | null>(null);

  const eisPoints = useMemo<CrossModalEisPoint[]>(() => {
    return eisSpectra.map((sp, idx) => {
      const key = sp.metadata.file_path;
      const auto = extractSpectrumCoords(key);
      const overrideStr = voltageOverrides[key];
      const overrideNum =
        overrideStr !== undefined && overrideStr.trim() !== '' ? Number(overrideStr) : null;
      const voltageV =
        overrideNum !== null && Number.isFinite(overrideNum) ? overrideNum : auto.voltageV;

      const tempStr = tempOverrides[key];
      const tempNum = tempStr !== undefined && tempStr.trim() !== '' ? Number(tempStr) : null;
      const temperatureC =
        tempNum !== null && Number.isFinite(tempNum) ? tempNum : auto.temperatureC;

      const fit = eisFitsByKey[key] ?? null;
      const badge = getSpectrumFitBadgeState(
        fit,
        getSpectrumSettings(eisSettingsByKey, key),
        eisDirtyByKey[key],
      );
      return {
        idx,
        key,
        fileName: key.replace(/^.*[\\/]/, ''),
        sampleId: auto.sampleId,
        hasExplicitSampleId: auto.hasExplicitSampleId,
        shortLabel: auto.shortLabel,
        voltageV,
        temperatureC,
        timeMin: auto.timeMin,
        fit,
        isDirty: badge.needsRefit,
        metricVal: fit?.parameters[eisMetric] ?? null,
      };
    });
  }, [eisSpectra, eisFitsByKey, eisSettingsByKey, eisDirtyByKey, eisMetric, voltageOverrides, tempOverrides]);

  const validEisVoltagePts = useMemo(
    () =>
      eisPoints
        .filter((p) => p.voltageV !== null && p.metricVal !== null && Number.isFinite(p.metricVal))
        .sort((a, b) => (a.voltageV ?? 0) - (b.voltageV ?? 0)),
    [eisPoints],
  );

  const arrheniusResult = useMemo(() => {
    const samples = eisPoints
      .filter(
        (p) =>
          !p.isDirty &&
          p.temperatureC !== null &&
          p.metricVal !== null &&
          Number.isFinite(p.metricVal) &&
          p.metricVal > 0,
      )
      .map((p) => ({
        key: p.key,
        label: p.shortLabel,
        temperatureC: p.temperatureC as number,
        resistanceOhm: p.metricVal as number,
      }));
    return fitArrheniusActivationEnergy(samples, arrheniusForm);
  }, [eisPoints, arrheniusForm]);

  const syncedGittSeries = useMemo(
    () => pulsePayload.gittSeries.filter((s) => s.visibleInPulse !== false),
    [pulsePayload.gittSeries],
  );

  const effectiveGittScope = useMemo(() => {
    if (selectedGittScope === 'synced' || selectedGittScope === 'all') {
      return selectedGittScope;
    }
    return pulsePayload.gittSeries.some((s) => s.seriesId === selectedGittScope)
      ? selectedGittScope
      : 'synced';
  }, [pulsePayload.gittSeries, selectedGittScope]);

  const candidateGittSeries = useMemo(() => {
    if (effectiveGittScope === 'all') return pulsePayload.gittSeries;
    if (effectiveGittScope === 'synced') return syncedGittSeries;
    return pulsePayload.gittSeries.filter((s) => s.seriesId === effectiveGittScope);
  }, [effectiveGittScope, pulsePayload.gittSeries, syncedGittSeries]);

  const visibleGittSeries = useMemo(
    () => candidateGittSeries.filter((s) => !hiddenCrossGittIds.has(s.seriesId)),
    [candidateGittSeries, hiddenCrossGittIds],
  );

  const visibleGittPts = useMemo(
    () => visibleGittSeries.flatMap((s) => s.points),
    [visibleGittSeries],
  );

  const effectiveBottomMode: 'gitt' | 'cc' = useMemo(() => {
    if (bottomPanelMode === 'cc' && ccCurves.length > 0) return 'cc';
    if (bottomPanelMode === 'gitt' && pulsePayload.gittSeries.length > 0) return 'gitt';
    if (pulsePayload.gittSeries.length > 0) return 'gitt';
    if (ccCurves.length > 0) return 'cc';
    return 'gitt';
  }, [bottomPanelMode, ccCurves.length, pulsePayload.gittSeries.length]);

  const effectiveKinetics = useMemo(
    () => kineticsState ?? createEmptyKineticsState(),
    [kineticsState],
  );
  const hasAnyData =
    eisSpectra.length > 0 ||
    ccCurves.length > 0 ||
    pulsePayload.gittSeries.length > 0 ||
    pulsePayload.dcrRows.length > 0 ||
    effectiveKinetics.pittDatasets.length > 0 ||
    effectiveKinetics.cvCurves.length > 0;
  const autoSelectMultiD =
    eisSpectra.length === 0 &&
    pulsePayload.gittSeries.length === 0 &&
    ccCurves.length === 0 &&
    (effectiveKinetics.pittDatasets.length > 0 || effectiveKinetics.cvCurves.length > 0);
  const analysisView = selectedView ?? (autoSelectMultiD ? 'multi_d' : 'potential');
  const hideEmptyCoordTable = analysisView === 'multi_d' && eisPoints.length === 0;
  const syncedSummary = [
    pulsePayload.gittSeries.length > 0
      ? `GITT ${pulsePayload.gittSeries.length} 组（GITT 页勾选 ${syncedGittSeries.length} 组）`
      : '',
    effectiveKinetics.pittDatasets.length > 0 ? `PITT ${effectiveKinetics.pittDatasets.length} 组` : '',
    effectiveKinetics.cvCurves.length > 0 ? `CV ${effectiveKinetics.cvCurves.length} 条` : '',
    pulsePayload.dcrRows.length > 0 ? `DCR ${pulsePayload.dcrRows.length} 点` : '',
    ccCurves.length > 0 ? `CC ${ccCurves.length} 条` : '',
  ]
    .filter(Boolean)
    .join(' / ');

  const sharedVoltageBounds = useMemo(() => {
    const activeGittPts = effectiveBottomMode === 'gitt' ? visibleGittPts : [];
    const vs: number[] = [
      ...validEisVoltagePts.map((p) => p.voltageV as number),
      ...activeGittPts.map((p) => p.medianVoltageV),
    ];
    if (effectiveBottomMode === 'cc' && ccCurves[0]?.voltage_v.length) {
      const [ccLo, ccHi] = arrayMinMax(ccCurves[0].voltage_v, 1.5, 3.5);
      vs.push(ccLo, ccHi);
    }
    if (vs.length === 0) return { minV: 1.5, maxV: 3.5 };
    const [lo, hi] = arrayMinMax(vs, 1.5, 3.5);
    const pad = Math.max((hi - lo) * 0.08, 0.08);
    return { minV: lo - pad, maxV: hi + pad };
  }, [ccCurves, effectiveBottomMode, validEisVoltagePts, visibleGittPts]);

  const hasManualOverrides =
    Object.values(voltageOverrides).some((v) => v.trim() !== '') ||
    Object.values(tempOverrides).some((v) => v.trim() !== '');

  const viewTabIndicator = useSlidingIndicator(viewTabBarRef, analysisView, [
    hasAnyData,
    eisSpectra.length,
    ccCurves.length,
    effectiveKinetics.pittDatasets.length,
  ]);

  const handleClearManualOverrides = () => {
    const clearedEpoch = projectEpochRef.current;
    const snapVoltages = { ...voltageOverrides };
    const snapTemps = { ...tempOverrides };
    setVoltageOverrides({});
    setTempOverrides({});
    onNotify('已清空电位与温度手动覆盖，恢复文件名自动解析', 'info', {
      actionLabel: '撤销',
      durationMs: 6500,
      onAction: () => {
        if (projectEpochRef.current !== clearedEpoch) return;
        setVoltageOverrides((cur) => mergeUndoOverrides(snapVoltages, cur));
        setTempOverrides((cur) => mergeUndoOverrides(snapTemps, cur));
      },
    });
  };

  const handleExportJointWorkbook = async () => {
    const startedEpoch = projectEpochRef.current;
    try {
      setExportBusy(true);
      const { createXlsxWorkbook } = await import('../platform/xlsx');
      const condSheet =
        eisPoints.length > 0
          ? buildConductivityArrheniusSheet(
              evaluateConductivityArrheniusFromCrossModal({
                eisPoints,
                eisSpectra,
                state: conductivityState,
              }),
            )
          : null;
      const multiDiffSheet = buildMultiDiffusivitySheet(
        collectMultiMethodDiffusivitySeries({
          visibleGittSeries,
          eisPoints,
          eisSpectra,
          eisFitsByKey,
          eisSettingsByKey,
          eisDerivedStateByKey,
          kineticsState: effectiveKinetics,
        }),
      );
      const sheets = buildJointWorkbookSheets({
        eisPoints,
        visibleGittSeries,
        pulsePayload,
        ccCurves,
        arrheniusResult,
        eisMetric,
        conductivitySheet: condSheet,
        extraSheets: multiDiffSheet ? [multiDiffSheet] : undefined,
      });

      if (sheets.length === 0) {
        onNotify('暂无可导出的跨表征分析数据', 'warn');
        return;
      }

      const blob = await createXlsxWorkbook(sheets);
      if (projectEpochRef.current !== startedEpoch) return;
      const defaultName = `electrochem_joint_kinetics_${new Date().toISOString().slice(0, 10)}.xlsx`;
      const savedPath = await saveBlobWithNativeDialog(
        defaultName,
        blob,
        'Excel Workbook',
        undefined,
        undefined,
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (savedPath) onNotify(`已导出多维联合工作簿: ${savedPath}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`联合工作簿导出失败: ${String(err)}`, 'err');
      }
    } finally {
      setExportBusy(false);
    }
  };

  const toggleLegendSeries = (seriesId: string) => {
    setHiddenCrossGittIds((prev) => {
      const next = new Set(prev);
      if (next.has(seriesId)) next.delete(seriesId);
      else next.add(seriesId);
      return next;
    });
  };

  return (
    <div className="ecm-cross-studio-wrap">
      <div className="ecm-cross-studio">
        <div className="ecm-spectrum-bar" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div className="ecm-row-gap" style={{ flexWrap: 'wrap' }}>
            <strong>跨表征电化学动力学与变温活化能</strong>
            <div
              ref={viewTabBarRef}
              className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill"
              role="tablist"
              aria-label="跨表征分析视图切换"
            >
              <SlidingIndicator metrics={viewTabIndicator} />
              <button type="button" role="tab" data-tab-key="potential" aria-selected={analysisView === 'potential'} className={analysisView === 'potential' ? 'is-active' : ''} onClick={() => setSelectedView('potential')}>共电位动力学 E(V)</button>
              <button type="button" role="tab" data-tab-key="arrhenius" aria-selected={analysisView === 'arrhenius'} className={analysisView === 'arrhenius' ? 'is-active' : ''} onClick={() => setSelectedView('arrhenius')}>变温电阻 Ea</button>
              <button type="button" role="tab" data-tab-key="conductivity" aria-selected={analysisView === 'conductivity'} className={analysisView === 'conductivity' ? 'is-active' : ''} onClick={() => setSelectedView('conductivity')}>变温电导率 σ(T)</button>
              <button type="button" role="tab" data-tab-key="multi_d" aria-selected={analysisView === 'multi_d'} className={analysisView === 'multi_d' ? 'is-active' : ''} onClick={() => setSelectedView('multi_d')}>多方法扩散 D(E)</button>
            </div>
            <span className="ecm-meta-chip">
              EIS {eisSpectra.length} | GITT {pulsePayload.gittSeries.length} 组 | PITT {effectiveKinetics.pittDatasets.length} 组 | CV {effectiveKinetics.cvCurves.length} 条 | DCR {pulsePayload.dcrRows.length} 点 | CC {ccCurves.length} 条
            </span>
          </div>
          <div className="ecm-row-gap" style={{ gap: 8 }}>
            <button type="button" className="ecm-btn" onClick={onLoadDemo}>
              <span aria-hidden="true" style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Sparkles size={18} strokeWidth={1.5} /></span>
              加载原位演示序列
            </button>
            <button
              type="button"
              className="ecm-btn ecm-btn--primary"
              disabled={!hasAnyData || exportBusy}
              onClick={handleExportJointWorkbook}
            >
              <span aria-hidden="true" style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Download size={18} strokeWidth={1.5} /></span>
              导出跨模块联合工作簿 (.xlsx)
            </button>
          </div>
        </div>

        {!hasAnyData ? (
          <div className="ecm-canvas-empty">
            <span aria-hidden="true" style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><GitCompareArrows size={18} strokeWidth={1.5} /></span>
            <h3>连接频域界面阻抗、变温电导率活化能与时域脉冲扩散动力学</h3>
            <p>
              当你在「交流阻抗 EIS」、「脉冲动力学 GITT / DCR」或「恒流充放电 CC」中完成分析后，此处会自动按电极电位或温度对齐绘制联合演化图与电导率
              Arrhenius 线性回归，并合并输出同一个多工作表 Excel 文件。
            </p>
            <div className="ecm-row-gap" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="ecm-btn ecm-btn--primary" onClick={onLoadDemo}>
                <span aria-hidden="true" style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Sparkles size={18} strokeWidth={1.5} /></span>
                一键体验内置原位 EIS + CC 联合示例
              </button>
              <button type="button" className="ecm-btn" onClick={() => onJumpToModule('eis')}>
                前往 EIS 模块
              </button>
              <button type="button" className="ecm-btn" onClick={() => onJumpToModule('pulse')}>
                前往 GITT / DCR 模块
              </button>
              <button type="button" className="ecm-btn" onClick={() => onJumpToModule('kinetics')}>
                前往动力学模块 (PITT / CV)
              </button>
            </div>
          </div>
        ) : analysisView === 'potential' && eisSpectra.length === 0 && !previewSingleModal ? (
          <div className="ecm-cross-await-card" role="region" aria-label="等待原位 EIS 谱图">
            <span aria-hidden="true" style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ecm-accent)' }}><GitCompareArrows size={18} strokeWidth={1.5} /></span>
            <div>
              <h3>导入原位 EIS 谱图后生成共电位联合演化图</h3>
              <p>
                {syncedSummary ? `当前已同步 ${syncedSummary}。` : ''}
                导入不同电位下的原位 EIS 谱图并完成拟合后，即可在同一电极电位轴上联绘界面阻抗与扩散演化。
              </p>
            </div>
            <div className="ecm-row-gap" style={{ flexWrap: 'wrap', gap: 8 }}>
              <button type="button" className="ecm-btn ecm-btn--primary" onClick={() => onJumpToModule('eis')}>前往 EIS 模块</button>
              <button type="button" className="ecm-btn" onClick={() => setSelectedView('multi_d')}>查看多方法扩散 D(E)</button>
              <button type="button" className="ecm-btn" onClick={onLoadDemo}>
                <span aria-hidden="true" style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Sparkles size={18} strokeWidth={1.5} /></span>
                加载原位演示序列
              </button>
              <button type="button" className="ecm-btn" onClick={() => setPreviewSingleModal(true)}>预览当前单模态曲线</button>
            </div>
          </div>
        ) : (
          <div className="ecm-cross-grid" style={hideEmptyCoordTable ? { gridTemplateColumns: 'minmax(0, 1fr)' } : undefined}>
            <div className="ecm-stack">
              {analysisView === 'arrhenius' ? (
                <ArrheniusPanel
                  arrheniusResult={arrheniusResult}
                  arrheniusForm={arrheniusForm}
                  eisMetric={eisMetric}
                  eisDirtyByKey={eisDirtyByKey}
                  onChangeEisMetric={setEisMetric}
                  onChangeArrheniusForm={setArrheniusForm}
                />
              ) : analysisView === 'conductivity' ? (
                <ConductivityArrheniusSection
                  eisPoints={eisPoints}
                  eisSpectra={eisSpectra}
                  state={conductivityState}
                  onChangeState={setConductivityState}
                  projectEpoch={projectEpoch}
                  onNotify={(msg, tone) => onNotify(msg, tone)}
                />
              ) : analysisView === 'multi_d' ? (
                <MultiDiffusivitySection
                  visibleGittSeries={visibleGittSeries}
                  eisPoints={eisPoints}
                  eisSpectra={eisSpectra}
                  eisFitsByKey={eisFitsByKey}
                  eisSettingsByKey={eisSettingsByKey}
                  eisDerivedStateByKey={eisDerivedStateByKey}
                  kineticsState={effectiveKinetics}
                  conductivityState={conductivityState}
                  projectEpoch={projectEpoch}
                  onJumpToModule={onJumpToModule}
                  onNotify={(msg, tone) => onNotify(msg, tone)}
                />
              ) : (
                <SynchronizedKineticsCanvas
                  eisSpectraCount={eisSpectra.length}
                  validEisVoltagePts={validEisVoltagePts}
                  eisMetric={eisMetric}
                  sharedVoltageBounds={sharedVoltageBounds}
                  effectiveBottomMode={effectiveBottomMode}
                  ccCurves={ccCurves}
                  allGittSeries={pulsePayload.gittSeries}
                  syncedGittSeries={syncedGittSeries}
                  candidateGittSeries={candidateGittSeries}
                  visibleGittSeries={visibleGittSeries}
                  visibleGittPts={visibleGittPts}
                  effectiveGittScope={effectiveGittScope}
                  hiddenCrossGittIds={hiddenCrossGittIds}
                  previewSingleModal={previewSingleModal}
                  onExitPreviewSingleModal={() => setPreviewSingleModal(false)}
                  onChangeBottomPanelMode={setBottomPanelMode}
                  onChangeGittScope={(scope) => {
                    setSelectedGittScope(scope);
                    setHiddenCrossGittIds(new Set());
                  }}
                  onToggleLegendSeries={toggleLegendSeries}
                  onChangeEisMetric={setEisMetric}
                />
              )}
            </div>

            {!hideEmptyCoordTable && (
              <CrossModalCoordinateTable
                eisPoints={eisPoints}
                hasFittedEis={Object.keys(eisFitsByKey).length > 0}
                hasManualOverrides={hasManualOverrides}
                voltageOverrides={voltageOverrides}
                tempOverrides={tempOverrides}
                onChangeVoltageOverride={(key, value) =>
                  setVoltageOverrides((prev) => ({ ...prev, [key]: value }))
                }
                onChangeTempOverride={(key, value) =>
                  setTempOverrides((prev) => ({ ...prev, [key]: value }))
                }
                onClearManualOverrides={handleClearManualOverrides}
                onJumpToEis={() => onJumpToModule('eis')}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default CrossModalWorkbench;
