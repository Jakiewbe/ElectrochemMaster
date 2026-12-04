import type { CycleBranchTrace, CyclingDataset } from '../../science/cycling';
import { sha256Hex } from '../../science/hash';
import { deriveCyclingDatasetId } from './parseCyclingDataset';

const DEMO_FILE_NAME = 'NCM_TwoPlateau_Rate_And_Cycling_25Cyc.demo.ecdata';

/**
 * Inverse-able analytical two-plateau cathode isotherm Q_eq(V) (mAh/g) across [3.0 V, 4.3 V]:
 *   q_eq(V) = Q1 / (1 + exp(-(V - E1)/w1)) + Q2 / (1 + exp(-(V - E2)/w2)) + c_dl * (V - 3.0)
 * Provides exact smooth double-peak dQ/dV redox signatures plus realistic kinetic polarization
 * and multi-stage rate + cycling degradation.
 */
function equilibriumSpecificCapMahPerG(voltageV: number, usableScale: number): number {
  const q1 = 96 * usableScale;
  const e1 = 3.71;
  const w1 = 0.032;

  const q2 = 94 * usableScale;
  const e2 = 4.02;
  const w2 = 0.038;

  const term1 = q1 / (1 + Math.exp(-(voltageV - e1) / w1));
  const term2 = q2 / (1 + Math.exp(-(voltageV - e2) / w2));
  const linearBg = 6.0 * usableScale * Math.max(0, voltageV - 3.0);
  return term1 + term2 + linearBg;
}

