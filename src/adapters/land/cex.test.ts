import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeLandCex, parseLandCex } from './cex';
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
});
