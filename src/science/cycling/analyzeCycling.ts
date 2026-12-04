import { mean, median } from '../math/statistics';
import {
  attachMultiCyclePeakShifts,
  computeBranchIcaDva,
  resolveBranchCvTailCutExclusive,
} from './icaDva';
import type {
  BranchIcaDvaCurve,
  CycleBranchTrace,
  CyclePolarity,
  CycleQcFlag,
  CycleSummaryRow,
  CyclingAnalysisConfig,
  CyclingAnalysisResult,
  CyclingDataset,
  RateStageSummary,
  ResolvedCeConvention,
  VoltageProfileCurve,
} from './types';

const CANONICAL_OVERLAY_MILESTONES = [1, 2, 5, 10, 20, 50, 100, 200, 500] as const;
const STANDARD_C_RATES = [0.05, 0.1, 0.2, 0.25, 0.33, 0.5, 1, 1.5, 2, 3, 4, 5, 8, 10, 15, 20] as const;

export function selectDefaultOverlayCycles(cycleNumbers: readonly number[]): number[] {
  if (cycleNumbers.length === 0) return [];
  const sorted = [...new Set(cycleNumbers)].sort((a, b) => a - b);
  if (sorted.length <= 6) return sorted;

  const present = new Set(sorted);
  const picked = new Set<number>();
  picked.add(sorted[0]);
  for (const m of CANONICAL_OVERLAY_MILESTONES) {
    if (present.has(m)) picked.add(m);
  }
  picked.add(sorted[sorted.length - 1]);

  if (picked.size < 4) {
    const step = (sorted.length - 1) / Math.min(5, sorted.length - 1);
    for (let k = 0; k <= 5; k += 1) {
      picked.add(sorted[Math.round(k * step)]);
    }
  }

  return [...picked].sort((a, b) => a - b).slice(0, 8);
}

export function createDefaultCyclingAnalysisConfig(
  dataset: Pick<CyclingDataset, 'cycleNumbers' | 'metadata'>,
): CyclingAnalysisConfig {
  const validMass =
    dataset.metadata.activeMassMg !== null &&
    Number.isFinite(dataset.metadata.activeMassMg) &&
    dataset.metadata.activeMassMg > 0
      ? dataset.metadata.activeMassMg
      : null;

  return {
    activeMassMg: validMass,
    nominalOneCMa: null,
    retentionBaselineMode: 'cycle_1',
    customBaselineCycle: dataset.cycleNumbers[0] ?? 1,
    ceConvention: 'dchg_over_chg',
    selectedOverlayCycles: selectDefaultOverlayCycles(dataset.cycleNumbers),
    icaBinMv: 4,
    dvaBinMah: null,
    sgWindow: 9,
    icaMagnitudeMode: false,
    peakProminenceRatio: 0.04,
  };
}

function sampleStd(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  let sumSq = 0;
  for (let i = 0; i < values.length; i += 1) {
    const d = values[i] - m;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / (values.length - 1));
}

function formatCRateLabel(cRateApprox: number | null, medianCurrentMa: number): string {
  if (cRateApprox !== null && Number.isFinite(cRateApprox) && cRateApprox > 0) {
    for (const std of STANDARD_C_RATES) {
      if (Math.abs(cRateApprox - std) / std <= 0.045) {
        return `${std}C`;
      }
    }
    return `${Number(cRateApprox.toPrecision(2))}C`;
  }
  return `${Number(medianCurrentMa.toPrecision(3))} mA`;
}

