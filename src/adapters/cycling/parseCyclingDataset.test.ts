import { describe, expect, it } from 'vitest';
import { parseAndAnalyzeCyclingBytes, runCyclingAnalysisInWorker } from '../../app/cyclingWorker';
import { createXlsxWorkbook } from '../../platform/xlsx';
import { analyzeCyclingDataset, computeBranchIcaDva } from '../../science/cycling';
import { buildCyclingWorkbookSheets } from '../../workspaces/kinetics/CyclingTab';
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

  it('Regression #6 & #7: parses and analyzes a 150,000-point first charge half-cycle with zero RangeError stack overflow, normalizes datasetId paths, and honors AbortSignal', async () => {
    expect(deriveCyclingDatasetId('  BatchA\\Sub\\Cell_01.CSV  ')).toBe('batcha/sub/cell_01.csv');
    expect(deriveCyclingDatasetId('BatchA/Cell.csv')).not.toBe(deriveCyclingDatasetId('BatchB/Cell.csv'));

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
    // Add discharge + Cycle 2 charge so multi-cycle transitions also run across the 150k array
    csvChunks.push('1,2,CC_DChg,150001,4.15,-10.0,0,0.0');
    csvChunks.push('1,2,CC_DChg,151800,3.60,-10.0,0,4.8');
    csvChunks.push('1,2,CC_DChg,153600,3.00,-10.0,0,9.6');
    csvChunks.push('2,3,CC_Chg,153601,3.10,10.0,0.0,0');
    csvChunks.push('2,3,CC_Chg,157200,4.20,10.0,9.9,0');

    const bigBytes = utf8(csvChunks.join('\n'));
    const bigDs = await parseCyclingDatasetBytes('massive_150k.csv', bigBytes);
    expect(bigDs.branches[0].voltageV.length).toBe(nBig);
    const bigAnalysis = analyzeCyclingDataset(bigDs);
    expect(bigAnalysis.cycleRows[0].qChargeMah).toBeCloseTo(10.0, 3);
    expect(bigAnalysis.cycleRows[0].qDischargeMah).toBeCloseTo(9.6, 3);

    const abortedCtrl = new AbortController();
    abortedCtrl.abort();
    await expect(
      parseAndAnalyzeCyclingBytes({
        fileName: 'aborted.csv',
        bytes: utf8('Time(s),Voltage(V),Current(mA)\n0,3.2,5\n10,3.3,5'),
        signal: abortedCtrl.signal,
      }),
    ).rejects.toThrow('cycling_worker_aborted');
  });
});
