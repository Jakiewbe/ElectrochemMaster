import { linearRegression, mean, median } from '../math/statistics';
import {
  DEFAULT_PITT_ANALYSIS_CONFIG,
  FARADAY_CONSTANT_C_PER_MOL,
  PITT_ALGORITHM_VERSION,
  convertPittAreaToM2,
  convertPittConcentrationToMolPerM3,
  convertPittThicknessToMeters,
  type PittAnalysisConfig,
  type PittAnalysisResult,
  type PittBackgroundAudit,
  type PittCrossModalStepPoint,
  type PittDataset,
  type PittLongTimeFitDetail,
  type PittQcFlag,
  type PittQcStatus,
  type PittShortTimeFitDetail,
  type PittStepAnalysisResult,
  type PittStepData,
  type PittStepTransientDiagnostics,
} from './types';

const QC_MESSAGE_BY_FLAG: Record<PittQcFlag, string> = {
  invalid_or_missing_thickness:
    '未提供有效薄膜扩散特征厚度 L (L > 0)：已保留短/长时回归斜率诊断，拒算扩散系数 D_short 与 D_long。',
  insufficient_step_points: '当前电位阶跃有效正时间采样点不足 (< 5)，无法执行可靠扩散拟合。',
  non_positive_faradaic_charge: '法拉第积分电量 |ΔQ| <= 0，无法由 Cottrell 方程反演短时扩散系数。',
  incomplete_step_relaxation:
    '步末电流仍高于峰值电流的 5% (未完全弛豫)：积分电量 |ΔQ_int| 小于平衡总电量 |ΔQ_∞|，会导致短时 D_short 偏高。',
  tail_not_steady_background_skipped:
    '末尾窗口未达到近零斜率稳态或 |I_end| > 2% |I_peak|，已拒绝盲目扣除末点电流以防截断伪影。',
  rc_spike_skipped: '已自动识别并跳过阶跃初期双电层 RC 充放电电流尖峰，仅在平坦 Cottrell 区提取斜率 M。',
  ohmic_rise_skipped: '已自动跳过阶跃初期欧姆/界面电荷转移受限上升段，在 I·τ^(1/2) 平台区提取 M。',
  short_time_exceeds_cottrell_regime:
    '短时拟合窗口上界无量纲时间 θ_max,short = D_short·τ_max / L² > 0.20，超出半无限 Cottrell 线性区。',
  low_cottrell_plateau_stability: '短时窗口内 I·τ^(1/2) 平台离散度偏高，建议核查采样间隔或调整短时窗口。',
  missing_concentration_increment_params:
    '已选浓度增量模式但缺少有效电极面积 A > 0、电子数 n > 0 或步浓度增量 |Δc| > 0，无法计算 D_short。',
  step_truncated_before_eigenmode:
    '阶跃提前截断，尚未脱离 τ^(-1/2) 半无限扩散进入单指数第一本征模区 (θ < 0.12)，严格拒算 D_long。',
  low_eigenmode_linearity: '长时 ln|I_F|–τ 线性度不足或斜率非负，不满足第一本征模单指数衰减条件。',
  eigenmode_transition_regime:
    '长时拟合起点位于高阶模衰减过渡区 (0.08 <= θ_min,long < 0.12)，建议延长弛豫时间以消除高阶项残余。',
  short_long_diffusivity_mismatch:
    '短时 D_short 与长时 D_long 比值偏离超过 3 倍，提示可能存在界面欧姆受限 (有限 Biot 数) 或两相相变边界移动。',
};

function mergeQcStatus(a: PittQcStatus, b: PittQcStatus): PittQcStatus {
  if (a === 'rejected' || b === 'rejected') return 'rejected';
  if (a === 'review' || b === 'review') return 'review';
  return 'pass';
}

function addUniqueFlag(flags: PittQcFlag[], flag: PittQcFlag): void {
  if (!flags.includes(flag)) flags.push(flag);
}

function buildAnchorIndices(count: number, maxAnchors = 64): number[] {
  if (count <= 0) return [];
  if (count <= maxAnchors) {
    const all: number[] = [];
    for (let i = 0; i < count; i += 1) all.push(i);
    return all;
  }
  const set = new Set<number>();
  const earlyCap = Math.min(16, count - 1);
  for (let i = 0; i <= earlyCap; i += 1) set.add(i);
  const logSlots = Math.floor((maxAnchors - earlyCap) * 0.55);
  const logMax = Math.log(count - 1);
  for (let s = 1; s <= logSlots; s += 1) {
    const idx = Math.min(count - 1, Math.max(0, Math.round(Math.exp((logMax * s) / logSlots))));
    set.add(idx);
  }
  const linSlots = Math.max(8, maxAnchors - set.size);
  for (let s = 0; s <= linSlots; s += 1) {
    const idx = Math.min(count - 1, Math.round(((count - 1) * s) / linSlots));
    set.add(idx);
  }
  return [...set].sort((a, b) => a - b);
}

function sliceDecimated(arr: readonly number[], start: number, end: number, maxSamples = 192): number[] {
  const span = end - start + 1;
  if (span <= 0) return [];
  const stride = span > maxSamples ? Math.max(1, Math.floor(span / maxSamples)) : 1;
  const out: number[] = [];
  for (let i = start; i <= end; i += stride) out.push(arr[i]);
  if (out[out.length - 1] !== arr[end]) out.push(arr[end]);
  return out;
}

function integrateTrapezoidRaw(tauS: readonly number[], currentA: readonly number[]): number {
  const n = tauS.length;
  if (n === 0) return 0;
  let q = tauS[0] > 0 ? currentA[0] * tauS[0] : 0;
  for (let i = 0; i < n - 1; i += 1) {
    const dt = tauS[i + 1] - tauS[i];
    if (dt > 0) q += 0.5 * (currentA[i] + currentA[i + 1]) * dt;
  }
  return q;
}

function estimateInitialSpikeSkipIndex(
  tauS: readonly number[],
  rawCurrentA: readonly number[],
  endSignedA: number,
): number {
  const n = tauS.length;
  if (n < 8) return 0;
  const checkEnd = Math.min(n - 1, Math.max(7, Math.floor(n * 0.35)));
  const refYs: number[] = [];
  for (let i = Math.min(3, checkEnd); i <= checkEnd; i += 1) {
    if (tauS[i] > 0) {
      refYs.push(Math.abs(rawCurrentA[i] - endSignedA) * Math.sqrt(tauS[i]));
    }
  }
  if (refYs.length < 3) return 0;
  const refM = median(refYs);
  if (!(refM > 0)) return 0;
  let skip = 0;
  const maxSkip = Math.min(6, Math.floor(n * 0.2));
  while (skip < maxSkip && tauS[skip] > 0) {
    const yCur = Math.abs(rawCurrentA[skip] - endSignedA) * Math.sqrt(tauS[skip]);
    if (yCur > 1.25 * refM) skip += 1;
    else break;
  }
  return skip;
}

