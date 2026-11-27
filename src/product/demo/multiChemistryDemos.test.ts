import { describe, expect, it } from 'vitest';

import { classifyNewareProfile } from '../../adapters/neware/events';
import { analyzeNewareDataset } from '../../app/analyze';
import { parseWorkbenchProject, serializeWorkbenchProject } from '../../app/project';
import {
  applyRecipePlanToWorkbenchSettings,
  buildDatasetRecipePlan,
} from '../../app/recipe';
import { createCf1MaterialPreset } from '../../science/material';
import type { WorkbenchSettings } from '../../app/analyze';
import { buildDcrBatchWorkbenchViewModelV1 } from '../dcr/batchWorkbench';
import {
  getMultiChemistryDemoScenario,
  listMultiChemistryDemoScenarios,
} from './multiChemistryDemos';

function baseSettings(): WorkbenchSettings {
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
  };
}

describe('multi-chemistry synthetic demo scenarios', () => {
  it('provides all 6 named demo scenarios and passes end-to-end classification, recipe, analysis, and project serialization', () => {
    const scenarios = listMultiChemistryDemoScenarios();
    expect(scenarios.map((s) => s.id)).toEqual([
      'ncm811_half_cell_gitt',
      'lfp_two_phase_gitt',
      'graphite_anode_gitt',
      'na_hard_carbon_gitt',
      'coin_single_pulse_dcir',
      'full_cell_hppc',
    ]);

    for (const scenario of scenarios) {
      const classification = classifyNewareProfile(scenario.dataset.canonical, {
        protocolOverride: scenario.recommendedRecipe.protocolOverride,
      });
      expect(classification.analysisKind).toBe(scenario.analysisKind);

      const plan = buildDatasetRecipePlan(
        scenario.dataset.canonical,
        classification,
        scenario.recommendedRecipe,
      );
      expect(plan.readyToAnalyze).toBe(true);
      expect(plan.blocking).toEqual([]);

      const resolvedSettings = applyRecipePlanToWorkbenchSettings(baseSettings(), plan);
      const analysis = analyzeNewareDataset(scenario.dataset.canonical, resolvedSettings);
      expect(analysis.classification.analysisKind).toBe(scenario.analysisKind);

      // Every synthetic dataset is valid for project save/load round-trip.
      const roundTripped = parseWorkbenchProject(
        serializeWorkbenchProject(resolvedSettings, [scenario.dataset], scenario.recommendedRecipe),
      );
      expect(roundTripped.datasets).toHaveLength(1);
      expect(roundTripped.recipe).toEqual(scenario.recommendedRecipe);
    }
  });

  it('ncm811_half_cell_gitt captures bidirectional solid-solution R^2 > 0.999 and high-voltage H2->H3 diffusion valley', () => {
    const scenario = getMultiChemistryDemoScenario('ncm811_half_cell_gitt')!;
    const classification = classifyNewareProfile(scenario.dataset.canonical);
    const plan = buildDatasetRecipePlan(
      scenario.dataset.canonical,
      classification,
      scenario.recommendedRecipe,
    );
    const analysis = analyzeNewareDataset(
      scenario.dataset.canonical,
      applyRecipePlanToWorkbenchSettings(baseSettings(), plan),
    );

    expect(analysis.cfxLiterature1200s).toBeNull();
    expect(analysis.gittResults).toHaveLength(22);
    expect(analysis.gittSequenceProfile).not.toBeNull();

    const profile = analysis.gittSequenceProfile!;
    expect(profile.mobileIon).toBe('Li+');
    expect(profile.diffusionGeometryMode).toBe('spherical_particle');
    expect(profile.particleRadiusUm).toBe(10);
    expect(profile.branches.map((b) => b.branchId)).toEqual(['charge-1', 'discharge-1']);
    expect(profile.summary.displayEligibleCount).toBe(22);

    // Every pulse has high Fickian R^2 and matches WH endpoint diffusivity.
    for (const pulse of profile.pulses) {
      expect(pulse.rSquared).not.toBeNull();
      expect(pulse.rSquared!).toBeGreaterThan(0.999);
      expect(pulse.twoPhasePlateauSuspected).toBe(false);
    }

    // H2->H3 diffusion valley (> 4.15 V) is significantly lower than mid-voltage (~3.7-3.9 V)
    const chargePulses = profile.pulses.filter((p) => p.branchId === 'charge-1');
    const midChargeD = chargePulses[2].dAppCm2PerS!;
    const highVoltageValleyD = chargePulses[chargePulses.length - 1].dAppCm2PerS!;
    expect(midChargeD).toBeCloseTo(1.3e-11, 13);
    expect(highVoltageValleyD).toBeCloseTo(1.1e-12, 14);
    expect(midChargeD / highVoltageValleyD).toBeGreaterThan(8);
  });

  it('lfp_two_phase_gitt flags the 3.4 V two-phase plateau and supports excluding plateau points', () => {
    const scenario = getMultiChemistryDemoScenario('lfp_two_phase_gitt')!;
    const plan = buildDatasetRecipePlan(
      scenario.dataset.canonical,
      classifyNewareProfile(scenario.dataset.canonical),
      scenario.recommendedRecipe,
    );
    const analysis = analyzeNewareDataset(
      scenario.dataset.canonical,
      applyRecipePlanToWorkbenchSettings(baseSettings(), plan),
    );
    const profile = analysis.gittSequenceProfile!;

    expect(profile.twoPhaseDominant).toBe(true);
    expect(profile.summary.totalPulseCount).toBe(12);
    expect(profile.summary.displayEligibleCount).toBe(12);
    expect(profile.summary.twoPhaseSuspectedCount).toBeGreaterThanOrEqual(5);
    expect(profile.summary.displayEligibleExcludingTwoPhaseCount).toBeLessThan(
      profile.summary.displayEligibleCount,
    );
    // First sloping pulses should not be flagged as two-phase plateau.
    expect(profile.pulses[0].twoPhasePlateauSuspected).toBe(false);
    expect(profile.pulses[0].dAppCm2PerS).toBeCloseTo(4.2e-12, 14);
    // Mid-plateau pulses around ~3.4 V are flagged.
    expect(profile.pulses[4].twoPhasePlateauSuspected).toBe(true);
    expect(profile.pulses[4].polarizationOverpotentialMv).toBeGreaterThan(20);
  });

  it('graphite_anode_gitt preserves all < 1.5 V pulses and splits discharge-1 / charge-1 branches', () => {
    const scenario = getMultiChemistryDemoScenario('graphite_anode_gitt')!;
    const plan = buildDatasetRecipePlan(
      scenario.dataset.canonical,
      classifyNewareProfile(scenario.dataset.canonical),
      scenario.recommendedRecipe,
    );
    const analysis = analyzeNewareDataset(
      scenario.dataset.canonical,
      applyRecipePlanToWorkbenchSettings(baseSettings(), plan),
    );
    const profile = analysis.gittSequenceProfile!;

    expect(profile.electrodeRole).toBe('anode');
    expect(profile.diffusionGeometryMode).toBe('planar_equivalent');
    expect(profile.branches.map((b) => b.branchId)).toEqual(['discharge-1', 'charge-1']);
    expect(profile.summary.totalPulseCount).toBe(16);
    expect(profile.summary.displayEligibleCount).toBe(16);
    expect(profile.pulses.every((p) => (p.medianVoltageV ?? 99) < 1.0)).toBe(true);
    expect(profile.pulses[0].halfCycleSpecificCapacityMahPerG).toBeGreaterThan(0);
    expect(profile.pulses[8].halfCycleSpecificCapacityMahPerG).toBeLessThan(
      profile.pulses[7].halfCycleSpecificCapacityMahPerG!,
    );
  });

  it('na_hard_carbon_gitt binds Na+ carrier ion and captures sloping vs plateau regions', () => {
    const scenario = getMultiChemistryDemoScenario('na_hard_carbon_gitt')!;
    const plan = buildDatasetRecipePlan(
      scenario.dataset.canonical,
      classifyNewareProfile(scenario.dataset.canonical),
      scenario.recommendedRecipe,
    );
    const analysis = analyzeNewareDataset(
      scenario.dataset.canonical,
      applyRecipePlanToWorkbenchSettings(baseSettings(), plan),
    );
    const profile = analysis.gittSequenceProfile!;

    expect(profile.mobileIon).toBe('Na+');
    expect(profile.diffusivitySymbolPlain).toBe('D_Na');
    expect(profile.diffusivitySymbolUi).toBe('D_Na⁺');
    expect(profile.electrodeRole).toBe('anode');
    expect(profile.summary.displayEligibleCount).toBe(12);
    expect(profile.pulses[0].dAppCm2PerS).toBeCloseTo(1.4e-11, 13);
    expect(profile.pulses[9].twoPhasePlateauSuspected).toBe(true);
    expect(profile.pulses[9].dAppCm2PerS!).toBeLessThan(profile.pulses[0].dAppCm2PerS! / 10);
  });

  it('coin_single_pulse_dcir extracts 1s/2s/5s/10s/18s/30s/pulse_end single-pulse resistances', () => {
    const scenario = getMultiChemistryDemoScenario('coin_single_pulse_dcir')!;
    const classification = classifyNewareProfile(scenario.dataset.canonical);
    expect(classification.vendorProfileId).toBe('pulse-dcr-single-v1');
    expect(classification.dcrProtocolKind).toBe('single_pulse');

    const plan = buildDatasetRecipePlan(
      scenario.dataset.canonical,
      classification,
      scenario.recommendedRecipe,
    );
    const analysis = analyzeNewareDataset(
      scenario.dataset.canonical,
      applyRecipePlanToWorkbenchSettings(baseSettings(), plan),
    );
    const batch = buildDcrBatchWorkbenchViewModelV1([
      { dataset: scenario.dataset, analysis },
    ]);

    expect(batch.events).toHaveLength(5);
    const first = batch.events[0];
    expect(first.protocolKind).toBe('single_pulse');
    expect(first.pulsePolarity).toBe('discharge');
    expect(first.ocvBaselineV).toBeCloseTo(4.10, 6);
    expect(first.points.map((p) => p.key)).toEqual([
      'first_sample',
      '1s',
      '2s',
      '5s',
      '10s',
      '18s',
      '30s',
      'pulse_end',
    ]);
    const r1s = first.points.find((p) => p.key === '1s')!.reportedResistanceOhm!;
    const r5s = first.points.find((p) => p.key === '5s')!.reportedResistanceOhm!;
    const r10s = first.points.find((p) => p.key === '10s')!.reportedResistanceOhm!;
    const r30s = first.points.find((p) => p.key === '30s')!.reportedResistanceOhm!;
    expect(r1s).toBeLessThan(r5s);
    expect(r5s).toBeLessThan(r10s);
    expect(r10s).toBeLessThan(r30s);
    // Lower potential event has higher total DCIR
    const lastR30s = batch.events[4].points.find((p) => p.key === '30s')!.reportedResistanceOhm!;
    expect(lastR30s).toBeGreaterThan(r30s);
  });

  it('full_cell_hppc pairs bidirectional pulses across 100%-10% SOC and annotates early cutoff at 10% SOC', () => {
    const scenario = getMultiChemistryDemoScenario('full_cell_hppc')!;
    const classification = classifyNewareProfile(scenario.dataset.canonical);
    expect(classification.vendorProfileId).toBe('pulse-dcr-hppc-v1');
    expect(classification.dcrProtocolKind).toBe('hppc_bidirectional');

    const plan = buildDatasetRecipePlan(
      scenario.dataset.canonical,
      classification,
      scenario.recommendedRecipe,
    );
    const analysis = analyzeNewareDataset(
      scenario.dataset.canonical,
      applyRecipePlanToWorkbenchSettings(baseSettings(), plan),
    );
    const batch = buildDcrBatchWorkbenchViewModelV1([
      {
        dataset: scenario.dataset,
        analysis,
        socBasis: scenario.socBasis,
      },
    ]);

    expect(batch.events).toHaveLength(20);
    const discharges = batch.events.filter((ev) => ev.pulsePolarity === 'discharge');
    const charges = batch.events.filter((ev) => ev.pulsePolarity === 'charge');
    expect(discharges).toHaveLength(10);
    expect(charges).toHaveLength(10);

    // Every pair shares a non-null hppcPairId
    expect(discharges[0].hppcPairId).toBeTruthy();
    expect(discharges[0].hppcPairId).toBe(charges[0].hppcPairId);
    expect(discharges[0].socPrePulsePct).toBeCloseTo(100, 1);
    expect(discharges[4].socPrePulsePct).toBeCloseTo(60, 0);

    // 10% SOC discharge pulse at 5 C hit 2.50 V early cutoff at 18 s
    const cutoffDischarge = discharges[9];
    expect(cutoffDischarge.earlyCutoffTerminated).toBe(true);
    expect(cutoffDischarge.temperatureC).toBe(5);
    expect(cutoffDischarge.socPrePulsePct).toBeCloseTo(10, 0);
    expect(cutoffDischarge.points.find((p) => p.key === '18s')!.reportedResistanceOhm).toBeGreaterThan(0);
    expect(cutoffDischarge.points.find((p) => p.key === '30s')!.state).toBe('missing');

    // Classic U-shaped DCR-SOC profile (50% SOC < 100% SOC < 20% SOC)
    const r10s100 = discharges[0].points.find((p) => p.key === '10s')!.reportedResistanceOhm!;
    const r10s50 = discharges[5].points.find((p) => p.key === '10s')!.reportedResistanceOhm!;
    const r10s20 = discharges[8].points.find((p) => p.key === '10s')!.reportedResistanceOhm!;
    expect(r10s50).toBeLessThan(r10s100);
    expect(r10s20).toBeGreaterThan(r10s50);
  });
});
