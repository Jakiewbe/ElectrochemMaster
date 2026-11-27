import type { NewareProgramStep } from '../../adapters/neware/ndax';
import type { NewareCanonicalDataset } from '../../adapters/neware/normalize';
import type { WorkbenchDatasetV1 } from '../../app/project';
import { createDefaultWorkbenchRecipe, type WorkbenchRecipeV1 } from '../../app/recipe';
import type { CanonicalRowV1, CanonicalStepType, MobileIonSpeciesV1 } from '../../science/contracts';
import { createRowId, hashCanonicalDataset, sha256Hex } from '../../science/hash';
import type { BuiltinMaterialProfileIdV1 } from '../../science/materialPresets';

export type MultiChemistryDemoIdV1 =
  | 'ncm811_half_cell_gitt'
  | 'lfp_two_phase_gitt'
  | 'graphite_anode_gitt'
  | 'na_hard_carbon_gitt'
  | 'coin_single_pulse_dcir'
  | 'full_cell_hppc';

export type MultiChemistryDemoScenarioV1 = {
  id: MultiChemistryDemoIdV1;
  title: string;
  subtitle: string;
  analysisKind: 'gitt' | 'dcr';
  materialProfileId: BuiltinMaterialProfileIdV1 | null;
  mobileIon: MobileIonSpeciesV1;
  dataset: WorkbenchDatasetV1;
  recommendedRecipe: WorkbenchRecipeV1;
  /** Optional nominal capacity / initial SOC basis for DCR/HPPC batch display. */
  socBasis?: {
    qrefAh: number;
    initialSocPct: number;
  };
  highlights: string[];
};

const SOURCE_TIME_RESOLUTION_NS = 1_000_000_000n;
const IMPORTED_AT_ISO = '2026-11-27T00:00:00.000Z';

type StepAppendParams = {
  analysisStepId: string;
  vendorStepId: string;
  vendorStepType: string;
  canonicalStepType: CanonicalStepType;
  sampleTimesS: readonly number[];
  voltageAtS: (stepElapsedS: number) => number;
  currentAtS: (stepElapsedS: number) => number;
  temperatureC?: number | null;
};

class SyntheticDatasetBuilder {
  private readonly rows: CanonicalRowV1[] = [];
  private readonly sourceFileId: string;
  private readonly sourceFileHash: string;
  private elapsedS = 0;
  private sequence = 0;
  private chargeCapacityAh = 0;
  private dischargeCapacityAh = 0;

  constructor(demoId: string, fileName: string) {
    this.sourceFileId = fileName;
    this.sourceFileHash = sha256Hex(`electrochemmaster-demo-v1:${demoId}`);
  }

  get currentElapsedS(): number {
    return this.elapsedS;
  }

  appendStep(params: StepAppendParams): void {
    const startElapsedS = this.elapsedS;
    let prevStepS: number | null = null;
    let prevCurrentA: number | null = null;

    for (const rawStepS of params.sampleTimesS) {
      const stepS = Math.round(rawStepS);
      const absoluteS = startElapsedS + stepS;
      const currentA = params.currentAtS(stepS);
      const voltageV = params.voltageAtS(stepS);

      if (prevStepS !== null && prevCurrentA !== null) {
        const dtS = stepS - prevStepS;
        if (dtS > 0) {
          const avgCurrentA = (prevCurrentA + currentA) / 2;
          const dqAh = (avgCurrentA * dtS) / 3600;
          if (dqAh > 0) {
            this.chargeCapacityAh += dqAh;
          } else if (dqAh < 0) {
            this.dischargeCapacityAh += Math.abs(dqAh);
          }
        }
      }

      const seqBig = BigInt(this.sequence);
      const source = {
        sourceFileId: this.sourceFileId,
        sourceFileHash: this.sourceFileHash,
        instrumentId: 'SYNTHETIC-BTS8',
        channelId: '1',
        sourceStream: 'synthetic-demo',
        sourceSheet: null,
        sourceRowIndex: seqBig,
        sourceRecordSequence: seqBig,
        parserVersion: '0.1.2-provisional',
      } as const;

      this.rows.push({
        ...source,
        rowId: createRowId(source),
        elapsedTimeTicks: BigInt(absoluteS),
        stepElapsedTimeTicks: BigInt(stepS),
        timeResolutionNs: SOURCE_TIME_RESOLUTION_NS,
        recordSequence: seqBig,
        elapsedTimeS: absoluteS,
        voltageV,
        currentA,
        temperatureC: params.temperatureC ?? 25,
        vendorStepId: params.vendorStepId,
        vendorStepType: params.vendorStepType,
        analysisStepId: params.analysisStepId,
        canonicalStepType: params.canonicalStepType,
        chargeCapacityAh: this.chargeCapacityAh,
        dischargeCapacityAh: this.dischargeCapacityAh,
        netCapacityAh: this.chargeCapacityAh - this.dischargeCapacityAh,
      });

      this.sequence += 1;
      prevStepS = stepS;
      prevCurrentA = currentA;
    }

    if (params.sampleTimesS.length > 0) {
      this.elapsedS = startElapsedS + Math.round(params.sampleTimesS[params.sampleTimesS.length - 1]);
    }
  }