function auditStepBackground(
  tauS: readonly number[],
  rawCurrentA: readonly number[],
  mode: PittAnalysisConfig['backgroundMode'],
  manualBgA: number | null,
  flags: PittQcFlag[],
): PittBackgroundAudit {
  const n = tauS.length;
  const endCount = Math.max(1, Math.min(5, Math.floor(n * 0.08) || 1));
  const rawEndSlice: number[] = [];
  for (let i = Math.max(0, n - endCount); i < n; i += 1) rawEndSlice.push(rawCurrentA[i]);
  const rawEndSignedA = rawEndSlice.length > 0 ? median(rawEndSlice) : 0;
  const rawEndAbsA = Math.abs(rawEndSignedA);

  const initSkip = estimateInitialSpikeSkipIndex(tauS, rawCurrentA, rawEndSignedA);
  let rawPeakAbsA = 0;
  for (let i = initSkip; i < n; i += 1) {
    const a = Math.abs(rawCurrentA[i]);
    if (a > rawPeakAbsA) rawPeakAbsA = a;
  }
  if (rawPeakAbsA === 0) {
    for (let i = 0; i < n; i += 1) {
      const a = Math.abs(rawCurrentA[i]);
      if (a > rawPeakAbsA) rawPeakAbsA = a;
    }
  }

  const tauSpan = n >= 2 ? tauS[n - 1] - tauS[0] : 0;
  const tailCutoffTau = n >= 2 ? tauS[n - 1] - 0.12 * tauSpan : 0;
  let tailStartIdx = Math.max(0, n - Math.max(5, Math.floor(n * 0.12)));
  for (let i = n - 1; i >= 0; i -= 1) {
    if (tauS[i] >= tailCutoffTau) tailStartIdx = i;
    else break;
  }
  if (n - tailStartIdx < 5 && n >= 5) tailStartIdx = n - 5;

  let tailSlopeAPerS: number | null = null;
  let tailIsSteady = false;
  if (n - tailStartIdx >= 5) {
    const tX = sliceDecimated(tauS, tailStartIdx, n - 1, 128);
    const tY = sliceDecimated(rawCurrentA, tailStartIdx, n - 1, 128);
    const reg = linearRegression(tX, tY);
    if (reg) {
      tailSlopeAPerS = reg.slope;
      const tailWinSpan = Math.max(1e-9, tauS[n - 1] - tauS[tailStartIdx]);
      const driftAcrossTail = Math.abs(reg.slope) * tailWinSpan;
      // On any zero-background Faradaic transient, relative drift over the last 12% of tau is >= (0.88^-0.5 - 1) = 6.60%;
      // <= 5.0% accepts flat steady leakage currents (e.g. 5 uA) while never subtracting unrelaxed Faradaic tails.
      const nearZeroSlope = rawEndAbsA > 0 && driftAcrossTail <= 0.05 * rawEndAbsA;
      tailIsSteady = nearZeroSlope && rawEndAbsA <= 0.02 * rawPeakAbsA;
    }
  }

  let appliedBackgroundCurrentA = 0;
  let subtractionApplied = false;
  if (mode === 'manual' && manualBgA !== null && Number.isFinite(manualBgA)) {
    appliedBackgroundCurrentA = manualBgA;
    subtractionApplied = Math.abs(manualBgA) > 0;
  } else if (mode === 'auto_tail_steady') {
    if (tailIsSteady && rawEndAbsA <= 0.02 * rawPeakAbsA) {
      appliedBackgroundCurrentA = rawEndSignedA;
      subtractionApplied = Math.abs(rawEndSignedA) > 0;
    } else {
      addUniqueFlag(flags, 'tail_not_steady_background_skipped');
    }
  }

  let iPeakAbsA = 0;
  for (let i = initSkip; i < n; i += 1) {
    const a = Math.abs(rawCurrentA[i] - appliedBackgroundCurrentA);
    if (a > iPeakAbsA) iPeakAbsA = a;
  }
  if (iPeakAbsA === 0) {
    for (let i = 0; i < n; i += 1) {
      const a = Math.abs(rawCurrentA[i] - appliedBackgroundCurrentA);
      if (a > iPeakAbsA) iPeakAbsA = a;
    }
  }
  const corrEndSlice: number[] = [];
  for (let i = Math.max(0, n - endCount); i < n; i += 1) {
    corrEndSlice.push(rawCurrentA[i] - appliedBackgroundCurrentA);
  }
  const iEndSignedA = corrEndSlice.length > 0 ? median(corrEndSlice) : 0;
  const iEndAbsA = Math.abs(iEndSignedA);
  const endToPeakRatio = iPeakAbsA > 0 ? iEndAbsA / iPeakAbsA : 0;
  const incompleteRelaxation = n >= 3 && iPeakAbsA > 0 && endToPeakRatio > 0.05;
  if (incompleteRelaxation) addUniqueFlag(flags, 'incomplete_step_relaxation');

  return {
    mode,
    appliedBackgroundCurrentA,
    subtractionApplied,
    iPeakAbsA,
    iEndSignedA,
    iEndAbsA,
    endToPeakRatio,
    tailSlopeAPerS,
    tailIsSteady,
    incompleteRelaxation,
  };
}

interface SelectedWindow {
  startPos: number;
  endPos: number;
}

