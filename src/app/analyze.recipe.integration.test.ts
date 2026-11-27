import { describe, expect, it } from 'vitest';

import type { CanonicalRowV1 } from '../science/contracts';
import { createCf1MaterialPreset } from '../science/material';
import { createPresetFromProfileId } from '../science/materialPresets';
import type { NewareCanonicalDataset } from '../adapters/neware/normalize';
import {
  analyzeNewareDataset,
  buildGittRegressionWindowSpecs,
  buildPulseRegressionWindowSpecs,
  createNewareAnalysisIdentity,
  type WorkbenchSettings,
} from './analyze';

const SOURCE_FILE_HASH = 'recipe-integration-source-hash';

function settings(overrides: Partial<WorkbenchSettings> = {}): WorkbenchSettings {
  return {
    electrodeDiameterCm: 1.2,
    electrodeDiameterStandardUncertaintyCm: null,
    activeMassStandardUncertaintyG: null,
    currentResolutionA: null,
    voltageResolutionV: null,
    material: createCf1MaterialPreset(),
    initialSocPct: null,
    initialSocSource: 'unknown',
    datasetStartsAtFreshCell: false,
    ...overrides,
  };
}

function makeRow(
  sequence: number,
  analysisStepId: string,
  vendorStepId: string,
  canonicalStepType: CanonicalRowV1['canonicalStepType'],
  elapsedS: number,
  stepElapsedS: number,
  voltageV: number,
  currentA: number,
  dischargeCapacityAh: number | null = null,
): CanonicalRowV1 {
  return {
    sourceFileId: 'CFx-GITT-200ma-1.000mg.ndax',
    sourceFileHash: SOURCE_FILE_HASH,
    instrumentId: 'BTS8',
    channelId: '1',
    sourceStream: 'fixture',
    sourceSheet: null,
    sourceRowIndex: BigInt(sequence),
    sourceRecordSequence: BigInt(sequence),
    parserVersion: '0.1.2-provisional',
    elapsedTimeTicks: BigInt(elapsedS),
    stepElapsedTimeTicks: BigInt(stepElapsedS),
    timeResolutionNs: 1_000_000_000n,
    recordSequence: BigInt(sequence),
    elapsedTimeS: elapsedS,
    rowId: `row-${sequence}`,
    voltageV,
    currentA,
    temperatureC: null,
    vendorStepId,
    vendorStepType: canonicalStepType === 'rest' ? 'Rest' : 'CC_DChg',
    analysisStepId,
    canonicalStepType,
    chargeCapacityAh: null,
    dischargeCapacityAh,
    netCapacityAh: null,
  };
}

function cfxGittDataset(): NewareCanonicalDataset {
  let sequence = 0;
  const rows: CanonicalRowV1[] = [];
  for (let timeS = 0; timeS <= 300; timeS += 10) {
    rows.push(makeRow(sequence, 'pre-rest', '1', 'rest', timeS, timeS, 3, 0));
    sequence += 1;
  }
  for (let timeS = 0; timeS <= 1200; timeS += 100) {
    rows.push(
      makeRow(
        sequence,
        'pulse',
        '2',
        'discharge',
        300 + timeS,
        timeS,
        3 - 0.01 * Math.sqrt(timeS),
        -0.0002,
      ),
    );
    sequence += 1;
  }
  for (let timeS = 0; timeS <= 14_400; timeS += 600) {
    rows.push(makeRow(sequence, 'post-rest', '3', 'rest', 1500 + timeS, timeS, 2.8, 0));
    sequence += 1;
  }

  return {
    sourceFileHash: SOURCE_FILE_HASH,
    canonicalDatasetHash: 'canonical-recipe-integration',
    normalizationReceiptHash: 'receipt-recipe-integration',
    warnings: [],
    metadata: {
      parserProfileId: 'neware-ndax-ndc17-v1',
      parserProfileVersion: '0.1.2-provisional',
      approvalState: 'provisional',
      instrumentId: 'BTS8',
      channelId: '1',
      testId: null,
      testGuid: null,
      clientVersion: null,
      serverVersion: null,
      firmwareVersion: null,
      activeMassMg: 1,
      remark: null,
      currentRangeMa: 100,
      voltageRangeV: 5,
      sourceTimeResolutionNs: 1_000_000_000n,
      programSteps: [
        { stepId: 1, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 300_000, currentMa: 0 },
        {
          stepId: 2,
          stepTypeCode: 2,
          recordIntervalMs: 100_000,
          durationMs: 1_200_000,
          currentMa: -0.2,
          stopVoltageV: 1.5,
          stopVoltageRaw: 15_000,
        },
        { stepId: 3, stepTypeCode: 4, recordIntervalMs: 600_000, durationMs: 14_400_000, currentMa: 0 },
        {
          stepId: 4,
          stepTypeCode: 7,
          recordIntervalMs: null,
          durationMs: null,
          currentMa: null,
          loop: { startStepId: 2, cycleCount: 1_000 },
        },
      ],
    },
    rows,
  };
}

