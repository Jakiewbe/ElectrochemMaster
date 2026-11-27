import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type {
  CanonicalRowV1,
  DcrEventInputV1,
  DcrRequestedMetricV1,
  GittPulseInputV1,
  MaterialPresetV1,
} from '../../src/science/contracts';
import { analyzeDcrEventV1 } from '../../src/science/dcr';
import { analyzeGittPulse } from '../../src/science/gitt';
import { resolveMobileIon } from '../../src/science/materialPresets';

type OracleRowFixture = {
  rowId: string;
  elapsedTimeTicks: number;
  stepElapsedTimeTicks: number;
  timeResolutionNs: number;
  recordSequence: number;
  voltageV: number;
  currentA: number;
  analysisStepId: string;
  canonicalStepType: CanonicalRowV1['canonicalStepType'];
};

type OracleGittPayload = {
  input: {
    pulseId: string;
    preRestRows: OracleRowFixture[];
    pulseRows: OracleRowFixture[];
    postRestRows: OracleRowFixture[];
    material: MaterialPresetV1;
    config: {
      qcPolicyId: string;
      currentResolutionA: number | null;
      voltageResolutionV: number | null;
      fitWindowOverride: null;
      qrefAh: number | null;
      activeMassG: number;
      electrodeDiameterCm: number;
      diffusionGeometryMode?: 'planar_equivalent' | 'spherical_particle';
      coatedSides?: 1 | 2;
      particleRadiusUm?: number | null;
    };
  };
  expected: {
    modelFamily: 'WEPPNER_HUGGINS_PLANAR' | 'WEPPNER_HUGGINS_SPHERICAL';
    calculationMethod: 'wh_planar_manual_endpoint' | 'wh_spherical_manual_endpoint';
    singleFaceAreaCm2: number | null;
    activeMaterialEquivalentThicknessCm: number | null;
    characteristicDiffusionLengthCm: number;
    preRestEndPotentialV: number;
    postRestEndPotentialV: number;
    deltaEsV: number;
    deltaEtV: number;
    metricValueCm2PerS: number;
    regressionCandidateMetricValueCm2PerS: number;
    fitSlopeVPerSqrtS: number;
    fitInterceptV: number;
    fitRSquared: number;
    dimensionlessPulseTime: number;
    dimensionlessFitTime: number;
    irDropV: number;
    polarizationOverpotentialV: number;
    apparentPulseResistanceOhm: number;
    twoPhasePlateauSuspected: boolean;
  };
};

type OracleDcrRequest =
  | { kind: 'first_sample' }
  | { kind: 'exact_time'; offsetTicks: number; offsetResolutionNs: number; label: string; toleranceNs?: number }
  | { kind: 'pulse_terminal'; label: string };

type OracleDcrPulsePayload = {
  input: {
    eventId: string;
    preRestRows: OracleRowFixture[];
    pulseRows: OracleRowFixture[];
    requests: OracleDcrRequest[];
    pulsePolarity: 'discharge' | 'charge';
    ocvBaselineV: number;
    socPrePulsePct: number;
    temperatureC: number;
    hppcPairId: string;
  };
  expected: Record<
    string,
    {
      calculationState: 'computed' | 'not_computable';
      actualElapsedFromTransitionS?: number;
      deltaVoltageV?: number;
      deltaCurrentA?: number;
      resistanceOhm: number | null;
      ocvBaselineV?: number;
    }
  >;
};

type OracleDcrDiffPayload = {
  input: {
    eventId: string;
    smallDischargeRows: OracleRowFixture[];
    largeDischargeRows: OracleRowFixture[];
    pulsePolarity: 'discharge' | 'charge';
    hppcPairId: string;
  };
  expected: {
    smallCurrentA: number;
    largeCurrentA: number;
    smallTerminalVoltageV: number;
    largeTerminalVoltageV: number;
    deltaVoltageV: number;
    deltaCurrentA: number;
    resistanceOhm: number;
  };
};

