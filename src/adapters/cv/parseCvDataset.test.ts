import { describe, expect, it } from 'vitest';
import { createXlsxWorkbook } from '../../platform/xlsx';
import { analyzeCvSuite } from '../../science/cv';
import {
  buildCvWorkbookSheets,
  evaluateCvSuite,
  pruneCvScanRateOverrides,
} from '../../workspaces/kinetics/CvTab';
import { createCvHybridDemoDataset } from './cvDemo';
import {
  CHI_BIN_CV_UNSUPPORTED_MESSAGE,
  extractScanRateMvPerSFromName,
  parseCvFileBytes,
} from './parseCvDataset';

const UTF8 = new TextEncoder();

describe('CV multi-format dataset parser & workbook export', () => {
  it('parses multi-scan BioLogic EC-Lab .mpt files with localized comma decimals and splits scan-rate steps', () => {
    const lines: string[] = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 9',
      'Cyclic Voltammetry',
      'Mass of active material : 2,50 mg',
      'Electrode surface area : 1,13 cm2',
      'dE/dt               0,200               0,500               1,000',
      'dE/dt unit          mV/s                mV/s                mV/s',
      '',
      'mode\tox/red\tNs\ttime/s\tEwe/V\t<I>/mA\tcycle number',
    ];

    let t = 0;
    const rates = [0.2, 0.5, 1.0];
    rates.forEach((rateMvS, ns) => {
      const vVs = rateMvS * 1e-3;
      for (let k = 0; k <= 20; k += 1) {
        const e = 3.0 + k * 0.05;
        if (k > 0 || ns > 0) t += 0.05 / vVs;
        const iMa = (0.8 * vVs * 1000) * (1 + 2 * Math.exp(-(((e - 3.55) / 0.12) ** 2)));
        lines.push(
          `2\t1\t${ns}\t${t.toFixed(2).replace('.', ',')}\t${e.toFixed(3).replace('.', ',')}\t${iMa.toFixed(4).replace('.', ',')}\t1`,
        );
      }
      for (let k = 19; k >= 0; k -= 1) {
        const e = 3.0 + k * 0.05;
        t += 0.05 / vVs;
        const iMa = -(0.8 * vVs * 1000) * (1 + 2 * Math.exp(-(((e - 3.45) / 0.12) ** 2)));
        lines.push(
          `2\t0\t${ns}\t${t.toFixed(2).replace('.', ',')}\t${e.toFixed(3).replace('.', ',')}\t${iMa.toFixed(4).replace('.', ',')}\t1`,
        );
      }
    });

    const parsed = parseCvFileBytes('LCO_multiscan.mpt', UTF8.encode(lines.join('\r\n')));
    expect(parsed).toHaveLength(3);
    expect(parsed.map((c) => c.nominalScanRateMvPerS)).toEqual([0.2, 0.5, 1.0]);
    expect(parsed[0].activeMassMg).toBeCloseTo(2.5, 6);
    expect(parsed[0].electrodeAreaCm2).toBeCloseTo(1.13, 6);
    expect(parsed[0].detectedSignConvention).toBe('iupac_anodic_pos');
    expect(parsed[0].warnings).toEqual([]);

    const suite = analyzeCvSuite({ curves: parsed });
    expect(suite.distinctScanRates).toBe(3);
    expect(suite.bValue.anodic.bValue).toBeCloseTo(1.0, 2);
  });

  it('auto-detects CHI polarographic sign convention (anodic negative, cathodic positive) and normalizes to IUPAC', () => {
    const chiLines: string[] = [
      'Dec. 4, 2026   09:00:00',
      'Cyclic Voltammetry',
      'Init E (V) = 2.5',
      'High E (V) = 4.0',
      'Low E (V) = 2.5',
      'Init P/N = P',
      'Scan Rate (V/s) = 0.0005',
      'Segment = 4',
      '',
      'Potential/V, Current/A',
      '',
    ];

    for (const cyc of [1, 2]) {
      for (let k = 0; k <= 30; k += 1) {
        const e = 2.5 + k * 0.05;
        // Polarographic CHI: positive-going oxidation current is NEGATIVE!
        const iPolaro = -(1e-4 + 4e-4 * Math.exp(-(((e - 3.45) / 0.1) ** 2))) * (cyc === 1 ? 1.02 : 1);
        chiLines.push(`${e.toFixed(3)}, ${iPolaro.toExponential(5)}`);
      }
      for (let k = 29; k >= 0; k -= 1) {
        const e = 2.5 + k * 0.05;
        // Polarographic CHI: negative-going reduction current is POSITIVE!
        const iPolaro = +(1e-4 + 3.8e-4 * Math.exp(-(((e - 3.35) / 0.1) ** 2))) * (cyc === 1 ? 1.02 : 1);
        chiLines.push(`${e.toFixed(3)}, ${iPolaro.toExponential(5)}`);
      }
    }

    const parsed = parseCvFileBytes('CHI660E_sample.txt', UTF8.encode(chiLines.join('\n')));
    expect(parsed).toHaveLength(1);
    const curve = parsed[0];
    expect(curve.nominalScanRateMvPerS).toBeCloseTo(0.5, 8);
    expect(curve.scanRateSource).toBe('header');
    expect(curve.detectedSignConvention).toBe('polarographic_cathodic_pos');
    expect(curve.cycles).toHaveLength(2);
    expect(curve.cycles[1].isComplete).toBe(true);

    // Normalized stored anodic currents are now positive (IUPAC)
    expect(Math.max(...curve.cycles[1].anodic.currentA)).toBeGreaterThan(4e-4);
    expect(Math.min(...curve.cycles[1].cathodic.currentA)).toBeLessThan(-4e-4);

    const suite = analyzeCvSuite({ curves: parsed });
    expect(suite.curves[0].selectedCycleNumber).toBe(2);
    expect(suite.curves[0].ipaA).toBeGreaterThan(0);
    expect(suite.curves[0].ipcA).toBeLessThan(0);
    expect(suite.curves[0].epaV).toBeCloseTo(3.45, 2);
    expect(suite.curves[0].epcV).toBeCloseTo(3.35, 2);
  });

  it('rejects CHI .bin files with a clear user-facing conversion instruction', () => {
    const fakeBin = new Uint8Array([0x02, 0x00, 0x43, 0x56, 0x00, 0x10]);
    expect(() => parseCvFileBytes('sample_cv.bin', fakeBin)).toThrow(CHI_BIN_CV_UNSUPPORTED_MESSAGE);
  });

  it('extracts scan rates from diverse filename conventions and emits scan_rate_mismatch when empirical dE/dt diverges > 10%', () => {
    expect(extractScanRateMvPerSFromName('LCO_0.1mVs.csv')).toBeCloseTo(0.1, 8);
    expect(extractScanRateMvPerSFromName('LCO_0.5_mV_s.csv')).toBeCloseTo(0.5, 8);
    expect(extractScanRateMvPerSFromName('LCO_2mVpS_cyc2.txt')).toBeCloseTo(2.0, 8);
    expect(extractScanRateMvPerSFromName('cell-10mV-s.csv')).toBeCloseTo(10.0, 8);
    expect(extractScanRateMvPerSFromName('chi_0.001Vs.txt')).toBeCloseTo(1.0, 8);
    expect(extractScanRateMvPerSFromName('cell_1_vs_Li.csv')).toBeNull();

    // Filename says 2.0 mV/s, but Time/s column advances at 0.5 mV/s (75% mismatch > 10%)
    const csvLines = ['Time/s,Potential/V,Current/mA'];
    let t = 0;
    for (let k = 0; k <= 20; k += 1) {
      const e = 2.0 + k * 0.05;
      if (k > 0) t += 0.05 / 0.0005; // 0.5 mV/s
      csvLines.push(`${t.toFixed(1)},${e.toFixed(3)},${(0.2 + 0.4 * Math.sin((k / 20) * Math.PI)).toFixed(4)}`);
    }
    for (let k = 19; k >= 0; k -= 1) {
      const e = 2.0 + k * 0.05;
      t += 0.05 / 0.0005;
      csvLines.push(`${t.toFixed(1)},${e.toFixed(3)},${(-0.2 - 0.4 * Math.sin((k / 20) * Math.PI)).toFixed(4)}`);
    }

    const parsed = parseCvFileBytes('sample_2mVpS.csv', UTF8.encode(csvLines.join('\n')));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].scanRateSource).toBe('filename');
    expect(parsed[0].nominalScanRateMvPerS).toBeCloseTo(2.0, 6);
    expect(parsed[0].empiricalScanRateMvPerS).toBeCloseTo(0.5, 3);
    expect(parsed[0].warnings.some((w) => w.includes('scan_rate_mismatch'))).toBe(true);
  });

  it('round-trips hybrid demo suite through buildCvWorkbookSheets, createXlsxWorkbook, and override pruning', async () => {
    const demo = createCvHybridDemoDataset();
    const evalRes = evaluateCvSuite(demo.curves, demo.config);
    expect(evalRes.distinctScanRates).toBe(5);
    expect(evalRes.bValue.anodic.bValue).toBeGreaterThan(0.6);
    expect(evalRes.bValue.anodic.bValue).toBeLessThan(0.95);
    expect(evalRes.dunn.boundedEnvelopeCapPct).toBeGreaterThan(35);
    expect(evalRes.dunn.boundedEnvelopeCapPct).toBeLessThan(90);
    expect(evalRes.randlesSevcik.meanDCvCm2PerS).not.toBeNull();

    const sheets = buildCvWorkbookSheets(evalRes, demo.config);
    expect(sheets.map((s) => s.name)).toEqual([
      'CV_Peak_Summary',
      'CV_Kinetics_Summary',
      'CV_Regressions',
      'CV_Dunn_Grid',
      'CV_Cycles_Normalized',
    ]);
    const blob = await createXlsxWorkbook(sheets);
    expect(blob.size).toBeGreaterThan(4096);

    // Re-serialize normalized cycles sheet back to CSV and parse back via parseCvFileBytes
    const cycSheet = sheets.find((s) => s.name === 'CV_Cycles_Normalized')!;
    const csvText = [
      'ScanRate,Cycle,Potential/V,Current/mA',
      ...cycSheet.rows.map(
        (r) => `${r.Scan_Rate_mV_s},${r.Cycle},${r.Potential_V},${r.Current_mA}`,
      ),
    ].join('\n');
    const reparsed = parseCvFileBytes('roundtrip_cv.csv', UTF8.encode(csvText));
    expect(reparsed).toHaveLength(5);
    const reEval = evaluateCvSuite(reparsed, demo.config);
    expect(reEval.bValue.anodic.bValue).toBeCloseTo(evalRes.bValue.anodic.bValue as number, 6);
    expect(reEval.dunn.boundedEnvelopeCapPct).toBeCloseTo(
      evalRes.dunn.boundedEnvelopeCapPct as number,
      6,
    );
    expect(reEval.randlesSevcik.anodic.dCvCm2PerS).toBeCloseTo(
      evalRes.randlesSevcik.anodic.dCvCm2PerS as number,
      14,
    );

    // Override pruning drops removed/replaced contentSignatures
    const c0 = demo.curves[0];
    const c1 = demo.curves[1];
    const overrides = {
      [c0.curveId]: { contentSignature: c0.contentSignature, scanRateMvPerS: '0.12' },
      [c1.curveId]: { contentSignature: 'stale-signature', scanRateMvPerS: '0.25' },
      'removed-id': { contentSignature: 'sig-old', scanRateMvPerS: '5.0' },
    };
    const pruned = pruneCvScanRateOverrides(overrides, demo.curves);
    expect(Object.keys(pruned)).toEqual([c0.curveId]);
  });
});
