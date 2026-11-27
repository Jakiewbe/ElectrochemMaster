import { describe, expect, it } from 'vitest';
import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import {
  CYCLER_TABULAR_PARSER_PROFILE_ID,
  normalizeCyclerTabular,
  parseCyclerTabular,
} from './cyclerTabular';
import {
  buildNewareDcrEvents,
  classifyNewareProfile,
} from '../neware/events';
import { analyzeDcrEventV1 } from '../../science/dcr/analyze';

async function buildSharedStringsXlsx(): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    compressionMethod: 0,
    useWebWorkers: false,
    useCompressionStream: false,
  });

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Info" sheetId="1" r:id="rId1"/>
    <sheet name="Step" sheetId="2" r:id="rId2"/>
    <sheet name="Record" sheetId="3" r:id="rId3"/>
  </sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
</Relationships>`;

  const strings = [
    'Active Mass(mg)',
    'Summary',
    'Step Index',
    'Step Type',
    'Total Time',
    'Voltage(V)',
    'Current(mA)',
    'Rest',
    'CC_DChg',
    'CC_Chg',
  ];
  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">
${strings.map((s) => `<si><t>${s}</t></si>`).join('')}
</sst>`;

  const infoSheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>3.25</v></c></row>
  <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>42</v></c></row>
</sheetData></worksheet>`;

  const stepSheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
  <row r="1"><c r="A1" t="s"><v>2</v></c><c r="B1" t="s"><v>3</v></c><c r="C1" t="s"><v>4</v></c><c r="D1" t="s"><v>5</v></c><c r="E1" t="s"><v>6</v></c></row>
  <row r="2"><c r="A2"><v>1</v></c><c r="B2" t="s"><v>7</v></c><c r="C2"><v>10</v></c><c r="D2"><v>3.6</v></c><c r="E2"><v>0</v></c></row>
</sheetData></worksheet>`;

  const recordSheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
  <row r="1"><c r="A1" t="s"><v>2</v></c><c r="B1" t="s"><v>3</v></c><c r="C1" t="s"><v>4</v></c><c r="D1" t="s"><v>5</v></c><c r="E1" t="s"><v>6</v></c></row>
  <row r="2"><c r="A2"><v>1</v></c><c r="B2" t="s"><v>7</v></c><c r="C2"><v>0</v></c><c r="D2"><v>3.700</v></c><c r="E2"><v>0</v></c></row>
  <row r="3"><c r="A3"><v>1</v></c><c r="B3" t="s"><v>7</v></c><c r="C3"><v>10</v></c><c r="D3"><v>3.700</v></c><c r="E3"><v>0</v></c></row>
  <row r="4"><c r="A4"><v>2</v></c><c r="B4" t="s"><v>8</v></c><c r="C4"><v>10</v></c><c r="D4"><v>3.620</v></c><c r="E4"><v>100</v></c></row>
  <row r="5"><c r="A5"><v>2</v></c><c r="B5" t="s"><v>8</v></c><c r="C5"><v>20</v></c><c r="D5"><v>3.580</v></c><c r="E5"><v>100</v></c></row>
  <row r="6"><c r="A6"><v>3</v></c><c r="B6" t="s"><v>7</v></c><c r="C6"><v>20</v></c><c r="D6"><v>3.640</v></c><c r="E6"><v>0</v></c></row>
  <row r="7"><c r="A7"><v>3</v></c><c r="B7" t="s"><v>7</v></c><c r="C7"><v>60</v></c><c r="D7"><v>3.660</v></c><c r="E7"><v>0</v></c></row>
  <row r="8"><c r="A8"><v>4</v></c><c r="B8" t="s"><v>9</v></c><c r="C8"><v>60</v></c><c r="D8"><v>3.720</v></c><c r="E8"><v>-100</v></c></row>
  <row r="9"><c r="A9"><v>4</v></c><c r="B9" t="s"><v>9</v></c><c r="C9"><v>70</v></c><c r="D9"><v>3.760</v></c><c r="E9"><v>-100</v></c></row>
