import type { OriginStylePreset } from '../../platform/originBridge';
import type { XlsxCellValue, XlsxSheet } from '../../platform/xlsx';
import {
  extractPittCrossModalSeries,
  type PittAnalysisResult,
  type PittDataset,
} from '../../science/pitt';

export { extractPittCrossModalSeries };

function matrixToXlsxSheet(name: string, matrix: XlsxCellValue[][]): XlsxSheet {
  const columns = (matrix[0] ?? []).map((cell, idx) =>
    cell !== null && cell !== undefined && String(cell).trim() !== ''
      ? String(cell)
      : `Col_${idx + 1}`,
  );
  const rows = matrix.slice(1).map((row) => {
    const rec: Record<string, XlsxCellValue> = {};
    for (let c = 0; c < columns.length; c += 1) {
      rec[columns[c]] = row[c] ?? null;
    }
    return rec;
  });
  return { name, columns, rows };
}

export function buildPittWorkbookSheets(
  dataset: PittDataset,
  result: PittAnalysisResult,
): XlsxSheet[] {
  const summaryMatrix: XlsxCellValue[][] = [
    [
      'Step',
      'Polarity',
      'E_start (V)',
      'E_target (V)',
      'E_eq (V)',
      'Delta_E (V)',
      'E_mid (V)',
      'Duration (s)',
      'Delta_Q_Faradaic (C)',
      'Delta_Q_used (C)',
      'Cottrell_M (A*s^0.5)',
      'Short_Tau_Min (s)',
      'Short_Tau_Max (s)',
      'Theta_max_short',
      'D_short (cm2/s)',
      'D_short (m2/s)',
      'Eigen_Slope_m (s^-1)',
      'Eigen_Intercept_b0',
      'Eigen_R2',
      'Long_Tau_Min (s)',
      'Long_Tau_Max (s)',
      'Theta_min_long',
      'D_long (cm2/s)',
      'D_long (m2/s)',
      'D_long_over_D_short',
      'I_end_over_I_peak (%)',
      'Applied_I_bg (A)',
      'Short_QC',
      'Long_QC',
      'QC_Status',
      'QC_Flags',
    ],
    ...result.steps.map((s) => [
      s.stepNumber,
      s.polarity,
      s.startPotentialV,
      s.targetPotentialV,
      s.equilibriumPotentialV,
      s.deltaPotentialV,
      s.midPotentialV,
      s.stepDurationS,
      s.faradaicChargeC,
      s.effectiveDeltaQUsedC,
      s.shortTime.cottrellSlopeM,
      s.shortTime.tauMinS,
      s.shortTime.tauMaxS,
      s.shortTime.thetaMaxShort,
      s.dShortCm2PerS,
      s.dShortM2PerS,
      s.longTime.slopeMPerS,
      s.longTime.interceptB0,
      s.longTime.rSquared,
      s.longTime.tauMinS,
      s.longTime.tauMaxS,
      s.longTime.thetaMinLong,
      s.dLongCm2PerS,
      s.dLongM2PerS,
      s.dLongOverDShortRatio,
      s.backgroundAudit.endToPeakRatio * 100,
      s.backgroundAudit.appliedBackgroundCurrentA,
      s.shortTime.qcStatus,
      s.longTime.qcStatus,
      s.qcStatus,
      s.qcFlags.join(';'),
    ]),
  ];

  const transientMatrix: XlsxCellValue[][] = [
    [
      'Step',
      'E_target (V)',
      'Tau (s)',
      'Tau^-0.5 (s^-0.5)',
      'I_Faradaic (A)',
      '|I_F|*Tau^0.5 (A*s^0.5)',
      'ln|I_F|',
      'In_Short_Window',
      'In_Long_Window',
    ],
  ];
  for (let i = 0; i < result.steps.length; i += 1) {
    const s = result.steps[i];
    const d = s.diagnostics;
    const stride = d.tauS.length > 500 ? Math.ceil(d.tauS.length / 500) : 1;
    for (let k = 0; k < d.tauS.length; k += stride) {
      transientMatrix.push([
        s.stepNumber,
        s.targetPotentialV,
        d.tauS[k],
        d.invSqrtTau[k],
        d.faradaicCurrentA[k],
        d.iSqrtTau[k],
        d.lnAbsFaradaicCurrent[k],
        d.inShortWindow[k],
        d.inLongWindow[k],
      ]);
    }
  }

  const crossModalPts = extractPittCrossModalSeries(dataset, result);
  const crossMatrix: XlsxCellValue[][] = [
    [
      'Step',
      'Target_Potential (V)',
      'Equilibrium_Potential (V)',
      'D_short (cm2/s)',
      'D_long (cm2/s)',
      'QC_Status',
    ],
    ...crossModalPts.map((pt) => [
      pt.stepNumber,
      pt.targetPotentialV,
      pt.equilibriumPotentialV,
      pt.dShortCm2PerS,
      pt.dLongCm2PerS,
      pt.qcStatus,
    ]),
  ];

  const metaMatrix: XlsxCellValue[][] = [
    ['Property', 'Value'],
    ['Algorithm_Version', result.algorithmVersion],
    ['File_Name', dataset.fileName],
    ['Source_Path', dataset.sourcePath ?? dataset.fileName],
    ['Dataset_ID', dataset.datasetId],
    ['Content_Signature', dataset.contentSignature],
    ['Source_Format', dataset.sourceFormat],
    ['Film_Thickness_m', result.thicknessM],
    ['Film_Thickness_um', result.thicknessUm],
    ['Electrode_Area_m2', result.electrodeAreaM2],
    ['Total_Steps', result.steps.length],
    ['Passed_Steps', result.passedStepCount],
    ['Review_Steps', result.reviewStepCount],
    ['Rejected_Steps', result.rejectedStepCount],
    ['Mean_D_short_cm2_s', result.meanDShortCm2PerS],
    ['Mean_D_long_cm2_s', result.meanDLongCm2PerS],
  ];

  return [
    matrixToXlsxSheet('PITT_Step_Summary', summaryMatrix),
    matrixToXlsxSheet('PITT_CrossModal_D_E', crossMatrix),
    matrixToXlsxSheet('PITT_Transient_Fits', transientMatrix),
    matrixToXlsxSheet('PITT_Metadata', metaMatrix),
  ];
}

