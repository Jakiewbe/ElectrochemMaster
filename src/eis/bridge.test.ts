import { describe, expect, it } from 'vitest';
import { loadCcFromFiles, parseEisBytes } from './bridge';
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
});
