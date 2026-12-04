import { describe, expect, it } from 'vitest';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { parseCvFileBytes } from './cv/parseCvDataset';
import { parseLandCex } from './land/cex';
import { parseNewareNdax } from './neware/ndax';
import { parseNdc11Data } from './neware/ndc';
import { normalizeAnyPulseFile } from './normalizeAnyPulseFile';
import { parseCaTransientBytes } from './potentiostatic/parseCaTransient';
import { parsePittDataset } from './potentiostatic/parsePittDataset';
import { normalizeCyclerTabular } from './tabular/cyclerTabular';

const enc = new TextEncoder();
const BLOCK_SIZE = 4096;
const PAYLOAD_OFFSET = 132;

function makeNdc11Stream(fileType: number): Uint8Array {
  const bytes = new Uint8Array(BLOCK_SIZE * 2);
  bytes[0] = fileType;
  bytes[2] = 11;
  return bytes;
}

describe('Adapters & Binary Parsers Audit Round 4 Regression Suite', () => {
  it('B01: scales snake_case & hyphen unit headers accurately in cyclerTabular and parseCvDataset (incl. h & us)', async () => {
    const pulseCsv = enc.encode(
      'Total_Time_ms,Step-Time-ms,Voltage_mV,Current_mA,Discharge_Capacity_Ah\n' +
        '0,0,3500,0,0\n' +
        '1000,1000,3400,-10,0.002\n',
    );
    const pulseDs = await normalizeCyclerTabular(pulseCsv, 'snake_units.csv');
    expect(pulseDs.rows).toHaveLength(2);
    expect(pulseDs.rows[1].elapsedTimeS).toBeCloseTo(1.0, 9);
    expect(pulseDs.rows[1].voltageV).toBeCloseTo(3.4, 9);
    expect(pulseDs.rows[1].currentA).toBeCloseTo(-0.01, 9);
    expect(pulseDs.rows[1].dischargeCapacityAh).toBeCloseTo(0.002, 9);

    // CV with Time (h), Potential_mV, Current_mA -> 0.36 V over 0.1 h (360 s) = 1.0 mV/s (9 points >= 6)
    const cvHours = enc.encode(
      'Time (h),Potential_mV,Current_mA\n' +
        '0.000,3000,0.10\n' +
        '0.025,3090,0.25\n' +
        '0.050,3180,0.45\n' +
        '0.075,3270,0.30\n' +
        '0.100,3360,0.20\n' +
        '0.125,3270,-0.15\n' +
        '0.150,3180,-0.35\n' +
        '0.175,3090,-0.22\n' +
        '0.200,3000,-0.10\n',
    );
    const curvesH = parseCvFileBytes('cv_hours.csv', cvHours);
    expect(curvesH).toHaveLength(1);
    expect(curvesH[0].empiricalScanRateMvPerS).toBeCloseTo(1.0, 3);
    expect(curvesH[0].cycles[0].anodic.potentialV[4]).toBeCloseTo(3.36, 6);
    expect(curvesH[0].cycles[0].anodic.currentA[2]).toBeCloseTo(0.00045, 8);

    // CV with Time_us (100,000 us = 0.1 s for 0.1 V -> 1000 mV/s, 9 points >= 6)
    const cvUs = enc.encode(
      'Time_us,Potential-mV,Current-uA\n' +
        '0,3000,10\n' +
        '25000,3025,25\n' +
        '50000,3050,50\n' +
        '75000,3075,35\n' +
        '100000,3100,20\n' +
        '125000,3075,-20\n' +
        '150000,3050,-40\n' +
        '175000,3025,-25\n' +
        '200000,3000,-10\n',
    );
    const curvesUs = parseCvFileBytes('cv_microsec.csv', cvUs);
    expect(curvesUs[0].empiricalScanRateMvPerS).toBeCloseTo(1000, 1);
  });

  it('B02: treats blank/whitespace comma-CSV cells as NaN instead of 0 across CV, CA, and PITT (incl. CHI text)', () => {
    // 1. Generic CV comma CSV with blank current row
    const cvCsv = enc.encode(
      'Potential (V),Current (A)\n3.0,0.01\n3.2,   \n3.5,0.05\n3.8,0.02\n3.5,-0.04\n3.0,-0.01\n',
    );
    const cvRes = parseCvFileBytes('blank_cv.csv', cvCsv);
    expect(cvRes[0].cycles[0].potentialV).not.toContain(3.2);

    // 2. CHI CV comma text with blank cell
    const chiCv = enc.encode(
      'Cyclic Voltammetry\nScan Rate (V/s) = 0.001\nPotential/V, Current/A\n3.0, 0.01\n3.2, \n3.5, 0.04\n3.8, 0.01\n3.3, -0.03\n',
    );
    const chiCvRes = parseCvFileBytes('chi_blank_cv.txt', chiCv);
    expect(chiCvRes[0].cycles[0].potentialV).not.toContain(3.2);

    // 3. Generic CA comma CSV with trailing comma blank current
    const caCsv = enc.encode(
      'Delta V = 10 mV\nTime (s),Current (uA)\n0,100\n10,80\n20,\n30,60\n40,55\n50,52\n60,50\n',
    );
    const caRes = parseCaTransientBytes(caCsv, { fileName: 'blank_ca.csv' });
    expect(caRes.currentA.every((i) => Math.abs(i) > 1e-6)).toBe(true);
    expect(caRes.timeS).not.toContain(20);

    // 4. CHI CA comma text with blank cell
    const chiCa = enc.encode(
      'Chronoamperometry\nInit E (V) = 0\nHigh E (V) = 0.01\nTime/sec, Current/A\n0, 1e-4\n10, \n20, 6e-5\n30, 5.5e-5\n40, 5.2e-5\n50, 5.0e-5\n',
    );
    const chiCaRes = parseCaTransientBytes(chiCa, { fileName: 'chi_blank_ca.txt' });
    expect(chiCaRes.currentA.every((i) => i > 1e-6)).toBe(true);

    // 5. Generic PITT comma CSV with blank optional Step_Index cell (must NOT coerce to step 0 and split step!)
    const pittCsv = enc.encode(
      'Time (s),Potential (V),Current (mA),Step_Index\n' +
        '0,3.80,-0.50,1\n' +
        '10,3.80,-0.35,\n' +
        '20,3.80,-0.25,\n' +
        '30,3.80,-0.18,1\n' +
        '40,3.80,-0.12,1\n',
    );
    const pittRes = parsePittDataset('blank_step_pitt.csv', pittCsv);
    expect(pittRes.steps).toHaveLength(1);

    // 6. CHI PITT text with blank current cell
    const chiPitt = enc.encode(
      'Chronoamperometry\nInit E (V) = 3.9\nStep E (V) = 3.8\nTime/sec, Current/A, Potential/V\n' +
        '1, -5e-4, 3.8\n' +
        '5, , 3.8\n' +
        '10, -2e-4, 3.8\n' +
        '20, -1e-4, 3.8\n' +
        '30, -5e-5, 3.8\n',
    );
    const chiPittRes = parsePittDataset('chi_blank_pitt.txt', chiPitt);
    expect(chiPittRes.steps[0].currentA.every((i: number) => Math.abs(i) > 1e-6)).toBe(true);
  });

  it('B03: rejects a LAND .cex file whose final 0x22 step segment is truncated at EOF instead of silently dropping it', () => {
    const bytes = new Uint8Array(0x140 + 7); // 7 trailing incomplete bytes at EOF!
    bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
    bytes[0x18] = 6;
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x100);
    bytes[0x109] = 5;
    bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x120);
    bytes[0x129] = 5;
    const view = new DataView(bytes.buffer);
    const writeRow = (off: number, tick: number, vCode: number, iCode: number) => {
      view.setUint32(off, tick, true);
      view.setUint16(off + 4, vCode, true);
      view.setInt16(off + 6, iCode, true);
      view.setFloat32(off + 8, 0, true);
      view.setFloat32(off + 12, 0, true);
    };
    writeRow(0x110, 100, 18000, 0);
    writeRow(0x130, 200, 17500, -100);
    bytes.set([0x01, 0x02, 0x03], 0x140);

    expect(() => parseLandCex(bytes)).toThrow(/land_cex_truncated_eof/);
  });

  it('B06, B07 & I08: handles single-anchor & cross-step sparse runInfo, bare .ndc streams + pairing, and non-finite float32 guards', async () => {
    // Build 5 data samples across Step 1 (Rest, samples 1..3) -> Step 2 (DChg, samples 4..5)
    const dataNdc = makeNdc11Stream(1);
    const dataView = new DataView(dataNdc.buffer);
    const samplePairs = [
      [35000, 0],
      [35000, 0],
      [35000, 0],
      [34500, -500],
      [34400, -500],
    ];
    samplePairs.forEach(([vRaw, iMa], idx) => {
      const off = BLOCK_SIZE + PAYLOAD_OFFSET + idx * 8;
      dataView.setFloat32(off, vRaw, true);
      dataView.setFloat32(off + 4, iMa, true);
    });

    // Sparse runInfo: Anchor 1 at index=1 (Step 1, stepTimeMs=7000, t=1007s), Anchor 2 at index=5 (Step 2, stepTimeMs=1000, t=1011s)
    // Step 2 started at t=1010s (index=4)! Samples 2 & 3 must advance Step 1 stepTimeMs 8000 -> 9000 (NOT backward!), and sample 4 enters Step 2!
    const runInfoCross = makeNdc11Stream(18);
    const riView = new DataView(runInfoCross.buffer);
    const putAnchor = (slot: number, index: number, rawStep: number, seconds: number, stepTimeMs: number, dtMs: number) => {
      const off = BLOCK_SIZE + PAYLOAD_OFFSET + slot * 47;
      riView.setInt32(off, stepTimeMs, true);
      riView.setFloat32(off + 5, 0, true);
      riView.setFloat32(off + 9, 0, true);
      riView.setInt32(off + 29, dtMs, true);
      riView.setInt32(off + 33, seconds, true);
      riView.setInt32(off + 37, rawStep, true);
      riView.setInt32(off + 41, index, true);
    };
    putAnchor(0, 1, 10, 1_700_001_007, 7000, 1000);
    putAnchor(1, 5, 11, 1_700_001_011, 1000, 1000);

    const stepNdc = makeNdc11Stream(7);
    const stView = new DataView(stepNdc.buffer);
    // Step ordinal 1: Rest (status 4), Step ordinal 2: CC_DChg (status 2)
    stView.setInt32(BLOCK_SIZE + PAYLOAD_OFFSET, 0, true);
    stView.setInt32(BLOCK_SIZE + PAYLOAD_OFFSET + 4, 1, true);
    stView.setUint8(BLOCK_SIZE + PAYLOAD_OFFSET + 24, 4);
    stView.setInt32(BLOCK_SIZE + PAYLOAD_OFFSET + 37, 0, true);
    stView.setInt32(BLOCK_SIZE + PAYLOAD_OFFSET + 37 + 4, 2, true);
    stView.setUint8(BLOCK_SIZE + PAYLOAD_OFFSET + 37 + 24, 2);

    // Pack into .ndax with an extra unrelated dummy entry (I08 selective entry filtering)
    const writer = new Uint8ArrayWriter();
    const zip = new ZipWriter(writer, { useWebWorkers: false, useCompressionStream: false });
    await zip.add('data.ndc', new Uint8ArrayReader(dataNdc));
    await zip.add('data_runInfo.ndc', new Uint8ArrayReader(runInfoCross));
    await zip.add('data_step.ndc', new Uint8ArrayReader(stepNdc));
    await zip.add('auxiliary_blob.bin', new Uint8ArrayReader(new Uint8Array(1024)));
    const ndaxBytes = await zip.close();

    const parsedCross = await parseNewareNdax(ndaxBytes);
    expect(parsedCross.records.map((r) => r.stepOrdinal)).toEqual([1, 1, 1, 1, 2]);
    expect(parsedCross.records.slice(0, 4).map((r) => r.stepTimeMs)).toEqual([7000, 8000, 9000, 10000]);
    expect(parsedCross.records[4].stepTimeMs).toBe(1000);

    // Single-anchor sparse runInfo (sorted.length === 1, data.length === 5) must extrapolate without TypeError
    const runInfoSingle = makeNdc11Stream(18);
    const singleView = new DataView(runInfoSingle.buffer);
    const off0 = BLOCK_SIZE + PAYLOAD_OFFSET;
    singleView.setInt32(off0, 1000, true);
    singleView.setInt32(off0 + 29, 1000, true);
    singleView.setInt32(off0 + 33, 1_700_002_001, true);
    singleView.setInt32(off0 + 37, 10, true);
    singleView.setInt32(off0 + 41, 2, true); // single anchor at index=2

    // B07: Bare .ndc alone throws actionable companion-stream message; with companionEntries it normalizes!
    await expect(normalizeAnyPulseFile(dataNdc, 'data.ndc')).rejects.toThrow(
      /neware_ndc_companion_streams_missing.*data_runInfo\.ndc.*data_step\.ndc/,
    );
    const pairedDs = await normalizeAnyPulseFile(dataNdc, 'data.ndc', {
      companionEntries: {
        'data_runInfo.ndc': runInfoSingle,
        'data_step.ndc': stepNdc,
      },
    });
    expect(pairedDs.rows).toHaveLength(5);
    expect(pairedDs.rows.map((r) => Number(r.stepElapsedTimeTicks))).toEqual([0, 1000, 2000, 3000, 4000]);

    // I08: Non-finite float32 in data.ndc throws explicit record index error
    const badDataNdc = dataNdc.slice();
    new DataView(badDataNdc.buffer).setFloat32(BLOCK_SIZE + PAYLOAD_OFFSET + 8, Number.NaN, true);
    expect(() => parseNdc11Data(badDataNdc)).toThrow(/neware_ndc_non_finite_float:data\.ndc:record=2/);
  });
});