function cfxGittDatasetWithPostCutoffCycle(): NewareCanonicalDataset {
  const base = cfxGittDataset();
  let sequence = base.rows.length;
  const rows: CanonicalRowV1[] = [...base.rows];
  for (let timeS = 0; timeS <= 300; timeS += 10) {
    rows.push(makeRow(sequence, 'pre-rest-2', '1', 'rest', 15_900 + timeS, timeS, 2.8, 0));
    sequence += 1;
  }
  for (let timeS = 0; timeS <= 1200; timeS += 100) {
    rows.push(
      makeRow(
        sequence,
        'pulse-2',
        '2',
        'discharge',
        16_200 + timeS,
        timeS,
        timeS === 0 ? 2.8 : timeS === 1200 ? 1.5 : 1.8,
        -0.0002,
        timeS / 3600,
      ),
    );
    sequence += 1;
  }
  for (let timeS = 0; timeS <= 14_400; timeS += 600) {
    rows.push(makeRow(sequence, 'post-rest-2', '3', 'rest', 17_400 + timeS, timeS, 1.6, 0));
    sequence += 1;
  }
  for (let timeS = 0; timeS <= 300; timeS += 10) {
    rows.push(makeRow(sequence, 'pre-rest-3', '1', 'rest', 31_800 + timeS, timeS, 2, 0));
    sequence += 1;
  }
  for (let timeS = 0; timeS <= 1200; timeS += 100) {
    rows.push(
      makeRow(
        sequence,
        'pulse-3',
        '2',
        'discharge',
        32_100 + timeS,
        timeS,
        timeS === 0 ? 2 : timeS === 1200 ? 1.5 : 1.8,
        -0.0002,
        timeS / 3600,
      ),
    );
    sequence += 1;
  }
  for (let timeS = 0; timeS <= 14_400; timeS += 600) {
    rows.push(makeRow(sequence, 'post-rest-3', '3', 'rest', 33_300 + timeS, timeS, 1.3, 0));
    sequence += 1;
  }
  return { ...base, rows };
}

