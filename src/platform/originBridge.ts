import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import type { FitOutcome, NativeDrtResult, SpectrumData } from '../eis/types';
import { isTauriRuntime } from './tauriRuntime';

export type OriginStylePreset = 'classic_heavy' | 'acs_modern' | 'nature_clean';

export const ORIGIN_STYLE_PRESET_OPTIONS: ReadonlyArray<{
  value: OriginStylePreset;
  label: string;
  hint: string;
}> = [
  {
    value: 'acs_modern',
    label: 'ACS / AM 现代',
    hint: 'Arial 粗体 · 2.2 pt 全框 · Okabe-Ito 高对比离散色 + 差异符号',
  },
  {
    value: 'nature_clean',
    label: 'Nature / Science 轻盈',
    hint: 'Arial 轻盈 · 1.5 pt 半开放轴 · 外指刻度 · NPG 离散色板',
  },
  {
    value: 'classic_heavy',
    label: '经典厚重 (Times)',
    hint: 'Times New Roman 粗体 · 3.0 pt 全框 · 内指刻度 · 蓝红系',
  },
];

export function parseOriginStylePreset(
  raw: string | null,
  fallback: OriginStylePreset = 'classic_heavy',
): OriginStylePreset {
  if (raw === 'classic_heavy' || raw === 'acs_modern' || raw === 'nature_clean') {
    return raw;
  }
  return fallback;
}

export async function exportEisOriginOpju(
  spectra: SpectrumData[],
  fits: Array<FitOutcome | null>,
  drtResults: NativeDrtResult[] = [],
  suggestedStem = 'ElectrochemMaster_EIS_Origin',
  plotFont?: 'Arial' | 'Times New Roman',
  stylePreset: OriginStylePreset = 'classic_heavy',
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) {
    throw new Error('Origin (.opju) 工程导出需在桌面端应用中调用本机 OriginPro。');
  }
  await invoke<void>('preflight_origin_export_cmd');
  if (shouldContinue && !shouldContinue()) return null;
  const outPath = await save({
    defaultPath: `${suggestedStem}.opju`,
    filters: [{ name: 'OriginPro Project', extensions: ['opju'] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;
  return invoke<string>('export_eis_origin_opju_cmd', {
    outputPath: outPath,
    spectra,
    fits,
    drtResults,
    plotFont: plotFont ?? null,
    stylePreset,
  });
}

export async function exportPulseOriginOpju(
  payload: Record<string, unknown>,
  suggestedStem = 'ElectrochemMaster_Pulse_Origin',
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) {
    throw new Error('Origin (.opju) 工程导出需在桌面端应用中调用本机 OriginPro。');
  }
  await invoke<void>('preflight_origin_export_cmd');
  if (shouldContinue && !shouldContinue()) return null;
  const outPath = await save({
    defaultPath: `${suggestedStem}.opju`,
    filters: [{ name: 'OriginPro Project', extensions: ['opju'] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;
  return invoke<string>('export_pulse_origin_opju_cmd', {
    outputPath: outPath,
    payload,
  });
}

export async function exportKineticsOriginOpju(
  payload: Record<string, unknown>,
  suggestedStem = 'ElectrochemMaster_Kinetics_Origin',
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) {
    throw new Error('Origin (.opju) 工程导出需在桌面端应用中调用本机 OriginPro。');
  }
  await invoke<void>('preflight_origin_export_cmd');
  if (shouldContinue && !shouldContinue()) return null;
  const outPath = await save({
    defaultPath: `${suggestedStem}.opju`,
    filters: [{ name: 'OriginPro Project', extensions: ['opju'] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;
  return invoke<string>('export_kinetics_origin_opju_cmd', {
    outputPath: outPath,
    payload,
  });
}
