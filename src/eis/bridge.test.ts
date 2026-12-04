import { describe, expect, it } from 'vitest';
import { loadCcFromFiles, parseEisBytes } from './bridge';
import { buildBrowserEisExportSheets, serializeSheetsDelimited } from './fallbackExporters';
import { classifyFileHeader } from '../platform/fileClassification';

describe('ElectrochemMaster unified smart file router & fallback parsers', () => {
  it('classifies Neware, LAND, CHI EIS, CHI CC, and project archives accurately', () => {
    const enc = new TextEncoder();

    expect(classifyFileHeader('cell_01.ndax', new Uint8Array(32))).toBe('pulse');
    expect(classifyFileHeader('cell_02.cex', new Uint8Array(32))).toBe('pulse');
    expect(classifyFileHeader('backup.pulselab', new Uint8Array(32))).toBe('project');

    const eisHeader = new Uint8Array(64);
    eisHeader.set(enc.encode('IMP A.C. Impedance CHI660F'), 4);
    expect(classifyFileHeader('L_EIS_OCV.bin', eisHeader)).toBe('eis');

    const cpHeader = new Uint8Array(96);
    cpHeader.set(enc.encode('CP'), 8);
    cpHeader.set(enc.encode('Chronopotentiometry'), 16);
    expect(classifyFileHeader('L_S01_CC_4p00V.bin', cpHeader)).toBe('cc');

    const istepHeader = new Uint8Array(96);
    istepHeader.set(enc.encode('ISTEP'), 8);
    istepHeader.set(enc.encode('Multi-Current Steps'), 20);
    expect(classifyFileHeader('CFx_S01_CC_T20M.bin', istepHeader)).toBe('cc');

    expect(
      classifyFileHeader(
        'biologic_export.txt',
        enc.encode('time/s\tEwe/V\t<I>/mA\tQ charge/mA.h\n0\t3.6\t0\t0\n'),
      ),
    ).toBe('pulse');
    expect(
      classifyFileHeader(
        'alt_cycler.csv',
        enc.encode('Test_Time(s),Step_Time(s),Voltage (V),Current/mA\n0,0,3.6,0\n'),
      ),
    ).toBe('pulse');
    expect(
      classifyFileHeader(
        'zh_step_time.csv',
        enc.encode('工步时间,测试时间,Voltage/V,Current/A\n0,0,3.6,0\n'),
      ),
    ).toBe('pulse');
    expect(
      classifyFileHeader(
        'cell_peis.mpt',
        enc.encode('EC-Lab ASCII FILE\nNb header lines : 4\nfreq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm\ttime/s\t<I>/mA\n1000\t1.2\t0.3\t0.1\t0.0\n'),
      ),
    ).toBe('eis');
    const longHeaderPrefix = `EC-Lab ASCII FILE\n${'# '.repeat(2900)}header pad\n`;
    const longMptBytes = enc.encode(
      `${longHeaderPrefix}freq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm\ttime/s\t<I>/mA\n1000,0\t1,2\t0,3\t0,1\t0,0\n`,
    );
    expect(longMptBytes.byteLength).toBeGreaterThan(5800);
    expect(classifyFileHeader('long_header_peis.mpt', longMptBytes)).toBe('eis');
  });

  it('parses 1-header CSV EIS spectra, BioLogic .mpt PEIS files, and merges CP CC binary segments in fallback mode', async () => {
    const csv = 'freq_hz,z_real,z_imag\n10000,5.2,-0.4\n100,25.0,-12.5\n1,54.0,-3.1\n';
    const spec = await parseEisBytes('sample.csv', new TextEncoder().encode(csv));
    expect(spec.metadata.source_format).toBe('csv');
    expect(spec.freq_hz).toEqual([10000, 100, 1]);
    expect(spec.z_real_ohm[1]).toBeCloseTo(25.0, 6);

    const mptPeis = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 6',
      'Potentio Electrochemical Impedance Spectroscopy',
      'Device : VMP3',
      'Comments : LCO PEIS',
      'freq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm\t|Z|/Ohm\tPhase(Z)/deg',
      '100000,0\t5,250\t0,500\t5,274\t-5,44',
      '100,0\t12,500\t4,250\t13,203\t-18,78',
    ].join('\r\n');
    const mptSpec = await parseEisBytes('lco_peis.mpt', new TextEncoder().encode(mptPeis));
    expect(mptSpec.metadata.source_format).toBe('mpt');
    expect(mptSpec.metadata.instrument_model).toBe('VMP3');
    expect(mptSpec.metadata.note).toBe('LCO PEIS');
    expect(mptSpec.freq_hz).toEqual([100000, 100]);
    expect(mptSpec.z_real_ohm[0]).toBeCloseTo(5.25, 6);
    expect(mptSpec.z_imag_ohm[0]).toBeCloseTo(-0.5, 6);
    expect(mptSpec.z_mod_ohm[1]).toBeCloseTo(13.203, 6);
    expect(mptSpec.phase_deg[1]).toBeCloseTo(-18.78, 6);

    const strippedIm = 'freq/Hz\tRe(Z)/Ohm\tIm(Z)/Ohm\n1000\t10.0\t-3.5\n';
    const strippedSpec = await parseEisBytes('stripped_peis.txt', new TextEncoder().encode(strippedIm));
    expect(strippedSpec.metadata.source_format).toBe('mpt');
    expect(strippedSpec.z_imag_ohm[0]).toBeCloseTo(-3.5, 6);
    expect(strippedSpec.z_mod_ohm[0]).toBeCloseTo(Math.hypot(10.0, -3.5), 6);

    const makeCp = (voltages: number[], sign: number) => {
      const buf = new Uint8Array(0x696 + voltages.length * 4);
      const enc = new TextEncoder();
      buf.set(enc.encode('CP'), 8);
      buf.set(enc.encode('Chronopotentiometry'), 16);
      const dv = new DataView(buf.buffer);
      dv.setUint16(0x262, voltages.length, true);
      dv.setFloat32(0x45e, 2.0, true);
      dv.setInt16(0x4c4, sign, true);
      voltages.forEach((v, i) => dv.setFloat32(0x696 + i * 4, v, true));
      return buf;
    };

    const curves = await loadCcFromFiles([
      { name: 'L_S01_CC_4p20V.bin', bytes: makeCp([4.0, 4.2], -1) },
      { name: 'L_S01_CC_4p00V.bin', bytes: makeCp([3.6, 4.0], -1) },
    ]);
    expect(curves).toHaveLength(1);
    expect(curves[0].sample_id).toBe('S01');
    expect(curves[0].mode).toBe('charge');
    expect(curves[0].voltage_v[0]).toBeCloseTo(3.6, 4);
    expect(curves[0].voltage_v[3]).toBeCloseTo(4.2, 4);
  });

  it('preserves MOhm vs mOhm prefixes (B1), negates -Z\'\' in 1-header CSVs (B2), normalizes ISTEP & colliding CC prefixes (B10), and exports TLM R_ct (B11)', async () => {
    const megaMpt = [
      'EC-Lab ASCII FILE',
      'freq/kHz\tRe(Z)/MOhm\t-Im(Z)/MOhm',
      '2.0\t1.5\t0.4',
    ].join('\n');
    const spMega = await parseEisBytes('sse.mpt', new TextEncoder().encode(megaMpt));
    expect(spMega.freq_hz[0]).toBeCloseTo(2000, 6);
    expect(spMega.z_real_ohm[0]).toBeCloseTo(1.5e6, 1);
    expect(spMega.z_imag_ohm[0]).toBeCloseTo(-0.4e6, 1);

    const milliMpt = 'EC-Lab ASCII FILE\nfreq/Hz\tRe(Z)/mΩ\t-Im(Z)/mΩ\n100\t15.0\t2.5\n';
    const spMilli = await parseEisBytes('cell_milli.mpt', new TextEncoder().encode(milliMpt));
    expect(spMilli.z_real_ohm[0]).toBeCloseTo(0.015, 9);
    expect(spMilli.z_imag_ohm[0]).toBeCloseTo(-0.0025, 9);

    const zviewCsv = 'Frequency (kHz), Z\' (kOhm), -Z\'\' (kOhm)\n1.0, 0.025, 0.012\n';
    const spCsv = await parseEisBytes('zview.csv', new TextEncoder().encode(zviewCsv));
    expect(spCsv.freq_hz[0]).toBeCloseTo(1000, 6);
    expect(spCsv.z_real_ohm[0]).toBeCloseTo(25.0, 6);
    expect(spCsv.z_imag_ohm[0]).toBeCloseTo(-12.0, 6);

    const makeIstep = (voltages: number[]) => {
      const buf = new Uint8Array(0x699 + voltages.length * 4);
      const enc = new TextEncoder();
      buf.set(enc.encode('ISTEP'), 8);
      buf.set(enc.encode('Multi-Current Steps'), 20);
      const dv = new DataView(buf.buffer);
      voltages.forEach((v, i) => dv.setFloat32(0x699 + i * 4, v, true));
      return buf;
    };
    const istepCurves = await loadCcFromFiles([
      { name: 'CFx_S02_CC_T20M.bin', bytes: makeIstep([3.1, 2.9, 2.7]) },
      { name: 'CFx_S02_CC_T40M.bin', bytes: makeIstep([2.7, 2.75, 2.6]) },
    ]);
    expect(istepCurves).toHaveLength(1);
    expect(istepCurves[0].mode).toBe('discharge');

    const makeCp = (voltages: number[], sign: number) => {
      const buf = new Uint8Array(0x696 + voltages.length * 4);
      const enc = new TextEncoder();
      buf.set(enc.encode('CP'), 8);
      buf.set(enc.encode('Chronopotentiometry'), 16);
      const dv = new DataView(buf.buffer);
      dv.setUint16(0x262, voltages.length, true);
      dv.setFloat32(0x45e, 1.0, true);
      dv.setInt16(0x4c4, sign, true);
      voltages.forEach((v, i) => dv.setFloat32(0x696 + i * 4, v, true));
      return buf;
    };
    const collided = await loadCcFromFiles([
      { name: 'LFP_S01_CC_4p00V.bin', bytes: makeCp([3.3, 3.5], -1) },
      { name: 'NCM_S01_CC_4p10V.bin', bytes: makeCp([3.7, 4.1], -1) },
    ]);
    expect(collided).toHaveLength(2);
    expect(collided.map((c) => c.sample_id).sort()).toEqual(['LFP_S01', 'NCM_S01']);

    const sheets = buildBrowserEisExportSheets(
      [spCsv],
      [
        {
          model_key: 'zview_tlm_faradaic',
          model_label: 'Porous TLM Faradaic',
          status: 'ok',
          message: 'ok',
          parameters: { Rs: 2.5, R_ion: 10.0, R_ct: 42.0 },
          statistics: {},
          predicted_real_ohm: [25.0],
          predicted_imag_ohm: [-12.0],
          masked_points: 0,
          preprocess_actions: [],
          fallback_from: null,
          diagnosis_type: 'none',
          diagnosis_severity: 'info',
          diagnosis_explanation: '',
          diagnosis_suggestions: [],
          confidence_intervals: {},
          correlation_matrix_max: 0.2,
        },
      ],
      [],
    );
    expect(sheets.map((s) => s.name)).toEqual(['raw_plot', 'rs_rct', 'fit_overlay']);
    expect(sheets[1].rows[0].Rct).toBe(42.0);
    expect(serializeSheetsDelimited(sheets, 'csv')).toContain('42');
  });
});
