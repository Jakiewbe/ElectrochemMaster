import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  landCexCurrentResolutionEvidence,
  normalizeLandCex,
  parseLandCex,
  resolveCurrentRangeMa,
} from './cex';
import {
  buildNewareDcrEvents,
  buildNewareGittPulses,
  classifyNewareProfile,
} from '../neware/events';
import { buildNewareCfxGitt1200sProfile } from '../neware/gitt1200sProfile';
import { analyzeGittPulse } from '../../science/gitt';
import { createCf1MaterialPreset } from '../../science/material';
import voltageRangeOracle from '../../../tests/fixtures/land-voltage-ranges-v1.json';
import {
  analyzeNewareDataset,
  resolveNewareMeasurementResolution,
  type WorkbenchSettings,
} from '../../app/analyze';

const externalDcrCexPath = process.env.ECM_TEST_CEX_DCR_PATH ?? '';
const externalGittCexPath = process.env.ECM_TEST_CEX_GITT_PATH ?? '';
const realDcrCexAvailable = externalDcrCexPath !== '' && existsSync(externalDcrCexPath);
const realGittCexAvailable = externalGittCexPath !== '' && existsSync(externalGittCexPath);
const realCexFilesAvailable = realDcrCexAvailable && realGittCexAvailable;

function cexAnalysisSettings(): WorkbenchSettings {
  return {
    electrodeDiameterCm: 1.2,
    electrodeDiameterStandardUncertaintyCm: null,
    activeMassStandardUncertaintyG: null,
    currentResolutionA: null,
    voltageResolutionV: null,
    material: createCf1MaterialPreset(),
    initialSocPct: null,
    initialSocSource: 'unknown',
    datasetStartsAtFreshCell: false,
  };
}

function voltageCodeToBytes(code: number): number[] {
  return [code & 0xff, (code >>> 8) & 0xff];
}

function float32Bytes(value: number): number[] {
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setFloat32(0, value, true);
  return [...new Uint8Array(buffer)];
}

function syntheticCex(): Uint8Array {
  const bytes = new Uint8Array(0x1c0);
  bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
  bytes.set(float32Bytes(0.001), 0x1c);
  bytes[0x18] = 6;
  bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x100);
  bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x140);
  bytes[0x149] = 5;
  bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x180);
  bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x1c0 - 16);

  const writeRow = (offset: number, timeTick: number, voltageCode: number, currentCode: number, capacityRaw: number) => {
    const view = new DataView(bytes.buffer);
    view.setUint32(offset, timeTick, true);
    const voltageBytes = voltageCodeToBytes(voltageCode);
    bytes.set(voltageBytes, offset + 4);
    view.setInt16(offset + 6, currentCode, true);
    bytes.set(float32Bytes(capacityRaw), offset + 8);
    bytes.set(float32Bytes(capacityRaw * 3), offset + 12);
  };

  writeRow(0x110, 2, 0x4369, 0, 0);
  writeRow(0x120, 1000, 0x4368, 0, 0);
  writeRow(0x130, 1050, 0x4368, 0, 0);
  writeRow(0x150, 1100, 0x4369, -100, 0);
  writeRow(0x160, 2100, 0x4302, -100, 2.7777778e-6);
  writeRow(0x170, 3100, 0x4302, -100, 5.5555556e-6);
  writeRow(0x190, 3200, 0x4302, 0, 5.5555556e-6);
  writeRow(0x1a0, 4200, 0x4302, 0, 5.5555556e-6);
  return bytes;
}

function syntheticCexWith10MaRange(): Uint8Array {
  const bytes = syntheticCex();
  bytes[0x189] = 4;
  new DataView(bytes.buffer).setInt16(0x196, -3394, true);
  return bytes;
}

