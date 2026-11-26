import { describe, expect, it } from 'vitest';
import { classifyFileHeader, loadCcFromFiles, parseEisBytes } from './bridge';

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
  });

  it('parses 1-header CSV EIS spectra and merges CP CC binary segments in fallback mode', async () => {
    const csv = 'freq_hz,z_real,z_imag\n10000,5.2,-0.4\n100,25.0,-12.5\n1,54.0,-3.1\n';
    const spec = await parseEisBytes('sample.csv', new TextEncoder().encode(csv));
    expect(spec.metadata.source_format).toBe('csv');
    expect(spec.freq_hz).toEqual([10000, 100, 1]);
    expect(spec.z_real_ohm[1]).toBeCloseTo(25.0, 6);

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
