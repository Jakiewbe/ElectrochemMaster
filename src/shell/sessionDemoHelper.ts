import { fitBatchSpectra } from '../eis/bridge';
import { buildOperandoDemoBundle } from '../eis/metadata';
import {
  defaultSpectrumSettings,
  mergeSafeFitResults,
  serializeSpectrumSettings,
  spectrumContentSignature,
  spectrumKey,
} from '../eis/spectrumState';
import type { CCCurve, EisSpectrumSettings, FitOutcome, SpectrumData } from '../eis/types';

export interface OperandoDemoPrepared {
  spectra: SpectrumData[];
  ccCurves: CCCurve[];
  demoSettings: Record<string, EisSpectrumSettings>;
  submittedSignatures: Record<string, string>;
  submittedContentSignatures: Record<string, string>;
}

export function prepareOperandoDemoSession(): OperandoDemoPrepared {
  const demo = buildOperandoDemoBundle();
  const demoSettings: Record<string, EisSpectrumSettings> = {};
  const submittedSignatures: Record<string, string> = {};
  const submittedContentSignatures: Record<string, string> = {};
  for (const sp of demo.spectra) {
    const k = spectrumKey(sp);
    demoSettings[k] = {
      ...defaultSpectrumSettings(),
      modelKey: 'zview_double_rq_qrwo',
    };
    submittedSignatures[k] = serializeSpectrumSettings(demoSettings[k]);
    submittedContentSignatures[k] = spectrumContentSignature(sp);
  }
  return {
    spectra: demo.spectra,
    ccCurves: demo.ccCurves,
    demoSettings,
    submittedSignatures,
    submittedContentSignatures,
  };
}

export async function runOperandoDemoTauriFit(params: {
  prepared: OperandoDemoPrepared;
  liveSpectra: SpectrumData[];
  currentFits: Record<string, FitOutcome>;
  currentDirty: Record<string, boolean>;
  currentSettingsByKey: Record<string, EisSpectrumSettings>;
  isStillValid: () => boolean;
}): Promise<{ nextFits: Record<string, FitOutcome>; nextDirty: Record<string, boolean> } | null> {
  const { prepared, isStillValid } = params;
  const batch = await fitBatchSpectra(prepared.spectra, 'zview_double_rq_qrwo');
  if (!isStillValid()) return null;
  const activeKeys = new Set(params.liveSpectra.map(spectrumKey));
  const currentSpectraByKey = Object.fromEntries(
    params.liveSpectra.map((s) => [spectrumKey(s), s]),
  );
  const incoming = batch.items
    .map((it, idx) => ({
      key: prepared.spectra[idx] ? spectrumKey(prepared.spectra[idx]) : '',
      fit: it.fit,
      error: it.error,
      clearDirtyToFalse: false,
    }))
    .filter((it) => it.key !== '');
  const merged = mergeSafeFitResults({
    activeKeys,
    currentFits: params.currentFits,
    currentDirty: params.currentDirty,
    currentErrors: {},
    currentSettingsByKey: params.currentSettingsByKey,
    submittedSignatures: prepared.submittedSignatures,
    submittedContentSignatures: prepared.submittedContentSignatures,
    currentSpectraByKey,
    preserveExistingFits: true,
    incoming,
  });
  return { nextFits: merged.nextFits, nextDirty: merged.nextDirty };
}