  build(options: {
    id: string;
    fileName: string;
    activeMassMg: number | null;
    remark: string;
    currentRangeMa: number;
    voltageRangeV: number;
    programSteps: NewareProgramStep[];
  }): WorkbenchDatasetV1 {
    const canonical: NewareCanonicalDataset = {
      rows: this.rows,
      metadata: {
        parserProfileId: 'neware-ndax-ndc17-v1',
        parserProfileVersion: '0.1.2-provisional',
        approvalState: 'provisional',
        ndcVersion: 17,
        instrumentId: 'SYNTHETIC-BTS8',
        channelId: '1',
        testId: options.id,
        testGuid: null,
        clientVersion: null,
        serverVersion: null,
        firmwareVersion: null,
        activeMassMg: options.activeMassMg,
        remark: options.remark,
        currentRangeMa: options.currentRangeMa,
        voltageRangeV: options.voltageRangeV,
        sourceTimeResolutionNs: SOURCE_TIME_RESOLUTION_NS,
        programSteps: options.programSteps,
      },
      sourceFileHash: this.sourceFileHash,
      canonicalDatasetHash: hashCanonicalDataset(this.rows),
      normalizationReceiptHash: sha256Hex(`electrochemmaster-demo-receipt-v1:${options.id}`),
      warnings: [],
    };
    return {
      id: options.id,
      fileName: options.fileName,
      fileSize: this.rows.length * 128,
      importedAtIso: IMPORTED_AT_ISO,
      canonical,
    };
  }
}

type GittPulseSpec = {
  polarity: 'charge' | 'discharge';
  durationS: number;
  restDurationS: number;
  currentA: number;
  deltaEsV: number;
  targetDCm2PerS: number;
  rOhmicOhm: number;
  vendorPulseStepId: string;
  vendorRestStepId: string;
};

const GITT_PULSE_600S_SAMPLES = [
  0, 2, 5, 10, 20, 30, 40, 50, 60, 120, 240, 360, 480, 600,
] as const;

const GITT_PULSE_300S_SAMPLES = [
  0, 2, 5, 10, 20, 30, 40, 50, 60, 120, 180, 240, 300,
] as const;

function buildRestSamples(durationS: number, stepS = 30): number[] {
  const samples: number[] = [];
  for (let t = 0; t <= durationS; t += stepS) {
    samples.push(t);
  }
  if (samples[samples.length - 1] !== durationS) samples.push(durationS);
  return samples;
}

function appendPhysicallyConsistentGittPulse(
  builder: SyntheticDatasetBuilder,
  pulseIndex: number,
  vPreV: number,
  characteristicLengthCm: number,
  spec: GittPulseSpec,
): number {
  const pulseSamples =
    spec.durationS === 300
      ? GITT_PULSE_300S_SAMPLES
      : spec.durationS === 600
        ? GITT_PULSE_600S_SAMPLES
        : (() => {
            const arr = [0, 2, 5, 10, 20, 30, 40, 50, 60];
            for (let t = 120; t < spec.durationS; t += 120) arr.push(t);
            if (arr[arr.length - 1] !== spec.durationS) arr.push(spec.durationS);
            return arr;
          })();

  // Invert WH endpoint equation: D = 4/(pi*tau) * L^2 * (dEs/dEt)^2
  // => |dEt| = |dEs| * 2 * L / sqrt(pi * tau * D)
  const signedDeltaEs = spec.deltaEsV;
  const deltaEtV =
    Math.sign(signedDeltaEs) *
    Math.abs(signedDeltaEs) *
    ((2 * characteristicLengthCm) / Math.sqrt(Math.PI * spec.durationS * spec.targetDCm2PerS));
  const vLoadedT0 = vPreV + spec.currentA * spec.rOhmicOhm;
  const vPulseEnd = vLoadedT0 + deltaEtV;
  const vPostEq = vPreV + signedDeltaEs;
  const tauRelaxS = Math.max(30, spec.restDurationS / 10);

  builder.appendStep({
    analysisStepId: `gitt-pulse-${pulseIndex}`,
    vendorStepId: spec.vendorPulseStepId,
    vendorStepType: spec.polarity === 'charge' ? 'CC_Chg' : 'CC_DChg',
    canonicalStepType: spec.polarity,
    sampleTimesS: pulseSamples,
    currentAtS: () => spec.currentA,
    voltageAtS: (t) =>
      vLoadedT0 + deltaEtV * Math.sqrt(t / spec.durationS),
  });

  builder.appendStep({
    analysisStepId: `gitt-post-rest-${pulseIndex}`,
    vendorStepId: spec.vendorRestStepId,
    vendorStepType: 'Rest',
    canonicalStepType: 'rest',
    sampleTimesS: buildRestSamples(spec.restDurationS, 30),
    currentAtS: () => 0,
    voltageAtS: (t) => {
      // Exponential relaxation from pulse end toward new quasi-equilibrium potential,
      // settled well within the tail window (last 20%).
      const decay = t >= spec.restDurationS * 0.75 ? 0 : Math.exp(-t / tauRelaxS);
      return vPostEq + (vPulseEnd - vPostEq) * decay;
    },
  });

  return vPostEq;
}

