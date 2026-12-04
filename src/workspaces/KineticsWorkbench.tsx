import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FlaskConical } from 'lucide-react';
import type { NotifyOptions } from '../app/workbenchTypes';
import { SlidingIndicator, useSlidingIndicator } from '../components/ui/motionPrimitives';
import { saveBlobWithNativeDialog } from '../platform/nativeFiles';
import type { XlsxSheet } from '../platform/xlsx';
import { analyzeCyclingDataset, type CyclingDataset } from '../science/cycling';
import type { CvParsedCurve, CvScanRateOverrideMap, CvSuiteConfig } from '../science/cv';
import { CyclingTab, buildCyclingWorkbookSheets } from './kinetics/CyclingTab';
import { CvTab, buildCvWorkbookSheets, evaluateCvSuite } from './kinetics/CvTab';
import {
  createEmptyKineticsState,
  hasAnyKineticsData,
  normalizeKineticsPersistedState,
  type CyclingDatasetSettings,
  type KineticsPersistedStateV1,
  type KineticsSubTab,
} from './kinetics/kineticsState';

export { createEmptyKineticsState, hasAnyKineticsData, normalizeKineticsPersistedState };
export type { KineticsPersistedStateV1, KineticsSubTab };

export interface KineticsWorkbenchProps {
  state: KineticsPersistedStateV1;
  setState: React.Dispatch<React.SetStateAction<KineticsPersistedStateV1>>;
  projectEpoch?: number;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

const SUB_TABS: ReadonlyArray<{ key: KineticsSubTab; label: string }> = [
  { key: 'cycling', label: '循环与倍率 · ICA/DVA' },
  { key: 'cv', label: '多扫速 CV · Dunn 分离' },
];

export function KineticsWorkbench({
  state,
  setState,
  projectEpoch = 0,
  onNotify,
}: KineticsWorkbenchProps) {
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const tabIndicator = useSlidingIndicator(tabBarRef, state.activeSubTab, [
    state.cyclingDatasets.length,
    state.cvCurves.length,
  ]);
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [exportingBundle, setExportingBundle] = useState(false);

  const setCyclingDatasets = useCallback<React.Dispatch<React.SetStateAction<CyclingDataset[]>>>(
    (updater) =>
      setState((prev) => ({
        ...prev,
        cyclingDatasets:
          typeof updater === 'function' ? updater(prev.cyclingDatasets) : updater,
      })),
    [setState],
  );

  const setCyclingSettingsById = useCallback<
    React.Dispatch<React.SetStateAction<Record<string, CyclingDatasetSettings>>>
  >(
    (updater) =>
      setState((prev) => ({
        ...prev,
        cyclingSettingsById:
          typeof updater === 'function' ? updater(prev.cyclingSettingsById) : updater,
      })),
    [setState],
  );

  const setSelectedCyclingId = useCallback<React.Dispatch<React.SetStateAction<string | null>>>(
    (updater) =>
      setState((prev) => ({
        ...prev,
        selectedCyclingId:
          typeof updater === 'function' ? updater(prev.selectedCyclingId) : updater,
      })),
    [setState],
  );

  const setCvCurves = useCallback<React.Dispatch<React.SetStateAction<CvParsedCurve[]>>>(
    (updater) =>
      setState((prev) => ({
        ...prev,
        cvCurves: typeof updater === 'function' ? updater(prev.cvCurves) : updater,
      })),
    [setState],
  );

  const setCvConfig = useCallback<React.Dispatch<React.SetStateAction<CvSuiteConfig>>>(
    (updater) =>
      setState((prev) => ({
        ...prev,
        cvConfig: typeof updater === 'function' ? updater(prev.cvConfig) : updater,
      })),
    [setState],
  );

  const setCvScanRateOverrides = useCallback<
    React.Dispatch<React.SetStateAction<CvScanRateOverrideMap>>
  >(
    (updater) =>
      setState((prev) => ({
        ...prev,
        cvScanRateOverrides:
          typeof updater === 'function' ? updater(prev.cvScanRateOverrides) : updater,
      })),
    [setState],
  );

  const handleExportCombinedWorkbook = async () => {
    const startedEpoch = projectEpochRef.current;
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch;
    const sheets: XlsxSheet[] = [];

    const activeCycling =
      state.cyclingDatasets.find((d) => d.datasetId === state.selectedCyclingId) ??
      state.cyclingDatasets[0] ??
      null;
    if (activeCycling) {
      const savedCfg = state.cyclingSettingsById[activeCycling.datasetId];
      const cfg =
        savedCfg && savedCfg.contentSignature === activeCycling.contentSignature
          ? savedCfg.config
          : undefined;
      const cycResult = analyzeCyclingDataset(activeCycling, cfg);
      sheets.push(...buildCyclingWorkbookSheets(activeCycling, cycResult));
    }

    if (state.cvCurves.length > 0) {
      const cvResult = evaluateCvSuite(state.cvCurves, state.cvConfig, state.cvScanRateOverrides);
      sheets.push(...buildCvWorkbookSheets(cvResult, state.cvConfig));
    }

    if (sheets.length === 0) {
      onNotify('当前尚无循环充放电或 CV 曲线可导出', 'warn');
      return;
    }

    try {
      setExportingBundle(true);
      const { createXlsxWorkbook } = await import('../platform/xlsx');
      if (!canContinue()) return;
      const blob = await createXlsxWorkbook(sheets);
      if (!canContinue()) return;
      const saved = await saveBlobWithNativeDialog(
        'electrochem_cycling_cv_suite.xlsx',
        blob,
        'Excel Workbook',
        undefined,
        undefined,
        canContinue,
      );
      if (!canContinue()) return;
      if (saved) onNotify(`已导出循环与伏安综合工作簿: ${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) onNotify(`综合工作簿导出失败: ${String(err)}`, 'err');
    } finally {
      if (mountedRef.current) setExportingBundle(false);
    }
  };

  const anyData = hasAnyKineticsData(state);

  return (
    <div
      className="ecm-workbench ecm-kinetics-workbench"
      style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 16,
          padding: '12px 20px',
          borderBottom: '1px solid var(--ecm-border)',
          background: 'var(--ecm-surface)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span
            aria-hidden="true"
            style={{
              width: 24,
              height: 24,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--ecm-accent-strong)',
            }}
          >
            <FlaskConical size={18} strokeWidth={1.5} />
          </span>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.3 }}>
            循环充放电与伏安动力学工作台
          </h1>
          <span
            style={{
              fontSize: 14,
              color: 'var(--ecm-muted)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            循环/倍率 {state.cyclingDatasets.length} 组 · CV {state.cvCurves.length} 条
          </span>

          <div
            ref={tabBarRef}
            className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill"
            role="tablist"
            aria-label="循环与伏安子工作台切换"
          >
            <SlidingIndicator metrics={tabIndicator} />
            {SUB_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                data-tab-key={tab.key}
                aria-selected={state.activeSubTab === tab.key}
                className={state.activeSubTab === tab.key ? 'is-active' : ''}
                onClick={() => setState((prev) => ({ ...prev, activeSubTab: tab.key }))}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="ecm-btn"
            disabled={!anyData || exportingBundle}
            onClick={() => void handleExportCombinedWorkbook()}
            title="将当前选中循环数据集与多扫速 CV 分析合并导出为单一 Excel 工作簿"
          >
            <span
              aria-hidden="true"
              style={{
                width: 24,
                height: 24,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Download size={18} strokeWidth={1.5} />
            </span>
            <span>{exportingBundle ? '生成中…' : '导出综合工作簿 (.xlsx)'}</span>
          </button>
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {state.activeSubTab === 'cycling' ? (
          <CyclingTab
            datasets={state.cyclingDatasets}
            setDatasets={setCyclingDatasets}
            settingsByDatasetId={state.cyclingSettingsById}
            setSettingsByDatasetId={setCyclingSettingsById}
            selectedDatasetId={state.selectedCyclingId}
            setSelectedDatasetId={setSelectedCyclingId}
            projectEpoch={projectEpoch}
            onNotify={onNotify}
          />
        ) : (
          <CvTab
            curves={state.cvCurves}
            setCurves={setCvCurves}
            config={state.cvConfig}
            setConfig={setCvConfig}
            scanRateOverrides={state.cvScanRateOverrides}
            setScanRateOverrides={setCvScanRateOverrides}
            projectEpoch={projectEpoch}
            onNotify={onNotify}
          />
        )}
      </div>
    </div>
  );
}

export default KineticsWorkbench;
