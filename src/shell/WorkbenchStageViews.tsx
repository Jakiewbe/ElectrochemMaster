import { lazy, Suspense } from 'react';
import type { MainModule, NotifyOptions } from '../app/workbenchTypes';
import { WorkspaceSkeleton, type ToastNotice } from './AppOverlays';
import type { useWorkbenchSession } from './useWorkbenchSession';

const EisWorkbench = lazy(() => import('../workspaces/EisWorkbench'));
const PulseWorkbench = lazy(() => import('../workspaces/PulseWorkbench'));
const CcWorkbench = lazy(() => import('../workspaces/CcWorkbench'));
const KineticsWorkbench = lazy(() => import('../workspaces/KineticsWorkbench'));
const CrossModalWorkbench = lazy(() => import('../workspaces/CrossModalWorkbench'));

export interface WorkbenchStageViewsProps {
  activeModule: MainModule;
  mountedModules: ReadonlySet<MainModule>;
  session: ReturnType<typeof useWorkbenchSession>;
  onSwitchModule: (next: MainModule) => void;
  onNotify: (text: string, tone?: ToastNotice['tone'], options?: NotifyOptions) => void;
}

export function WorkbenchStageViews({
  activeModule,
  mountedModules,
  session,
  onSwitchModule,
  onNotify,
}: WorkbenchStageViewsProps) {
  return (
    <>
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
              derivedStateByKey={session.eisDerivedStateByKey}
              setDerivedStateByKey={session.setEisDerivedStateByKey}
              projectEpoch={session.projectEpoch}
              externalAutoFitBatch={session.eisAutoFitBatch}
              onExternalAutoFitConsumed={() => session.setEisAutoFitBatch(null)}
              onLoadDemo={session.handleLoadDemo}
              onNotify={onNotify}
            />
          </Suspense>
        </div>
      )}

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
              onNotify={onNotify}
            />
          </Suspense>
        </div>
      )}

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
              onNotify={onNotify}
            />
          </Suspense>
        </div>
      )}

      {mountedModules.has('kinetics') && (
        <div
          className={activeModule === 'kinetics' ? 'ecm-view-panel' : undefined}
          style={{ display: activeModule === 'kinetics' ? 'contents' : 'none' }}
        >
          <Suspense fallback={<WorkspaceSkeleton />}>
            <KineticsWorkbench
              state={session.kineticsState}
              setState={session.setKineticsState}
              eisSpectra={session.eisSpectra}
              eisFitsByKey={session.eisFitsByKey}
              eisSettingsByKey={session.eisSettingsByKey}
              eisDirtyByKey={session.eisDirtyByKey}
              projectEpoch={session.projectEpoch}
              onNotify={onNotify}
            />
          </Suspense>
        </div>
      )}

      {mountedModules.has('cross') && (
        <div
          className={activeModule === 'cross' ? 'ecm-view-panel' : undefined}
          style={{ display: activeModule === 'cross' ? 'contents' : 'none' }}
        >
          <Suspense fallback={<WorkspaceSkeleton />}>
            <CrossModalWorkbench
              eisSpectra={session.eisSpectra}
              eisFitsByKey={session.eisFitsByKey}
              eisSettingsByKey={session.eisSettingsByKey}
              eisDirtyByKey={session.eisDirtyByKey}
              eisDerivedStateByKey={session.eisDerivedStateByKey}
              ccCurves={session.ccCurves}
              pulsePayload={session.pulsePayload}
              kineticsState={session.kineticsState}
              voltageOverrides={session.voltageOverrides}
              setVoltageOverrides={session.setVoltageOverrides}
              tempOverrides={session.tempOverrides}
              setTempOverrides={session.setTempOverrides}
              conductivityState={session.conductivityState}
              setConductivityState={session.setConductivityState}
              projectEpoch={session.projectEpoch}
              onLoadDemo={session.handleLoadDemo}
              onJumpToModule={(m) => onSwitchModule(m)}
              onNotify={onNotify}
            />
          </Suspense>
        </div>
      )}
    </>
  );
}
