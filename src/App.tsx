import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { MainModule, NotifyOptions } from './app/workbenchTypes';
import {
  STORAGE_KEYS,
  readStorageBool,
  readStorageString,
  writeStorageBool,
  writeStorageString,
} from './platform/storage';
import { subscribeWebviewDragDrop } from './platform/tauriRuntime';
import {
  AppToastBanner,
  GlobalDropOverlay,
  WorkspaceSkeleton,
  type ToastNotice,
} from './shell/AppOverlays';
import { NavigationRail } from './shell/NavigationRail';
import { useWorkbenchSession } from './shell/useWorkbenchSession';
import {
  PLOT_SURFACE_PINNED_STORAGE_KEY,
  PLOT_SURFACE_STORAGE_KEY,
  THEME_MODE_STORAGE_KEY,
  getSystemPrefersLight,
  loadSavedPlotSurface,
  loadSavedPlotSurfacePinned,
  loadSavedThemeMode,
  resolveThemeMode,
  type PlotSurfaceMode,
  type ThemeMode,
} from './theme';

const EisWorkbench = lazy(() => import('./workspaces/EisWorkbench'));
const PulseWorkbench = lazy(() => import('./workspaces/PulseWorkbench'));
const CcWorkbench = lazy(() => import('./workspaces/CcWorkbench'));
const CrossModalWorkbench = lazy(() => import('./workspaces/CrossModalWorkbench'));

const LAST_MODULE_STORAGE_KEY = STORAGE_KEYS.lastModule;
const RAIL_COLLAPSED_STORAGE_KEY = STORAGE_KEYS.railCollapsed;
const VALID_MODULES: ReadonlySet<MainModule> = new Set(['eis', 'pulse', 'cc', 'cross']);

function loadSavedLastModule(): MainModule {
  const raw = readStorageString(LAST_MODULE_STORAGE_KEY) as MainModule | null;
  if (raw && VALID_MODULES.has(raw)) return raw;
  return 'eis';
}

function loadSavedRailCollapsed(): boolean {
  return readStorageBool(RAIL_COLLAPSED_STORAGE_KEY, false);
}