function searchAutoCottrellWindow(
  tauP: readonly number[],
  yP: readonly number[],
  lnTauP: readonly number[],
  maxTauCapS: number | null,
): SelectedWindow | null {
  const mPos = tauP.length;
  if (mPos < 3) return null;

  let effectiveLen = mPos;
  if (maxTauCapS !== null && Number.isFinite(maxTauCapS) && maxTauCapS > 0) {
    let capped = 0;
    for (let i = 0; i < mPos; i += 1) {
      if (tauP[i] <= maxTauCapS) capped = i + 1;
      else break;
    }
    if (capped >= 5) effectiveLen = capped;
    else return null;
  }

  const minPts = Math.min(5, effectiveLen);
  const anchors = buildAnchorIndices(effectiveLen, 64);
  const totalRatio = tauP[effectiveLen - 1] / Math.max(1e-12, tauP[0]);
  const needRatio = totalRatio >= 2.4 ? 1.55 : 1.0;

  let flatRefY = 0;
  for (let a = 0; a < anchors.length; a += 1) {
    const i0 = anchors[a];
    const i1 = Math.min(effectiveLen - 1, i0 + minPts - 1);
    if (i1 - i0 + 1 < minPts) continue;
    const xs = sliceDecimated(lnTauP, i0, i1, 32);
    const ys = sliceDecimated(yP, i0, i1, 32);
    const mu = mean(ys);
    if (!(mu > 0)) continue;
    const reg = linearRegression(xs, ys);
    const relSlope = reg ? Math.abs(reg.slope) / mu : 0;
    if (relSlope <= 0.15 && mu > flatRefY) flatRefY = mu;
  }
  if (!(flatRefY > 0)) {
    const halfSlice = yP.slice(0, Math.max(1, Math.ceil(effectiveLen * 0.5)));
    flatRefY = median(halfSlice);
  }

  let bestScore = Number.POSITIVE_INFINITY;
  let best: SelectedWindow | null = null;
  const tauFirst = Math.max(1e-12, tauP[0]);
  const tauLast = Math.max(tauFirst, tauP[mPos - 1]);

  for (let a = 0; a < anchors.length; a += 1) {
    const iStart = anchors[a];
    for (let b = a + 1; b < anchors.length; b += 1) {
      const iEnd = anchors[b];
      const count = iEnd - iStart + 1;
      if (count < minPts) continue;
      const ratio = tauP[iEnd] / Math.max(1e-12, tauP[iStart]);
      if (ratio < needRatio) continue;

      const ys = sliceDecimated(yP, iStart, iEnd, 96);
      const xs = sliceDecimated(lnTauP, iStart, iEnd, 96);
      const mu = mean(ys);
      if (!(mu > 0) || mu < 0.22 * flatRefY) continue;

      let sqSum = 0;
      for (let k = 0; k < ys.length; k += 1) {
        const rel = (ys[k] - mu) / mu;
        sqSum += rel * rel;
      }
      const relRms = Math.sqrt(sqSum / ys.length);
      const reg = linearRegression(xs, ys);
      const relLogSlope = reg ? Math.abs(reg.slope) / mu : 0;

      const spanBonus = 0.018 * Math.min(2.8, Math.log(Math.max(1, ratio)));
      const earlyTieBreak = 0.014 * Math.log(Math.max(1, tauP[iStart] / tauFirst));
      const latePenalty = 0.065 * (tauP[iEnd] / tauLast);
      const score = relRms * 2.2 + relLogSlope * 2.4 + earlyTieBreak + latePenalty - spanBonus;

      if (score < bestScore) {
        bestScore = score;
        best = { startPos: iStart, endPos: iEnd };
      }
    }
  }

  if (!best) {
    const fallbackEnd = Math.min(effectiveLen - 1, Math.max(minPts - 1, Math.floor(effectiveLen * 0.25)));
    return { startPos: 0, endPos: fallbackEnd };
  }
  return best;
}

function computeFaradaicChargeC(
  tauS: readonly number[],
  faradaicCurrentA: readonly number[],
  stepSign: 1 | -1,
  cottrellM: number | null,
  shortTauMinS: number | null,
  earlyArtifactKind: 'none' | 'rc_spike' | 'ohmic_rise',
): number {
  const n = tauS.length;
  if (n === 0) return 0;

  let q = 0;
  if (tauS[0] > 0) {
    const firstSameSign = faradaicCurrentA[0] * stepSign > 0;
    const y0 = Math.abs(faradaicCurrentA[0]) * Math.sqrt(tauS[0]);
    if (firstSameSign && cottrellM !== null && cottrellM > 0 && y0 >= 0.85 * cottrellM) {
      q += 2 * stepSign * cottrellM * Math.sqrt(tauS[0]);
    } else {
      q += faradaicCurrentA[0] * tauS[0];
    }
  }

  const capSpikeBeforeTau =
    earlyArtifactKind === 'rc_spike' && cottrellM !== null && cottrellM > 0 && shortTauMinS !== null
      ? shortTauMinS
      : -1;

  for (let i = 0; i < n - 1; i += 1) {
    const t0 = tauS[i];
    const t1 = tauS[i + 1];
    const dt = t1 - t0;
    if (!(dt > 0)) continue;

    let i0 = faradaicCurrentA[i];
    let i1 = faradaicCurrentA[i + 1];
    if (capSpikeBeforeTau > 0 && t0 < capSpikeBeforeTau) {
      if (t0 > 0) {
        const bound0 = cottrellM! / Math.sqrt(t0);
        if (i0 * stepSign > bound0) i0 = stepSign * bound0;
      }
      if (t1 > 0 && t1 <= capSpikeBeforeTau) {
        const bound1 = cottrellM! / Math.sqrt(t1);
        if (i1 * stepSign > bound1) i1 = stepSign * bound1;
      }
    }
    q += 0.5 * (i0 + i1) * dt;
  }

  return q;
}

function findCleanEigenmodeTailLength(
  posIndicesInStep: readonly number[],
  absIP: readonly number[],
  iPeakAbsA: number,
): { cleanCount: number; trimmedPoints: number } {
  const mPos = absIP.length;
  if (mPos < 5) return { cleanCount: mPos, trimmedPoints: 0 };

  let stopAt = mPos;
  for (let p = 5; p < mPos; p += 1) {
    const gap = posIndicesInStep[p] - posIndicesInStep[p - 1];
    if (gap >= 3 && absIP[p] < 0.02 * iPeakAbsA) {
      stopAt = p;
      break;
    }
  }

  while (stopAt >= 6 && absIP[stopAt - 1] < 0.02 * iPeakAbsA) {
    const cur = absIP[stopAt - 1];
    const prev1 = absIP[stopAt - 2];
    const prev2 = absIP[stopAt - 3];
    const quantFlat =
      Math.abs(cur - prev1) <= 1e-18 && Math.abs(prev1 - prev2) <= 1e-18;
    const noiseSpike = cur < 0.005 * iPeakAbsA && cur > 1.35 * prev1;
    if (quantFlat || noiseSpike) {
      stopAt -= 1;
    } else {
      break;
    }
  }

  return { cleanCount: stopAt, trimmedPoints: mPos - stopAt };
}