function mergeCyclePolarityBranches(branches: readonly CycleBranchTrace[]): CycleBranchTrace | null {
  if (branches.length === 0) return null;
  if (branches.length === 1) return branches[0];

  const first = branches[0];
  const timeS: number[] = [];
  const voltageV: number[] = [];
  const currentMa: number[] = [];
  const capacityMah: number[] = [];
  const stepSet = new Set<number>();
  let cumulativeOffsetMah = 0;
  let hadTimeGap = false;

  for (const b of branches) {
    for (const s of b.stepIndices) stepSet.add(s);
    if (b.hadTimeGap) hadTimeGap = true;
    const baseQ = b.capacityMah.length > 0 ? b.capacityMah[0] : 0;
    for (let i = 0; i < b.voltageV.length; i += 1) {
      timeS.push(b.timeS[i]);
      voltageV.push(b.voltageV[i]);
      currentMa.push(b.currentMa[i]);
      capacityMah.push(cumulativeOffsetMah + Math.max(0, (b.capacityMah[i] ?? 0) - baseQ));
    }
    if (capacityMah.length > 0) {
      cumulativeOffsetMah = capacityMah[capacityMah.length - 1];
    }
  }

  const lastBranch = branches[branches.length - 1];
  const priorCount = voltageV.length - lastBranch.voltageV.length;
  const cvTailStartIndex =
    lastBranch.hasCvHoldTail && lastBranch.cvTailStartIndex !== null
      ? priorCount + lastBranch.cvTailStartIndex
      : null;

  return {
    cycleNumber: first.cycleNumber,
    polarity: first.polarity,
    branchOrder: first.branchOrder,
    stepIndices: [...stepSet],
    timeS,
    voltageV,
    currentMa,
    capacityMah,
    hasCvHoldTail: cvTailStartIndex !== null,
    cvTailStartIndex,
    cvTailStartIsExclusive: cvTailStartIndex !== null ? Boolean(lastBranch.cvTailStartIsExclusive) : true,
    hadTimeGap,
  };
}

function computeBranchSummaryMetrics(branch: CycleBranchTrace | null): {
  qMah: number | null;
  energyMwh: number | null;
  vMidV: number | null;
  meanCurrentMa: number | null;
  medianCcCurrentMa: number | null;
} {
  if (!branch || branch.voltageV.length === 0 || branch.capacityMah.length === 0) {
    return {
      qMah: null,
      energyMwh: null,
      vMidV: null,
      meanCurrentMa: null,
      medianCcCurrentMa: null,
    };
  }

  const n = Math.min(branch.voltageV.length, branch.capacityMah.length, branch.currentMa.length);
  const qStart = Math.max(0, branch.capacityMah[0]);
  const qEnd = Math.max(qStart, branch.capacityMah[n - 1]);
  const qMah = qEnd;

  let energyMwh = qStart > 0 ? branch.voltageV[0] * qStart : 0;
  for (let i = 1; i < n; i += 1) {
    const dq = branch.capacityMah[i] - branch.capacityMah[i - 1];
    if (dq > 0) {
      energyMwh += 0.5 * (branch.voltageV[i] + branch.voltageV[i - 1]) * dq;
    }
  }

  let vMidV: number | null = branch.voltageV[Math.floor((n - 1) / 2)];
  if (qMah > 1e-12) {
    const targetQ = 0.5 * qMah;
    if (targetQ <= qStart) {
      vMidV = branch.voltageV[0];
    } else {
      for (let i = 1; i < n; i += 1) {
        const q0 = branch.capacityMah[i - 1];
        const q1 = branch.capacityMah[i];
        if (q0 <= targetQ && q1 >= targetQ) {
          const span = q1 - q0;
          const frac = span > 1e-15 ? (targetQ - q0) / span : 0;
          vMidV = branch.voltageV[i - 1] + frac * (branch.voltageV[i] - branch.voltageV[i - 1]);
          break;
        }
      }
    }
  }

  const rawCut = resolveBranchCvTailCutExclusive(branch);
  const ccLimit = rawCut !== null && rawCut >= 1 ? Math.min(n, rawCut) : n;
  const ccCurrents: number[] = [];
  for (let i = 0; i < ccLimit; i += 1) {
    const absI = Math.abs(branch.currentMa[i]);
    if (Number.isFinite(absI) && absI > 1e-9) {
      ccCurrents.push(absI);
    }
  }
  const allCurrents: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const absI = Math.abs(branch.currentMa[i]);
    if (Number.isFinite(absI) && absI > 1e-9) {
      allCurrents.push(absI);
    }
  }

  const activeCurrents = ccCurrents.length > 0 ? ccCurrents : allCurrents;
  return {
    qMah,
    energyMwh,
    vMidV,
    meanCurrentMa: activeCurrents.length > 0 ? mean(activeCurrents) : null,
    medianCcCurrentMa: activeCurrents.length > 0 ? median(activeCurrents) : null,
  };
}

function resolveCeConvention(
  mode: CyclingAnalysisConfig['ceConvention'],
): ResolvedCeConvention {
  return mode === 'chg_over_dchg' ? 'chg_over_dchg' : 'dchg_over_chg';
}