export interface BuildPittOriginPayloadOptions {
  selectedStepNumber?: number;
  stylePreset?: OriginStylePreset;
  plotFont?: 'Arial' | 'Times New Roman';
}

export function buildPittOriginPayload(
  dataset: PittDataset,
  result: PittAnalysisResult,
  options?: BuildPittOriginPayloadOptions,
): Record<string, unknown> {
  const targetStepNum = options?.selectedStepNumber ?? result.steps[0]?.stepNumber ?? 1;
  const repStep =
    result.steps.find((s) => s.stepNumber === targetStepNum) ?? result.steps[0] ?? null;

  const stepSummaryRows = result.steps.map((s) => ({
    step_index: s.stepNumber,
    step_number: s.stepNumber,
    polarity: s.polarity,
    start_potential_v: s.startPotentialV,
    potential_v: s.equilibriumPotentialV,
    target_potential_v: s.targetPotentialV,
    equilibrium_potential_v: s.equilibriumPotentialV,
    mid_potential_v: s.midPotentialV,
    delta_potential_v: s.deltaPotentialV,
    faradaic_charge_c: s.faradaicChargeC,
    cottrell_slope_m: s.shortTime.cottrellSlopeM,
    cottrell_r2: s.shortTime.olsRSquared,
    theta_max_short: s.shortTime.thetaMaxShort,
    d_short_cm2_s: s.shortTime.qcStatus !== 'rejected' ? s.dShortCm2PerS : null,
    d_short_m2_s: s.shortTime.qcStatus !== 'rejected' ? s.dShortM2PerS : null,
    eigen_slope_m_per_s: s.longTime.slopeMPerS,
    eigen_intercept_b0: s.longTime.interceptB0,
    eigen_r2: s.longTime.rSquared,
    theta_min_long: s.longTime.thetaMinLong,
    d_long_cm2_s: s.longTime.qcStatus !== 'rejected' ? s.dLongCm2PerS : null,
    d_long_m2_s: s.longTime.qcStatus !== 'rejected' ? s.dLongM2PerS : null,
    d_long_over_d_short: s.dLongOverDShortRatio,
    qc_status: s.qcStatus,
    qc_flags: s.qcFlags,
  }));

  const lnScaleMaOffset = Math.log(1000);
  const representativeTransient = repStep
    ? {
        label: `Step #${repStep.stepNumber} (${repStep.targetPotentialV.toFixed(2)} V)`,
        step_number: repStep.stepNumber,
        potential_v: repStep.targetPotentialV,
        current_unit: 'mA',
        short_qc_status: repStep.shortTime.qcStatus,
        long_qc_status: repStep.longTime.qcStatus,
        tau_s: repStep.diagnostics.tauS,
        inv_sqrt_tau: repStep.diagnostics.invSqrtTau,
        current_ma: repStep.diagnostics.faradaicCurrentA.map((c) => c * 1e3),
        i_sqrt_tau: repStep.diagnostics.iSqrtTau.map((v) => v * 1e3),
        ln_abs_i: repStep.diagnostics.lnAbsFaradaicCurrent.map((v) =>
          v !== null ? v + lnScaleMaOffset : null,
        ),
        cottrell_plateau:
          repStep.shortTime.qcStatus !== 'rejected' && repStep.shortTime.cottrellSlopeM !== null
            ? repStep.shortTime.cottrellSlopeM * 1e3
            : null,
        cottrell_window_s:
          repStep.shortTime.qcStatus !== 'rejected' &&
          repStep.shortTime.tauMinS !== null &&
          repStep.shortTime.tauMaxS !== null
            ? [repStep.shortTime.tauMinS, repStep.shortTime.tauMaxS]
            : null,
        eigen_slope:
          repStep.longTime.qcStatus !== 'rejected' ? repStep.longTime.slopeMPerS : null,
        eigen_intercept:
          repStep.longTime.qcStatus !== 'rejected' && repStep.longTime.interceptB0 !== null
            ? repStep.longTime.interceptB0 + lnScaleMaOffset
            : null,
        eigen_r2: repStep.longTime.rSquared,
        eigen_window_s:
          repStep.longTime.qcStatus !== 'rejected' &&
          repStep.longTime.tauMinS !== null &&
          repStep.longTime.tauMaxS !== null
            ? [repStep.longTime.tauMinS, repStep.longTime.tauMaxS]
            : null,
      }
    : null;

  const sampleEntry = {
    dataset_id: dataset.datasetId,
    file_name: dataset.fileName,
    source_path: dataset.sourcePath ?? dataset.fileName,
    thickness_m: result.thicknessM,
    thickness_um: result.thicknessUm,
    full_trace: {
      time_s: dataset.fullTimeS,
      potential_v: dataset.fullPotentialV,
      current_a: dataset.fullCurrentA,
      current_ma: dataset.fullCurrentA.map((c) => c * 1e3),
    },
    steps: stepSummaryRows,
    diffusivity_vs_potential: stepSummaryRows,
    representative_step: representativeTransient,
  };

  return {
    scope: 'pitt',
    style_preset: options?.stylePreset ?? 'acs_modern',
    plot_font: options?.plotFont ?? 'Arial',
    pitt: sampleEntry,
    pitt_samples: [sampleEntry],
  };
}
