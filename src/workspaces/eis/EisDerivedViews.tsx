import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, RotateCcw } from 'lucide-react';
import {
  ComplexCapacitanceChart,
  WarburgRegressionChart,
  type CapacitanceUnitMode,
} from '../../components/eis/ComplexCapacitanceChart';
import { SlidingIndicator, useSlidingIndicator } from '../../components/ui/motionPrimitives';
import { spectrumContentSignature, spectrumKey } from '../../eis/spectrumState';
import type { FitOutcome, SpectrumData } from '../../eis/types';
import { saveBlobWithNativeDialog } from '../../platform/nativeFiles';
import type { XlsxCellValue, XlsxSheet } from '../../platform/xlsx';
import {
  areaToCm2, areaToSquareMeters, celsiusToKelvin, computeComplexCapacitanceSpectrum,
  computeIonicConductivity, computeWarburgDiffusion, concentrationToMolPerM3,
  estimateHfRealInterceptOhm, extractBranchEffectiveCapacitance, extractModelBranchesFromFit,
  lengthToCm, resolveTopSeriesInductanceFromFit, resolveTopSeriesRsFromFit,
  type AreaUnit, type BranchEffectiveCapacitanceResult, type BulkResistanceSource,
  type ComplexCapacitanceMode, type ComplexCapacitanceResult, type ConcentrationUnit,
  type ConductivityGeometryInput, type DerivedQcStatus, type IonicConductivityResult,
  type LengthUnit, type WarburgDiffusivityMode, type WarburgDiffusionResult,
} from '../../science/eisDerived';
import { fmtEisVal, shortEisName } from './eisShared';

export type EisDerivedSubView = 'warburg' | 'capacitance_conductivity' | 'complex_capacitance';
export type WorkbookSheetInput = XlsxSheet;

export interface EisDerivedState {
  subView: EisDerivedSubView;
  contentSig?: string;
  warburgFMinHz: string; warburgFMaxHz: string; warburgMode: WarburgDiffusivityMode;
  electronCount: string; temperatureC: string;
  concentrationValue: string; concentrationUnit: ConcentrationUnit;
  absDeDcValue: string; absDeDcUnit: 'V_m3_mol' | 'V_cm3_mol';
  geometryMode: 'pellet_area_thickness' | 'cell_constant';
  thicknessValue: string; thicknessUnit: LengthUnit;
  areaValue: string; areaUnit: AreaUnit;
  cellConstantCmInv: string; rbSource: BulkResistanceSource; manualRbOhm: string;
  customBranchEnabled: boolean; customRsOhm: string; customRpOhm: string; customQ: string; customAlpha: string;
  capMode: ComplexCapacitanceMode; subRsOhm: string; subInductanceH: string;
  capUnitMode: CapacitanceUnitMode; activeMassG: string;
}

export const DEFAULT_EIS_DERIVED_STATE: EisDerivedState = {
  subView: 'warburg', warburgFMinHz: '', warburgFMaxHz: '', warburgMode: 'ideal_dilute',
  electronCount: '1', temperatureC: '25', concentrationValue: '1.0', concentrationUnit: 'mol_L',
  absDeDcValue: '', absDeDcUnit: 'V_m3_mol', geometryMode: 'pellet_area_thickness',
  thicknessValue: '500', thicknessUnit: 'um', areaValue: '1.13', areaUnit: 'cm2',
  cellConstantCmInv: '0.10', rbSource: 'fit_Rs', manualRbOhm: '',
  customBranchEnabled: false, customRsOhm: '', customRpOhm: '', customQ: '', customAlpha: '0.85',
  capMode: 'raw_cell', subRsOhm: '', subInductanceH: '', capUnitMode: 'F', activeMassG: '',
};

export function pickLowFreqQuarterMaxHz(spectrum?: SpectrumData | null): string {
  if (!spectrum || spectrum.freq_hz.length < 4) return '';
  const positive = spectrum.freq_hz.filter((f) => Number.isFinite(f) && f > 0).sort((a, b) => a - b);
  if (positive.length < 4) return '';
  const idx = Math.max(3, Math.min(positive.length - 1, Math.ceil(positive.length * 0.25) - 1));
  return String(Number(positive[idx].toPrecision(4)));
}

export function createDefaultEisDerivedState(
  spectrum?: SpectrumData | null,
  _fit?: FitOutcome | null,
): EisDerivedState {
  return {
    ...DEFAULT_EIS_DERIVED_STATE,
    contentSig: spectrum ? spectrumContentSignature(spectrum) : undefined,
    warburgFMaxHz: pickLowFreqQuarterMaxHz(spectrum),
  };
}

export function resolveSpectrumDerivedState(
  derivedStateByKey: Readonly<Record<string, EisDerivedState>>,
  spectrum: SpectrumData | null,
  fit: FitOutcome | null,
): EisDerivedState {
  if (!spectrum) return createDefaultEisDerivedState(null, fit);
  const key = spectrumKey(spectrum);
  const saved = derivedStateByKey[key];
  if (!saved) return createDefaultEisDerivedState(spectrum, fit);
  const liveSig = spectrumContentSignature(spectrum);
  if (saved.contentSig && saved.contentSig !== liveSig) {
    return createDefaultEisDerivedState(spectrum, fit);
  }
  return saved;
}

function parseFiniteNum(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const val = Number(trimmed);
  return Number.isFinite(val) ? val : null;
}

const qcTone = (s: DerivedQcStatus): 'ok' | 'warn' | 'err' => (s === 'pass' ? 'ok' : s === 'review' ? 'warn' : 'err');
const qcLabel = (s: DerivedQcStatus): string => (s === 'pass' ? '通过' : s === 'review' ? '复核' : '拒算');
const ICON_BOX = {
  width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
} as const;

export interface EisDerivedEvaluation {
  warburg: WarburgDiffusionResult;
  branches: BranchEffectiveCapacitanceResult[];
  conductivity: IonicConductivityResult;
  complexCap: ComplexCapacitanceResult;
  resolvedAreaCm2: number | null;
  resolvedGeometry: ConductivityGeometryInput;
  resolvedRbOhm: number | null;
  hfInterceptOhm: number | null;
}

