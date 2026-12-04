import type { CanonicalRowV1, DcrEventInputV1, GittPulseInputV1, MaterialPresetV1 } from '../../science/contracts';
import { DCR_QC_POLICY_V1 } from '../../science/dcr/policy';
import { resolveEffectiveGittQcPolicyId } from '../../science/gitt/policy';
import { appendItems, arrayMax, arrayMin } from '../../science/math/statistics';
import type { NewareCanonicalDataset } from '../contracts';
import {
  deriveAdapterMeasurementResolution,
  resolveStepScopedLandCexCurrentEvidence,
} from '../resolution';
import {
  assessNewareIndependentQualification,
  type NewareIndependentQualification,
} from './qualification';

export type DcrProtocolKindV1 =
  | 'two_current_differential'
  | 'single_pulse'
  | 'hppc_bidirectional';

export type NewareProfileClassificationOptions = {
  protocolOverride?: 'auto' | 'gitt' | 'dcr' | 'hppc';
};

export type NewareProfileClassification = NewareIndependentQualification & {
  vendorProfileId:
    | 'neware-bts8-dcr-30s-v1'
    | 'neware-bts8-dcr-two-current-terminal-v1'
    | 'neware-bts8-gitt-1200s-v1'
    | 'neware-bts8-gitt-adaptive-v1'
    | 'land-cex-dcr-v1'
    | 'land-cex-gitt-v1'
    | 'pulse-dcr-single-v1'
    | 'pulse-dcr-hppc-v1'
    | 'neware-unapproved';
  approvalState: 'provisional';
  analysisKind: 'dcr' | 'gitt' | 'unknown';
  dcrProtocolKind?: DcrProtocolKindV1 | null;
};

/**
 * Dataset-specific science facts resolved by the product recipe.  This stays
 * deliberately small: the adapter must never infer a replacement mass after
 * the user/recipe has selected one.
 */
export type NewareGittPulseBuildOptionsV1 = {
  activeMassGOverride?: number | null;
  activeMassSourceId?: string | null;
};

const SHORT_PULSE_MAX_DURATION_S = 120;
const HPPC_INTER_PULSE_REST_MAX_S = 600;
const DURATION_EPSILON_S = 1e-6;

