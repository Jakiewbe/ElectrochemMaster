import { useEffect, useState, type MutableRefObject } from 'react';
import type { NotifyOptions } from '../../app/workbenchTypes';
import {
  exportDrtDirectoryWorkbook,
  getMatlabResourcePaths,
  runMatlabDrtBridge,
} from '../../eis/bridge';
import type { MatlabDrtResult, SpectrumData } from '../../eis/types';
import { subscribeTauriEvent } from '../../platform/tauriRuntime';
import { spectrumDrtIdentity } from './eisShared';

export interface UseMatlabDrtBridgeArgs {
  spectra: SpectrumData[];
  selected: SpectrumData | null;
  drtScope: 'selected' | 'all';
  projectEpoch: number;
  projectEpochRef: MutableRefObject<number>;
  spectraRef: MutableRefObject<SpectrumData[]>;
  setBusyText: (text: string | null) => void;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err', options?: NotifyOptions) => void;
}

export function useMatlabDrtBridge({
  spectra,
  selected,
  drtScope,
  projectEpoch,
  projectEpochRef,
  spectraRef,
  setBusyText,
  onNotify,
}: UseMatlabDrtBridgeArgs) {
  const [matlabExe, setMatlabExe] = useState('');
  const [drttoolsDir, setDrttoolsDir] = useState('');
  const [bridgeDir, setBridgeDir] = useState('');
  const [matlabOutDir, setMatlabOutDir] = useState('');
  const [matlabMethod, setMatlabMethod] = useState('simple');
  const [matlabDrtType] = useState(2);
  const [matlabLambda, setMatlabLambda] = useState('1e-3');
  const [matlabCoeff, setMatlabCoeff] = useState('0.5');
  const [matlabInductance, setMatlabInductance] = useState(1);
  const [matlabBreaks, setMatlabBreaks] = useState('-3.0, 0.0');
  const [matlabResult, setMatlabResult] = useState<MatlabDrtResult | null>(null);

  useEffect(() => {
    setMatlabResult(null);
  }, [projectEpoch]);

  useEffect(() => {
    getMatlabResourcePaths()
      .then((res) => {
        if (res.matlab_exe) setMatlabExe((prev) => prev || res.matlab_exe!);
        if (res.matlab_bridge_dir) setBridgeDir((prev) => prev || res.matlab_bridge_dir!);
        if (res.drttools_dir) setDrttoolsDir((prev) => prev || res.drttools_dir!);
        if (res.default_output_dir) setMatlabOutDir((prev) => prev || res.default_output_dir!);
      })
      .catch(() => undefined);

    return subscribeTauriEvent<{ message: string }>('matlab-drt-progress', (payload) => {
      if (payload?.message) {
        setBusyText(payload.message);
      }
    });
  }, [setBusyText]);

  const parseBreaks = () => {
    const parsed = matlabBreaks
      .split(',')
      .map((s) => Number(s.trim()))
      .filter(Number.isFinite);
    return parsed.length ? parsed : [-3, 0];
  };

  const handleRunMatlabDrt = async () => {
    if (!matlabExe.trim()) {
      onNotify('请先指定 MATLAB 可执行文件 (matlab.exe) 路径', 'warn');
      return;
    }
    if (!drttoolsDir.trim() || !matlabOutDir.trim()) {
      onNotify('请先配置 DRTtools 目录与输出目录', 'warn');
      return;
    }
    const targets = drtScope === 'all' ? spectra : selected ? [selected] : [];
    if (targets.length === 0) return;
    const startedEpoch = projectEpochRef.current;
    const submittedIdentities = targets.map(spectrumDrtIdentity);
    try {
      setBusyText('正在调用外部 MATLAB DRTtools 执行弛豫反演…');
      const res = await runMatlabDrtBridge({
        spectra: targets,
        output_dir: matlabOutDir,
        matlab_exe: matlabExe,
        drttools_dir: drttoolsDir,
        matlab_bridge_dir: bridgeDir,
        method: matlabMethod,
        drt_type: matlabDrtType,
        lambda_value: Number(matlabLambda) || 1e-3,
        coeff_value: Number(matlabCoeff) || 0.5,
        inductance_mode: matlabInductance,
        line_x_axis: 'logtau',
        logtau_breaks: parseBreaks(),
      });
      if (projectEpochRef.current !== startedEpoch) return;
      const liveIdentities = new Set(spectraRef.current.map(spectrumDrtIdentity));
      if (submittedIdentities.every((id) => !liveIdentities.has(id))) {
        return;
      }
      const filteredRes: MatlabDrtResult =
        res.curves.length === submittedIdentities.length
          ? {
              ...res,
              curves: res.curves.filter((_, idx) => liveIdentities.has(submittedIdentities[idx])),
              output_files:
                res.output_files.length === submittedIdentities.length
                  ? res.output_files.filter((_, idx) => liveIdentities.has(submittedIdentities[idx]))
                  : res.output_files,
            }
          : res;
      setMatlabResult(filteredRes);
      onNotify(
        filteredRes.return_code === 0
          ? `MATLAB DRT 完成，已生成 ${filteredRes.output_files.length} 个输出文件`
          : `MATLAB 进程返回码 ${filteredRes.return_code ?? 'N/A'}，请检查日志`,
        filteredRes.return_code === 0 ? 'ok' : 'warn',
      );
    } catch (err) {
      if (projectEpochRef.current === startedEpoch) {
        onNotify(`MATLAB DRT 执行失败: ${String(err)}`, 'err');
      }
    } finally {
      setBusyText(null);
    }
  };

  const handleReexportMatlabWorkbook = async () => {
    const startedEpoch = projectEpochRef.current;
    const breaks = matlabBreaks
      .split(',')
      .map((s) => Number(s.trim()))
      .filter(Number.isFinite);
    const targetDrtDir = matlabResult?.output_dir || matlabOutDir;
    const res = await exportDrtDirectoryWorkbook(
      targetDrtDir,
      'logtau',
      breaks,
      () => projectEpochRef.current === startedEpoch,
    );
    if (projectEpochRef.current !== startedEpoch) return;
    if (res) onNotify(res, 'ok');
  };

  return {
    matlabExe,
    setMatlabExe,
    drttoolsDir,
    setDrttoolsDir,
    matlabOutDir,
    setMatlabOutDir,
    matlabMethod,
    setMatlabMethod,
    matlabLambda,
    setMatlabLambda,
    matlabCoeff,
    setMatlabCoeff,
    matlabInductance,
    setMatlabInductance,
    matlabBreaks,
    setMatlabBreaks,
    matlabResult,
    setMatlabResult,
    handleRunMatlabDrt,
    handleReexportMatlabWorkbook,
  };
}

export type MatlabDrtBridgeState = ReturnType<typeof useMatlabDrtBridge>;