export function evaluateEisDerivedBundle(params: {
  spectrum: SpectrumData;
  fit: FitOutcome | null;
  isFitDirty?: boolean;
  excludedIndices?: ReadonlySet<number> | readonly number[];
  state: EisDerivedState;
}): EisDerivedEvaluation {
  const { spectrum, fit, isFitDirty = false, excludedIndices, state } = params;
  const areaRaw = parseFiniteNum(state.areaValue);
  const resolvedAreaM2 = areaRaw !== null && areaRaw > 0 ? areaToSquareMeters(areaRaw, state.areaUnit) : null;
  const resolvedAreaCm2 = areaRaw !== null && areaRaw > 0 ? areaToCm2(areaRaw, state.areaUnit) : null;

  const tempC = parseFiniteNum(state.temperatureC);
  const concRaw = parseFiniteNum(state.concentrationValue);
  const deDcRaw = parseFiniteNum(state.absDeDcValue);
  const warburg = computeWarburgDiffusion({
    freqHz: spectrum.freq_hz, zRealOhm: spectrum.z_real_ohm, zImagOhm: spectrum.z_imag_ohm,
    fMinHz: parseFiniteNum(state.warburgFMinHz), fMaxHz: parseFiniteNum(state.warburgFMaxHz),
    excludedIndices, mode: state.warburgMode, areaM2: resolvedAreaM2,
    electronCount: parseFiniteNum(state.electronCount),
    absDeDcVm3PerMol: deDcRaw !== null && deDcRaw > 0 ? (state.absDeDcUnit === 'V_cm3_mol' ? deDcRaw * 1e-6 : deDcRaw) : null,
    temperatureK: tempC !== null ? celsiusToKelvin(tempC) : null,
    concentrationMolPerM3: concRaw !== null && concRaw > 0 ? concentrationToMolPerM3(concRaw, state.concentrationUnit) : null,
  });

  const branches = fit
    ? extractModelBranchesFromFit(fit.model_key, fit.parameters, resolvedAreaCm2).map((b) =>
        isFitDirty && b.qcStatus === 'pass'
          ? { ...b, qcStatus: 'review' as const, qcMessage: '当前关联拟合参数已过期，建议重新拟合后复核有效电容。' }
          : b,
      )
    : [];
  if (state.customBranchEnabled) {
    const cRp = parseFiniteNum(state.customRpOhm);
    const cQ = parseFiniteNum(state.customQ);
    const cAlpha = parseFiniteNum(state.customAlpha);
    if (cRp !== null && cQ !== null && cAlpha !== null) {
      branches.push(extractBranchEffectiveCapacitance({
        branchId: 'manual', branchLabel: '手动输入支路 (Rp∥Q)',
        rsEffOhm: parseFiniteNum(state.customRsOhm), rsEffSource: 'manual',
        rpOhm: cRp, qValue: cQ, alpha: cAlpha, areaCm2: resolvedAreaCm2,
      }));
    }
  }

  const thickRaw = parseFiniteNum(state.thicknessValue);
  const kCellRaw = parseFiniteNum(state.cellConstantCmInv);
  const resolvedGeometry: ConductivityGeometryInput =
    state.geometryMode === 'pellet_area_thickness'
      ? { mode: 'pellet_area_thickness', thicknessCm: thickRaw !== null ? lengthToCm(thickRaw, state.thicknessUnit) : Number.NaN, areaCm2: resolvedAreaCm2 ?? Number.NaN }
      : { mode: 'cell_constant', cellConstantCmInv: kCellRaw ?? Number.NaN };

  const hfInterceptOhm = estimateHfRealInterceptOhm(spectrum.freq_hz, spectrum.z_real_ohm, spectrum.z_imag_ohm, excludedIndices);
  const fitTopRs = fit ? resolveTopSeriesRsFromFit(fit.model_key, fit.parameters) : null;
  const fitTopL = fit ? resolveTopSeriesInductanceFromFit(fit.model_key, fit.parameters) : null;
  const resolvedRbOhm =
    state.rbSource === 'fit_Rs' ? fitTopRs
      : state.rbSource === 'fit_Rsei' ? fit?.parameters.Rsei ?? null
      : state.rbSource === 'fit_Rct' ? fit?.parameters.Rct ?? null
      : state.rbSource === 'hf_real_intercept' ? hfInterceptOhm
      : parseFiniteNum(state.manualRbOhm);

  const isSourceFitBased = state.rbSource === 'fit_Rs' || state.rbSource === 'fit_Rsei' || state.rbSource === 'fit_Rct';
  const conductivity = computeIonicConductivity({
    rbOhm: resolvedRbOhm, rbSource: state.rbSource, isFitDirty: Boolean(isFitDirty && isSourceFitBased), geometry: resolvedGeometry,
  });

  const subRsIn = parseFiniteNum(state.subRsOhm);
  const subLIn = parseFiniteNum(state.subInductanceH);
  const complexCap = computeComplexCapacitanceSpectrum({
    freqHz: spectrum.freq_hz, zRealOhm: spectrum.z_real_ohm, zImagOhm: spectrum.z_imag_ohm,
    mode: state.capMode,
    subtractedRsOhm: subRsIn !== null ? subRsIn : (!isFitDirty ? fitTopRs : null) ?? hfInterceptOhm ?? 0,
    subtractedInductanceH: subLIn !== null ? subLIn : (!isFitDirty ? fitTopL : null) ?? 0,
    excludedIndices, areaCm2: resolvedAreaCm2, massG: parseFiniteNum(state.activeMassG),
  });

  return { warburg, branches, conductivity, complexCap, resolvedAreaCm2, resolvedGeometry, resolvedRbOhm, hfInterceptOhm };
}