type MultiChemistryOraclePayload = {
  oracleVersion: string;
  gitt: Record<string, OracleGittPayload>;
  dcrPulse: Record<string, OracleDcrPulsePayload>;
  dcrDifferential: Record<string, OracleDcrDiffPayload>;
};

function toCanonicalRow(row: OracleRowFixture): CanonicalRowV1 {
  const resolutionNs = BigInt(row.timeResolutionNs);
  const elapsedTicks = BigInt(row.elapsedTimeTicks);
  return {
    sourceFileId: 'multi-chemistry-oracle-v1',
    sourceFileHash: 'c'.repeat(64),
    instrumentId: 'oracle',
    channelId: '1',
    sourceStream: 'synthetic-oracle',
    sourceSheet: null,
    sourceRowIndex: BigInt(row.recordSequence),
    sourceRecordSequence: BigInt(row.recordSequence),
    parserVersion: 'oracle-1.0.0',
    elapsedTimeTicks: elapsedTicks,
    stepElapsedTimeTicks: BigInt(row.stepElapsedTimeTicks),
    timeResolutionNs: resolutionNs,
    recordSequence: BigInt(row.recordSequence),
    elapsedTimeS: Number(elapsedTicks * resolutionNs) / 1e9,
    rowId: row.rowId,
    voltageV: row.voltageV,
    currentA: row.currentA,
    temperatureC: 25,
    vendorStepId: row.analysisStepId,
    vendorStepType: row.canonicalStepType,
    analysisStepId: row.analysisStepId,
    canonicalStepType: row.canonicalStepType,
    chargeCapacityAh: null,
    dischargeCapacityAh: null,
    netCapacityAh: null,
  };
}

function expectClose(
  actual: number | null | undefined,
  expected: number,
  rtol = 1e-12,
  atol = 1e-16,
): void {
  expect(actual).not.toBeNull();
  expect(actual).toBeDefined();
  expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(
    atol + rtol * Math.abs(expected),
  );
}

function runPythonOracle(): MultiChemistryOraclePayload | null {
  const script = fileURLToPath(new URL('./multi_chemistry_oracle.py', import.meta.url));
  const command = process.platform === 'win32' ? 'python' : 'python3';
  const result = spawnSync(command, [script, '--emit'], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT') {
    if (process.env.GITTDCR_REQUIRE_PYTHON_ORACLE === '1') {
      throw new Error('python_oracle_interpreter_missing');
    }
    return null;
  }
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as MultiChemistryOraclePayload;
}