function groupByStep(rows: CanonicalRowV1[]): CanonicalRowV1[][] {
  const groups: CanonicalRowV1[][] = [];
  let current: CanonicalRowV1[] = [];
  let currentId: string | null = null;
  for (const row of rows) {
    if (currentId !== row.analysisStepId) {
      if (current.length > 0) groups.push(current);
      current = [];
      currentId = row.analysisStepId;
    }
    current.push(row);
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function stepDurationSeconds(rows: readonly CanonicalRowV1[]): number | null {
  if (rows.length < 2) return null;
  const dt = rows[rows.length - 1].elapsedTimeS - rows[0].elapsedTimeS;
  return Number.isFinite(dt) && dt > 0 ? dt : null;
}

function effectiveStepSpanSeconds(steps: CanonicalRowV1[][], index: number): number | null {
  const step = steps[index];
  const dt = stepDurationSeconds(step);
  if (dt !== null) return dt;
  if (step.length === 1 && index + 1 < steps.length) {
    const nextSpan = steps[index + 1][0].elapsedTimeS - step[0].elapsedTimeS;
    if (Number.isFinite(nextSpan) && nextSpan >= 0) return nextSpan;
  }
  return null;
}

function isShortPulseDuration(spanS: number | null): boolean {
  return spanS !== null && spanS <= SHORT_PULSE_MAX_DURATION_S + DURATION_EPSILON_S;
}

function fileBaseName(dataset: NewareCanonicalDataset): string {
  const sourceFileId = dataset.rows[0]?.sourceFileId ?? '';
  return sourceFileId.split(/[\\/]/).pop() ?? sourceFileId;
}

function hasDatasetHint(dataset: NewareCanonicalDataset, pattern: RegExp): boolean {
  return pattern.test(dataset.metadata.remark ?? '') || pattern.test(fileBaseName(dataset));
}

const HPPC_HINT_PATTERN = /(?:^|[^a-z])hppc(?:[^a-z]|$)/i;
const DCIR_HINT_PATTERN = /(?:^|[^a-z])(?:dcir|dcr)(?:[^a-z]|$)/i;
const GITT_HINT_PATTERN = /(?:^|[^a-z])gitt(?:[^a-z]|$)/i;

type TwoCurrentPairingOptions = {
  minCurrentRatio?: number;
  allowLongInterveningRest?: boolean;
};

function isExplicitDcrContext(
  dataset: NewareCanonicalDataset,
  options: NewareProfileClassificationOptions = {},
): boolean {
  return (
    dataset.metadata.remark === 'DCR' ||
    hasDatasetHint(dataset, DCIR_HINT_PATTERN) ||
    options.protocolOverride === 'dcr'
  );
}

function newareTwoCurrentDcrPairs(
  steps: CanonicalRowV1[][],
  options: TwoCurrentPairingOptions = {},
): Array<{
  smallStepIndex: number;
  largeStepIndex: number;
  smallDischargeRows: CanonicalRowV1[];
  largeDischargeRows: CanonicalRowV1[];
  restRows: CanonicalRowV1[];
}> {
  const minCurrentRatio = options.minCurrentRatio ?? 1.2;
  const allowLongInterveningRest = options.allowLongInterveningRest ?? false;
  const pairs: Array<{
    smallStepIndex: number;
    largeStepIndex: number;
    smallDischargeRows: CanonicalRowV1[];
    largeDischargeRows: CanonicalRowV1[];
    restRows: CanonicalRowV1[];
  }> = [];
  for (let index = 0; index < steps.length; index += 1) {
    const smallDischargeRows = steps[index];
    if (smallDischargeRows[0]?.canonicalStepType !== 'discharge') continue;
    let largeIndex = index + 1;
    const restRows: CanonicalRowV1[] = [];
    while (largeIndex < steps.length && steps[largeIndex][0]?.canonicalStepType === 'rest') {
      appendItems(restRows, steps[largeIndex]);
      largeIndex += 1;
    }
    const largeDischargeRows = steps[largeIndex];
    if (largeDischargeRows?.[0]?.canonicalStepType !== 'discharge') continue;
    if (restRows.length > 0 && !allowLongInterveningRest) {
      const smallDurationS = stepDurationSeconds(smallDischargeRows) ?? 0;
      const restInternalSpanS = stepDurationSeconds(restRows) ?? 0;
      const gapBetweenStagesS =
        largeDischargeRows[0].elapsedTimeS - smallDischargeRows[smallDischargeRows.length - 1].elapsedTimeS;
      const restGapS = Math.max(
        restInternalSpanS,
        Number.isFinite(gapBetweenStagesS) && gapBetweenStagesS >= 0 ? gapBetweenStagesS : 0,
      );
      if (restGapS >= Math.max(30, 0.9 * smallDurationS)) {
        continue;
      }
    }
    const smallCurrentA = median(smallDischargeRows.map((row) => row.currentA));
    const largeCurrentA = median(largeDischargeRows.map((row) => row.currentA));
    if (
      Number.isFinite(smallCurrentA) &&
      Number.isFinite(largeCurrentA) &&
      Math.abs(smallCurrentA) > 0 &&
      Math.abs(largeCurrentA) / Math.abs(smallCurrentA) + 1e-9 >= minCurrentRatio
    ) {
      pairs.push({
        smallStepIndex: index,
        largeStepIndex: largeIndex,
        smallDischargeRows,
        largeDischargeRows,
        restRows,
      });
      index = largeIndex;
    }
  }
  return pairs;
}

type RestPulseCandidate = {
  stepIdx: number;
  preRestRows: CanonicalRowV1[];
  pulseRows: CanonicalRowV1[];
  durationS: number | null;
  polarity: 'discharge' | 'charge';
};

function collectRestPulseCandidates(steps: CanonicalRowV1[][]): RestPulseCandidate[] {
  const candidates: RestPulseCandidate[] = [];
  for (let i = 1; i < steps.length; i += 1) {
    const step = steps[i];
    const stepType = step[0]?.canonicalStepType;
    if (stepType !== 'discharge' && stepType !== 'charge') continue;
    if (steps[i - 1][0]?.canonicalStepType !== 'rest') continue;

    let firstRestIdx = i - 1;
    while (firstRestIdx > 0 && steps[firstRestIdx - 1][0]?.canonicalStepType === 'rest') {
      firstRestIdx -= 1;
    }
    const preRestRows: CanonicalRowV1[] = [];
    for (let k = firstRestIdx; k < i; k += 1) {
      appendItems(preRestRows, steps[k]);
    }
    candidates.push({
      stepIdx: i,
      preRestRows,
      pulseRows: step,
      durationS: effectiveStepSpanSeconds(steps, i),
      polarity: stepType,
    });
  }
  return candidates;
}

function contiguousRestSpanSeconds(
  steps: CanonicalRowV1[][],
  startStepIdx: number,
  endStepIdxExclusive: number,
): { allRest: boolean; durationS: number | null } {
  if (startStepIdx >= endStepIdxExclusive) return { allRest: false, durationS: null };
  const restRows: CanonicalRowV1[] = [];
  for (let idx = startStepIdx; idx < endStepIdxExclusive; idx += 1) {
    if (steps[idx][0]?.canonicalStepType !== 'rest') {
      return { allRest: false, durationS: null };
    }
    appendItems(restRows, steps[idx]);
  }
  const internalSpan = stepDurationSeconds(restRows);
  const prevEnd =
    startStepIdx > 0
      ? steps[startStepIdx - 1].at(-1)?.elapsedTimeS ?? restRows[0]?.elapsedTimeS
      : restRows[0]?.elapsedTimeS;
  const nextStart =
    endStepIdxExclusive < steps.length
      ? steps[endStepIdxExclusive][0]?.elapsedTimeS ?? restRows.at(-1)?.elapsedTimeS
      : restRows.at(-1)?.elapsedTimeS;
  const boundarySpan =
    prevEnd !== undefined &&
    nextStart !== undefined &&
    Number.isFinite(prevEnd) &&
    Number.isFinite(nextStart) &&
    nextStart >= prevEnd
      ? nextStart - prevEnd
      : null;

  const durationS =
    internalSpan === null && boundarySpan === null
      ? null
      : Math.max(internalSpan ?? 0, boundarySpan ?? 0);
  return { allRest: true, durationS };
}

function hasBidirectionalHppcSequence(steps: CanonicalRowV1[][]): boolean {
  const candidates = collectRestPulseCandidates(steps);
  for (let i = 0; i < candidates.length - 1; i += 1) {
    const first = candidates[i];
    const second = candidates[i + 1];
    if (first.polarity === second.polarity) continue;
    if (!isShortPulseDuration(first.durationS) || !isShortPulseDuration(second.durationS)) continue;
    const midRest = contiguousRestSpanSeconds(steps, first.stepIdx + 1, second.stepIdx);
    if (!midRest.allRest) continue;
    if (midRest.durationS !== null && midRest.durationS > HPPC_INTER_PULSE_REST_MAX_S + DURATION_EPSILON_S) {
      continue;
    }
    return true;
  }
  return false;
}

function hasLongConditioningBetweenRests(
  steps: CanonicalRowV1[][],
  shortPulseRefS: number,
): boolean {
  const thresholdS = Math.max(SHORT_PULSE_MAX_DURATION_S, 3 * shortPulseRefS);
  let i = 0;
  while (i < steps.length) {
    const stepType = steps[i][0]?.canonicalStepType;
    if (stepType !== 'discharge' && stepType !== 'charge') {
      i += 1;
      continue;
    }
    const precededByRest = i > 0 && steps[i - 1][0]?.canonicalStepType === 'rest';
    let end = i + 1;
    while (
      end < steps.length &&
      (steps[end][0]?.canonicalStepType === 'discharge' || steps[end][0]?.canonicalStepType === 'charge')
    ) {
      end += 1;
    }
    const followedByRest = end < steps.length && steps[end][0]?.canonicalStepType === 'rest';
    if (precededByRest && followedByRest) {
      const startTime = steps[i][0].elapsedTimeS;
      const lastSegment = steps[end - 1];
      const endTime = lastSegment[lastSegment.length - 1].elapsedTimeS;
      const span = endTime - startTime;
      if (Number.isFinite(span) && span > thresholdS + DURATION_EPSILON_S) {
        return true;
      }
    }
    i = end;
  }
  return false;
}

function hasUnrelaxedLongCcStepInRows(steps: CanonicalRowV1[][]): boolean {
  const candidates = collectRestPulseCandidates(steps);
  const shortDurations = candidates
    .map((candidate) => candidate.durationS)
    .filter(
      (dt): dt is number =>
        dt !== null && dt > 0 && dt <= SHORT_PULSE_MAX_DURATION_S + DURATION_EPSILON_S,
    );
  if (shortDurations.length === 0) return false;
  const shortRefS = median(shortDurations);
  const longThresholdS = Math.max(SHORT_PULSE_MAX_DURATION_S, 3 * shortRefS);
  for (let i = 0; i < steps.length; i += 1) {
    const stepType = steps[i][0]?.canonicalStepType;
    if (stepType !== 'discharge' && stepType !== 'charge') continue;
    const durationS = stepDurationSeconds(steps[i]);
    if (durationS === null || durationS <= longThresholdS + DURATION_EPSILON_S) continue;
    const nextRows = steps[i + 1];
    const nextRestS =
      nextRows?.[0]?.canonicalStepType === 'rest' ? effectiveStepSpanSeconds(steps, i + 1) : 0;
    if (nextRestS === null || nextRestS < durationS * 0.9) {
      return true;
    }
  }
  return false;
}

function isExplicitGittOnlyHint(dataset: NewareCanonicalDataset): boolean {
  return (
    hasDatasetHint(dataset, GITT_HINT_PATTERN) &&
    !hasDatasetHint(dataset, HPPC_HINT_PATTERN) &&
    !hasDatasetHint(dataset, DCIR_HINT_PATTERN)
  );
}

function isSinglePulseDcirPattern(
  dataset: NewareCanonicalDataset,
  steps: CanonicalRowV1[][],
  twoCurrentPairsCount: number,
): boolean {
  const candidates = collectRestPulseCandidates(steps);
  const shortCandidates = candidates.filter((candidate) => isShortPulseDuration(candidate.durationS));
  if (shortCandidates.length === 0) return false;

  const shortDurations = shortCandidates
    .map((candidate) => candidate.durationS)
    .filter((dt): dt is number => dt !== null && dt > 0);
  const shortRefS = shortDurations.length > 0 ? median(shortDurations) : 10;

  if (hasLongConditioningBetweenRests(steps, shortRefS)) {
    return true;
  }
  if (shortCandidates.length === 1 && candidates.length === 1 && twoCurrentPairsCount === 0) {
    if (!hasDatasetHint(dataset, DCIR_HINT_PATTERN)) {
      const candidate = shortCandidates[0];
      const postRestRows = steps[candidate.stepIdx + 1];
      if (postRestRows?.[0]?.canonicalStepType === 'rest') {
        const postRestDt = effectiveStepSpanSeconds(steps, candidate.stepIdx + 1);
        const pulseDurationS = candidate.durationS ?? 10;
        if (postRestDt !== null && postRestDt >= Math.max(180, pulseDurationS * 5)) {
          return false;
        }
      }
    }
    return true;
  }
  if (hasDatasetHint(dataset, DCIR_HINT_PATTERN) && twoCurrentPairsCount === 0) {
    return true;
  }
  return false;
}

/**
 * Identify GITT CC pulse step IDs from Neware program definitions regardless of fixed
 * duration (e.g., 300 s, 600 s, 1200 s, 2400 s; discharge, charge, or bidirectional).
 */
function detectAdaptiveGittProgramStepIds(dataset: NewareCanonicalDataset): Set<string> {
  const program = dataset.metadata.programSteps;
  const matched = new Set<string>();
  const remarkIsGitt = hasDatasetHint(dataset, GITT_HINT_PATTERN);
  if (program.length < 2) return matched;

  const isCcStep = (s: (typeof program)[number]) =>
    (s.stepTypeCode === 1 || s.stepTypeCode === 2) &&
    s.durationMs !== null &&
    s.durationMs > 0;
  const isRestStep = (s: (typeof program)[number]) =>
    s.stepTypeCode === 4 &&
    s.durationMs !== null &&
    s.durationMs > 0;

  for (let i = 0; i < program.length - 1; i += 1) {
    const pulseStep = program[i];
    const restStep = program[i + 1];
    if (!isCcStep(pulseStep) || !isRestStep(restStep)) continue;
    if ((restStep.durationMs as number) < (pulseStep.durationMs as number)) continue;

    // Require either a covering loop step without multi-rate DCR step jumps, or explicit GITT remark
    const coveringLoop = program.find((candidate, candidateIdx) => {
      if (candidateIdx <= i || candidate.loop?.startStepId == null) return false;
      const startId = candidate.loop.startStepId;
      return startId <= pulseStep.stepId;
    });
    if (!coveringLoop && !remarkIsGitt) continue;

    if (coveringLoop?.loop?.startStepId != null) {
      const startIdx = program.findIndex((s) => s.stepId === coveringLoop.loop!.startStepId);
      const endIdx = program.indexOf(coveringLoop);
      const loopSteps = startIdx >= 0 && endIdx > startIdx ? program.slice(startIdx, endIdx) : [];
      const samePolarityCurrents = loopSteps
        .filter((s) => s.stepTypeCode === pulseStep.stepTypeCode && s.currentMa !== null && s.currentMa !== 0)
        .map((s) => Math.abs(s.currentMa as number));
      if (samePolarityCurrents.length >= 2) {
        const minI = arrayMin(samePolarityCurrents);
        const maxI = arrayMax(samePolarityCurrents);
        if (minI > 0 && maxI > minI * 1.25) {
          continue; // Multi-rate DCR loop, not GITT
        }
      }
      if (!remarkIsGitt) {
        const hasUnrelaxedLongCcStep = loopSteps.some((s, idx) => {
          if (s.stepTypeCode !== 1 && s.stepTypeCode !== 2) return false;
          if (s.durationMs == null || s.durationMs <= (pulseStep.durationMs as number) * 3) return false;
          const nextInLoop = loopSteps[idx + 1];
          const nextIsLongRest =
            nextInLoop?.stepTypeCode === 4 &&
            nextInLoop.durationMs != null &&
            nextInLoop.durationMs >= s.durationMs;
          return !nextIsLongRest;
        });
        if (hasUnrelaxedLongCcStep) {
          continue; // HPPC SOC-conditioning loop, not GITT
        }
      }
    }

    matched.add(String(pulseStep.stepId));
  }
  return matched;
}

/**
 * Fallback GITT detector when vendor programSteps are unavailable: looks for
 * Rest -> (Charge | Discharge) -> Rest triplets whose rest duration >= pulse duration
 * (>= 2 triplets, >= 1 long pulse > 120 s, or >= 1 triplet with explicit GITT hint).
 */
function detectAdaptiveGittRowAnalysisStepIds(dataset: NewareCanonicalDataset): Set<string> {
  const steps = groupByStep(dataset.rows);
  const matched = new Set<string>();
  const explicitGittHint = hasDatasetHint(dataset, GITT_HINT_PATTERN);
  let tripletCount = 0;
  let longPulseCount = 0;
  let longPostRestCount = 0;
  for (let i = 1; i < steps.length - 1; i += 1) {
    const pre = steps[i - 1];
    const pulse = steps[i];
    const post = steps[i + 1];
    if (
      pre[0]?.canonicalStepType !== 'rest' ||
      (pulse[0]?.canonicalStepType !== 'discharge' && pulse[0]?.canonicalStepType !== 'charge') ||
      post[0]?.canonicalStepType !== 'rest'
    ) {
      continue;
    }
    const pulseDt = stepDurationSeconds(pulse);
    const postDt = effectiveStepSpanSeconds(steps, i + 1);
    if (!explicitGittHint && pulseDt !== null && postDt !== null && postDt < pulseDt * 0.9) {
      continue;
    }
    tripletCount += 1;
    if (pulseDt !== null && pulseDt > SHORT_PULSE_MAX_DURATION_S + DURATION_EPSILON_S) {
      longPulseCount += 1;
    }
    if (pulseDt !== null && postDt !== null && postDt >= Math.max(180, pulseDt * 5)) {
      longPostRestCount += 1;
    }
    matched.add(pulse[0].analysisStepId);
  }
  if (tripletCount >= 2 || longPulseCount >= 1 || longPostRestCount >= 1 || (explicitGittHint && tripletCount >= 1)) {
    return matched;
  }
  return new Set<string>();
}

function classifyLandCexAuto(
  dataset: NewareCanonicalDataset,
  steps: CanonicalRowV1[][],
  independentQualification: NewareIndependentQualification,
): NewareProfileClassification | null {
  if (dataset.metadata.parserProfileId !== 'land-cex-binary-v1') return null;

  const explicitDcr = isExplicitDcrContext(dataset);
  const twoCurrentPairs = newareTwoCurrentDcrPairs(steps, {
    minCurrentRatio: explicitDcr ? 1.05 : 1.15,
    allowLongInterveningRest: explicitDcr,
  });
  if (dataset.metadata.remark === 'DCR') {
    const dcrProtocolKind: DcrProtocolKindV1 =
      twoCurrentPairs.length > 0
        ? 'two_current_differential'
        : hasBidirectionalHppcSequence(steps)
          ? 'hppc_bidirectional'
          : isSinglePulseDcirPattern(dataset, steps, 0)
            ? 'single_pulse'
            : 'two_current_differential';
    return {
      vendorProfileId: 'land-cex-dcr-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind,
      ...independentQualification,
    };
  }
  if (dataset.metadata.remark === 'GITT') {
    return {
      vendorProfileId: 'land-cex-gitt-v1',
      approvalState: 'provisional',
      analysisKind: 'gitt',
      dcrProtocolKind: null,
      ...independentQualification,
    };
  }
  const explicitGittOnlyHint = isExplicitGittOnlyHint(dataset);
  if (!explicitGittOnlyHint && hasBidirectionalHppcSequence(steps)) {
    return {
      vendorProfileId: 'land-cex-dcr-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'hppc_bidirectional',
      ...independentQualification,
    };
  }
  if (!explicitGittOnlyHint && isSinglePulseDcirPattern(dataset, steps, twoCurrentPairs.length)) {
    return {
      vendorProfileId: 'land-cex-dcr-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'single_pulse',
      ...independentQualification,
    };
  }
  if (twoCurrentPairs.length > 0) {
    return {
      vendorProfileId: 'land-cex-dcr-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'two_current_differential',
      ...independentQualification,
    };
  }
  const hasGittShape = steps.some(
    (step, index) =>
      step[0]?.canonicalStepType !== 'rest' &&
      steps[index - 1]?.[0]?.canonicalStepType === 'rest' &&
      steps[index + 1]?.[0]?.canonicalStepType === 'rest',
  );
  if (hasGittShape) {
    return {
      vendorProfileId: 'land-cex-gitt-v1',
      approvalState: 'provisional',
      analysisKind: 'gitt',
      dcrProtocolKind: null,
      ...independentQualification,
    };
  }
  return null;
}

export function classifyNewareProfile(
  dataset: NewareCanonicalDataset,
  options: NewareProfileClassificationOptions = {},
): NewareProfileClassification {
  const program = dataset.metadata.programSteps;
  const independentQualification = assessNewareIndependentQualification(dataset.sourceFileHash);
  const steps = groupByStep(dataset.rows);
  const override = options.protocolOverride ?? 'auto';

  // 1. Preserve explicit LAND CEX and Neware CFx 1200s matches in auto mode
  if (override === 'auto') {
    const landResult = classifyLandCexAuto(dataset, steps, independentQualification);
    if (landResult) return landResult;

    const gittPulse = program.find(
      (step) => step.stepId === 2 && step.stepTypeCode === 2 && step.durationMs === 1_200_000,
    );
    const gittRest = program.find(
      (step) => step.stepId === 3 && step.stepTypeCode === 4 && step.durationMs === 14_400_000,
    );
    if (gittPulse && gittRest) {
      return {
        vendorProfileId: 'neware-bts8-gitt-1200s-v1',
        approvalState: 'provisional',
        analysisKind: 'gitt',
        dcrProtocolKind: null,
        ...independentQualification,
      };
    }
  }

  // 2. User explicit protocol override
  if (override === 'hppc') {
    return {
      vendorProfileId: 'pulse-dcr-hppc-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'hppc_bidirectional',
      ...independentQualification,
    };
  }
  if (override === 'dcr') {
    const explicitDcr = isExplicitDcrContext(dataset, options);
    const twoCurrentPairs = newareTwoCurrentDcrPairs(steps, {
      minCurrentRatio: explicitDcr ? 1.05 : 1.2,
      allowLongInterveningRest: explicitDcr,
    });
    if (dataset.metadata.parserProfileId === 'land-cex-binary-v1') {
      return {
        vendorProfileId: 'land-cex-dcr-v1',
        approvalState: 'provisional',
        analysisKind: 'dcr',
        dcrProtocolKind: twoCurrentPairs.length > 0
          ? 'two_current_differential'
          : hasBidirectionalHppcSequence(steps)
            ? 'hppc_bidirectional'
            : 'single_pulse',
        ...independentQualification,
      };
    }
    if (twoCurrentPairs.length > 0) {
      return {
        vendorProfileId: 'neware-bts8-dcr-two-current-terminal-v1',
        approvalState: 'provisional',
        analysisKind: 'dcr',
        dcrProtocolKind: 'two_current_differential',
        ...independentQualification,
      };
    }
    if (hasBidirectionalHppcSequence(steps)) {
      return {
        vendorProfileId: 'pulse-dcr-hppc-v1',
        approvalState: 'provisional',
        analysisKind: 'dcr',
        dcrProtocolKind: 'hppc_bidirectional',
        ...independentQualification,
      };
    }
    return {
      vendorProfileId: 'pulse-dcr-single-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'single_pulse',
      ...independentQualification,
    };
  }
  if (override === 'gitt') {
    const gittPulse = program.find(
      (step) => step.stepId === 2 && step.stepTypeCode === 2 && step.durationMs === 1_200_000,
    );
    const gittRest = program.find(
      (step) => step.stepId === 3 && step.stepTypeCode === 4 && step.durationMs === 14_400_000,
    );
    return {
      vendorProfileId: dataset.metadata.parserProfileId === 'land-cex-binary-v1'
        ? 'land-cex-gitt-v1'
        : gittPulse && gittRest
          ? 'neware-bts8-gitt-1200s-v1'
          : 'neware-bts8-gitt-adaptive-v1',
      approvalState: 'provisional',
      analysisKind: 'gitt',
      dcrProtocolKind: null,
      ...independentQualification,
    };
  }

  const explicitGittOnlyHint = isExplicitGittOnlyHint(dataset);

  // 3. Explicit HPPC hint takes priority; otherwise check adaptive GITT programSteps before HPPC heuristic
  if (hasDatasetHint(dataset, HPPC_HINT_PATTERN)) {
    return {
      vendorProfileId: 'pulse-dcr-hppc-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'hppc_bidirectional',
      ...independentQualification,
    };
  }

  if (
    !hasDatasetHint(dataset, DCIR_HINT_PATTERN) &&
    !hasDatasetHint(dataset, HPPC_HINT_PATTERN) &&
    (hasDatasetHint(dataset, GITT_HINT_PATTERN) || !hasUnrelaxedLongCcStepInRows(steps)) &&
    detectAdaptiveGittProgramStepIds(dataset).size > 0
  ) {
    return {
      vendorProfileId: 'neware-bts8-gitt-adaptive-v1',
      approvalState: 'provisional',
      analysisKind: 'gitt',
      dcrProtocolKind: null,
      ...independentQualification,
    };
  }

  if (!explicitGittOnlyHint && hasBidirectionalHppcSequence(steps)) {
    return {
      vendorProfileId: 'pulse-dcr-hppc-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'hppc_bidirectional',
      ...independentQualification,
    };
  }

  const explicitDcr = isExplicitDcrContext(dataset, options);
  const twoCurrentPairs = newareTwoCurrentDcrPairs(steps, {
    minCurrentRatio: explicitDcr ? 1.05 : 1.2,
    allowLongInterveningRest: explicitDcr,
  });

  // 4. Single-pulse DCIR (short pulse <= 120s with CC conditioning, single short pulse, or dcir/dcr hint without two-current pairing)
  if (!explicitGittOnlyHint && isSinglePulseDcirPattern(dataset, steps, twoCurrentPairs.length)) {
    return {
      vendorProfileId: 'pulse-dcr-single-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'single_pulse',
      ...independentQualification,
    };
  }

  // 5. Two-current differential DCR
  if (twoCurrentPairs.length > 0) {
    return {
      vendorProfileId: 'neware-bts8-dcr-two-current-terminal-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'two_current_differential',
      ...independentQualification,
    };
  }

  // 6. Adaptive GITT (programSteps or row-based fallback)
  if (detectAdaptiveGittProgramStepIds(dataset).size > 0 || detectAdaptiveGittRowAnalysisStepIds(dataset).size > 0) {
    return {
      vendorProfileId: 'neware-bts8-gitt-adaptive-v1',
      approvalState: 'provisional',
      analysisKind: 'gitt',
      dcrProtocolKind: null,
      ...independentQualification,
    };
  }

  const dcrPulse = program.find(
    (step) => step.stepId === 4 && step.stepTypeCode === 2 && step.durationMs === 30_000,
  );
  if (dcrPulse) {
    return {
      vendorProfileId: 'neware-bts8-dcr-30s-v1',
      approvalState: 'provisional',
      analysisKind: 'dcr',
      dcrProtocolKind: 'two_current_differential',
      ...independentQualification,
    };
  }

  return {
    vendorProfileId: 'neware-unapproved',
    approvalState: 'provisional',
    analysisKind: 'unknown',
    dcrProtocolKind: null,
    ...independentQualification,
  };
}

function selectSingleOrHppcPulses(
  steps: CanonicalRowV1[][],
  dcrProtocolKind: DcrProtocolKindV1,
): RestPulseCandidate[] {
  const candidates = collectRestPulseCandidates(steps);
  if (candidates.length === 0) return [];

  const shortCandidates = candidates.filter((candidate) => isShortPulseDuration(candidate.durationS));
  if (shortCandidates.length === 0) {
    return candidates;
  }

  const shortDurations = shortCandidates
    .map((candidate) => candidate.durationS)
    .filter((dt): dt is number => dt !== null && dt > 0);
  const shortRefS = shortDurations.length > 0 ? median(shortDurations) : 10;
  const longConditioningThresholdS = Math.max(SHORT_PULSE_MAX_DURATION_S, 3 * shortRefS);

  return candidates.filter((candidate) => {
    if (isShortPulseDuration(candidate.durationS)) return true;
    if (dcrProtocolKind === 'hppc_bidirectional') return false;
    return candidate.durationS === null || candidate.durationS <= longConditioningThresholdS + DURATION_EPSILON_S;
  });
}

function buildHppcPairIdMap(
  sourceFileHash: string,
  steps: CanonicalRowV1[][],
  selected: readonly RestPulseCandidate[],
): Map<number, string> {
  const map = new Map<number, string>();
  let pairOrdinal = 0;
  for (let i = 0; i < selected.length - 1; i += 1) {
    const first = selected[i];
    const second = selected[i + 1];
    if (first.polarity === second.polarity) continue;
    const midRest = contiguousRestSpanSeconds(steps, first.stepIdx + 1, second.stepIdx);
    if (!midRest.allRest) continue;
    if (midRest.durationS !== null && midRest.durationS > HPPC_INTER_PULSE_REST_MAX_S + DURATION_EPSILON_S) {
      continue;
    }
    const pairId = `${sourceFileHash}:hppc-pair:${pairOrdinal}`;
    map.set(first.stepIdx, pairId);
    map.set(second.stepIdx, pairId);
    pairOrdinal += 1;
    i += 1;
  }
  return map;
}

function resolvePulseTemperatureC(
  pulseRows: readonly CanonicalRowV1[],
  preRestRows: readonly CanonicalRowV1[],
): number | null {
  const temps = pulseRows
    .map((row) => row.temperatureC)
    .filter((t): t is number => t !== null && Number.isFinite(t));
  if (temps.length > 0) return median(temps);
  const preTemp = preRestRows.at(-1)?.temperatureC ?? null;
  return preTemp !== null && Number.isFinite(preTemp) ? preTemp : null;
}

function resolveEarlyCutoffTerminated(
  dataset: NewareCanonicalDataset,
  candidate: RestPulseCandidate,
): { expectedPulseDurationS: number | null; earlyCutoffTerminated: boolean } {
  const vendorStepIdNum = candidate.pulseRows[0]?.vendorStepId
    ? Number(candidate.pulseRows[0].vendorStepId)
    : Number.NaN;
  const programStep = Number.isInteger(vendorStepIdNum)
    ? dataset.metadata.programSteps.find((s) => s.stepId === vendorStepIdNum)
    : undefined;
  const expectedPulseDurationS =
    programStep?.durationMs != null && programStep.durationMs > 0
      ? programStep.durationMs / 1000
      : null;

  if (expectedPulseDurationS === null || candidate.durationS === null) {
    return { expectedPulseDurationS, earlyCutoffTerminated: false };
  }
  if (candidate.durationS >= expectedPulseDurationS - DURATION_EPSILON_S) {
    return { expectedPulseDurationS, earlyCutoffTerminated: false };
  }
  if (programStep?.stopVoltageV != null) {
    const endVoltageV = candidate.pulseRows.at(-1)?.voltageV;
    if (endVoltageV !== undefined && Number.isFinite(endVoltageV)) {
      const hitStop =
        candidate.polarity === 'discharge'
          ? endVoltageV <= programStep.stopVoltageV + 0.01
          : endVoltageV >= programStep.stopVoltageV - 0.01;
      if (hitStop) {
        return { expectedPulseDurationS, earlyCutoffTerminated: true };
      }
    }
    return {
      expectedPulseDurationS,
      earlyCutoffTerminated: candidate.durationS < expectedPulseDurationS - 0.5,
    };
  }
  return {
    expectedPulseDurationS,
    earlyCutoffTerminated: candidate.durationS < expectedPulseDurationS - 0.5,
  };
}

export function buildNewareDcrEvents(
  dataset: NewareCanonicalDataset,
  options: NewareProfileClassificationOptions = {},
): DcrEventInputV1[] {
  const classification = classifyNewareProfile(dataset, options);
  if (classification.analysisKind !== 'dcr') return [];
  const steps = groupByStep(dataset.rows);
  const measurementResolution = deriveAdapterMeasurementResolution(dataset.metadata);

  const isHppcOrSinglePulse =
    classification.dcrProtocolKind === 'single_pulse' ||
    classification.dcrProtocolKind === 'hppc_bidirectional' ||
    options.protocolOverride === 'hppc';

  if (!isHppcOrSinglePulse) {
    const explicitDcr = isExplicitDcrContext(dataset, options);
    return newareTwoCurrentDcrPairs(steps, {
      minCurrentRatio: explicitDcr ? 1.05 : dataset.metadata.parserProfileId === 'land-cex-binary-v1' ? 1.15 : 1.2,
      allowLongInterveningRest: explicitDcr,
    }).map(
      ({ smallStepIndex, largeStepIndex, smallDischargeRows, largeDischargeRows, restRows }) => {
        const scopedCurrentEvidence =
          resolveStepScopedLandCexCurrentEvidence(dataset, [
            smallDischargeRows[0]?.analysisStepId,
            largeDischargeRows[0]?.analysisStepId,
          ]) ?? measurementResolution.currentA;
        const prevSmallRow = smallStepIndex > 0 ? steps[smallStepIndex - 1]?.at(-1) ?? null : null;
        const prevLargeRow = largeStepIndex > 0 ? steps[largeStepIndex - 1]?.at(-1) ?? null : null;
        const smallFirstRow = smallDischargeRows[0];
        const largeFirstRow = largeDischargeRows[0];
        const hasLegacyLandCexGap =
          (smallFirstRow?.sourceStream === 'land:cex:binary' &&
            prevSmallRow !== null &&
            smallFirstRow.elapsedTimeTicks * smallFirstRow.timeResolutionNs >
              prevSmallRow.elapsedTimeTicks * prevSmallRow.timeResolutionNs) ||
          (largeFirstRow?.sourceStream === 'land:cex:binary' &&
            prevLargeRow !== null &&
            largeFirstRow.elapsedTimeTicks * largeFirstRow.timeResolutionNs >
              prevLargeRow.elapsedTimeTicks * prevLargeRow.timeResolutionNs);
        const hasStepBoundaryEvidence =
          !hasLegacyLandCexGap &&
          largeDischargeRows.length > 0 &&
          largeDischargeRows.every((r) => r.stepElapsedTimeTicks !== null) &&
          smallDischargeRows.length > 0 &&
          smallDischargeRows.every((r) => r.stepElapsedTimeTicks !== null);
        return {
          eventId: `${dataset.sourceFileHash}:dcr:${largeDischargeRows[0].analysisStepId}`,
          preRestRows: restRows,
          pulseRows: largeDischargeRows,
          smallDischargeRows,
          largeDischargeRows,
          protocolRole: 'dcr_pulse',
          config: {
            qcPolicyId: DCR_QC_POLICY_V1.id,
            currentResolutionA: scopedCurrentEvidence.value,
            voltageResolutionV: measurementResolution.voltageV.value,
            currentResolutionEvidence: scopedCurrentEvidence,
            voltageResolutionEvidence: measurementResolution.voltageV,
            requestedMetrics: [{ kind: 'two_current_terminal', label: 'DCR_terminal' }],
            transitionLatencyKnown: hasStepBoundaryEvidence,
            transitionTimeBasis: hasStepBoundaryEvidence ? 'step_boundary_tick' : 'first_post_record',
            expectedPulseDurationS: null,
            calculationMethod: 'two_current_terminal_v1',
          },
        };
      },
    );
  }

  const effectiveKind: DcrProtocolKindV1 =
    options.protocolOverride === 'hppc'
      ? 'hppc_bidirectional'
      : classification.dcrProtocolKind ?? 'single_pulse';
  const selectedPulses = selectSingleOrHppcPulses(steps, effectiveKind);
  const hppcPairIds =
    effectiveKind === 'hppc_bidirectional'
      ? buildHppcPairIdMap(dataset.sourceFileHash, steps, selectedPulses)
      : new Map<number, string>();

  return selectedPulses.map((candidate) => {
    const { expectedPulseDurationS, earlyCutoffTerminated } = resolveEarlyCutoffTerminated(dataset, candidate);
    const ocvBaselineV = candidate.preRestRows.at(-1)?.voltageV ?? null;
    const eventTimeS = candidate.pulseRows[0]?.elapsedTimeS ?? null;
    const temperatureC = resolvePulseTemperatureC(candidate.pulseRows, candidate.preRestRows);
    const legacyLandCexGap =
      candidate.pulseRows[0]?.sourceStream === 'land:cex:binary' &&
      candidate.preRestRows.length > 0 &&
      (() => {
        const firstPulse = candidate.pulseRows[0];
        const lastPreRest = candidate.preRestRows[candidate.preRestRows.length - 1];
        return (
          firstPulse.elapsedTimeTicks * firstPulse.timeResolutionNs >
          lastPreRest.elapsedTimeTicks * lastPreRest.timeResolutionNs
        );
      })();
    const hasStepBoundaryEvidence =
      !legacyLandCexGap &&
      candidate.pulseRows.length > 0 &&
      candidate.pulseRows.every((r) => r.stepElapsedTimeTicks !== null);

    const scopedCurrentEvidence =
      resolveStepScopedLandCexCurrentEvidence(dataset, [candidate.pulseRows[0]?.analysisStepId]) ??
      measurementResolution.currentA;

    return {
      eventId: `${dataset.sourceFileHash}:dcr:${candidate.pulseRows[0].analysisStepId}`,
      preRestRows: candidate.preRestRows,
      pulseRows: candidate.pulseRows,
      protocolRole: 'dcr_pulse',
      pulsePolarity: candidate.polarity,
      ocvBaselineV,
      eventTimeS,
      temperatureC,
      earlyCutoffTerminated,
      hppcPairId: hppcPairIds.get(candidate.stepIdx) ?? null,
      config: {
        qcPolicyId: DCR_QC_POLICY_V1.id,
        currentResolutionA: scopedCurrentEvidence.value,
        voltageResolutionV: measurementResolution.voltageV.value,
        currentResolutionEvidence: scopedCurrentEvidence,
        voltageResolutionEvidence: measurementResolution.voltageV,
        requestedMetrics: [
          { kind: 'first_sample' },
          {
            kind: 'exact_time',
            offsetTicks: 1n,
            offsetResolutionNs: 1_000_000_000n,
            toleranceNs: 250_000_000n,
            label: 'DCR_1s',
          },
          {
            kind: 'exact_time',
            offsetTicks: 2n,
            offsetResolutionNs: 1_000_000_000n,
            toleranceNs: 250_000_000n,
            label: 'DCR_2s',
          },
          {
            kind: 'exact_time',
            offsetTicks: 5n,
            offsetResolutionNs: 1_000_000_000n,
            toleranceNs: 250_000_000n,
            label: 'DCR_5s',
          },
          {
            kind: 'exact_time',
            offsetTicks: 10n,
            offsetResolutionNs: 1_000_000_000n,
            toleranceNs: 250_000_000n,
            label: 'DCR_10s',
          },
          {
            kind: 'exact_time',
            offsetTicks: 18n,
            offsetResolutionNs: 1_000_000_000n,
            toleranceNs: 250_000_000n,
            label: 'DCR_18s',
          },
          {
            kind: 'exact_time',
            offsetTicks: 30n,
            offsetResolutionNs: 1_000_000_000n,
            toleranceNs: 250_000_000n,
            label: 'DCR_30s',
          },
          { kind: 'pulse_terminal', label: 'DCR_pulse_end' },
        ],
        transitionLatencyKnown: hasStepBoundaryEvidence,
        transitionTimeBasis: hasStepBoundaryEvidence ? 'step_boundary_tick' : 'first_post_record',
        expectedPulseDurationS,
        calculationMethod: 'rest_to_pulse_exact_tick_v1',
      },
    };
  });
}

export function buildNewareGittPulses(
  dataset: NewareCanonicalDataset,
  material: MaterialPresetV1,
  electrodeDiameterCm: number,
  options: NewareGittPulseBuildOptionsV1 = {},
): GittPulseInputV1[] {
  const classification = classifyNewareProfile(dataset);
  if (classification.analysisKind !== 'gitt') return [];
  const steps = groupByStep(dataset.rows);
  const measurementResolution = deriveAdapterMeasurementResolution(dataset.metadata);
  const hasResolvedOverride =
    options.activeMassGOverride !== null && options.activeMassGOverride !== undefined;
  const activeMassG = hasResolvedOverride
    ? options.activeMassGOverride as number
    : dataset.metadata.activeMassMg == null
      ? Number.NaN
      : dataset.metadata.activeMassMg / 1000;
  const activeMassSourceId = hasResolvedOverride
    ? options.activeMassSourceId ?? 'recipe_active_mass_override_unattributed'
    : dataset.metadata.activeMassMg === null
      ? null
      : 'neware_metadata';

  const isLegacy1200s = classification.vendorProfileId === 'neware-bts8-gitt-1200s-v1';
  let allowedVendorStepIds: Set<string> | null = null;
  let allowedAnalysisStepIds: Set<string> | null = null;
  if (!isLegacy1200s && classification.vendorProfileId === 'neware-bts8-gitt-adaptive-v1') {
    const programIds = detectAdaptiveGittProgramStepIds(dataset);
    if (programIds.size > 0) {
      allowedVendorStepIds = programIds;
    } else {
      const rowAnalysisIds = detectAdaptiveGittRowAnalysisStepIds(dataset);
      if (rowAnalysisIds.size > 0) allowedAnalysisStepIds = rowAnalysisIds;
    }
  }

  const pulses: GittPulseInputV1[] = [];
  for (let index = 1; index < steps.length - 1; index += 1) {
    const preRestRows = steps[index - 1];
    const pulseRows = steps[index];
    const postRestRows = steps[index + 1];
    const pulseStepType = pulseRows[0]?.canonicalStepType;
    if (preRestRows[0]?.canonicalStepType !== 'rest' || postRestRows[0]?.canonicalStepType !== 'rest') {
      continue;
    }
    if (isLegacy1200s) {
      if (pulseRows[0]?.vendorStepId !== '2' || pulseStepType === 'rest') {
        continue;
      }
    } else {
      if (pulseStepType !== 'discharge' && pulseStepType !== 'charge') {
        continue;
      }
      if (allowedVendorStepIds !== null) {
        const sid = pulseRows[0]?.vendorStepId;
        if (!sid || !allowedVendorStepIds.has(sid)) continue;
      } else if (allowedAnalysisStepIds !== null) {
        if (!allowedAnalysisStepIds.has(pulseRows[0].analysisStepId)) continue;
      }
    }
    const scopedCurrentEvidence =
      resolveStepScopedLandCexCurrentEvidence(dataset, [pulseRows[0]?.analysisStepId]) ??
      measurementResolution.currentA;
    pulses.push({
      pulseId: `${dataset.sourceFileHash}:gitt:${pulseRows[0].analysisStepId}`,
      preRestRows,
      pulseRows,
      postRestRows,
      material,
      config: {
        qcPolicyId: resolveEffectiveGittQcPolicyId({ materialFamily: material.materialFamily }),
        currentResolutionA: scopedCurrentEvidence.value,
        currentResolutionEvidence: scopedCurrentEvidence,
        voltageResolutionV: measurementResolution.voltageV.value,
        voltageResolutionEvidence: measurementResolution.voltageV,
        fitWindowOverride: null,
        qrefAh:
          Number.isFinite(activeMassG) && material.theoreticalSpecificCapacityMahPerG != null
            ? (activeMassG * material.theoreticalSpecificCapacityMahPerG) / 1000
            : null,
        activeMassG,
        activeMassSourceId,
        electrodeDiameterCm,
        activeMassStandardUncertaintyG: null,
        electrodeDiameterStandardUncertaintyCm: null,
      },
    });
  }
  return pulses;
}