export function buildEisDerivedWorkbookSheets(params: {
  spectrum: SpectrumData; fit: FitOutcome | null; isFitDirty?: boolean;
  excludedIndices?: ReadonlySet<number> | readonly number[];
  state: EisDerivedState; evaluation?: EisDerivedEvaluation;
}): WorkbookSheetInput[] {
  const { spectrum, fit, isFitDirty = false, excludedIndices, state } = params;
  const excludedSet = excludedIndices instanceof Set ? excludedIndices : new Set<number>(excludedIndices ?? []);
  const ev = params.evaluation ?? evaluateEisDerivedBundle({ spectrum, fit, isFitDirty, excludedIndices: excludedSet, state });

  const summaryRows: Record<string, XlsxCellValue>[] = [
    { Metric: 'Spectrum_File', Value: spectrum.metadata.file_path, Unit: '', QC_Status: '' },
    { Metric: 'Fit_Model', Value: fit?.model_label ?? '未拟合', Unit: '', QC_Status: isFitDirty ? 'fit_dirty' : 'clean' },
    { Metric: 'Warburg_Mode', Value: ev.warburg.mode, Unit: ev.warburg.approximation, QC_Status: ev.warburg.qcStatus },
    { Metric: 'Warburg_Sigma_Real', Value: ev.warburg.sigmaRealOhmS05, Unit: 'Ohm*s^-0.5', QC_Status: ev.warburg.qcStatus },
    { Metric: 'Warburg_Sigma_Imag', Value: ev.warburg.sigmaImagOhmS05, Unit: 'Ohm*s^-0.5', QC_Status: ev.warburg.qcStatus },
    { Metric: 'Warburg_Slope_Ratio', Value: ev.warburg.slopeRatio, Unit: '', QC_Status: ev.warburg.qcStatus },
    { Metric: 'Warburg_R2_Real', Value: ev.warburg.rSquaredReal, Unit: '', QC_Status: ev.warburg.qcStatus },
    { Metric: 'Warburg_Diffusivity_m2_s', Value: ev.warburg.diffusivityM2PerS, Unit: 'm^2/s', QC_Status: ev.warburg.qcStatus },
    { Metric: 'Warburg_Diffusivity_cm2_s', Value: ev.warburg.diffusivityCm2PerS, Unit: 'cm^2/s', QC_Status: ev.warburg.qcStatus },
    { Metric: 'Conductivity_Rb_Source', Value: ev.conductivity.rbSource, Unit: '', QC_Status: ev.conductivity.qcStatus },
    { Metric: 'Conductivity_Rb', Value: ev.conductivity.rbOhm, Unit: 'Ohm', QC_Status: ev.conductivity.qcStatus },
    { Metric: 'Cell_Constant_K', Value: ev.conductivity.cellConstantCmInv, Unit: 'cm^-1', QC_Status: ev.conductivity.qcStatus },
    { Metric: 'Ionic_Conductivity_S_m', Value: ev.conductivity.sigmaSPerM, Unit: 'S/m', QC_Status: ev.conductivity.qcStatus },
    { Metric: 'Ionic_Conductivity_mS_cm', Value: ev.conductivity.sigmaMsPerCm, Unit: 'mS/cm', QC_Status: ev.conductivity.qcStatus },
    { Metric: 'ComplexCap_Mode', Value: ev.complexCap.mode, Unit: '', QC_Status: ev.complexCap.peakStatus },
    { Metric: 'ComplexCap_Subtracted_Rs', Value: ev.complexCap.appliedSubtractedRsOhm, Unit: 'Ohm', QC_Status: '' },
    { Metric: 'ComplexCap_Subtracted_L', Value: ev.complexCap.appliedSubtractedInductanceH, Unit: 'H', QC_Status: '' },
    { Metric: 'ComplexCap_f0', Value: ev.complexCap.f0Hz, Unit: 'Hz', QC_Status: ev.complexCap.peakStatus },
    { Metric: 'ComplexCap_tau0', Value: ev.complexCap.tau0S, Unit: 's', QC_Status: ev.complexCap.peakStatus },
  ];

  const branchCols = [
    'Branch_ID', 'Branch_Label', 'Rs_Eff_Ohm', 'Rs_Source', 'Rp_Ohm', 'Q_Value', 'Alpha',
    'C_HM_F', 'C_HM_uF_cm2', 'Tau_HM_s', 'Fc_Hz', 'C_Brug_F', 'C_Brug_uF_cm2', 'Tau_Brug_s',
    'Brug_Unavailable_Reason', 'Strong_Dispersion', 'QC_Status', 'QC_Message',
  ];
  const branchRows = ev.branches.map((b) => ({
    Branch_ID: b.branchId, Branch_Label: b.branchLabel, Rs_Eff_Ohm: b.rsEffOhm, Rs_Source: b.rsEffSource,
    Rp_Ohm: b.rpOhm, Q_Value: b.qValue, Alpha: b.alpha, C_HM_F: b.cHsuMansfeldF, C_HM_uF_cm2: b.cHsuMansfeldUfPerCm2,
    Tau_HM_s: b.tauHsuMansfeldS, Fc_Hz: b.characteristicFreqHz, C_Brug_F: b.cBrugF, C_Brug_uF_cm2: b.cBrugUfPerCm2,
    Tau_Brug_s: b.tauBrugS, Brug_Unavailable_Reason: b.brugUnavailableReason, Strong_Dispersion: b.strongDispersionWarning,
    QC_Status: b.qcStatus, QC_Message: b.qcMessage,
  }));

  const warburgBySpec = new Map(ev.warburg.points.map((p) => [p.specIndex, p]));
  const warburgCols = [
    'Point_Index', 'Excluded', 'In_Warburg_Window', 'Freq_Hz', 'Omega_rad_s', 'InvSqrtOmega_s05',
    'Z_Real_Ohm', 'Neg_Z_Imag_Ohm', 'Fitted_Z_Real_Ohm', 'Fitted_Neg_Z_Imag_Ohm', 'Residual_Real_Ohm', 'Residual_Imag_Ohm',
  ];
  const warburgRows = spectrum.freq_hz.map((f, i) => {
    const wp = warburgBySpec.get(i) ?? null;
    const omega = f > 0 ? 2 * Math.PI * f : null;
    return {
      Point_Index: i + 1, Excluded: excludedSet.has(i), In_Warburg_Window: wp !== null,
      Freq_Hz: f, Omega_rad_s: omega, InvSqrtOmega_s05: omega !== null ? 1 / Math.sqrt(omega) : null,
      Z_Real_Ohm: spectrum.z_real_ohm[i] ?? null, Neg_Z_Imag_Ohm: spectrum.z_imag_ohm[i] !== undefined ? -spectrum.z_imag_ohm[i] : null,
      Fitted_Z_Real_Ohm: wp?.fittedZRealOhm ?? null, Fitted_Neg_Z_Imag_Ohm: wp?.fittedNegZImagOhm ?? null,
      Residual_Real_Ohm: wp?.residualRealOhm ?? null, Residual_Imag_Ohm: wp?.residualImagOhm ?? null,
    };
  });

  const capCols = [
    'Point_Index', 'Freq_Hz', 'Omega_rad_s', 'Z_Real_Raw_Ohm', 'Z_Imag_Raw_Ohm',
    'Z_Real_Used_Ohm', 'Z_Imag_Used_Ohm', 'C_Real_F', 'C_Imag_F', 'C_Real_uF_cm2', 'C_Imag_uF_cm2', 'C_Real_mF_g', 'C_Imag_mF_g',
  ];
  const capRows = ev.complexCap.points.map((pt) => ({
    Point_Index: pt.specIndex + 1, Freq_Hz: pt.freqHz, Omega_rad_s: pt.omegaRadPerS,
    Z_Real_Raw_Ohm: pt.zRealRawOhm, Z_Imag_Raw_Ohm: pt.zImagRawOhm, Z_Real_Used_Ohm: pt.zRealUsedOhm, Z_Imag_Used_Ohm: pt.zImagUsedOhm,
    C_Real_F: pt.cRealF, C_Imag_F: pt.cImagF, C_Real_uF_cm2: pt.cRealUfPerCm2, C_Imag_uF_cm2: pt.cImagUfPerCm2,
    C_Real_mF_g: pt.cRealMfPerG, C_Imag_mF_g: pt.cImagMfPerG,
  }));

  const qcRows: Record<string, XlsxCellValue>[] = [
    ...ev.warburg.qcCodes.map((code, idx) => ({ Domain: 'Warburg', Status: ev.warburg.qcStatus, Code: code, Message: ev.warburg.qcMessages[idx] ?? '' })),
    ...(ev.conductivity.qcCode ? [{ Domain: 'Conductivity', Status: ev.conductivity.qcStatus, Code: ev.conductivity.qcCode, Message: ev.conductivity.qcMessage ?? '' }] : []),
    {
      Domain: 'Provenance', Status: isFitDirty ? 'review' : 'pass', Code: 'config_snapshot',
      Message: JSON.stringify({
        areaValue: state.areaValue, areaUnit: state.areaUnit, thicknessValue: state.thicknessValue, thicknessUnit: state.thicknessUnit,
        concentrationValue: state.concentrationValue, concentrationUnit: state.concentrationUnit, temperatureC: state.temperatureC, electronCount: state.electronCount,
      }),
    },
  ];

  return [
    { name: '1_Derived_Summary', columns: ['Metric', 'Value', 'Unit', 'QC_Status'], rows: summaryRows },
    { name: '2_Branch_Capacitance', columns: branchCols, rows: branchRows },
    { name: '3_Warburg_Points', columns: warburgCols, rows: warburgRows },
    { name: '4_Complex_Capacitance', columns: capCols, rows: capRows },
    { name: '5_QC_Provenance', columns: ['Domain', 'Status', 'Code', 'Message'], rows: qcRows },
  ];
}

