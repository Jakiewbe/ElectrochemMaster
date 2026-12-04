import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_VERSION } from '../app/buildInfo';
import type { MainModule, NotifyOptions } from '../app/workbenchTypes';
import { loadCcFromFiles, loadCcFromPaths, parseEisBytes, parseEisFilePath } from '../eis/bridge';
import { defaultBatchConfig, mergeUniqueSpectra, spectrumKey } from '../eis/spectrumState';
import type { CCCurve, EisBatchConfig, EisSpectrumSettings, FitOutcome, LinKkResult, SpectrumData } from '../eis/types';
import { isUnifiedProjectFileName, packUnifiedWorkbenchProject, unpackUnifiedWorkbenchProject } from '../eis/unifiedProject';
import { classifyNativePaths } from '../platform/fileClassification';
import { readNativeFileBytes, saveBlobWithNativeDialog } from '../platform/nativeFiles';
import { isTauriRuntime } from '../platform/tauriRuntime';
import type { PulseCrossModalPayload } from '../workspaces/CrossModalWorkbench';
import { DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE, type ConductivityArrheniusPanelState } from '../workspaces/crossModal/ConductivityArrheniusSection';
import type { EisDerivedState } from '../workspaces/eis/EisDerivedViews';
import { countKineticsItems, createEmptyKineticsState, hasAnyKineticsData, type KineticsPersistedStateV1, type KineticsSubTab } from '../workspaces/kinetics/kineticsState';
import type { PulseFileBatchHandoff, PulseProjectBridge, PulseProjectHandoff } from '../workspaces/PulseWorkbench';
import type { ToastNotice } from './AppOverlays';
import { buildUnifiedProjectStateSnapshot, captureDemoOverwriteSnapshot, decodeRestoredUnifiedSettings, executeOperandoDemoLoad, type DemoOverwriteSnapshot } from './sessionDemoHelper';
import { classifyAndStageDroppedFiles, createKineticsImportGate, deserializeKineticsStateFromArchive, formatKineticsImportSummary, hasGenuineEisTextHeader, hasImportedKineticsItems, isUnrecognizedHeaderless2Or3ColTabular, mayBatchTouchKinetics, mergeImportedKineticsState, runGatedKineticsParseAndCommit, serializeKineticsStateForArchive, shouldInterceptDropForKinetics } from './sessionKineticsHelper';

interface EcmSessionSnapshotV1 {
  kind: 'electrochemmaster_session_v1';
  savedAtIso: string;
  eisSpectra: SpectrumData[];
  eisFitsByKey: Record<string, FitOutcome>;
  ccCurves: CCCurve[];
}

export interface UseWorkbenchSessionArgs {
  activeModule?: MainModule;
  ensureMounted: (modules: MainModule[]) => void;
  switchModule: (next: MainModule) => void;
  notify: (text: string, tone?: ToastNotice['tone'], options?: NotifyOptions) => void;
  clearToast: () => void;
}

