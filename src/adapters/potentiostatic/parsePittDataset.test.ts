import { describe, expect, it } from 'vitest';
import { analyzePittDataset } from '../../science/pitt';
import {
  derivePittDatasetId,
  parsePittDataset,
  resolvePittCurrentUnitScale,
} from './parsePittDataset';

const toBytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('parsePittDataset multi-format parser and safety guards', () => {
  it('accurately resolves A, mA, uA, U+00B5 µA, U+03BC μA, and nA current units', () => {
    expect(resolvePittCurrentUnitScale('Current (A)')).toBe(1);
    expect(resolvePittCurrentUnitScale('Current/mA')).toBe(1e-3);
    expect(resolvePittCurrentUnitScale('Current (uA)')).toBe(1e-6);
    expect(resolvePittCurrentUnitScale('I/\u00b5A')).toBe(1e-6);
    expect(resolvePittCurrentUnitScale('I [\u03bcA]')).toBe(1e-6);
    expect(resolvePittCurrentUnitScale('Current_nA')).toBe(1e-9);

    const units: Array<[string, number, string]> = [
      ['uA', 1e-6, '150.0'],
      ['\u00b5A', 1e-6, '150.0'],
      ['\u03bcA', 1e-6, '150.0'],
      ['mA', 1e-3, '0.15'],
      ['A', 1, '0.00015'],
    ];

    for (const [unitLabel, scale, rawSample] of units) {
      const csv = [
        `Time (s),Potential (mV),Current (${unitLabel})`,
        `0.5,3700,${rawSample}`,
        `1.0,3700,${Number(rawSample) * 0.7}`,
        `2.0,3700,${Number(rawSample) * 0.5}`,
        `5.0,3700,${Number(rawSample) * 0.3}`,
        `10.0,3700,${Number(rawSample) * 0.2}`,
      ].join('\n');
      const ds = parsePittDataset(`test_${unitLabel}.csv`, toBytes(csv));
      expect(ds.steps).toHaveLength(1);
      expect(ds.steps[0].targetPotentialV).toBeCloseTo(3.7, 6);
      expect(ds.steps[0].currentA[0]).toBeCloseTo(Number(rawSample) * scale, 12);
    }
  });

  it('explicitly rejects current density and specific current headers (/cm2, mA/g, 电流密度)', () => {
    const badHeaders = [
      'Time (s),Potential (V),Current density (mA/cm2)',
      'Time (s),Potential (V),j (\u00b5A/cm\u00b2)',
      'Time (s),Potential (V),Specific Current (mA/g)',
      '时间 (s),电位 (V),电流密度 (mA/cm2)',
    ];

    for (const hdr of badHeaders) {
      const csv = `${hdr}\n1,3.7,0.5\n2,3.7,0.4\n3,3.7,0.3\n4,3.7,0.2\n`;
      expect(() => parsePittDataset('density.csv', toBytes(csv))).toThrow(
        /电流密度|比电流|绝对电流/,
      );
    }
  });

  it('parses RFC-4180 multiline quoted CSV fields containing CRLF newlines, commas, and escaped quotes', () => {
    const csv = [
      '"Note,\r\nMultiline ""Header""",Time (min),Potential (V),Current (\u03bcA),Step',
      '"Step 1,\r\nHold ""3.65V""",0.01,3.65,240,1',
      '"Step 1,\r\nCont",0.02,3.65,170,1',
      '"Step 1,\r\nCont",0.05,3.65,108,1',
      '"Step 2,\r\nJump, 3.75V",0.06,3.75,310,2',
      '"Step 2,\r\nCont",0.08,3.75,215,2',
      '"Step 2,\r\nCont",0.12,3.75,140,2',
    ].join('\r\n');

    const ds = parsePittDataset('rfc4180_pitt.csv', toBytes(csv));
    expect(ds.steps).toHaveLength(2);
    expect(ds.steps[0].targetPotentialV).toBeCloseTo(3.65, 6);
    expect(ds.steps[0].timeS[0]).toBeCloseTo(0.6, 6);
    expect(ds.steps[0].currentA[0]).toBeCloseTo(240e-6, 12);
    expect(ds.steps[1].startPotentialV).toBeCloseTo(3.65, 6);
    expect(ds.steps[1].targetPotentialV).toBeCloseTo(3.75, 6);
    expect(ds.steps[1].stepStartTimeS).toBeCloseTo(3.0, 6);
  });

  it('segments BioLogic .mpt multi-step PITT with comma decimals, Ns changes, and OCV relaxation segments', () => {
    const mpt = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 7',
      'Modulo Bat',
      'Electrode surface area : 1,130 cm2',
      'Film thickness : 40,0 um',
      '',
      'mode\tNs\ttime/s\tEwe/V\t<I>/mA',
      '3\t0\t0,0\t3,550\t0,000',
      '3\t0\t10,0\t3,552\t0,000',
      '2\t1\t10,5\t3,650\t1,250',
      '2\t1\t12,0\t3,650\t0,620',
      '2\t1\t20,0\t3,650\t0,210',
      '3\t2\t30,0\t3,646\t0,000',
      '3\t2\t60,0\t3,644\t0,000',
      '2\t3\t60,5\t3,750\t1,580',
      '2\t3\t62,0\t3,750\t0,790',
      '2\t3\t75,0\t3,750\t0,280',
    ].join('\r\n');

    const ds = parsePittDataset('cathode_pitt.mpt', toBytes(mpt));
    expect(ds.sourceFormat).toBe('biologic_mpt');
    expect(ds.headerElectrodeAreaCm2).toBeCloseTo(1.13, 6);
    expect(ds.headerThicknessUm).toBeCloseTo(40, 6);
    expect(ds.steps).toHaveLength(2);

    expect(ds.steps[0].startPotentialV).toBeCloseTo(3.552, 6);
    expect(ds.steps[0].targetPotentialV).toBeCloseTo(3.65, 6);
    expect(ds.steps[0].hasFollowingRest).toBe(true);
    expect(ds.steps[0].equilibriumPotentialV).toBeCloseTo(3.644, 6);
    expect(ds.steps[0].stepStartTimeS).toBeCloseTo(10.0, 6);
    expect(ds.steps[0].tauS[0]).toBeCloseTo(0.5, 6);

    expect(ds.steps[1].startPotentialV).toBeCloseTo(3.644, 6);
    expect(ds.steps[1].targetPotentialV).toBeCloseTo(3.75, 6);
    expect(ds.steps[1].stepStartTimeS).toBeCloseTo(60.0, 6);
    expect(ds.steps[1].tauS[0]).toBeCloseTo(0.5, 6);
  });

  it('parses CHI Multi-Potential Steps text files', () => {
    const chiTxt = [
      'Oct. 18, 2026   14:20:11',
      'Multi-Potential Steps',
      'Init E (V) = 3.60',
      'Step 1 E (V) = 3.70',
      'Step 2 E (V) = 3.80',
      'Pulse Width (sec) = 10',
      '',
      'Time/sec, Current/uA',
      '0.5, 420.0',
      '2.0, 210.0',
      '5.0, 130.0',
      '9.5, 85.0',
      '10.5, 510.0',
      '12.0, 255.0',
      '16.0, 145.0',
      '19.5, 92.0',
    ].join('\n');

    const ds = parsePittDataset('chi_mps.txt', toBytes(chiTxt));
    expect(ds.sourceFormat).toBe('chi_txt');
    expect(ds.steps).toHaveLength(2);
    expect(ds.steps[0].startPotentialV).toBeCloseTo(3.6, 6);
    expect(ds.steps[0].targetPotentialV).toBeCloseTo(3.7, 6);
    expect(ds.steps[1].startPotentialV).toBeCloseTo(3.7, 6);
    expect(ds.steps[1].targetPotentialV).toBeCloseTo(3.8, 6);
  });

  it('isolates folder1/pitt.csv vs folder2/pitt.csv datasetIds and updates contentSignature on content change', () => {
    const csvA = 'Time (s),Potential (V),Current (mA)\n0.5,3.70,1.2\n1.0,3.70,0.85\n2.0,3.70,0.60\n5.0,3.70,0.38\n10.0,3.70,0.27\n';
    const csvB = 'Time (s),Potential (V),Current (mA)\n0.5,3.85,2.4\n1.0,3.85,1.70\n2.0,3.85,1.20\n5.0,3.85,0.76\n10.0,3.85,0.54\n';

    const dsFolder1 = parsePittDataset('folder1/pitt.csv', toBytes(csvA));
    const dsFolder2 = parsePittDataset('folder2/pitt.csv', toBytes(csvA));
    const dsFolder1Modified = parsePittDataset('folder1\\pitt.csv', toBytes(csvB));

    expect(dsFolder1.fileName).toBe('pitt.csv');
    expect(dsFolder2.fileName).toBe('pitt.csv');
    expect(dsFolder1.sourcePath).toBe('folder1/pitt.csv');
    expect(dsFolder2.sourcePath).toBe('folder2/pitt.csv');
    expect(dsFolder1.datasetId).not.toBe(dsFolder2.datasetId);

    // Normalized backslash path maps to exact same datasetId for folder1/pitt.csv, while contentSignature changes
    expect(dsFolder1Modified.datasetId).toBe(dsFolder1.datasetId);
    expect(dsFolder1Modified.contentSignature).not.toBe(dsFolder1.contentSignature);
    expect(derivePittDatasetId('folder1/pitt.csv')).toBe(dsFolder1.datasetId);
  });

  it('parses and analyzes 150,000 points across multiple steps with zero stack overflow', () => {
    const totalPoints = 150_000;
    const stepLen = 50_000;
    const lines = new Array<string>(totalPoints + 1);
    lines[0] = 'Time (s),Potential (V),Current (mA),Step';
    for (let i = 0; i < totalPoints; i += 1) {
      const stepIdx = Math.floor(i / stepLen);
      const tau = ((i % stepLen) + 1) * 0.05;
      const t = stepIdx * (stepLen * 0.05) + tau;
      const pot = (3.65 + stepIdx * 0.1).toFixed(2);
      const curMa = (12 / Math.sqrt(tau)) * Math.exp(-tau / 900);
      lines[i + 1] = `${t.toFixed(2)},${pot},${curMa.toFixed(6)},${stepIdx + 1}`;
    }

    const bytes = toBytes(lines.join('\n'));
    const ds = parsePittDataset('large_150k_pitt.csv', bytes);
    expect(ds.steps).toHaveLength(3);
    expect(ds.steps[0].tauS).toHaveLength(stepLen);
    expect(ds.fullTimeS.length).toBeLessThanOrEqual(4500);

    const analysis = analyzePittDataset(ds, {
      thicknessValue: 35,
      thicknessUnit: 'um',
    });
    expect(analysis.steps).toHaveLength(3);
    expect(analysis.steps[0].shortTime.cottrellSlopeM).not.toBeNull();
  });
});
