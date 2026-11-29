import type { NewareProgramStep } from '../../adapters/neware/ndax';
import type { NewareCanonicalDataset } from '../../adapters/neware/normalize';
import type {
  CanonicalRowV1,
  DiffusionGeometryModeV1,
  ElectrodeRoleV1,
  GittResultV1,
  MaterialFamilyV1,
  MaterialPresetV1,
  MobileIonSpeciesV1,
  PrimaryComparisonEligibilityV1,
} from '../../science/contracts';
import {
  formatDiffusivitySymbolForMaterial,
  resolveMaterialProfile,
  resolveMobileIon,
} from '../../science/materialPresets';
import { integrateBoundaryAwareCapacity } from '../../science/soc';
import type {
  CfxLiteratureDisplayComparisonEligibilityV1,
  CfxLiterature1200sGittProfileResultV1,
} from '../cfx/literature1200sGittProfile';
import type { NewareGitt1200sProfileResultV1 } from '../../adapters/neware/gitt1200sProfile';

export type UniversalGittCellConfigurationV1 = 'half_cell' | 'three_electrode' | 'full_cell';

export type UniversalGittTerminationV1 =
  | 'time_limit_reached'
  | 'stop_voltage_terminated'
  | 'unknown_early_termination'
  | 'program_evidence_unavailable';

export type UniversalGittPostRestStateV1 =
  | 'completed_standard_rest'
  | 'completed_rest'
  | 'file_end_truncated'
  | 'ended_before_standard_rest'
  | 'post_rest_absent';

export type UniversalGittProtocolStatusV1 =
  | 'compatible'
  | 'post_protocol_cutoff'
  | 'review'
  | 'excluded_cutoff_early'
  | 'incomplete_pulse'
  | 'insufficient_rest';

export type UniversalGittPulseProfileV1 = {
  pulseId: string;
  sourceOrder: number;
  polarity: 'discharge' | 'charge';
  halfCycleIndex: number;
  branchId: string;
  protocolStatus: UniversalGittProtocolStatusV1;
  termination: UniversalGittTerminationV1;
  postRestState: UniversalGittPostRestStateV1;
  primaryComparisonEligibility: PrimaryComparisonEligibilityV1;
  displayComparisonEligibility: CfxLiteratureDisplayComparisonEligibilityV1;
  displayEligible: boolean;
  displayEligibleExcludingTwoPhase: boolean;
  sphericalFoBoundaryExceeded?: boolean;
  displayEligibleExcludingSphericalFo?: boolean;
  overpotentialEligible: boolean;
  dAppCm2PerS: number | null;
  medianVoltageV: number | null;
  voltageCoordinateSource?: 'capacity_midpoint' | 'coulomb_integrated_midpoint' | 'equilibrium_ocv' | null;
  equilibriumVoltageV: number | null;
  preRestEndPotentialV: number | null;
  pulseEndVoltageV: number | null;
  deltaEsV: number | null;
  deltaEtV: number | null;
  pulseDurationS: number | null;
  postRestDurationS: number | null;
  twoPhasePlateauSuspected: boolean;
  irDropMv: number | null;
  polarizationOverpotentialMv: number | null;
  apparentPulseResistanceOhm: number | null;
  restRecoveryFraction: number | null;
  rSquared: number | null;
  cumulativeSpecificCapacityMahPerG: number | null;
  halfCycleSpecificCapacityMahPerG: number | null;
  socPct: number | null;
  halfCycleProgressPct: number | null;
  pulseTimeMinutes: number | null;
  warningCodes: string[];
  warnings: string[];
};

export type UniversalGittBranchSummaryV1 = {
  branchId: string;
  halfCycleIndex: number;
  polarity: 'discharge' | 'charge';
  pulseCount: number;
  displayEligibleCount: number;
  displayEligibleExcludingTwoPhaseCount: number;
  sphericalFoExceededCount?: number;
  displayEligibleExcludingSphericalFoCount?: number;
  twoPhaseSuspectedCount: number;
  earlyCutoffCount: number;
  capacitySpanMahPerG: number | null;
  medianDAppCm2PerS: number | null;
  voltageRangeV: [number, number] | null;
};

export type UniversalGittSequenceProfileV1 = {
  schema: 'universal-gitt-sequence-profile-v1';
  profileVersion: '1.0.0';
  isCfxComparative: boolean;
  materialProfileId?: string | null;
  materialPresetId: string;
  materialFamily: MaterialFamilyV1;
  materialDisplayName: string;
  metricKind?: GittResultV1['metricKind'];
  modelApplicability?: GittResultV1['modelApplicability'];
  interpretationScope?: GittResultV1['interpretationScope'];
  mobileIon: MobileIonSpeciesV1;
  diffusivitySymbolPlain: string;
  diffusivitySymbolUi: string;
  diffusivitySymbolOrigin: string;
  electrodeRole: ElectrodeRoleV1;
  cellConfiguration: UniversalGittCellConfigurationV1;
  diffusionGeometryMode: DiffusionGeometryModeV1;
  coatedSides: 1 | 2;
  particleRadiusUm: number | null;
  activeMassG: number | null;
  qrefAh: number | null;
  twoPhaseDominant: boolean;
  branches: UniversalGittBranchSummaryV1[];
  pulses: UniversalGittPulseProfileV1[];
  summary: {
    totalPulseCount: number;
    displayEligibleCount: number;
    displayEligibleExcludingTwoPhaseCount: number;
    sphericalFoExceededCount?: number;
    displayEligibleExcludingSphericalFoCount?: number;
    twoPhaseSuspectedCount: number;
    stopVoltageTerminatedCount: number;
    postRestAbsentOrTruncatedCount: number;
    branchCount: number;
    chargePulseCount: number;
    dischargePulseCount: number;
    medianDAppCm2PerS: number | null;
    medianPolarizationOverpotentialMv: number | null;
    medianIrDropMv: number | null;
    medianApparentPulseResistanceOhm: number | null;
    cumulativeSpecificCapacitySpanMahPerG: number | null;
  };
  advisories: string[];
};

