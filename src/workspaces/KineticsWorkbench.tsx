import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FileSpreadsheet, FlaskConical } from 'lucide-react';
import type { NotifyOptions } from '../app/workbenchTypes';
import { SlidingIndicator, useSlidingIndicator } from '../components/ui/motionPrimitives';
import type { EisSpectrumSettings, FitOutcome, SpectrumData } from '../eis/types';
import { saveBlobWithNativeDialog } from '../platform/nativeFiles';
import {
  ORIGIN_STYLE_PRESET_OPTIONS,
  exportKineticsOriginOpju,
  parseOriginStylePreset,
  type OriginStylePreset,
} from '../platform/originBridge';
import { STORAGE_KEYS, readStorageString, writeStorageString } from '../platform/storage';
import { isTauriRuntime } from '../platform/tauriRuntime';
import type { XlsxSheet } from '../platform/xlsx';
import { analyzeCyclingDataset, type CyclingDataset } from '../science/cycling';
import type { CvParsedCurve, CvScanRateOverrideMap, CvSuiteConfig } from '../science/cv';
import { analyzePittDataset, type PittDataset } from '../science/pitt';
import type { CaTransientDataset } from '../science/transference';
import { CyclingTab, buildCyclingWorkbookSheets } from './kinetics/CyclingTab';
import { CvTab, buildCvWorkbookSheets, evaluateCvSuite } from './kinetics/CvTab';
import { PittTab, buildPittWorkbookSheets } from './kinetics/PittTab';
import {
  TransferenceTab,
  buildTransferenceWorkbookSheets,
  evaluateTransferenceDataset,
} from './kinetics/TransferenceTab';
import { buildCombinedKineticsOriginPayload } from './kinetics/kineticsOriginBuilder';
import {
  createEmptyKineticsState,
  hasAnyKineticsData,
  normalizeKineticsPersistedState,
  type CyclingDatasetSettings,
  type KineticsPersistedStateV1,
  type KineticsSubTab,
  type PittStateSettings,
  type TransferenceStateSettings,
} from './kinetics/kineticsState';

export { createEmptyKineticsState, hasAnyKineticsData, normalizeKineticsPersistedState };
export type { KineticsPersistedStateV1, KineticsSubTab };

