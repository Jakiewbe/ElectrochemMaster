import { describe, expect, it } from 'vitest';
import { analyzeTransferenceTransient } from '../../science/transference';
import {
  createDefaultTransferenceDatasetSettings,
  mergeImportedCaDatasets,
  type TransferenceDatasetSettings,
} from '../../workspaces/kinetics/transferenceExport';
import { parseCaTransientBytes } from './parseCaTransient';

const enc = new TextEncoder();

describe('parseCaTransientBytes potentiostatic polarization adapter & review guards', () => {
  it('parses BioLogic .mpt Chronoamperometry with European comma decimals and Modulo Bat CV segments', () => {
    const mptCa = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 6',
      'Chronoamperometry',
      'Ei (V) : 0,010 vs. Eoc',
      'dta (s) : 0,500',
      'time/s\tEwe/V\t<I>/uA',
      '0,000\t0,0100\t100,0',
      '0,500\t0,0100\t85,2',
      '1,000\t0,0100\t74,0',
      '5,000\t0,0100\t55,0',
      '10,000\t0,0100\t50,1',
      '20,000\t0,0100\t50,0',
    ].join('\r\n');

    const ds = parseCaTransientBytes(enc.encode(mptCa), { fileName: 'li_sym_ca.mpt' });
    expect(ds.sourceFormat).toBe('biologic_mpt');
    expect(ds.detectedDeltaVMv).toBeCloseTo(10, 6);
    expect(ds.headerSampleIntervalS).toBeCloseTo(0.5, 6);
    expect(ds.timeS).toHaveLength(6);
    expect(ds.currentA[0]).toBeCloseTo(100e-6, 10);
    expect(ds.currentA[5]).toBeCloseTo(50e-6, 10);

    // Modulo Bat with preceding Rest (mode=3) followed by Potentiostatic hold (mode=2)
    const mptModulo = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 4',
      'Modulo Bat',
      'mode\ttime/s\tEwe/V\t<I>/mA',
      '3\t100.0\t0.0010\t0.000',
      '3\t110.0\t0.0010\t0.000',
      '2\t110.5\t0.0110\t0.100',
      '2\t111.0\t0.0110\t0.080',
      '2\t112.0\t0.0110\t0.065',
      '2\t115.0\t0.0110\t0.052',
      '2\t120.0\t0.0110\t0.050',
    ].join('\n');

    const dsMod = parseCaTransientBytes(enc.encode(mptModulo), { fileName: 'mb_hold.mpt' });
    expect(dsMod.detectedDeltaVMv!).toBeCloseTo(10, 3);
    expect(dsMod.timeS[0]).toBeCloseTo(0.5, 6);
    expect(dsMod.currentA[0]).toBeCloseTo(100e-6, 9);
  });

  it('parses CHI Chronoamperometry and Amperometric i-t Curve .txt extracting bias and sample interval', () => {
    const chiTxt = [
      'Oct. 18, 2026   14:22:10',
      'Chronoamperometry',
      'File: sym_cell_chi.txt',
      'Init E (V) = 0',
      'High E (V) = 0.01',
      'Low E (V) = 0',
      'Sample Interval (s) = 0.2',
      'Quiet Time (s) = 2',
      '',
      'Time/sec, Current/A',
      '0.2, 9.80e-5',
      '0.4, 8.90e-5',
      '1.0, 7.20e-5',
      '5.0, 5.10e-5',
      '10.0, 5.00e-5',
      '20.0, 5.00e-5',
    ].join('\r\n');

    const ds = parseCaTransientBytes(enc.encode(chiTxt), { fileName: 'sym_cell_chi.txt' });
    expect(ds.sourceFormat).toBe('chi_txt');
    expect(ds.detectedDeltaVMv).toBeCloseTo(10, 6);
    expect(ds.headerSampleIntervalS).toBeCloseTo(0.2, 6);
    expect(ds.timeS[0]).toBeCloseTo(0.2, 6);
    expect(ds.currentA[0]).toBeCloseTo(98e-6, 10);
  });

  it('handles RFC-4180 multi-line quoted CSV headers and cells with CRLF and commas intact', () => {
    const rfcCsv = [
      '"Note: Li|PEO|Li,\r\nDelta V = 10 mV, 60 degC"',
      '"Time\r\n(s)","Current\r\n(µA)","Remark,\r\nDetail"',
      '0.0,100.0,"Step onset,\r\nclean"',
      '1.0,82.5,"Normal,\r\ndecay"',
      '5.0,61.0,"Mid"',
      '10.0,50.5,"Plateau,\r\n1"',
      '20.0,50.0,"Plateau,\r\n2"',
    ].join('\r\n');

    const ds = parseCaTransientBytes(enc.encode(rfcCsv), { fileName: 'rfc4180_multiline.csv' });
    expect(ds.timeS).toEqual([0, 1, 5, 10, 20]);
    expect(ds.currentA[0]).toBeCloseTo(100e-6, 10);
    expect(ds.currentA[4]).toBeCloseTo(50e-6, 10);
  });

  it('scales uA, Latin-1 µA (U+00B5), Greek μA (U+03BC), mA, nA, and A accurately to SI Amperes', () => {
    const cases: Array<{ header: string; rawVal: string; expectedAmp: number }> = [
      { header: 'Current (uA)', rawVal: '125', expectedAmp: 125e-6 },
      { header: 'Current (\u00b5A)', rawVal: '125', expectedAmp: 125e-6 },
      { header: 'Current (\u03bcA)', rawVal: '125', expectedAmp: 125e-6 },
      { header: 'Current/mA', rawVal: '0.125', expectedAmp: 125e-6 },
      { header: 'Current (nA)', rawVal: '125000', expectedAmp: 125e-6 },
      { header: 'Current (A)', rawVal: '0.000125', expectedAmp: 125e-6 },
    ];

    for (const item of cases) {
      const csv = [
        `Time (s),${item.header}`,
        `0,${item.rawVal}`,
        `1,${item.rawVal}`,
        `2,${item.rawVal}`,
        `3,${item.rawVal}`,
        `4,${item.rawVal}`,
      ].join('\n');
      const ds = parseCaTransientBytes(enc.encode(csv), { fileName: 'unit_check.csv' });
      expect(ds.currentA[0]).toBeCloseTo(item.expectedAmp, 12);
    }
  });

  it('explicitly rejects current-density / specific-current headers and cycling capacity tables', () => {
    for (const badHeader of [
      'Time (s),Current (mA/cm2)',
      'Time (s),I (\u00b5A/cm²)',
      'Time (s),Specific Current (mA/g)',
      'Time (s),Current density',
      '时间 (s),电流密度 (mA/cm2)',
    ]) {
      const csv = [badHeader, '0,0.1', '1,0.09', '2,0.08', '3,0.07', '4,0.07'].join('\n');
      expect(() => parseCaTransientBytes(enc.encode(csv), { fileName: 'density.csv' })).toThrow(
        /电流密度|比电流/,
      );
    }

    const cyclingCsv = [
      'Test_Time(s),Current(mA),Voltage(V),Charge_Cap(mAh),Discharge_Cap(mAh)',
      '0,1.0,3.2,0.0,0.0',
      '10,1.0,3.3,0.0028,0.0',
      '20,1.0,3.4,0.0056,0.0',
      '30,1.0,3.5,0.0083,0.0',
      '40,1.0,3.6,0.0111,0.0',
    ].join('\n');
    expect(() => parseCaTransientBytes(enc.encode(cyclingCsv), { fileName: 'cyc.csv' })).toThrow(
      /Charge_Cap|充放电/,
    );
  });

  it('parses and analyzes 150,000 points without call-stack overflow (zero spread operators)', () => {
    const n = 150_000;
    const rows = new Array<string>(n + 1);
    rows[0] = 'Time (s),Current (uA)';
    for (let i = 0; i < n; i += 1) {
      const t = i * 0.02;
      const curUa = i >= 120_000 ? 50.0 : 50.0 + 50.0 * Math.exp(-t / 300);
      rows[i + 1] = `${t.toFixed(2)},${curUa.toFixed(4)}`;
    }
    const bigBytes = enc.encode(rows.join('\n'));
    const ds = parseCaTransientBytes(bigBytes, { fileName: 'huge_150k_ca.csv' });
    expect(ds.timeS).toHaveLength(n);

    const res = analyzeTransferenceTransient(ds, {
      deltaVMv: 10,
      manualR0Ohm: 20,
      manualRssOhm: 40,
    });
    expect(res.qcStatus).toBe('pass');
    expect(res.tPlusBv!).toBeCloseTo(0.5, 4);
  });

  it('isolates folder1/ca.csv vs folder2/ca.csv, preserves config on identical re-import, and resets on content change without cross-file bleed', () => {
    const csvA = ['Time (s),Current (uA)', '0,100', '1,80', '2,60', '3,50', '4,50'].join('\n');
    const csvB = ['Time (s),Current (uA)', '0,120', '1,90', '2,70', '3,45', '4,45'].join('\n');

    const f1 = parseCaTransientBytes(enc.encode(csvA), {
      fileName: 'ca.csv',
      sourcePath: 'folder1/ca.csv',
    });
    const f2 = parseCaTransientBytes(enc.encode(csvB), {
      fileName: 'ca.csv',
      sourcePath: 'folder2/ca.csv',
    });
    expect(f1.datasetId).not.toBe(f2.datasetId);

    // Both coexist in queue
    const step1 = mergeImportedCaDatasets([], {}, [f1, f2]);
    expect(step1.datasets).toHaveLength(2);

    // User customizes manualR0Ohm = 77 on folder1/ca.csv
    const customSettings: Record<string, TransferenceDatasetSettings> = {
      ...step1.settingsByDatasetId,
      [f1.datasetId]: createDefaultTransferenceDatasetSettings(f1, { manualR0Ohm: 77 }),
    };

    // Re-importing folder1/ca.csv with identical content preserves manualR0Ohm = 77
    const f1Same = parseCaTransientBytes(enc.encode(csvA), {
      fileName: 'ca.csv',
      sourcePath: 'folder1/ca.csv',
    });
    const step2 = mergeImportedCaDatasets(step1.datasets, customSettings, [f1Same]);
    expect(step2.datasets).toHaveLength(2);
    expect(step2.settingsByDatasetId[f1.datasetId].config.manualR0Ohm).toBe(77);
    expect(step2.settingsByDatasetId[f2.datasetId].config.manualR0Ohm).toBeNull();

    // Re-importing folder1/ca.csv with modified content resets stale manualR0Ohm to null
    const f1Changed = parseCaTransientBytes(enc.encode(csvB), {
      fileName: 'ca.csv',
      sourcePath: 'folder1/ca.csv',
    });
    const step3 = mergeImportedCaDatasets(step2.datasets, step2.settingsByDatasetId, [f1Changed]);
    expect(step3.settingsByDatasetId[f1.datasetId].config.manualR0Ohm).toBeNull();

    // Importing a different filename (other.csv) with identical content to f1 never bleeds f1's overrides
    const otherSameContent = parseCaTransientBytes(enc.encode(csvA), {
      fileName: 'other.csv',
      sourcePath: 'other.csv',
    });
    const step4 = mergeImportedCaDatasets(step1.datasets, customSettings, [otherSameContent]);
    expect(step4.settingsByDatasetId[otherSameContent.datasetId].config.manualR0Ohm).toBeNull();
  });
});