function buildRateStageSummaries(params: {
  cycleRows: readonly CycleSummaryRow[];
  primaryReversiblePolarity: CyclePolarity;
  effectiveActiveMassMg: number | null;
  nominalOneCMa: number | null;
}): RateStageSummary[] {
  const { cycleRows, primaryReversiblePolarity, effectiveActiveMassMg, nominalOneCMa } = params;
  const massScale = effectiveActiveMassMg !== null ? 1000 / effectiveActiveMassMg : null;

  type CompleteCycleItem = {
    cycleNumber: number;
    currentMa: number;
    capMah: number;
  };

  const validCycles: CompleteCycleItem[] = [];
  for (const row of cycleRows) {
    if (row.isPartialCycle) continue;
    const cap = primaryReversiblePolarity === 'charge' ? row.qChargeMah : row.qDischargeMah;
    const cur = row.medianActiveCurrentMa;
    if (cap !== null && cap > 0 && cur !== null && cur > 0) {
      validCycles.push({
        cycleNumber: row.cycleNumber,
        currentMa: cur,
        capMah: cap,
      });
    }
  }
  if (validCycles.length === 0) return [];

  const groups: CompleteCycleItem[][] = [[validCycles[0]]];
  for (let i = 1; i < validCycles.length; i += 1) {
    const item = validCycles[i];
    const currentGroup = groups[groups.length - 1];
    const groupMedianI = median(currentGroup.map((c) => c.currentMa));
    const relDiff = Math.abs(item.currentMa - groupMedianI) / groupMedianI;
    if (relDiff <= 0.08) {
      currentGroup.push(item);
    } else {
      groups.push([item]);
    }
  }

  const stage1MedianI = median(groups[0].map((c) => c.currentMa));
  const stage1MeanCap = mean(groups[0].map((c) => c.capMah));
  let sawDifferentRateStage = false;

  return groups.map((group, idx) => {
    const medianCurrentMa = median(group.map((c) => c.currentMa));
    const caps = group.map((c) => c.capMah);
    const meanCapacityMah = mean(caps);
    const stdCapacityMah = sampleStd(caps);

    if (idx > 0 && Math.abs(medianCurrentMa - stage1MedianI) / stage1MedianI > 0.12) {
      sawDifferentRateStage = true;
    }

    const cRateApprox =
      nominalOneCMa !== null && nominalOneCMa > 0 ? medianCurrentMa / nominalOneCMa : null;
    const retentionVsStage1Pct = stage1MeanCap > 0 ? (meanCapacityMah / stage1MeanCap) * 100 : null;
    const returnedToInitialRate =
      idx > 0 &&
      sawDifferentRateStage &&
      Math.abs(medianCurrentMa - stage1MedianI) / stage1MedianI <= 0.1;

    return {
      stageNumber: idx + 1,
      startCycle: group[0].cycleNumber,
      endCycle: group[group.length - 1].cycleNumber,
      cycleCount: group.length,
      medianCurrentMa,
      cRateApprox,
      cRateLabel: formatCRateLabel(cRateApprox, medianCurrentMa),
      meanCapacityMah,
      stdCapacityMah,
      meanSpecificCapacityMahPerG: massScale !== null ? meanCapacityMah * massScale : null,
      stdSpecificCapacityMahPerG: massScale !== null ? stdCapacityMah * massScale : null,
      retentionVsStage1Pct,
      recoveryVsInitialLowRatePct: returnedToInitialRate ? retentionVsStage1Pct : null,
    };
  });
}

