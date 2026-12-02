import { fileBaseName, formatCompactNumber } from '../../components/formatters';
import { spectrumContentSignature, spectrumKey } from '../../eis/spectrumState';
import type { NativeDrtResult, SpectrumData } from '../../eis/types';

export type EisSubTab = 'single' | 'batch' | 'drt';
export type DrtEngineMode = 'native' | 'matlab';
export type BottomChartTab = 'residual' | 'bode' | 'linkk' | 'table';

export interface NativeDrtEntry {
  identity: string;
  key: string;
  result: NativeDrtResult;
}

export const fmtEisVal = (v: number | undefined | null, digits = 4): string =>
  formatCompactNumber(v, digits, 1e-3, 1e5);

export const shortEisName = fileBaseName;

export function spectrumDrtIdentity(sp: SpectrumData): string {
  return `${spectrumKey(sp)}#${spectrumContentSignature(sp)}`;
}
