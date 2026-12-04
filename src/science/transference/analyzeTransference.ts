import { linearRegression, mean } from '../math/statistics';
import { extractEisResistancePair } from './eisExtraction';
import {
  IDEAL_RATIO_REFERENCE_LABEL,
  type BruceVincentCoreResult,
  type BruceVincentScalarInput,
  type CaTransientDataset,
  type InitialCurrentSource,
  type LogDecayDiagnosticTrace,
  type SteadyStateWindowAudit,
  type TransferenceAnalysisConfig,
  type TransferenceAnalysisResult,
  type TransferenceEisPairInput,
  type TransferenceQcCode,
  type TransferenceQcStatus,
} from './types';

const LARGE_BIAS_REVIEW_THRESHOLD_V = 0.025;
const MIN_DENOMINATOR_CONDITION_RATIO = 0.02;
const INITIAL_SAMPLING_DELAY_REVIEW_S = 2.0;
const MIN_STEADY_STATE_POINTS = 5;
const SS_DRIFT_REJECT_THRESHOLD = 0.15;
const SS_DRIFT_REVIEW_THRESHOLD = 0.03;
const SS_RSD_REVIEW_THRESHOLD = 0.08;
const RISING_CURRENT_RATIO_THRESHOLD = 1.02;
const OHMIC_I0_MISMATCH_THRESHOLD = 0.25;
const BULK_RB_DRIFT_THRESHOLD = 0.20;

const QC_SEVERITY: Record<TransferenceQcStatus, number> = {
  pass: 0,
  review: 1,
  rejected: 2,
};

function elevateStatus(
  current: TransferenceQcStatus,
  next: TransferenceQcStatus,
): TransferenceQcStatus {
  return QC_SEVERITY[next] > QC_SEVERITY[current] ? next : current;
}

function pushUniqueCode(list: TransferenceQcCode[], code: TransferenceQcCode): void {
  if (!list.includes(code)) list.push(code);
}