export type BuildUniversalGittSequenceProfileInputV1 = {
  dataset: Pick<NewareCanonicalDataset, 'sourceFileHash' | 'rows' | 'metadata'>;
  material: MaterialPresetV1;
  activeMassG: number | null;
  gittResults: readonly GittResultV1[];
  cfxLiterature1200s?: {
    programExecution: NewareGitt1200sProfileResultV1;
    comparativeProfile: CfxLiterature1200sGittProfileResultV1;
  } | null;
  cellConfiguration?: UniversalGittCellConfigurationV1;
  diffusionGeometryMode?: DiffusionGeometryModeV1;
  coatedSides?: 1 | 2;
  particleRadiusUm?: number | null;
};

type StepGroup = {
  analysisStepId: string;
  rows: CanonicalRowV1[];
};

function finite(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value);
}

function positiveFinite(value: number | null | undefined): value is number {
  return finite(value) && value > 0;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function groupContiguousSteps(rows: readonly CanonicalRowV1[]): StepGroup[] {
  const groups: StepGroup[] = [];
  let current: StepGroup | null = null;
  for (const row of rows) {
    if (current === null || current.analysisStepId !== row.analysisStepId) {
      current = { analysisStepId: row.analysisStepId, rows: [] };
      groups.push(current);
    }
    current.rows.push(row);
  }
  return groups;
}

function pulseStepIdFromResult(sourceFileHash: string, result: GittResultV1): string | null {
  const prefix = `${sourceFileHash}:gitt:`;
  return result.pulseId.startsWith(prefix) ? result.pulseId.slice(prefix.length) : null;
}

function stepDurationSeconds(rows: readonly CanonicalRowV1[]): number | null {
  if (rows.length < 2) return null;
  const resolutionNs = rows[0]?.timeResolutionNs;
  if (resolutionNs && resolutionNs > 0n) {
    let minStepTick: bigint | null = null;
    let maxStepTick: bigint | null = null;
    for (const row of rows) {
      if (row.stepElapsedTimeTicks === null) continue;
      if (minStepTick === null || row.stepElapsedTimeTicks < minStepTick) minStepTick = row.stepElapsedTimeTicks;
      if (maxStepTick === null || row.stepElapsedTimeTicks > maxStepTick) maxStepTick = row.stepElapsedTimeTicks;
    }
    if (minStepTick !== null && maxStepTick !== null && maxStepTick >= minStepTick) {
      return Number((maxStepTick - minStepTick) * resolutionNs) / 1_000_000_000;
    }
  }
  const dt = rows[rows.length - 1].elapsedTimeS - rows[0].elapsedTimeS;
  return Number.isFinite(dt) && dt >= 0 ? dt : null;
}

function integratePulseAh(rows: readonly CanonicalRowV1[]): number {
  if (rows.length < 2) return 0;
  let chargeAs = 0;
  for (let i = 1; i < rows.length; i += 1) {
    const dt = rows[i].elapsedTimeS - rows[i - 1].elapsedTimeS;
    if (!Number.isFinite(dt) || dt <= 0) continue;
    chargeAs += ((rows[i - 1].currentA + rows[i].currentA) / 2) * dt;
  }
  return chargeAs / 3_600;
}

/**
 * Fallback voltage coordinate at 50% integrated |I| dt charge when cycler
 * exports (e.g. minimal CSV) omit explicit step capacity columns.
 */
function calculateCoulombMidpointVoltageV(rows: readonly CanonicalRowV1[]): number | null {
  if (rows.length < 2) return null;
  const ordered = rows.filter(
    (row) => finite(row.elapsedTimeS) && finite(row.voltageV) && finite(row.currentA),
  );
  if (ordered.length < 2) return null;
  const cumulativeAs: number[] = [0];
  for (let i = 1; i < ordered.length; i += 1) {
    const dt = ordered[i].elapsedTimeS - ordered[i - 1].elapsedTimeS;
    if (dt < 0) return null;
    const stepAs = dt > 0
      ? ((Math.abs(ordered[i - 1].currentA) + Math.abs(ordered[i].currentA)) / 2) * dt
      : 0;
    cumulativeAs.push(cumulativeAs[cumulativeAs.length - 1] + stepAs);
  }
  const totalAs = cumulativeAs[cumulativeAs.length - 1];
  if (!positiveFinite(totalAs)) return null;
  const halfAs = totalAs / 2;
  for (let i = 1; i < ordered.length; i += 1) {
    const prevQ = cumulativeAs[i - 1];
    const currQ = cumulativeAs[i];
    if (currQ === halfAs) return ordered[i].voltageV;
    if (currQ > prevQ && halfAs >= prevQ && halfAs <= currQ) {
      const fraction = (halfAs - prevQ) / (currQ - prevQ);
      return ordered[i - 1].voltageV + (ordered[i].voltageV - ordered[i - 1].voltageV) * fraction;
    }
  }
  return null;
}

function findProgramStep(
  group: StepGroup | undefined,
  programSteps: readonly NewareProgramStep[],
): NewareProgramStep | null {
  const raw = group?.rows[0]?.vendorStepId;
  if (raw === null || raw === undefined || raw.trim() === '') return null;
  const stepId = Number(raw);
  return Number.isInteger(stepId) ? programSteps.find((s) => s.stepId === stepId) ?? null : null;
}

function inferPolarity(
  pulseGroup: StepGroup | undefined,
  result: GittResultV1,
): 'discharge' | 'charge' {
  const stepType = pulseGroup?.rows[0]?.canonicalStepType;
  if (stepType === 'charge') return 'charge';
  if (stepType === 'discharge') return 'discharge';
  if (finite(result.pulseT0CurrentA) && result.pulseT0CurrentA !== 0) {
    return result.pulseT0CurrentA > 0 ? 'charge' : 'discharge';
  }
  if (finite(result.deltaEtV) && result.deltaEtV !== 0) {
    return result.deltaEtV > 0 ? 'charge' : 'discharge';
  }
  return 'discharge';
}

function isResultNumericallyComputableForDisplay(result: GittResultV1): boolean {
  return (
    result.calculationState === 'computed' &&
    positiveFinite(result.metricValueCm2PerS) &&
    finite(result.deltaEsV) &&
    result.deltaEsV !== 0 &&
    finite(result.deltaEtV) &&
    result.deltaEtV !== 0 &&
    Math.sign(result.deltaEsV) === Math.sign(result.deltaEtV)
  );
}

function isPulseOverpotentialEligible(
  protocolStatus: UniversalGittProtocolStatusV1,
  polarizationOverpotentialMv: number | null,
  apparentPulseResistanceOhm: number | null,
): boolean {
  return (
    protocolStatus !== 'post_protocol_cutoff' &&
    protocolStatus !== 'incomplete_pulse' &&
    (finite(polarizationOverpotentialMv) || finite(apparentPulseResistanceOhm))
  );
}

/**
 * Builds a material-agnostic, multi-branch GITT sequence profile.
 *
 * - For `cfx_conversion` datasets when `cfxLiterature1200s` is supplied, preserves
 *   all CFx 1200 s protocol classifications, source orders, eligibility flags, and
 *   warnings identically.
 * - For all other chemistries, preserves `< 1.5 V` and charge/discharge pulses,
 *   splits contiguous polarity half-cycles, detects program `stopVoltageV` early
 *   cutoffs and missing/truncated post-rest steps adaptively, and computes
 *   multi-axis capacity/SOC/progress coordinates.
 */
export function buildUniversalGittSequenceProfileV1(
  input: BuildUniversalGittSequenceProfileInputV1,
): UniversalGittSequenceProfileV1 {
  const { dataset, material, activeMassG, gittResults } = input;
  const cfxLit = input.cfxLiterature1200s ?? null;
  const isCfxComparative = cfxLit !== null;

  const mobileIon = resolveMobileIon(material);
  const cellConfiguration: UniversalGittCellConfigurationV1 = input.cellConfiguration ?? 'half_cell';
  const diffusionGeometryMode: DiffusionGeometryModeV1 =
    input.diffusionGeometryMode ?? gittResults[0]?.diffusionGeometryMode ?? 'planar_equivalent';
  const coatedSides: 1 | 2 = input.coatedSides ?? gittResults[0]?.coatedSides ?? 1;
  const particleRadiusUm: number | null = input.particleRadiusUm ?? gittResults[0]?.particleRadiusUm ?? null;
  const qrefAh =
    positiveFinite(activeMassG) && positiveFinite(material.theoreticalSpecificCapacityMahPerG)
      ? (activeMassG * material.theoreticalSpecificCapacityMahPerG) / 1000
      : null;

  const groups = groupContiguousSteps(dataset.rows);
  const groupIndex = new Map(groups.map((group, index) => [group.analysisStepId, index]));

  // Boundary-aware throughput up to the start of each row (for whole-file cumulative axis).
  const integration = integrateBoundaryAwareCapacity(dataset.rows);
  const throughputByRowId = new Map(
    integration.points.map((point) => [point.rowId, point.cumulativeThroughputAh]),
  );

  // Order results chronologically by dataset step index, preserving input order as tie-breaker.
  const orderedResults = gittResults
    .map((result, idx) => {
      const stepId = pulseStepIdFromResult(dataset.sourceFileHash, result);
      const stepIdx = stepId !== null ? groupIndex.get(stepId) ?? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER;
      return { result, idx, stepId, stepIdx };
    })
    .sort((left, right) => left.stepIdx - right.stepIdx || left.idx - right.idx);

  // Adaptive duration baselines per vendorStepId (or global) when programSteps lack durationMs.
  const pulseDurationsByStepKey = new Map<string, number[]>();
  const restDurationsByStepKey = new Map<string, number[]>();
  const allPulseDurations: number[] = [];
  const allRestDurations: number[] = [];
  for (const item of orderedResults) {
    const pulseGroup = item.stepIdx < groups.length ? groups[item.stepIdx] : undefined;
    const postRestGroup = item.stepIdx + 1 < groups.length ? groups[item.stepIdx + 1] : undefined;
    const pDur = finite(item.result.pulseDurationS)
      ? item.result.pulseDurationS
      : pulseGroup ? stepDurationSeconds(pulseGroup.rows) : null;
    const rDur = postRestGroup?.rows[0]?.canonicalStepType === 'rest'
      ? stepDurationSeconds(postRestGroup.rows)
      : null;
    const stepKey = pulseGroup?.rows[0]?.vendorStepId ?? '__all__';
    if (positiveFinite(pDur)) {
      allPulseDurations.push(pDur);
      const arr = pulseDurationsByStepKey.get(stepKey) ?? [];
      arr.push(pDur);
      pulseDurationsByStepKey.set(stepKey, arr);
    }
    if (positiveFinite(rDur)) {
      allRestDurations.push(rDur);
      const arr = restDurationsByStepKey.get(stepKey) ?? [];
      arr.push(rDur);
      restDurationsByStepKey.set(stepKey, arr);
    }
  }

  const cfxPulseById = new Map(
    cfxLit?.comparativeProfile.pulses.map((p) => [p.sourcePulseId, p]) ?? [],
  );
  const cfxEventById = new Map(
    cfxLit?.programExecution.allEvents.map((e) => [e.sourcePulseId, e]) ?? [],
  );

  let currentPolarity: 'discharge' | 'charge' | null = null;
  let halfCycleIndex = 0;
  const polarityCount = { discharge: 0, charge: 0 };

  type IntermediatePulse = {
    profile: UniversalGittPulseProfileV1;
    pulseAbsAh: number;
    pulseDurationSpan: number;
  };
  const intermediates: IntermediatePulse[] = [];

  for (let i = 0; i < orderedResults.length; i += 1) {
    const { result, stepIdx } = orderedResults[i];
    const pulseGroup = stepIdx < groups.length ? groups[stepIdx] : undefined;
    const postRestGroup = stepIdx + 1 < groups.length ? groups[stepIdx + 1] : undefined;

    const cfxPulse = cfxPulseById.get(result.pulseId) ?? null;
    const cfxEvent = cfxEventById.get(result.pulseId) ?? null;

    const polarity: 'discharge' | 'charge' = cfxEvent?.stepPolarity ?? inferPolarity(pulseGroup, result);
    if (polarity !== currentPolarity) {
      currentPolarity = polarity;
      halfCycleIndex += 1;
      polarityCount[polarity] += 1;
    }
    const branchId = `${polarity}-${polarityCount[polarity]}`;

    const pulseRows = pulseGroup?.rows ?? [];
    const pulseAbsAh = Math.abs(integratePulseAh(pulseRows));
    const pulseDurationS = finite(result.pulseDurationS)
      ? result.pulseDurationS
      : stepDurationSeconds(pulseRows);
    const pulseTimeMinutes =
      pulseRows.length > 0
        ? ((pulseRows[0].elapsedTimeS + pulseRows[pulseRows.length - 1].elapsedTimeS) / 2) / 60
        : null;

    // Whole-file cumulative throughput at pulse midpoint
    let cumulativeSpecificCapacityMahPerG: number | null = null;
    if (positiveFinite(activeMassG)) {
      const startRowId = pulseRows[0]?.rowId;
      const startThroughputAh = startRowId !== undefined ? throughputByRowId.get(startRowId) ?? null : null;
      if (startThroughputAh !== null) {
        cumulativeSpecificCapacityMahPerG = ((startThroughputAh + 0.5 * pulseAbsAh) * 1000) / activeMassG;
      } else if (finite(result.cumulativeNetCapacityAh)) {
        cumulativeSpecificCapacityMahPerG =
          ((Math.abs(result.cumulativeNetCapacityAh) + 0.5 * pulseAbsAh) * 1000) / activeMassG;
      }
    }

    const irDropMv = finite(result.irDropV) ? result.irDropV * 1000 : null;
    const polarizationOverpotentialMv = finite(result.polarizationOverpotentialV)
      ? result.polarizationOverpotentialV * 1000
      : null;
    const apparentPulseResistanceOhm = finite(result.apparentPulseResistanceOhm)
      ? result.apparentPulseResistanceOhm
      : null;
    const restRecoveryFraction =
      finite(result.deltaEsV) && finite(result.deltaEtV) && result.deltaEtV !== 0
        ? Math.abs(result.deltaEsV) / Math.abs(result.deltaEtV)
        : null;
    const twoPhasePlateauSuspected = result.twoPhasePlateauSuspected === true;
    const sphericalFoBoundaryExceeded = result.sphericalFoBoundaryExceeded === true;

    if (cfxPulse !== null) {
      // Exact CFx preservation branch
      const displayEligible =
        cfxPulse.displayComparisonEligibility === 'included' &&
        isResultNumericallyComputableForDisplay(result);
      const overpotentialEligible = isPulseOverpotentialEligible(
        cfxPulse.protocolStatus,
        polarizationOverpotentialMv,
        apparentPulseResistanceOhm,
      );
      const profile: UniversalGittPulseProfileV1 = {
        pulseId: result.pulseId,
        sourceOrder: cfxPulse.sourceOrder,
        polarity,
        halfCycleIndex,
        branchId,
        protocolStatus: cfxPulse.protocolStatus,
        termination: cfxEvent?.termination ?? 'program_evidence_unavailable',
        postRestState: cfxEvent?.postRestState ?? 'post_rest_absent',
        primaryComparisonEligibility: cfxPulse.primaryComparisonEligibility,
        displayComparisonEligibility: cfxPulse.displayComparisonEligibility,
        displayEligible,
        displayEligibleExcludingTwoPhase: displayEligible && !twoPhasePlateauSuspected,
        ...(diffusionGeometryMode === 'spherical_particle'
          ? {
              sphericalFoBoundaryExceeded,
              displayEligibleExcludingSphericalFo: displayEligible && !sphericalFoBoundaryExceeded,
            }
          : {}),
        overpotentialEligible,
        dAppCm2PerS:
          result.calculationState === 'computed' && positiveFinite(result.metricValueCm2PerS)
            ? result.metricValueCm2PerS
            : null,
        medianVoltageV: result.medianVoltageV ?? cfxPulse.medianVoltageV,
        voltageCoordinateSource:
          (result.medianVoltageV ?? cfxPulse.medianVoltageV) !== null ? 'capacity_midpoint' : null,
        equilibriumVoltageV: result.postRestEndPotentialV ?? null,
        preRestEndPotentialV: result.preRestEndPotentialV ?? null,
        pulseEndVoltageV: result.pulseEndVoltageV ?? cfxPulse.polarization.pulseEndVoltageV,
        deltaEsV: result.deltaEsV ?? null,
        deltaEtV: result.deltaEtV ?? null,
        pulseDurationS,
        postRestDurationS: cfxEvent?.actualPostRestDurationS ?? cfxPulse.polarization.postRestDurationS,
        twoPhasePlateauSuspected,
        irDropMv,
        polarizationOverpotentialMv,
        apparentPulseResistanceOhm,
        restRecoveryFraction,
        rSquared: result.fitDiagnostics.rSquared,
        cumulativeSpecificCapacityMahPerG,
        halfCycleSpecificCapacityMahPerG: null, // filled below per branch
        socPct: finite(result.socPrePulsePct) ? result.socPrePulsePct : null,
        halfCycleProgressPct: null, // filled below per branch
        pulseTimeMinutes,
        warningCodes: cfxPulse.modelWarnings.map((w) => w.code),
        warnings: cfxPulse.modelWarnings.map((w) => w.message),
      };
      intermediates.push({
        profile,
        pulseAbsAh,
        pulseDurationSpan:
          pulseDurationS !== null && Number.isFinite(pulseDurationS) && pulseDurationS > 0
            ? pulseDurationS
            : 0,
      });
      continue;
    }

    // Non-CFx universal GITT branch (NO 1.5 V floor, NO fixed 1200 s cutoff)
    const pulseProgramStep = findProgramStep(pulseGroup, dataset.metadata.programSteps);
    const restProgramStep =
      postRestGroup?.rows[0]?.canonicalStepType === 'rest'
        ? findProgramStep(postRestGroup, dataset.metadata.programSteps)
        : null;
    const stepKey = pulseGroup?.rows[0]?.vendorStepId ?? '__all__';

    const plannedPulseDurationS = positiveFinite(pulseProgramStep?.durationMs)
      ? pulseProgramStep.durationMs / 1000
      : (() => {
          const candidates = pulseDurationsByStepKey.get(stepKey) ?? allPulseDurations;
          return candidates.length >= 2 ? median(candidates) : null;
        })();
    const plannedPostRestDurationS = positiveFinite(restProgramStep?.durationMs)
      ? restProgramStep.durationMs / 1000
      : (() => {
          const candidates = restDurationsByStepKey.get(stepKey) ?? allRestDurations;
          return candidates.length >= 2 ? median(candidates) : null;
        })();

    const pulseRecordIntervalS = positiveFinite(pulseProgramStep?.recordIntervalMs)
      ? pulseProgramStep.recordIntervalMs / 1000
      : 0;
    const restRecordIntervalS = positiveFinite(restProgramStep?.recordIntervalMs)
      ? restProgramStep.recordIntervalMs / 1000
      : 0;
    const pulseTolS = Math.max(1, pulseRecordIntervalS);
    const restTolS = Math.max(1, restRecordIntervalS);

    const pulseEndVoltageV =
      finite(result.pulseEndVoltageV)
        ? result.pulseEndVoltageV
        : pulseRows.length > 0 && finite(pulseRows[pulseRows.length - 1].voltageV)
          ? pulseRows[pulseRows.length - 1].voltageV
          : null;
    const stopVoltageV = pulseProgramStep?.stopVoltageV ?? null;

    let termination: UniversalGittTerminationV1;
    if (!positiveFinite(pulseDurationS) || pulseRows.length < 2) {
      termination = 'unknown_early_termination';
    } else if (plannedPulseDurationS !== null) {
      if (pulseDurationS >= plannedPulseDurationS - pulseTolS) {
        termination = 'time_limit_reached';
      } else if (
        finite(stopVoltageV) &&
        finite(pulseEndVoltageV) &&
        (polarity === 'charge'
          ? pulseEndVoltageV >= stopVoltageV - 0.01
          : pulseEndVoltageV <= stopVoltageV + 0.01)
      ) {
        termination = 'stop_voltage_terminated';
      } else {
        termination = 'unknown_early_termination';
      }
    } else {
      termination = 'time_limit_reached';
    }

    const actualPostRestDurationS =
      postRestGroup?.rows[0]?.canonicalStepType === 'rest'
        ? stepDurationSeconds(postRestGroup.rows)
        : null;
    const isLastPulse = i === orderedResults.length - 1 || stepIdx + 1 >= groups.length - 1;
    let postRestState: UniversalGittPostRestStateV1;
    if (
      postRestGroup?.rows[0]?.canonicalStepType !== 'rest' ||
      postRestGroup.rows.length < 2 ||
      !positiveFinite(actualPostRestDurationS) ||
      result.postRestDiagnostics.calculationState !== 'computed'
    ) {
      postRestState = 'post_rest_absent';
    } else if (
      plannedPostRestDurationS !== null &&
      actualPostRestDurationS < plannedPostRestDurationS - restTolS
    ) {
      postRestState = isLastPulse ? 'file_end_truncated' : 'ended_before_standard_rest';
    } else {
      postRestState = 'completed_rest';
    }

    const protocolStatus: UniversalGittProtocolStatusV1 =
      termination === 'stop_voltage_terminated'
        ? 'excluded_cutoff_early'
        : termination === 'unknown_early_termination'
          ? 'incomplete_pulse'
          : postRestState !== 'completed_rest'
            ? 'insufficient_rest'
            : 'compatible';

    const computable = isResultNumericallyComputableForDisplay(result);
    const displayEligible = protocolStatus === 'compatible' && computable;
    const overpotentialEligible = isPulseOverpotentialEligible(
      protocolStatus,
      polarizationOverpotentialMv,
      apparentPulseResistanceOhm,
    );
    const displayComparisonEligibility: CfxLiteratureDisplayComparisonEligibilityV1 =
      termination === 'stop_voltage_terminated'
        ? 'excluded_protocol_cutoff'
        : protocolStatus !== 'compatible'
          ? 'excluded_protocol_event'
          : !computable
            ? 'excluded_not_computable'
            : 'included';
    const primaryComparisonEligibility: PrimaryComparisonEligibilityV1 =
      !displayEligible || result.primaryEndpointQcStatus === 'rejected'
        ? 'excluded'
        : result.primaryComparisonEligibility;

    const warningCodes: string[] = [];
    const warnings: string[] = [];
    if (termination === 'stop_voltage_terminated') {
      warningCodes.push('pulse_voltage_cutoff_early');
      warnings.push('脉冲触发截至电压提前结束，已从主扩散序列剔除。');
    } else if (termination === 'unknown_early_termination') {
      warningCodes.push('incomplete_pulse_without_cutoff');
      warnings.push('脉冲时长不完整且未命中程序截至电压，已从主序列剔除。');
    }
    if (postRestState === 'post_rest_absent') {
      warningCodes.push('post_rest_absent');
      warnings.push('缺少有效后静置弛豫段，无法建立稳态电位参考，已从主序列剔除。');
    } else if (postRestState === 'file_end_truncated' || postRestState === 'ended_before_standard_rest') {
      warningCodes.push('post_rest_truncated');
      warnings.push('后静置弛豫时长未达到程序设定，已从主序列剔除。');
    }
    if (twoPhasePlateauSuspected) {
      warningCodes.push('two_phase_plateau_suspected');
      warnings.push('稳态电位变化 ΔEs 极小，疑似处于两相共存平台区；请结合极化过电位与内阻解读。');
    }
    if (sphericalFoBoundaryExceeded) {
      warningCodes.push('spherical_short_time_fo_exceeded');
      warnings.push('球形颗粒自洽傅里叶数 Fo > 0.05，已超出短时半无限近似边界；中位数汇总已默认剔除，主图保留预警并可一键隐藏。');
    }

    const coulombMidVoltageV =
      finite(result.medianVoltageV) ? null : calculateCoulombMidpointVoltageV(pulseRows);
    const resolvedMedianVoltageV =
      finite(result.medianVoltageV)
        ? result.medianVoltageV
        : coulombMidVoltageV !== null
          ? coulombMidVoltageV
          : finite(result.postRestEndPotentialV)
            ? result.postRestEndPotentialV
            : null;
    const voltageCoordinateSource: UniversalGittPulseProfileV1['voltageCoordinateSource'] =
      finite(result.medianVoltageV)
        ? 'capacity_midpoint'
        : coulombMidVoltageV !== null
          ? 'coulomb_integrated_midpoint'
          : finite(result.postRestEndPotentialV)
            ? 'equilibrium_ocv'
            : null;

    const profile: UniversalGittPulseProfileV1 = {
      pulseId: result.pulseId,
      sourceOrder: i + 1,
      polarity,
      halfCycleIndex,
      branchId,
      protocolStatus,
      termination,
      postRestState,
      primaryComparisonEligibility,
      displayComparisonEligibility,
      displayEligible,
      displayEligibleExcludingTwoPhase: displayEligible && !twoPhasePlateauSuspected,
      ...(diffusionGeometryMode === 'spherical_particle'
        ? {
            sphericalFoBoundaryExceeded,
            displayEligibleExcludingSphericalFo: displayEligible && !sphericalFoBoundaryExceeded,
          }
        : {}),
      overpotentialEligible,
      dAppCm2PerS:
        result.calculationState === 'computed' && positiveFinite(result.metricValueCm2PerS)
          ? result.metricValueCm2PerS
          : null,
      medianVoltageV: resolvedMedianVoltageV,
      voltageCoordinateSource,
      equilibriumVoltageV: result.postRestEndPotentialV ?? null,
      preRestEndPotentialV: result.preRestEndPotentialV ?? null,
      pulseEndVoltageV,
      deltaEsV: result.deltaEsV ?? null,
      deltaEtV: result.deltaEtV ?? null,
      pulseDurationS,
      postRestDurationS: actualPostRestDurationS,
      twoPhasePlateauSuspected,
      irDropMv,
      polarizationOverpotentialMv,
      apparentPulseResistanceOhm,
      restRecoveryFraction,
      rSquared: result.fitDiagnostics.rSquared,
      cumulativeSpecificCapacityMahPerG,
      halfCycleSpecificCapacityMahPerG: null,
      socPct: finite(result.socPrePulsePct) ? result.socPrePulsePct : null,
      halfCycleProgressPct: null,
      pulseTimeMinutes,
      warningCodes,
      warnings,
    };

    intermediates.push({
      profile,
      pulseAbsAh,
      pulseDurationSpan:
        pulseDurationS !== null && Number.isFinite(pulseDurationS) && pulseDurationS > 0
          ? pulseDurationS
          : 0,
    });
  }

  // Group into contiguous half-cycle branches and compute halfCycleSpecificCapacityMahPerG & halfCycleProgressPct.
  const branchBuckets = new Map<number, IntermediatePulse[]>();
  for (const item of intermediates) {
    const arr = branchBuckets.get(item.profile.halfCycleIndex) ?? [];
    arr.push(item);
    branchBuckets.set(item.profile.halfCycleIndex, arr);
  }

  const branches: UniversalGittBranchSummaryV1[] = [];
  for (const [hcIndex, items] of [...branchBuckets.entries()].sort((a, b) => a[0] - b[0])) {
    const first = items[0].profile;
    const totalAbsAh = items.reduce((sum, item) => sum + item.pulseAbsAh, 0);
    const totalDurationSpan = items.reduce((sum, item) => sum + item.pulseDurationSpan, 0);
    let runningAbsAh = 0;
    let runningDurationSpan = 0;

    for (const item of items) {
      const midAh = runningAbsAh + 0.5 * item.pulseAbsAh;
      const midDuration = runningDurationSpan + 0.5 * item.pulseDurationSpan;
      item.profile.halfCycleSpecificCapacityMahPerG = positiveFinite(activeMassG)
        ? (midAh * 1000) / activeMassG
        : null;
      item.profile.halfCycleProgressPct =
        totalAbsAh > 0
          ? (midAh / totalAbsAh) * 100
          : totalDurationSpan > 0
            ? (midDuration / totalDurationSpan) * 100
            : null;
      runningAbsAh += item.pulseAbsAh;
      runningDurationSpan += item.pulseDurationSpan;
    }

    // Decision 1A: median summaries exclude spherical Fo-exceeded points by default.
    const branchDValues = items
      .filter(
        (item) =>
          item.profile.displayEligible &&
          item.profile.sphericalFoBoundaryExceeded !== true &&
          positiveFinite(item.profile.dAppCm2PerS),
      )
      .map((item) => item.profile.dAppCm2PerS as number);
    const branchVoltages = items
      .flatMap((item) => [item.profile.equilibriumVoltageV, item.profile.medianVoltageV])
      .filter((v): v is number => finite(v));
    const branchSphericalFoExceededCount = items.filter(
      (item) => item.profile.sphericalFoBoundaryExceeded === true,
    ).length;

    branches.push({
      branchId: first.branchId,
      halfCycleIndex: hcIndex,
      polarity: first.polarity,
      pulseCount: items.length,
      displayEligibleCount: items.filter((item) => item.profile.displayEligible).length,
      displayEligibleExcludingTwoPhaseCount: items.filter(
        (item) => item.profile.displayEligibleExcludingTwoPhase,
      ).length,
      ...(diffusionGeometryMode === 'spherical_particle'
        ? {
            sphericalFoExceededCount: branchSphericalFoExceededCount,
            displayEligibleExcludingSphericalFoCount: items.filter(
              (item) => item.profile.displayEligible && item.profile.sphericalFoBoundaryExceeded !== true,
            ).length,
          }
        : {}),
      twoPhaseSuspectedCount: items.filter((item) => item.profile.twoPhasePlateauSuspected).length,
      earlyCutoffCount: items.filter(
        (item) => item.profile.termination === 'stop_voltage_terminated',
      ).length,
      capacitySpanMahPerG: positiveFinite(activeMassG) ? (totalAbsAh * 1000) / activeMassG : null,
      medianDAppCm2PerS: median(branchDValues),
      voltageRangeV:
        branchVoltages.length > 0
          ? [Math.min(...branchVoltages), Math.max(...branchVoltages)]
          : null,
    });
  }

  const pulses = intermediates.map((item) => item.profile);
  const eligiblePulses = pulses.filter((pulse) => pulse.displayEligible);
  const dValues = eligiblePulses
    .filter((pulse) => pulse.sphericalFoBoundaryExceeded !== true)
    .map((pulse) => pulse.dAppCm2PerS)
    .filter((value): value is number => positiveFinite(value));
  const polValues = eligiblePulses
    .map((pulse) => pulse.polarizationOverpotentialMv)
    .filter((value): value is number => finite(value));
  const irValues = eligiblePulses
    .map((pulse) => pulse.irDropMv)
    .filter((value): value is number => finite(value));
  const rPulseValues = eligiblePulses
    .map((pulse) => pulse.apparentPulseResistanceOhm)
    .filter((value): value is number => finite(value));
  const totalAbsFileAh = intermediates.reduce((sum, item) => sum + item.pulseAbsAh, 0);

  const advisories: string[] = [];
  const twoPhaseSuspectedCount = pulses.filter((pulse) => pulse.twoPhasePlateauSuspected).length;
  const sphericalFoExceededCount = pulses.filter(
    (pulse) => pulse.sphericalFoBoundaryExceeded === true,
  ).length;
  if (twoPhaseSuspectedCount > 0) {
    advisories.push(
      `检测到 ${twoPhaseSuspectedCount} 个脉冲疑似处于两相共存平台区（ΔEs 极小），建议结合极化过电位、表观内阻或切换“隐藏两相平台点”进行对照分析。`,
    );
  }
  if (sphericalFoExceededCount > 0) {
    advisories.push(
      `检测到 ${sphericalFoExceededCount} 个球形颗粒脉冲的自洽傅里叶数 Fo > 0.05（超出短时半无限近似边界），中位数汇总已默认剔除，主图以预警态保留并可一键过滤。`,
    );
  }
  if (diffusionGeometryMode === 'spherical_particle' && !positiveFinite(activeMassG)) {
    advisories.push('当前球形颗粒模式未提供活性物质质量，已跳过 Qref 与比容量坐标换算。');
  }
  if (material.materialFamily === 'cfx_conversion') {
    advisories.push('CFₓ 转化体系结果仅作为固定 1200 s + 4 h 静置协议下的表观比较指标。');
  }
  if (material.materialFamily === 'multivalent_insertion') {
    advisories.push('水系多价体系存在质子/多价离子共嵌及界面副反应，当前输出仅作表观输运指标，不等同单物种体相扩散系数。');
  }

  const firstResult = gittResults[0];
  const resolvedProfile = resolveMaterialProfile(material.materialPresetId);

  return {
    schema: 'universal-gitt-sequence-profile-v1',
    profileVersion: '1.0.0',
    isCfxComparative,
    ...(resolvedProfile ? { materialProfileId: resolvedProfile.profileId } : {}),
    materialPresetId: material.materialPresetId,
    materialFamily: material.materialFamily,
    materialDisplayName: material.displayName,
    ...(firstResult
      ? {
          metricKind: firstResult.metricKind,
          modelApplicability: firstResult.modelApplicability,
          interpretationScope: firstResult.interpretationScope,
        }
      : {}),
    mobileIon,
    diffusivitySymbolPlain: formatDiffusivitySymbolForMaterial(material, 'plain'),
    diffusivitySymbolUi: formatDiffusivitySymbolForMaterial(material, 'ui'),
    diffusivitySymbolOrigin: formatDiffusivitySymbolForMaterial(material, 'origin'),
    electrodeRole:
      material.electrodeRole ?? (material.materialFamily === 'cfx_conversion' ? 'cathode' : 'unspecified'),
    cellConfiguration,
    diffusionGeometryMode,
    coatedSides,
    particleRadiusUm,
    activeMassG: positiveFinite(activeMassG) ? activeMassG : null,
    qrefAh,
    twoPhaseDominant: material.twoPhaseDominant === true,
    branches,
    pulses,
    summary: {
      totalPulseCount: pulses.length,
      displayEligibleCount: eligiblePulses.length,
      displayEligibleExcludingTwoPhaseCount: pulses.filter(
        (pulse) => pulse.displayEligibleExcludingTwoPhase,
      ).length,
      ...(diffusionGeometryMode === 'spherical_particle'
        ? {
            sphericalFoExceededCount,
            displayEligibleExcludingSphericalFoCount: pulses.filter(
              (pulse) => pulse.displayEligible && pulse.sphericalFoBoundaryExceeded !== true,
            ).length,
          }
        : {}),
      twoPhaseSuspectedCount,
      stopVoltageTerminatedCount: pulses.filter(
        (pulse) => pulse.termination === 'stop_voltage_terminated',
      ).length,
      postRestAbsentOrTruncatedCount: pulses.filter(
        (pulse) =>
          pulse.postRestState === 'post_rest_absent' ||
          pulse.postRestState === 'file_end_truncated' ||
          pulse.postRestState === 'ended_before_standard_rest',
      ).length,
      branchCount: branches.length,
      chargePulseCount: pulses.filter((pulse) => pulse.polarity === 'charge').length,
      dischargePulseCount: pulses.filter((pulse) => pulse.polarity === 'discharge').length,
      medianDAppCm2PerS: median(dValues),
      medianPolarizationOverpotentialMv: median(polValues),
      medianIrDropMv: median(irValues),
      medianApparentPulseResistanceOhm: median(rPulseValues),
      cumulativeSpecificCapacitySpanMahPerG: positiveFinite(activeMassG)
        ? (totalAbsFileAh * 1000) / activeMassG
        : null,
    },
    advisories,
  };
}
