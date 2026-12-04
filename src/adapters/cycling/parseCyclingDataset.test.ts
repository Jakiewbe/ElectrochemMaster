import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseAndAnalyzeCyclingBytes, runCyclingAnalysisInWorker } from '../../app/cyclingWorker';
import { createXlsxWorkbook } from '../../platform/xlsx';
import { analyzeCyclingDataset, computeBranchIcaDva } from '../../science/cycling';
import { sha256Hex } from '../../science/hash';
import {
  CyclingTab,
  buildCyclingWorkbookSheets,
  createDefaultCyclingDatasetSettings,
} from '../../workspaces/kinetics/CyclingTab';
import { CYCLING_DEMO_NOMINAL_ONE_C_MA, createCyclingRateDemoDataset } from './cyclingDemo';
import { deriveCyclingDatasetId, parseCyclingDatasetBytes } from './parseCyclingDataset';

const utf8 = (text: string) => new TextEncoder().encode(text);

describe('adapters/cycling parseCyclingDatasetBytes & 4 capacity conventions', () => {
  it('Convention 1 (per_step_or_half_cycle): parses explicit Cycle CSV including CC+CV same-polarity step carry-over', async () => {
    const lines = [
      'Cycle,Step_ID,Step_Type,Total_Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh),Discharge_Capacity(mAh)',
      // Cycle 1: CC_Chg (8.0 mAh) + CV_Chg (resets to 0 -> 1.5 mAh, total 9.5 mAh), then CC_DChg (9.2 mAh)
      '1,1,CC_Chg,0,3.20,10.0,0.0,0.0',
      '1,1,CC_Chg,1440,3.80,10.0,4.0,0.0',
      '1,1,CC_Chg,2880,4.20,10.0,8.0,0.0',
      '1,2,CV_Chg,2980,4.20,5.0,0.1,0.0',
      '1,2,CV_Chg,3600,4.20,0.8,1.5,0.0',
      '1,3,Rest,3720,4.18,0.0,0.0,0.0',
      '1,4,CC_DChg,3720,4.15,-10.0,0.0,0.0',
      '1,4,CC_DChg,5376,3.70,-10.0,0.0,4.6',
      '1,4,CC_DChg,7032,3.00,-10.0,0.0,9.2',
      // Cycle 2: CC_Chg (9.4 mAh) + CC_DChg (9.3 mAh)
      '2,5,CC_Chg,7100,3.20,10.0,0.0,0.0',
      '2,5,CC_Chg,8792,3.82,10.0,4.7,0.0',
      '2,5,CC_Chg,10484,4.20,10.0,9.4,0.0',
      '2,6,CC_DChg,10500,4.16,-10.0,0.0,0.0',
      '2,6,CC_DChg,12174,3.69,-10.0,0.0,4.65',
      '2,6,CC_DChg,13848,3.00,-10.0,0.0,9.3',
    ];

    const ds = await parseCyclingDatasetBytes('neware_export.csv', utf8(lines.join('\n')));
    expect(ds.capacityConvention).toBe('per_step_or_half_cycle');
    expect(ds.cycleNumberSource).toBe('explicit_column');
    expect(ds.cycleNumbers).toEqual([1, 2]);

    const analysis = analyzeCyclingDataset(ds);
    expect(analysis.cycleRows[0].qChargeMah).toBeCloseTo(9.5, 4);
    expect(analysis.cycleRows[0].qDischargeMah).toBeCloseTo(9.2, 4);
    expect(analysis.cycleRows[0].qcFlags).toContain('cv_hold_present');
    expect(analysis.cycleRows[1].qChargeMah).toBeCloseTo(9.4, 4);
    expect(analysis.cycleRows[1].qDischargeMah).toBeCloseTo(9.3, 4);
  });

  it('Convention 2 (per_cycle_reset): detects capacity held across opposite polarity within a cycle and reset at cycle boundary', async () => {
    const lines = [
      'Cycle_Index,Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh),Discharge_Capacity(mAh)',
      // Cycle 1: Q_chg rises 0->10, then stays 10 during DChg while Q_dchg rises 0->9.8
      '1,0,3.10,5.0,0.0,0.0',
      '1,3600,3.75,5.0,5.0,0.0',
      '1,7200,4.20,5.0,10.0,0.0',
      '1,7210,4.15,-5.0,10.0,0.0',
      '1,10738,3.68,-5.0,10.0,4.9',
      '1,14266,3.00,-5.0,10.0,9.8',
      // Cycle 2: resets to 0!
      '2,14300,3.12,5.0,0.0,0.0',
      '2,17864,3.76,5.0,4.95,0.0',
      '2,21428,4.20,5.0,9.9,0.0',
      '2,21440,4.15,-5.0,9.9,0.0',
      '2,24968,3.67,-5.0,9.9,4.9',
      '2,28496,3.00,-5.0,9.9,9.8',
    ];

    const ds = await parseCyclingDatasetBytes('cycle_reset.csv', utf8(lines.join('\n')));
    expect(ds.capacityConvention).toBe('per_cycle_reset');
    const analysis = analyzeCyclingDataset(ds);
    expect(analysis.cycleRows[0].qChargeMah).toBeCloseTo(10.0, 4);
    expect(analysis.cycleRows[0].qDischargeMah).toBeCloseTo(9.8, 4);
    expect(analysis.cycleRows[1].qChargeMah).toBeCloseTo(9.9, 4);
    expect(analysis.cycleRows[1].qDischargeMah).toBeCloseTo(9.8, 4);
  });

  it('Convention 3 (experiment_cumulative): subtracts prior branch baseline across 5 cycles so Cycle 5 equals single-cycle delta, NOT 5x cumulative!', async () => {
    const rows = [
      'Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh),Discharge_Capacity(mAh)',
    ];
    let t = 0;
    let cumChg = 0;
    let cumDchg = 0;
    for (let cyc = 1; cyc <= 5; cyc += 1) {
      const chgDelta = 10.0;
      const dchgDelta = 9.9;
      for (let k = 0; k <= 10; k += 1) {
        const frac = k / 10;
        rows.push(
          `${t},${(3.2 + frac * 1.0).toFixed(3)},10.0,${(cumChg + frac * chgDelta).toFixed(4)},${cumDchg.toFixed(4)}`,
        );
        t += 360;
      }
      cumChg += chgDelta;

      // Rest
      rows.push(`${t},4.18,0.0,${cumChg.toFixed(4)},${cumDchg.toFixed(4)}`);
      t += 60;

      for (let k = 0; k <= 10; k += 1) {
        const frac = k / 10;
        rows.push(
          `${t},${(4.2 - frac * 1.2).toFixed(3)},-10.0,${cumChg.toFixed(4)},${(cumDchg + frac * dchgDelta).toFixed(4)}`,
        );
        t += 356.4;
      }
      cumDchg += dchgDelta;
    }

    const ds = await parseCyclingDatasetBytes('cumulative_5cyc.csv', utf8(rows.join('\n')));
    expect(ds.capacityConvention).toBe('experiment_cumulative');
    expect(ds.cycleNumberSource).toBe('reconstructed_polarity');
    expect(ds.cycleNumbers).toEqual([1, 2, 3, 4, 5]);

    const analysis = analyzeCyclingDataset(ds);
    expect(analysis.cycleRows).toHaveLength(5);
    // Crucial check: Cycle 5 raw cumulative capacity reached 50.0 mAh / 49.5 mAh,
    // but Cycle 5 single-cycle capacity MUST be 10.0 mAh and 9.9 mAh!
    expect(analysis.cycleRows[4].qChargeMah).toBeCloseTo(10.0, 4);
    expect(analysis.cycleRows[4].qDischargeMah).toBeCloseTo(9.9, 4);
    expect(analysis.cycleRows[4].coulombicEfficiencyPct).toBeCloseTo(99.0, 3);
  });

  it('Convention 4 (integrated_current_time): integrates I-t trapezoidally when capacity columns are absent and skips large time gaps with warning', async () => {
    // 36 mA for 100 s = 1.000 mAh! Insert a 500 s logger outage mid-charge (> 10 * 10 s median dt).
    const rows = [
      'Time(s),Voltage(V),Current(mA)',
      '0,3.20,36.0',
      '10,3.30,36.0',
      '20,3.40,36.0',
      '30,3.50,36.0',
      '40,3.60,36.0',
      '50,3.70,36.0',
      // 500 s logger dropout gap between t=50 and t=550 (50x median 10 s) -> skipped!
      '550,3.71,36.0',
      '560,3.80,36.0',
      '570,3.90,36.0',
      '580,4.00,36.0',
      '590,4.10,36.0',
      '600,4.20,36.0',
      // Discharge: 100 s continuous at -36 mA = 1.000 mAh
      '610,4.15,0.0',
      '620,4.12,-36.0',
      '645,3.85,-36.0',
      '670,3.60,-36.0',
      '695,3.30,-36.0',
      '720,3.00,-36.0',
    ];

    const ds = await parseCyclingDatasetBytes('no_cap_with_gap.csv', utf8(rows.join('\n')));
    expect(ds.capacityConvention).toBe('integrated_current_time');
    expect(ds.warnings.some((w) => w.includes('time_gap_detected'))).toBe(true);

    const analysis = analyzeCyclingDataset(ds);
    // Charge integrated 10 valid intervals of 10s at 36 mA = 100s * 36mA / 3600 = 1.000 mAh (skipped 500s gap!)
    expect(analysis.cycleRows[0].qChargeMah).toBeCloseTo(1.0, 4);
    expect(analysis.cycleRows[0].qDischargeMah).toBeCloseTo(1.0, 4);
    expect(analysis.cycleRows[0].qcFlags).toContain('time_gap_detected');
  });

  it('parses BioLogic EC-Lab .mpt multi-cycle ASCII with 0-based cycle number and cumulative Q charge/discharge/mA.h', async () => {
    const mptLines = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 6',
      'Device : VMP-300',
      'Mass of active material : 5.0 mg',
      'I Range : 10 mA',
      'mode\tox/red\ttime/s\tEwe/V\t<I>/mA\tcycle number\tQ charge/mA.h\tQ discharge/mA.h',
      // Cycle 0 (normalized to Cycle 1)
      '1\t1\t0\t3.20\t2.0\t0\t0.0\t0.0',
      '1\t1\t900\t3.75\t2.0\t0\t0.5\t0.0',
      '1\t1\t1800\t4.20\t2.0\t0\t1.0\t0.0',
      '1\t0\t1801\t4.15\t-2.0\t0\t1.0\t0.0',
      '1\t0\t2701\t3.65\t-2.0\t0\t1.0\t0.49',
      '1\t0\t3601\t3.00\t-2.0\t0\t1.0\t0.98',
      // Cycle 1 (normalized to Cycle 2) with experiment-cumulative capacities
      '1\t1\t3602\t3.22\t2.0\t1\t1.0\t0.98',
      '1\t1\t4502\t3.76\t2.0\t1\t1.5\t0.98',
      '1\t1\t5402\t4.20\t2.0\t1\t2.0\t0.98',
      '1\t0\t5403\t4.15\t-2.0\t1\t2.0\t0.98',
      '1\t0\t6303\t3.66\t-2.0\t1\t2.0\t1.475',
      '1\t0\t7203\t3.00\t-2.0\t1\t2.0\t1.97',
    ];

    const ds = await parseCyclingDatasetBytes('cell_gcpl.mpt', utf8(mptLines.join('\n')));
    expect(ds.sourceFormat).toBe('biologic_mpt');
    expect(ds.capacityConvention).toBe('experiment_cumulative');
    expect(ds.cycleNumberSource).toBe('explicit_column');
    expect(ds.cycleNumbers).toEqual([1, 2]);
    expect(ds.metadata.activeMassMg).toBeCloseTo(5.0, 4);

    const analysis = analyzeCyclingDataset(ds);
    // 1.0 mAh / 0.005 g = 200 mAh/g
    expect(analysis.cycleRows[0].qChargeMahPerG).toBeCloseTo(200.0, 3);
    expect(analysis.cycleRows[0].qDischargeMahPerG).toBeCloseTo(196.0, 3);
    expect(analysis.cycleRows[1].qChargeMahPerG).toBeCloseTo(200.0, 3);
    expect(analysis.cycleRows[1].qDischargeMahPerG).toBeCloseTo(198.0, 3);
  });

  it('detects same-path file replacement via contentSignature and validates demo + worker fallback + XLSX sheet builder', async () => {
    const csvA = [
      'Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh),Discharge_Capacity(mAh)',
      '0,3.2,5,0,0',
      '3600,4.2,5,5,0',
      '7200,3.0,-5,0,4.9',
    ].join('\n');
    const csvB = [
      'Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh),Discharge_Capacity(mAh)',
      '0,3.2,5,0,0',
      '3600,4.2,5,6,0',
      '7200,3.0,-5,0,5.8',
    ].join('\n');

    const resA = await parseAndAnalyzeCyclingBytes({ fileName: 'same_name.csv', bytes: utf8(csvA) });
    const resB = await parseAndAnalyzeCyclingBytes({ fileName: 'same_name.csv', bytes: utf8(csvB) });

    expect(resA.dataset.datasetId).toBe(resB.dataset.datasetId);
    expect(resA.dataset.contentSignature).not.toBe(resB.dataset.contentSignature);
    expect(resA.analysis.cycleRows[0].qDischargeMah).toBeCloseTo(4.9, 4);
    expect(resB.analysis.cycleRows[0].qDischargeMah).toBeCloseTo(5.8, 4);

    const demo = createCyclingRateDemoDataset();
    const demoAnalysis = await runCyclingAnalysisInWorker({
      dataset: demo,
      config: {
        nominalOneCMa: CYCLING_DEMO_NOMINAL_ONE_C_MA,
        selectedOverlayCycles: [1, 4, 7, 10, 14, 25],
      },
    });

    expect(demoAnalysis.cycleRows).toHaveLength(25);
    expect(demoAnalysis.rateStages.length).toBeGreaterThanOrEqual(5);
    expect(demoAnalysis.icaPeaks.length).toBeGreaterThanOrEqual(12);

    const sheets = buildCyclingWorkbookSheets(demo, demoAnalysis);
    expect(sheets.map((s) => s.name)).toEqual([
      'Cycle_Summary',
      'Rate_Stages',
      'ICA_Peaks',
      'ICA_DVA_Curves',
      'Voltage_Profiles',
      'Metadata',
    ]);
    expect(sheets[0].rows.length).toBe(25);
    for (const sheet of sheets) {
      expect(sheet.columns.length).toBeGreaterThan(0);
      for (const row of sheet.rows) {
        for (const cell of Object.values(row)) {
          if (typeof cell === 'number') {
            expect(Number.isFinite(cell)).toBe(true);
          }
        }
      }
    }

    // Verify end-to-end XLSX ZIP binary generation and polarization peak shift direction on demo
    const workbookBlob = await createXlsxWorkbook(sheets);
    expect(workbookBlob.size).toBeGreaterThan(1024);
    const zipBytes = new Uint8Array(await workbookBlob.arrayBuffer());
    expect(zipBytes[0]).toBe(0x50); // 'P'
    expect(zipBytes[1]).toBe(0x4b); // 'K'

    const c25ChgPeak1 = demoAnalysis.icaPeaks.find(
      (p) => p.cycleNumber === 25 && p.polarity === 'charge' && p.peakOrder === 1,
    );
    const c25DchgPeak1 = demoAnalysis.icaPeaks.find(
      (p) => p.cycleNumber === 25 && p.polarity === 'discharge' && p.peakOrder === 1,
    );
    expect(c25ChgPeak1?.shiftMvVsRefCycle).toBeGreaterThan(5);
    expect(c25DchgPeak1?.shiftMvVsRefCycle).toBeLessThan(-5);
  });

  it('Regression #3: .xlsx preserves explicit sparse Cycle numbers [10, 12] identically to CSV without merging adjacent charge branches into Cycle 1', async () => {
    const columns = ['Cycle', 'Step_Index', 'Step_Type', 'Time(s)', 'Voltage(V)', 'Current(mA)', 'Charge_Capacity(mAh)'];
    const rawRows = [
      { Cycle: 10, Step_Index: 1, Step_Type: 'CC_Chg', 'Time(s)': 0, 'Voltage(V)': 3.2, 'Current(mA)': 5.0, 'Charge_Capacity(mAh)': 0.0 },
      { Cycle: 10, Step_Index: 1, Step_Type: 'CC_Chg', 'Time(s)': 1800, 'Voltage(V)': 3.7, 'Current(mA)': 5.0, 'Charge_Capacity(mAh)': 2.5 },
      { Cycle: 10, Step_Index: 1, Step_Type: 'CC_Chg', 'Time(s)': 3600, 'Voltage(V)': 4.2, 'Current(mA)': 5.0, 'Charge_Capacity(mAh)': 5.0 },
      { Cycle: 12, Step_Index: 1, Step_Type: 'CC_Chg', 'Time(s)': 7200, 'Voltage(V)': 3.22, 'Current(mA)': 5.0, 'Charge_Capacity(mAh)': 0.0 },
      { Cycle: 12, Step_Index: 1, Step_Type: 'CC_Chg', 'Time(s)': 9000, 'Voltage(V)': 3.75, 'Current(mA)': 5.0, 'Charge_Capacity(mAh)': 2.4 },
      { Cycle: 12, Step_Index: 1, Step_Type: 'CC_Chg', 'Time(s)': 10800, 'Voltage(V)': 4.2, 'Current(mA)': 5.0, 'Charge_Capacity(mAh)': 4.8 },
    ];

    const xlsxBlob = await createXlsxWorkbook([{ name: 'Record', columns, rows: rawRows }]);
    const xlsxBytes = new Uint8Array(await xlsxBlob.arrayBuffer());
    const parsedXlsx = await parseCyclingDatasetBytes('sparse_10_12.xlsx', xlsxBytes);

    expect(parsedXlsx.sourceFormat).toBe('tabular_xlsx');
    expect(parsedXlsx.cycleNumberSource).toBe('explicit_column');
    expect(parsedXlsx.cycleNumbers).toEqual([10, 12]);

    const analysis = analyzeCyclingDataset(parsedXlsx);
    expect(analysis.cycleRows.map((r) => r.cycleNumber)).toEqual([10, 12]);
    expect(analysis.cycleRows[0].qChargeMah).toBeCloseTo(5.0, 4);
    expect(analysis.cycleRows[1].qChargeMah).toBeCloseTo(4.8, 4);
  });

  it('Regression #4A & #4B: sums per-step CC(2.00)+CV(0.75->1.00)=3.00 mAh accurately and catches 3-point [0, 1, 3601]s time gap via lower-quartile dtRef', async () => {
    // 4A: CC ends at 2.00 mAh; CV resets at step start and logs first row at 0.75 mAh, last row at 1.00 mAh
    const ccCvLines = [
      'Cycle,Step_Index,Step_Type,Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh),Discharge_Capacity(mAh)',
      '1,1,CC_Chg,0,3.20,10.0,0.00,0.00',
      '1,1,CC_Chg,360,3.70,10.0,1.00,0.00',
      '1,1,CC_Chg,720,4.20,10.0,2.00,0.00',
      '1,2,CV_Chg,1020,4.20,4.0,0.75,0.00',
      '1,2,CV_Chg,1320,4.20,0.8,1.00,0.00',
      '1,3,CC_DChg,1400,4.15,-10.0,0.00,0.00',
      '1,3,CC_DChg,2444,3.00,-10.0,0.00,2.90',
    ];
    const ds4A = await parseCyclingDatasetBytes('cc_cv_high_first_sample.csv', utf8(ccCvLines.join('\n')));
    expect(ds4A.capacityConvention).toBe('per_step_or_half_cycle');
    expect(ds4A.branches[0].capacityMah).toEqual([0, 1.0, 2.0, 2.75, 3.0]);
    const an4A = analyzeCyclingDataset(ds4A);
    expect(an4A.cycleRows[0].qChargeMah).toBeCloseTo(3.0, 5);

    // 4B: 3-point [0, 1, 3601] s step at 10 mA with no capacity columns -> dt = [1, 3600], lower quartile = 1 s
    const gap3PtLines = [
      'Time(s),Voltage(V),Current(mA)',
      '0,3.20,10.0',
      '1,3.21,10.0',
      '3601,4.20,10.0',
    ];
    const ds4B = await parseCyclingDatasetBytes('three_point_gap.csv', utf8(gap3PtLines.join('\n')));
    expect(ds4B.capacityConvention).toBe('integrated_current_time');
    expect(ds4B.branches[0].hadTimeGap).toBe(true);
    expect(ds4B.warnings.some((w) => w.includes('time_gap_detected'))).toBe(true);
    // Only the 1s interval (10 mA * 1 s / 3600 = 0.0027778 mAh) is integrated; the 3600s gap (+10 mAh) is skipped!
    const an4B = analyzeCyclingDataset(ds4B);
    expect(an4B.cycleRows[0].qChargeMah!).toBeCloseTo(10 / 3600, 5);
    expect(an4B.cycleRows[0].qcFlags).toContain('time_gap_detected');
  });

  it('Regression #5A & #5B: CC->CV->CC preserves trailing CC (3.05->3.10 V), while 3-point CC + trailing CV strips CV unconditionally', async () => {
    // 5A: CC (3.00 -> 3.05 V) -> CV (3.05 V) -> CC (3.05 -> 3.10 V)
    const ccCvCcLines = [
      'Cycle,Step_Index,Step_Type,Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh)',
      '1,1,CC_Chg,0,3.00,10.0,0.0',
      '1,1,CC_Chg,100,3.025,10.0,0.5',
      '1,1,CC_Chg,200,3.05,10.0,1.0',
      '1,2,CV_Chg,300,3.05,4.0,0.2',
      '1,2,CV_Chg,400,3.05,1.0,0.3',
      '1,3,CC_Chg,500,3.07,10.0,0.4',
      '1,3,CC_Chg,600,3.09,10.0,0.8',
      '1,3,CC_Chg,700,3.10,10.0,1.0',
    ];
    const ds5A = await parseCyclingDatasetBytes('cc_cv_cc.csv', utf8(ccCvCcLines.join('\n')));
    expect(ds5A.branches[0].hasCvHoldTail).toBe(false);
    expect(ds5A.branches[0].cvTailStartIndex).toBeNull();
    const ica5A = computeBranchIcaDva(ds5A.branches[0], { requestedBinMv: 5, sgWindow: 5 });
    expect(ica5A.strippedCvPoints).toBe(0);
    expect(ica5A.voltageGridV[ica5A.voltageGridV.length - 1]).toBeCloseTo(3.10, 4);

    // 5B: 3 CC points + 2 explicit CV points
    const shortCcCvLines = [
      'Cycle,Step_Index,Step_Type,Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh)',
      '1,1,CC_Chg,0,3.20,10.0,0.0',
      '1,1,CC_Chg,360,3.70,10.0,1.0',
      '1,1,CC_Chg,720,4.20,10.0,2.0',
      '1,2,CV_Chg,900,4.20,3.0,0.2',
      '1,2,CV_Chg,1080,4.20,0.5,0.3',
    ];
    const ds5B = await parseCyclingDatasetBytes('three_cc_plus_cv.csv', utf8(shortCcCvLines.join('\n')));
    expect(ds5B.branches[0].hasCvHoldTail).toBe(true);
    expect(ds5B.branches[0].cvTailStartIndex).toBe(3);
    const ica5B = computeBranchIcaDva(ds5B.branches[0], { requestedBinMv: 20, sgWindow: 5 });
    expect(ica5B.strippedCvPoints).toBe(2);
    expect(ica5B.qcFlags).toContain('cv_hold_stripped');
  });

  it('Regression #6 & #7: parses and analyzes a 150,000-point first charge half-cycle with zero RangeError stack overflow, preserves cyc-<sha256> IDs + sourcePath, and honors AbortSignal', async () => {
    const cellId = deriveCyclingDatasetId('cell_cycle.csv');
    expect(cellId).toMatch(/^cyc-[0-9a-f]{16}$/);
    expect(deriveCyclingDatasetId('  BatchA\\Sub\\Cell_01.CSV  ')).toBe(
      deriveCyclingDatasetId('batcha/sub/cell_01.csv'),
    );
    expect(deriveCyclingDatasetId('folder1/scan.csv')).not.toBe(
      deriveCyclingDatasetId('folder2/scan.csv'),
    );

    const nBig = 150_000;
    const csvChunks: string[] = [
      'Cycle,Step_Index,Step_Type,Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh),Discharge_Capacity(mAh)',
    ];
    for (let i = 0; i < nBig; i += 1) {
      const frac = i / (nBig - 1);
      csvChunks.push(
        `1,1,CC_Chg,${i},${(3.0 + 1.2 * frac).toFixed(5)},10.0,${(10.0 * frac).toFixed(5)},0`,
      );
    }
    csvChunks.push('1,2,CC_DChg,150001,4.15,-10.0,0,0.0');
    csvChunks.push('1,2,CC_DChg,151800,3.60,-10.0,0,4.8');
    csvChunks.push('1,2,CC_DChg,153600,3.00,-10.0,0,9.6');
    csvChunks.push('2,3,CC_Chg,153601,3.10,10.0,0.0,0');
    csvChunks.push('2,3,CC_Chg,157200,4.20,10.0,9.9,0');

    const bigBytes = utf8(csvChunks.join('\n'));
    const bigDs = await parseCyclingDatasetBytes('folderA\\massive_150k.csv', bigBytes);
    expect(bigDs.fileName).toBe('massive_150k.csv');
    expect(bigDs.sourcePath).toBe('folderA/massive_150k.csv');
    expect(bigDs.branches[0].cvTailStartIsExclusive).toBe(true);
    expect(bigDs.branches[0].voltageV.length).toBe(nBig);
    const bigAnalysis = analyzeCyclingDataset(bigDs);
    expect(bigAnalysis.cycleRows[0].qChargeMah).toBeCloseTo(10.0, 3);
    expect(bigAnalysis.cycleRows[0].qDischargeMah).toBeCloseTo(9.6, 3);

    const abortedCtrl = new AbortController();
    abortedCtrl.abort();
    await expect(
      parseCyclingDatasetBytes(
        'aborted_direct.csv',
        utf8('Time(s),Voltage(V),Current(mA)\n0,3.2,5\n10,3.3,5'),
        abortedCtrl.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await expect(
      parseAndAnalyzeCyclingBytes({
        fileName: 'aborted.csv',
        bytes: utf8('Time(s),Voltage(V),Current(mA)\n0,3.2,5\n10,3.3,5'),
        signal: abortedCtrl.signal,
      }),
    ).rejects.toThrow('cycling_worker_aborted');
  });

  it('Regression B7 (Round 2.3): matches Prog. Time(s) + RFC-4180 quoted multiline CSV headers keeping explicit cycles [10, 12], and prefers Record over Step Data in .xlsx', async () => {
    // B7-A: Prog. Time(s) + RFC-4180 multiline quoted header cell + explicit sparse Cycle [10, 12]
    const progTimeCsv = [
      '"Cycle\nNo","Prog. Time(s)","Voltage(V)","Current(mA)","Charge_Capacity(mAh)"',
      '10,0,3.20,5.0,0.0',
      '10,1800,3.75,5.0,2.5',
      '10,3600,4.20,5.0,5.0',
      '12,7200,3.25,5.0,0.0',
      '12,9000,3.80,5.0,2.4',
      '12,10800,4.20,5.0,4.8',
    ].join('\r\n');
    const parsedCsv = await parseCyclingDatasetBytes('prog_time_10_12.csv', utf8(progTimeCsv));
    expect(parsedCsv.cycleNumberSource).toBe('explicit_column');
    expect(parsedCsv.cycleNumbers).toEqual([10, 12]);

    // B7-B: Multi-sheet .xlsx with Step Data first (90 mAh summary) and Record second (1.0 mAh point-by-point)
    const sheetColumns = ['Cycle', 'Prog. Time(s)', 'Voltage(V)', 'Current(mA)', 'Charge_Capacity(mAh)'];
    const stepSummarySheet = {
      name: 'Step Data',
      columns: sheetColumns,
      rows: [
        { Cycle: 1, 'Prog. Time(s)': 3600, 'Voltage(V)': 4.2, 'Current(mA)': 10.0, 'Charge_Capacity(mAh)': 90.0 },
        { Cycle: 2, 'Prog. Time(s)': 7200, 'Voltage(V)': 4.2, 'Current(mA)': 10.0, 'Charge_Capacity(mAh)': 89.0 },
      ],
    };
    const recordDetailSheet = {
      name: 'Record',
      columns: sheetColumns,
      rows: [
        { Cycle: 1, 'Prog. Time(s)': 0, 'Voltage(V)': 3.2, 'Current(mA)': 10.0, 'Charge_Capacity(mAh)': 0.0 },
        { Cycle: 1, 'Prog. Time(s)': 180, 'Voltage(V)': 3.7, 'Current(mA)': 10.0, 'Charge_Capacity(mAh)': 0.5 },
        { Cycle: 1, 'Prog. Time(s)': 360, 'Voltage(V)': 4.2, 'Current(mA)': 10.0, 'Charge_Capacity(mAh)': 1.0 },
      ],
    };
    const xlsxBlob = await createXlsxWorkbook([stepSummarySheet, recordDetailSheet]);
    const xlsxBytes = new Uint8Array(await xlsxBlob.arrayBuffer());
    const parsedXlsx = await parseCyclingDatasetBytes('step_data_and_record.xlsx', xlsxBytes);
    const xlsxAnalysis = analyzeCyclingDataset(parsedXlsx);
    expect(parsedXlsx.cycleNumbers).toEqual([1]);
    expect(xlsxAnalysis.cycleRows[0].qChargeMah).toBeCloseTo(1.0, 5);
  });

  it('Regression B8 (Round 2.3): skips Leakage Current(mA), sums delayed-first-sample per-step CV (2 + 4 = 6 mAh), and catches 20s time gap [0,1,2,22,23]s', async () => {
    // B8-A: Leakage Current(mA) before Current(mA)
    const leakCsv = [
      'Time(s),Voltage(V),Leakage Current(mA),Current(mA)',
      '0,3.20,0.001,10.0',
      '180,3.70,0.001,10.0',
      '360,4.20,0.001,10.0',
    ].join('\n');
    const leakDs = await parseCyclingDatasetBytes('leakage_before_current.csv', utf8(leakCsv));
    expect(leakDs.branches[0].currentMa[0]).toBeCloseTo(10.0, 6);
    expect(analyzeCyclingDataset(leakDs).cycleRows[0].qChargeMah).toBeCloseTo(1.0, 5);

    // B8-B: 10 mA CC ends at t=720s, 2 mAh; per-step reset CV (no Step_Time) logs first sample at t=1800s (dtEarned=1080s) with 3 mAh, last 4 mAh -> 2 + 4 = 6 mAh!
    const delayedCvCsv = [
      'Cycle,Step_Index,Step_Type,Time(s),Voltage(V),Current(mA),Charge_Capacity(mAh)',
      '1,1,CC_Chg,0,3.20,10.0,0.0',
      '1,1,CC_Chg,360,3.70,10.0,1.0',
      '1,1,CC_Chg,720,4.20,10.0,2.0',
      '1,2,CV_Chg,1800,4.20,10.0,3.0',
      '1,2,CV_Chg,2520,4.20,2.0,4.0',
    ].join('\n');
    const delayedCvDs = await parseCyclingDatasetBytes('delayed_cv_first_sample.csv', utf8(delayedCvCsv));
    expect(delayedCvDs.capacityConvention).toBe('per_step_or_half_cycle');
    expect(delayedCvDs.branches[0].capacityMah).toEqual([0, 1.0, 2.0, 5.0, 6.0]);
    expect(analyzeCyclingDataset(delayedCvDs).cycleRows[0].qChargeMah).toBeCloseTo(6.0, 5);

    // B8-C: 10 mA no-capacity table [0, 1, 2, 22, 23 s] intercepts 20s gap (> 10s limit) -> 3s * 10mA / 3600 = 0.0083333 mAh
    const gap20Csv = [
      'Time(s),Voltage(V),Current(mA)',
      '0,3.20,10.0',
      '1,3.21,10.0',
      '2,3.22,10.0',
      '22,3.80,10.0',
      '23,3.81,10.0',
    ].join('\n');
    const gap20Ds = await parseCyclingDatasetBytes('twenty_sec_gap.csv', utf8(gap20Csv));
    expect(gap20Ds.branches[0].hadTimeGap).toBe(true);
    expect(gap20Ds.warnings.some((w) => w.includes('time_gap_detected'))).toBe(true);
    const gap20An = analyzeCyclingDataset(gap20Ds);
    expect(gap20An.cycleRows[0].qChargeMah).toBeCloseTo(30 / 3600, 6);
    expect(gap20An.cycleRows[0].qcFlags).toContain('time_gap_detected');

    // (d) Un-reset cumulative counter across a current step-down (20 mA -> 2 mA: 2 -> 3 -> 4 mAh) must stay 4.0 mAh, never double-count to 6.0 mAh
    const stepDownContCsv = new TextEncoder().encode(
      [
        'Time(s),Step_Index,Step_Type,Voltage(V),Current(mA),Charge_Cap(mAh)',
        '0,1,CC_Chg,3.20,20.0,0.00',
        '180,1,CC_Chg,3.55,20.0,1.00',
        '360,1,CC_Chg,3.90,20.0,2.00',
        '2160,2,CC_Chg,4.05,2.0,3.00',
        '3960,2,CC_Chg,4.18,2.0,4.00',
      ].join('\n'),
    );
    const stepDownDs = await parseCyclingDatasetBytes('stepdown_cont.csv', stepDownContCsv);
    const stepDownAn = analyzeCyclingDataset(stepDownDs);
    expect(stepDownAn.cycleRows[0].qChargeMah).toBeCloseTo(4.0, 6);
  });

  it('Regression B11, B12 & B15 (Round 2.4): matches 68cb1a2/59b04aa legacy keys without cross-directory settings bleed', () => {
    // B11: exact byte-for-byte match with 68cb1a2 on bare filenames
    expect(deriveCyclingDatasetId('cell_cycle.csv')).toBe(
      `cyc-${sha256Hex('cycling-dataset-id-v1\0cell_cycle.csv').slice(0, 16)}`,
    );

    const demo = createCyclingRateDemoDataset();
    const legacyBareFilenameKey = demo.fileName.trim().toLowerCase();
    const legacyIdSettings = {
      ...createDefaultCyclingDatasetSettings(demo, {
        activeMassMg: 18.5,
        nominalOneCMa: CYCLING_DEMO_NOMINAL_ONE_C_MA,
      }),
      datasetId: legacyBareFilenameKey,
    };
    const html = renderToStaticMarkup(
      createElement(CyclingTab, {
        datasets: [demo],
        setDatasets: () => undefined,
        settingsByDatasetId: { [legacyBareFilenameKey]: legacyIdSettings },
        setSettingsByDatasetId: () => undefined,
        selectedDatasetId: demo.datasetId,
        setSelectedDatasetId: () => undefined,
        onNotify: () => undefined,
      }),
    );

    // Migrates from orphaned 59b04aa bare-filename key with matching filename + contentSignature
    expect(html).toContain('value="18.5"');
    // Does NOT bleed 1.23 mg from an active dataset in folder1 to an identical-bytes dataset in folder2
    const dsFolder1 = { ...demo, datasetId: deriveCyclingDatasetId('folder1/cell.csv'), sourcePath: 'folder1/cell.csv', fileName: 'cell.csv' };
    const dsFolder2 = { ...demo, datasetId: deriveCyclingDatasetId('folder2/cell.csv'), sourcePath: 'folder2/cell.csv', fileName: 'cell.csv' };
    const folder2Html = renderToStaticMarkup(
      createElement(CyclingTab, {
        datasets: [dsFolder1, dsFolder2],
        setDatasets: () => undefined,
        settingsByDatasetId: {
          [dsFolder1.datasetId]: createDefaultCyclingDatasetSettings(dsFolder1, { activeMassMg: 1.23 }),
        },
        setSettingsByDatasetId: () => undefined,
        selectedDatasetId: dsFolder2.datasetId,
        setSelectedDatasetId: () => undefined,
        onNotify: () => undefined,
      }),
    );
    expect(folder2Html).not.toContain('value="1.23"');
    // B15: Redundant subtitle spans removed from .ecm-chart-card__head
    expect(html).not.toContain('实线：充电 / 虚线：放电');
    expect(html).not.toContain('Savitzky–Golay 二阶多项式解析导数（自动剥离 CV 恒压拖尾）');
    // Section & chart titles carry explicit 18px / 600 styling
    expect(html).toContain('font-size:18px;font-weight:600');
    // Standalone remove icon button uses 24x24px transparent borderless container
    expect(html).toContain('width:24px;height:24px;padding:0;border:none;background:transparent');
  });
});