export function createCyclingRateDemoDataset(): CyclingDataset {
  const activeMassMg = 12.0; // 0.012 g -> 1C (200 mAh/g) = 2.40 mA
  const massG = activeMassMg / 1000;
  const oneCMa = 2.4;

  // 25 cycles:
  // 1-3:   0.2C (formation + initial low-rate baseline)
  // 4-6:   0.5C
  // 7-9:   1.0C
  // 10-12: 2.0C
  // 13-15: 0.2C (rate recovery verification)
  // 16-25: 1.0C (extended cycling fade + polarization growth)
  const cRatesByCycle: number[] = [
    0.2, 0.2, 0.2,
    0.5, 0.5, 0.5,
    1.0, 1.0, 1.0,
    2.0, 2.0, 2.0,
    0.2, 0.2, 0.2,
    1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0,
  ];

  const branches: CycleBranchTrace[] = [];
  let elapsedS = 0;
  let totalRecords = 0;
  const nGrid = 181;
  const vLow = 3.15;
  const vHigh = 4.28;

  for (let idx = 0; idx < cRatesByCycle.length; idx += 1) {
    const cycleNumber = idx + 1;
    const cRate = cRatesByCycle[idx];
    const currentMagMa = oneCMa * cRate;

    // Gradual loss of active lithium inventory + rate-dependent utilization
    const agingLoss = idx <= 14 ? idx * 0.0009 : 0.0135 + (idx - 14) * 0.0032;
    const rateUtilization =
      cRate <= 0.25 ? 1.0 : cRate <= 0.55 ? 0.955 : cRate <= 1.05 ? 0.895 : 0.79;
    const usableScale = Math.max(0.7, (1 - agingLoss) * rateUtilization);

    // Kinetic + ohmic overpotential grows with C-rate and cycle aging (shifts dQ/dV peaks)
    const agingResistanceOhm = 12.0 + idx * 0.85; // Ohms on coin cell -> ~2-25 mV shift
    const etaChargeV = (currentMagMa * 1e-3) * agingResistanceOhm + 0.008 * Math.log1p(cRate * 2);
    const etaDischargeV = (currentMagMa * 1e-3) * agingResistanceOhm + 0.009 * Math.log1p(cRate * 2);

    // Cycle 1 formation SEI extra irreversible charge capacity (~5.4% SEI loss), later ~0.25%
    const seiIrrevFactor = cycleNumber === 1 ? 1.056 : 1.0025;

    // --- Charge Branch ---
    const chgV: number[] = [];
    const chgQMah: number[] = [];
    const chgTimeS: number[] = [];
    const chgIMa: number[] = [];

    const eqChgStart = equilibriumSpecificCapMahPerG(vLow - etaChargeV, usableScale);
    for (let k = 0; k < nGrid; k += 1) {
      const vMeasured = vLow + ((vHigh - vLow) * k) / (nGrid - 1);
      const vEq = vMeasured - etaChargeV;
      const specQ =
        Math.max(0, equilibriumSpecificCapMahPerG(vEq, usableScale) - eqChgStart) * seiIrrevFactor;
      const qMah = specQ * massG;
      if (k > 0) {
        const dq = Math.max(0, qMah - chgQMah[k - 1]);
        elapsedS += (dq * 3600) / currentMagMa;
      }
      chgV.push(Number(vMeasured.toFixed(5)));
      chgQMah.push(qMah);
      chgTimeS.push(elapsedS);
      chgIMa.push(currentMagMa);
    }

    branches.push({
      cycleNumber,
      polarity: 'charge',
      branchOrder: branches.length,
      stepIndices: [idx * 2 + 1],
      timeS: chgTimeS,
      voltageV: chgV,
      currentMa: chgIMa,
      capacityMah: chgQMah,
      hasCvHoldTail: false,
      cvTailStartIndex: null,
      cvTailStartIsExclusive: true,
      hadTimeGap: false,
    });
    totalRecords += chgV.length;
    elapsedS += 120; // 2 min rest between charge and discharge

    // --- Discharge Branch ---
    const dchgV: number[] = [];
    const dchgQMah: number[] = [];
    const dchgTimeS: number[] = [];
    const dchgIMa: number[] = [];

    const eqDchgHigh = equilibriumSpecificCapMahPerG(vHigh + etaDischargeV, usableScale);
    for (let k = 0; k < nGrid; k += 1) {
      const vMeasured = vHigh - ((vHigh - vLow) * k) / (nGrid - 1);
      const vEq = vMeasured + etaDischargeV;
      const specQ = Math.max(0, eqDchgHigh - equilibriumSpecificCapMahPerG(vEq, usableScale));
      const qMah = specQ * massG;
      if (k > 0) {
        const dq = Math.max(0, qMah - dchgQMah[k - 1]);
        elapsedS += (dq * 3600) / currentMagMa;
      }
      dchgV.push(Number(vMeasured.toFixed(5)));
      dchgQMah.push(qMah);
      dchgTimeS.push(elapsedS);
      dchgIMa.push(-currentMagMa);
    }

    branches.push({
      cycleNumber,
      polarity: 'discharge',
      branchOrder: branches.length,
      stepIndices: [idx * 2 + 2],
      timeS: dchgTimeS,
      voltageV: dchgV,
      currentMa: dchgIMa,
      capacityMah: dchgQMah,
      hasCvHoldTail: false,
      cvTailStartIndex: null,
      cvTailStartIsExclusive: true,
      hadTimeGap: false,
    });
    totalRecords += dchgV.length;
    elapsedS += 120;
  }

  const contentSignature = sha256Hex(
    `cycling-demo-v1:${DEMO_FILE_NAME}:cycles=${cRatesByCycle.length}:points=${totalRecords}`,
  );
  const datasetId = deriveCyclingDatasetId(DEMO_FILE_NAME);

  return {
    schemaVersion: 'cycling-dataset-v1',
    datasetId,
    fileName: DEMO_FILE_NAME,
    sourcePath: DEMO_FILE_NAME,
    contentSignature,
    sourceFormat: 'demo_synthetic',
    capacityConvention: 'per_step_or_half_cycle',
    cycleNumberSource: 'vendor_step_cycle',
    totalRecords,
    cycleNumbers: Array.from({ length: cRatesByCycle.length }, (_, i) => i + 1),
    firstActivePolarity: 'charge',
    branches,
    metadata: {
      instrumentId: 'ElectrochemMaster Synthetic Oracle',
      channelId: 'CH-DEMO-01',
      activeMassMg,
      currentRangeMa: 10,
      voltageRangeV: 5,
      remark: '双平台正极材料 0.2C-2C 倍率阶梯恢复与 1C 循环极化演变演示数据 (1C = 2.40 mA, m = 12.0 mg)',
      parserProfileId: 'cycling-synthetic-two-plateau-v1',
    },
    warnings: [],
  };
}

export const CYCLING_DEMO_NOMINAL_ONE_C_MA = 2.4;
