import { BlobReader, BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';
import { buildOperandoDemoBundle } from './metadata';
import {
  UNIFIED_PROJECT_SCHEMA,
  type UnifiedWorkbenchStateV2,
  isUnifiedProjectFileName,
  packUnifiedWorkbenchProject,
  unpackUnifiedWorkbenchProject,
} from './unifiedProject';

describe('unified .ecproject archive', () => {
  it('detects .ecproject file extension case-insensitively', () => {
    expect(isUnifiedProjectFileName('cell-study.ecproject')).toBe(true);
    expect(isUnifiedProjectFileName('CELL.ECPROJECT')).toBe(true);
    expect(isUnifiedProjectFileName('legacy.pulselab')).toBe(false);
  });

  it('round-trips EIS, CC, point masks, coordinate overrides, and embedded .pulselab blob', async () => {
    const demo = buildOperandoDemoBundle();
    const fakePulseBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]);
    const fakePulseBlob = new Blob([fakePulseBytes], { type: 'application/zip' });

    const archiveBlob = await packUnifiedWorkbenchProject(
      {
        kind: UNIFIED_PROJECT_SCHEMA,
        version: '0.4.0',
        savedAtIso: '2026-11-18T15:00:00.000Z',
        eisSpectra: demo.spectra.slice(0, 2),
        eisFitsByKey: {},
        eisExcludedByKey: { [demo.spectra[0].metadata.file_path]: [0, 45] },
        eisSettingsByKey: {
          [demo.spectra[0].metadata.file_path]: {
            modelKey: 'zview_double_rq_qrwo',
            fMinHz: 0.5,
            fMaxHz: 80000,
            excludedIndices: [0, 45],
            manualSplits: [14, 28],
            removeInductive: true,
          },
        },
        eisDirtyByKey: { [demo.spectra[0].metadata.file_path]: true },
        eisBatchConfig: {
          mode: 'per_spectrum',
          uniformModelKey: 'auto',
          keepPerSpectrumMasks: true,
          uniformFMinHz: null,
          uniformFMaxHz: null,
          uniformRemoveInductive: true,
        },
        ccCurves: demo.ccCurves,
        voltageOverrides: { [demo.spectra[0].metadata.file_path]: '3.12' },
        tempOverrides: { [demo.spectra[0].metadata.file_path]: '25' },
        eisDerivedByKey: {
          [demo.spectra[0].metadata.file_path]: {
            subView: 'warburg',
            areaValue: '1.54',
          },
        },
        conductivityArrhenius: {
          form: 'ln_sigma_t',
          thicknessValue: '420',
        },
      },
      fakePulseBlob,
    );

    expect(archiveBlob.size).toBeGreaterThan(200);

    const restored = await unpackUnifiedWorkbenchProject(archiveBlob);
    expect(restored.workbench.kind).toBe(UNIFIED_PROJECT_SCHEMA);
    expect(restored.workbench.eisSpectra).toHaveLength(2);
    expect(restored.workbench.ccCurves).toHaveLength(1);
    expect(restored.workbench.eisExcludedByKey[demo.spectra[0].metadata.file_path]).toEqual([0, 45]);
    expect(
      restored.workbench.eisSettingsByKey?.[demo.spectra[0].metadata.file_path]?.manualSplits,
    ).toEqual([14, 28]);
    expect(restored.workbench.eisDirtyByKey?.[demo.spectra[0].metadata.file_path]).toBe(true);
    expect(restored.workbench.eisBatchConfig?.mode).toBe('per_spectrum');
    expect(restored.workbench.voltageOverrides[demo.spectra[0].metadata.file_path]).toBe('3.12');
    expect(restored.workbench.tempOverrides[demo.spectra[0].metadata.file_path]).toBe('25');
    expect(
      restored.workbench.eisDerivedByKey?.[demo.spectra[0].metadata.file_path]?.areaValue,
    ).toBe('1.54');
    expect(restored.workbench.conductivityArrhenius?.form).toBe('ln_sigma_t');
    expect(restored.pulseArchiveBlob).not.toBeNull();
    expect(restored.recoveryWarning).toBeUndefined();
    const pulseRestoredBytes = new Uint8Array(await restored.pulseArchiveBlob!.arrayBuffer());
    expect(Array.from(pulseRestoredBytes)).toEqual(Array.from(fakePulseBytes));
  });

  it('compresses JSON payload noticeably and rescues truncated archives missing EOCD (deflate and store)', async () => {
    const demo = buildOperandoDemoBundle();
    const state: UnifiedWorkbenchStateV2 = {
      kind: UNIFIED_PROJECT_SCHEMA,
      version: '0.4.0',
      savedAtIso: '2026-11-20T04:33:52.243Z',
      eisSpectra: demo.spectra,
      eisFitsByKey: {},
      eisExcludedByKey: {},
      ccCurves: demo.ccCurves,
      voltageOverrides: { [demo.spectra[0].metadata.file_path]: '3.10' },
      tempOverrides: {},
    };
    const fakePulse = Uint8Array.from({ length: 20_000 }, (_, i) => (i * 13) & 0xff);

    // 1. Default DEFLATE archive shrunk vs raw JSON and recovers when truncated inside pulse entry
    const compressedBlob = await packUnifiedWorkbenchProject(state, new Blob([fakePulse]));
    const rawJsonBytes = new TextEncoder().encode(JSON.stringify(state)).length;
    expect(compressedBlob.size).toBeLessThan(rawJsonBytes + fakePulse.length);

    const cutCompressed = compressedBlob.slice(0, compressedBlob.size - 4096);
    const rescuedDeflate = await unpackUnifiedWorkbenchProject(cutCompressed);
    expect(rescuedDeflate.workbench.eisSpectra).toHaveLength(demo.spectra.length);
    expect(rescuedDeflate.workbench.ccCurves).toHaveLength(demo.ccCurves.length);
    expect(rescuedDeflate.workbench.voltageOverrides[demo.spectra[0].metadata.file_path]).toBe('3.10');
    expect(rescuedDeflate.pulseArchiveBlob).toBeNull();
    expect(rescuedDeflate.recoveryWarning).toBeDefined();

    // 2. Legacy uncompressed (method 0) archive truncated mid-pulse also recovers cleanly
    const legacyWriter = new ZipWriter(new BlobWriter('application/zip'), {
      useWebWorkers: false,
      compressionMethod: 0,
      useCompressionStream: false,
    });
    await legacyWriter.add('workbench-state.json', new TextReader(JSON.stringify(state)));
    await legacyWriter.add('pulse-archive.pulselab', new Blob([fakePulse]).stream());
    const legacyBlob = await legacyWriter.close();

    const cutLegacy = legacyBlob.slice(0, legacyBlob.size - 5000);
    const rescuedStore = await unpackUnifiedWorkbenchProject(cutLegacy);
    expect(rescuedStore.workbench.eisSpectra).toHaveLength(demo.spectra.length);
    expect(rescuedStore.pulseArchiveBlob).toBeNull();
    expect(rescuedStore.recoveryWarning).toBeDefined();

    // 3. Garbage non-ZIP or corrupted header without workbench entry still rejects cleanly
    await expect(
      unpackUnifiedWorkbenchProject(new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4])])),
    ).rejects.toThrow();

    // 4. Mismatched parallel spectrum arrays in persisted JSON are sanitized to common length (B11)
    const mismatchedState: UnifiedWorkbenchStateV2 = {
      ...state,
      eisSpectra: [
        {
          ...demo.spectra[0],
          freq_hz: [1000, 100, 10, 1],
          z_real_ohm: [5, 10],
          z_imag_ohm: [-1, -2, -3],
          z_mod_ohm: [],
          phase_deg: [],
        },
      ],
    };
    const mmBlob = await packUnifiedWorkbenchProject(mismatchedState, null);
    const mmUnpacked = await unpackUnifiedWorkbenchProject(mmBlob);
    const sp0 = mmUnpacked.workbench.eisSpectra[0];
    expect(sp0.freq_hz).toHaveLength(2);
    expect(sp0.z_real_ohm).toHaveLength(2);
    expect(sp0.z_imag_ohm).toHaveLength(2);
    expect(sp0.z_mod_ohm).toHaveLength(2);
    expect(sp0.phase_deg).toHaveLength(2);
  });
});
