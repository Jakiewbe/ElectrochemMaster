import { describe, expect, it } from 'vitest';
import { createXlsxWorkbook } from '../../platform/xlsx';
import { analyzeCvSuite } from '../../science/cv';
import {
  buildCvWorkbookSheets,
  evaluateCvSuite,
  mergeImportedCvCurves,
  migrateCvOverridesForReimport,
  pruneCvScanRateOverrides,
} from '../../workspaces/kinetics/CvTab';
import { createCvHybridDemoDataset } from './cvDemo';
import {
  CHI_BIN_CV_UNSUPPORTED_MESSAGE,
  CYCLING_STEP_TABLE_UNSUPPORTED_MESSAGE,
  extractScanRateMvPerSFromName,
  parseCvFileBytes,
  splitLogicalCsvLines,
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
        const iMa = 0.8 * vVs * 1000 * (1 + 2 * Math.exp(-(((e - 3.55) / 0.12) ** 2)));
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
    expect(parsed[0].normalizedToIupac).toBe(false);
    expect(parsed[0].warnings).toEqual([]);

    const suite = analyzeCvSuite({ curves: parsed });
    expect(suite.distinctScanRates).toBe(3);
    expect(suite.bValue.anodic.bValue).toBeCloseTo(1.0, 2);
  });

  it('stores raw unflipped currents in cycles and only marks polarographic_cathodic_pos when explicitly declared in header', () => {
    const makeChiLines = (withPolaroHeader: boolean): string[] => {
      const header = [
        'Dec. 4, 2026   09:00:00',
        'Cyclic Voltammetry',
        'Init E (V) = 2.5',
        'High E (V) = 4.0',
        'Low E (V) = 2.5',
        'Init P/N = P',
        'Scan Rate (V/s) = 0.0005',
        'Segment = 4',
        ...(withPolaroHeader ? ['Current Polarity = Polarographic'] : []),
        '',
        'Potential/V, Current/A',
        '',
      ];
      for (const cyc of [1, 2]) {
        for (let k = 0; k <= 30; k += 1) {
          const e = 2.5 + k * 0.05;
          const iPolaro =
            -(1e-4 + 4e-4 * Math.exp(-(((e - 3.45) / 0.1) ** 2))) * (cyc === 1 ? 1.02 : 1);
          header.push(`${e.toFixed(3)}, ${iPolaro.toExponential(5)}`);
        }
        for (let k = 29; k >= 0; k -= 1) {
          const e = 2.5 + k * 0.05;
          const iPolaro =
            +(1e-4 + 3.8e-4 * Math.exp(-(((e - 3.35) / 0.1) ** 2))) * (cyc === 1 ? 1.02 : 1);
          header.push(`${e.toFixed(3)}, ${iPolaro.toExponential(5)}`);
        }
      }
      return header;
    };

    // Without explicit polarographic header, parser NEVER blind-flips currents and defaults to IUPAC
    const unannotated = parseCvFileBytes(
      'CHI660E_unannotated.txt',
      UTF8.encode(makeChiLines(false).join('\n')),
    );
    expect(unannotated[0].detectedSignConvention).toBe('iupac_anodic_pos');
    expect(unannotated[0].normalizedToIupac).toBe(false);
    expect(unannotated[0].cycles[1].anodic.currentA[19]).toBeLessThan(0);

    // Per-curve override converts unannotated polarographic curve cleanly in analyzeCvSuite
    const fixedViaOverride = analyzeCvSuite({
      curves: unannotated,
      scanRateOverrides: {
        [unannotated[0].curveId]: {
          contentSignature: unannotated[0].contentSignature,
          signConventionOverride: 'polarographic_cathodic_pos',
        },
      },
    });
    expect(fixedViaOverride.curves[0].ipaA).toBeGreaterThan(0);
    expect(fixedViaOverride.curves[0].ipcA).toBeLessThan(0);
    expect(fixedViaOverride.curves[0].epaV).toBeCloseTo(3.45, 2);
    expect(fixedViaOverride.curves[0].epcV).toBeCloseTo(3.35, 2);

    // With explicit `Current Polarity = Polarographic` header, cycles remain raw while detectedSignConvention = polarographic_cathodic_pos
    const annotated = parseCvFileBytes(
      'CHI660E_polarographic.txt',
      UTF8.encode(makeChiLines(true).join('\n')),
    );
    expect(annotated[0].nominalScanRateMvPerS).toBeCloseTo(0.5, 8);
    expect(annotated[0].detectedSignConvention).toBe('polarographic_cathodic_pos');
    expect(annotated[0].normalizedToIupac).toBe(false);
    expect(annotated[0].cycles[1].anodic.currentA[19]).toBeLessThan(0);

    const autoSuite = analyzeCvSuite({ curves: annotated });
    expect(autoSuite.curves[0].selectedCycleNumber).toBe(2);
    expect(autoSuite.curves[0].ipaA).toBeGreaterThan(0);
    expect(autoSuite.curves[0].ipcA).toBeLessThan(0);
    expect(autoSuite.curves[0].epaV).toBeCloseTo(3.45, 2);
    expect(autoSuite.curves[0].epcV).toBeCloseTo(3.35, 2);
  });

  it('rejects CHI .bin files with a clear user-facing conversion instruction', () => {
    const fakeBin = new Uint8Array([0x02, 0x00, 0x43, 0x56, 0x00, 0x10]);
    expect(() => parseCvFileBytes('sample_cv.bin', fakeBin)).toThrow(CHI_BIN_CV_UNSUPPORTED_MESSAGE);
  });

  it('extracts scan rates from diverse filename conventions (including uV/s and µV/s) and emits scan_rate_mismatch when empirical dE/dt diverges > 10%', () => {
    expect(extractScanRateMvPerSFromName('LCO_0.1mVs.csv')).toBeCloseTo(0.1, 8);
    expect(extractScanRateMvPerSFromName('LCO_0.5_mV_s.csv')).toBeCloseTo(0.5, 8);
    expect(extractScanRateMvPerSFromName('LCO_2mVpS_cyc2.txt')).toBeCloseTo(2.0, 8);
    expect(extractScanRateMvPerSFromName('cell-10mV-s.csv')).toBeCloseTo(10.0, 8);
    expect(extractScanRateMvPerSFromName('chi_0.001Vs.txt')).toBeCloseTo(1.0, 8);
    expect(extractScanRateMvPerSFromName('slow_500uVs.csv')).toBeCloseTo(0.5, 8);
    expect(extractScanRateMvPerSFromName('slow_250_µV_s.csv')).toBeCloseTo(0.25, 8);
    expect(extractScanRateMvPerSFromName('slow_100μV-s.txt')).toBeCloseTo(0.1, 8);
    expect(extractScanRateMvPerSFromName('cell_1_vs_Li.csv')).toBeNull();

    const csvLines = ['Time/s,Potential/V,Current/mA'];
    let t = 0;
    for (let k = 0; k <= 20; k += 1) {
      const e = 2.0 + k * 0.05;
      if (k > 0) t += 0.05 / 0.0005;
      csvLines.push(
        `${t.toFixed(1)},${e.toFixed(3)},${(0.2 + 0.4 * Math.sin((k / 20) * Math.PI)).toFixed(4)}`,
      );
    }
    for (let k = 19; k >= 0; k -= 1) {
      const e = 2.0 + k * 0.05;
      t += 0.05 / 0.0005;
      csvLines.push(
        `${t.toFixed(1)},${e.toFixed(3)},${(-0.2 - 0.4 * Math.sin((k / 20) * Math.PI)).toFixed(4)}`,
      );
    }

    const parsed = parseCvFileBytes('sample_2mVpS.csv', UTF8.encode(csvLines.join('\n')));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].scanRateSource).toBe('filename');
    expect(parsed[0].nominalScanRateMvPerS).toBeCloseTo(2.0, 6);
    expect(parsed[0].empiricalScanRateMvPerS).toBeCloseTo(0.5, 3);
    expect(parsed[0].warnings.some((w) => w.includes('scan_rate_mismatch'))).toBe(true);
  });

  it('regression #4: parses Scan Rate (uV/s | µV/s | μV/s | V/s) columns accurately, parses RFC-4180 double-quoted CSV fields, and rejects current-density / specific-current columns', () => {
    for (const [hdr, rawVal, expectedMvS] of [
      ['Scan Rate (uV/s)', '500', 0.5],
      ['Scan Rate (µV/s)', '500', 0.5],
      ['Scan Rate (μV/s)', '250', 0.25],
      ['Scan Rate (V/s)', '0.002', 2.0],
    ] as const) {
      const rows = [`"${hdr}","Potential (V)","Current (mA)","Note, ""quoted"""`];
      for (let k = 0; k <= 12; k += 1) {
        const e = 1.0 + k * 0.05;
        rows.push(`"${rawVal}","${e.toFixed(2)}","${(0.1 + 0.3 * Math.sin((k / 12) * Math.PI)).toFixed(4)}","a,b"`);
      }
      for (let k = 11; k >= 0; k -= 1) {
        const e = 1.0 + k * 0.05;
        rows.push(`"${rawVal}","${e.toFixed(2)}","${(-0.1 - 0.3 * Math.sin((k / 12) * Math.PI)).toFixed(4)}","a,b"`);
      }
      const curves = parseCvFileBytes('quoted_table.csv', UTF8.encode(rows.join('\n')));
      expect(curves).toHaveLength(1);
      expect(curves[0].nominalScanRateMvPerS).toBeCloseTo(expectedMvS, 10);
    }

    for (const badHeader of [
      'Potential/V,Current density/mA/cm2',
      'Potential (V),j (mA cm-2)',
      'Potential/V,Specific current (A/g)',
      '电位/V,电流密度/mA·cm^-2',
    ]) {
      const badCsv = [
        badHeader,
        '1.00,0.12',
        '1.20,0.45',
        '1.40,0.18',
        '1.20,-0.40',
        '1.00,-0.10',
      ].join('\n');
      expect(() => parseCvFileBytes('density_only.csv', UTF8.encode(badCsv))).toThrow(
        /电流密度或比电流列/,
      );
    }
  });

  it('regression #5: preserves explicit BioLogic .mpt cycle numbers (e.g. 7 and 9) without renumbering to 1, 2', () => {
    const lines: string[] = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 6',
      'Cyclic Voltammetry',
      'dE/dt               1.000',
      'dE/dt unit          mV/s',
      'mode\tox/red\tNs\ttime/s\tEwe/V\t<I>/mA\tcycle number',
    ];
    let t = 0;
    for (const cycNum of [7, 9]) {
      for (let k = 0; k <= 12; k += 1) {
        const e = 3.0 + k * 0.05;
        t += 50;
        lines.push(`2\t1\t0\t${t}\t${e.toFixed(3)}\t${(0.5 + Math.sin((k / 12) * Math.PI)).toFixed(4)}\t${cycNum}`);
      }
      for (let k = 11; k >= 0; k -= 1) {
        const e = 3.0 + k * 0.05;
        t += 50;
        lines.push(`2\t0\t0\t${t}\t${e.toFixed(3)}\t${(-0.5 - Math.sin((k / 12) * Math.PI)).toFixed(4)}\t${cycNum}`);
      }
    }

    const parsed = parseCvFileBytes('LCO_cyc7_9.mpt', UTF8.encode(lines.join('\n')));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].cycles.map((c) => c.cycleNumber)).toEqual([7, 9]);

    const suite = analyzeCvSuite({
      curves: parsed,
      config: { targetCycleMode: 'custom', customCycleNumber: 7 },
    });
    expect(suite.curves[0].selectedCycleNumber).toBe(7);
  });

  it('regression #6: mergeImportedCvCurves replaces same-filename curve without duplicating, clears stale manual scan-rate overrides on modified bytes, and retains overrides on identical re-import', () => {
    const buildCsv = (peakScale: number) => {
      const rows = ['Potential/V,Current/mA'];
      for (let k = 0; k <= 12; k += 1) {
        const e = 1.0 + k * 0.05;
        rows.push(`${e.toFixed(2)},${(peakScale * (0.2 + Math.sin((k / 12) * Math.PI))).toFixed(4)}`);
      }
      for (let k = 11; k >= 0; k -= 1) {
        const e = 1.0 + k * 0.05;
        rows.push(`${e.toFixed(2)},${(-peakScale * (0.2 + Math.sin((k / 12) * Math.PI))).toFixed(4)}`);
      }
      return rows.join('\n');
    };

    const v1Curves = parseCvFileBytes('scan_1mVps.csv', UTF8.encode(buildCsv(1.0)));
    const otherCurves = parseCvFileBytes('scan_5mVps.csv', UTF8.encode(buildCsv(2.2)));
    const initialQueue = mergeImportedCvCurves([], [...v1Curves, ...otherCurves]);
    expect(initialQueue).toHaveLength(2);

    const overridesAfterManualEdit = {
      [v1Curves[0].curveId]: {
        contentSignature: v1Curves[0].contentSignature,
        scanRateMvPerS: '2',
      },
    };

    // Re-importing identical bytes keeps 2 total curves AND preserves manual override '2'
    const v1Same = parseCvFileBytes('SCAN_1MVPS.CSV', UTF8.encode(buildCsv(1.0)));
    const sameQueue = mergeImportedCvCurves(initialQueue, v1Same);
    expect(sameQueue).toHaveLength(2);
    expect(sameQueue.find((c) => c.curveId === v1Curves[0].curveId)?.contentSignature).toBe(
      v1Curves[0].contentSignature,
    );
    expect(pruneCvScanRateOverrides(overridesAfterManualEdit, sameQueue)).toEqual(
      overridesAfterManualEdit,
    );

    // Re-importing modified bytes for scan_1mVps.csv replaces old curve (still 2 total, never 3!) and drops stale '2' override
    const v2Modified = parseCvFileBytes('scan_1mVps.csv', UTF8.encode(buildCsv(1.35)));
    expect(v2Modified[0].curveId).toBe(v1Curves[0].curveId);
    expect(v2Modified[0].contentSignature).not.toBe(v1Curves[0].contentSignature);

    const replacedQueue = mergeImportedCvCurves(initialQueue, v2Modified);
    expect(replacedQueue).toHaveLength(2);
    const prunedAfterModify = pruneCvScanRateOverrides(overridesAfterManualEdit, replacedQueue);
    expect(prunedAfterModify).toEqual({});
  });

  it('round-trips hybrid demo suite through buildCvWorkbookSheets (including b-value N & t_{0.975, N-2} note), createXlsxWorkbook, and override pruning', async () => {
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

    const kinSheet = sheets.find((s) => s.name === 'CV_Kinetics_Summary')!;
    expect(String(kinSheet.rows[0].b_CI95_Statistical_Note)).toContain('t_{0.975, N-2}');
    expect(kinSheet.rows[0].b_Anodic_N).toBe(5);
    const regSheet = sheets.find((s) => s.name === 'CV_Regressions')!;
    expect(String(regSheet.rows[0].Statistical_Note)).toContain('N = 5');
    expect(String(regSheet.rows[0].Statistical_Note)).toContain('t_{0.975, N-2}');

    const blob = await createXlsxWorkbook(sheets);
    expect(blob.size).toBeGreaterThan(4096);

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

  it('regression #7 (B6): parses RFC-4180 multiline quoted cells containing CRLF / LF newlines and commas before numeric CV columns', () => {
    const rawCsv = [
      '"Remark\r\nField","Potential (V)","Current (mA)","Scan Rate (mV/s)"',
      ...Array.from({ length: 13 }, (_, k) => {
        const e = (1.0 + k * 0.05).toFixed(2);
        const i = (0.2 + 0.5 * Math.sin((k / 12) * Math.PI)).toFixed(4);
        return `"batch A\r\nnote, ""op"" #${k}",${e},${i},2.5`;
      }),
      ...Array.from({ length: 12 }, (_, idx) => {
        const k = 11 - idx;
        const e = (1.0 + k * 0.05).toFixed(2);
        const i = (-0.2 - 0.5 * Math.sin((k / 12) * Math.PI)).toFixed(4);
        return `"reverse\nsegment, ${k}",${e},${i},2.5`;
      }),
    ].join('\r\n');

    expect(splitLogicalCsvLines(rawCsv)).toHaveLength(26);
    const parsed = parseCvFileBytes('multiline_rfc4180.csv', UTF8.encode(rawCsv));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].nominalScanRateMvPerS).toBeCloseTo(2.5, 8);
    expect(parsed[0].cycles[0].potentialV.length).toBeGreaterThanOrEqual(24);
  });

  it('regression #8 (B13): rejects cycling / pulse tables containing Step_Type, Step_Index, or Charge/Discharge Capacity headers', () => {
    for (const cyclingCsv of [
      [
        'Cycle_Index,Step_Type,Step_Time_s,Voltage_V,Current_mA,Charge_Capacity_mAh',
        '1,CC_Chg,10,3.65,12.0,0.033',
        '1,CC_Chg,20,3.72,12.0,0.067',
        '1,CC_DChg,30,3.68,-12.0,0.067',
        '1,CC_DChg,40,3.55,-12.0,0.067',
      ].join('\n'),
      [
        '循环号,工步类型,工步时间/s,电压/V,电流/mA,放电容量/mAh',
        '1,恒流充电,10,3.70,5.0,0.00',
        '1,恒流充电,20,3.85,5.0,0.00',
        '1,恒流放电,30,3.75,-5.0,0.02',
        '1,恒流放电,40,3.60,-5.0,0.04',
      ].join('\n'),
      [
        'Time(s),Step ID,Potential(V),Current(mA)',
        '0,1,3.20,1.0',
        '10,1,3.30,1.0',
        '20,2,3.25,-1.0',
        '30,2,3.15,-1.0',
      ].join('\n'),
      [
        'Time(s),Step_Type,Scan Rate(mV/s),Potential(V),Current(mA)',
        '0,CC_Chg,1.0,3.20,1.0',
        '10,CC_Chg,1.0,3.30,1.0',
        '20,CC_Dchg,1.0,3.25,-1.0',
        '30,CC_Dchg,1.0,3.15,-1.0',
      ].join('\n'),
    ]) {
      expect(() => parseCvFileBytes('neware_export.csv', UTF8.encode(cyclingCsv))).toThrow(
        CYCLING_STEP_TABLE_UNSUPPORTED_MESSAGE,
      );
    }
  });

  it('regression #9 (B11 & B12): keeps folder1/scan.csv and folder2/scan.csv distinct via sourcePath while migrating legacy archive overrides on same-bytes re-import', () => {
    const makeSimpleCsv = (amp: number) =>
      [
        'Potential/V,Current/mA',
        '1.00,0.10',
        `1.30,${amp.toFixed(3)}`,
        '1.60,0.12',
        `1.30,${(-amp).toFixed(3)}`,
        '1.00,-0.10',
      ].join('\n');

    const cFolder1 = parseCvFileBytes('folder1/scan.csv', UTF8.encode(makeSimpleCsv(1.2)))[0];
    const cFolder2 = parseCvFileBytes('folder2\\scan.csv', UTF8.encode(makeSimpleCsv(2.4)))[0];

    expect(cFolder1.fileName).toBe('scan.csv');
    expect(cFolder2.fileName).toBe('scan.csv');
    expect(cFolder1.sourcePath).toBe('folder1/scan.csv');
    expect(cFolder2.sourcePath).toBe('folder2/scan.csv');
    expect(cFolder1.curveId).not.toBe(cFolder2.curveId);

    const bothMerged = mergeImportedCvCurves([cFolder1], [cFolder2]);
    expect(bothMerged).toHaveLength(2);

    // Legacy content-hashed archive curve (`cv-<sha12>-0`, no sourcePath) with same contentSignature & basename
    const legacyCurve = {
      ...cFolder1,
      curveId: 'cv-deadbeef1234-0',
      sourcePath: undefined,
    };
    const legacyOverrides = {
      [legacyCurve.curveId]: {
        contentSignature: legacyCurve.contentSignature,
        scanRateMvPerS: '1.75',
        signConventionOverride: 'polarographic_cathodic_pos' as const,
      },
    };

    const migratedCurves = mergeImportedCvCurves([legacyCurve, cFolder2], [cFolder1]);
    expect(migratedCurves).toHaveLength(2);
    expect(migratedCurves.map((c) => c.curveId).sort()).toEqual(
      [cFolder1.curveId, cFolder2.curveId].sort(),
    );

    const migratedOv = pruneCvScanRateOverrides(
      migrateCvOverridesForReimport([legacyCurve, cFolder2], legacyOverrides, [cFolder1]),
      migratedCurves,
    );
    expect(migratedOv).toEqual({
      [cFolder1.curveId]: {
        contentSignature: cFolder1.contentSignature,
        scanRateMvPerS: '1.75',
        signConventionOverride: 'polarographic_cathodic_pos',
      },
    });
  });
});