describe('LAND CEX adapter', () => {
  it.each(voltageRangeOracle.files)('matches official $voltageRangeV V range records from $fileName', (fixture) => {
    const chunks = [Buffer.from(fixture.headerHex, 'hex')];
    const expected: number[] = [];
    for (const segment of fixture.segments) {
      chunks.push(Buffer.from(segment.markerHex, 'hex'));
      for (const record of segment.records) {
        chunks.push(Buffer.from(record.recordHex, 'hex'));
        expected.push(record.voltageV);
      }
    }
    chunks.push(Buffer.from('ccccffff330000000000000000000000', 'hex'));
    const parsed = parseLandCex(Buffer.concat(chunks));
    expect(parsed.metadata.voltageRangeV).toBe(fixture.voltageRangeV);
    expect(parsed.records).toHaveLength(expected.length);
    parsed.records.forEach((record, index) => {
      expect(Math.abs(record.voltageV - expected[index])).toBeLessThan(1.3e-7);
    });
  });

  it('rejects an unsupported voltage range instead of assigning the 6 V conversion', () => {
    const bytes = syntheticCex();
    bytes[0x18] = 7;
    expect(() => parseLandCex(bytes)).toThrow('land_cex_voltage_range_unrecognized:7');
  });

  it('parses the confirmed LAND record time, voltage-code, phase, and capacity fields', async () => {
    const parsed = await parseLandCex(syntheticCex());
    expect(parsed.records).toHaveLength(8);
    expect(parsed.records.map((record) => record.timeTick)).toEqual([2, 1000, 1050, 1100, 2100, 3100, 3200, 4200]);
    expect(parsed.records[0].voltageV).toBeCloseTo(17257 / 5376, 8);
    expect(parsed.records[3].rawCurrentCode).toBeLessThan(0);
    expect(parsed.metadata.activeMassMg).toBeCloseTo(1.0, 6);
  });

  it('normalizes contiguous rest and loaded segments without changing science-core algorithms', async () => {
    const dataset = await normalizeLandCex(syntheticCex(), 'synthetic.cex');
    expect(dataset.rows.map((row) => row.canonicalStepType)).toEqual([
      'rest',
      'rest',
      'rest',
      'discharge',
      'discharge',
      'discharge',
      'rest',
      'rest',
    ]);
    expect(dataset.rows[3].currentA).toBeLessThan(0);
    expect(dataset.rows[3].currentA).toBeCloseTo(-100 / 32_256_000, 15);
    expect(dataset.rows[4].elapsedTimeS).toBeCloseTo(20.98, 8);
    expect(dataset.rows[4].dischargeCapacityAh).toBeCloseTo(2.7777778e-6, 13);
    expect(dataset.metadata.parserProfileId).toBe('land-cex-binary-v1');
    expect(dataset.warnings.some((warning) => warning.includes('provisional'))).toBe(true);
  });

  it('exposes the official LAND raw-current-code scale to the science core', async () => {
    const dataset = await normalizeLandCex(syntheticCex(), 'synthetic.cex');
    const resolution = resolveNewareMeasurementResolution(dataset, {
      currentResolutionA: null,
      voltageResolutionV: null,
    });
    expect(resolution.currentA.value).toBeCloseTo(1 / 32_256_000, 15);
    expect(resolution.currentA.basisValue).toBe(32_256_000);
    expect(resolution.currentA.source).toBe('vendor_oracle_validated_raw_code_lsb');
    expect(resolution.currentA.provisional).toBe(true);
  });

  it('decodes each loaded row using its LAND current-range code', async () => {
    const dataset = await normalizeLandCex(syntheticCexWith10MaRange(), 'dual-range.cex');
    expect(dataset.metadata.currentRangeMa).toBe(10);
    expect(dataset.rows[3].currentA).toBeCloseTo(-100 / 32_256_000, 15);
    expect(dataset.rows[6].currentA).toBeCloseTo(-3394 / 3_225_600, 12);

    const resolution = resolveNewareMeasurementResolution(dataset, {
      currentResolutionA: null,
      voltageResolutionV: null,
    });
    expect(resolution.currentA.value).toBeCloseTo(1 / 3_225_600, 15);
  });

  it.skipIf(!realCexFilesAvailable)('reads external CEX files with monotonic records when configured via env vars', async () => {
    const files = [externalDcrCexPath, externalGittCexPath];
    for (const file of files) {
      const dataset = await normalizeLandCex(readFileSync(file), file);
      expect(dataset.rows.length).toBeGreaterThan(10);
      expect(dataset.rows.every((row, index) => index === 0 || row.elapsedTimeS >= dataset.rows[index - 1].elapsedTimeS)).toBe(true);
      expect(dataset.rows.every((row) => row.voltageV >= 0 && row.voltageV < 5)).toBe(true);
    }
  });

  it.skipIf(!realCexFilesAvailable)('classifies external CEX files and feeds them into event builders without changing formulas', async () => {
    const dcr = await normalizeLandCex(readFileSync(externalDcrCexPath), 'sample-dcr.cex');
    const gitt = await normalizeLandCex(readFileSync(externalGittCexPath), 'sample-gitt.cex');
    expect(classifyNewareProfile(dcr).vendorProfileId).toBe('land-cex-dcr-v1');
    expect(classifyNewareProfile(gitt).vendorProfileId).toBe('land-cex-gitt-v1');
    expect(buildNewareDcrEvents(dcr).length).toBeGreaterThan(0);
    expect(buildNewareGittPulses(gitt, createCf1MaterialPreset(), 1.2).length).toBeGreaterThan(0);

    const gittAnalysis = analyzeNewareDataset(gitt, cexAnalysisSettings());
    expect(gittAnalysis.gittResults.some((result) => result.metricValueCm2PerS !== null)).toBe(true);

    const dcrAnalysis = analyzeNewareDataset(dcr, cexAnalysisSettings());
    expect(dcrAnalysis.dcrResults.some((result) => result.resistanceOhm !== null)).toBe(true);
  }, 30_000);

  it('retains 0x33 continuation discharge chunks ending at 0.0000 V and inherits step currentRangeCode until a 0x44 step boundary', async () => {
    const bytes = new Uint8Array(0x1f0);
    bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
    bytes[0x18] = 6;
    // 0x22 step-start chunk on 1 mA range (code 5)
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x100);
    bytes[0x109] = 5;
    // 0x33 continuation chunk of the same discharge step ending at 0.0000 V (voltageCode = 0)
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x130);
    bytes[0x139] = 0x20;
    // Trailing end marker
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x170);

    const view = new DataView(bytes.buffer);
    const putRow = (offset: number, tick: number, vCode: number, iCode: number, cap: number) => {
      view.setUint32(offset, tick, true);
      view.setUint16(offset + 4, vCode, true);
      view.setInt16(offset + 6, iCode, true);
      view.setFloat32(offset + 8, cap, true);
      view.setFloat32(offset + 12, cap * 2.5, true);
    };

    putRow(0x110, 100, 16000, -2680, 1e-4);
    putRow(0x120, 200, 12000, -2680, 2e-4);
    putRow(0x140, 300, 4000, -2679, 5e-4);
    putRow(0x150, 400, 1, -2679, 8e-4);
    putRow(0x160, 500, 0, -2679, 9e-4);

    const normalized = await normalizeLandCex(bytes, 'continuation-0v.cex');
    expect(normalized.rows).toHaveLength(5);
    expect(normalized.rows[2].currentA).toBeCloseTo(-2679 / 32_256_000, 15);
    expect(normalized.rows[4].voltageV).toBe(0);
    expect(normalized.rows[4].elapsedTimeS).toBeCloseTo(4, 8);

    // If a 0x44 step separator resets activeCurrentRangeCode before a 0x33 chunk with non-zero current, reject cleanly
    const broken = bytes.slice();
    broken.set([0xcc, 0xcc, 0xff, 0xff, 0x44], 0x130);
    broken.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x140);
    expect(() => parseLandCex(broken)).toThrow('land_cex_current_range_code_unrecognized:missing');
  });

  it('decodes decimal current-range codes 1, 2, 3, 6, and 7 and rejects unrecognized non-zero codes', async () => {
    const cases = [
      { code: 1, expectedRangeMa: 10_000, rawCode: -1612, countsPerAmp: 3_225.6 },
      { code: 2, expectedRangeMa: 1_000, rawCode: -3225, countsPerAmp: 32_256 },
      { code: 3, expectedRangeMa: 100, rawCode: -6451, countsPerAmp: 322_560 },
      { code: 6, expectedRangeMa: 0.1, rawCode: -1000, countsPerAmp: 322_560_000 },
      { code: 7, expectedRangeMa: 0.01, rawCode: -500, countsPerAmp: 3_225_600_000 },
    ] as const;

    for (const item of cases) {
      expect(resolveCurrentRangeMa(item.code)).toBe(item.expectedRangeMa);
      const evidence = landCexCurrentResolutionEvidence(item.expectedRangeMa);
      expect(evidence.source).toBe('vendor_profile_declared');
      expect(evidence.provisional).toBe(true);
      expect(evidence.message).toContain(
        'decade-scaled from LANDdt-validated 1 mA / 10 mA code table; direct vendor export fixture pending for this range',
      );
      expect(evidence.basisValue).toBe(item.countsPerAmp);
      expect(evidence.value).toBeCloseTo(1 / item.countsPerAmp, 15);

      const bytes = syntheticCex();
      bytes[0x149] = item.code;
      bytes[0x189] = item.code;
      new DataView(bytes.buffer).setInt16(0x156, item.rawCode, true);
      const dataset = await normalizeLandCex(bytes, `range-${item.code}.cex`);
      expect(dataset.metadata.currentRangeMa).toBe(item.expectedRangeMa);
      expect(dataset.rows[3].currentA).toBeCloseTo(item.rawCode / item.countsPerAmp, 15);
    }

    const validated10Ma = landCexCurrentResolutionEvidence(10);
    expect(validated10Ma.source).toBe('vendor_oracle_validated_raw_code_lsb');
    expect(validated10Ma.provisional).toBe(true);
    const validated1Ma = landCexCurrentResolutionEvidence(1);
    expect(validated1Ma.source).toBe('vendor_oracle_validated_raw_code_lsb');
    expect(validated1Ma.provisional).toBe(true);

    expect(resolveCurrentRangeMa(null)).toBeNull();
    expect(resolveCurrentRangeMa(99)).toBeNull();
    const invalidBytes = syntheticCex();
    invalidBytes[0x149] = 99;
    expect(() => parseLandCex(invalidBytes)).toThrow('land_cex_current_range_code_unrecognized:99');
  });

  it('rejects a file without validated CEX data rows', async () => {
    const bytes = syntheticCex();
    bytes.fill(0, 0x100);
    expect(() => parseLandCex(bytes)).toThrow(
      'land_cex_contains_no_valid_records',
    );
  });

  it('rejects a truncated header before reading the voltage range', () => {
    expect(() => parseLandCex(new Uint8Array([0x10, 0x11, 0x09, 0x88]))).toThrow(
      'land_cex_voltage_range_missing',
    );
  });

  it('sets stepElapsedTimeTicks to null on an unrecorded step gap and splits same-polarity current steps cleanly', async () => {
    // Construct a CEX DCR file where Rest ends at 30.00 s (tick 3000) and the first loaded discharge sample arrives at 31.00 s (tick 3100),
    // followed by 35.00 s (tick 3500) and 36.00 s (tick 3600), and then a larger same-polarity discharge step (-1100 raw counts).
    const bytes = new Uint8Array(0x260);
    bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
    bytes[0x18] = 6;
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x100);
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x130);
    bytes[0x139] = 5; // 1 mA range -> 32256 counts/mA
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x170);
    bytes[0x179] = 5;
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x1b0);
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x1e0);

    const view = new DataView(bytes.buffer);
    const putRow = (offset: number, tick: number, vCode: number, iCode: number, cap: number) => {
      view.setUint32(offset, tick, true);
      view.setUint16(offset + 4, vCode, true);
      view.setInt16(offset + 6, iCode, true);
      view.setFloat32(offset + 8, cap, true);
      view.setFloat32(offset + 12, cap * 3, true);
    };

    const restVCode = Math.round(3.7 * 5376);
    const pulse31VCode = Math.round(3.64 * 5376);
    const pulse35VCode = Math.round(3.63 * 5376);
    const pulse36VCode = Math.round(3.62 * 5376);
    const largePulseVCode = Math.round(3.55 * 5376);

    putRow(0x110, 0, restVCode, 0, 0);
    putRow(0x120, 3000, restVCode, 0, 0); // Rest ends at 30.00 s
    putRow(0x140, 3100, pulse31VCode, -1000, 1e-6); // Unrecorded 1 s gap -> arrives at 31.00 s
    putRow(0x150, 3500, pulse35VCode, -1000, 5e-6); // Absolute 35.00 s (4 s after first sample)
    putRow(0x160, 3600, pulse36VCode, -1000, 6e-6); // Absolute 36.00 s (5 s after first sample)
    putRow(0x180, 3600, largePulseVCode, -2000, 7e-6); // Larger discharge step at exact boundary
    putRow(0x190, 4000, largePulseVCode, -2000, 9e-6);
    putRow(0x1c0, 4100, restVCode, 0, 9e-6);
    putRow(0x1d0, 5000, restVCode, 0, 9e-6);

    const dataset = await normalizeLandCex(bytes, 'gap_and_multistep_dcir.cex');
    // Step split cleanly across same-polarity -1000 -> -2000 discharge steps
    expect(dataset.rows[2].analysisStepId).toBe('land-step-1');
    expect(dataset.rows[5].analysisStepId).toBe('land-step-2');
    // Unrecorded 1 s transition gap makes stepElapsedTimeTicks null
    expect(dataset.rows[2].stepElapsedTimeTicks).toBeNull();
    expect(dataset.rows[3].stepElapsedTimeTicks).toBeNull();
    expect(dataset.rows[4].stepElapsedTimeTicks).toBeNull();

    const [firstEvent] = buildNewareDcrEvents(dataset, { protocolOverride: 'dcr' });
    // Force single-pulse view to verify transitionLatencyKnown and DCR_5s guarding
    const singlePulseEvent = buildNewareDcrEvents({
      ...dataset,
      rows: dataset.rows.filter((r) => r.analysisStepId !== 'land-step-2'),
    })[0];
    expect(singlePulseEvent.config.transitionLatencyKnown).toBe(false);
    expect(singlePulseEvent.config.transitionTimeBasis).toBe('first_post_record');

    const { analyzeDcrEventV1 } = await import('../../science/dcr/analyze');
    const results = analyzeDcrEventV1(singlePulseEvent);
    const dcr5s = results.find((r) => r.requestedMetric === 'DCR_5s');
    expect(dcr5s?.calculationState).toBe('not_computable');
    expect(dcr5s?.resistanceOhm).toBeNull();
    expect(dcr5s?.qcCodes).toContain('transition_latency_exceeds_tolerance');

    const dcrFirst = results.find((r) => r.requestedMetric === 'DCR_first_sample');
    expect(dcrFirst?.calculationState).toBe('computed');
    expect(dcrFirst?.qcStatus).toBe('review');
    expect(firstEvent).toBeDefined();
  });

  it('preserves GITT pulse continuity across 0x22 range switches at matched physical current and 1-sample 0x33 current glitches', async () => {
    const bytes = new Uint8Array(0x280);
    bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
    bytes[0x18] = 6;
    // Chunk 0x100 (0x33): Pre-rest 0..60s (0, 6000)
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x100);
    // Chunk 0x130 (0x22 range 4 = 10 mA): Discharge -1.00 mA (-3225 counts) at 60s
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x130);
    bytes[0x139] = 4;
    // Chunk 0x160 (0x22 range 5 = 1 mA): Range switch keeping SAME physical -1.00 mA (-32256 counts) + one glitch sample + recovery
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x160);
    bytes[0x169] = 5;
    // Chunk 0x1b0 (0x33): Continuation at -32256
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x1b0);
    // Chunk 0x1e0 (0x22): Post-rest 360..1560s
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x1e0);

    const view = new DataView(bytes.buffer);
    const putRow = (offset: number, tick: number, vCode: number, iCode: number, cap: number) => {
      view.setUint32(offset, tick, true);
      view.setUint16(offset + 4, vCode, true);
      view.setInt16(offset + 6, iCode, true);
      view.setFloat32(offset + 8, cap, true);
      view.setFloat32(offset + 12, cap * 3, true);
    };

    const restV = Math.round(3.8 * 5376);
    const pV = (v: number) => Math.round(v * 5376);
    putRow(0x110, 0, restV, 0, 0);
    putRow(0x120, 6000, restV, 0, 0);
    putRow(0x140, 6000, pV(3.75), -3225, 0); // -1.00 mA on 10 mA range
    putRow(0x150, 9000, pV(3.73), -3225, 8.33e-6);
    putRow(0x170, 12000, pV(3.71), -32256, 1.66e-5); // range switched to 1 mA, SAME physical current (~ -1.00 mA)
    putRow(0x180, 15000, pV(3.69), -32700, 2.5e-5);
    // Chunk 0x190 would be extra; wait let's put spike + recovery in 0x190..0x1a0 using 0x33
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x190);
    // Realign chunk 0x1b0 after 0x190: wait 0x160 + 16*3 = 0x190, so put 2 rows in 0x190 (0x1a0, 0x1b0) and post-rest at 0x1c0?
    // Even cleaner: reuse 0x1b0 by only having 2 rows in 0x160 (0x170, 0x180), then 0x1b0 needs marker at 0x190 (wait parser stops at next marker offset):
    // Let's write contiguous markers: 0x190 (0x33) -> 2 rows at 0x1a0, 0x1b0 -> end marker 0x1e0 at 0x1c0.. wait let's overwrite cleanly below
    putRow(0x1a0, 18000, pV(3.67), -16000, 3.33e-5); // isolated 1-sample glitch inside 0x33
    putRow(0x1b0, 21000, pV(3.66), -32256, 4.16e-5); // immediate recovery back to -1.00 mA
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x1c0);
    bytes.fill(0, 0x1c5, 0x1d0);
    putRow(0x1d0, 21000, pV(3.70), 0, 4.16e-5);
    putRow(0x1e0, 81000, pV(3.74), 0, 4.16e-5);
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x1f0);

    const dataset = await normalizeLandCex(bytes.slice(0, 0x200), 'cex_range_switch_gitt.cex');
    expect(classifyNewareProfile(dataset).analysisKind).toBe('gitt');
    const pulses = buildNewareGittPulses(dataset, createCf1MaterialPreset(), 1.2, { activeMassGOverride: 0.002 });
    expect(pulses).toHaveLength(1);
    expect(pulses[0].pulseRows).toHaveLength(6);
  });

  it('uses step-scoped LAND CEX current-range resolution so a 5 uA pulse in a mixed 10 mA + 10 uA file passes >= 20 LSB resolution check', async () => {
    const bytes = new Uint8Array(0x200);
    bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
    bytes[0x18] = 6;
    // Chunk 0x100 (0x22 range 4 = 10 mA): Conditioning discharge -5 mA
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x100);
    bytes[0x109] = 4;
    // Chunk 0x130 (0x22): Rest
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x130);
    // Chunk 0x160 (0x22 range 7 = 10 uA, 3,225,600,000 counts/A): 5 uA pulse = -16128 raw counts
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x160);
    bytes[0x169] = 7;
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x190);

    const view = new DataView(bytes.buffer);
    const putRow = (offset: number, tick: number, vCode: number, iCode: number, cap: number) => {
      view.setUint32(offset, tick, true);
      view.setUint16(offset + 4, vCode, true);
      view.setInt16(offset + 6, iCode, true);
      view.setFloat32(offset + 8, cap, true);
      view.setFloat32(offset + 12, cap * 3, true);
    };

    const pV = (v: number) => Math.round(v * 5376);
    putRow(0x110, 0, pV(3.8), -16128, 0); // -5 mA on 10 mA range
    putRow(0x120, 6000, pV(3.7), -16128, 1e-4);
    putRow(0x140, 6000, pV(3.75), 0, 1e-4); // Rest
    putRow(0x150, 12000, pV(3.75), 0, 1e-4);
    putRow(0x170, 12000, pV(3.72), -16128, 1e-4); // -5 uA on 10 uA range (~16128 counts!)
    putRow(0x180, 14000, pV(3.68), -16128, 1.01e-4);

    const dataset = await normalizeLandCex(bytes.slice(0, 0x1a0), 'mixed_10ma_10ua_dcir.cex');
    expect(dataset.metadata.currentRangeMa).toBe(10);
    expect(dataset.stepCurrentRangeMaByStepId?.['land-step-2']).toBe(0.01);

    const settings = cexAnalysisSettings();
    const analysis = analyzeNewareDataset(dataset, { ...settings, protocolOverride: 'dcr' });
    const dcrFirst = analysis.dcrResults.find((r) => r.eventId.endsWith(':land-step-2') && r.requestedMetric === 'DCR_first_sample');
    expect(dcrFirst).toBeDefined();
    expect(dcrFirst?.qcCodes).not.toContain('delta_current_below_resolution_requirement');
    expect(dcrFirst?.currentResolutionRatio).toBeCloseTo(16128, 0);
  });

  it('preserves 6-point GITT continuity when an isolated 0x33 glitch hits 0 mA or flips polarity', async () => {
    for (const glitchCode of [0, 1000]) {
      const bytes = new Uint8Array(0x200);
      bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
      bytes[0x18] = 6;
      bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x100);
      bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x130);
      bytes[0x139] = 5; // 1 mA
      bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x160);
      bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x1b0);
      bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x1e0);

      const view = new DataView(bytes.buffer);
      const putRow = (offset: number, tick: number, vCode: number, iCode: number, cap: number) => {
        view.setUint32(offset, tick, true);
        view.setUint16(offset + 4, vCode, true);
        view.setInt16(offset + 6, iCode, true);
        view.setFloat32(offset + 8, cap, true);
        view.setFloat32(offset + 12, cap * 3, true);
      };
      const pV = (v: number) => Math.round(v * 5376);
      putRow(0x110, 0, pV(3.8), 0, 0);
      putRow(0x120, 6000, pV(3.8), 0, 0);
      putRow(0x140, 6000, pV(3.75), -32256, 0);
      putRow(0x150, 9000, pV(3.73), -32256, 8.33e-6);
      putRow(0x170, 12000, pV(3.71), -32256, 1.66e-5);
      putRow(0x180, 15000, pV(3.69), -32256, 2.5e-5);
      putRow(0x190, 18000, pV(3.67), glitchCode, 3.33e-5); // isolated 0 mA or positive sign flip in 0x33
      putRow(0x1a0, 21000, pV(3.66), -32256, 4.16e-5);
      putRow(0x1c0, 21000, pV(3.70), 0, 4.16e-5);
      putRow(0x1d0, 81000, pV(3.74), 0, 4.16e-5);

      const ds = await normalizeLandCex(bytes.slice(0, 0x1f0), `glitch_${glitchCode}.cex`);
      expect(classifyNewareProfile(ds).analysisKind).toBe('gitt');
      const pulses = buildNewareGittPulses(ds, createCf1MaterialPreset(), 1.2, { activeMassGOverride: 0.002 });
      expect(pulses).toHaveLength(1);
      expect(pulses[0].pulseRows).toHaveLength(6);
    }
  });

  it('keeps legacy saved LAND CEX differential latency honest, separates cache keys, and conservatively infers 1 mA step range', async () => {
    const { createAnalysisCacheKey } = await import('../../app/analysisCache');
    const bytes = new Uint8Array(0x200);
    bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
    bytes[0x18] = 6;
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x100);
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x130);
    bytes[0x139] = 5; // 1 mA -> -161 counts (~ -5 uA)
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x160);
    bytes[0x169] = 4; // 10 mA -> -3225 counts (~ -1 mA)
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x190);

    const view = new DataView(bytes.buffer);
    const putRow = (offset: number, tick: number, vCode: number, iCode: number, cap: number) => {
      view.setUint32(offset, tick, true);
      view.setUint16(offset + 4, vCode, true);
      view.setInt16(offset + 6, iCode, true);
      view.setFloat32(offset + 8, cap, true);
      view.setFloat32(offset + 12, cap * 3, true);
    };
    const pV = (v: number) => Math.round(v * 5376);
    putRow(0x110, 0, pV(3.8), 0, 0);
    putRow(0x120, 1000, pV(3.8), 0, 0); // 10.00 s
    putRow(0x140, 1010, pV(3.79), -161, 1e-7); // 10.10 s (0.10s gap), 5 uA on 1 mA range (-161 counts)
    putRow(0x150, 2000, pV(3.78), -161, 2e-7);
    putRow(0x170, 2010, pV(3.60), -3225, 1e-5); // 20.10 s, -1 mA on 10 mA range
    putRow(0x180, 3000, pV(3.50), -3225, 2e-5);

    const freshDataset = await normalizeLandCex(bytes.slice(0, 0x1a0), 'legacy_diff_cex.cex');
    // Simulate legacy saved dataset: stepElapsedTimeTicks populated at 0n & stepCurrentRangeMaByStepId missing
    const legacySavedDataset = {
      ...freshDataset,
      stepCurrentRangeMaByStepId: undefined,
      rows: freshDataset.rows.map((r) => ({ ...r, stepElapsedTimeTicks: r.stepElapsedTimeTicks ?? 0n })),
    };

    const settings = { ...cexAnalysisSettings(), protocolOverride: 'dcr' as const };
    expect(createAnalysisCacheKey(freshDataset, settings)).not.toBe(
      createAnalysisCacheKey(legacySavedDataset, settings),
    );
    const legacyEvents = buildNewareDcrEvents(legacySavedDataset, { protocolOverride: 'dcr' });
    expect(legacyEvents[0].config.transitionLatencyKnown).toBe(false);

    // Conservative lattice inference on 1 mA-encoded -5 uA pulse step yields 1 mA range -> 161 LSB (review), NOT 16.1 LSB (rejected)
    const { resolveStepScopedLandCexCurrentEvidence } = await import('../neware/normalize');
    const inferredEvidence = resolveStepScopedLandCexCurrentEvidence(legacySavedDataset, ['land-step-1']);
    expect(inferredEvidence?.basisValue).toBe(32_256_000);
  });

  it('infers per-step conservative range on legacy saved mixed-range differential DCR instead of pooling steps', async () => {
    const bytes = new Uint8Array(0x200);
    bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
    bytes[0x18] = 6;
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x100);
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x130);
    bytes[0x139] = 5; // 1 mA -> -161 counts (~ -4.99 uA)
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x160);
    bytes[0x169] = 4; // 10 mA -> -32 counts (~ -9.92 uA)
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x190);

    const view = new DataView(bytes.buffer);
    const putRow = (offset: number, tick: number, vCode: number, iCode: number, cap: number) => {
      view.setUint32(offset, tick, true);
      view.setUint16(offset + 4, vCode, true);
      view.setInt16(offset + 6, iCode, true);
      view.setFloat32(offset + 8, cap, true);
      view.setFloat32(offset + 12, cap * 3, true);
    };
    const pV = (v: number) => Math.round(v * 5376);
    putRow(0x110, 0, pV(3.8), 0, 0);
    putRow(0x120, 1000, pV(3.8), 0, 0);
    putRow(0x140, 1010, pV(3.79), -161, 1e-7);
    putRow(0x150, 2000, pV(3.78), -161, 2e-7);
    putRow(0x170, 2010, pV(3.70), -32, 3e-7);
    putRow(0x180, 3000, pV(3.60), -32, 4e-7);

    const freshDataset = await normalizeLandCex(bytes.slice(0, 0x1a0), 'legacy_mixed_diff.cex');
    const legacySavedDataset = {
      ...freshDataset,
      stepCurrentRangeMaByStepId: undefined,
      rows: freshDataset.rows.map((r) => ({ ...r, stepElapsedTimeTicks: r.stepElapsedTimeTicks ?? 0n })),
    };

    const { resolveStepScopedLandCexCurrentEvidence } = await import('../neware/normalize');
    const inferredEvidence = resolveStepScopedLandCexCurrentEvidence(legacySavedDataset, [
      'land-step-1',
      'land-step-2',
    ]);
    expect(inferredEvidence?.basisValue).toBe(3_225_600);

    const settings = { ...cexAnalysisSettings(), protocolOverride: 'dcr' as const };
    const freshBundle = analyzeNewareDataset(freshDataset, settings);
    const legacyBundle = analyzeNewareDataset(legacySavedDataset, settings);

    expect(freshBundle.dcrResults).toHaveLength(1);
    expect(legacyBundle.dcrResults).toHaveLength(1);
    expect(freshBundle.dcrResults[0].qcStatus).toBe('rejected');
    expect(legacyBundle.dcrResults[0].qcStatus).toBe('rejected');
    expect(legacyBundle.dcrResults[0].qcCodes).toContain('delta_current_resolution_ratio');
    expect(legacyBundle.dcrResults[0].currentResolutionRatio).toBeLessThan(20);
  });
});