</sheetData></worksheet>`;

  await writer.add('xl/workbook.xml', new TextReader(workbookXml));
  await writer.add('xl/_rels/workbook.xml.rels', new TextReader(relsXml));
  await writer.add('xl/sharedStrings.xml', new TextReader(sharedStringsXml));
  await writer.add('xl/worksheets/sheet1.xml', new TextReader(infoSheetXml));
  await writer.add('xl/worksheets/sheet2.xml', new TextReader(stepSheetXml));
  await writer.add('xl/worksheets/sheet3.xml', new TextReader(recordSheetXml));
  return writer.close();
}

describe('Generic cycler tabular (.csv/.txt/.tsv/.xlsx) adapter', () => {
  it('parses Chinese Neware CSV with metadata header, active mass, and temperature', async () => {
    const csv = [
      '测试信息,NCM811_GITT',
      '活性物质质量(mg),1.85',
      '备注,GITT半电池测试',
      '工步号,工步类型,总时间(s),电压(V),电流(mA),充电容量(mAh),放电容量(mAh),温度(°C)',
      '1,静置,0,3.850,0,0,0,25.0',
      '1,静置,60,3.851,0,0,0,25.0',
      '2,恒流放电,60,3.810,-0.5,0,0,25.1',
      '2,恒流放电,360,3.750,-0.5,0,0.0417,25.1',
      '3,静置,360,3.770,0,0,0.0417,25.0',
      '3,静置,1560,3.790,0,0,0.0417,25.0',
    ].join('\r\n');

    const dataset = await normalizeCyclerTabular(new TextEncoder().encode(csv), 'ncm_zh.csv');
    expect(dataset.metadata.parserProfileId).toBe(CYCLER_TABULAR_PARSER_PROFILE_ID);
    expect(dataset.metadata.activeMassMg).toBeCloseTo(1.85, 6);
    expect(dataset.metadata.remark).toContain('GITT半电池测试');
    expect(dataset.rows).toHaveLength(6);
    expect(dataset.rows[2].currentA).toBeCloseTo(-0.0005, 9);
    expect(dataset.rows[3].dischargeCapacityAh).toBeCloseTo(0.0417e-3, 9);
    expect(dataset.rows[3].temperatureC).toBeCloseTo(25.1, 6);
    expect(classifyNewareProfile(dataset).analysisKind).toBe('gitt');
  });

  it('corrects positive LAND discharge currents using Step Type and parses hh:mm:ss timestamps', async () => {
    const tsv = [
      '# Active Mass: 2.0 mg',
      'Step Index\tStep Type\tTotal Time\tVoltage(V)\tCurrent(mA)',
      '1\tRest\t00:00:00.000\t3.600\t0.0',
      '1\tRest\t00:01:00.000\t3.600\t0.0',
      '2\tCC_DChg\t00:01:00.000\t3.550\t20.0',
      '2\tCC_DChg\t00:01:05.500\t3.520\t20.0',
      '2\tCC_DChg\t00:01:10.000\t3.500\t20.0',
      '3\tRest\t00:01:10.000\t3.530\t0.0',
      '3\tRest\t00:02:00.000\t3.570\t0.0',
    ].join('\n');

    const dataset = await normalizeCyclerTabular(new TextEncoder().encode(tsv), 'land_positive_dchg.txt');
    expect(dataset.metadata.sourceTimeResolutionNs).toBe(1_000_000n);
    expect(dataset.rows[2].canonicalStepType).toBe('discharge');
    expect(dataset.rows[2].currentA).toBeCloseTo(-0.02, 9);
    expect(dataset.rows[3].elapsedTimeS).toBeCloseTo(65.5, 6);
    expect(dataset.rows[3].stepElapsedTimeTicks).toBe(5_500n);

    const cls = classifyNewareProfile(dataset);
    expect(cls.analysisKind).toBe('dcr');
    expect(cls.dcrProtocolKind).toBe('single_pulse');
  });

  it('reconstructs cumulative elapsed time when only Step Time is exported', async () => {
    const csv = [
      'Step,State,Step Time(s),Voltage(V),Current(A)',
      '1,Rest,0,3.2,0.5',
      '1,Rest,30,3.2,0.0',
      '2,Discharge,0,3.1,1.0',
      '2,Discharge,10,3.0,1.0',
      '3,Charge,0,3.1,-1.0',
      '3,Charge,10,3.3,-1.0',
    ].join('\n');

    const dataset = await normalizeCyclerTabular(new TextEncoder().encode(csv), 'step_time_only.csv');
    expect(dataset.rows.map((r) => r.elapsedTimeS)).toEqual([0, 30, 30, 40, 40, 50]);
    expect(dataset.rows[0].currentA).toBe(0);
    expect(dataset.rows[2].currentA).toBe(-1.0);
    expect(dataset.rows[4].currentA).toBe(1.0);
  });

  it('parses multi-sheet .xlsx preferring Record over Step/Info and fixing polarity into HPPC events', async () => {
    const xlsxBytes = await buildSharedStringsXlsx();
    const dataset = await normalizeCyclerTabular(xlsxBytes, 'neware_hppc.xlsx');

    expect(dataset.metadata.activeMassMg).toBeCloseTo(3.25, 6);
    expect(dataset.rows).toHaveLength(8);
    expect(dataset.rows[0].sourceSheet).toBe('Record');
    // Discharge had +100 mA in raw sheet -> normalized negative; Charge had -100 mA -> normalized positive
    expect(dataset.rows[2].currentA).toBeCloseTo(-0.1, 9);
    expect(dataset.rows[6].currentA).toBeCloseTo(0.1, 9);

    const cls = classifyNewareProfile(dataset);
    expect(cls.analysisKind).toBe('dcr');
    expect(cls.vendorProfileId).toBe('pulse-dcr-hppc-v1');
    expect(cls.dcrProtocolKind).toBe('hppc_bidirectional');

    const events = buildNewareDcrEvents(dataset);
    expect(events).toHaveLength(2);
    expect(events[0].hppcPairId).toBeTruthy();
    expect(events[0].hppcPairId).toBe(events[1].hppcPairId);
    expect(events[0].pulsePolarity).toBe('discharge');
    expect(events[1].pulsePolarity).toBe('charge');
  });

  it('anchors step transition timing from explicit Step Time when Total Time = 61s and Step Time = 1s -> DCR_1s = 0.10 ohm', async () => {
    const csvWithStepTime = [
      'Step Index,Step Type,Total Time(s),Step Time(s),Voltage(V),Current(A)',
      '1,Rest,0,0,3.600,0',
      '1,Rest,30,30,3.600,0',
      '1,Rest,60,60,3.600,0',
      '2,CC_DChg,61,1,3.500,-1.0',
      '2,CC_DChg,65,5,3.450,-1.0',
      '2,CC_DChg,70,10,3.420,-1.0',
      '3,Rest,70,0,3.520,0',
      '3,Rest,120,50,3.560,0',
    ].join('\n');
    const bytes = new TextEncoder().encode(csvWithStepTime);
    const parsed = await parseCyclerTabular(bytes, 'dcr_with_step_time.csv');
    expect(parsed.hasExplicitStepTime).toBe(true);
    expect(parsed.records[3].stepTimeNs).toBe(1_000_000_000n);

    const dataset = await normalizeCyclerTabular(bytes, 'dcr_with_step_time.csv');
    expect(dataset.rows[3].stepElapsedTimeTicks).toBe(1n);
    expect(dataset.rows[3].timeResolutionNs).toBe(1_000_000_000n);

    const events = buildNewareDcrEvents(dataset);
    expect(events).toHaveLength(1);
    expect(events[0].config.transitionLatencyKnown).toBe(true);
    expect(events[0].config.transitionTimeBasis).toBe('step_boundary_tick');

    const results = analyzeDcrEventV1(events[0]);
    const dcr1s = results.find((r) => r.requestedMetric === 'DCR_1s');
    expect(dcr1s).toBeDefined();
    expect(dcr1s?.calculationState).toBe('computed');
    expect(dcr1s?.actualElapsedFromTransitionS).toBe(1);
    expect(dcr1s?.resistanceOhm).toBeCloseTo(0.10, 12);

    // Without Step Time, an unrecorded 1s step transition gap sets stepElapsedTimeTicks = null and withholds DCR_1s
    const csvWithoutStepTime = [
      'Step Index,Step Type,Total Time(s),Voltage(V),Current(A)',
      '1,Rest,0,3.600,0',
      '1,Rest,30,3.600,0',
      '1,Rest,60,3.600,0',
      '2,CC_DChg,61,3.500,-1.0',
      '2,CC_DChg,65,3.450,-1.0',
      '2,CC_DChg,70,3.420,-1.0',
      '3,Rest,70,3.520,0',
      '3,Rest,120,3.560,0',
    ].join('\n');
    const gapBytes = new TextEncoder().encode(csvWithoutStepTime);
    const parsedGap = await parseCyclerTabular(gapBytes, 'dcr_unrecorded_gap.csv');
    expect(parsedGap.hasExplicitStepTime).toBe(false);
    expect(parsedGap.records[3].stepTimeNs).toBeNull();

    const gapDataset = await normalizeCyclerTabular(gapBytes, 'dcr_unrecorded_gap.csv');
    expect(gapDataset.rows[3].stepElapsedTimeTicks).toBeNull();
    expect(gapDataset.rows[4].stepElapsedTimeTicks).toBeNull();
    expect(gapDataset.rows[5].stepElapsedTimeTicks).toBeNull();

    const [gapEvent] = buildNewareDcrEvents(gapDataset);
    expect(gapEvent.config.transitionLatencyKnown).toBe(false);
    expect(gapEvent.config.transitionTimeBasis).toBe('first_post_record');
    const gapDcr1s = analyzeDcrEventV1(gapEvent).find((r) => r.requestedMetric === 'DCR_1s');
    expect(gapDcr1s?.calculationState).toBe('not_computable');
    expect(gapDcr1s?.resistanceOhm).toBeNull();
    expect(gapDcr1s?.qcCodes).toEqual(
      expect.arrayContaining(['target_sample_absent', 'transition_latency_exceeds_tolerance']),
    );
  });

  it('does not match Discharge Capacity(Ah) as Charge Capacity when sole column or ordered before charge capacity', async () => {
    const csvOnlyDischarge = [
      'Step Index,Step Type,Total Time(s),Step Time(s),Voltage(V),Current(A),Discharge Capacity(Ah)',
      '1,Rest,0,0,3.600,0,0',
      '2,CC_DChg,10,10,3.450,-0.36,0.001',
    ].join('\n');
    const parsedOnly = await parseCyclerTabular(new TextEncoder().encode(csvOnlyDischarge), 'dchg_only.csv');
    expect(parsedOnly.records[1].dischargeCapacityAh).toBeCloseTo(0.001, 9);
    expect(parsedOnly.records[1].chargeCapacityAh).toBeNull();
    const dsOnly = await normalizeCyclerTabular(new TextEncoder().encode(csvOnlyDischarge), 'dchg_only.csv');
    expect(dsOnly.rows[1].dischargeCapacityAh).toBeCloseTo(0.001, 9);
    expect(dsOnly.rows[1].chargeCapacityAh).toBeNull();
    expect(dsOnly.rows[1].netCapacityAh).toBeCloseTo(-0.001, 9);

    const csvDchgBeforeChg = [
      'Step Index,Step Type,Total Time(s),Step Time(s),Voltage(V),Current(A),Discharge Capacity(Ah),Charge Capacity(Ah)',
      '1,Rest,0,0,3.600,0,0,0',
      '2,CC_DChg,10,10,3.450,-0.36,0.001,0',
    ].join('\n');
    const dsOrdered = await normalizeCyclerTabular(new TextEncoder().encode(csvDchgBeforeChg), 'dchg_first.csv');
    expect(dsOrdered.rows[1].dischargeCapacityAh).toBeCloseTo(0.001, 9);
    expect(dsOrdered.rows[1].chargeCapacityAh).toBe(0);
    expect(dsOrdered.rows[1].netCapacityAh).toBeCloseTo(-0.001, 9);
  });

  it('splits segments when Step Time resets even if Step Index and Step Type stay unchanged', async () => {
    const csvReset = [
      'Step Index,Step Type,Total Time(s),Step Time(s),Voltage(V),Current(A)',
      '1,Rest,0,0,3.700,0',
      '1,Rest,30,30,3.700,0',
      '2,CC_DChg,30,0,3.620,-0.1',
      '2,CC_DChg,60,30,3.580,-0.1',
      '2,CC_DChg,60,0,3.500,-0.2',
      '2,CC_DChg,90,30,3.440,-0.2',
    ].join('\n');
    const ds = await normalizeCyclerTabular(new TextEncoder().encode(csvReset), 'step_time_reset.csv');
    expect(ds.rows[2].analysisStepId).not.toBe(ds.rows[4].analysisStepId);
    expect(ds.rows[4].stepElapsedTimeTicks).toBe(0n);
    expect(ds.rows[5].stepElapsedTimeTicks).toBe(30n);
  });

  it('splits segments on >=1.5x current step jump even without Step Index or Step Time columns and builds differential DCR', async () => {
    const minimalCsv = [
      'Total Time(s),Voltage(V),Current(A)',
      '0,3.700,0',
      '30,3.700,0',
      '30,3.620,-0.001',
      '60,3.580,-0.001',
      '60,3.450,-0.002',
      '90,3.380,-0.002',
    ].join('\n');
    const ds = await normalizeCyclerTabular(new TextEncoder().encode(minimalCsv), 'minimal_diff_dcr.csv');
    expect(ds.rows[2].analysisStepId).not.toBe(ds.rows[4].analysisStepId);
    const events = buildNewareDcrEvents(ds);
    expect(events).toHaveLength(1);
    expect(events[0].config.calculationMethod).toBe('two_current_terminal_v1');
  });
});