export function analyzePittStep(
  step: PittStepData,
  config: PittAnalysisConfig = DEFAULT_PITT_ANALYSIS_CONFIG,
): PittStepAnalysisResult {
  const flags: PittQcFlag[] = [];
  const thicknessM = convertPittThicknessToMeters(config.thicknessValue, config.thicknessUnit);
  if (thicknessM === null) {
    addUniqueFlag(flags, 'invalid_or_missing_thickness');
  }

  const override = config.stepOverrides[step.stepNumber];
  const shortTauMinOverride = override?.shortTauMinS ?? config.globalShortTauMinS;
  const shortTauMaxOverride = override?.shortTauMaxS ?? config.globalShortTauMaxS;
  const longTauMinOverride = override?.longTauMinS ?? config.globalLongTauMinS;
  const longTauMaxOverride = override?.longTauMaxS ?? config.globalLongTauMaxS;
  const manualBgOverride = override?.manualBackgroundCurrentA ?? config.manualBackgroundCurrentA;
  const effectiveBgMode =
    override?.manualBackgroundCurrentA !== undefined && override.manualBackgroundCurrentA !== null
      ? 'manual'
      : config.backgroundMode;

  const validTau: number[] = [];
  const validRawI: number[] = [];
  const nRaw = Math.min(step.tauS.length, step.currentA.length);
  for (let i = 0; i < nRaw; i += 1) {
    const tau = step.tauS[i];
    const cur = step.currentA[i];
    if (Number.isFinite(tau) && tau > 0 && Number.isFinite(cur)) {
      validTau.push(tau);
      validRawI.push(cur);
    }
  }

  const rawIntegratedChargeC = integrateTrapezoidRaw(validTau, validRawI);
  const backgroundAudit = auditStepBackground(
    validTau,
    validRawI,
    effectiveBgMode,
    manualBgOverride,
    flags,
  );

  const faradaicCurrentA: number[] = new Array<number>(validTau.length);
  for (let i = 0; i < validTau.length; i += 1) {
    faradaicCurrentA[i] = validRawI[i] - backgroundAudit.appliedBackgroundCurrentA;
  }
  const preliminaryFaradaicChargeC = integrateTrapezoidRaw(validTau, faradaicCurrentA);
  const stepSign: 1 | -1 =
    Math.abs(preliminaryFaradaicChargeC) > 1e-18
      ? preliminaryFaradaicChargeC >= 0
        ? 1
        : -1
      : step.deltaPotentialV >= 0
        ? 1
        : -1;
  const polarity: 'anodic' | 'cathodic' = stepSign > 0 ? 'anodic' : 'cathodic';

  const absFaradaicCurrentA: number[] = [];
  const invSqrtTau: number[] = [];
  const iSqrtTau: number[] = [];
  const lnAbsFaradaicCurrent: Array<number | null> = [];

  const posStepIdx: number[] = [];
  const tauP: number[] = [];
  const absIP: number[] = [];
  const invSqrtTauP: number[] = [];
  const yP: number[] = [];
  const lnTauP: number[] = [];
  const lnAbsIP: number[] = [];

  for (let i = 0; i < validTau.length; i += 1) {
    const tau = validTau[i];
    const iFar = faradaicCurrentA[i];
    const absI = Math.abs(iFar);
    const invSq = 1 / Math.sqrt(tau);
    const y = absI * Math.sqrt(tau);
    const sameSign = iFar * stepSign > 0;

    absFaradaicCurrentA.push(absI);
    invSqrtTau.push(invSq);
    iSqrtTau.push(y);
    lnAbsFaradaicCurrent.push(sameSign && absI > 0 ? Math.log(absI) : null);

    if (sameSign && absI > 0) {
      posStepIdx.push(i);
      tauP.push(tau);
      absIP.push(absI);
      invSqrtTauP.push(invSq);
      yP.push(y);
      lnTauP.push(Math.log(tau));
      lnAbsIP.push(Math.log(absI));
    }
  }

  const inShortWindow = new Array<boolean>(validTau.length).fill(false);
  const inLongWindow = new Array<boolean>(validTau.length).fill(false);

  if (tauP.length < 5) {
    addUniqueFlag(flags, 'insufficient_step_points');
    return {
      stepNumber: step.stepNumber, polarity, startPotentialV: step.startPotentialV,
      targetPotentialV: step.targetPotentialV, equilibriumPotentialV: step.equilibriumPotentialV,
      deltaPotentialV: step.deltaPotentialV, midPotentialV: step.midPotentialV, stepDurationS: step.stepDurationS,
      rawIntegratedChargeC, faradaicChargeC: rawIntegratedChargeC, effectiveDeltaQUsedC: null,
      chargeSourceUsed: config.shortTimeChargeMode, backgroundAudit,
      shortTime: {
        qcStatus: 'rejected', pointCount: tauP.length, tauMinS: null, tauMaxS: null, cottrellSlopeM: null,
        plateauMeanAsSqrt: null, plateauRelRms: null, olsSlopeAsSqrt: null, olsInterceptA: null, olsRSquared: null,
        thetaMaxShort: null, skippedEarlyPoints: 0, earlyArtifactKind: 'none', dShortM2PerS: null, dShortCm2PerS: null,
      },
      longTime: {
        qcStatus: 'rejected', pointCount: tauP.length, tauMinS: null, tauMaxS: null, slopeMPerS: null,
        interceptB0: null, rSquared: null, effectiveLogLogAlpha: null, cottrellRollOffRatio: null,
        thetaMinLong: null, thetaMaxLong: null, trimmedTailNoisePoints: 0, dLongM2PerS: null, dLongCm2PerS: null,
      },
      dShortM2PerS: null, dShortCm2PerS: null, dLongM2PerS: null, dLongCm2PerS: null, dLongOverDShortRatio: null,
      qcStatus: 'rejected', qcFlags: flags, qcMessages: flags.map((f) => QC_MESSAGE_BY_FLAG[f]),
      diagnostics: {
        tauS: validTau, invSqrtTau, faradaicCurrentA, absFaradaicCurrentA,
        iSqrtTau, lnAbsFaradaicCurrent, inShortWindow, inLongWindow,
      },
    };
  }

  // 1. Short-time Cottrell window selection & refinement
  const hasCustomShort =
    (shortTauMinOverride !== null && shortTauMinOverride !== undefined) ||
    (shortTauMaxOverride !== null && shortTauMaxOverride !== undefined);

  let shortSel: SelectedWindow | null = null;
  if (hasCustomShort) {
    const lo = shortTauMinOverride ?? 0;
    const hi = shortTauMaxOverride ?? Number.POSITIVE_INFINITY;
    let first = -1;
    let last = -1;
    for (let p = 0; p < tauP.length; p += 1) {
      if (tauP[p] >= lo && tauP[p] <= hi) {
        if (first === -1) first = p;
        last = p;
      }
    }
    if (first !== -1 && last - first + 1 >= 2) {
      shortSel = { startPos: first, endPos: last };
    }
  } else {
    shortSel = searchAutoCottrellWindow(tauP, yP, lnTauP, null);
  }

  const evalShortMetrics = (sel: SelectedWindow | null) => {
    if (!sel || sel.endPos - sel.startPos + 1 < 2) return null;
    const subY: number[] = [];
    const subInvSqrt: number[] = [];
    const subAbsI: number[] = [];
    for (let p = sel.startPos; p <= sel.endPos; p += 1) {
      subY.push(yP[p]);
      subInvSqrt.push(invSqrtTauP[p]);
      subAbsI.push(absIP[p]);
    }
    const plateauMean = mean(subY);
    let sq = 0;
    for (let k = 0; k < subY.length; k += 1) {
      const d = (subY[k] - plateauMean) / Math.max(1e-30, plateauMean);
      sq += d * d;
    }
    const plateauRelRms = Math.sqrt(sq / subY.length);
    const ols = linearRegression(subInvSqrt, subAbsI);
    const chosenM =
      config.cottrellEstimator === 'ols_inv_sqrt_tau' && ols && ols.slope > 0
        ? ols.slope
        : plateauMean;
    return {
      plateauMean,
      plateauRelRms,
      olsSlope: ols ? ols.slope : null,
      olsIntercept: ols ? ols.intercept : null,
      olsR2: ols ? ols.rSquared : null,
      chosenM: chosenM > 0 ? chosenM : null,
    };
  };

  let shortMetrics = evalShortMetrics(shortSel);

  let earlyArtifactKind: 'none' | 'rc_spike' | 'ohmic_rise' = 'none';
  if (shortSel && shortSel.startPos > 0 && shortMetrics?.chosenM) {
    const mVal = shortMetrics.chosenM;
    let maxEarlyY = 0;
    let minEarlyY = Number.POSITIVE_INFINITY;
    for (let p = 0; p < shortSel.startPos; p += 1) {
      if (yP[p] > maxEarlyY) maxEarlyY = yP[p];
      if (yP[p] < minEarlyY) minEarlyY = yP[p];
    }
    if (maxEarlyY > 1.2 * mVal) earlyArtifactKind = 'rc_spike';
    else if (minEarlyY < 0.8 * mVal) earlyArtifactKind = 'ohmic_rise';
  }

  let faradaicChargeC = computeFaradaicChargeC(
    validTau,
    faradaicCurrentA,
    stepSign,
    shortMetrics?.chosenM ?? null,
    shortSel ? tauP[shortSel.startPos] : null,
    earlyArtifactKind,
  );

  // Refine auto Cottrell window if initial theta_max_short > 0.12
  if (
    !hasCustomShort &&
    shortSel &&
    shortMetrics?.chosenM &&
    thicknessM !== null &&
    Math.abs(faradaicChargeC) > 0
  ) {
    const dShortInit =
      Math.PI * thicknessM * thicknessM * (shortMetrics.chosenM / Math.abs(faradaicChargeC)) ** 2;
    const thetaMaxInit = (dShortInit * tauP[shortSel.endPos]) / (thicknessM * thicknessM);
    if (thetaMaxInit > 0.12 && dShortInit > 0) {
      const tauCap = (0.1 * thicknessM * thicknessM) / dShortInit;
      const refined = searchAutoCottrellWindow(tauP, yP, lnTauP, tauCap);
      const refinedMetrics = evalShortMetrics(refined);
      if (refined && refinedMetrics && refinedMetrics.chosenM !== null) {
        const refinedM = refinedMetrics.chosenM;
        shortSel = refined;
        shortMetrics = refinedMetrics;
        earlyArtifactKind = 'none';
        if (shortSel.startPos > 0) {
          let maxEarlyY = 0;
          let minEarlyY = Number.POSITIVE_INFINITY;
          for (let p = 0; p < shortSel.startPos; p += 1) {
            if (yP[p] > maxEarlyY) maxEarlyY = yP[p];
            if (yP[p] < minEarlyY) minEarlyY = yP[p];
          }
          if (maxEarlyY > 1.2 * refinedM) earlyArtifactKind = 'rc_spike';
          else if (minEarlyY < 0.8 * refinedM) earlyArtifactKind = 'ohmic_rise';
        }
        faradaicChargeC = computeFaradaicChargeC(
          validTau,
          faradaicCurrentA,
          stepSign,
          refinedM,
          tauP[shortSel.startPos],
          earlyArtifactKind,
        );
      }
    }
  }

  if (earlyArtifactKind === 'rc_spike') {
    addUniqueFlag(flags, 'rc_spike_skipped');
    if (shortSel && shortSel.startPos > 0) {
      const postSpikeStartIdx = posStepIdx[shortSel.startPos];
      let postSpikePeakAbsA = 0;
      for (let i = postSpikeStartIdx; i < faradaicCurrentA.length; i += 1) {
        const a = Math.abs(faradaicCurrentA[i]);
        if (a > postSpikePeakAbsA) postSpikePeakAbsA = a;
      }
      if (postSpikePeakAbsA > 0) {
        backgroundAudit.iPeakAbsA = postSpikePeakAbsA;
        backgroundAudit.endToPeakRatio = backgroundAudit.iEndAbsA / postSpikePeakAbsA;
        if (faradaicCurrentA.length >= 3 && backgroundAudit.endToPeakRatio > 0.05) {
          backgroundAudit.incompleteRelaxation = true;
          addUniqueFlag(flags, 'incomplete_step_relaxation');
        }
      }
    }
  } else if (earlyArtifactKind === 'ohmic_rise') {
    addUniqueFlag(flags, 'ohmic_rise_skipped');
  }

  if (shortSel) {
    for (let p = shortSel.startPos; p <= shortSel.endPos; p += 1) {
      inShortWindow[posStepIdx[p]] = true;
    }
  }

  // Compute D_short
  let shortQc: PittQcStatus = 'pass';
  let dShortM2PerS: number | null = null;
  let effectiveDeltaQUsedC: number | null = null;

  const cottrellM = shortMetrics?.chosenM ?? null;
  // Sampling-rate-invariant Wen (1979) finite-slab depletion guard:
  // Analytical ratio |I_end|*sqrt(tau_end) / M = 2*sqrt(pi*theta_end)*exp(-pi^2*theta_end/4);
  // > 0.15 corresponds to theta_end < 1.34 where significant slab charge remains unrelaxed regardless of initial sampling interval.
  if (
    cottrellM !== null &&
    cottrellM > 0 &&
    validTau.length >= 3 &&
    validTau[validTau.length - 1] > 0
  ) {
    const rhoCottrell =
      (backgroundAudit.iEndAbsA * Math.sqrt(validTau[validTau.length - 1])) / cottrellM;
    if (rhoCottrell > 0.15) {
      backgroundAudit.incompleteRelaxation = true;
      addUniqueFlag(flags, 'incomplete_step_relaxation');
    }
  }
  if (!shortSel || cottrellM === null || !(cottrellM > 0) || shortSel.endPos - shortSel.startPos + 1 < 3) {
    shortQc = 'rejected';
  } else if (thicknessM === null) {
    shortQc = 'rejected';
  } else if (config.shortTimeChargeMode === 'concentration_increment') {
    const areaM2 = convertPittAreaToM2(config.electrodeAreaValue, config.electrodeAreaUnit);
    const stepDeltaC = override?.deltaConcentrationValue ?? config.deltaConcentrationValue;
    const deltaCMolPerM3 = convertPittConcentrationToMolPerM3(stepDeltaC, config.concentrationUnit);
    const nElectrons = config.electronCountN;
    if (
      areaM2 === null ||
      deltaCMolPerM3 === null ||
      !Number.isFinite(nElectrons) ||
      nElectrons <= 0
    ) {
      shortQc = 'rejected';
      addUniqueFlag(flags, 'missing_concentration_increment_params');
    } else {
      const denom = nElectrons * FARADAY_CONSTANT_C_PER_MOL * areaM2 * deltaCMolPerM3;
      effectiveDeltaQUsedC = denom * thicknessM;
      dShortM2PerS = Math.PI * (cottrellM / denom) ** 2;
    }
  } else {
    const absQ = Math.abs(faradaicChargeC);
    if (!(absQ > 0)) {
      shortQc = 'rejected';
      addUniqueFlag(flags, 'non_positive_faradaic_charge');
    } else if (backgroundAudit.incompleteRelaxation) {
      shortQc = 'rejected';
      effectiveDeltaQUsedC = null;
      dShortM2PerS = null;
    } else {
      effectiveDeltaQUsedC = absQ;
      dShortM2PerS = Math.PI * thicknessM * thicknessM * (cottrellM / absQ) ** 2;
    }
  }

  let thetaMaxShort: number | null = null;
  if (dShortM2PerS !== null && thicknessM !== null && shortSel) {
    thetaMaxShort = (dShortM2PerS * tauP[shortSel.endPos]) / (thicknessM * thicknessM);
    if (thetaMaxShort > 0.35) {
      addUniqueFlag(flags, 'short_time_exceeds_cottrell_regime');
      shortQc = 'rejected';
      dShortM2PerS = null;
    } else if (thetaMaxShort > 0.2) {
      addUniqueFlag(flags, 'short_time_exceeds_cottrell_regime');
      shortQc = mergeQcStatus(shortQc, 'review');
    }
  }

  if (shortMetrics && shortMetrics.plateauRelRms > 0.12 && shortQc !== 'rejected') {
    addUniqueFlag(flags, 'low_cottrell_plateau_stability');
    shortQc = mergeQcStatus(shortQc, 'review');
  }

  const dShortCm2PerS = dShortM2PerS !== null ? dShortM2PerS * 1e4 : null;

  const shortDetail: PittShortTimeFitDetail = {
    qcStatus: shortQc,
    pointCount: shortSel ? shortSel.endPos - shortSel.startPos + 1 : 0,
    tauMinS: shortSel ? tauP[shortSel.startPos] : null,
    tauMaxS: shortSel ? tauP[shortSel.endPos] : null,
    cottrellSlopeM: cottrellM,
    plateauMeanAsSqrt: shortMetrics?.plateauMean ?? null,
    plateauRelRms: shortMetrics?.plateauRelRms ?? null,
    olsSlopeAsSqrt: shortMetrics?.olsSlope ?? null,
    olsInterceptA: shortMetrics?.olsIntercept ?? null,
    olsRSquared: shortMetrics?.olsR2 ?? null,
    thetaMaxShort,
    skippedEarlyPoints: shortSel ? shortSel.startPos : 0,
    earlyArtifactKind,
    dShortM2PerS,
    dShortCm2PerS,
  };

  // 2. Long-time first-eigenmode window selection & strict QC
  const { cleanCount, trimmedPoints } = findCleanEigenmodeTailLength(
    posStepIdx,
    absIP,
    backgroundAudit.iPeakAbsA,
  );

  let cottrellRollOffRatio: number | null = null;
  if (cottrellM !== null && cottrellM > 0 && cleanCount >= 3) {
    const tailEndCount = Math.min(5, Math.max(1, Math.floor(cleanCount * 0.08) || 1));
    const tailYs: number[] = [];
    for (let p = cleanCount - tailEndCount; p < cleanCount; p += 1) tailYs.push(yP[p]);
    cottrellRollOffRatio = median(tailYs) / cottrellM;
  }

  const hasCustomLong =
    (longTauMinOverride !== null && longTauMinOverride !== undefined) ||
    (longTauMaxOverride !== null && longTauMaxOverride !== undefined);

  let longSel: SelectedWindow | null = null;
  if (hasCustomLong) {
    const lo = longTauMinOverride ?? 0;
    const hi = longTauMaxOverride ?? Number.POSITIVE_INFINITY;
    let first = -1;
    let last = -1;
    for (let p = 0; p < cleanCount; p += 1) {
      if (tauP[p] >= lo && tauP[p] <= hi) {
        if (first === -1) first = p;
        last = p;
      }
    }
    if (first !== -1 && last >= first) {
      longSel = { startPos: first, endPos: last };
    }
  } else if (cleanCount >= 5) {
    const anchors = buildAnchorIndices(cleanCount, 64);
    const tauCleanEnd = tauP[cleanCount - 1];
    const minTauSpan = 0.12 * (tauCleanEnd - tauP[0]);

    let bestLongScore = Number.POSITIVE_INFINITY;
    let bestCandidate: SelectedWindow | null = null;
    let fallbackDiagCandidate: SelectedWindow | null = null;
    let bestFallbackR2 = Number.NEGATIVE_INFINITY;

    for (let a = 0; a < anchors.length; a += 1) {
      const iStart = anchors[a];
      if (tauP[iStart] < 0.08 * tauCleanEnd) continue;
      for (let b = a + 1; b < anchors.length; b += 1) {
        const iEnd = anchors[b];
        const count = iEnd - iStart + 1;
        if (count < 5) continue;
        const spanS = tauP[iEnd] - tauP[iStart];
        if (spanS < minTauSpan) continue;

        const subTau = sliceDecimated(tauP, iStart, iEnd, 128);
        const subLnI = sliceDecimated(lnAbsIP, iStart, iEnd, 128);
        const reg = linearRegression(subTau, subLnI);
        if (!reg || !(reg.slope < 0)) continue;

        if (reg.rSquared > bestFallbackR2) {
          bestFallbackR2 = reg.rSquared;
          fallbackDiagCandidate = { startPos: iStart, endPos: iEnd };
        }

        const subLnTau = sliceDecimated(lnTauP, iStart, iEnd, 128);
        const powReg = linearRegression(subLnTau, subLnI);
        const alphaEff = powReg ? -powReg.slope : 0;
        if (alphaEff < 0.6) continue;
        if (cottrellM !== null && cottrellM > 0 && earlyArtifactKind !== 'ohmic_rise') {
          if (yP[iEnd] > 0.98 * cottrellM) continue;
        }
        if (reg.rSquared < 0.9) continue;

        const midIdx = Math.floor((iStart + iEnd) / 2);
        let curv = 0;
        if (midIdx - iStart >= 2 && iEnd - midIdx >= 2) {
          const r1 = linearRegression(
            sliceDecimated(tauP, iStart, midIdx, 64),
            sliceDecimated(lnAbsIP, iStart, midIdx, 64),
          );
          const r2 = linearRegression(
            sliceDecimated(tauP, midIdx, iEnd, 64),
            sliceDecimated(lnAbsIP, midIdx, iEnd, 64),
          );
          if (r1 && r2) {
            curv = Math.abs(r1.slope - r2.slope) / Math.max(1e-18, Math.abs(reg.slope));
          }
        }

        const transitionPenalty =
          cottrellM !== null && cottrellM > 0 && yP[iStart] > 0.9 * cottrellM
            ? (yP[iStart] / cottrellM - 0.9) * 3.0
            : 0;
        const decayDepth = Math.abs(reg.slope) * spanS;
        const spanBonus = 0.045 * Math.min(2.5, decayDepth);
        const lateTieBreak = -0.015 * (tauP[iEnd] / Math.max(1e-12, tauCleanEnd));
        const score =
          (1 - reg.rSquared) * 24 + curv * 2.5 + transitionPenalty + lateTieBreak - spanBonus;

        if (score < bestLongScore) {
          bestLongScore = score;
          bestCandidate = { startPos: iStart, endPos: iEnd };
        }
      }
    }

    longSel = bestCandidate ?? fallbackDiagCandidate;
  }

  let longQc: PittQcStatus = 'pass';
  let longSlopeMPerS: number | null = null;
  let longInterceptB0: number | null = null;
  let longRSquared: number | null = null;
  let effectiveLogLogAlpha: number | null = null;
  let thetaMinLong: number | null = null;
  let thetaMaxLong: number | null = null;
  let dLongM2PerS: number | null = null;

  if (!longSel || longSel.endPos - longSel.startPos + 1 < 5) {
    longQc = 'rejected';
    addUniqueFlag(flags, 'step_truncated_before_eigenmode');
  } else {
    const subTau: number[] = [];
    const subLnI: number[] = [];
    const subLnTau: number[] = [];
    for (let p = longSel.startPos; p <= longSel.endPos; p += 1) {
      subTau.push(tauP[p]);
      subLnI.push(lnAbsIP[p]);
      subLnTau.push(lnTauP[p]);
    }

    const reg = linearRegression(subTau, subLnI);
    const powReg = linearRegression(subLnTau, subLnI);
    if (reg) {
      longSlopeMPerS = reg.slope;
      longInterceptB0 = reg.intercept;
      longRSquared = reg.rSquared;
    }
    if (powReg) {
      effectiveLogLogAlpha = -powReg.slope;
    }

    const stillInCottrell =
      (effectiveLogLogAlpha !== null && effectiveLogLogAlpha < 0.6) ||
      (cottrellRollOffRatio !== null &&
        earlyArtifactKind !== 'ohmic_rise' &&
        cottrellRollOffRatio > 0.975 &&
        (effectiveLogLogAlpha === null || effectiveLogLogAlpha < 0.65));

    if (!reg || !(reg.slope < 0)) {
      longQc = 'rejected';
      addUniqueFlag(flags, 'low_eigenmode_linearity');
    } else if (stillInCottrell) {
      longQc = 'rejected';
      addUniqueFlag(flags, 'step_truncated_before_eigenmode');
    } else if (reg.rSquared < 0.9) {
      longQc = 'rejected';
      addUniqueFlag(flags, 'low_eigenmode_linearity');
    } else if (thicknessM === null) {
      longQc = 'rejected';
    } else {
      const candDLong = (-4 * thicknessM * thicknessM * reg.slope) / (Math.PI * Math.PI);
      const candThetaMin = (candDLong * tauP[longSel.startPos]) / (thicknessM * thicknessM);
      const candThetaMax = (candDLong * tauP[longSel.endPos]) / (thicknessM * thicknessM);
      thetaMinLong = candThetaMin;
      thetaMaxLong = candThetaMax;

      if (candThetaMin < 0.08) {
        longQc = 'rejected';
        addUniqueFlag(flags, 'step_truncated_before_eigenmode');
      } else {
        dLongM2PerS = candDLong;
        if (reg.rSquared < 0.95) {
          longQc = mergeQcStatus(longQc, 'review');
          addUniqueFlag(flags, 'low_eigenmode_linearity');
        }
        if (candThetaMin < 0.12) {
          longQc = mergeQcStatus(longQc, 'review');
          addUniqueFlag(flags, 'eigenmode_transition_regime');
        }
        if (shortQc === 'rejected') {
          const absRawQ = Math.abs(rawIntegratedChargeC);
          const preExpRatio =
            absRawQ > 0 && Math.abs(reg.slope) > 0 && reg.intercept < 80
              ? Math.exp(reg.intercept) / (absRawQ * Math.abs(reg.slope))
              : Number.NaN;
          // Cap longQc at 'review' whenever automatic short-time diffusion failed, or when Wen-1979 pre-exponential ratio deviates from 8/π² ≈ 0.8106
          if (!hasCustomShort || !Number.isFinite(preExpRatio) || preExpRatio < 0.55 || preExpRatio > 0.92) {
            longQc = mergeQcStatus(longQc, 'review');
          }
        }
      }
    }
  }

  if (longSel && longQc !== 'rejected') {
    for (let p = longSel.startPos; p <= longSel.endPos; p += 1) {
      inLongWindow[posStepIdx[p]] = true;
    }
  }

  const dLongCm2PerS = dLongM2PerS !== null ? dLongM2PerS * 1e4 : null;

  const longDetail: PittLongTimeFitDetail = {
    qcStatus: longQc,
    pointCount: longSel ? longSel.endPos - longSel.startPos + 1 : 0,
    tauMinS: longSel ? tauP[longSel.startPos] : null,
    tauMaxS: longSel ? tauP[longSel.endPos] : null,
    slopeMPerS: longSlopeMPerS,
    interceptB0: longInterceptB0,
    rSquared: longRSquared,
    effectiveLogLogAlpha,
    cottrellRollOffRatio,
    thetaMinLong,
    thetaMaxLong,
    trimmedTailNoisePoints: trimmedPoints,
    dLongM2PerS,
    dLongCm2PerS,
  };

  let dLongOverDShortRatio: number | null = null;
  let stepQc = mergeQcStatus(shortQc, longQc);
  if (dShortM2PerS !== null && dShortM2PerS > 0 && dLongM2PerS !== null && dLongM2PerS > 0) {
    dLongOverDShortRatio = dLongM2PerS / dShortM2PerS;
    if (dLongOverDShortRatio < 1 / 3 || dLongOverDShortRatio > 3) {
      addUniqueFlag(flags, 'short_long_diffusivity_mismatch');
      stepQc = mergeQcStatus(stepQc, 'review');
    }
  }

  const qcMessages = flags.map((f) => QC_MESSAGE_BY_FLAG[f]);
  const diagnostics: PittStepTransientDiagnostics = {
    tauS: validTau,
    invSqrtTau,
    faradaicCurrentA,
    absFaradaicCurrentA,
    iSqrtTau,
    lnAbsFaradaicCurrent,
    inShortWindow,
    inLongWindow,
  };

  return {
    stepNumber: step.stepNumber,
    polarity,
    startPotentialV: step.startPotentialV,
    targetPotentialV: step.targetPotentialV,
    equilibriumPotentialV: step.equilibriumPotentialV,
    deltaPotentialV: step.deltaPotentialV,
    midPotentialV: step.midPotentialV,
    stepDurationS: step.stepDurationS,
    rawIntegratedChargeC,
    faradaicChargeC,
    effectiveDeltaQUsedC,
    chargeSourceUsed: config.shortTimeChargeMode,
    backgroundAudit,
    shortTime: shortDetail,
    longTime: longDetail,
    dShortM2PerS,
    dShortCm2PerS,
    dLongM2PerS,
    dLongCm2PerS,
    dLongOverDShortRatio,
    qcStatus: stepQc,
    qcFlags: flags,
    qcMessages,
    diagnostics,
  };
}