export default function App() {
  const [activeModule, setActiveModule] = useState<MainModule>(() => loadSavedLastModule());
  const [mountedModules, setMountedModules] = useState<Set<MainModule>>(
    () => new Set([loadSavedLastModule()]),
  );
  const [isRailCollapsed, setIsRailCollapsed] = useState<boolean>(() => loadSavedRailCollapsed());
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadSavedThemeMode());
  const [systemPrefersLight, setSystemPrefersLight] = useState<boolean>(() => getSystemPrefersLight());
  const resolvedTheme = resolveThemeMode(themeMode, systemPrefersLight);
  const [plotSurfacePinned, setPlotSurfacePinned] = useState<boolean>(() =>
    loadSavedPlotSurfacePinned(),
  );
  const [plotSurface, setPlotSurface] = useState<PlotSurfaceMode>(() =>
    loadSavedPlotSurface(resolveThemeMode(loadSavedThemeMode(), getSystemPrefersLight())),
  );
  const [isGlobalDragging, setIsGlobalDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const projectInputRef = useRef<HTMLInputElement | null>(null);

  const [toast, setToast] = useState<ToastNotice | null>(null);
  const toastIdRef = useRef(1);

  const notify = useCallback(
    (text: string, tone: ToastNotice['tone'] = 'info', options?: NotifyOptions) => {
      toastIdRef.current += 1;
      setToast({
        id: toastIdRef.current,
        text,
        tone,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction,
        durationMs: options?.durationMs,
      });
    },
    [],
  );

  const dismissToast = useCallback((id?: number) => {
    setToast((cur) => (id === undefined || cur?.id === id ? null : cur));
  }, []);

  const clearToast = useCallback(() => setToast(null), []);

  const ensureMounted = useCallback((modules: MainModule[]) => {
    setMountedModules((prev) => {
      if (modules.every((m) => prev.has(m))) return prev;
      return new Set([...prev, ...modules]);
    });
  }, []);

  const switchModule = useCallback((next: MainModule) => {
    setMountedModules((prev) => {
      if (prev.has(next)) return prev;
      const copy = new Set(prev);
      copy.add(next);
      return copy;
    });
    setActiveModule(next);
    writeStorageString(LAST_MODULE_STORAGE_KEY, next);
  }, []);

  const session = useWorkbenchSession({
    ensureMounted,
    switchModule,
    notify,
    clearToast,
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => setSystemPrefersLight(mq.matches);
    onChange();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  useEffect(() => {
    if (!plotSurfacePinned) {
      setPlotSurface(resolvedTheme === 'light' ? 'paper' : 'instrument');
    }
  }, [resolvedTheme, plotSurfacePinned]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = resolvedTheme;
      document.documentElement.dataset.plotSurface = plotSurface;
      document.documentElement.style.colorScheme = resolvedTheme;
    }
    writeStorageString(THEME_MODE_STORAGE_KEY, themeMode);
    writeStorageString(PLOT_SURFACE_STORAGE_KEY, plotSurface);
    writeStorageBool(PLOT_SURFACE_PINNED_STORAGE_KEY, plotSurfacePinned);
  }, [resolvedTheme, themeMode, plotSurface, plotSurfacePinned]);

  const toggleRailCollapsed = useCallback(() => {
    setIsRailCollapsed((prev) => {
      const next = !prev;
      writeStorageBool(RAIL_COLLAPSED_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const togglePlotSurface = useCallback(() => {
    setPlotSurfacePinned(true);
    setPlotSurface((prev) => (prev === 'instrument' ? 'paper' : 'instrument'));
  }, []);

  const cycleThemeMode = useCallback(() => {
    setThemeMode((prev) => (prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system'));
  }, []);

  const selectThemeMode = useCallback((mode: ThemeMode, unpinPlotSurface = false) => {
    setThemeMode(mode);
    if (unpinPlotSurface) setPlotSurfacePinned(false);
  }, []);

  const triggerOpenProject = useCallback(() => {
    projectInputRef.current?.click();
  }, []);

  // Global keyboard shortcuts (Ctrl+1..4 for modules, Ctrl+B for rail toggle, Ctrl+S to save project)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        void session.handleSaveUnifiedProject();
        return;
      }
      if (isEditable) return;

      if (e.key === '1') {
        e.preventDefault();
        switchModule('eis');
      } else if (e.key === '2') {
        e.preventDefault();
        switchModule('pulse');
      } else if (e.key === '3') {
        e.preventDefault();
        switchModule('cc');
      } else if (e.key === '4') {
        e.preventDefault();
        switchModule('cross');
      } else if (e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleRailCollapsed();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [switchModule, toggleRailCollapsed, session.handleSaveUnifiedProject]);

  // Native Tauri OS file drag-and-drop routing by file type
  useEffect(() => {
    return subscribeWebviewDragDrop((event) => {
      if (event.type === 'enter' || event.type === 'over') {
        setIsGlobalDragging(true);
      } else if (event.type === 'leave') {
        setIsGlobalDragging(false);
      } else if (event.type === 'drop') {
        setIsGlobalDragging(false);
        if (event.paths.length > 0) {
          void session.routeNativePaths(event.paths);
        }
      }
    });
  }, [session.routeNativePaths]);

  // Browser window file drag-and-drop overlay & fallback routing
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current += 1;
      setIsGlobalDragging(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setIsGlobalDragging(true);
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0 || e.relatedTarget === null) {
        dragDepthRef.current = 0;
        setIsGlobalDragging(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      dragDepthRef.current = 0;
      setIsGlobalDragging(false);
      if (e.defaultPrevented) return;
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        e.preventDefault();
        void session.routeDroppedFiles(files);
      }
    };

    const onWindowBlur = () => {
      dragDepthRef.current = 0;
      setIsGlobalDragging(false);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [session.routeDroppedFiles]);

  return (
    <div className={`ecm-app-shell ${isRailCollapsed ? 'is-rail-collapsed' : ''}`}>
      <a className="skip-link" href="#ecm-main-stage">
        跳到主工作区
      </a>

      <input
        ref={projectInputRef}
        type="file"
        accept=".ecproject,.pulselab,.ecmaster,.gittdcr,.json"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) void session.routeDroppedFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <NavigationRail
        activeModule={activeModule}
        isRailCollapsed={isRailCollapsed}
        themeMode={themeMode}
        plotSurface={plotSurface}
        plotSurfacePinned={plotSurfacePinned}
        eisCount={session.eisSpectra.length}
        pulseCount={session.pulseStats.total}
        ccCount={session.ccCurves.length}
        readyModalCount={session.readyModalCount}
        isSavingProject={session.isSavingProject}
        hasAnyWorkbenchData={session.hasAnyWorkbenchData}
        onSwitchModule={switchModule}
        onToggleRailCollapsed={toggleRailCollapsed}
        onSelectThemeMode={selectThemeMode}
        onCycleThemeMode={cycleThemeMode}
        onTogglePlotSurface={togglePlotSurface}
        onUnpinPlotSurface={() => setPlotSurfacePinned(false)}
        onOpenProject={triggerOpenProject}
        onSaveProject={() => void session.handleSaveUnifiedProject()}
      />

      <main className="ecm-stage" id="ecm-main-stage">
        <GlobalDropOverlay active={isGlobalDragging} />
        <AppToastBanner toast={toast} onDismiss={dismissToast} />

        {/* VIEW 1: EIS & DRT */}
        {mountedModules.has('eis') && (
          <div
            className={activeModule === 'eis' ? 'ecm-view-panel' : undefined}
            style={{ display: activeModule === 'eis' ? 'contents' : 'none' }}
          >
            <Suspense fallback={<WorkspaceSkeleton />}>
              <EisWorkbench
                spectra={session.eisSpectra}
                setSpectra={session.setEisSpectra}
                fitsByKey={session.eisFitsByKey}
                setFitsByKey={session.setEisFitsByKey}
                settingsByKey={session.eisSettingsByKey}
                setSettingsByKey={session.setEisSettingsByKey}
                dirtyByKey={session.eisDirtyByKey}
                setDirtyByKey={session.setEisDirtyByKey}
                batchConfig={session.eisBatchConfig}
                setBatchConfig={session.setEisBatchConfig}
                linKkByKey={session.eisLinKkByKey}
                setLinKkByKey={session.setEisLinKkByKey}
                voltageOverrides={session.voltageOverrides}
                setVoltageOverrides={session.setVoltageOverrides}
                projectEpoch={session.projectEpoch}
                externalAutoFitBatch={session.eisAutoFitBatch}
                onExternalAutoFitConsumed={() => session.setEisAutoFitBatch(null)}
                onLoadDemo={session.handleLoadDemo}
                onNotify={notify}
              />
            </Suspense>
          </div>
        )}

        {/* VIEW 2: PULSELAB GITT & DCR */}
        {mountedModules.has('pulse') && (
          <div
            className={activeModule === 'pulse' ? 'ecm-view-panel' : undefined}
            style={{ display: activeModule === 'pulse' ? 'contents' : 'none' }}
          >
            <Suspense fallback={<WorkspaceSkeleton />}>
              <PulseWorkbench
                projectEpoch={session.projectEpoch}
                externalPulseBatches={session.incomingPulseBatches}
                externalProjectHandoffs={session.incomingProjectHandoffs}
                onConsumePulseBatch={(id) =>
                  session.setIncomingPulseBatches((cur) => cur.filter((b) => b.id !== id))
                }
                onConsumeProjectHandoff={(id) =>
                  session.setIncomingProjectHandoffs((cur) => cur.filter((h) => h.id !== id))
                }
                onStatsChange={session.setPulseStats}
                onCrossModalChange={session.setPulsePayload}
                projectBridgeRef={session.pulseBridgeRef}
                onNotify={notify}
              />
            </Suspense>
          </div>
        )}

        {/* VIEW 3: CHI CC CURVES */}
        {mountedModules.has('cc') && (
          <div
            className={activeModule === 'cc' ? 'ecm-view-panel' : undefined}
            style={{ display: activeModule === 'cc' ? 'contents' : 'none' }}
          >
            <Suspense fallback={<WorkspaceSkeleton />}>
              <CcWorkbench
                curves={session.ccCurves}
                setCurves={session.setCcCurves}
                currentMaInput={session.ccCurrentMaInput}
                setCurrentMaInput={session.setCcCurrentMaInput}
                activeMassMgInput={session.ccActiveMassMgInput}
                setActiveMassMgInput={session.setCcActiveMassMgInput}
                projectEpoch={session.projectEpoch}
                onNotify={notify}
              />
            </Suspense>
          </div>
        )}

        {/* VIEW 4: CROSS-MODAL KINETIC CORRELATION */}
        {mountedModules.has('cross') && (
          <div
            className={activeModule === 'cross' ? 'ecm-view-panel' : undefined}
            style={{ display: activeModule === 'cross' ? 'contents' : 'none' }}
          >
            <Suspense fallback={<WorkspaceSkeleton />}>
              <CrossModalWorkbench
                eisSpectra={session.eisSpectra}
                eisFitsByKey={session.eisFitsByKey}
                eisDirtyByKey={session.eisDirtyByKey}
                ccCurves={session.ccCurves}
                pulsePayload={session.pulsePayload}
                voltageOverrides={session.voltageOverrides}
                setVoltageOverrides={session.setVoltageOverrides}
                tempOverrides={session.tempOverrides}
                setTempOverrides={session.setTempOverrides}
                projectEpoch={session.projectEpoch}
                onLoadDemo={session.handleLoadDemo}
                onJumpToModule={(m) => switchModule(m)}
                onNotify={notify}
              />
            </Suspense>
          </div>
        )}
      </main>
    </div>
  );
}