function finitePositiveOrNull(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

function finiteNonNegativeOrNull(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : null;
}

/**
 * Pure Evans–Vincent–Bruce (1987) closed-form solver with strict physical boundary audits.
 * NEVER clamps `rawUnclampedTPlus` to `[0, 1]`.
 */
export function evaluateBruceVincentCore(
  input: BruceVincentScalarInput,
): BruceVincentCoreResult {
  const qcCodes: TransferenceQcCode[] = [];
  const diagnostics: string[] = [];
  let qcStatus: TransferenceQcStatus = 'pass';

  const rawDeltaVV = Number.isFinite(input.deltaVMv) ? input.deltaVMv * 1e-3 : Number.NaN;
  const polaritySign: 1 | -1 = Number.isFinite(rawDeltaVV) && rawDeltaVV < 0 ? -1 : 1;
  const deltaVEffV = Number.isFinite(rawDeltaVV) ? Math.abs(rawDeltaVV) : 0;

  if (!Number.isFinite(rawDeltaVV) || deltaVEffV <= 0) {
    qcStatus = elevateStatus(qcStatus, 'rejected');
    pushUniqueCode(qcCodes, 'invalid_polarization_bias');
    diagnostics.push('极化偏压 |ΔV| 必须大于 0 mV；请检查偏压设置。');
  } else if (deltaVEffV > LARGE_BIAS_REVIEW_THRESHOLD_V + 1e-12) {
    qcStatus = elevateStatus(qcStatus, 'review');
    pushUniqueCode(qcCodes, 'large_polarization_bias');
    diagnostics.push(
      `外加极化偏压 |ΔV| = ${(deltaVEffV * 1000).toFixed(2)} mV > 25 mV，已超出 Bruce–Vincent 线性小偏压区，需人工复核浓差非线性与副反应影响。`,
    );
  }

  const i0EffA = Number.isFinite(input.i0A) ? input.i0A * polaritySign : Number.NaN;
  const issEffA = Number.isFinite(input.issA) ? input.issA * polaritySign : Number.NaN;

  if (!Number.isFinite(i0EffA) || !Number.isFinite(issEffA) || i0EffA <= 0 || issEffA <= 0) {
    qcStatus = elevateStatus(qcStatus, 'rejected');
    pushUniqueCode(qcCodes, 'non_positive_or_reversed_current');
    diagnostics.push(
      '沿极化偏压极性归一化后，初始电流 I_0 与稳态电流 I_ss 必须同向且严格大于 0；检测到反向、过零或非正电流。',
    );
  } else if (issEffA > RISING_CURRENT_RATIO_THRESHOLD * i0EffA) {
    qcStatus = elevateStatus(qcStatus, 'review');
    pushUniqueCode(qcCodes, 'rising_current_transient');
    diagnostics.push(
      `稳态电流 I_ss (${(issEffA * 1e6).toFixed(2)} µA) 高于初始电流 I_0 的 102% (${(i0EffA * 1e6).toFixed(2)} µA)，可能存在界面活化、微短路或枝晶生长。`,
    );
  }

  const tPlusIdeal =
    Number.isFinite(i0EffA) && Number.isFinite(issEffA) && i0EffA > 0 && issEffA > 0
      ? issEffA / i0EffA
      : null;

  const r0Ohm = finiteNonNegativeOrNull(input.r0Ohm);
  const rssOhm = finiteNonNegativeOrNull(input.rssOhm);
  const rb0Ohm = finitePositiveOrNull(input.rb0Ohm);
  const rbSsOhm = finitePositiveOrNull(input.rbSsOhm);

  if (r0Ohm === null || rssOhm === null) {
    qcStatus = elevateStatus(qcStatus, 'rejected');
    pushUniqueCode(qcCodes, 'invalid_interfacial_resistance');
    diagnostics.push('极化前后界面电阻 R_0 与 R_ss 必须为有效非负实数 (Ω)。');
  }

  let i0OhmicCeilingA: number | null = null;
  let i0OhmicRelativeDeviation: number | null = null;
  if (rb0Ohm !== null && r0Ohm !== null && deltaVEffV > 0 && rb0Ohm + r0Ohm > 0) {
    i0OhmicCeilingA = deltaVEffV / (rb0Ohm + r0Ohm);
    if (Number.isFinite(i0EffA) && i0EffA > 0 && i0OhmicCeilingA > 0) {
      i0OhmicRelativeDeviation = Math.abs(i0EffA - i0OhmicCeilingA) / i0OhmicCeilingA;
      if (i0OhmicRelativeDeviation > OHMIC_I0_MISMATCH_THRESHOLD) {
        qcStatus = elevateStatus(qcStatus, 'review');
        pushUniqueCode(qcCodes, 'i0_ohmic_mismatch');
        diagnostics.push(
          `实测 I_0 (${(i0EffA * 1e6).toFixed(2)} µA) 与欧姆理论初值 ΔV/(R_b,0+R_0) = ${(i0OhmicCeilingA * 1e6).toFixed(2)} µA 相对偏差 ${(i0OhmicRelativeDeviation * 100).toFixed(1)}% (> 25%)，建议检查首点采样延迟或尝试短时对数外推。`,
        );
      }
    }
  }

  if (rb0Ohm !== null && rbSsOhm !== null) {
    const rbDrift = Math.abs(rbSsOhm - rb0Ohm) / rb0Ohm;
    if (rbDrift > BULK_RB_DRIFT_THRESHOLD) {
      qcStatus = elevateStatus(qcStatus, 'review');
      pushUniqueCode(qcCodes, 'bulk_resistance_drift');
      diagnostics.push(
        `极化前后体相欧姆电阻 R_b 变化 ${(rbDrift * 100).toFixed(1)}% (${rb0Ohm.toFixed(2)} Ω → ${rbSsOhm.toFixed(2)} Ω)，需核查恒温稳定性或电解质分解。`,
      );
    }
  }

  let effectiveInitialDriveV: number | null = null;
  let effectiveSteadyDriveV: number | null = null;
  let denominatorConditionRatio: number | null = null;
  let rawUnclampedTPlus: number | null = null;

  if (
    deltaVEffV > 0 &&
    Number.isFinite(i0EffA) &&
    Number.isFinite(issEffA) &&
    i0EffA > 0 &&
    issEffA > 0 &&
    r0Ohm !== null &&
    rssOhm !== null
  ) {
    effectiveInitialDriveV = deltaVEffV - i0EffA * r0Ohm;
    effectiveSteadyDriveV = deltaVEffV - issEffA * rssOhm;
    denominatorConditionRatio = effectiveSteadyDriveV / deltaVEffV;

    const denom = i0EffA * effectiveSteadyDriveV;
    if (Math.abs(denom) > 0) {
      const rawVal = (issEffA * effectiveInitialDriveV) / denom;
      if (Number.isFinite(rawVal)) {
        rawUnclampedTPlus = rawVal;
      }
    }

    if (effectiveInitialDriveV <= 0 || effectiveSteadyDriveV <= 0) {
      qcStatus = elevateStatus(qcStatus, 'rejected');
      pushUniqueCode(qcCodes, 'interfacial_drop_exceeds_bias');
      diagnostics.push(
        `欧姆坍塌拒判：界面压降超过外加偏压（ΔV - I_0·R_0 = ${(effectiveInitialDriveV * 1000).toFixed(3)} mV，ΔV - I_ss·R_ss = ${(effectiveSteadyDriveV * 1000).toFixed(3)} mV）；请核对电流单位、偏压幅值与 EIS 等效电路模型。`,
      );
    } else if (denominatorConditionRatio < MIN_DENOMINATOR_CONDITION_RATIO) {
      qcStatus = elevateStatus(qcStatus, 'rejected');
      pushUniqueCode(qcCodes, 'ill_conditioned_denominator');
      diagnostics.push(
        `病态分母拒判：(ΔV - I_ss·R_ss) / ΔV = ${(denominatorConditionRatio * 100).toFixed(2)}% < 2.0%，界面阻抗压降几乎吞没全部偏压，微小测量误差将导致迁移数剧烈发散。`,
      );
    } else if (rawUnclampedTPlus !== null && (rawUnclampedTPlus <= 0 || rawUnclampedTPlus >= 1)) {
      qcStatus = elevateStatus(qcStatus, 'rejected');
      pushUniqueCode(qcCodes, 'unphysical_t_plus_out_of_unit_interval');
      diagnostics.push(
        `非物理迁移数拒判：原始未钳制计算值 t_{+,BV} = ${rawUnclampedTPlus.toFixed(4)} 超出物理区间 (0, 1)（系统严禁截断钳制），常见原因为极化期间界面钝化层剧烈增厚、寄生副反应电流或 I_0 低估。`,
      );
    }
  }

  const tPlusBv =
    qcStatus === 'rejected' || rawUnclampedTPlus === null ? null : rawUnclampedTPlus;

  return {
    tPlusBv,
    rawUnclampedTPlus,
    tPlusIdeal,
    idealReferenceLabel: IDEAL_RATIO_REFERENCE_LABEL,
    deltaVEffV,
    polaritySign,
    i0EffA: Number.isFinite(i0EffA) ? i0EffA : 0,
    issEffA: Number.isFinite(issEffA) ? issEffA : 0,
    r0Ohm,
    rssOhm,
    rb0Ohm,
    rbSsOhm,
    i0OhmicCeilingA,
    i0OhmicRelativeDeviation,
    effectiveInitialDriveV,
    effectiveSteadyDriveV,
    denominatorConditionRatio,
    qcStatus,
    qcCodes,
    diagnostics,
  };
}

export function createDefaultTransferenceConfig(
  dataset?: Pick<CaTransientDataset, 'detectedDeltaVMv' | 'defaultPairedResistances'> | null,
): TransferenceAnalysisConfig {
  const detectedMv = dataset?.detectedDeltaVMv;
  const paired = dataset?.defaultPairedResistances ?? null;
  const deltaVMv =
    typeof detectedMv === 'number' && Number.isFinite(detectedMv) && Math.abs(detectedMv) > 0
      ? detectedMv
      : paired !== null
        ? 10
        : null;
  return {
    deltaVMv,
    resistanceSource: 'manual',
    manualR0Ohm: paired?.r0Ohm ?? null,
    manualRssOhm: paired?.rssOhm ?? null,
    manualRb0Ohm: paired?.rb0Ohm ?? null,
    manualRbSsOhm: paired?.rbSsOhm ?? null,
    beforeEisKey: null,
    afterEisKey: null,
    interfacialResistanceMode: 'total_interfacial',
    i0Mode: 'header_or_first_sample',
    manualI0Ma: null,
    ssWindowStartS: null,
    ssWindowEndS: null,
    ssTailFraction: 0.15,
  };
}

function emptyLogDecayTrace(): LogDecayDiagnosticTrace {
  return {
    timeS: [],
    lnDeltaCurrent: [],
    usedInRegression: [],
    fitSlopePerS: null,
    fitInterceptLnA: null,
    fitRSquared: null,
    fitTauS: null,
    extrapolatedI0EffA: null,
  };
}

/**
 * Full transient potentiostatic polarization + EIS/manual resistance Bruce–Vincent analyzer.
 */
export function analyzeTransferenceTransient(
  dataset: CaTransientDataset,
  configOverrides?: Partial<TransferenceAnalysisConfig>,
  eisPair?: TransferenceEisPairInput | null,
): TransferenceAnalysisResult {
  const config: TransferenceAnalysisConfig = {
    ...createDefaultTransferenceConfig(dataset),
    ...configOverrides,
  };

  const qcCodes: TransferenceQcCode[] = [];
  const diagnostics: string[] = [];
  let preQcStatus: TransferenceQcStatus = 'pass';

  const rawDeltaVV =
    config.deltaVMv !== null && Number.isFinite(config.deltaVMv)
      ? config.deltaVMv * 1e-3
      : Number.NaN;
  const firstFiniteCurrent = dataset.currentA.find((c) => Number.isFinite(c) && c !== 0) ?? 1;
  const polaritySign: 1 | -1 = Number.isFinite(rawDeltaVV)
    ? rawDeltaVV < 0
      ? -1
      : 1
    : firstFiniteCurrent < 0
      ? -1
      : 1;

  const nTotal = Math.min(dataset.timeS.length, dataset.currentA.length);
  const normalizedCurrentA = new Array<number>(nTotal);
  const validIndices: number[] = [];
  for (let i = 0; i < nTotal; i += 1) {
    const t = dataset.timeS[i];
    const cur = dataset.currentA[i] * polaritySign;
    normalizedCurrentA[i] = cur;
    if (Number.isFinite(t) && Number.isFinite(cur) && t >= dataset.stepOnsetTimeS - 1e-9) {
      validIndices.push(i);
    }
  }

  let r0Ohm: number | null = config.manualR0Ohm;
  let rssOhm: number | null = config.manualRssOhm;
  let rb0Ohm: number | null = config.manualRb0Ohm;
  let rbSsOhm: number | null = config.manualRbSsOhm;
  let beforeFormula: string | null = config.resistanceSource === 'manual' ? '手动输入 R_0' : null;
  let afterFormula: string | null = config.resistanceSource === 'manual' ? '手动输入 R_ss' : null;

  if (config.resistanceSource === 'eis_pair') {
    const extracted = extractEisResistancePair(
      eisPair ?? {
        beforeFit: null,
        afterFit: null,
        beforeMissingSpectrum: true,
        afterMissingSpectrum: true,
        interfacialMode: config.interfacialResistanceMode,
      },
    );
    r0Ohm = extracted.r0Ohm;
    rssOhm = extracted.rssOhm;
    rb0Ohm = extracted.rb0Ohm;
    rbSsOhm = extracted.rbSsOhm;
    beforeFormula = extracted.beforeFormula;
    afterFormula = extracted.afterFormula;
    for (let i = 0; i < extracted.qcCodes.length; i += 1) {
      const code = extracted.qcCodes[i];
      pushUniqueCode(qcCodes, code);
      if (
        code === 'missing_eis_fit' ||
        code === 'stale_eis_fit' ||
        code === 'eis_fit_failed' ||
        code === 'blocking_or_missing_interfacial_resistance' ||
        code === 'identical_eis_pair_selected'
      ) {
        preQcStatus = elevateStatus(preQcStatus, 'rejected');
      } else {
        preQcStatus = elevateStatus(preQcStatus, 'review');
      }
    }
    for (let i = 0; i < extracted.diagnostics.length; i += 1) {
      diagnostics.push(extracted.diagnostics[i]);
    }
  }

  if (validIndices.length < MIN_STEADY_STATE_POINTS) {
    preQcStatus = elevateStatus(preQcStatus, 'rejected');
    pushUniqueCode(qcCodes, 'insufficient_transient_points');
    diagnostics.push(
      `极化曲线有效采样点不足 (${validIndices.length} < ${MIN_STEADY_STATE_POINTS})，无法执行稳态与迁移数评估。`,
    );
    return {
      datasetId: dataset.datasetId,
      fileName: dataset.fileName,
      resistanceSource: config.resistanceSource,
      interfacialResistanceMode: config.interfacialResistanceMode,
      beforeFormula,
      afterFormula,
      i0Mode: config.i0Mode,
      i0Source: 'unavailable',
      i0SampleTimeS: null,
      firstSampleDelayS: 0,
      steadyStateAudit: null,
      logDecayTrace: emptyLogDecayTrace(),
      normalizedCurrentA,
      tPlusBv: null,
      rawUnclampedTPlus: null,
      tPlusIdeal: null,
      idealReferenceLabel: IDEAL_RATIO_REFERENCE_LABEL,
      deltaVEffV: Number.isFinite(rawDeltaVV) ? Math.abs(rawDeltaVV) : 0,
      polaritySign,
      i0EffA: 0,
      issEffA: 0,
      r0Ohm: finiteNonNegativeOrNull(r0Ohm),
      rssOhm: finiteNonNegativeOrNull(rssOhm),
      rb0Ohm: finitePositiveOrNull(rb0Ohm),
      rbSsOhm: finitePositiveOrNull(rbSsOhm),
      i0OhmicCeilingA: null,
      i0OhmicRelativeDeviation: null,
      effectiveInitialDriveV: null,
      effectiveSteadyDriveV: null,
      denominatorConditionRatio: null,
      qcStatus: preQcStatus,
      qcCodes,
      diagnostics,
    };
  }

  let firstNonZeroIdx = -1;
  for (let k = 0; k < validIndices.length; k += 1) {
    const idx = validIndices[k];
    if (Math.abs(normalizedCurrentA[idx]) > 1e-15) {
      firstNonZeroIdx = idx;
      break;
    }
  }
  const firstSampleIdx = firstNonZeroIdx >= 0 ? firstNonZeroIdx : validIndices[0];
  const firstSampleTimeS = dataset.timeS[firstSampleIdx];
  const firstSampleDelayS = Math.max(0, firstSampleTimeS - dataset.stepOnsetTimeS);

  if (firstSampleDelayS > INITIAL_SAMPLING_DELAY_REVIEW_S) {
    preQcStatus = elevateStatus(preQcStatus, 'review');
    pushUniqueCode(qcCodes, 'coarse_initial_sampling');
    diagnostics.push(
      `首点采样延迟 t_1 - t_0 = ${firstSampleDelayS.toFixed(2)} s > 2.0 s，可能漏采初始极化尖峰电流 I_0，建议启用短时 ln|I - I_ss| 外推或核对仪器初始电流。`,
    );
  }

  const tFirstAll = dataset.timeS[validIndices[0]];
  const tLastAll = dataset.timeS[validIndices[validIndices.length - 1]];
  const totalSpanS = Math.max(0, tLastAll - dataset.stepOnsetTimeS);
  const tailFrac = Math.min(
    0.5,
    Math.max(0.05, Number.isFinite(config.ssTailFraction) ? config.ssTailFraction : 0.15),
  );

  const rawWinStart =
    config.ssWindowStartS !== null && Number.isFinite(config.ssWindowStartS)
      ? config.ssWindowStartS
      : dataset.stepOnsetTimeS + totalSpanS * (1 - tailFrac);
  const rawWinEnd =
    config.ssWindowEndS !== null && Number.isFinite(config.ssWindowEndS)
      ? config.ssWindowEndS
      : tLastAll;
  const winStartS = Math.max(tFirstAll, Math.min(rawWinStart, rawWinEnd));
  const winEndS = Math.min(tLastAll, Math.max(rawWinStart, rawWinEnd));

  const winT: number[] = [];
  const winI: number[] = [];
  for (let k = 0; k < validIndices.length; k += 1) {
    const idx = validIndices[k];
    const t = dataset.timeS[idx];
    if (t >= winStartS - 1e-9 && t <= winEndS + 1e-9) {
      winT.push(t);
      winI.push(normalizedCurrentA[idx]);
    }
  }

  let steadyStateAudit: SteadyStateWindowAudit | null = null;
  let issRawA = 0;

  if (winT.length < MIN_STEADY_STATE_POINTS) {
    preQcStatus = elevateStatus(preQcStatus, 'rejected');
    pushUniqueCode(qcCodes, 'insufficient_steady_state_points');
    diagnostics.push(
      `稳态时间窗口 [${winStartS.toFixed(1)} s, ${winEndS.toFixed(1)} s] 内采样点不足 (${winT.length} < ${MIN_STEADY_STATE_POINTS})，请放宽稳态窗口范围。`,
    );
    if (winI.length > 0) issRawA = mean(winI) * polaritySign;
  } else {
    const meanIssEff = mean(winI);
    issRawA = meanIssEff * polaritySign;
    let varAcc = 0;
    for (let i = 0; i < winI.length; i += 1) {
      const d = winI[i] - meanIssEff;
      varAcc += d * d;
    }
    const stdCurrentA = winI.length > 1 ? Math.sqrt(varAcc / (winI.length - 1)) : 0;
    const absMean = Math.abs(meanIssEff);
    const rsd = absMean > 0 ? stdCurrentA / absMean : Number.POSITIVE_INFINITY;
    const reg = linearRegression(winT, winI);
    const slopeAmpPerS = reg ? reg.slope : 0;
    const rSq = reg ? reg.rSquared : 0;
    const windowSpanS = Math.max(0, winT[winT.length - 1] - winT[0]);
    const relativeDrift =
      absMean > 0 ? (Math.abs(slopeAmpPerS) * windowSpanS) / absMean : Number.POSITIVE_INFINITY;

    steadyStateAudit = {
      windowStartS: winT[0],
      windowEndS: winT[winT.length - 1],
      windowSpanS,
      pointCount: winT.length,
      meanCurrentEffA: meanIssEff,
      stdCurrentA,
      rsd,
      slopeAmpPerS,
      rSquared: rSq,
      relativeDrift,
    };

    if (relativeDrift > SS_DRIFT_REJECT_THRESHOLD) {
      preQcStatus = elevateStatus(preQcStatus, 'rejected');
      pushUniqueCode(qcCodes, 'steady_state_not_reached');
      diagnostics.push(
        `未达稳态拒判：稳态窗口相对漂移 |dI/dt|·Δt / |I_ss| = ${(relativeDrift * 100).toFixed(2)}% > 15.0%，极化电流仍在明显衰减，请延长极化时间或调整末端稳态窗口。`,
      );
    } else if (relativeDrift > SS_DRIFT_REVIEW_THRESHOLD) {
      preQcStatus = elevateStatus(preQcStatus, 'review');
      pushUniqueCode(qcCodes, 'moderate_steady_state_drift');
      diagnostics.push(
        `稳态窗口存在轻度漂移 ${(relativeDrift * 100).toFixed(2)}% (3%–15%)，建议核查极化时间是否充分。`,
      );
    }

    if (rsd > SS_RSD_REVIEW_THRESHOLD) {
      preQcStatus = elevateStatus(preQcStatus, 'review');
      pushUniqueCode(qcCodes, 'noisy_steady_state_plateau');
      diagnostics.push(
        `稳态平台电流噪声偏大 (RSD = ${(rsd * 100).toFixed(2)}% > 8.0%)，建议检查微电流屏蔽或恒电位仪电流量程。`,
      );
    }
  }

  const issEffRef = steadyStateAudit ? steadyStateAudit.meanCurrentEffA : issRawA * polaritySign;
  const firstSampleEffA = normalizedCurrentA[firstSampleIdx];
  const initialExcessA = Math.max(0, firstSampleEffA - issEffRef);

  const diagTimeS: number[] = [];
  const diagLnDelta: number[] = [];
  const diagUsed: boolean[] = [];
  const fitX: number[] = [];
  const fitY: number[] = [];

  const maxFitPoints = Math.max(6, Math.min(35, Math.floor(validIndices.length * 0.2)));
  let candidateChecked = 0;

  for (let k = 0; k < validIndices.length; k += 1) {
    const idx = validIndices[k];
    if (idx < firstSampleIdx) continue;
    const t = dataset.timeS[idx];
    if (t > winStartS) break;
    const delta = normalizedCurrentA[idx] - issEffRef;
    const absDelta = Math.abs(delta);
    if (absDelta <= 1e-15) continue;

    const dtRel = t - dataset.stepOnsetTimeS;
    const lnVal = Math.log(absDelta);
    const inEarlyDecay =
      delta > 0 &&
      initialExcessA > 0 &&
      delta >= initialExcessA * 0.12 &&
      candidateChecked < maxFitPoints;
    candidateChecked += 1;

    diagTimeS.push(dtRel);
    diagLnDelta.push(lnVal);
    diagUsed.push(inEarlyDecay);
    if (inEarlyDecay) {
      fitX.push(dtRel);
      fitY.push(Math.log(delta));
    }
  }

  let fitSlopePerS: number | null = null;
  let fitInterceptLnA: number | null = null;
  let fitRSquared: number | null = null;
  let fitTauS: number | null = null;
  let extrapolatedI0EffA: number | null = null;

  if (fitX.length >= 3) {
    const logReg = linearRegression(fitX, fitY);
    if (logReg && Number.isFinite(logReg.slope) && Number.isFinite(logReg.intercept)) {
      fitSlopePerS = logReg.slope;
      fitInterceptLnA = logReg.intercept;
      fitRSquared = logReg.rSquared;
      if (logReg.slope < -1e-12) {
        fitTauS = -1 / logReg.slope;
        const expIntercept = Math.exp(Math.min(50, logReg.intercept));
        if (Number.isFinite(expIntercept) && issEffRef > 0) {
          extrapolatedI0EffA = issEffRef + expIntercept;
        }
      }
    }
  }

  const logDecayTrace: LogDecayDiagnosticTrace = {
    timeS: diagTimeS,
    lnDeltaCurrent: diagLnDelta,
    usedInRegression: diagUsed,
    fitSlopePerS,
    fitInterceptLnA,
    fitRSquared,
    fitTauS,
    extrapolatedI0EffA,
  };

  let i0RawA = 0;
  let i0Source: InitialCurrentSource = 'first_sample';
  let i0SampleTimeS: number | null = firstSampleTimeS;

  if (config.manualI0Ma !== null && Number.isFinite(config.manualI0Ma) && config.manualI0Ma !== 0) {
    i0RawA = config.manualI0Ma * 1e-3;
    i0Source = 'manual_override';
    i0SampleTimeS = dataset.stepOnsetTimeS;
  } else if (config.i0Mode === 'short_time_log_extrapolation') {
    if (extrapolatedI0EffA !== null && extrapolatedI0EffA > 0) {
      i0RawA = extrapolatedI0EffA * polaritySign;
      i0Source = 'short_time_log_extrapolation';
      i0SampleTimeS = dataset.stepOnsetTimeS;
      if (fitRSquared !== null && fitRSquared < 0.85) {
        preQcStatus = elevateStatus(preQcStatus, 'review');
        pushUniqueCode(qcCodes, 'log_extrapolation_degraded');
        diagnostics.push(
          `短时 ln|I - I_ss| 线性外推决定系数偏低 (R² = ${fitRSquared.toFixed(3)} < 0.85)，可能存在双时间常数弛豫，请复核外推初值 I_0。`,
        );
      }
    } else {
      i0RawA = dataset.currentA[firstSampleIdx];
      i0Source = 'first_sample';
      i0SampleTimeS = firstSampleTimeS;
      preQcStatus = elevateStatus(preQcStatus, 'review');
      pushUniqueCode(qcCodes, 'log_extrapolation_degraded');
      diagnostics.push(
        '前段电流未呈现单调指数衰减，无法执行 ln|I - I_ss| 反推 t→t_0+，已回退采用首个有效采样点。',
      );
    }
  } else if (
    dataset.headerInitialCurrentA !== null &&
    Number.isFinite(dataset.headerInitialCurrentA) &&
    Math.abs(dataset.headerInitialCurrentA) > 1e-15
  ) {
    i0RawA = dataset.headerInitialCurrentA;
    i0Source = 'instrument_header';
    i0SampleTimeS = dataset.stepOnsetTimeS;
  } else {
    i0RawA = dataset.currentA[firstSampleIdx];
    i0Source = 'first_sample';
    i0SampleTimeS = firstSampleTimeS;
  }

  if (
    config.resistanceSource === 'eis_pair' &&
    (r0Ohm === null ||
      rssOhm === null ||
      qcCodes.includes('stale_eis_fit') ||
      qcCodes.includes('missing_eis_fit') ||
      qcCodes.includes('eis_fit_failed') ||
      qcCodes.includes('blocking_or_missing_interfacial_resistance'))
  ) {
    const i0EffOnly = i0RawA * polaritySign;
    const issEffOnly = issRawA * polaritySign;
    const idealOnly = i0EffOnly > 0 && issEffOnly > 0 ? issEffOnly / i0EffOnly : null;
    return {
      datasetId: dataset.datasetId,
      fileName: dataset.fileName,
      resistanceSource: config.resistanceSource,
      interfacialResistanceMode: config.interfacialResistanceMode,
      beforeFormula,
      afterFormula,
      i0Mode: config.i0Mode,
      i0Source,
      i0SampleTimeS,
      firstSampleDelayS,
      steadyStateAudit,
      logDecayTrace,
      normalizedCurrentA,
      tPlusBv: null,
      rawUnclampedTPlus: null,
      tPlusIdeal: idealOnly,
      idealReferenceLabel: IDEAL_RATIO_REFERENCE_LABEL,
      deltaVEffV: Number.isFinite(rawDeltaVV) ? Math.abs(rawDeltaVV) : 0,
      polaritySign,
      i0EffA: Number.isFinite(i0EffOnly) ? i0EffOnly : 0,
      issEffA: Number.isFinite(issEffOnly) ? issEffOnly : 0,
      r0Ohm: null,
      rssOhm: null,
      rb0Ohm: finitePositiveOrNull(rb0Ohm),
      rbSsOhm: finitePositiveOrNull(rbSsOhm),
      i0OhmicCeilingA: null,
      i0OhmicRelativeDeviation: null,
      effectiveInitialDriveV: null,
      effectiveSteadyDriveV: null,
      denominatorConditionRatio: null,
      qcStatus: 'rejected',
      qcCodes,
      diagnostics,
    };
  }

  const core = evaluateBruceVincentCore({
    deltaVMv: config.deltaVMv ?? Number.NaN,
    i0A: i0RawA,
    issA: issRawA,
    r0Ohm,
    rssOhm,
    rb0Ohm,
    rbSsOhm,
  });

  const mergedStatus = elevateStatus(preQcStatus, core.qcStatus);
  for (let i = 0; i < core.qcCodes.length; i += 1) pushUniqueCode(qcCodes, core.qcCodes[i]);
  for (let i = 0; i < core.diagnostics.length; i += 1) diagnostics.push(core.diagnostics[i]);

  return {
    ...core,
    tPlusBv: mergedStatus === 'rejected' ? null : core.tPlusBv,
    qcStatus: mergedStatus,
    qcCodes,
    diagnostics,
    datasetId: dataset.datasetId,
    fileName: dataset.fileName,
    resistanceSource: config.resistanceSource,
    interfacialResistanceMode: config.interfacialResistanceMode,
    beforeFormula,
    afterFormula,
    i0Mode: config.i0Mode,
    i0Source,
    i0SampleTimeS,
    firstSampleDelayS,
    steadyStateAudit,
    logDecayTrace,
    normalizedCurrentA,
  };
}