describe('analysis recipe integration', () => {
  it('uses a resolved recipe mass ahead of Neware metadata and keeps its provenance auditable', () => {
    const dataset = cfxGittDataset();
    const metadataAnalysis = analyzeNewareDataset(dataset, settings());
    const recipeAnalysis = analyzeNewareDataset(
      dataset,
      settings({
        activeMassOverrideG: 0.002,
        activeMassSourceId: 'filename',
        recipeVersion: '1.0.0',
        recipeSourceFileHash: dataset.sourceFileHash,
        recipeAnalysisKind: 'gitt',
        recipeMaterialProfileId: 'cf1',
      }),
    );

    expect(metadataAnalysis.activeMassProvenance).toEqual({
      activeMassG: 0.001,
      sourceId: 'neware_metadata',
      resolution: 'neware_metadata',
    });
    expect(recipeAnalysis.activeMassProvenance).toEqual({
      activeMassG: 0.002,
      sourceId: 'filename',
      resolution: 'recipe_override',
    });
    expect(recipeAnalysis.gittResults[0]).toMatchObject({
      activeMassG: 0.002,
      activeMassSourceId: 'filename',
    });
    expect(recipeAnalysis.cfxLiterature1200s).toMatchObject({
      activeMassProvenance: {
        activeMassG: 0.002,
        sourceId: 'filename',
        resolution: 'recipe_override',
      },
      recipe: { recipeVersion: '1.0.0', materialProfileId: 'cf1' },
      comparativeProfile: {
        materialAssessment: {
          modelApplicability: 'limited',
          interpretationScope: 'comparative_index_only',
          intrinsicDiffusivityClaim: false,
        },
      },
    });
    expect(recipeAnalysis.cfxLiterature1200s?.programExecution.summary).toMatchObject({
      submittedPulseCount: 1,
      timeLimitReachedCount: 1,
      mainComparativeSequenceCount: 1,
    });
    expect(recipeAnalysis.cfxLiterature1200s?.comparativeProfile.qref.qrefAh).toBeCloseTo(0.00173, 15);
    expect(recipeAnalysis.configHash).not.toBe(metadataAnalysis.configHash);
    expect(recipeAnalysis.analysisInputHash).not.toBe(metadataAnalysis.analysisInputHash);
    expect(recipeAnalysis.resultHash).not.toBe(metadataAnalysis.resultHash);
  });

  it('makes recipe and CFx profile revisions part of the GITT input identity', () => {
    const dataset = cfxGittDataset();
    const base = settings({
      activeMassOverrideG: 0.001,
      activeMassSourceId: 'neware_metadata',
      recipeVersion: '1.0.0',
      recipeSourceFileHash: dataset.sourceFileHash,
      recipeAnalysisKind: 'gitt',
      recipeMaterialProfileId: 'cf1',
    });
    const changedRecipe = { ...base, recipeVersion: '1.0.1' };

    const first = createNewareAnalysisIdentity(dataset, base);
    const changed = createNewareAnalysisIdentity(dataset, changedRecipe);

    expect(first.configHash).not.toBe(changed.configHash);
    expect(first.analysisInputHash).not.toBe(changed.analysisInputHash);
  });

  it('records an optional manual regression window without changing the preset set', () => {
    const specs = buildGittRegressionWindowSpecs(settings({
      regressionManualWindow: { startS: 4, endS: 40 },
    }));

    expect(specs.map((spec) => spec.id)).toEqual([
      'legacy_first_5',
      'cfx_10s',
      'manual',
    ]);
    expect(specs.at(-1)).toMatchObject({
      kind: 'fixed_time',
      startS: 4,
      endS: 40,
    });
  });

  it('keeps the endpoint result unchanged when a manual validation window is enabled', () => {
    const dataset = cfxGittDataset();
    const baseline = analyzeNewareDataset(dataset, settings());
    const withManualWindow = analyzeNewareDataset(dataset, settings({
      regressionManualWindow: { startS: 0, endS: 500 },
    }));

    expect(withManualWindow.gittResults[0]?.regressionWindows.map((window) => window.windowId)).toEqual([
      'legacy_first_5',
      'cfx_10s',
      'manual',
    ]);
    expect(withManualWindow.gittResults[0]?.regressionWindows.at(-1)).toMatchObject({
      requestedStartS: 0,
      requestedEndS: 500,
    });
    expect(withManualWindow.gittResults[0]?.metricValueCm2PerS).toBe(
      baseline.gittResults[0]?.metricValueCm2PerS,
    );
    expect(withManualWindow.gittResults[0]?.deltaEtV).toBe(baseline.gittResults[0]?.deltaEtV);
    expect(withManualWindow.gittResults[0]?.deltaEsV).toBe(baseline.gittResults[0]?.deltaEsV);
    expect(withManualWindow.gittResults[0]?.medianVoltageV).toBe(baseline.gittResults[0]?.medianVoltageV);
  });

  it('uses the high-rate median floor after protocol cutoff without changing protocol classification', () => {
    const analysis = analyzeNewareDataset(
      cfxGittDatasetWithPostCutoffCycle(),
      settings({
        activeMassOverrideG: 0.0003,
        activeMassSourceId: 'fixture',
      }),
    );

    expect(analysis.gittResults).toHaveLength(3);
    expect(analysis.cfxLiterature1200s?.programExecution.allEvents).toHaveLength(3);
    expect(analysis.cfxLiterature1200s?.comparativeProfile.pulses).toHaveLength(3);
    expect(analysis.cfxLiterature1200s?.comparativeProfile.pulses[2]).toMatchObject({
      eventClassification: 'post_protocol_cutoff',
      displayComparisonEligibility: 'included',
      auditDAppCandidateCm2PerS: expect.any(Number),
    });
    expect(analysis.gittSequenceProfile).toMatchObject({
      isCfxComparative: true,
      mobileIon: 'Li+',
    });
    expect(analysis.gittSequenceProfile?.pulses).toHaveLength(3);
  });

  it('keeps legacy CFx configHash, analysisInputHash, and resultHash identical when new optional fields are absent or at default', () => {
    const dataset = cfxGittDataset();
    const baseline = analyzeNewareDataset(dataset, settings());
    const withDefaultOptionalFields = analyzeNewareDataset(dataset, settings({
      diffusionGeometryMode: 'planar_equivalent',
      coatedSides: 1,
      particleRadiusUm: null,
      cellConfiguration: 'half_cell',
      protocolOverride: 'auto',
    }));

    expect(withDefaultOptionalFields.configHash).toBe(baseline.configHash);
    expect(withDefaultOptionalFields.analysisInputHash).toBe(baseline.analysisInputHash);
    expect(withDefaultOptionalFields.resultHash).toBe(baseline.resultHash);
  });

  it('computes finite resultHash for spherical-particle GITT without active mass when vendor cumulative capacity is present', () => {
    const sphericalDs = cfxGittDataset();
    sphericalDs.metadata.activeMassMg = null;
    sphericalDs.metadata.remark = 'NCM811 GITT';
    sphericalDs.metadata.programSteps = [
      { stepId: 1, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 300_000, currentMa: 0 },
      { stepId: 2, stepTypeCode: 2, recordIntervalMs: 100_000, durationMs: 1_200_000, currentMa: -0.2 },
      { stepId: 3, stepTypeCode: 4, recordIntervalMs: 600_000, durationMs: 1_800_000, currentMa: 0 },
    ];
    let cumDischargeAh = 0;
    let prevTimeS = 0;
    let prevCurrentA = 0;
    sphericalDs.rows = sphericalDs.rows.map((r, idx) => {
      if (idx > 0 && r.elapsedTimeS > prevTimeS) {
        const dtS = r.elapsedTimeS - prevTimeS;
        if (prevCurrentA < 0 && r.currentA < 0) {
          cumDischargeAh += (Math.abs(r.currentA) * dtS) / 3600;
        }
      }
      prevTimeS = r.elapsedTimeS;
      prevCurrentA = r.currentA;
      return {
        ...r,
        sourceFileId: 'spherical_nomass.csv',
        chargeCapacityAh: 0,
        dischargeCapacityAh: cumDischargeAh,
        netCapacityAh: -cumDischargeAh,
      };
    });

    const result = analyzeNewareDataset(
      sphericalDs,
      settings({
        material: createPresetFromProfileId('ncm811'),
        diffusionGeometryMode: 'spherical_particle',
        particleRadiusUm: 5,
        activeMassOverrideG: null,
        activeMassSourceId: null,
      }),
    );

    expect(result.resultHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.gittResults).toHaveLength(1);
    expect(result.gittResults[0].calculationState).toBe('computed');
    expect(Number.isFinite(result.socTrajectory?.vendorValidation.relativeDifference)).toBe(true);
  });

  it('adds adaptive_early_sqrt_t window for short non-CFx GITT pulses while preserving CFx default windows', async () => {
    const { normalizeCyclerTabular } = await import('../adapters/tabular/cyclerTabular');
    const shortCsv = [
      'Step Index,Step Type,Total Time(s),Step Time(s),Voltage(V),Current(mA)',
      '1,Rest,0,0,3.800,0',
      '1,Rest,60,60,3.800,0',
      '2,CC_DChg,60,0,3.760,-0.5',
      '2,CC_DChg,62,2,3.750,-0.5',
      '2,CC_DChg,64,4,3.743,-0.5',
      '2,CC_DChg,66,6,3.738,-0.5',
      '2,CC_DChg,69,9,3.732,-0.5',
      '2,CC_DChg,72,12,3.727,-0.5',
      '2,CC_DChg,75,15,3.723,-0.5',
      '2,CC_DChg,120,60,3.700,-0.5',
      '3,Rest,120,0,3.735,0',
      '3,Rest,720,600,3.765,0',
    ].join('\n');
    const ds = await normalizeCyclerTabular(new TextEncoder().encode(shortCsv), 'ncm_short_gitt.csv');
    const analysis = analyzeNewareDataset(
      ds,
      settings({
        material: createPresetFromProfileId('ncm811'),
        activeMassOverrideG: 0.002,
        activeMassSourceId: 'test',
      }),
    );
    expect(analysis.gittResults).toHaveLength(1);
    const adaptive = analysis.gittResults[0].regressionWindows.find((w) => w.windowId === 'adaptive_early_sqrt_t');
    expect(adaptive).toBeDefined();
    expect(adaptive?.requestedEndS).toBe(15);
    expect(adaptive?.windowCoverageIncomplete).toBe(false);
    expect(adaptive?.samplingCoverage).toBe('full');

    // Exact unrounded formula: clamp(0.25 * tau, 5, 64)
    const nonCfx = settings({ material: createPresetFromProfileId('ncm811') });
    const w219 = buildPulseRegressionWindowSpecs(nonCfx, 21.9).find((w) => w.kind === 'fixed_time' && w.id === 'adaptive_early_sqrt_t');
    expect(w219?.kind === 'fixed_time' ? w219.endS : null).toBeCloseTo(5.475, 12);
    const w4 = buildPulseRegressionWindowSpecs(nonCfx, 4).find((w) => w.kind === 'fixed_time' && w.id === 'adaptive_early_sqrt_t');
    expect(w4?.kind === 'fixed_time' ? w4.endS : null).toBe(5);

    // Exact HEAD hash parity on legacy CFx 1200s GITT baseline (no datasetProgramContext or stepCurrentRangeMaByStepId leakage)
    const { hashAnalysisInput, hashScientificResult } = await import('../science/hash');
    const cfxDs = cfxGittDataset();
    const cfxResult = analyzeNewareDataset(cfxDs, settings());
    const expectedLegacyInputHash = hashAnalysisInput({
      canonicalDatasetHash: cfxDs.canonicalDatasetHash,
      configHash: cfxResult.configHash,
      versions: cfxResult.versions,
    });
    expect(cfxResult.analysisInputHash).toBe(expectedLegacyInputHash);
    const expectedLegacyResultHash = hashScientificResult({
      schema: 'workbench-result-v1',
      analysisInputHash: expectedLegacyInputHash,
      classification: cfxResult.classification,
      dcrResults: cfxResult.dcrResults,
      gittResults: cfxResult.gittResults,
      cfxLiterature1200s: cfxResult.cfxLiterature1200s,
      activeMassProvenance: cfxResult.activeMassProvenance,
      socTrajectory: cfxResult.socTrajectory,
    });
    expect(cfxResult.resultHash).toBe(expectedLegacyResultHash);
  });
});