function buildNcm811HalfCellGittDemo(): MultiChemistryDemoScenarioV1 {
  const fileName = 'Demo-NCM811-HalfCell-Bidirectional-GITT-4.0mg.ndax';
  const builder = new SyntheticDatasetBuilder('ncm811_half_cell_gitt', fileName);
  const particleRadiusUm = 10;
  const lCm = (particleRadiusUm * 1e-4) / 3;
  const pulseCurrentA = 0.000055; // 0.05 C on 1.1 mAh (4.0 mg * 275 mAh/g)
  const pulseDurationS = 600;
  const restDurationS = 1800;

  let vEq = 3.60;
  builder.appendStep({
    analysisStepId: 'gitt-pre-rest-0',
    vendorStepId: '1',
    vendorStepType: 'Rest',
    canonicalStepType: 'rest',
    sampleTimesS: buildRestSamples(600, 10),
    currentAtS: () => 0,
    voltageAtS: () => vEq,
  });

  // Charge 3.60 -> 4.30 V (10 pulses): H2->H3 diffusion valley above 4.15 V
  const chargeDeltas = [0.06, 0.07, 0.08, 0.08, 0.08, 0.08, 0.08, 0.07, 0.06, 0.04];
  const chargeDs = [
    1.1e-11, 1.2e-11, 1.3e-11, 1.2e-11, 1.0e-11,
    8.5e-12, 6.0e-12, 3.0e-12, 1.4e-12, 1.1e-12,
  ];
  let idx = 1;
  for (let i = 0; i < chargeDeltas.length; i += 1) {
    vEq = appendPhysicallyConsistentGittPulse(builder, idx, vEq, lCm, {
      polarity: 'charge',
      durationS: pulseDurationS,
      restDurationS,
      currentA: pulseCurrentA,
      deltaEsV: chargeDeltas[i],
      targetDCm2PerS: chargeDs[i],
      rOhmicOhm: 25,
      vendorPulseStepId: '2',
      vendorRestStepId: '3',
    });
    idx += 1;
  }

  // Discharge 4.30 -> 3.00 V (12 pulses)
  const dischargeDeltas = [
    -0.05, -0.07, -0.09, -0.10, -0.11, -0.12,
    -0.12, -0.12, -0.13, -0.13, -0.13, -0.13,
  ];
  const dischargeDs = [
    1.2e-12, 1.8e-12, 4.5e-12, 8.0e-12, 1.1e-11, 1.2e-11,
    1.2e-11, 1.0e-11, 8.5e-12, 6.5e-12, 4.5e-12, 3.0e-12,
  ];
  for (let i = 0; i < dischargeDeltas.length; i += 1) {
    vEq = appendPhysicallyConsistentGittPulse(builder, idx, vEq, lCm, {
      polarity: 'discharge',
      durationS: pulseDurationS,
      restDurationS,
      currentA: -pulseCurrentA,
      deltaEsV: dischargeDeltas[i],
      targetDCm2PerS: dischargeDs[i],
      rOhmicOhm: 25,
      vendorPulseStepId: '4',
      vendorRestStepId: '5',
    });
    idx += 1;
  }

  const dataset = builder.build({
    id: 'demo-ncm811-half-cell-gitt',
    fileName,
    activeMassMg: 4.0,
    remark: 'NCM811 half-cell bidirectional GITT (3.6-4.3-3.0 V)',
    currentRangeMa: 1,
    voltageRangeV: 5,
    programSteps: [
      { stepId: 1, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 600_000, currentMa: 0 },
      {
        stepId: 2,
        stepTypeCode: 1,
        recordIntervalMs: 10_000,
        durationMs: 600_000,
        currentMa: 0.055,
        stopVoltageV: 4.35,
      },
      { stepId: 3, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 1_800_000, currentMa: 0 },
      {
        stepId: 4,
        stepTypeCode: 2,
        recordIntervalMs: 10_000,
        durationMs: 600_000,
        currentMa: -0.055,
        stopVoltageV: 2.8,
      },
      { stepId: 5, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 1_800_000, currentMa: 0 },
      {
        stepId: 6,
        stepTypeCode: 7,
        recordIntervalMs: null,
        durationMs: null,
        currentMa: null,
        loop: { startStepId: 2, cycleCount: 30 },
      },
    ],
  });

  return {
    id: 'ncm811_half_cell_gitt',
    title: 'NCM811 扣电双向 GITT',
    subtitle: '充放双向（3.6→4.3→3.0 V）单相固溶高 R² 与高电位 H2→H3 扩散谷',
    analysisKind: 'gitt',
    materialProfileId: 'ncm811',
    mobileIon: 'Li+',
    dataset,
    recommendedRecipe: {
      ...createDefaultWorkbenchRecipe(),
      cfxSystem: false,
      defaultMaterialProfileId: 'ncm811',
      cellConfiguration: 'half_cell',
      diffusionGeometryMode: 'spherical_particle',
      geometryInputMode: 'spherical_particle',
      particleRadiusUm,
      electrodeDiameterMm: 12,
      electrodeAreaCm2: null,
    },
    highlights: [
      '球形颗粒扩散口径（r = 10 μm, L = r/3）',
      '自动拆分为 charge-1 与 discharge-1 两个半周分支',
      '高电位区（> 4.15 V）呈现典型 H2→H3 相变扩散谷值',
    ],
  };
}

