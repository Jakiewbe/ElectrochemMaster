import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BatteryCharging,
  Download,
  FilePlus2,
  FolderOpen,
  PanelLeftClose,
  PanelLeftOpen,
  Trash2,
} from 'lucide-react';
import type { NotifyOptions } from '../app/workbenchTypes';
import {
  ConfirmActionButton,
  SlidingIndicator,
  useSlidingIndicator,
} from '../components/ui/motionPrimitives';
import { arrayMinMax } from '../eis/arrayBounds';
import {
  exportCcCurves,
  isTauriRuntime,
  loadCcFromFiles,
  pickAndLoadCcFiles,
  pickAndLoadCcFolder,
} from '../eis/bridge';
import type { CCCurve } from '../eis/types';
import { isUnifiedProjectFileName } from '../eis/unifiedProject';
import { CcCurveChart, type TimeUnit } from '../components/cc/CcPlot';

export interface CcWorkbenchProps {
  curves: CCCurve[];
  setCurves: React.Dispatch<React.SetStateAction<CCCurve[]>>;
  currentMaInput?: string;
  setCurrentMaInput?: React.Dispatch<React.SetStateAction<string>>;
  activeMassMgInput?: string;
  setActiveMassMgInput?: React.Dispatch<React.SetStateAction<string>>;
  projectEpoch?: number;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

function curveKey(c: CCCurve): string {
  return `${c.sample_id}__${c.mode}`;
}

export function reconcileCcVisibleKeys(
  prevVisible: ReadonlySet<string>,
  nextKeys: readonly string[],
  knownKeys: ReadonlySet<string>,
): Set<string> {
  const nextSet = new Set(nextKeys);
  const reconciled = new Set<string>();
  for (const k of prevVisible) {
    if (nextSet.has(k)) reconciled.add(k);
  }
  for (const k of nextKeys) {
    if (!knownKeys.has(k)) reconciled.add(k);
  }
  return reconciled;
}

export function CcWorkbench({
  curves,
  setCurves,
  currentMaInput: externalCurrentMaInput,
  setCurrentMaInput: externalSetCurrentMaInput,
  activeMassMgInput: externalActiveMassMgInput,
  setActiveMassMgInput: externalSetActiveMassMgInput,
  projectEpoch = 0,
  onNotify,
}: CcWorkbenchProps) {
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const knownCurveKeysRef = useRef<Set<string>>(new Set());
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(new Set());
  const [timeUnit, setTimeUnit] = useState<TimeUnit>('min');
  const [plotMode, setPlotMode] = useState<'curve' | 'dqdv'>('curve');
  const [internalCurrentMaInput, setInternalCurrentMaInput] = useState('');
  const [internalActiveMassMgInput, setInternalActiveMassMgInput] = useState('');
  const currentMaInput = externalCurrentMaInput ?? internalCurrentMaInput;
  const setCurrentMaInput = externalSetCurrentMaInput ?? setInternalCurrentMaInput;
  const activeMassMgInput = externalActiveMassMgInput ?? internalActiveMassMgInput;
  const setActiveMassMgInput = externalSetActiveMassMgInput ?? setInternalActiveMassMgInput;
  const [exportFmt, setExportFmt] = useState<'xlsx' | 'csv' | 'txt'>('xlsx');
  const [activeTable, setActiveTable] = useState<'segments' | 'points'>('segments');
  const [busy, setBusy] = useState(false);
  const [dragOverFiles, setDragOverFiles] = useState(false);
  const [isQueueCollapsed, setIsQueueCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem('ecm.ccQueueCollapsed.v1') === '1';
    } catch {
      return false;
    }
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const plotModeTabRef = useRef<HTMLDivElement | null>(null);
  const timeUnitTabRef = useRef<HTMLDivElement | null>(null);
  const tableTabRef = useRef<HTMLDivElement | null>(null);

  const plotModeIndicator = useSlidingIndicator(
    plotModeTabRef,
    curves.length > 0 ? plotMode : null,
    [curves.length],
  );
  const timeUnitIndicator = useSlidingIndicator(
    timeUnitTabRef,
    curves.length > 0 && plotMode === 'curve' ? timeUnit : null,
    [curves.length, plotMode],
  );
  const tableTabIndicator = useSlidingIndicator(
    tableTabRef,
    curves.length > 0 ? activeTable : null,
    [curves.length],
  );

  useEffect(() => {
    try {
      window.localStorage?.setItem('ecm.ccQueueCollapsed.v1', isQueueCollapsed ? '1' : '0');
    } catch {
      // Ignore storage write error
    }
  }, [isQueueCollapsed]);

  useEffect(() => {
    knownCurveKeysRef.current = new Set();
  }, [projectEpoch]);

  useEffect(() => {
    const currentKeys = curves.map(curveKey);
    const prevKnown = new Set(knownCurveKeysRef.current);
    knownCurveKeysRef.current = new Set(currentKeys);
    setVisibleKeys((prev) => reconcileCcVisibleKeys(prev, currentKeys, prevKnown));
  }, [curves]);

  const currentMa = useMemo(() => {
    const trimmed = currentMaInput.trim();
    if (!trimmed) return 0;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }, [currentMaInput]);

  const activeMassMg = useMemo(() => {
    const trimmed = activeMassMgInput.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }, [activeMassMgInput]);

  useEffect(() => {
    if (currentMa <= 0) {
      if (plotMode === 'dqdv') setPlotMode('curve');
      if (timeUnit === 'mAh' || timeUnit === 'mAh_g') setTimeUnit('min');
    } else if (activeMassMg === null && timeUnit === 'mAh_g') {
      setTimeUnit('mAh');
    }
  }, [currentMa, activeMassMg, plotMode, timeUnit]);

  const handleSelectFolder = async () => {
    const startedEpoch = projectEpochRef.current;
    try {
      setBusy(true);
      const loaded = await pickAndLoadCcFolder();
      if (projectEpochRef.current !== startedEpoch) return;
      if (loaded && loaded.length > 0) {
        setCurves(loaded);
        onNotify(`成功合并 ${loaded.length} 条恒流充放电曲线`, 'ok');
      }
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`加载 CC 目录失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePickFiles = async () => {
    if (!isTauriRuntime()) {
      fileInputRef.current?.click();
      return;
    }
    const startedEpoch = projectEpochRef.current;
    try {
      setBusy(true);
      const loaded = await pickAndLoadCcFiles();
      if (projectEpochRef.current !== startedEpoch) return;
      if (loaded && loaded.length > 0) {
        setCurves(loaded);
        onNotify(`成功从所选分段拼接 ${loaded.length} 条 CC 曲线`, 'ok');
      }
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`解析 CC 文件失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusy(false);
    }
  };

  const importCcFiles = async (files: File[]) => {
    const binFiles = files.filter((f) => /\.bin$/i.test(f.name));
    if (binFiles.length === 0) {
      if (files.length > 0) {
        onNotify('仅支持导入辰华 .bin 恒流充放电分段文件', 'warn');
      }
      return;
    }
    const startedEpoch = projectEpochRef.current;
    try {
      setBusy(true);
      const payloads = await Promise.all(
        binFiles.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
      );
      if (projectEpochRef.current !== startedEpoch) return;
      const loaded = await loadCcFromFiles(payloads);
      if (projectEpochRef.current !== startedEpoch) return;
      setCurves(loaded);
      onNotify(`已从 ${binFiles.length} 个文件拼接生成 ${loaded.length} 条 CC 曲线`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`解析 CC 文件失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleBrowserFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    await importCcFiles(files);
  };

  const handleDropFiles = async (ev: React.DragEvent<HTMLDivElement>) => {
    const files = Array.from(ev.dataTransfer.files ?? []);
    if (
      files.some(
        (f) =>
          isUnifiedProjectFileName(f.name) ||
          /\.(pulselab|ecmaster|gittdcr|json|ndax|cex|txt|csv)$/i.test(f.name),
      )
    ) {
      setDragOverFiles(false);
      return;
    }
    ev.preventDefault();
    setDragOverFiles(false);
    await importCcFiles(files);
  };

  const handleExport = async () => {
    const selectedCurves = curves.filter((c) => visibleKeys.has(curveKey(c)));
    if (selectedCurves.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    try {
      setBusy(true);
      const out = await exportCcCurves(
        selectedCurves,
        exportFmt,
        'chi_cc_merged',
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (out) onNotify(`已导出 CC 曲线与分段汇总: ${out}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`导出失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusy(false);
    }
  };

  const activeCurves = useMemo(
    () => curves.filter((c) => visibleKeys.has(curveKey(c))),
    [curves, visibleKeys],
  );

  const ccSummary = useMemo(() => {
    const totalSegments = activeCurves.reduce((sum, c) => sum + c.segments.length, 0);
    let vMin = Infinity;
    let vMax = -Infinity;
    let totalSec = 0;
    for (const c of activeCurves) {
      if (c.voltage_v.length > 0) {
        const [lo, hi] = arrayMinMax(c.voltage_v, Infinity, -Infinity);
        if (Number.isFinite(lo) && lo < vMin) vMin = lo;
        if (Number.isFinite(hi) && hi > vMax) vMax = hi;
      }
      const lastT = c.total_time_s[c.total_time_s.length - 1];
      if (Number.isFinite(lastT) && lastT > 0) {
        totalSec += lastT;
      }
    }
    const voltageWindow =
      Number.isFinite(vMin) && Number.isFinite(vMax)
        ? `${vMin.toFixed(3)} ~ ${vMax.toFixed(3)} V`
        : '—';
    const capacityLabel =
      activeCurves.length > 0 && currentMa > 0
        ? `${((totalSec * currentMa) / 3600).toFixed(3)} mAh`
        : '—';
    return {
      selectedCount: activeCurves.length,
      totalSegments,
      voltageWindow,
      capacityLabel,
    };
  }, [activeCurves, currentMa]);

  return (
    <div
      className={`ecm-cc-studio ${dragOverFiles ? 'is-drop-target' : ''} ${
        isQueueCollapsed ? 'is-queue-collapsed' : ''
      }`}
      onDragOver={(ev) => {
        ev.preventDefault();
        if (!dragOverFiles) setDragOverFiles(true);
      }}
      onDragLeave={(ev) => {
        if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
          setDragOverFiles(false);
        }
      }}
      onDrop={handleDropFiles}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".bin"
        style={{ display: 'none' }}
        onChange={handleBrowserFiles}
      />

      <aside className="ecm-pane ecm-queue-pane">
        <div className="ecm-pane__header">
          {!isQueueCollapsed && (
            <div>
              <h2>CC 分段拼接</h2>
              <p>
                {curves.length > 0
                  ? `${curves.length} 条曲线 · 支持拖放 .bin 导入`
                  : '支持辰华 CP 与 ISTEP `.bin` 拖放导入'}
              </p>
            </div>
          )}
          <button
            type="button"
            className="ecm-icon-btn"
            onClick={() => setIsQueueCollapsed((v) => !v)}
            title={isQueueCollapsed ? '展开 CC 队列' : '折叠 CC 队列（释放画布空间）'}
            aria-label={isQueueCollapsed ? '展开 CC 队列' : '折叠 CC 队列'}
            aria-expanded={!isQueueCollapsed}
          >
            {isQueueCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>
        </div>

        {isQueueCollapsed && (
          <div className="ecm-queue-collapsed-strip" title={`当前队列共 ${curves.length} 条 CC 曲线`}>
            <span className="ecm-queue-collapsed-count">{curves.length} 条曲线</span>
            <button
              type="button"
              className="ecm-icon-btn"
              onClick={handlePickFiles}
              disabled={busy}
              title="导入 CC 分段文件"
              aria-label="导入 CC 分段文件"
            >
              <FilePlus2 size={14} />
            </button>
          </div>
        )}

        <div className="ecm-queue-actions">
          {isTauriRuntime() && (
            <button
              type="button"
              className="ecm-btn ecm-btn--primary"
              onClick={handleSelectFolder}
              disabled={busy}
            >
              <FolderOpen size={15} />
              选择 CC 目录
            </button>
          )}
          <button
            type="button"
            className="ecm-btn"
            onClick={handlePickFiles}
            disabled={busy}
          >
            <FilePlus2 size={15} />
            导入分段文件
          </button>
        </div>

        <div className="ecm-queue-list">
          {curves.length === 0 ? (
            <div className="ecm-empty-box">
              <BatteryCharging size={22} />
              <p>
                自动识别形如 `L_S01_CC_4p00V.bin` (CP) 或 `CFx_S01_CC_T20M.bin` (ISTEP) 的分段记录并按样品合并。
              </p>
            </div>
          ) : (
            curves.map((c) => {
              const k = curveKey(c);
              const checked = visibleKeys.has(k);
              const v0 = c.voltage_v[0];
              const vEnd = c.voltage_v[c.voltage_v.length - 1];
              const totalSec = c.total_time_s[c.total_time_s.length - 1] ?? 0;
              const durMin = (totalSec / 60).toFixed(1);
              const capMah = ((totalSec * currentMa) / 3600).toFixed(3);
              return (
                <label key={k} className={`ecm-cc-card ${checked ? 'is-selected' : ''}`}>
                  <div className="ecm-queue-item__top">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setVisibleKeys((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(k);
                          else next.delete(k);
                          return next;
                        });
                      }}
                    />
                    <strong>样品 {c.sample_id}</strong>
                    <span className={`ecm-mini-pill is-${c.mode === 'charge' ? 'ok' : 'warn'}`}>
                      {c.mode === 'charge' ? '恒流充电' : '恒流放电'}
                    </span>
                  </div>
                  <div className="ecm-queue-item__meta">
                    <span>{c.segments.length} 段</span>
                    <span>
                      {v0?.toFixed(2)}V → {vEnd?.toFixed(2)}V
                    </span>
                    <span>{durMin} min</span>
                    {currentMa > 0 && <span>{capMah} mAh</span>}
                  </div>
                </label>
              );
            })
          )}
        </div>

        {curves.length > 0 && (
          <div className="ecm-queue-footer">
            <ConfirmActionButton
              label="清空 CC 记录"
              confirmLabel={`确认清空 ${curves.length} 条曲线？`}
              onConfirm={() => {
                const clearedEpoch = projectEpochRef.current;
                const snapCurves = [...curves];
                const snapVisible = new Set(visibleKeys);
                setCurves([]);
                setVisibleKeys(new Set());
                onNotify(`已清空 ${snapCurves.length} 条恒流充放电曲线`, 'info', {
                  actionLabel: '撤销清空',
                  durationMs: 6500,
                  onAction: () => {
                    if (projectEpochRef.current !== clearedEpoch) return;
                    for (const c of snapCurves) {
                      knownCurveKeysRef.current.add(curveKey(c));
                    }
                    setCurves((cur) => {
                      const seen = new Set(cur.map(curveKey));
                      return [...cur, ...snapCurves.filter((c) => !seen.has(curveKey(c)))];
                    });
                    setVisibleKeys((cur) => new Set([...cur, ...snapVisible]));
                  },
                });
              }}
              icon={<Trash2 size={14} />}
            />
          </div>
        )}
      </aside>

      <section className="ecm-canvas-pane">
        {curves.length > 0 && (
          <div className="ecm-spectrum-bar" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div className="ecm-row-gap" style={{ flexWrap: 'wrap' }}>
              <div
                ref={plotModeTabRef}
                className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill"
              >
                <SlidingIndicator metrics={plotModeIndicator} />
                <button
                  type="button"
                  data-tab-key="curve"
                  className={plotMode === 'curve' ? 'is-active' : ''}
                  onClick={() => setPlotMode('curve')}
                >
                  充放电曲线 E(X)
                </button>
                <button
                  type="button"
                  data-tab-key="dqdv"
                  className={plotMode === 'dqdv' ? 'is-active' : ''}
                  disabled={currentMa <= 0}
                  title={currentMa <= 0 ? '请先在右侧输入正值恒流电流 I(mA) 后计算微分容量' : '按实测恒流 I 微分计算 dQ/dV'}
                  onClick={() => setPlotMode('dqdv')}
                >
                  微分容量 dQ/dV
                </button>
              </div>

              {plotMode === 'curve' && (
                <div
                  ref={timeUnitTabRef}
                  className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill"
                >
                  <SlidingIndicator metrics={timeUnitIndicator} />
                  {(
                    [
                      ['s', '秒 (s)'],
                      ['min', '分 (min)'],
                      ['h', '时 (h)'],
                      ['mAh', '容量 (mAh)'],
                      ['mAh_g', '比容量 (mAh/g)'],
                    ] as Array<[TimeUnit, string]>
                  ).map(([u, label]) => {
                    const unitDisabled =
                      (u === 'mAh' && currentMa <= 0) ||
                      (u === 'mAh_g' && (currentMa <= 0 || activeMassMg === null));
                    const unitTitle =
                      u === 'mAh' && currentMa <= 0
                        ? '请先输入恒流电流 I(mA) > 0'
                        : u === 'mAh_g' && (currentMa <= 0 || activeMassMg === null)
                          ? '需先输入 I(mA) 与活性质量 (mg) 正值'
                          : undefined;
                    return (
                      <button
                        key={u}
                        type="button"
                        data-tab-key={u}
                        disabled={unitDisabled}
                        title={unitTitle}
                        className={timeUnit === u ? 'is-active' : ''}
                        onClick={() => setTimeUnit(u)}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}

              <label className="ecm-row-gap" style={{ fontSize: 12 }}>
                <span>I(mA)</span>
                <input
                  type="text"
                  className="ecm-inline-input"
                  style={{ width: 62 }}
                  placeholder="需填"
                  value={currentMaInput}
                  onChange={(e) => setCurrentMaInput(e.target.value)}
                  title="恒流幅值 |I| (mA)，填入正值后启用容量 (mAh) 与微分容量 dQ/dV 换算"
                />
              </label>
              <label className="ecm-row-gap" style={{ fontSize: 12 }}>
                <span>活性质量(mg)</span>
                <input
                  type="text"
                  className="ecm-inline-input"
                  style={{ width: 62 }}
                  placeholder="选填"
                  value={activeMassMgInput}
                  onChange={(e) => setActiveMassMgInput(e.target.value)}
                  title="活性物质质量 m (mg)，填写正值后启用比容量 mAh/g 与比微分容量 dq/dV"
                />
              </label>
            </div>

            <div className="ecm-row-gap">
              <select
                className="ecm-select ecm-select--compact"
                value={exportFmt}
                onChange={(e) => setExportFmt(e.target.value as 'xlsx' | 'csv' | 'txt')}
              >
                <option value="xlsx">Excel 双表 (.xlsx)</option>
                <option value="csv">CSV (.csv)</option>
                <option value="txt">TXT (.txt)</option>
              </select>
              <button
                type="button"
                className="ecm-btn ecm-btn--primary"
                disabled={activeCurves.length === 0 || busy}
                onClick={handleExport}
              >
                <Download size={15} />
                导出拼接数据
              </button>
            </div>
          </div>
        )}

        {curves.length === 0 ? (
          <div className="ecm-canvas-empty">
            <BatteryCharging size={36} />
            <h3>合并分散保存的辰华恒流充放电分段文件</h3>
            <p>
              针对原位 EIS 或分段电位采样测试中产生的多个 `CP` / `ISTEP` `.bin` 文件，自动过滤同目录下的阻抗与静置文件，按样品编号与充放电方向串联生成连续时间/比容量-电压与微分容量 `dQ/dV` 曲线。
            </p>
            <div className="ecm-row-gap">
              {isTauriRuntime() && (
                <button type="button" className="ecm-btn ecm-btn--primary" onClick={handleSelectFolder}>
                  <FolderOpen size={15} />
                  选择包含 CC 记录的文件夹
                </button>
              )}
              <button
                type="button"
                className="ecm-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                <FilePlus2 size={15} />
                直接选择 `.bin` 分段文件
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="ecm-cc-kpi-bar">
              <div className="ecm-cc-summary-pill">
                <span>已勾选曲线</span>
                <strong>
                  {ccSummary.selectedCount} / {curves.length} 条
                </strong>
              </div>
              <div className="ecm-cc-summary-pill">
                <span>总分段数</span>
                <strong>{ccSummary.totalSegments} 段</strong>
              </div>
              <div className="ecm-cc-summary-pill">
                <span>总体电压窗口</span>
                <strong>{ccSummary.voltageWindow}</strong>
              </div>
              <div className="ecm-cc-summary-pill">
                <span>{currentMa > 0 ? `折算总容量 (I = ${currentMa.toFixed(2)} mA)` : '折算总容量 (待填 I)'}</span>
                <strong>{ccSummary.capacityLabel}</strong>
              </div>
            </div>

            <CcCurveChart
              curves={curves}
              visibleKeys={visibleKeys}
              timeUnit={timeUnit}
              currentMa={currentMa}
              activeMassMg={activeMassMg}
              plotMode={plotMode}
            />

            <div className="ecm-chart-card">
              <div className="ecm-chart-card__head">
                <div
                  ref={tableTabRef}
                  className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill"
                >
                  <SlidingIndicator metrics={tableTabIndicator} />
                  <button
                    type="button"
                    data-tab-key="segments"
                    className={activeTable === 'segments' ? 'is-active' : ''}
                    onClick={() => setActiveTable('segments')}
                  >
                    分段汇总明细
                  </button>
                  <button
                    type="button"
                    data-tab-key="points"
                    className={activeTable === 'points' ? 'is-active' : ''}
                    onClick={() => setActiveTable('points')}
                  >
                    连续采样点预览 (前 300 点)
                  </button>
                </div>
              </div>

              <div className="ecm-table-scroll">
                {activeTable === 'segments' ? (
                  <table className="ecm-data-table">
                    <thead>
                      <tr>
                        <th>样品</th>
                        <th>方向</th>
                        <th className="is-num">段序</th>
                        <th>来源文件</th>
                        <th className="is-num">目标电压 / V</th>
                        <th className="is-num">起始电压 / V</th>
                        <th className="is-num">终止电压 / V</th>
                        <th className="is-num">点数</th>
                        <th className="is-num">时长 / s</th>
                        <th className="is-num">段容量 / mAh</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeCurves.flatMap((c) =>
                        c.segments.map((seg, i) => {
                          const durSec = Math.max(0, (seg.voltage_v.length - 1) * seg.sample_interval_s);
                          return (
                            <tr key={`${c.sample_id}-${c.mode}-${i}`}>
                              <td>{c.sample_id}</td>
                              <td>{c.mode === 'charge' ? '充电' : '放电'}</td>
                              <td className="is-num">{i + 1}</td>
                              <td>{seg.source_name}</td>
                              <td className="is-num">
                                {seg.target_voltage_v !== null ? seg.target_voltage_v.toFixed(2) : '—'}
                              </td>
                              <td className="is-num">{seg.voltage_v[0]?.toFixed(4)}</td>
                              <td className="is-num">{seg.voltage_v[seg.voltage_v.length - 1]?.toFixed(4)}</td>
                              <td className="is-num">{seg.voltage_v.length}</td>
                              <td className="is-num">{durSec.toFixed(1)}</td>
                              <td className="is-num">
                                {currentMa > 0 ? ((durSec * currentMa) / 3600).toFixed(4) : '—'}
                              </td>
                            </tr>
                          );
                        }),
                      )}
                    </tbody>
                  </table>
                ) : (
                  <table className="ecm-data-table">
                    <thead>
                      <tr>
                        <th>样品</th>
                        <th>方向</th>
                        <th className="is-num">累计时间 / s</th>
                        <th className="is-num">累计容量 / mAh</th>
                        <th className="is-num">比容量 / mAh·g⁻¹</th>
                        <th className="is-num">电压 / V</th>
                        <th className="is-num">分段号</th>
                        <th>来源文件</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeCurves
                        .flatMap((c) =>
                          c.voltage_v.slice(0, 300).map((v, i) => ({
                            sample: c.sample_id,
                            mode: c.mode,
                            tt: c.total_time_s[i],
                            v,
                            seg: c.segment_index[i],
                            src: c.source_file[i],
                          })),
                        )
                        .slice(0, 300)
                        .map((row, idx) => {
                          const qMah = currentMa > 0 ? (row.tt * currentMa) / 3600 : null;
                          const qSpec =
                            qMah !== null && activeMassMg
                              ? (qMah / (activeMassMg / 1000)).toFixed(2)
                              : '—';
                          return (
                            <tr key={idx}>
                              <td>{row.sample}</td>
                              <td>{row.mode === 'charge' ? '充电' : '放电'}</td>
                              <td className="is-num">{row.tt.toFixed(1)}</td>
                              <td className="is-num">{qMah !== null ? qMah.toFixed(4) : '—'}</td>
                              <td className="is-num">{qSpec}</td>
                              <td className="is-num">{row.v.toFixed(4)}</td>
                              <td className="is-num">{row.seg}</td>
                              <td>{row.src}</td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

export default CcWorkbench;
