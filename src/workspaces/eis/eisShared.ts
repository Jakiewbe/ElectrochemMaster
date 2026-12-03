import { fileBaseName, formatCompactNumber } from '../../components/formatters';
import { spectrumContentSignature, spectrumKey } from '../../eis/spectrumState';
import type { NativeDrtLambdaMode, NativeDrtResult, SpectrumData } from '../../eis/types';

export type EisSubTab = 'single' | 'derived' | 'batch' | 'drt';
export type DrtEngineMode = 'native' | 'matlab';
export type BottomChartTab = 'residual' | 'bode' | 'linkk' | 'table';

export interface NativeDrtEntry {
  identity: string;
  key: string;
  result: NativeDrtResult;
  optionTag?: string;
}

export const fmtEisVal = (v: number | undefined | null, digits = 4): string =>
  formatCompactNumber(v, digits, 1e-3, 1e5);

export const shortEisName = fileBaseName;

export function spectrumDrtIdentity(sp: SpectrumData): string {
  return `${spectrumKey(sp)}#${spectrumContentSignature(sp)}`;
}

export function buildDrtOptionTag(
  ppd: number,
  lambdaMode: NativeDrtLambdaMode,
  manualLambda: string,
  inductanceMode: number,
): string {
  const lamTag = lambdaMode === 'manual' ? `manual:${manualLambda.trim()}` : lambdaMode;
  return `${ppd}@${lamTag}@L${inductanceMode}`;
}

export function buildDrtCacheSignature(targets: readonly SpectrumData[], optionTag: string): string {
  return `${targets.map(spectrumDrtIdentity).join('||')}@@${optionTag}`;
}