function buildLfpTwoPhaseGittDemo(): MultiChemistryDemoScenarioV1 {
  const fileName = 'Demo-LFP-TwoPhase-GITT-3.0mg.ndax';
  const builder = new SyntheticDatasetBuilder('lfp_two_phase_gitt', fileName);
  const particleRadiusUm = 5;
  const lCm = (particleRadiusUm * 1e-4) / 3;
  const pulseCurrentA = -0.00004; // 0.078 C on 0.51 mAh
  const pulseDurationS = 300;
  const restDurationS = 1800;

  let vEq = 3.55;
  builder.appendStep({
    analysisStepId: 'gitt-pre-rest-0',
    vendorStepId: '1',
    vendorStepType: 'Rest',
    canonicalStepType: 'rest',
    sampleTimesS: buildRestSamples(600, 10),
    currentAtS: () => 0,
    voltageAtS: () => vEq,
  });

  // 3.55->3.45 V solid solution (3) + 3.42->3.39 V two-phase plateau (6) + 3.35->2.92 V end slope (3)
  const specs: Array<{ deltaEsV: number; targetD: number }> = [
    { deltaEsV: -0.032, targetD: 4.2e-12 },
    { deltaEsV: -0.034, targetD: 3.8e-12 },
    { deltaEsV: -0.034, targetD: 3.2e-12 },
    // Two-phase plateau: tiny |dEs|, low D_app => |dEs/dEt| < 0.04 => twoPhasePlateauSuspected
    { deltaEsV: -0.004, targetD: 1.4e-13 },
    { deltaEsV: -0.005, targetD: 1.2e-13 },
    { deltaEsV: -0.005, targetD: 1.1e-13 },
    { deltaEsV: -0.005, targetD: 1.2e-13 },
    { deltaEsV: -0.005, targetD: 1.3e-13 },
    { deltaEsV: -0.006, targetD: 1.5e-13 },
    // End sloping region
    { deltaEsV: -0.06, targetD: 2.8e-12 },
    { deltaEsV: -0.14, targetD: 3.2e-12 },
    { deltaEsV: -0.25, targetD: 2.6e-12 },
  ];

  for (let i = 0; i < specs.length; i += 1) {
    vEq = appendPhysicallyConsistentGittPulse(builder, i + 1, vEq, lCm, {
      polarity: 'discharge',
      durationS: pulseDurationS,
      restDurationS,
      currentA: pulseCurrentA,
      deltaEsV: specs[i].deltaEsV,
      targetDCm2PerS: specs[i].targetD,
      rOhmicOhm: 30,
      vendorPulseStepId: '2',
      vendorRestStepId: '3',
    });
  }

  const dataset = builder.build({
    id: 'demo-lfp-two-phase-gitt',
    fileName,
    activeMassMg: 3.0,
    remark: 'LFP LiFePO4 two-phase GITT (3.55-2.90 V)',
    currentRangeMa: 1,
    voltageRangeV: 5,
    programSteps: [
      { stepId: 1, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 600_000, currentMa: 0 },
      {
        stepId: 2,
        stepTypeCode: 2,
        recordIntervalMs: 10_000,
        durationMs: 300_000,
        currentMa: -0.04,
        stopVoltageV: 2.5,
      },
      { stepId: 3, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 1_800_000, currentMa: 0 },
      {
        stepId: 4,
        stepTypeCode: 7,
        recordIntervalMs: null,
        durationMs: null,
        currentMa: null,
        loop: { startStepId: 2, cycleCount: 20 },
      },
    ],
  });

  return {
    id: 'lfp_two_phase_gitt',
    title: 'LFP 两相平台 GITT',
    subtitle: '3.55→3.45 V 固溶斜坡 + 3.4 V 两相共存平台识别 + 末端斜坡',
    analysisKind: 'gitt',
    materialProfileId: 'lfp',
    mobileIon: 'Li+',
    dataset,
    recommendedRecipe: {
      ...createDefaultWorkbenchRecipe(),
      cfxSystem: false,
      defaultMaterialProfileId: 'lfp',
      cellConfiguration: 'half_cell',
      diffusionGeometryMode: 'spherical_particle',
      geometryInputMode: 'spherical_particle',
      particleRadiusUm,
      electrodeDiameterMm: 12,
      electrodeAreaCm2: null,
    },
    highlights: [
      '3.4 V 平台脉冲自动标记 twoPhasePlateauSuspected = true',
      '同时保留极化过电位与表观脉冲内阻，支持切换隐藏两相平台点',
      '首末固溶斜坡区保持正常 WH 化学扩散值',
    ],
  };
}