describe('independent Python multi-chemistry physics Oracle', () => {
  const oracle = runPythonOracle();

  it('matches all GITT multi-chemistry, dual-geometry, and plateau scenarios within 1e-12', () => {
    if (!oracle) return;

    const resultsByKey = new Map<string, ReturnType<typeof analyzeGittPulse>>();
    for (const [key, entry] of Object.entries(oracle.gitt)) {
      const gittInput: GittPulseInputV1 = {
        pulseId: entry.input.pulseId,
        preRestRows: entry.input.preRestRows.map(toCanonicalRow),
        pulseRows: entry.input.pulseRows.map(toCanonicalRow),
        postRestRows: entry.input.postRestRows.map(toCanonicalRow),
        material: entry.input.material,
        config: {
          ...entry.input.config,
        },
      };
      const result = analyzeGittPulse(gittInput);
      resultsByKey.set(key, result);

      expect(result.calculationState).toBe('computed');
      expect(result.modelFamily).toBe(entry.expected.modelFamily);
      expect(result.calculationMethod).toBe(entry.expected.calculationMethod);
      expect(result.twoPhasePlateauSuspected).toBe(entry.expected.twoPhasePlateauSuspected);

      if (entry.expected.singleFaceAreaCm2 === null) {
        expect(result.singleFaceAreaCm2).toBeNull();
      } else {
        expectClose(result.singleFaceAreaCm2, entry.expected.singleFaceAreaCm2);
      }

      if (entry.expected.activeMaterialEquivalentThicknessCm === null) {
        expect(result.activeMaterialEquivalentThicknessCm).toBeNull();
      } else {
        expectClose(
          result.activeMaterialEquivalentThicknessCm,
          entry.expected.activeMaterialEquivalentThicknessCm,
        );
      }

      expectClose(
        result.characteristicDiffusionLengthCm,
        entry.expected.characteristicDiffusionLengthCm,
      );
      expectClose(result.preRestEndPotentialV, entry.expected.preRestEndPotentialV);
      expectClose(result.postRestEndPotentialV, entry.expected.postRestEndPotentialV);
      expectClose(result.deltaEsV, entry.expected.deltaEsV);
      expectClose(result.deltaEtV, entry.expected.deltaEtV);
      expectClose(result.metricValueCm2PerS, entry.expected.metricValueCm2PerS);
      expectClose(
        result.regressionCandidateMetricValueCm2PerS,
        entry.expected.regressionCandidateMetricValueCm2PerS,
      );
      expectClose(result.fitDiagnostics.slopeVPerSqrtS, entry.expected.fitSlopeVPerSqrtS);
      expectClose(result.fitDiagnostics.interceptV, entry.expected.fitInterceptV);
      expectClose(result.fitDiagnostics.rSquared, entry.expected.fitRSquared);
      expectClose(result.dimensionlessPulseTime, entry.expected.dimensionlessPulseTime);
      expectClose(result.dimensionlessFitTime, entry.expected.dimensionlessFitTime);
      expectClose(result.irDropV, entry.expected.irDropV);
      expectClose(result.polarizationOverpotentialV, entry.expected.polarizationOverpotentialV);
      expectClose(result.apparentPulseResistanceOhm, entry.expected.apparentPulseResistanceOhm);
    }

    // Scenario 1 cross-check: NCM811 double-sided halves L and quarters D
    const ncm1 = resultsByKey.get('ncm811Planar1Side')!;
    const ncm2 = resultsByKey.get('ncm811Planar2Side')!;
    expectClose(
      ncm2.characteristicDiffusionLengthCm,
      (ncm1.characteristicDiffusionLengthCm as number) / 2,
    );
    expectClose(ncm2.metricValueCm2PerS, (ncm1.metricValueCm2PerS as number) / 4);
    expect(ncm2.coatedSides).toBe(2);

    // Scenario 2 cross-check: NCM811 spherical without Qref/mass stays computable (review)
    const ncmSph = resultsByKey.get('ncm811Spherical5um')!;
    expect(ncmSph.qcStatus).toBe('review');
    expect(ncmSph.qcCodes).toContain('pulse_capacity_qref_unavailable');

    // Scenario 3 cross-check: LFP two-phase plateau warning
    const lfp = resultsByKey.get('lfpTwoPhasePlateau')!;
    expect(lfp.twoPhasePlateauSuspected).toBe(true);
    expect(lfp.qcCodes).toContain('two_phase_plateau_suspected');

    // Scenario 5 cross-check: Hard Carbon Na+ ion resolution & non-plateau slope check
    const hc = resultsByKey.get('hardCarbonNa')!;
    expect(resolveMobileIon(oracle.gitt.hardCarbonNa.input.material)).toBe('Na+');
    expect(hc.twoPhasePlateauSuspected).toBe(false);
  });

  it('matches jitter-tolerant single-pulse DCR and bidirectional HPPC differential DCR within 1e-12', () => {
    if (!oracle) return;

    for (const entry of Object.values(oracle.dcrPulse)) {
      const requestedMetrics: DcrRequestedMetricV1[] = entry.input.requests.map((req) => {
        if (req.kind === 'first_sample') return { kind: 'first_sample' };
        if (req.kind === 'pulse_terminal') return { kind: 'pulse_terminal', label: req.label };
        return {
          kind: 'exact_time',
          offsetTicks: BigInt(req.offsetTicks),
          offsetResolutionNs: BigInt(req.offsetResolutionNs),
          label: req.label,
          toleranceNs: req.toleranceNs !== undefined ? BigInt(req.toleranceNs) : undefined,
        };
      });

      const dcrInput: DcrEventInputV1 = {
        eventId: entry.input.eventId,
        preRestRows: entry.input.preRestRows.map(toCanonicalRow),
        pulseRows: entry.input.pulseRows.map(toCanonicalRow),
        protocolRole: 'dcr_pulse',
        pulsePolarity: entry.input.pulsePolarity,
        ocvBaselineV: entry.input.ocvBaselineV,
        socPrePulsePct: entry.input.socPrePulsePct,
        temperatureC: entry.input.temperatureC,
        hppcPairId: entry.input.hppcPairId,
        config: {
          qcPolicyId: 'DCR_QC_POLICY_1_0_0',
          currentResolutionA: 1e-6,
          voltageResolutionV: 1e-6,
          requestedMetrics,
          transitionLatencyKnown: true,
          transitionTimeBasis: 'step_boundary_tick',
          expectedPulseDurationS: null,
        },
      };

      const results = analyzeDcrEventV1(dcrInput);
      const byLabel = Object.fromEntries(results.map((r) => [r.requestedMetric, r]));

      for (const [label, expected] of Object.entries(entry.expected)) {
        const actual = byLabel[label];
        expect(actual).toBeDefined();
        expect(actual.calculationState).toBe(expected.calculationState);
        expect(actual.pulsePolarity).toBe(entry.input.pulsePolarity);
        expect(actual.socPrePulsePct).toBe(entry.input.socPrePulsePct);
        expect(actual.temperatureC).toBe(entry.input.temperatureC);
        expect(actual.hppcPairId).toBe(entry.input.hppcPairId);
        expectClose(actual.ocvBaselineV, expected.ocvBaselineV as number);
        expectClose(
          actual.actualElapsedFromTransitionS,
          expected.actualElapsedFromTransitionS as number,
        );
        expectClose(actual.deltaVoltageV, expected.deltaVoltageV as number);
        expectClose(actual.deltaCurrentA, expected.deltaCurrentA as number);
        expectClose(actual.resistanceOhm, expected.resistanceOhm as number);
      }
    }

    for (const entry of Object.values(oracle.dcrDifferential)) {
      const diffInput: DcrEventInputV1 = {
        eventId: entry.input.eventId,
        preRestRows: [],
        pulseRows: [],
        smallDischargeRows: entry.input.smallDischargeRows.map(toCanonicalRow),
        largeDischargeRows: entry.input.largeDischargeRows.map(toCanonicalRow),
        protocolRole: 'dcr_pulse',
        pulsePolarity: entry.input.pulsePolarity,
        hppcPairId: entry.input.hppcPairId,
        config: {
          qcPolicyId: 'DCR_QC_POLICY_1_0_0',
          currentResolutionA: 1e-6,
          voltageResolutionV: 1e-6,
          requestedMetrics: [{ kind: 'two_current_terminal', label: 'DCR_terminal' }],
          transitionLatencyKnown: true,
          transitionTimeBasis: 'step_boundary_tick',
          expectedPulseDurationS: null,
          calculationMethod: 'two_current_terminal_v1',
          allowChargeDifferential: true,
        },
      };

      const [result] = analyzeDcrEventV1(diffInput);
      expect(result.calculationState).toBe('computed');
      expect(result.qcStatus).toBe('valid');
      expect(result.pulsePolarity).toBe(entry.input.pulsePolarity);
      expect(result.hppcPairId).toBe(entry.input.hppcPairId);
      expectClose(result.smallCurrentA, entry.expected.smallCurrentA);
      expectClose(result.largeCurrentA, entry.expected.largeCurrentA);
      expectClose(result.smallTerminalVoltageV, entry.expected.smallTerminalVoltageV);
      expectClose(result.largeTerminalVoltageV, entry.expected.largeTerminalVoltageV);
      expectClose(result.deltaVoltageV, entry.expected.deltaVoltageV);
      expectClose(result.deltaCurrentA, entry.expected.deltaCurrentA);
      expectClose(result.resistanceOhm, entry.expected.resistanceOhm);
    }
  });
});
