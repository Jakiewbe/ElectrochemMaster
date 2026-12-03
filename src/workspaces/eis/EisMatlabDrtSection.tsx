import { pickDirectoryPath, pickExecutablePath } from '../../platform/nativeFiles';
import type { MatlabDrtBridgeState } from './useMatlabDrtBridge';

export interface EisMatlabDrtSectionProps {
  spectraCount: number;
  busyText: string | null;
  matlab: MatlabDrtBridgeState;
}

export function EisMatlabDrtSection({
  spectraCount,
  busyText,
  matlab,
}: EisMatlabDrtSectionProps) {
  return (
    <>
      <label className="ecm-field">
        <span>MATLAB 可执行文件 (matlab.exe)</span>
        <div className="ecm-row-gap">
          <input
            className="ecm-input"
            value={matlab.matlabExe}
            onChange={(e) => matlab.setMatlabExe(e.target.value)}
            placeholder="C:\Program Files\MATLAB\...\bin\matlab.exe"
          />
          <button
            type="button"
            className="ecm-btn"
            onClick={async () => {
              const p = await pickExecutablePath();
              if (p) matlab.setMatlabExe(p);
            }}
          >
            浏览
          </button>
        </div>
      </label>
      <label className="ecm-field">
        <span>DRTtools 脚本目录</span>
        <div className="ecm-row-gap">
          <input
            className="ecm-input"
            value={matlab.drttoolsDir}
            onChange={(e) => matlab.setDrttoolsDir(e.target.value)}
          />
          <button
            type="button"
            className="ecm-btn"
            onClick={async () => {
              const p = await pickDirectoryPath();
              if (p) matlab.setDrttoolsDir(p);
            }}
          >
            浏览
          </button>
        </div>
      </label>
      <label className="ecm-field">
        <span>结果输出目录</span>
        <div className="ecm-row-gap">
          <input
            className="ecm-input"
            value={matlab.matlabOutDir}
            onChange={(e) => {
              matlab.setMatlabOutDir(e.target.value);
              matlab.setMatlabResult(null);
            }}
          />
          <button
            type="button"
            className="ecm-btn"
            onClick={async () => {
              const p = await pickDirectoryPath();
              if (p) {
                matlab.setMatlabOutDir(p);
                matlab.setMatlabResult(null);
              }
            }}
          >
            浏览
          </button>
        </div>
      </label>
      <div className="ecm-two-col">
        <label className="ecm-field">
          <span>计算方法</span>
          <select
            className="ecm-select"
            value={matlab.matlabMethod}
            onChange={(e) => matlab.setMatlabMethod(e.target.value)}
          >
            <option value="simple">标准法 (Tikhonov RBF)</option>
            <option value="credit">贝叶斯置信区间</option>
            <option value="bht">Bayesian Hilbert (BHT)</option>
            <option value="peak">峰拟合分析</option>
          </select>
        </label>
        <label className="ecm-field">
          <span>电感处理</span>
          <select
            className="ecm-select"
            value={matlab.matlabInductance}
            onChange={(e) => matlab.setMatlabInductance(Number(e.target.value))}
          >
            <option value={1}>保留电感</option>
            <option value={2}>忽略电感</option>
            <option value={3}>去除高频电感</option>
          </select>
        </label>
      </div>
      <div className="ecm-two-col">
        <label className="ecm-field">
          <span>正则化 λ</span>
          <input
            className="ecm-input"
            value={matlab.matlabLambda}
            onChange={(e) => matlab.setMatlabLambda(e.target.value)}
          />
        </label>
        <label className="ecm-field">
          <span>FWHM Coeff</span>
          <input
            className="ecm-input"
            value={matlab.matlabCoeff}
            onChange={(e) => matlab.setMatlabCoeff(e.target.value)}
          />
        </label>
      </div>
      <label className="ecm-field">
        <span>积分分区断点 log₁₀τ (逗号分隔)</span>
        <input
          className="ecm-input"
          value={matlab.matlabBreaks}
          onChange={(e) => matlab.setMatlabBreaks(e.target.value)}
        />
      </label>
      <div className="ecm-row-gap">
        <button
          type="button"
          className="ecm-btn ecm-btn--primary ecm-btn--grow"
          disabled={spectraCount === 0 || !!busyText}
          onClick={matlab.handleRunMatlabDrt}
        >
          运行 MATLAB DRT
        </button>
        <button
          type="button"
          className="ecm-btn"
          disabled={!matlab.matlabOutDir.trim()}
          onClick={matlab.handleReexportMatlabWorkbook}
        >
          重导三表
        </button>
      </div>
    </>
  );
}
