import type { MutableRefObject } from 'react';
import type { NotifyOptions } from '../../app/workbenchTypes';
import { computeNativeDrt, exportEisData, exportNativeDrt } from '../../eis/bridge';
import { spectrumKey, type LiveBatchRowItem } from '../../eis/spectrumState';
import type { FitOutcome, NativeDrtLambdaMode, NativeDrtResult, SpectrumData } from '../../eis/types';
import { exportEisOriginOpju, type OriginStylePreset } from '../../platform/originBridge';
import { isTauriRuntime } from '../../platform/tauriRuntime';
import {
  buildDrtCacheSignature,
  shortEisName,
  spectrumDrtIdentity,
  type NativeDrtEntry,
} from './eisShared';

export interface UseEisExportAndDrtActionsArgs {
  spectra: SpectrumData[];
  selected: SpectrumData | null;
  currentFit: FitOutcome | null;
  currentPotential: { voltageV: number | null; source: string };
  currentNeedsRefit: boolean;
  fitsByKey: Record<string, FitOutcome>;
  liveBatchItems: LiveBatchRowItem[];
  exportFmt: 'xlsx' | 'csv' | 'txt';
  originStylePreset: OriginStylePreset;
  drtScope: 'selected' | 'all';
  drtLambdaMode: NativeDrtLambdaMode;
  drtManualLambda: string;
  drtPpd: number;
  drtInductanceMode: number;
  nativeDrtResults: NativeDrtResult[];
  nativeDrtByIdentity: Record<string, NativeDrtResult>;
  nativeDrtByIdentityRef: MutableRefObject<Record<string, NativeDrtResult>>;
  drtCacheMetaRef: MutableRefObject<string>;
  projectEpochRef: MutableRefObject<number>;
  recordDrtBatch: (
    targets: SpectrumData[],
    results: NativeDrtResult[],
  ) => { entries: NativeDrtEntry[]; allTargetsStillLive: boolean };
  setBusyText: (text: string | null) => void;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

export function resolveManualLambdaOrNull(
  lambdaMode: NativeDrtLambdaMode,
  manualRaw: string,
): number | null {
  if (lambdaMode !== 'manual') return null;
  const parsed = Number(manualRaw.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1e-3;
}

export function useEisExportAndDrtActions({
  spectra,
  selected,
  currentFit,
  currentPotential,
  currentNeedsRefit,
  fitsByKey,
  liveBatchItems,
  exportFmt,
  originStylePreset,
  drtScope,
  drtLambdaMode,
  drtManualLambda,
  drtPpd,
  drtInductanceMode,
  nativeDrtResults,
  nativeDrtByIdentity,
  nativeDrtByIdentityRef,
  drtCacheMetaRef,
  projectEpochRef,
  recordDrtBatch,
  setBusyText,
  onNotify,
}: UseEisExportAndDrtActionsArgs) {
  const handleExportSingle = async () => {
    if (!selected) return;
    const startedEpoch = projectEpochRef.current;
    try {
      setBusyText('正在导出单谱数据与分析条件…');
      const stem = shortEisName(selected.metadata.file_path).replace(/\.[^.]+$/, '');
      const written = await exportEisData(
        [selected],
        [currentFit],
        exportFmt,
        true,
        `${stem}_eis_fit`,
        {
          potentials: [currentPotential.voltageV],
          potentialSources: [currentPotential.source],
          needsRefits: [currentNeedsRefit],
        },
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (written) onNotify(`已导出单谱结果: ${written}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) onNotify(`导出失败: ${String(err)}`, 'err');
    } finally {
      setBusyText(null);
    }
  };

  const handleRunNativeDrt = async () => {
    const targets = drtScope === 'all' ? spectra : selected ? [selected] : [];
    if (targets.length === 0) return;
    if (drtLambdaMode === 'manual') {
      const parsed = Number(drtManualLambda.trim());
      if (!Number.isFinite(parsed) || parsed <= 0) {
        onNotify('手动正则化系数 λ 必须为大于 0 的正数', 'warn');
        return;
      }
    }
    const startedEpoch = projectEpochRef.current;
    try {
      setBusyText(`正在计算 ${targets.length} 张谱图的原生 Gaussian-RBF DRT…`);
      const lam = resolveManualLambdaOrNull(drtLambdaMode, drtManualLambda);
      const res = await computeNativeDrt(targets, lam, drtPpd, true, {
        inductanceMode: drtInductanceMode,
        lambdaMode: drtLambdaMode,
      });
      if (projectEpochRef.current !== startedEpoch) return;
      const recorded = recordDrtBatch(targets, res);
      drtCacheMetaRef.current =
        drtScope === 'all' && recorded.allTargetsStillLive
          ? buildDrtCacheSignature(targets, drtPpd, drtLambdaMode, drtManualLambda, drtInductanceMode)
          : '';
      if (recorded.entries.length > 0) {
        const warnCount = recorded.entries.filter((e) => Boolean(e.result.selection_warning)).length;
        onNotify(
          warnCount > 0
            ? `已完成 ${recorded.entries.length} 张谱图 DRT 反演（${warnCount} 张含选参边界提示）`
            : `已完成 ${recorded.entries.length} 张谱图的弛豫时间分布反演`,
          warnCount > 0 ? 'warn' : 'ok',
        );
      }
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`DRT 计算失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  const handleExportNativeDrt = async () => {
    if (nativeDrtResults.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    try {
      const out = await exportNativeDrt(
        nativeDrtResults,
        'eis',
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (out) onNotify(`已导出原生 DRT 工作簿: ${out}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`导出 DRT 失败: ${String(err)}`, 'err');
      }
    }
  };

  const handleExportBatch = async () => {
    if (liveBatchItems.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    try {
      const targetSpectra = liveBatchItems.map((it) => it.spectrum);
      const expectedSig = buildDrtCacheSignature(
        targetSpectra,
        drtPpd,
        drtLambdaMode,
        drtManualLambda,
        drtInductanceMode,
      );
      const existingMappedDrt = targetSpectra.map(
        (sp) => nativeDrtByIdentityRef.current[spectrumDrtIdentity(sp)],
      );
      let drtForExport: NativeDrtResult[] =
        existingMappedDrt.every((d): d is NativeDrtResult => Boolean(d)) &&
        drtCacheMetaRef.current === expectedSig
          ? existingMappedDrt
          : [];
      if (isTauriRuntime() && drtForExport.length !== targetSpectra.length) {
        setBusyText(`正在按当前 DRT 设置补算 ${targetSpectra.length} 张谱图以纳入汇总表…`);
        const lam = resolveManualLambdaOrNull(drtLambdaMode, drtManualLambda);
        drtForExport = await computeNativeDrt(targetSpectra, lam, drtPpd, true, {
          inductanceMode: drtInductanceMode,
          lambdaMode: drtLambdaMode,
        });
        if (projectEpochRef.current !== startedEpoch) return;
        const recorded = recordDrtBatch(targetSpectra, drtForExport);
        if (!recorded.allTargetsStillLive) {
          drtCacheMetaRef.current = '';
          return;
        }
        drtForExport = recorded.entries.map((e) => e.result);
        drtCacheMetaRef.current = expectedSig;
      }
      setBusyText('正在生成批量阻抗、拟合参数与 DRT 汇总表…');
      const written = await exportEisData(
        targetSpectra,
        liveBatchItems.map((it) => it.fit),
        exportFmt,
        false,
        'eis_batch_summary',
        {
          potentials: liveBatchItems.map((it) => it.potential.voltageV),
          potentialSources: liveBatchItems.map((it) => it.potential.source),
          needsRefits: liveBatchItems.map((it) => it.needsRefit),
          drtResults: drtForExport,
        },
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (written) onNotify(`已导出批量汇总（含 DRT 峰表与曲线）: ${written}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`批量导出失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  const handleExportOriginOpju = async () => {
    const targetSpectra =
      liveBatchItems.length > 0 ? liveBatchItems.map((it) => it.spectrum) : spectra;
    if (targetSpectra.length < 2) {
      onNotify('至少需要 2 张谱图，才可导出 3D 原位阻抗与演化 Origin 工程 (.opju)。', 'warn');
      return;
    }

    const startedEpoch = projectEpochRef.current;
    const targetFits = targetSpectra.map((sp) => fitsByKey[spectrumKey(sp)] ?? null);
    const matchingDrt = targetSpectra
      .map((sp) => nativeDrtByIdentity[spectrumDrtIdentity(sp)])
      .filter((x): x is NativeDrtResult => Boolean(x));

    try {
      setBusyText('正在调用本机 OriginPro 生成 .opju 工程（3D 原位阻抗 + Rct + DRT）…');
      const saved = await exportEisOriginOpju(
        targetSpectra,
        targetFits,
        matchingDrt,
        'ElectrochemMaster_EIS_Origin',
        undefined,
        originStylePreset,
        () => projectEpochRef.current === startedEpoch,
      );
      if (projectEpochRef.current !== startedEpoch) return;
      if (saved) onNotify(`已生成 Origin 工程 (.opju): ${saved}`, 'ok');
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        const msg = err instanceof Error ? err.message : String(err);
        onNotify(`Origin (.opju) 导出失败: ${msg}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  return {
    handleExportSingle,
    handleRunNativeDrt,
    handleExportNativeDrt,
    handleExportBatch,
    handleExportOriginOpju,
  };
}