export interface EisDerivedCanvasProps {
  spectrum: SpectrumData; fit: FitOutcome | null; isFitDirty?: boolean;
  excludedIndices?: ReadonlySet<number>;
  state?: EisDerivedState;
  onChangeState?: (updater: (prev: EisDerivedState) => EisDerivedState) => void;
  selectedPointIdx?: number | null;
  onSelectPoint?: (idx: number | null) => void;
}

const SUB_TABS: Array<{ key: EisDerivedSubView; label: string }> = [
  { key: 'warburg', label: 'Warburg 扩散' },
  { key: 'capacitance_conductivity', label: '支路有效电容与电导率' },
  { key: 'complex_capacitance', label: '复电容谱 C*(f)' },
];

export function EisDerivedCanvas({
  spectrum, fit, isFitDirty = false, excludedIndices,
  state: externalState, onChangeState: externalSetState, selectedPointIdx = null, onSelectPoint,
}: EisDerivedCanvasProps) {
  const [internalState, setInternalState] = useState<EisDerivedState>(() => createDefaultEisDerivedState(spectrum, fit));
  const state = externalState ?? internalState;
  const updateState = externalSetState ?? setInternalState;
  const [hoveredRowIdx, setHoveredRowIdx] = useState<number | null>(null);
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const tabIndicator = useSlidingIndicator(tabBarRef, state.subView, [spectrum.freq_hz.length]);

  const ev = useMemo(
    () => evaluateEisDerivedBundle({ spectrum, fit, isFitDirty, excludedIndices, state }),
    [spectrum, fit, isFitDirty, excludedIndices, state],
  );

  return (
    <div key="derived" className="ecm-view-panel">
      <div className="ecm-bottom-tabs-bar" style={{ marginBottom: 12 }}>
        <div ref={tabBarRef} className="ecm-segmented-tabs ecm-segmented-tabs--inline ecm-has-sliding-pill" role="tablist" aria-label="物理派生量视图切换">
          <SlidingIndicator metrics={tabIndicator} />
          {SUB_TABS.map((t) => (
            <button
              key={t.key} type="button" role="tab" data-tab-key={t.key}
              aria-selected={state.subView === t.key}
              className={state.subView === t.key ? 'is-active' : ''}
              onClick={() => updateState((s) => ({ ...s, subView: t.key }))}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {state.subView === 'warburg' && (
        <>
          <WarburgRegressionChart spectrum={spectrum} warburg={ev.warburg} excludedIndices={excludedIndices} selectedPointIdx={selectedPointIdx} onSelectPoint={onSelectPoint} />
          <div className="ecm-chart-card ecm-table-scroll" style={{ padding: 16 }}>
            <div className="ecm-section-head" style={{ marginBottom: 12 }}>
              <strong style={{ fontSize: 16, fontWeight: 600 }}>Warburg 窗口参与点与回归残差 ({ev.warburg.points.length})</strong>
              <span className={`ecm-mini-pill is-${qcTone(ev.warburg.qcStatus)}`}>QC: {qcLabel(ev.warburg.qcStatus)}</span>
            </div>
            <table className="ecm-data-table">
              <thead>
                <tr>
                  <th className="is-num">#</th><th className="is-num">f / Hz</th><th className="is-num">ω⁻¹ᐟ² / s¹ᐟ²</th>
                  <th className="is-num">Z′ / Ω</th><th className="is-num">−Z″ / Ω</th>
                  <th className="is-num">ΔZ′ / Ω</th><th className="is-num">Δ(−Z″) / Ω</th><th>窗口操作</th>
                </tr>
              </thead>
              <tbody>
                {ev.warburg.points.map((pt) => {
                  const showActions = hoveredRowIdx === pt.specIndex;
                  return (
                    <tr
                      key={pt.specIndex}
                      onMouseEnter={() => setHoveredRowIdx(pt.specIndex)}
                      onMouseLeave={() => setHoveredRowIdx(null)}
                      onFocus={() => setHoveredRowIdx(pt.specIndex)}
                      onBlur={() => setHoveredRowIdx(null)}
                    >
                      <td className="is-num">{pt.specIndex + 1}</td>
                      <td className="is-num">{fmtEisVal(pt.freqHz, 4)}</td>
                      <td className="is-num">{fmtEisVal(pt.invSqrtOmegaS05, 4)}</td>
                      <td className="is-num">{fmtEisVal(pt.zRealOhm, 4)}</td>
                      <td className="is-num">{fmtEisVal(pt.negZImagOhm, 4)}</td>
                      <td className="is-num">{fmtEisVal(pt.residualRealOhm, 3)}</td>
                      <td className="is-num">{fmtEisVal(pt.residualImagOhm, 3)}</td>
                      <td>
                        <button
                          type="button" className="ecm-chip-btn"
                          style={{ opacity: showActions ? 1 : 0, pointerEvents: showActions ? 'auto' : 'none' }}
                          onClick={() => updateState((s) => ({ ...s, warburgFMaxHz: String(Number(pt.freqHz.toPrecision(4))) }))}
                        >
                          设为 f_max
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {state.subView === 'capacitance_conductivity' && (
        <>
          <div className="ecm-chart-card" style={{ padding: 16 }}>
            <div className="ecm-section-head" style={{ marginBottom: 12 }}>
              <strong style={{ fontSize: 18, fontWeight: 600 }}>体相离子电导率 σ = L / (R_b · A)</strong>
              <span className={`ecm-mini-pill is-${qcTone(ev.conductivity.qcStatus)}`}>
                {ev.conductivity.stale ? '待重算' : qcLabel(ev.conductivity.qcStatus)}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 16, fontVariantNumeric: 'tabular-nums' }}>
              {[
                { label: '离子电导率 (mS·cm⁻¹)', val: fmtEisVal(ev.conductivity.sigmaMsPerCm, 4), hi: true },
                { label: '国际单位 (S·m⁻¹)', val: fmtEisVal(ev.conductivity.sigmaSPerM, 4), hi: false },
                { label: '体相电阻 R_b (Ω)', val: fmtEisVal(ev.conductivity.rbOhm, 4), hi: false },
                { label: '池常数 K_cell (cm⁻¹)', val: fmtEisVal(ev.conductivity.cellConstantCmInv, 4), hi: false },
              ].map((item) => (
                <div key={item.label}>
                  <div style={{ fontSize: 12, color: 'var(--ecm-muted)' }}>{item.label}</div>
                  <div style={{ fontSize: 18, fontWeight: 600, marginTop: 4, color: item.hi ? 'var(--ecm-accent-strong)' : 'var(--ecm-text)' }}>
                    {item.val}
                  </div>
                </div>
              ))}
            </div>
            {ev.conductivity.qcMessage && <p className="ecm-diag-note" style={{ marginTop: 12 }}>{ev.conductivity.qcMessage}</p>}
          </div>

          <div className="ecm-chart-card ecm-table-scroll" style={{ padding: 16 }}>
            <div className="ecm-section-head" style={{ marginBottom: 12 }}>
              <strong style={{ fontSize: 18, fontWeight: 600 }}>R∥CPE 支路有效电容 (Hsu–Mansfeld & Brug)</strong>
            </div>
            {ev.branches.length === 0 ? (
              <p className="ecm-diag-note">当前谱图尚未运行等效电路拟合，或可在右侧开启手动支路换算。</p>
            ) : (
              <table className="ecm-data-table">
                <thead>
                  <tr>
                    <th>支路</th><th className="is-num">Rs_eff / Ω</th><th className="is-num">Rp / Ω</th>
                    <th className="is-num">α</th><th className="is-num">C_HM / μF</th><th className="is-num">C_Brug / μF</th>
                    <th className="is-num">C_HM / μF·cm⁻²</th><th className="is-num">τ_HM / s</th><th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {ev.branches.map((b) => (
                    <tr key={b.branchId}>
                      <td>{b.branchLabel}</td>
                      <td className="is-num">{fmtEisVal(b.rsEffOhm, 4)}</td>
                      <td className="is-num">{fmtEisVal(b.rpOhm, 4)}</td>
                      <td className="is-num">{fmtEisVal(b.alpha, 3)}</td>
                      <td className="is-num">{b.cHsuMansfeldF !== null ? fmtEisVal(b.cHsuMansfeldF * 1e6, 4) : '—'}</td>
                      <td className="is-num">
                        {b.cBrugF !== null ? fmtEisVal(b.cBrugF * 1e6, 4) : b.brugUnavailableReason === 'missing_series_resistance' ? '缺 Rs_eff' : '—'}
                      </td>
                      <td className="is-num">{fmtEisVal(b.cHsuMansfeldUfPerCm2, 4)}</td>
                      <td className="is-num">{fmtEisVal(b.tauHsuMansfeldS, 4)}</td>
                      <td>
                        <span className={`ecm-mini-pill is-${qcTone(b.qcStatus)}`}>
                          {b.strongDispersionWarning ? '强频散 α<0.65' : qcLabel(b.qcStatus)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {state.subView === 'complex_capacitance' && (
        <>
          <ComplexCapacitanceChart result={ev.complexCap} unitMode={state.capUnitMode} selectedPointIdx={selectedPointIdx} onSelectPoint={onSelectPoint} />
          <div className="ecm-chart-card ecm-table-scroll" style={{ padding: 16 }}>
            <div className="ecm-section-head" style={{ marginBottom: 12 }}>
              <strong style={{ fontSize: 16, fontWeight: 600 }}>复电容频谱明细 ({ev.complexCap.points.length})</strong>
              <span className="ecm-meta-chip" style={{ fontVariantNumeric: 'tabular-nums' }}>
                {ev.complexCap.mode === 'interfacial_sub_rs_l'
                  ? `已扣 Rs=${fmtEisVal(ev.complexCap.appliedSubtractedRsOhm, 4)} Ω, L=${fmtEisVal(ev.complexCap.appliedSubtractedInductanceH, 3)} H`
                  : '原始全电池阻抗口径'}
              </span>
            </div>
            <table className="ecm-data-table">
              <thead>
                <tr>
                  <th className="is-num">#</th><th className="is-num">f / Hz</th>
                  <th className="is-num">C′ / μF</th><th className="is-num">C″ / μF</th>
                  <th className="is-num">C′ / μF·cm⁻²</th><th className="is-num">C″ / μF·cm⁻²</th>
                </tr>
              </thead>
              <tbody>
                {ev.complexCap.points.map((pt) => (
                  <tr key={pt.specIndex}>
                    <td className="is-num">{pt.specIndex + 1}</td>
                    <td className="is-num">{fmtEisVal(pt.freqHz, 4)}</td>
                    <td className="is-num">{fmtEisVal(pt.cRealF * 1e6, 4)}</td>
                    <td className="is-num">{fmtEisVal(pt.cImagF * 1e6, 4)}</td>
                    <td className="is-num">{fmtEisVal(pt.cRealUfPerCm2, 4)}</td>
                    <td className="is-num">{fmtEisVal(pt.cImagUfPerCm2, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export interface EisDerivedInspectorProps {
  spectrum: SpectrumData | null; fit: FitOutcome | null; isFitDirty?: boolean;
  excludedIndices?: ReadonlySet<number>;
  state: EisDerivedState;
  onChangeState: (updater: (prev: EisDerivedState) => EisDerivedState) => void;
  projectEpoch?: number;
  busyText?: string | null;
  onExportWorkbook?: (sheets: WorkbookSheetInput[]) => void;
  onNotify?: (msg: string, tone?: 'info' | 'ok' | 'warn' | 'err') => void;
}

export function EisDerivedInspector({
  spectrum, fit, isFitDirty = false, excludedIndices, state, onChangeState, projectEpoch = 0, busyText = null, onExportWorkbook, onNotify,
}: EisDerivedInspectorProps) {
  const projectEpochRef = useRef(projectEpoch);
  projectEpochRef.current = projectEpoch;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [exporting, setExporting] = useState(false);
  const [showAllWarburgQc, setShowAllWarburgQc] = useState(false);
  const specPath = spectrum?.metadata.file_path ?? null;
  useEffect(() => {
    setShowAllWarburgQc(false);
  }, [specPath]);
  const ev = useMemo(
    () => (spectrum ? evaluateEisDerivedBundle({ spectrum, fit, isFitDirty, excludedIndices, state }) : null),
    [spectrum, fit, isFitDirty, excludedIndices, state],
  );

  const setField = <K extends keyof EisDerivedState>(k: K, v: EisDerivedState[K]) =>
    onChangeState((s) => ({ ...s, [k]: v }));

  const handleExport = async () => {
    if (!spectrum || !ev) return;
    const startedEpoch = projectEpochRef.current;
    const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch;
    const sheets = buildEisDerivedWorkbookSheets({ spectrum, fit, isFitDirty, excludedIndices, state, evaluation: ev });
    if (onExportWorkbook) {
      onExportWorkbook(sheets);
      return;
    }
    try {
      setExporting(true);
      const { createXlsxWorkbook } = await import('../../platform/xlsx');
      if (!canContinue()) return;
      const blob = await createXlsxWorkbook(sheets);
      if (!canContinue()) return;
      const base = shortEisName(spectrum.metadata.file_path).replace(/\.[^.]+$/, '');
      const saved = await saveBlobWithNativeDialog(
        `${base}_eis_derived.xlsx`,
        blob,
        'Excel Workbook',
        undefined,
        undefined,
        canContinue,
      );
      if (!canContinue()) return;
      if (saved) onNotify?.(`已导出派生量工作簿: ${saved}`, 'ok');
    } catch (err) {
      if (canContinue()) {
        onNotify?.(`导出派生量工作簿失败: ${String(err)}`, 'err');
      }
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  };

  const isDefaultArea = state.areaValue.trim() === '1.13' && state.areaUnit === 'cm2';
  const isDefaultConc =
    state.subView === 'warburg' &&
    state.warburgMode === 'ideal_dilute' &&
    state.concentrationValue.trim() === '1.0' &&
    state.concentrationUnit === 'mol_L';

  return (
    <div className="ecm-stack" style={{ gap: 12 }}>
      <div className="ecm-section-box" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
        <div className="ecm-section-head">
          <strong style={{ fontSize: 16, fontWeight: 600 }}>电极几何参数</strong>
        </div>
        <div className="ecm-two-col" style={{ gap: 8 }}>
          <label className="ecm-field">
            <span>有效面积 A</span>
            <input className="ecm-input" value={state.areaValue} onChange={(e) => setField('areaValue', e.target.value)} />
          </label>
          <label className="ecm-field">
            <span>面积单位</span>
            <select className="ecm-select" value={state.areaUnit} onChange={(e) => setField('areaUnit', e.target.value as AreaUnit)}>
              <option value="cm2">cm²</option><option value="mm2">mm²</option><option value="m2">m²</option>
            </select>
          </label>
        </div>
        {(isDefaultArea || isDefaultConc) && (
          <span className="ecm-diag-note" style={{ margin: 0 }}>
            {isDefaultArea && isDefaultConc
              ? '默认示例参数 (A=1.13 cm², c=1.0 mol/L)，请按实测电极核对'
              : isDefaultArea
                ? '默认示例面积 A=1.13 cm²，请按实测电极核对'
                : '默认示例浓度 c=1.0 mol/L，请按实测体系核对'}
          </span>
        )}
      </div>

      {state.subView === 'warburg' && (
        <div className="ecm-section-box" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
          <div className="ecm-section-head">
            <strong style={{ fontSize: 16, fontWeight: 600 }}>Warburg 低频扩散配置</strong>
            <button
              type="button" className="ecm-chip-btn" disabled={!spectrum}
              onClick={() => onChangeState((s) => ({ ...s, warburgFMinHz: '', warburgFMaxHz: pickLowFreqQuarterMaxHz(spectrum) }))}
            >
              <span style={ICON_BOX}><RotateCcw size={18} strokeWidth={1.5} /></span>
              低频 25%
            </button>
          </div>
          <div className="ecm-two-col" style={{ gap: 8 }}>
            <label className="ecm-field"><span>f_min (Hz)</span><input className="ecm-input" placeholder="不限" value={state.warburgFMinHz} onChange={(e) => setField('warburgFMinHz', e.target.value)} /></label>
            <label className="ecm-field"><span>f_max (Hz)</span><input className="ecm-input" placeholder="不限" value={state.warburgFMaxHz} onChange={(e) => setField('warburgFMaxHz', e.target.value)} /></label>
          </div>
          <label className="ecm-field">
            <span>热力学换算模式</span>
            <select className="ecm-select" value={state.warburgMode} onChange={(e) => setField('warburgMode', e.target.value as WarburgDiffusivityMode)}>
              <option value="ideal_dilute">理想稀固溶近似 (RT / nFc)</option>
              <option value="thermodynamic_slope">热力学斜率 |dE_eq/dc|</option>
            </select>
          </label>
          <div className="ecm-two-col" style={{ gap: 8 }}>
            <label className="ecm-field"><span>电子数 n</span><input className="ecm-input" value={state.electronCount} onChange={(e) => setField('electronCount', e.target.value)} /></label>
            {state.warburgMode === 'ideal_dilute' ? (
              <label className="ecm-field"><span>温度 T (°C)</span><input className="ecm-input" value={state.temperatureC} onChange={(e) => setField('temperatureC', e.target.value)} /></label>
            ) : (
              <label className="ecm-field">
                <span>|dE/dc| 单位</span>
                <select className="ecm-select" value={state.absDeDcUnit} onChange={(e) => setField('absDeDcUnit', e.target.value as 'V_m3_mol' | 'V_cm3_mol')}>
                  <option value="V_m3_mol">V·m³·mol⁻¹</option><option value="V_cm3_mol">V·cm³·mol⁻¹</option>
                </select>
              </label>
            )}
          </div>
          {state.warburgMode === 'ideal_dilute' ? (
            <div className="ecm-two-col" style={{ gap: 8 }}>
              <label className="ecm-field"><span>活性浓度 c</span><input className="ecm-input" value={state.concentrationValue} onChange={(e) => setField('concentrationValue', e.target.value)} /></label>
              <label className="ecm-field">
                <span>浓度单位</span>
                <select className="ecm-select" value={state.concentrationUnit} onChange={(e) => setField('concentrationUnit', e.target.value as ConcentrationUnit)}>
                  <option value="mol_L">mol·L⁻¹</option><option value="mol_cm3">mol·cm⁻³</option><option value="mol_m3">mol·m⁻³</option>
                </select>
              </label>
            </div>
          ) : (
            <label className="ecm-field"><span>热力学斜率 |dE_eq/dc|</span><input className="ecm-input" placeholder="输入正数" value={state.absDeDcValue} onChange={(e) => setField('absDeDcValue', e.target.value)} /></label>
          )}
          {ev && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontVariantNumeric: 'tabular-nums' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
                <span>D_EIS (cm²·s⁻¹)</span>
                <strong style={{ color: 'var(--ecm-accent-strong)' }}>
                  {ev.warburg.diffusivityCm2PerS !== null ? fmtEisVal(ev.warburg.diffusivityCm2PerS, 4) : '拒算 / 缺参'}
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ecm-text-secondary)' }}>
                <span>斜率比 σ_imag/σ_real</span>
                <span>{fmtEisVal(ev.warburg.slopeRatio, 3)} / R²={fmtEisVal(ev.warburg.rSquaredReal, 4)}</span>
              </div>
              {ev.warburg.qcMessages.length > 0 && (
                <p className="ecm-diag-note" style={{ margin: 0 }}>{ev.warburg.qcMessages[0]}</p>
              )}
              {ev.warburg.qcMessages.length > 1 && (
                <>
                  <button
                    type="button"
                    className="ecm-chip-btn"
                    style={{ alignSelf: 'flex-start' }}
                    aria-expanded={showAllWarburgQc}
                    onClick={() => setShowAllWarburgQc((v) => !v)}
                  >
                    {showAllWarburgQc
                      ? '收起其余判据'
                      : `展开其余 ${ev.warburg.qcMessages.length - 1} 项判据`}
                  </button>
                  {showAllWarburgQc &&
                    ev.warburg.qcMessages.slice(1).map((m, idx) => (
                      <p key={idx} className="ecm-diag-note" style={{ margin: 0 }}>{m}</p>
                    ))}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {state.subView === 'capacitance_conductivity' && (
        <div className="ecm-section-box" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
          <div className="ecm-section-head"><strong style={{ fontSize: 16, fontWeight: 600 }}>电导率与支路参数</strong></div>
          <label className="ecm-field">
            <span>几何标定方式</span>
            <select className="ecm-select" value={state.geometryMode} onChange={(e) => setField('geometryMode', e.target.value as 'pellet_area_thickness' | 'cell_constant')}>
              <option value="pellet_area_thickness">样片/隔膜厚度 L + 面积 A</option>
              <option value="cell_constant">电导池常数 K_cell (cm⁻¹)</option>
            </select>
          </label>
          {state.geometryMode === 'pellet_area_thickness' ? (
            <div className="ecm-two-col" style={{ gap: 8 }}>
              <label className="ecm-field"><span>厚度 L</span><input className="ecm-input" value={state.thicknessValue} onChange={(e) => setField('thicknessValue', e.target.value)} /></label>
              <label className="ecm-field">
                <span>厚度单位</span>
                <select className="ecm-select" value={state.thicknessUnit} onChange={(e) => setField('thicknessUnit', e.target.value as LengthUnit)}>
                  <option value="um">μm</option><option value="mm">mm</option><option value="cm">cm</option>
                </select>
              </label>
            </div>
          ) : (
            <label className="ecm-field"><span>池常数 K_cell (cm⁻¹)</span><input className="ecm-input" value={state.cellConstantCmInv} onChange={(e) => setField('cellConstantCmInv', e.target.value)} /></label>
          )}
          <label className="ecm-field">
            <span>体相电阻 R_b 来源</span>
            <select className="ecm-select" value={state.rbSource} onChange={(e) => setField('rbSource', e.target.value as BulkResistanceSource)}>
              <option value="fit_Rs">拟合串联欧姆电阻 Rs</option>
              <option value="fit_Rsei">拟合晶界/界面膜电阻 Rsei</option>
              <option value="fit_Rct">拟合极化电阻 Rct</option>
              <option value="hf_real_intercept">高频实轴截距估算</option>
              <option value="manual">手动输入 R_b</option>
            </select>
          </label>
          {state.rbSource === 'manual' && (
            <label className="ecm-field"><span>手动 R_b (Ω)</span><input className="ecm-input" value={state.manualRbOhm} onChange={(e) => setField('manualRbOhm', e.target.value)} /></label>
          )}
          <label className="ecm-check-row" style={{ gap: 8 }}>
            <input type="checkbox" checked={state.customBranchEnabled} onChange={(e) => setField('customBranchEnabled', e.target.checked)} />
            <span>追加手动 R∥CPE 支路换算</span>
          </label>
          {state.customBranchEnabled && (
            <div className="ecm-two-col" style={{ gap: 8 }}>
              <input className="ecm-input" placeholder="Rs_eff (Ω)" value={state.customRsOhm} onChange={(e) => setField('customRsOhm', e.target.value)} />
              <input className="ecm-input" placeholder="Rp (Ω)" value={state.customRpOhm} onChange={(e) => setField('customRpOhm', e.target.value)} />
              <input className="ecm-input" placeholder="Q (F·s^(α-1))" value={state.customQ} onChange={(e) => setField('customQ', e.target.value)} />
              <input className="ecm-input" placeholder="α (0-1)" value={state.customAlpha} onChange={(e) => setField('customAlpha', e.target.value)} />
            </div>
          )}
        </div>
      )}

      {state.subView === 'complex_capacitance' && (
        <div className="ecm-section-box" style={{ padding: 16, gap: 12, borderRadius: 12 }}>
          <div className="ecm-section-head"><strong style={{ fontSize: 16, fontWeight: 600 }}>复电容变换配置</strong></div>
          <label className="ecm-field">
            <span>阻抗口径</span>
            <select className="ecm-select" value={state.capMode} onChange={(e) => setField('capMode', e.target.value as ComplexCapacitanceMode)}>
              <option value="raw_cell">原始全电池阻抗 Z(ω)</option>
              <option value="interfacial_sub_rs_l">界面阻抗 (扣除串联 Rs 与 jωL)</option>
            </select>
          </label>
          {state.capMode === 'interfacial_sub_rs_l' && (
            <div className="ecm-two-col" style={{ gap: 8 }}>
              <label className="ecm-field"><span>扣除 Rs (Ω)</span><input className="ecm-input" placeholder={fit?.parameters.Rs !== undefined ? fmtEisVal(fit.parameters.Rs, 4) : '0'} value={state.subRsOhm} onChange={(e) => setField('subRsOhm', e.target.value)} /></label>
              <label className="ecm-field"><span>扣除 L (H)</span><input className="ecm-input" placeholder={fit?.parameters.L !== undefined ? fmtEisVal(fit.parameters.L, 3) : '0'} value={state.subInductanceH} onChange={(e) => setField('subInductanceH', e.target.value)} /></label>
            </div>
          )}
          <div className="ecm-two-col" style={{ gap: 8 }}>
            <label className="ecm-field">
              <span>纵轴归一化单位</span>
              <select className="ecm-select" value={state.capUnitMode} onChange={(e) => setField('capUnitMode', e.target.value as CapacitanceUnitMode)}>
                <option value="F">绝对电容 (μF)</option><option value="uF_cm2">面积比电容 (μF·cm⁻²)</option><option value="mF_g">质量比电容 (mF·g⁻¹)</option>
              </select>
            </label>
            <label className="ecm-field"><span>活性物质质量 m (g)</span><input className="ecm-input" placeholder="选填" value={state.activeMassG} onChange={(e) => setField('activeMassG', e.target.value)} /></label>
          </div>
        </div>
      )}

      <button type="button" className="ecm-btn ecm-btn--primary" style={{ padding: '8px 16px', gap: 8, borderRadius: 8 }} disabled={!spectrum || Boolean(busyText) || exporting} onClick={handleExport}>
        <span style={ICON_BOX}><Download size={18} strokeWidth={1.5} /></span>
        导出物理派生量工作簿 (.xlsx)
      </button>
    </div>
  );
}
