import { describe, expect, it } from 'vitest';
import type { GittPlotExportBundleV1 } from '../product/gitt/literaturePlotModel';
import type { UniversalGittSequenceProfileV1 } from '../product/gitt/universalGittProfile';
import { buildDirectGittPlotRowsV1 } from './gittPlotExport';

function bundle(overrides: Partial<GittPlotExportBundleV1>): GittPlotExportBundleV1 {
  return {
    fullTraceRows: [],
    pulseResponseRows: [],
    tauVoltageRows: [],
    sqrtFitRows: [],
    regressionWindowRows: [],
    whVoltageRows: [],
    ...overrides,
  } as GittPlotExportBundleV1;
}

function whRow(overrides: Partial<GittPlotExportBundleV1['whVoltageRows'][number]>): GittPlotExportBundleV1['whVoltageRows'][number] {
  return {
    pulseId: 'pulse',
    pulseOrder: 1,
    medianVoltageV: null,
    postRestEndPotentialV: null,
    whEndpointResultCm2PerS: null,
    ...overrides,
  } as GittPlotExportBundleV1['whVoltageRows'][number];
}

describe('direct GITT plot export rows', () => {
  it('exports one adjacent X/Y pair per sample for the complete GITT time trace', () => {
    const result = buildDirectGittPlotRowsV1([
      {
        sourceId: 'file-a-id',
        fileName: 'a.ndax',
        bundle: bundle({
          fullTraceRows: [
            { rowId: 'a-2', timeMinutes: 2, voltageV: 2.8, currentA: 0, analysisStepId: 's2', stepType: 'rest' },
            { rowId: 'a-0', timeMinutes: 0, voltageV: 3.0, currentA: 0, analysisStepId: 's1', stepType: 'rest' },
            { rowId: 'a-1', timeMinutes: 1, voltageV: 2.9, currentA: 0, analysisStepId: 's1', stepType: 'discharge' },
          ],
          pulseResponseRows: [
            { pulseId: 'a-p1', pulseOrder: 1, segment: 'pre_rest', timeMinutes: 0, voltageV: 3.0 },
            { pulseId: 'a-p1', pulseOrder: 1, segment: 'pulse', timeMinutes: 1, voltageV: 2.9 },
            { pulseId: 'a-p2', pulseOrder: 2, segment: 'pulse', timeMinutes: 0, voltageV: 2.8 },
          ],
        }),
        eligibleMedianPulseIds: new Set(),
      },
      {
        sourceId: 'file-b-id',
        fileName: 'b.ndax',
        bundle: bundle({
          fullTraceRows: [{ rowId: 'b-0', timeMinutes: 0, voltageV: 2.6, currentA: 0, analysisStepId: 's1', stepType: 'rest' }],
          pulseResponseRows: [{ pulseId: 'b-p1', pulseOrder: 1, segment: 'pulse', timeMinutes: 0, voltageV: 2.6 }],
        }),
        eligibleMedianPulseIds: new Set(),
      },
    ]);

    expect(Object.keys(result.timeVoltage[0])).toEqual([
      'a.ndax | Time / min',
      'a.ndax | Voltage / V',
      'b.ndax | Time / min',
      'b.ndax | Voltage / V',
    ]);
    expect(result.timeVoltage).toEqual([
      {
        'a.ndax | Time / min': 0,
        'a.ndax | Voltage / V': 3.0,
        'b.ndax | Time / min': 0,
        'b.ndax | Voltage / V': 2.6,
      },
      {
        'a.ndax | Time / min': 1,
        'a.ndax | Voltage / V': 2.9,
        'b.ndax | Time / min': null,
        'b.ndax | Voltage / V': null,
      },
      {
        'a.ndax | Time / min': 2,
        'a.ndax | Voltage / V': 2.8,
        'b.ndax | Time / min': null,
        'b.ndax | Voltage / V': null,
      },
    ]);
    expect(result.timeVoltage.every((row) => !('fileName' in row))).toBe(true);
    expect(result.timeVoltage.every((row) => !('seriesId' in row))).toBe(true);
    expect(Object.keys(result.pulseResponse[0])).toEqual([
      'a.ndax | Time / min',
      'a.ndax | Voltage / V',
      'b.ndax | Time / min',
      'b.ndax | Voltage / V',
    ]);
    expect(result.pulseResponse).toEqual([
      {
        'a.ndax | Time / min': 0,
        'a.ndax | Voltage / V': 3.0,
        'b.ndax | Time / min': 0,
        'b.ndax | Voltage / V': 2.6,
      },
      {
        'a.ndax | Time / min': 1,
        'a.ndax | Voltage / V': 2.9,
        'b.ndax | Time / min': null,
        'b.ndax | Voltage / V': null,
      },
      {
        'a.ndax | Time / min': null,
        'a.ndax | Voltage / V': null,
        'b.ndax | Time / min': null,
        'b.ndax | Voltage / V': null,
      },
      {
        'a.ndax | Time / min': 0,
        'a.ndax | Voltage / V': 2.8,
        'b.ndax | Time / min': null,
        'b.ndax | Voltage / V': null,
      },
    ]);
  });

  it('keeps all tau pulses in one sample pair and separates pulses with an empty row', () => {
    const result = buildDirectGittPlotRowsV1([
      {
        sourceId: 'file-a-id',
        fileName: 'a.ndax',
        bundle: bundle({
          tauVoltageRows: [
            { pulseId: 'p2', pulseOrder: 2, sqrtTauSqrtS: 2, voltageV: 2.8 },
            { pulseId: 'p1', pulseOrder: 1, sqrtTauSqrtS: 2, voltageV: 2.85 },
            { pulseId: 'p1', pulseOrder: 1, sqrtTauSqrtS: 1, voltageV: 2.9 },
          ],
          whVoltageRows: [
            whRow({ pulseId: 'p2', pulseOrder: 2, medianVoltageV: 2.6, whEndpointResultCm2PerS: 2e-12 }),
            whRow({ pulseId: 'p1', pulseOrder: 1, medianVoltageV: 2.8, whEndpointResultCm2PerS: 1e-12 }),
          ],
        }),
        eligibleMedianPulseIds: new Set(['p1', 'p2']),
      },
      {
        sourceId: 'file-a-id-2',
        fileName: 'a.ndax',
        bundle: bundle({
          tauVoltageRows: [{ pulseId: 'p1b', pulseOrder: 1, sqrtTauSqrtS: 3, voltageV: 2.4 }],
          whVoltageRows: [
            whRow({ pulseId: 'p1b', pulseOrder: 1, medianVoltageV: 2.7, whEndpointResultCm2PerS: 3e-12 }),
            whRow({ pulseId: 'p2b', pulseOrder: 2, medianVoltageV: 2.5, whEndpointResultCm2PerS: 4e-12 }),
          ],
        }),
        eligibleMedianPulseIds: new Set(['p1b', 'p2b']),
      },
    ]);

    expect(Object.keys(result.tauVoltage[0])).toEqual([
      'a.ndax | τ¹ᐟ² / s¹ᐟ²',
      'a.ndax | Voltage / V',
      'a.ndax [2] | τ¹ᐟ² / s¹ᐟ²',
      'a.ndax [2] | Voltage / V',
    ]);
    expect(result.tauVoltage).toEqual([
      {
        'a.ndax | τ¹ᐟ² / s¹ᐟ²': 1,
        'a.ndax | Voltage / V': 2.9,
        'a.ndax [2] | τ¹ᐟ² / s¹ᐟ²': 3,
        'a.ndax [2] | Voltage / V': 2.4,
      },
      {
        'a.ndax | τ¹ᐟ² / s¹ᐟ²': 2,
        'a.ndax | Voltage / V': 2.85,
        'a.ndax [2] | τ¹ᐟ² / s¹ᐟ²': null,
        'a.ndax [2] | Voltage / V': null,
      },
      {
        'a.ndax | τ¹ᐟ² / s¹ᐟ²': null,
        'a.ndax | Voltage / V': null,
        'a.ndax [2] | τ¹ᐟ² / s¹ᐟ²': null,
        'a.ndax [2] | Voltage / V': null,
      },
      {
        'a.ndax | τ¹ᐟ² / s¹ᐟ²': 2,
        'a.ndax | Voltage / V': 2.8,
        'a.ndax [2] | τ¹ᐟ² / s¹ᐟ²': null,
        'a.ndax [2] | Voltage / V': null,
      },
    ]);
    expect(result.medianDli).toEqual([
      {
        'a.ndax | Median voltage / V': 2.8,
        'a.ndax | D_Li / cm²·s^-1': 1e-12,
        'a.ndax [2] | Median voltage / V': 2.7,
        'a.ndax [2] | D_Li / cm²·s^-1': 3e-12,
      },
      {
        'a.ndax | Median voltage / V': 2.6,
        'a.ndax | D_Li / cm²·s^-1': 2e-12,
        'a.ndax [2] | Median voltage / V': 2.5,
        'a.ndax [2] | D_Li / cm²·s^-1': 4e-12,
      },
    ]);
    expect(result.medianDliCommon).toEqual([
      {
        'a.ndax | Median voltage / V': 2.6,
        'a.ndax | D_Li / cm²·s^-1': 2e-12,
        'a.ndax [2] | Median voltage / V': 2.7,
        'a.ndax [2] | D_Li / cm²·s^-1': 3e-12,
      },
    ]);
    expect(result.commonVoltageWindow).toEqual({ minV: 2.6, maxV: 2.7, sampleCount: 2, status: 'available' });
  });

  it('does not fabricate a common range when samples do not overlap or lack eligible data', () => {
    const makeSource = (sourceId: string, fileName: string, rows: GittPlotExportBundleV1['whVoltageRows']) => ({
      sourceId,
      fileName,
      bundle: bundle({ whVoltageRows: rows }),
      eligibleMedianPulseIds: new Set(rows.map((row) => row.pulseId)),
    });

    const noOverlap = buildDirectGittPlotRowsV1([
      makeSource('a', 'a.ndax', [whRow({ pulseId: 'a1', pulseOrder: 1, medianVoltageV: 3.0, whEndpointResultCm2PerS: 1e-12 })]),
      makeSource('b', 'b.ndax', [whRow({ pulseId: 'b1', pulseOrder: 1, medianVoltageV: 2.0, whEndpointResultCm2PerS: 2e-12 })]),
    ]);
    expect(noOverlap.commonVoltageWindow).toEqual({ minV: 3.0, maxV: 2.0, sampleCount: 2, status: 'no_overlap' });
    expect(noOverlap.medianDliCommon).toEqual([]);

    const missingData = buildDirectGittPlotRowsV1([
      makeSource('a', 'a.ndax', [whRow({ pulseId: 'a1', pulseOrder: 1, medianVoltageV: 3.0, whEndpointResultCm2PerS: 1e-12 })]),
      makeSource('b', 'b.ndax', []),
    ]);
    expect(missingData.commonVoltageWindow).toEqual({ minV: null, maxV: null, sampleCount: 1, status: 'no_eligible_data' });
    expect(missingData.medianDliCommon).toEqual([]);
  });

  it('supports dynamic mobile-ion headers, specific capacity / SOC X axes, two-phase filtering, and bidirectional splitting', () => {
    const seqProfile = {
      schema: 'universal-gitt-sequence-profile-v1',
      profileVersion: '1.0.0',
      isCfxComparative: false,
      materialPresetId: 'hard_carbon',
      materialFamily: 'disordered_carbon',
      materialDisplayName: 'Hard Carbon',
      mobileIon: 'Na+',
      diffusivitySymbolPlain: 'D_Na',
      diffusivitySymbolUi: 'D_Na⁺',
      diffusivitySymbolOrigin: '\\i(D)\\-(Na\\+(+))',
      electrodeRole: 'anode',
      cellConfiguration: 'half_cell',
      diffusionGeometryMode: 'planar_equivalent',
      coatedSides: 1,
      particleRadiusUm: null,
      activeMassG: 0.002,
      qrefAh: 0.0006,
      twoPhaseDominant: false,
      branches: [],
      pulses: [
        {
          pulseId: 'p1',
          sourceOrder: 1,
          polarity: 'discharge',
          halfCycleIndex: 0,
          branchId: 'discharge-1',
          twoPhasePlateauSuspected: false,
          cumulativeSpecificCapacityMahPerG: 40,
          socPct: 85,
          halfCycleProgressPct: 25,
        },
        {
          pulseId: 'p2',
          sourceOrder: 2,
          polarity: 'discharge',
          halfCycleIndex: 0,
          branchId: 'discharge-1',
          twoPhasePlateauSuspected: true,
          cumulativeSpecificCapacityMahPerG: 120,
          socPct: null,
          halfCycleProgressPct: 60,
        },
        {
          pulseId: 'p3',
          sourceOrder: 3,
          polarity: 'charge',
          halfCycleIndex: 1,
          branchId: 'charge-1',
          twoPhasePlateauSuspected: false,
          cumulativeSpecificCapacityMahPerG: 200,
          socPct: 30,
          halfCycleProgressPct: 50,
        },
      ],
      summary: {} as UniversalGittSequenceProfileV1['summary'],
      advisories: [],
    } as unknown as UniversalGittSequenceProfileV1;

    const source = {
      sourceId: 'hc',
      fileName: 'HC-Na.ndax',
      mobileIon: 'Na+' as const,
      sequenceProfile: seqProfile,
      eligibleMedianPulseIds: new Set(['p1', 'p2', 'p3']),
      bundle: bundle({
        whVoltageRows: [
          whRow({ pulseId: 'p1', pulseOrder: 1, medianVoltageV: 0.55, whEndpointResultCm2PerS: 1.4e-11, deltaEtV: -0.08 }),
          whRow({ pulseId: 'p2', pulseOrder: 2, medianVoltageV: 0.12, whEndpointResultCm2PerS: 9.0e-13, deltaEtV: -0.04 }),
          whRow({ pulseId: 'p3', pulseOrder: 3, medianVoltageV: 0.25, whEndpointResultCm2PerS: 2.1e-11, deltaEtV: 0.06 }),
        ],
      }),
    };

    const splitVoltage = buildDirectGittPlotRowsV1([source]);
    expect(Object.keys(splitVoltage.medianDli[0])).toEqual([
      'HC-Na.ndax (Chg) | Median voltage / V',
      'HC-Na.ndax (Chg) | D_Na / cm²·s^-1',
      'HC-Na.ndax (DChg) | Median voltage / V',
      'HC-Na.ndax (DChg) | D_Na / cm²·s^-1',
    ]);
    expect(splitVoltage.medianDli).toEqual([
      {
        'HC-Na.ndax (Chg) | Median voltage / V': 0.25,
        'HC-Na.ndax (Chg) | D_Na / cm²·s^-1': 2.1e-11,
        'HC-Na.ndax (DChg) | Median voltage / V': 0.55,
        'HC-Na.ndax (DChg) | D_Na / cm²·s^-1': 1.4e-11,
      },
      {
        'HC-Na.ndax (Chg) | Median voltage / V': null,
        'HC-Na.ndax (Chg) | D_Na / cm²·s^-1': null,
        'HC-Na.ndax (DChg) | Median voltage / V': 0.12,
        'HC-Na.ndax (DChg) | D_Na / cm²·s^-1': 9.0e-13,
      },
    ]);

    const capFiltered = buildDirectGittPlotRowsV1([source], {
      xAxisMode: 'specific_capacity',
      includeTwoPhasePoints: false,
      splitBidirectionalBranches: false,
    });
    expect(capFiltered.commonVoltageWindow.status).toBe('no_eligible_data');
    expect(capFiltered.medianDliCommon).toEqual([]);
    expect(capFiltered.medianDli).toEqual([
      {
        'HC-Na.ndax | Specific capacity / mAh·g^-1': 40,
        'HC-Na.ndax | D_Na / cm²·s^-1': 1.4e-11,
      },
      {
        'HC-Na.ndax | Specific capacity / mAh·g^-1': null,
        'HC-Na.ndax | D_Na / cm²·s^-1': null,
      },
      {
        'HC-Na.ndax | Specific capacity / mAh·g^-1': 200,
        'HC-Na.ndax | D_Na / cm²·s^-1': 2.1e-11,
      },
    ]);

    const socRows = buildDirectGittPlotRowsV1([source], {
      xAxisMode: 'soc',
      splitBidirectionalBranches: false,
    });
    expect(socRows.medianDli.map((r) => r['HC-Na.ndax | SOC / %'])).toEqual([85, null, 30]);

    const progressRows = buildDirectGittPlotRowsV1([source], {
      xAxisMode: 'progress',
      splitBidirectionalBranches: false,
    });
    expect(progressRows.medianDli.map((r) => r['HC-Na.ndax | Half-cycle progress / %'])).toEqual([25, 60, null, 50]);

    // Pure unidirectional sample keeps original column name without (DChg) suffix
    const uniSource = {
      sourceId: 'zn',
      fileName: 'Zn-MnO2.ndax',
      mobileIon: 'Zn2+' as const,
      eligibleMedianPulseIds: new Set(['z1']),
      bundle: bundle({
        whVoltageRows: [whRow({ pulseId: 'z1', pulseOrder: 1, medianVoltageV: 1.35, whEndpointResultCm2PerS: 3.2e-11, deltaEtV: -0.05 })],
      }),
    };
    const uniRows = buildDirectGittPlotRowsV1([uniSource]);
    expect(Object.keys(uniRows.medianDli[0])).toEqual([
      'Zn-MnO2.ndax | Median voltage / V',
      'Zn-MnO2.ndax | D_Zn / cm²·s^-1',
    ]);
  });

  it('keeps SOC empty when uncalibrated (never falls back to halfCycleProgressPct) and exports plateau eta / R_app without requiring D_app > 0', () => {
    const seqProfile = {
      schema: 'universal-gitt-sequence-profile-v1',
      profileVersion: '1.0.0',
      isCfxComparative: false,
      materialPresetId: 'lfp',
      materialFamily: 'olivine_two_phase',
      materialDisplayName: 'LFP',
      mobileIon: 'Li+',
      diffusivitySymbolPlain: 'D_Li',
      diffusivitySymbolUi: 'D_Li⁺',
      diffusivitySymbolOrigin: '\\i(D)\\-(Li\\+(+))',
      electrodeRole: 'cathode',
      cellConfiguration: 'half_cell',
      diffusionGeometryMode: 'planar_equivalent',
      coatedSides: 1,
      particleRadiusUm: null,
      activeMassG: 0.002,
      qrefAh: null,
      twoPhaseDominant: true,
      branches: [],
      pulses: [
        {
          pulseId: 'p1',
          sourceOrder: 1,
          polarity: 'discharge',
          halfCycleIndex: 1,
          branchId: 'discharge-1',
          twoPhasePlateauSuspected: false,
          displayEligible: true,
          overpotentialEligible: true,
          polarizationOverpotentialMv: 24,
          apparentPulseResistanceOhm: 12,
          cumulativeSpecificCapacityMahPerG: 20,
          socPct: null,
          halfCycleProgressPct: 25,
        },
        {
          pulseId: 'p2',
          sourceOrder: 2,
          polarity: 'discharge',
          halfCycleIndex: 1,
          branchId: 'discharge-1',
          twoPhasePlateauSuspected: true,
          displayEligible: false,
          overpotentialEligible: true,
          polarizationOverpotentialMv: 58,
          apparentPulseResistanceOhm: 31,
          cumulativeSpecificCapacityMahPerG: 80,
          socPct: null,
          halfCycleProgressPct: 75,
        },
      ],
      summary: {} as UniversalGittSequenceProfileV1['summary'],
      advisories: [],
    } as unknown as UniversalGittSequenceProfileV1;

    const source = {
      sourceId: 'lfp',
      fileName: 'LFP.ndax',
      mobileIon: 'Li+' as const,
      sequenceProfile: seqProfile,
      eligibleMedianPulseIds: new Set(['p1']),
      bundle: bundle({
        whVoltageRows: [
          whRow({ pulseId: 'p1', pulseOrder: 1, medianVoltageV: 3.55, whEndpointResultCm2PerS: 1e-11, deltaEsV: -0.02, deltaEtV: -0.044 }),
          whRow({ pulseId: 'p2', pulseOrder: 2, medianVoltageV: 3.41, whEndpointResultCm2PerS: null, deltaEsV: 0, deltaEtV: -0.058 }),
        ],
      }),
    };

    const uncalibratedSoc = buildDirectGittPlotRowsV1([source], { xAxisMode: 'soc' });
    expect(uncalibratedSoc.medianDli).toEqual([]);

    const progress = buildDirectGittPlotRowsV1([source], { xAxisMode: 'progress' });
    expect(progress.medianDli).toEqual([
      {
        'LFP.ndax | Half-cycle progress / %': 25,
        'LFP.ndax | D_Li / cm²·s^-1': 1e-11,
      },
    ]);

    const etaRows = buildDirectGittPlotRowsV1([source], { yMetricMode: 'overpotential' });
    expect(etaRows.medianDli).toEqual([
      {
        'LFP.ndax | Median voltage / V': 3.55,
        'LFP.ndax | Polarization overpotential η / mV': 24,
      },
      {
        'LFP.ndax | Median voltage / V': 3.41,
        'LFP.ndax | Polarization overpotential η / mV': 58,
      },
    ]);

    const rAppRows = buildDirectGittPlotRowsV1([source], { yMetricMode: 'apparent_r' });
    expect(rAppRows.medianDli).toEqual([
      {
        'LFP.ndax | Median voltage / V': 3.55,
        'LFP.ndax | Apparent pulse R / Ω': 12,
      },
      {
        'LFP.ndax | Median voltage / V': 3.41,
        'LFP.ndax | Apparent pulse R / Ω': 31,
      },
    ]);

    // When whVoltageRows.medianVoltageV is null (no CSV capacity column), voltage-axis export uses pulseProfile fallback
    const noCapSource = {
      ...source,
      sequenceProfile: {
        ...seqProfile,
        pulses: seqProfile.pulses.map((p) => (p.pulseId === 'p1' ? { ...p, medianVoltageV: 3.55 } : p)),
      } as unknown as UniversalGittSequenceProfileV1,
      bundle: bundle({
        whVoltageRows: [
          whRow({ pulseId: 'p1', pulseOrder: 1, medianVoltageV: null, whEndpointResultCm2PerS: 1e-11, deltaEsV: -0.02, deltaEtV: -0.044 }),
        ],
      }),
    };
    const voltageExport = buildDirectGittPlotRowsV1([noCapSource], { xAxisMode: 'voltage' });
    expect(voltageExport.medianDli).toEqual([
      {
        'LFP.ndax | Median voltage / V': 3.55,
        'LFP.ndax | D_Li / cm²·s^-1': 1e-11,
      },
    ]);
  });

  it('filters spherical Fo-exceeded points on d_app export when toggled off and uses D_app header for aqueous Zn', () => {
    const znSeq = {
      mobileIon: 'Zn2+' as const,
      diffusivitySymbolPlain: 'D_app',
      diffusivitySymbolUi: 'D_app (Zn²⁺/H⁺)',
      diffusivitySymbolOrigin: '\\i(D)\\-(app)',
      pulses: [
        {
          pulseId: 'p-ok',
          sourceOrder: 1,
          polarity: 'discharge' as const,
          halfCycleIndex: 1,
          medianVoltageV: 1.38,
          twoPhasePlateauSuspected: false,
          sphericalFoBoundaryExceeded: false,
          displayEligible: true,
          overpotentialEligible: true,
          polarizationOverpotentialMv: 40,
        },
        {
          pulseId: 'p-fo',
          sourceOrder: 2,
          polarity: 'discharge' as const,
          halfCycleIndex: 1,
          medianVoltageV: 1.32,
          twoPhasePlateauSuspected: false,
          sphericalFoBoundaryExceeded: true,
          displayEligible: true,
          overpotentialEligible: true,
          polarizationOverpotentialMv: 55,
        },
      ],
    } as unknown as UniversalGittSequenceProfileV1;
    const znSource = {
      sourceId: 'zn-seq',
      fileName: 'Zn-MnO2-GITT.csv',
      mobileIon: 'Zn2+' as const,
      sequenceProfile: znSeq,
      eligibleMedianPulseIds: new Set(['p-ok', 'p-fo']),
      bundle: bundle({
        whVoltageRows: [
          whRow({ pulseId: 'p-ok', pulseOrder: 1, medianVoltageV: 1.38, whEndpointResultCm2PerS: 1e-11, deltaEsV: -0.02, deltaEtV: -0.04 }),
          whRow({ pulseId: 'p-fo', pulseOrder: 2, medianVoltageV: 1.32, whEndpointResultCm2PerS: 8e-10, deltaEsV: -0.02, deltaEtV: -0.055 }),
        ],
      }),
    };
    const filtered = buildDirectGittPlotRowsV1([znSource], {
      includeSphericalFoExceededPoints: false,
    });
    expect(filtered.medianDli).toEqual([
      {
        'Zn-MnO2-GITT.csv | Median voltage / V': 1.38,
        'Zn-MnO2-GITT.csv | D_app / cm²·s^-1': 1e-11,
      },
    ]);
    // Overpotential mode retains spherical Fo-exceeded points because Fo only limits Fick diffusivity
    const eta = buildDirectGittPlotRowsV1([znSource], {
      yMetricMode: 'overpotential',
      includeSphericalFoExceededPoints: false,
    });
    expect(eta.medianDli).toHaveLength(2);
  });
});