function buildGraphiteAnodeGittDemo(): MultiChemistryDemoScenarioV1 {
  const fileName = 'Demo-Graphite-Anode-Bidirectional-GITT-1.5mg.ndax';
  const builder = new SyntheticDatasetBuilder('graphite_anode_gitt', fileName);
  const activeMassMg = 1.5;
  const diameterMm = 14;
  const areaCm2 = Math.PI * (diameterMm / 20) ** 2;
  const molarVolume = 72.07 / 2.26;
  const lCm = ((activeMassMg / 1000) * molarVolume) / (72.07 * areaCm2); // ~4.312e-4 cm
  const pulseDurationS = 300;
  const restDurationS = 1800;
  const pulseCurrentA = 0.00003; // ~0.054 C on 0.558 mAh

  let vEq = 0.65;
  builder.appendStep({
    analysisStepId: 'gitt-pre-rest-0',
    vendorStepId: '1',
    vendorStepType: 'Rest',
    canonicalStepType: 'rest',
    sampleTimesS: buildRestSamples(600, 10),
    currentAtS: () => 0,
    voltageAtS: () => vEq,
  });

  // Lithiation (discharge): 0.65 -> 0.02 V (ALL < 1.0 V!)
  const lithiation: Array<{ deltaEsV: number; targetD: number }> = [
    { deltaEsV: -0.14, targetD: 4.5e-11 },
    { deltaEsV: -0.14, targetD: 3.8e-11 },
    { deltaEsV: -0.13, targetD: 2.8e-11 }, // -> 0.24 V
    { deltaEsV: -0.02, targetD: 1.5e-12 }, // stage plateau ~0.22 V
    { deltaEsV: -0.08, targetD: 2.2e-11 }, // -> 0.14 V
    { deltaEsV: -0.02, targetD: 1.4e-12 }, // stage plateau ~0.12 V
    { deltaEsV: -0.04, targetD: 1.8e-11 }, // -> 0.08 V
    { deltaEsV: -0.06, targetD: 2.4e-11 }, // -> 0.02 V
  ];

  let idx = 1;
  for (const step of lithiation) {
    vEq = appendPhysicallyConsistentGittPulse(builder, idx, vEq, lCm, {
      polarity: 'discharge',
      durationS: pulseDurationS,
      restDurationS,
      currentA: -pulseCurrentA,
      deltaEsV: step.deltaEsV,
      targetDCm2PerS: step.targetD,
      rOhmicOhm: 20,
      vendorPulseStepId: '2',
      vendorRestStepId: '3',
    });
    idx += 1;
  }

  // Delithiation (charge): 0.02 -> 0.65 V
  const delithiation: Array<{ deltaEsV: number; targetD: number }> = [
    { deltaEsV: 0.06, targetD: 2.6e-11 },
    { deltaEsV: 0.04, targetD: 2.0e-11 },
    { deltaEsV: 0.02, targetD: 1.5e-12 }, // stage plateau
    { deltaEsV: 0.08, targetD: 2.4e-11 },
    { deltaEsV: 0.02, targetD: 1.6e-12 }, // stage plateau
    { deltaEsV: 0.13, targetD: 3.0e-11 },
    { deltaEsV: 0.14, targetD: 4.0e-11 },
    { deltaEsV: 0.14, targetD: 4.6e-11 },
  ];
  for (const step of delithiation) {
    vEq = appendPhysicallyConsistentGittPulse(builder, idx, vEq, lCm, {
      polarity: 'charge',
      durationS: pulseDurationS,
      restDurationS,
      currentA: pulseCurrentA,
      deltaEsV: step.deltaEsV,
      targetDCm2PerS: step.targetD,
      rOhmicOhm: 20,
      vendorPulseStepId: '4',
      vendorRestStepId: '5',
    });
    idx += 1;
  }

  const dataset = builder.build({
    id: 'demo-graphite-anode-gitt',
    fileName,
    activeMassMg,
    remark: 'Graphite LiC6 anode bidirectional GITT (0.65-0.02 V)',
    currentRangeMa: 1,
    voltageRangeV: 5,
    programSteps: [
      { stepId: 1, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 600_000, currentMa: 0 },
      {
        stepId: 2,
        stepTypeCode: 2,
        recordIntervalMs: 10_000,
        durationMs: 300_000,
        currentMa: -0.03,
        stopVoltageV: 0.005,
      },
      { stepId: 3, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 1_800_000, currentMa: 0 },
      {
        stepId: 4,
        stepTypeCode: 1,
        recordIntervalMs: 10_000,
        durationMs: 300_000,
        currentMa: 0.03,
        stopVoltageV: 1.2,
      },
      { stepId: 5, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 1_800_000, currentMa: 0 },
      {
        stepId: 6,
        stepTypeCode: 7,
        recordIntervalMs: null,
        durationMs: null,
        currentMa: null,
        loop: { startStepId: 2, cycleCount: 20 },
      },
    ],
  });

  return {
    id: 'graphite_anode_gitt',
    title: '石墨负极双向 GITT',
    subtitle: '0.02–0.80 V 嵌锂/脱锂分级插层区，完整保留 < 1.5 V 低电位数据',
    analysisKind: 'gitt',
    materialProfileId: 'graphite',
    mobileIon: 'Li+',
    dataset,
    recommendedRecipe: {
      ...createDefaultWorkbenchRecipe(),
      cfxSystem: false,
      defaultMaterialProfileId: 'graphite',
      cellConfiguration: 'half_cell',
      diffusionGeometryMode: 'planar_equivalent',
      geometryInputMode: 'diameter',
      electrodeDiameterMm: diameterMm,
      coatedSides: 1,
      electrodeAreaCm2: null,
    },
    highlights: [
      '全部电位位于 0.02–0.80 V（< 1.5 V），不受 CFx 1.5 V 地板过滤影响',
      '平面等效厚度口径，支持嵌锂 (discharge-1) 与脱锂 (charge-1) 分支对比',
      '自动识别石墨分级插层平台区与高扩散斜坡区',
    ],
  };
}