export interface KineticsWorkbenchProps {
  state: KineticsPersistedStateV1;
  setState: React.Dispatch<React.SetStateAction<KineticsPersistedStateV1>>;
  eisSpectra?: readonly SpectrumData[];
  eisFitsByKey?: Record<string, FitOutcome>;
  eisSettingsByKey?: Record<string, EisSpectrumSettings>;
  eisDirtyByKey?: Record<string, boolean>;
  projectEpoch?: number;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

const SUB_TABS: ReadonlyArray<{
  key: KineticsSubTab;
  label: string;
  countOf: (s: KineticsPersistedStateV1) => number;
}> = [
  { key: 'cycling', label: '循环与倍率', countOf: (s) => s.cyclingDatasets.length },
  { key: 'cv', label: '多扫速 CV', countOf: (s) => s.cvCurves.length },
  { key: 'transference', label: '迁移数 t+', countOf: (s) => s.caDatasets.length },
  { key: 'pitt', label: '平面 PITT', countOf: (s) => s.pittDatasets.length },
];

export function KineticsWorkbench({
  state,
  setState,
  eisSpectra = [],
  eisFitsByKey = {},
  eisSettingsByKey = {},
  eisDirtyByKey = {},
  projectEpoch = 0,
  onNotify,
}: KineticsWorkbenchProps) {
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const tabIndicator = useSlidingIndicator(tabBarRef, state.activeSubTab, [
    state.cyclingDatasets.length,
    state.cvCurves.length,
    state.caDatasets.length,
    state.pittDatasets.length,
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
  const [exportingOrigin, setExportingOrigin] = useState(false);
  const [originPreset, setOriginPreset] = useState<OriginStylePreset>(() =>
    parseOriginStylePreset(readStorageString(STORAGE_KEYS.originStylePresetKinetics), 'acs_modern'),
  );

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

  const setCaDatasets = useCallback<React.Dispatch<React.SetStateAction<CaTransientDataset[]>>>(
    (updater) =>
      setState((prev) => ({
        ...prev,
        caDatasets: typeof updater === 'function' ? updater(prev.caDatasets) : updater,
      })),
    [setState],
  );

  const setCaSettingsById = useCallback<
    React.Dispatch<React.SetStateAction<Record<string, TransferenceStateSettings>>>
  >(
    (updater) =>
      setState((prev) => ({
        ...prev,
        caSettingsById: typeof updater === 'function' ? updater(prev.caSettingsById) : updater,
      })),
    [setState],
  );

  const setSelectedCaId = useCallback<React.Dispatch<React.SetStateAction<string | null>>>(
    (updater) =>
      setState((prev) => ({
        ...prev,
        selectedCaId: typeof updater === 'function' ? updater(prev.selectedCaId) : updater,
      })),
    [setState],
  );

  const setPittDatasets = useCallback<React.Dispatch<React.SetStateAction<PittDataset[]>>>(
    (updater) =>
      setState((prev) => ({
        ...prev,
        pittDatasets: typeof updater === 'function' ? updater(prev.pittDatasets) : updater,
      })),
    [setState],
  );

  const setPittSettingsById = useCallback<
    React.Dispatch<React.SetStateAction<Record<string, PittStateSettings>>>
  >(
    (updater) =>
      setState((prev) => ({
        ...prev,
        pittSettingsById:
          typeof updater === 'function' ? updater(prev.pittSettingsById) : updater,
      })),
    [setState],
  );

  const setSelectedPittId = useCallback<React.Dispatch<React.SetStateAction<string | null>>>(
    (updater) =>
      setState((prev) => ({
        ...prev,
        selectedPittId: typeof updater === 'function' ? updater(prev.selectedPittId) : updater,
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

    const activeCa =
      state.caDatasets.find((d) => d.datasetId === state.selectedCaId) ??
      state.caDatasets[0] ??
      null;
    if (activeCa) {
      const savedCa = state.caSettingsById[activeCa.datasetId];
      const caCfg =
        savedCa && savedCa.contentSignature === activeCa.contentSignature
          ? savedCa.config
          : undefined;
      const bvResult = evaluateTransferenceDataset({
        dataset: activeCa,
        config: caCfg,
        eisSpectra,
        eisFitsByKey,
        eisSettingsByKey,
        eisDirtyByKey,
      });
      sheets.push(...buildTransferenceWorkbookSheets(activeCa, bvResult));
    }

    const activePitt =
      state.pittDatasets.find((d) => d.datasetId === state.selectedPittId) ??
      state.pittDatasets[0] ??
      null;
    if (activePitt) {
      const savedPitt = state.pittSettingsById[activePitt.datasetId];
      const pittCfg =
        savedPitt && savedPitt.contentSignature === activePitt.contentSignature
          ? savedPitt.config
          : undefined;
      const pittResult = analyzePittDataset(activePitt, pittCfg);
      sheets.push(...buildPittWorkbookSheets(activePitt, pittResult));
    }

    if (sheets.length === 0) {
      onNotify('当前尚无循环充放电、CV、迁移数或 PITT 数据可导出', 'warn');
      return;
    }

    try {
      setExportingBundle(true);
      const { createXlsxWorkbook } = await import('../platform/xlsx');
      if (!canContinue()) return;
      const blob = await createXlsxWorkbook(sheets);
      if (!canContinue()) return;
      const saved = await saveBlobWithNativeDialog(
        'electrochem_kinetics_suite.xlsx',
        blob,
        'Excel Workbook',
        undefined,
        undefined,
        canContinue,
      );
      if (!canContinue()) return;
      if (saved) onNotify(`已导出电化学动力学综合工作簿: ${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) onNotify(`综合工作簿导出失败: ${String(err)}`, 'err');
    } finally {
      if (mountedRef.current) setExportingBundle(false);
    }
  };

  const handleExportCombinedOrigin = async () => {
    const startedEpoch = projectEpochRef.current;
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch;
    const payload = buildCombinedKineticsOriginPayload({
      state,
      stylePreset: originPreset,
      eisSpectra,
      eisFitsByKey,
      eisSettingsByKey,
      eisDirtyByKey,
    });
    if (!payload) {
      onNotify('当前尚无动力学数据可导出至 OriginPro', 'warn');
      return;
    }

    try {
      setExportingOrigin(true);
      const saved = await exportKineticsOriginOpju(
        payload,
        'ElectrochemMaster_Kinetics_Suite',
        canContinue,
      );
      if (!canContinue() || !saved) return;
      onNotify(`已导出动力学综合 OriginPro 工程: ${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) {
        onNotify(`Origin 导出失败: ${err instanceof Error ? err.message : String(err)}`, 'err');
      }
    } finally {
      if (mountedRef.current) setExportingOrigin(false);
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
          gap: 8,
          padding: '8px 16px',
          borderBottom: '1px solid var(--ecm-border)',
          background: 'var(--ecm-surface)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', minWidth: 0 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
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
            <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.3, whiteSpace: 'nowrap' }}>
              动力学分析
            </h1>
          </div>

          <div
            ref={tabBarRef}
            className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill"
            role="tablist"
            aria-label="电化学动力学子工作台切换"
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
                style={{ padding: '4px 8px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
                onClick={() => setState((prev) => ({ ...prev, activeSubTab: tab.key }))}
              >
                {`${tab.label} (${tab.countOf(state)})`}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select
            className="ecm-select ecm-select--compact"
            aria-label="Origin 出版样式预设"
            style={{ width: 'auto', minWidth: 148, padding: '4px 28px 4px 8px' }}
            value={originPreset}
            onChange={(e) => {
              const next = parseOriginStylePreset(e.target.value, 'acs_modern');
              setOriginPreset(next);
              writeStorageString(STORAGE_KEYS.originStylePresetKinetics, next);
            }}
          >
            {ORIGIN_STYLE_PRESET_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="ecm-btn"
            style={{ padding: '4px 8px', whiteSpace: 'nowrap' }}
            disabled={!anyData || !isTauriRuntime() || exportingOrigin}
            onClick={() => void handleExportCombinedOrigin()}
            title={
              isTauriRuntime()
                ? '合并导出当前选中的循环、多扫速 CV、迁移数 t+ 与平面 PITT 可编辑 OriginPro (.opju) 工程'
                : '桌面端应用中支持直接调用 OriginPro 导出 (.opju)'
            }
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
              <FileSpreadsheet size={18} strokeWidth={1.5} />
            </span>
            <span>{exportingOrigin ? '正在生成 .opju…' : '导出 Origin (.opju)'}</span>
          </button>

          <button
            type="button"
            className="ecm-btn"
            style={{ padding: '4px 8px', whiteSpace: 'nowrap' }}
            disabled={!anyData || exportingBundle}
            onClick={() => void handleExportCombinedWorkbook()}
            title="合并导出当前选中的循环与倍率、多扫速 CV、迁移数 t+ 与平面 PITT 分析结果至同一 Excel 工作簿"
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
            <span>{exportingBundle ? '生成中…' : '导出全套工作簿 (.xlsx)'}</span>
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
        ) : state.activeSubTab === 'cv' ? (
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
        ) : state.activeSubTab === 'transference' ? (
          <TransferenceTab
            datasets={state.caDatasets}
            setDatasets={setCaDatasets}
            settingsByDatasetId={state.caSettingsById}
            setSettingsByDatasetId={setCaSettingsById}
            selectedDatasetId={state.selectedCaId}
            setSelectedDatasetId={setSelectedCaId}
            eisSpectra={eisSpectra}
            eisFitsByKey={eisFitsByKey}
            eisSettingsByKey={eisSettingsByKey}
            eisDirtyByKey={eisDirtyByKey}
            projectEpoch={projectEpoch}
            onNotify={onNotify}
          />
        ) : (
          <PittTab
            datasets={state.pittDatasets}
            setDatasets={setPittDatasets}
            settingsByDatasetId={state.pittSettingsById}
            setSettingsByDatasetId={setPittSettingsById}
            selectedDatasetId={state.selectedPittId}
            setSelectedDatasetId={setSelectedPittId}
            projectEpoch={projectEpoch}
            onNotify={onNotify}
          />
        )}
      </div>
    </div>
  );
}

export default KineticsWorkbench;