export function useWorkbenchSession({
  activeModule = 'eis',
  ensureMounted,
  switchModule,
  notify,
  clearToast,
}: UseWorkbenchSessionArgs) {
  const activeModuleRef = useRef<MainModule>(activeModule);
  activeModuleRef.current = activeModule;
  const [projectEpoch, setProjectEpoch] = useState(0);
  const projectEpochRef = useRef(0);
  const unifiedRestoreSeqRef = useRef(0);
  const demoSeqRef = useRef(0);
  const navOpSeqRef = useRef(0);
  const latestProjectSwitchSeqRef = useRef(0);
  const kineticsGateRef = useRef(createKineticsImportGate());

  const advanceProjectEpoch = useCallback(() => {
    const nextEpoch = projectEpochRef.current + 1;
    projectEpochRef.current = nextEpoch;
    demoSeqRef.current += 1;
    kineticsGateRef.current.invalidateAll();
    setProjectEpoch(nextEpoch);
    return nextEpoch;
  }, []);

  // Shared top-level state for EIS, CC & Cross-Modal Telemetry
  const [eisSpectra, setEisSpectra] = useState<SpectrumData[]>([]);
  const eisSpectraRef = useRef(eisSpectra);
  eisSpectraRef.current = eisSpectra;
  const [eisFitsByKey, setEisFitsByKey] = useState<Record<string, FitOutcome>>({});
  const eisFitsByKeyRef = useRef(eisFitsByKey);
  eisFitsByKeyRef.current = eisFitsByKey;
  const [eisSettingsByKey, setEisSettingsByKey] = useState<Record<string, EisSpectrumSettings>>({});
  const eisSettingsByKeyRef = useRef(eisSettingsByKey);
  eisSettingsByKeyRef.current = eisSettingsByKey;
  const [eisDirtyByKey, setEisDirtyByKey] = useState<Record<string, boolean>>({});
  const eisDirtyByKeyRef = useRef(eisDirtyByKey);
  eisDirtyByKeyRef.current = eisDirtyByKey;
  const [eisBatchConfig, setEisBatchConfig] = useState<EisBatchConfig>(() => defaultBatchConfig());
  const [eisLinKkByKey, setEisLinKkByKey] = useState<Record<string, LinKkResult>>({});
  const [eisAutoFitBatch, setEisAutoFitBatch] = useState<{ token: number; keys: string[] } | null>(null);
  const [ccCurves, setCcCurves] = useState<CCCurve[]>([]);
  const [ccCurrentMaInput, setCcCurrentMaInput] = useState('');
  const [ccActiveMassMgInput, setCcActiveMassMgInput] = useState('');
  const [voltageOverrides, setVoltageOverrides] = useState<Record<string, string>>({});
  const [tempOverrides, setTempOverrides] = useState<Record<string, string>>({});
  const [eisDerivedStateByKey, setEisDerivedStateByKey] = useState<Record<string, EisDerivedState>>({});
  const [conductivityState, setConductivityState] = useState<ConductivityArrheniusPanelState>(DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE);
  const [kineticsState, setKineticsState] = useState<KineticsPersistedStateV1>(createEmptyKineticsState);
  const kineticsStateRef = useRef(kineticsState);
  kineticsStateRef.current = kineticsState;
  const [pulseStats, setPulseStats] = useState({ total: 0, gitt: 0, dcr: 0 });
  const [pulsePayload, setPulsePayload] = useState<PulseCrossModalPayload>({ gittSeries: [], dcrRows: [] });

  // Tokenized, epoch-stamped external handoff queues into PulseWorkbench
  const handoffSeqRef = useRef(1);
  const [incomingPulseBatches, setIncomingPulseBatches] = useState<PulseFileBatchHandoff[]>([]);
  const [incomingProjectHandoffs, setIncomingProjectHandoffs] = useState<PulseProjectHandoff[]>([]);
  const pulseBridgeRef = useRef<PulseProjectBridge | null>(null);
  const [isSavingProject, setIsSavingProject] = useState(false);

  useEffect(() => {
    if (!isSavingProject) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isSavingProject]);

  const commitParsedEisSpectra = useCallback((parsed: SpectrumData[], summaryParts: string[]) => {
    const existingKeys = new Set(eisSpectraRef.current.map(spectrumKey));
    const mergedPreview = mergeUniqueSpectra(eisSpectraRef.current, parsed);
    const addedKeys = mergedPreview.next
      .map(spectrumKey)
      .filter((key) => !existingKeys.has(key));
    setEisSpectra((prev) => mergeUniqueSpectra(prev, parsed).next);
    if (addedKeys.length > 0) {
      const dropStaleKeys = <T,>(prev: Record<string, T>) => {
        const next = { ...prev };
        for (const key of addedKeys) delete next[key];
        return next;
      };
      setEisFitsByKey(dropStaleKeys);
      setEisDirtyByKey(dropStaleKeys);
      setEisLinKkByKey(dropStaleKeys);
      setEisDerivedStateByKey(dropStaleKeys);
    }
    if (isTauriRuntime()) {
      setEisAutoFitBatch({
        token: Date.now(),
        keys: addedKeys.length > 0 ? addedKeys : parsed.map(spectrumKey),
      });
    }
    summaryParts.push(`EIS 阻抗谱 ${parsed.length} 个`);
  }, []);

  const finalizeRoutedImport = useCallback(
    ({
      pulseFiles,
      projectFile,
      startEpoch,
      summaryParts,
      unsupported,
      targetModule,
    }: {
      pulseFiles: File[];
      projectFile: File | null;
      startEpoch: number;
      summaryParts: string[];
      unsupported: string[];
      targetModule: MainModule | null;
    }) => {
      let nextTarget = targetModule;
      if (pulseFiles.length > 0) {
        const handoffId = handoffSeqRef.current++;
        ensureMounted(['pulse']);
        setIncomingPulseBatches((prev) => [
          ...prev,
          { id: handoffId, epoch: startEpoch, files: pulseFiles },
        ]);
        summaryParts.push(`GITT/DCR 脉冲数据 ${pulseFiles.length} 个`);
        nextTarget = nextTarget ?? 'pulse';
      }

      if (projectFile) {
        const handoffId = handoffSeqRef.current++;
        ensureMounted(['pulse']);
        setIncomingProjectHandoffs((prev) => [
          ...prev,
          { id: handoffId, epoch: startEpoch, file: projectFile },
        ]);
        summaryParts.push(`项目归档 ${projectFile.name}`);
        nextTarget = 'pulse';
      }

      if (nextTarget) {
        switchModule(nextTarget);
        notify(
          `已按文件类型导入：${summaryParts.join(' · ')}${
            unsupported.length ? `（跳过: ${unsupported.join(', ')}）` : ''
          }`,
          unsupported.length ? 'warn' : 'ok',
        );
      } else if (unsupported.length > 0) {
        const canJumpKinetics =
          activeModuleRef.current !== 'kinetics' &&
          unsupported.some((u) => /\.(?:csv|tsv|txt)\b/i.test(u));
        notify(
          `未能识别所选文件格式: ${unsupported.join(', ')}`,
          'warn',
          canJumpKinetics
            ? { actionLabel: '前往动力学页导入', onAction: () => switchModule('kinetics') }
            : undefined,
        );
      }
    },
    [ensureMounted, notify, switchModule],
  );

  const restoreUnifiedProjectBlob = useCallback(
    async (blob: Blob, fileName: string, callerOpSeq?: number) => {
      const opSeq = callerOpSeq ?? ++navOpSeqRef.current;
      latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, opSeq);
      const restoreSeq = ++unifiedRestoreSeqRef.current;
      const { workbench, pulseArchiveBlob, kineticsStateJson, recoveryWarning } =
        await unpackUnifiedWorkbenchProject(blob);
      if (restoreSeq !== unifiedRestoreSeqRef.current || opSeq < latestProjectSwitchSeqRef.current) {
        return;
      }

      const { restoredSettings, restoredDerived, restoredConductivity } =
        decodeRestoredUnifiedSettings(workbench);
      const restoredKinetics = deserializeKineticsStateFromArchive(kineticsStateJson);

      const nextEpoch = advanceProjectEpoch();
      setEisAutoFitBatch(null);
      setEisSpectra(workbench.eisSpectra);
      setEisFitsByKey(workbench.eisFitsByKey);
      setEisSettingsByKey(restoredSettings);
      setEisDirtyByKey(workbench.eisDirtyByKey ?? {});
      setEisBatchConfig(workbench.eisBatchConfig ?? defaultBatchConfig());
      setEisLinKkByKey(workbench.eisLinKkByKey ?? {});
      setCcCurves(workbench.ccCurves);
      setCcCurrentMaInput(workbench.ccParams?.currentMaInput ?? '');
      setCcActiveMassMgInput(workbench.ccParams?.activeMassMgInput ?? '');
      setVoltageOverrides(workbench.voltageOverrides);
      setTempOverrides(workbench.tempOverrides);
      setEisDerivedStateByKey(restoredDerived);
      setConductivityState(restoredConductivity);
      setKineticsState(restoredKinetics);

      // Always wipe prior project pulse state and pending handoff queues before queueing B
      pulseBridgeRef.current?.resetProject();
      setIncomingPulseBatches([]);
      setPulseStats({ total: 0, gitt: 0, dcr: 0 });
      setPulsePayload({ gittSeries: [], dcrRows: [] });

      const toMount: MainModule[] = ['eis', 'cc', 'cross'];
      if (hasAnyKineticsData(restoredKinetics)) toMount.push('kinetics');
      if (pulseArchiveBlob !== null) {
        toMount.push('pulse');
        const handoffId = handoffSeqRef.current++;
        setIncomingProjectHandoffs([
          { id: handoffId, epoch: nextEpoch, file: new File([pulseArchiveBlob], 'restored-pulse.pulselab') },
        ]);
      } else {
        setIncomingProjectHandoffs([]);
      }
      ensureMounted(toMount);

      const target: MainModule =
        workbench.eisSpectra.length > 0
          ? 'eis'
          : pulseArchiveBlob !== null
            ? 'pulse'
            : workbench.ccCurves.length > 0
              ? 'cc'
              : hasAnyKineticsData(restoredKinetics)
                ? 'kinetics'
                : 'eis';
      switchModule(target);
      if (recoveryWarning) {
        notify(
          `已抢救恢复工程 ${fileName}：EIS ${workbench.eisSpectra.length} 张 · CC ${workbench.ccCurves.length} 条。${recoveryWarning}`,
          'warn',
        );
      } else {
        const restoredKinCnt = countKineticsItems(restoredKinetics);
        notify(
          `已恢复一体化工程 ${fileName}：EIS ${workbench.eisSpectra.length} 张 · CC ${workbench.ccCurves.length} 条${
            restoredKinCnt > 0 ? ` · 动力学 ${restoredKinCnt} 项` : ''
          }${pulseArchiveBlob !== null ? ' · 含脉冲动力学数据集' : ''}`,
          'ok',
        );
      }
    },
    [advanceProjectEpoch, ensureMounted, notify, switchModule],
  );

  const demoSourceRef = useRef<DemoOverwriteSnapshot>({
    eisSpectra, eisFitsByKey, eisSettingsByKey, eisDirtyByKey, eisLinKkByKey,
    eisDerivedStateByKey, conductivityState, ccCurves, ccCurrentMaInput, ccActiveMassMgInput,
  });
  demoSourceRef.current = {
    eisSpectra, eisFitsByKey, eisSettingsByKey, eisDirtyByKey, eisLinKkByKey,
    eisDerivedStateByKey, conductivityState, ccCurves, ccCurrentMaInput, ccActiveMassMgInput,
  };

  const applyEisCcState = useCallback((snap: DemoOverwriteSnapshot) => {
    setEisAutoFitBatch(null);
    eisSpectraRef.current = snap.eisSpectra;
    eisFitsByKeyRef.current = snap.eisFitsByKey;
    eisSettingsByKeyRef.current = snap.eisSettingsByKey;
    eisDirtyByKeyRef.current = snap.eisDirtyByKey;
    setEisSpectra(snap.eisSpectra);
    setEisFitsByKey(snap.eisFitsByKey);
    setEisSettingsByKey(snap.eisSettingsByKey);
    setEisDirtyByKey(snap.eisDirtyByKey);
    setEisLinKkByKey(snap.eisLinKkByKey);
    setEisDerivedStateByKey(snap.eisDerivedStateByKey);
    setConductivityState(snap.conductivityState);
    setCcCurves(snap.ccCurves);
    setCcCurrentMaInput(snap.ccCurrentMaInput);
    setCcActiveMassMgInput(snap.ccActiveMassMgInput);
  }, []);

  const handleLoadDemo = useCallback(async () => {
    const prevSnapshot = captureDemoOverwriteSnapshot(demoSourceRef.current);
    unifiedRestoreSeqRef.current += 1;
    const myDemoSeq = ++demoSeqRef.current;
    const demoEpoch = projectEpochRef.current;
    await executeOperandoDemoLoad({
      prevSnapshot,
      applyState: applyEisCcState,
      setFitsAndDirty: (fits, dirty) => {
        setEisFitsByKey(fits);
        setEisDirtyByKey(dirty);
      },
      getLiveState: () => ({
        liveSpectra: eisSpectraRef.current,
        currentFits: eisFitsByKeyRef.current,
        currentDirty: eisDirtyByKeyRef.current,
        currentSettingsByKey: eisSettingsByKeyRef.current,
      }),
      isStillValid: () =>
        projectEpochRef.current === demoEpoch && demoSeqRef.current === myDemoSeq,
      invalidateDemoSeq: () => {
        demoSeqRef.current += 1;
      },
      onBeforeFit: () => {
        ensureMounted(['eis', 'cc', 'cross']);
        if (activeModuleRef.current !== 'cross') switchModule('eis');
      },
      notify,
    });
  }, [applyEisCcState, ensureMounted, notify, switchModule]);

  const handleSaveUnifiedProject = useCallback(async () => {
    if (isSavingProject) return;
    const hasPulse = pulseBridgeRef.current?.hasDatasets() ?? false;
    const hasKinetics = hasAnyKineticsData(kineticsState);
    if (eisSpectra.length === 0 && ccCurves.length === 0 && !hasPulse && !hasKinetics) {
      notify('当前尚无 EIS、GITT/DCR、CC 或动力学实验数据可保存', 'warn');
      return;
    }
    const saveEpoch = projectEpochRef.current;
    const saveSwitchSeq = latestProjectSwitchSeqRef.current;
    const canContinueSave = () =>
      projectEpochRef.current === saveEpoch && latestProjectSwitchSeqRef.current === saveSwitchSeq;

    setIsSavingProject(true);
    notify('正在压缩打包工程文件，请稍候…', 'info');
    try {
      const pulseBlob = hasPulse ? await pulseBridgeRef.current!.exportArchiveBlob() : null;
      if (!canContinueSave()) return;
      const archiveBlob = await packUnifiedWorkbenchProject(
        buildUnifiedProjectStateSnapshot({
          version: APP_VERSION,
          eisSpectra,
          eisFitsByKey,
          eisSettingsByKey,
          eisDirtyByKey,
          eisBatchConfig,
          eisLinKkByKey,
          ccCurves,
          ccCurrentMaInput,
          ccActiveMassMgInput,
          voltageOverrides,
          tempOverrides,
          eisDerivedStateByKey,
          conductivityState,
        }),
        pulseBlob,
        serializeKineticsStateForArchive(kineticsState),
      );
      if (!canContinueSave()) return;
      const defaultName = `electrochem-project-${new Date().toISOString().slice(0, 10)}.ecproject`;
      const savedPath = await saveBlobWithNativeDialog(
        defaultName,
        archiveBlob,
        'ElectrochemMaster Unified Project',
        undefined,
        (written, total) => {
          if (!canContinueSave()) return;
          if (total > 4 * 1024 * 1024 && written < total) {
            const pct = Math.min(99, Math.round((written / total) * 100));
            notify(`正在写入工程文件 (${pct}%)…`, 'info');
          }
        },
        canContinueSave,
      );
      if (!canContinueSave()) return;
      if (savedPath) {
        const kinCnt = countKineticsItems(kineticsState);
        notify(
          `已保存一体化工程: ${savedPath}（EIS ${eisSpectra.length} · CC ${ccCurves.length}${
            kinCnt > 0 ? ` · 动力学 ${kinCnt}` : ''
          }${pulseBlob ? ` · 脉冲数据集 ${pulseStats.total}` : ''}）`,
          'ok',
        );
      } else {
        clearToast();
      }
    } catch (err) {
      if (canContinueSave()) {
        notify(`保存工程失败: ${String(err)}`, 'err');
      }
    } finally {
      setIsSavingProject(false);
    }
  }, [
    isSavingProject, eisSpectra, eisFitsByKey, eisSettingsByKey, eisDirtyByKey,
    eisBatchConfig, eisLinKkByKey, ccCurves, ccCurrentMaInput, ccActiveMassMgInput,
    voltageOverrides, tempOverrides, eisDerivedStateByKey, conductivityState,
    kineticsState, pulseStats.total, notify, clearToast,
  ]);

  const applyLegacyJsonSession = useCallback(
    (parsedJson: Partial<EcmSessionSnapshotV1>, callerOpSeq?: number) => {
      const opSeq = callerOpSeq ?? ++navOpSeqRef.current;
      if (opSeq < latestProjectSwitchSeqRef.current) return;
      latestProjectSwitchSeqRef.current = opSeq;
      unifiedRestoreSeqRef.current += 1;
      advanceProjectEpoch();
      setEisAutoFitBatch(null);
      setEisSpectra(parsedJson.eisSpectra ?? []);
      setEisFitsByKey(parsedJson.eisFitsByKey ?? {});
      setEisSettingsByKey({});
      setEisDirtyByKey({});
      setEisLinKkByKey({});
      setEisDerivedStateByKey({});
      setConductivityState(DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE);
      setKineticsState(createEmptyKineticsState());
      setCcCurves(parsedJson.ccCurves ?? []);
      setCcCurrentMaInput('');
      setCcActiveMassMgInput('');
      setIncomingPulseBatches([]);
      setIncomingProjectHandoffs([]);
      pulseBridgeRef.current?.resetProject();
      setPulseStats({ total: 0, gitt: 0, dcr: 0 });
      setPulsePayload({ gittSeries: [], dcrRows: [] });
      ensureMounted(['eis', 'cc', 'cross']);
      switchModule((parsedJson.eisSpectra?.length ?? 0) > 0 ? 'eis' : 'cc');
      notify(
        `已恢复工作台旧版会话：EIS ${parsedJson.eisSpectra?.length ?? 0} 张 · CC ${parsedJson.ccCurves?.length ?? 0} 条`,
        'ok',
      );
    },
    [advanceProjectEpoch, ensureMounted, notify, switchModule],
  );

  const routeNativePaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      const myOpSeq = ++navOpSeqRef.current;
      const kinOrder = mayBatchTouchKinetics(paths) ? kineticsGateRef.current.reserveCallOrder() : -1;
      const startEpoch = projectEpochRef.current;
      if (paths.some((p) => isUnifiedProjectFileName(p.replace(/^.*[\\/]/, '')))) {
        latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, myOpSeq);
      }
      const isStaleProjectSwitch = () => myOpSeq < latestProjectSwitchSeqRef.current;
      const isStaleDataImport = () =>
        projectEpochRef.current !== startEpoch || myOpSeq < latestProjectSwitchSeqRef.current;

      try {
        const classified = await classifyNativePaths(paths);
        if (isStaleProjectSwitch()) return;
        const eisPaths: string[] = [];
        const ccPaths: string[] = [];
        const pulseFiles: File[] = [];
        const kineticsItems: Array<{ name: string; bytes: Uint8Array; targetTab: KineticsSubTab }> = [];
        let projectFile: File | null = null;
        const unsupported: string[] = [];

        for (const item of classified) {
          if (isUnifiedProjectFileName(item.name)) {
            latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, myOpSeq);
            const raw = await readNativeFileBytes(item.path);
            if (isStaleProjectSwitch()) return;
            await restoreUnifiedProjectBlob(new Blob([raw as BlobPart]), item.name, myOpSeq);
            return;
          }

          if (item.name.toLowerCase().endsWith('.json')) {
            try {
              const raw = await readNativeFileBytes(item.path);
              if (isStaleProjectSwitch()) return;
              const parsedJson = JSON.parse(new TextDecoder().decode(raw)) as Partial<EcmSessionSnapshotV1>;
              if (parsedJson.kind === 'electrochemmaster_session_v1') {
                applyLegacyJsonSession(parsedJson, myOpSeq);
                return;
              }
            } catch {
              // Not an ecmaster JSON snapshot, continue
            }
          }

          if (isStaleDataImport()) return;

          if (item.domain === 'eis') {
            if (/\.(?:txt|csv|tsv)$/i.test(item.name)) {
              try {
                const raw = await readNativeFileBytes(item.path);
                if (isStaleDataImport()) return;
                if (!hasGenuineEisTextHeader(item.name, raw)) {
                  const kinTab = shouldInterceptDropForKinetics(item.name, raw, activeModuleRef.current);
                  if (kinTab) {
                    kineticsGateRef.current.claimKinetics(kinOrder);
                    kineticsItems.push({ name: item.path, bytes: raw, targetTab: kinTab });
                    continue;
                  }
                  if (isUnrecognizedHeaderless2Or3ColTabular(item.name, raw)) {
                    unsupported.push(item.name);
                    continue;
                  }
                }
              } catch (err) {
                if (isStaleDataImport()) return;
                unsupported.push(`${item.name} (${err instanceof Error ? err.message : String(err)})`);
                continue;
              }
            }
            eisPaths.push(item.path);
          } else if (item.domain === 'cc') {
            ccPaths.push(item.path);
          } else if (item.domain === 'project') {
            try {
              const raw = await readNativeFileBytes(item.path);
              if (isStaleDataImport()) return;
              projectFile = new File([raw as BlobPart], item.name);
            } catch (err) {
              if (isStaleDataImport()) return;
              unsupported.push(`${item.name} (${err instanceof Error ? err.message : String(err)})`);
            }
          } else if (item.domain === 'pulse' || item.domain === 'unknown') {
            try {
              const raw = await readNativeFileBytes(item.path);
              if (isStaleDataImport()) return;
              const kinTab = shouldInterceptDropForKinetics(item.name, raw, activeModuleRef.current);
              if (kinTab) {
                kineticsGateRef.current.claimKinetics(kinOrder);
                kineticsItems.push({ name: item.path, bytes: raw, targetTab: kinTab });
              } else if (item.domain === 'pulse') {
                pulseFiles.push(new File([raw as BlobPart], item.name));
              } else {
                unsupported.push(item.name);
              }
            } catch (err) {
              if (isStaleDataImport()) return;
              unsupported.push(`${item.name} (${err instanceof Error ? err.message : String(err)})`);
            }
          } else {
            unsupported.push(item.name);
          }
        }

        kineticsGateRef.current.releaseOrder(kinOrder);
        if (isStaleDataImport()) return;

        const summaryParts: string[] = [];
        let targetModule: MainModule | null = null;

        if (
          await runGatedKineticsParseAndCommit({
            gate: kineticsGateRef.current,
            kinOrder,
            items: kineticsItems,
            getActiveSubTab: () => kineticsStateRef.current.activeSubTab,
            isStaleDataImport,
            onCommit: (parsedKin) => {
              unsupported.push(...parsedKin.errors);
              if (hasImportedKineticsItems(parsedKin)) {
                ensureMounted(['kinetics']);
                setKineticsState((prev) => mergeImportedKineticsState(prev, parsedKin));
                summaryParts.push(...formatKineticsImportSummary(parsedKin));
              }
            },
          })
        ) {
          targetModule = 'kinetics';
        }

        if (eisPaths.length > 0) {
          const parsed: SpectrumData[] = [];
          for (const p of eisPaths) {
            try {
              const sp = await parseEisFilePath(p);
              if (isStaleDataImport()) return;
              parsed.push(sp);
            } catch (err) {
              if (isStaleDataImport()) return;
              unsupported.push(`${p.replace(/^.*[\\/]/, '')} (${String(err)})`);
            }
          }
          if (isStaleDataImport()) return;
          if (parsed.length > 0) {
            commitParsedEisSpectra(parsed, summaryParts);
            targetModule = 'eis';
          }
        }

        if (ccPaths.length > 0) {
          try {
            const merged = await loadCcFromPaths(ccPaths);
            if (isStaleDataImport()) return;
            setCcCurves(merged);
            summaryParts.push(`CC 拼接曲线 ${merged.length} 条`);
            targetModule = targetModule ?? 'cc';
          } catch (err) {
            if (isStaleDataImport()) return;
            unsupported.push(`CC 解析: ${String(err)}`);
          }
        }

        if (isStaleDataImport()) return;
        finalizeRoutedImport({
          pulseFiles,
          projectFile,
          startEpoch,
          summaryParts,
          unsupported,
          targetModule,
        });
      } catch (err) {
        if (!isStaleProjectSwitch() && !isStaleDataImport()) {
          notify(`文件导入失败: ${String(err)}`, 'err');
        }
      } finally {
        kineticsGateRef.current.releaseOrder(kinOrder);
      }
    },
    [applyLegacyJsonSession, commitParsedEisSpectra, ensureMounted, finalizeRoutedImport, notify, restoreUnifiedProjectBlob],
  );

  const routeDroppedFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const myOpSeq = ++navOpSeqRef.current;
      const kinOrder = mayBatchTouchKinetics(files.map((f) => f.name)) ? kineticsGateRef.current.reserveCallOrder() : -1;
      const startEpoch = projectEpochRef.current;
      if (files.some((f) => isUnifiedProjectFileName(f.name))) {
        latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, myOpSeq);
      }
      const isStaleProjectSwitch = () => myOpSeq < latestProjectSwitchSeqRef.current;
      const isStaleDataImport = () =>
        projectEpochRef.current !== startEpoch || myOpSeq < latestProjectSwitchSeqRef.current;

      let staged: Awaited<ReturnType<typeof classifyAndStageDroppedFiles>>;
      try {
        for (const f of files) {
          if (isUnifiedProjectFileName(f.name)) {
            latestProjectSwitchSeqRef.current = Math.max(latestProjectSwitchSeqRef.current, myOpSeq);
            try {
              await restoreUnifiedProjectBlob(f, f.name, myOpSeq);
            } catch (err) {
              if (!isStaleProjectSwitch()) notify(`恢复一体化工程失败: ${String(err)}`, 'err');
            }
            return;
          }
          if (f.name.toLowerCase().endsWith('.json')) {
            try {
              const jsonBuf = new Uint8Array(await f.arrayBuffer());
              if (isStaleProjectSwitch()) return;
              const parsedJson = JSON.parse(new TextDecoder().decode(jsonBuf)) as Partial<EcmSessionSnapshotV1>;
              if (parsedJson.kind === 'electrochemmaster_session_v1') {
                applyLegacyJsonSession(parsedJson, myOpSeq);
                return;
              }
            } catch {
              // Not an ecmaster JSON snapshot, continue normal batch staging
            }
          }
        }
        staged = await classifyAndStageDroppedFiles({
          files,
          gate: kineticsGateRef.current,
          kinOrder,
          getActiveModule: () => activeModuleRef.current,
          getKineticsState: () => kineticsStateRef.current,
          isStaleDataImport,
        });
      } finally {
        kineticsGateRef.current.releaseOrder(kinOrder);
      }
      const { eisCandidates, ccCandidates, pulseCandidates, kineticsCandidates, projectCandidate, unsupported } = staged;

      if (isStaleDataImport()) return;

      const summaryParts: string[] = [];
      let targetModule: MainModule | null = null;

      if (
        await runGatedKineticsParseAndCommit({
          gate: kineticsGateRef.current,
          kinOrder,
          items: kineticsCandidates,
          getActiveSubTab: () => kineticsStateRef.current.activeSubTab,
          isStaleDataImport,
          onCommit: (parsedKin) => {
            unsupported.push(...parsedKin.errors);
            if (hasImportedKineticsItems(parsedKin)) {
              ensureMounted(['kinetics']);
              setKineticsState((prev) => mergeImportedKineticsState(prev, parsedKin));
              summaryParts.push(...formatKineticsImportSummary(parsedKin));
            }
          },
        })
      ) {
        targetModule = 'kinetics';
      }

      if (eisCandidates.length > 0) {
        const parsed: SpectrumData[] = [];
        for (const item of eisCandidates) {
          try {
            const sp = await parseEisBytes(item.name, item.bytes);
            if (isStaleDataImport()) return;
            parsed.push(sp);
          } catch (err) {
            if (isStaleDataImport()) return;
            unsupported.push(`${item.name} (${String(err)})`);
          }
        }
        if (isStaleDataImport()) return;
        if (parsed.length > 0) {
          commitParsedEisSpectra(parsed, summaryParts);
          targetModule = 'eis';
        }
      }

      if (ccCandidates.length > 0) {
        try {
          const merged = await loadCcFromFiles(ccCandidates);
          if (isStaleDataImport()) return;
          setCcCurves(merged);
          summaryParts.push(`CC 拼接曲线 ${merged.length} 条`);
          targetModule = targetModule ?? 'cc';
        } catch (err) {
          if (isStaleDataImport()) return;
          unsupported.push(`CC 解析: ${String(err)}`);
        }
      }

      if (isStaleDataImport()) return;
      finalizeRoutedImport({
        pulseFiles: pulseCandidates,
        projectFile: projectCandidate,
        startEpoch,
        summaryParts,
        unsupported,
        targetModule,
      });
    },
    [applyLegacyJsonSession, commitParsedEisSpectra, ensureMounted, finalizeRoutedImport, notify, restoreUnifiedProjectBlob],
  );

  const hasAnyWorkbenchData =
    eisSpectra.length > 0 ||
    ccCurves.length > 0 ||
    hasAnyKineticsData(kineticsState) ||
    pulseStats.total > 0 ||
    (pulseBridgeRef.current?.hasDatasets() ?? false);

  const kineticsCount = countKineticsItems(kineticsState);

  const readyModalCount =
    (eisSpectra.length > 0 ? 1 : 0) +
    (pulseStats.total > 0 || pulsePayload.gittSeries.length > 0 || pulsePayload.dcrRows.length > 0 ? 1 : 0) +
    (ccCurves.length > 0 ? 1 : 0) +
    (kineticsState.pittDatasets.length > 0 || kineticsState.cvCurves.length > 0 ? 1 : 0);

  return {
    projectEpoch,
    eisSpectra, setEisSpectra,
    eisFitsByKey, setEisFitsByKey,
    eisSettingsByKey, setEisSettingsByKey,
    eisDirtyByKey, setEisDirtyByKey,
    eisBatchConfig, setEisBatchConfig,
    eisLinKkByKey, setEisLinKkByKey,
    eisAutoFitBatch, setEisAutoFitBatch,
    ccCurves, setCcCurves,
    ccCurrentMaInput, setCcCurrentMaInput,
    ccActiveMassMgInput, setCcActiveMassMgInput,
    voltageOverrides, setVoltageOverrides,
    tempOverrides, setTempOverrides,
    eisDerivedStateByKey, setEisDerivedStateByKey,
    conductivityState, setConductivityState,
    kineticsState, setKineticsState, kineticsCount,
    pulseStats, setPulseStats,
    pulsePayload, setPulsePayload,
    incomingPulseBatches, setIncomingPulseBatches,
    incomingProjectHandoffs, setIncomingProjectHandoffs,
    pulseBridgeRef, isSavingProject, hasAnyWorkbenchData, readyModalCount,
    handleLoadDemo, handleSaveUnifiedProject, routeNativePaths, routeDroppedFiles,
  };
}