function buildNaHardCarbonGittDemo(): MultiChemistryDemoScenarioV1 {
  const fileName = 'Demo-Hard-Carbon-Na-GITT-2.0mg.ndax';
  const builder = new SyntheticDatasetBuilder('na_hard_carbon_gitt', fileName);
  const particleRadiusUm = 8;
  const lCm = (particleRadiusUm * 1e-4) / 3;
  const pulseCurrentA = -0.00004; // 0.067 C on 0.60 mAh
  const pulseDurationS = 300;
  const restDurationS = 1800;

  let vEq = 2.00;
  builder.appendStep({
    analysisStepId: 'gitt-pre-rest-0',
    vendorStepId: '1',
    vendorStepType: 'Rest',
    canonicalStepType: 'rest',
    sampleTimesS: buildRestSamples(600, 10),
    currentAtS: () => 0,
    voltageAtS: () => vEq,
  });

  // High-potential sloping adsorption (2.00 -> 0.14 V) + low-potential closed-pore plateau (~0.10 -> 0.015 V)
  const specs: Array<{ deltaEsV: number; targetD: number }> = [
    { deltaEsV: -0.30, targetD: 1.4e-11 },
    { deltaEsV: -0.28, targetD: 1.3e-11 },
    { deltaEsV: -0.28, targetD: 1.2e-11 },
    { deltaEsV: -0.28, targetD: 1.1e-11 },
    { deltaEsV: -0.26, targetD: 1.0e-11 },
    { deltaEsV: -0.24, targetD: 8.5e-12 },
    { deltaEsV: -0.22, targetD: 6.5e-12 }, // -> 0.14 V
    // Low-potential closed-pore plateau (~0.10 V)
    { deltaEsV: -0.03, targetD: 3.2e-13 },
    { deltaEsV: -0.03, targetD: 2.8e-13 },
    { deltaEsV: -0.025, targetD: 2.5e-13 },
    { deltaEsV: -0.02, targetD: 2.6e-13 },
    { deltaEsV: -0.02, targetD: 3.0e-13 },
  ];

  for (let i = 0; i < specs.length; i += 1) {
    vEq = appendPhysicallyConsistentGittPulse(builder, i + 1, vEq, lCm, {
      polarity: 'discharge',
      durationS: pulseDurationS,
      restDurationS,
      currentA: pulseCurrentA,
      deltaEsV: specs[i].deltaEsV,
      targetDCm2PerS: specs[i].targetD,
      rOhmicOhm: 35,
      vendorPulseStepId: '2',
      vendorRestStepId: '3',
    });
  }

  const dataset = builder.build({
    id: 'demo-na-hard-carbon-gitt',
    fileName,
    activeMassMg: 2.0,
    remark: 'Sodium-ion hard carbon anode GITT (2.0-0.01 V, Na+)',
    currentRangeMa: 1,
    voltageRangeV: 5,
    programSteps: [
      { stepId: 1, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 600_000, currentMa: 0 },
      {
        stepId: 2,
        stepTypeCode: 2,
        recordIntervalMs: 10_000,
        durationMs: 300_000,
        currentMa: -0.04,
        stopVoltageV: 0.005,
      },
      { stepId: 3, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 1_800_000, currentMa: 0 },
      {
        stepId: 4,
        stepTypeCode: 7,
        recordIntervalMs: null,
        durationMs: null,
        currentMa: null,
        loop: { startStepId: 2, cycleCount: 20 },
      },
    ],
  });

  return {
    id: 'na_hard_carbon_gitt',
    title: '钠电硬碳负极 GITT',
    subtitle: '2.0–0.01 V 高电位斜坡吸附区 + 0.1 V 闭孔填充低电位平台（载流子 Na⁺）',
    analysisKind: 'gitt',
    materialProfileId: 'hard_carbon',
    mobileIon: 'Na+',
    dataset,
    recommendedRecipe: {
      ...createDefaultWorkbenchRecipe(),
      cfxSystem: false,
      defaultMaterialProfileId: 'hard_carbon',
      cellConfiguration: 'half_cell',
      diffusionGeometryMode: 'spherical_particle',
      geometryInputMode: 'spherical_particle',
      particleRadiusUm,
      electrodeDiameterMm: 12,
      electrodeAreaCm2: null,
    },
    highlights: [
      '自动绑定载流子 Na⁺ 与扩散符号 D_Na / D_Na⁺',
      '高电位斜坡吸附区呈现 ~10⁻¹¹ cm²/s 级快扩散',
      '0.1 V 闭孔填充平台区体现表观扩散系数下降与两相特征标记',
    ],
  };
}

function buildCoinSinglePulseDcirDemo(): MultiChemistryDemoScenarioV1 {
  const fileName = 'Demo-CoinCell-MultiPotential-SinglePulse-DCIR.ndax';
  const builder = new SyntheticDatasetBuilder('coin_single_pulse_dcir', fileName);
  const pulseCurrentA = -0.002; // -2 mA pulse
  const condCurrentA = -0.002; // Same current magnitude avoids false two-current pair matching

  const stages = [
    { ocvV: 4.10, r0: 18, rCt: 12 },
    { ocvV: 3.88, r0: 19, rCt: 15 },
    { ocvV: 3.68, r0: 21, rCt: 19 },
    { ocvV: 3.48, r0: 23, rCt: 24 },
    { ocvV: 3.25, r0: 27, rCt: 32 },
  ];

  const pulseTimes = Array.from({ length: 31 }, (_, s) => s); // 0..30s at 1 Hz
  const preRestSamples = [0, 60, 75, 90, 105, 115, 120];
  const postRestSamples = [0, 30, 60, 90, 120];
  const condSamples = [0, 150, 300, 450, 600];

  for (let i = 0; i < stages.length; i += 1) {
    const stage = stages[i];
    builder.appendStep({
      analysisStepId: `dcir-pre-rest-${i + 1}`,
      vendorStepId: '1',
      vendorStepType: 'Rest',
      canonicalStepType: 'rest',
      sampleTimesS: preRestSamples,
      currentAtS: () => 0,
      voltageAtS: () => stage.ocvV,
    });

    builder.appendStep({
      analysisStepId: `dcir-pulse-${i + 1}`,
      vendorStepId: '2',
      vendorStepType: 'CC_DChg',
      canonicalStepType: 'discharge',
      sampleTimesS: pulseTimes,
      currentAtS: () => pulseCurrentA,
      voltageAtS: (t) =>
        stage.ocvV + pulseCurrentA * (stage.r0 + stage.rCt * (1 - Math.exp(-t / 12))),
    });

    builder.appendStep({
      analysisStepId: `dcir-post-rest-${i + 1}`,
      vendorStepId: '3',
      vendorStepType: 'Rest',
      canonicalStepType: 'rest',
      sampleTimesS: postRestSamples,
      currentAtS: () => 0,
      voltageAtS: (t) => stage.ocvV - 0.015 * Math.exp(-t / 30),
    });

    if (i < stages.length - 1) {
      const nextOcvV = stages[i + 1].ocvV;
      builder.appendStep({
        analysisStepId: `dcir-cond-${i + 1}`,
        vendorStepId: '4',
        vendorStepType: 'CC_DChg',
        canonicalStepType: 'discharge',
        sampleTimesS: condSamples,
        currentAtS: () => condCurrentA,
        voltageAtS: (t) => {
          const frac = t / 600;
          return stage.ocvV + (nextOcvV - stage.ocvV) * frac + condCurrentA * stage.r0;
        },
      });
    }
  }

  const dataset = builder.build({
    id: 'demo-coin-single-pulse-dcir',
    fileName,
    activeMassMg: 5.0,
    remark: 'Coin cell multi-potential single-pulse DCIR (1s/5s/10s/18s/30s)',
    currentRangeMa: 10,
    voltageRangeV: 5,
    programSteps: [
      { stepId: 1, stepTypeCode: 4, recordIntervalMs: 15_000, durationMs: 120_000, currentMa: 0 },
      {
        stepId: 2,
        stepTypeCode: 2,
        recordIntervalMs: 1_000,
        durationMs: 30_000,
        currentMa: -2,
        stopVoltageV: 2.5,
      },
      { stepId: 3, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 120_000, currentMa: 0 },
      { stepId: 4, stepTypeCode: 2, recordIntervalMs: 150_000, durationMs: 600_000, currentMa: -0.5 },
    ],
  });

  return {
    id: 'coin_single_pulse_dcir',
    title: '扣电多电位单脉冲 DCIR',
    subtitle: '4.10→3.25 V 五个电位点 30 s 单脉冲阶跃，覆盖 1s/2s/5s/10s/18s/30s 全时刻电阻',
    analysisKind: 'dcr',
    materialProfileId: null,
    mobileIon: 'Li+',
    dataset,
    recommendedRecipe: {
      ...createDefaultWorkbenchRecipe(),
      cfxSystem: false,
      protocolOverride: 'dcr',
      cellConfiguration: 'half_cell',
    },
    highlights: [
      '零材料/几何配置门槛，导入即识别为 pulse-dcr-single-v1',
      '单调反映欧姆+极化阻抗随时间（1s→30s）与低电位上升趋势',
      '自动透传各脉冲发生时刻与基线开路电位 OCV',
    ],
  };
}