export function analyzeCyclingDataset(
  dataset: CyclingDataset,
  rawConfig?: Partial<CyclingAnalysisConfig>,
): CyclingAnalysisResult {
  const defaults = createDefaultCyclingAnalysisConfig(dataset);
  const config: CyclingAnalysisConfig = {
    ...defaults,
    ...rawConfig,
  };

  const effectiveActiveMassMg =
    config.activeMassMg !== null && Number.isFinite(config.activeMassMg) && config.activeMassMg > 0
      ? config.activeMassMg
      : null;
  const nominalOneCMa =
    config.nominalOneCMa !== null && Number.isFinite(config.nominalOneCMa) && config.nominalOneCMa > 0
      ? config.nominalOneCMa
      : null;

  const massScaleToSpecific = effectiveActiveMassMg !== null ? 1000 / effectiveActiveMassMg : null;
  const capacityUnit: 'mAh/g' | 'mAh' = effectiveActiveMassMg !== null ? 'mAh/g' : 'mAh';
  const energyUnit: 'Wh/kg' | 'mWh' = effectiveActiveMassMg !== null ? 'Wh/kg' : 'mWh';

  const resolvedCeConvention = resolveCeConvention(config.ceConvention);
  const hasAnyDischargeBranch = dataset.branches.some(
    (b) => b.polarity === 'discharge' && b.capacityMah.length > 0 && b.capacityMah[b.capacityMah.length - 1] > 1e-12,
  );
  const hasAnyChargeBranch = dataset.branches.some(
    (b) => b.polarity === 'charge' && b.capacityMah.length > 0 && b.capacityMah[b.capacityMah.length - 1] > 1e-12,
  );
  const primaryReversiblePolarity: CyclePolarity =
    resolvedCeConvention === 'chg_over_dchg'
      ? hasAnyChargeBranch
        ? 'charge'
        : 'discharge'
      : hasAnyDischargeBranch
        ? 'discharge'
        : 'charge';

  const branchesByCycle = new Map<
    number,
    { charge: CycleBranchTrace[]; discharge: CycleBranchTrace[] }
  >();
  for (const cycleNum of dataset.cycleNumbers) {
    branchesByCycle.set(cycleNum, { charge: [], discharge: [] });
  }
  for (const branch of dataset.branches) {
    let bucket = branchesByCycle.get(branch.cycleNumber);
    if (!bucket) {
      bucket = { charge: [], discharge: [] };
      branchesByCycle.set(branch.cycleNumber, bucket);
    }
    bucket[branch.polarity].push(branch);
  }

  const sortedCycles = [...branchesByCycle.keys()].sort((a, b) => a - b);
  const mergedBranchesByCycle = new Map<
    number,
    { charge: CycleBranchTrace | null; discharge: CycleBranchTrace | null }
  >();

  const cycleRows: CycleSummaryRow[] = sortedCycles.map((cycleNumber) => {
    const rawBucket = branchesByCycle.get(cycleNumber)!;
    const chgBranch = mergeCyclePolarityBranches(rawBucket.charge);
    const dchgBranch = mergeCyclePolarityBranches(rawBucket.discharge);
    mergedBranchesByCycle.set(cycleNumber, { charge: chgBranch, discharge: dchgBranch });

    const chg = computeBranchSummaryMetrics(chgBranch);
    const dchg = computeBranchSummaryMetrics(dchgBranch);
    const qcFlags: CycleQcFlag[] = [];

    const missingCharge = chg.qMah === null || chg.qMah <= 1e-12;
    const missingDischarge = dchg.qMah === null || dchg.qMah <= 1e-12;
    if (missingCharge) qcFlags.push('partial_cycle_missing_charge');
    if (missingDischarge) qcFlags.push('partial_cycle_missing_discharge');
    if (chgBranch?.hasCvHoldTail || dchgBranch?.hasCvHoldTail) {
      qcFlags.push('cv_hold_present');
    }
    if (chgBranch?.hadTimeGap || dchgBranch?.hadTimeGap) {
      qcFlags.push('time_gap_detected');
    }

    const isPartialCycle = missingCharge || missingDischarge;

    let coulombicEfficiencyPct: number | null = null;
    if (!isPartialCycle && chg.qMah !== null && dchg.qMah !== null) {
      coulombicEfficiencyPct =
        resolvedCeConvention === 'dchg_over_chg'
          ? (dchg.qMah / chg.qMah) * 100
          : (chg.qMah / dchg.qMah) * 100;
      if (coulombicEfficiencyPct < 50 || coulombicEfficiencyPct > 115) {
        qcFlags.push('ce_out_of_physical_bounds');
      }
    }

    let energyEfficiencyPct: number | null = null;
    if (
      !isPartialCycle &&
      chg.energyMwh !== null &&
      dchg.energyMwh !== null &&
      chg.energyMwh > 1e-12 &&
      dchg.energyMwh > 1e-12
    ) {
      energyEfficiencyPct =
        resolvedCeConvention === 'dchg_over_chg'
          ? (dchg.energyMwh / chg.energyMwh) * 100
          : (chg.energyMwh / dchg.energyMwh) * 100;
    }

    const deltaVMidV =
      chg.vMidV !== null && dchg.vMidV !== null ? chg.vMidV - dchg.vMidV : null;

    const primaryCurrent =
      primaryReversiblePolarity === 'charge'
        ? chg.medianCcCurrentMa ?? dchg.medianCcCurrentMa
        : dchg.medianCcCurrentMa ?? chg.medianCcCurrentMa;
    const cRateApprox =
      primaryCurrent !== null && nominalOneCMa !== null ? primaryCurrent / nominalOneCMa : null;

    return {
      cycleNumber,
      qChargeMah: chg.qMah,
      qDischargeMah: dchg.qMah,
      qChargeMahPerG:
        chg.qMah !== null && massScaleToSpecific !== null ? chg.qMah * massScaleToSpecific : null,
      qDischargeMahPerG:
        dchg.qMah !== null && massScaleToSpecific !== null ? dchg.qMah * massScaleToSpecific : null,
      coulombicEfficiencyPct,
      energyChargeMwh: chg.energyMwh,
      energyDischargeMwh: dchg.energyMwh,
      specificEnergyChargeWhPerKg:
        chg.energyMwh !== null && massScaleToSpecific !== null
          ? chg.energyMwh * massScaleToSpecific
          : null,
      specificEnergyDischargeWhPerKg:
        dchg.energyMwh !== null && massScaleToSpecific !== null
          ? dchg.energyMwh * massScaleToSpecific
          : null,
      energyEfficiencyPct,
      vMidChargeV: chg.vMidV,
      vMidDischargeV: dchg.vMidV,
      deltaVMidV,
      meanChargeCurrentMa: chg.meanCurrentMa,
      meanDischargeCurrentMa: dchg.meanCurrentMa,
      medianActiveCurrentMa: primaryCurrent,
      cRateApprox,
      retentionPct: null,
      isPartialCycle,
      qcFlags,
    };
  });

  // Resolve retention baseline cycle strictly on primaryReversiblePolarity without cross-polarity fallback
  const primaryCapOf = (row: CycleSummaryRow): number | null => {
    const primary = primaryReversiblePolarity === 'charge' ? row.qChargeMah : row.qDischargeMah;
    return primary !== null && primary > 1e-12 ? primary : null;
  };

  const completeRows = cycleRows.filter((r) => !r.isPartialCycle && primaryCapOf(r) !== null);
  const extraBaselineWarnings: string[] = [];
  let baselineRow: CycleSummaryRow | undefined;
  if (completeRows.length > 0) {
    if (config.retentionBaselineMode === 'cycle_2_post_formation') {
      baselineRow =
        completeRows.find((r) => r.cycleNumber === 2) ?? completeRows[1] ?? completeRows[0];
    } else if (
      config.retentionBaselineMode === 'custom' &&
      Number.isFinite(config.customBaselineCycle)
    ) {
      const customTarget = Math.max(1, Math.round(config.customBaselineCycle));
      const matchedComplete = completeRows.find((r) => r.cycleNumber === customTarget);
      if (matchedComplete) {
        baselineRow = matchedComplete;
      } else {
        baselineRow = completeRows[0];
        if (cycleRows.some((r) => r.cycleNumber === customTarget && r.isPartialCycle)) {
          extraBaselineWarnings.push(
            `custom_baseline_partial_fallback: 指定基准第 ${customTarget} 圈为残缺半圈，已自动改用首个完整第 ${completeRows[0].cycleNumber} 圈作为保持率分母。`,
          );
        }
      }
    } else {
      baselineRow = completeRows.find((r) => r.cycleNumber === 1) ?? completeRows[0];
    }
  } else {
    const fallbackRows = cycleRows.filter((r) => primaryCapOf(r) !== null);
    if (config.retentionBaselineMode === 'cycle_2_post_formation') {
      baselineRow =
        fallbackRows.find((r) => r.cycleNumber === 2) ?? fallbackRows[1] ?? fallbackRows[0];
    } else if (
      config.retentionBaselineMode === 'custom' &&
      Number.isFinite(config.customBaselineCycle)
    ) {
      const customTarget = Math.max(1, Math.round(config.customBaselineCycle));
      baselineRow =
        fallbackRows.find((r) => r.cycleNumber === customTarget) ?? fallbackRows[0];
    } else {
      baselineRow = fallbackRows.find((r) => r.cycleNumber === 1) ?? fallbackRows[0];
    }
  }

  const baselineCycleUsed = baselineRow?.cycleNumber ?? null;
  const baselineCapacityMah = baselineRow ? primaryCapOf(baselineRow) : null;

  if (baselineCapacityMah !== null && baselineCapacityMah > 0) {
    for (const row of cycleRows) {
      if (completeRows.length > 0 && row.isPartialCycle) {
        row.retentionPct = null;
        continue;
      }
      const cap = primaryCapOf(row);
      row.retentionPct = cap !== null ? (cap / baselineCapacityMah) * 100 : null;
    }
  }

  const rateStages = buildRateStageSummaries({
    cycleRows,
    primaryReversiblePolarity,
    effectiveActiveMassMg,
    nominalOneCMa,
  });

  // Determine valid selected overlay cycles
  const validSet = new Set(sortedCycles);
  let selectedOverlayCycles = config.selectedOverlayCycles.filter((c) => validSet.has(c));
  if (selectedOverlayCycles.length === 0 && sortedCycles.length > 0) {
    selectedOverlayCycles = selectDefaultOverlayCycles(sortedCycles);
  }
  selectedOverlayCycles = [...new Set(selectedOverlayCycles)].sort((a, b) => a - b);

  const voltageProfiles: VoltageProfileCurve[] = [];
  const icaDvaCurves: BranchIcaDvaCurve[] = [];

  for (const cyc of selectedOverlayCycles) {
    const pair = mergedBranchesByCycle.get(cyc);
    if (!pair) continue;
    for (const polarity of ['charge', 'discharge'] as const) {
      const branch = pair[polarity];
      if (!branch || branch.voltageV.length === 0) continue;

      voltageProfiles.push({
        cycleNumber: cyc,
        polarity,
        voltageV: branch.voltageV,
        capacityMah: branch.capacityMah,
        specificCapacityMahPerG:
          massScaleToSpecific !== null
            ? branch.capacityMah.map((q) => q * massScaleToSpecific)
            : null,
        hasCvHoldTail: branch.hasCvHoldTail,
        cvTailStartIndex: branch.cvTailStartIndex,
        cvTailStartIsExclusive: branch.cvTailStartIsExclusive,
      });

      const icaCurve = computeBranchIcaDva(branch, {
        activeMassMg: effectiveActiveMassMg,
        requestedBinMv: config.icaBinMv,
        dvaBinMah: config.dvaBinMah,
        sgWindow: config.sgWindow,
        magnitudeMode: config.icaMagnitudeMode,
        peakProminenceRatio: config.peakProminenceRatio,
      });
      icaDvaCurves.push(icaCurve);
    }
  }

  const icaPeaks = attachMultiCyclePeakShifts(icaDvaCurves);

  const warnings = [...dataset.warnings, ...extraBaselineWarnings];
  if (effectiveActiveMassMg === null) {
    warnings.push('未提供有效活性物质质量 (> 0 mg)，当前按绝对容量 (mAh) 与绝对能量 (mWh) 输出。');
  }
  if (icaDvaCurves.some((c) => c.qcFlags.includes('voltage_quantization_widened'))) {
    warnings.push('检测到部分分支电压 ADC 量化步长较大，已自动放宽微分电压分箱步长以抑制阶梯伪峰。');
  }
  if (icaDvaCurves.some((c) => c.qcFlags.includes('cv_hold_stripped'))) {
    warnings.push('已自动剥离恒压 (CV) 末端拖尾点，避免截止电位处产生虚假垂直尖峰。');
  }

  return {
    datasetId: dataset.datasetId,
    contentSignature: dataset.contentSignature,
    effectiveActiveMassMg,
    capacityUnit,
    energyUnit,
    resolvedCeConvention,
    primaryReversiblePolarity,
    baselineCycleUsed,
    baselineCapacityMah,
    selectedOverlayCycles,
    cycleRows,
    rateStages,
    voltageProfiles,
    icaDvaCurves,
    icaPeaks,
    warnings,
  };
}
