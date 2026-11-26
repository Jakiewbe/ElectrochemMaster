import { describe, expect, it } from 'vitest';
import { buildOperandoDemoBundle, extractSpectrumCoords } from './metadata';

describe('EIS filename coordinate extraction & demo generator', () => {
  it('extracts sample ID, potential (V), time (min), and temperature (°C)', () => {
    const c1 = extractSpectrumCoords('C:\\data\\L_S01_EIS_4p20V.bin');
    expect(c1.sampleId).toBe('S01');
    expect(c1.voltageV).toBeCloseTo(4.2, 4);
    expect(c1.shortLabel).toBe('4.20V');

    const c2 = extractSpectrumCoords('Ag_S03_EIS_T120M_25C.txt');
    expect(c2.sampleId).toBe('S03');
    expect(c2.timeMin).toBeCloseTo(120, 4);
    expect(c2.temperatureC).toBeCloseTo(25, 4);
  });

  it('generates physically consistent 5-stage operando EIS and CC demo datasets', () => {
    const { spectra, ccCurves } = buildOperandoDemoBundle();
    expect(spectra).toHaveLength(5);
    expect(spectra[0].freq_hz.length).toBeGreaterThan(40);
    expect(spectra[0].z_imag_ohm.every((v) => v < 0)).toBe(true);
    expect(ccCurves).toHaveLength(1);
    expect(ccCurves[0].segments).toHaveLength(4);
  });
});