export function analyzePittDataset(
  dataset: PittDataset,
  configOverrides?: Partial<PittAnalysisConfig>,
): PittAnalysisResult {
  const effectiveThicknessValue =
    configOverrides?.thicknessValue !== undefined
      ? configOverrides.thicknessValue
      : dataset.headerThicknessUm;
  const effectiveAreaValue =
    configOverrides?.electrodeAreaValue !== undefined
      ? configOverrides.electrodeAreaValue
      : dataset.headerElectrodeAreaCm2;

  const config: PittAnalysisConfig = {
    ...DEFAULT_PITT_ANALYSIS_CONFIG,
    ...configOverrides,
    thicknessValue: effectiveThicknessValue ?? null,
    electrodeAreaValue: effectiveAreaValue ?? null,
    stepOverrides: configOverrides?.stepOverrides ?? DEFAULT_PITT_ANALYSIS_CONFIG.stepOverrides,
  };

  const thicknessM = convertPittThicknessToMeters(config.thicknessValue, config.thicknessUnit);
  const thicknessUm = thicknessM !== null ? thicknessM * 1e6 : null;
  const electrodeAreaM2 = convertPittAreaToM2(config.electrodeAreaValue, config.electrodeAreaUnit);

  const stepResults = dataset.steps.map((step) => analyzePittStep(step, config));

  let passedStepCount = 0;
  let reviewStepCount = 0;
  let rejectedStepCount = 0;
  const validShorts: number[] = [];
  const validLongs: number[] = [];

  for (let i = 0; i < stepResults.length; i += 1) {
    const r = stepResults[i];
    if (r.qcStatus === 'pass') passedStepCount += 1;
    else if (r.qcStatus === 'review') reviewStepCount += 1;
    else rejectedStepCount += 1;

    if (r.dShortCm2PerS !== null && Number.isFinite(r.dShortCm2PerS) && r.shortTime.qcStatus !== 'rejected') {
      validShorts.push(r.dShortCm2PerS);
    }
    if (r.dLongCm2PerS !== null && Number.isFinite(r.dLongCm2PerS) && r.longTime.qcStatus !== 'rejected') {
      validLongs.push(r.dLongCm2PerS);
    }
  }

  let overallQc: PittQcStatus = 'rejected';
  if (stepResults.length > 0) {
    if (passedStepCount === stepResults.length) overallQc = 'pass';
    else if (passedStepCount + reviewStepCount > 0) overallQc = 'review';
    else overallQc = 'rejected';
  }

  const warnings: string[] = [...dataset.warnings];
  if (thicknessM === null) {
    warnings.push(QC_MESSAGE_BY_FLAG.invalid_or_missing_thickness);
  }
  if (stepResults.some((s) => s.qcFlags.includes('incomplete_step_relaxation'))) {
    warnings.push(QC_MESSAGE_BY_FLAG.incomplete_step_relaxation);
  }
  if (stepResults.some((s) => s.qcFlags.includes('step_truncated_before_eigenmode'))) {
    warnings.push(QC_MESSAGE_BY_FLAG.step_truncated_before_eigenmode);
  }

  return {
    algorithmVersion: PITT_ALGORITHM_VERSION,
    datasetId: dataset.datasetId,
    thicknessM,
    thicknessUm,
    electrodeAreaM2,
    steps: stepResults,
    passedStepCount,
    reviewStepCount,
    rejectedStepCount,
    meanDShortCm2PerS: validShorts.length > 0 ? mean(validShorts) : null,
    meanDLongCm2PerS: validLongs.length > 0 ? mean(validLongs) : null,
    qcStatus: overallQc,
    warnings,
  };
}