function buildFullCellHppcDemo(): MultiChemistryDemoScenarioV1 {
  const fileName = 'Demo-FullCell-Bidirectional-HPPC-100to10SOC.ndax';
  const builder = new SyntheticDatasetBuilder('full_cell_hppc', fileName);
  const qNominalAh = 2.5;
  const disPulseCurrentA = -2.5; // 1 C discharge
  const chgPulseCurrentA = 1.875; // 0.75 C regen charge
  const socStepAh = qNominalAh * 0.1; // 0.25 Ah per 10% SOC interval

  // 10 SOC points: 100%, 90%, ..., 10% SOC
  const socLevels = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10];
  const ocvBySoc = [4.18, 4.06, 3.96, 3.86, 3.77, 3.69, 3.63, 3.57, 3.49, 3.22];
  const r0BySoc = [0.024, 0.021, 0.020, 0.019, 0.018, 0.018, 0.020, 0.023, 0.030, 0.048];
  const rCtBySoc = [0.020, 0.017, 0.015, 0.014, 0.013, 0.013, 0.016, 0.020, 0.028, 0.052];

  const preRestSamples = [0, 30, 60, 75, 90, 105, 115, 120];
  const midRestSamples = [0, 5, 10, 15, 20, 25, 30, 35, 40];
  const postRestSamples = [0, 20, 40, 60];
  const full30s = Array.from({ length: 31 }, (_, s) => s);
  const early18s = Array.from({ length: 19 }, (_, s) => s); // Early cutoff at 10% SOC (< 30s)
  const full10s = Array.from({ length: 11 }, (_, s) => s);
  const condSamples = [0, 90, 180, 270, 360];

  for (let i = 0; i < socLevels.length; i += 1) {
    const soc = socLevels[i];
    const ocvV = ocvBySoc[i];
    const r0 = r0BySoc[i];
    const rCt = rCtBySoc[i];
    const isCutoffPulse = soc === 10;
    const temperatureC = isCutoffPulse ? 5 : 25; // Low temp + low SOC triggers 2.5 V limit early
    const disDurationS = isCutoffPulse ? 18 : 30;
    const pulseNetAh =
      (disPulseCurrentA * disDurationS) / 3600 + (chgPulseCurrentA * 10) / 3600;
    // Adjust conditioning current so total net capacity change per cycle equals exact -10% SOC (-0.25 Ah).
    const condCurrentA = ((-socStepAh - pulseNetAh) * 3600) / 360;

    builder.appendStep({
      analysisStepId: `hppc-pre-rest-${soc}`,
      vendorStepId: '1',
      vendorStepType: 'Rest',
      canonicalStepType: 'rest',
      sampleTimesS: preRestSamples,
      currentAtS: () => 0,
      voltageAtS: () => ocvV,
      temperatureC,
    });

    // 30 s discharge pulse (10% SOC pulse hits 2.50 V cutoff at t = 18 s)
    builder.appendStep({
      analysisStepId: `hppc-dis-${soc}`,
      vendorStepId: '2',
      vendorStepType: 'CC_DChg',
      canonicalStepType: 'discharge',
      sampleTimesS: isCutoffPulse ? early18s : full30s,
      currentAtS: () => disPulseCurrentA,
      voltageAtS: (t) => {
        if (isCutoffPulse) {
          // Starts at 3.22 - 2.5*0.048 = 3.10 V and hits stopVoltageV = 2.50 V smoothly at t = 18 s
          const v0 = ocvV + disPulseCurrentA * r0;
          return v0 - (v0 - 2.50) * (t / 18);
        }
        return ocvV + disPulseCurrentA * (r0 + rCt * (1 - Math.exp(-t / 10)));
      },
      temperatureC,
    });

    // 40 s inter-pulse rest
    builder.appendStep({
      analysisStepId: `hppc-mid-rest-${soc}`,
      vendorStepId: '3',
      vendorStepType: 'Rest',
      canonicalStepType: 'rest',
      sampleTimesS: midRestSamples,
      currentAtS: () => 0,
      voltageAtS: (t) => (ocvV - 0.015) - 0.005 * Math.exp(-t / 8),
      temperatureC,
    });

    // 10 s regen charge pulse
    builder.appendStep({
      analysisStepId: `hppc-chg-${soc}`,
      vendorStepId: '4',
      vendorStepType: 'CC_Chg',
      canonicalStepType: 'charge',
      sampleTimesS: full10s,
      currentAtS: () => chgPulseCurrentA,
      voltageAtS: (t) =>
        (ocvV - 0.015) + chgPulseCurrentA * (r0 * 0.95 + rCt * 0.9 * (1 - Math.exp(-t / 10))),
      temperatureC,
    });

    builder.appendStep({
      analysisStepId: `hppc-post-rest-${soc}`,
      vendorStepId: '5',
      vendorStepType: 'Rest',
      canonicalStepType: 'rest',
      sampleTimesS: postRestSamples,
      currentAtS: () => 0,
      voltageAtS: () => ocvV - 0.01,
      temperatureC,
    });

    // 10% SOC conditioning step (down to 0% SOC so total sweep equals nominal 2.5 Ah)
    builder.appendStep({
      analysisStepId: `hppc-cond-${soc}`,
      vendorStepId: '6',
      vendorStepType: 'CC_DChg',
      canonicalStepType: 'discharge',
      sampleTimesS: condSamples,
      currentAtS: () => condCurrentA,
      voltageAtS: (t) => {
        const nextOcv = i + 1 < ocvBySoc.length ? ocvBySoc[i + 1] : 2.85;
        return ocvV + (nextOcv - ocvV) * (t / 360) + condCurrentA * r0;
      },
      temperatureC: 25,
    });
  }

  const dataset = builder.build({
    id: 'demo-full-cell-hppc',
    fileName,
    activeMassMg: null,
    remark: 'Full cell bidirectional HPPC 100%-10% SOC with 10% SOC cutoff at 5C',
    currentRangeMa: 10_000,
    voltageRangeV: 5,
    programSteps: [
      { stepId: 1, stepTypeCode: 4, recordIntervalMs: 15_000, durationMs: 120_000, currentMa: 0 },
      {
        stepId: 2,
        stepTypeCode: 2,
        recordIntervalMs: 1_000,
        durationMs: 30_000,
        currentMa: -2_500,
        stopVoltageV: 2.5,
      },
      { stepId: 3, stepTypeCode: 4, recordIntervalMs: 5_000, durationMs: 40_000, currentMa: 0 },
      {
        stepId: 4,
        stepTypeCode: 1,
        recordIntervalMs: 1_000,
        durationMs: 10_000,
        currentMa: 1_875,
        stopVoltageV: 4.25,
      },
      { stepId: 5, stepTypeCode: 4, recordIntervalMs: 20_000, durationMs: 60_000, currentMa: 0 },
      { stepId: 6, stepTypeCode: 2, recordIntervalMs: 90_000, durationMs: 360_000, currentMa: -2_500 },
    ],
  });

  return {
    id: 'full_cell_hppc',
    title: '整芯双向 HPPC (100%→10% SOC)',
    subtitle: '30 s 放电 + 40 s 静置 + 10 s 回充 + 10% SOC 调荷；含 10% SOC 低温限压早截断事件',
    analysisKind: 'dcr',
    materialProfileId: null,
    mobileIon: 'Li+',
    dataset,
    recommendedRecipe: {
      ...createDefaultWorkbenchRecipe(),
      cfxSystem: false,
      protocolOverride: 'hppc',
      cellConfiguration: 'full_cell',
    },
    socBasis: {
      qrefAh: qNominalAh,
      initialSocPct: 100,
    },
    highlights: [
      '自动配对 10 组充放双向 HPPC（hppcPairId）并区分极性',
      '10% SOC 低温（5 °C）放电脉冲在 18 s 触发 2.50 V 早截断标注（earlyCutoffTerminated）',
      '展示经典 U 型 DCR–SOC 曲线与 1s / 5s / 10s / 18s / 30s 多时间尺度对比',
    ],
  };
}

let cachedScenarios: readonly MultiChemistryDemoScenarioV1[] | null = null;

export function listMultiChemistryDemoScenarios(): readonly MultiChemistryDemoScenarioV1[] {
  if (cachedScenarios === null) {
    cachedScenarios = [
      buildNcm811HalfCellGittDemo(),
      buildLfpTwoPhaseGittDemo(),
      buildGraphiteAnodeGittDemo(),
      buildNaHardCarbonGittDemo(),
      buildCoinSinglePulseDcirDemo(),
      buildFullCellHppcDemo(),
    ];
  }
  return cachedScenarios;
}

export function getMultiChemistryDemoScenario(
  id: MultiChemistryDemoIdV1,
): MultiChemistryDemoScenarioV1 | null {
  return listMultiChemistryDemoScenarios().find((scenario) => scenario.id === id) ?? null;
}