export function extractPittCrossModalSeries(
  dataset: PittDataset,
  result: PittAnalysisResult,
): PittCrossModalStepPoint[] {
  const out: PittCrossModalStepPoint[] = [];
  let branchIndex = 0;
  let prevPolarity: 'anodic' | 'cathodic' | null = null;
  for (let i = 0; i < result.steps.length; i += 1) {
    const s = result.steps[i];
    if (s.polarity !== prevPolarity) {
      branchIndex += 1;
      prevPolarity = s.polarity;
    }
    const acceptedShort =
      s.shortTime.qcStatus !== 'rejected' &&
      s.dShortCm2PerS !== null &&
      Number.isFinite(s.dShortCm2PerS) &&
      s.dShortCm2PerS > 0
        ? s.dShortCm2PerS
        : null;
    const acceptedLong =
      s.longTime.qcStatus !== 'rejected' &&
      s.dLongCm2PerS !== null &&
      Number.isFinite(s.dLongCm2PerS) &&
      s.dLongCm2PerS > 0
        ? s.dLongCm2PerS
        : null;
    if (acceptedShort === null && acceptedLong === null) continue;
    const pointQc: PittQcStatus =
      acceptedShort !== null && acceptedLong !== null
        ? mergeQcStatus(s.shortTime.qcStatus, s.longTime.qcStatus)
        : acceptedShort !== null
          ? s.shortTime.qcStatus
          : mergeQcStatus(s.longTime.qcStatus, 'review');
    out.push({
      datasetId: dataset.datasetId,
      fileName: dataset.fileName,
      stepNumber: s.stepNumber,
      polarity: s.polarity,
      deltaPotentialV: s.deltaPotentialV,
      branchIndex,
      branchId: `${dataset.datasetId}:${s.polarity}:b${branchIndex}`,
      targetPotentialV: s.targetPotentialV,
      equilibriumPotentialV: s.equilibriumPotentialV,
      dShortCm2PerS: acceptedShort,
      dLongCm2PerS: acceptedLong,
      qcStatus: pointQc,
    });
  }
  return out;
}
