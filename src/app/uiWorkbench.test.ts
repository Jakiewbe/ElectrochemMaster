import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAnalysisCache } from './analysisCache';
import { downsample, downsampleTimelineRows } from '../components/workbench/TimelinePlot';
import { exportCcCurves, exportEisData } from '../eis/bridge';
import { classifyFileHeader } from '../platform/fileClassification';
import {
  defaultSpectrumSettings,
  hasCanonicalSpectrumConflict,
  mergeSafeFitResults,
  serializeSpectrumSettings,
  spectrumContentSignature,
} from '../eis/spectrumState';
import { packUnifiedWorkbenchProject, UNIFIED_PROJECT_SCHEMA, unpackUnifiedWorkbenchProject } from '../eis/unifiedProject';
import type { CCCurve, FitOutcome, SpectrumData } from '../eis/types';
import type { CanonicalRowV1 } from '../science/contracts';
import { loadSavedPlotSurface, resolveThemeMode } from '../theme';
import { buildDirectGittPlotRowsV1, type GittDirectPlotSourceV1 } from './gittPlotExport';
import { buildPulseOriginExportPayloadV1 } from './pulseOriginExport';
import { buildReportSheets } from './reportExport';
import {
  applySeriesSelectionActionV1,
  reconcileVisibleSeriesIdsV1,
  resolveExportDatasetIdsV1,
} from '../product/seriesSelection';
import { reconcileCcVisibleKeys } from '../workspaces/CcWorkbench';
import { mergeUndoOverrides } from '../workspaces/CrossModalWorkbench';

function readProjectFile(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

function readProjectBundle(relativePaths: readonly string[]): string {
  return relativePaths.map((relativePath) => readProjectFile(relativePath)).join('\n');
}

const EIS_WORKSPACE_FILES = [
  'workspaces/EisWorkbench.tsx',
  'workspaces/eis/eisShared.ts',
  'workspaces/eis/useMatlabDrtBridge.ts',
  'workspaces/eis/useEisExportAndDrtActions.ts',
  'workspaces/eis/EisQueueSidebar.tsx',
  'workspaces/eis/EisSingleCanvas.tsx',
  'workspaces/eis/EisSingleInspector.tsx',
  'workspaces/eis/EisFitDiagnosticDetails.tsx',
  'workspaces/eis/EisDerivedViews.tsx',
  'workspaces/eis/EisBatchViews.tsx',
  'workspaces/eis/EisDrtViews.tsx',
  'workspaces/eis/EisMatlabDrtSection.tsx',
] as const;

const PULSE_WORKSPACE_FILES = [
  'workspaces/PulseWorkbench.tsx',
  'workspaces/pulse/pulseHelpers.ts',
  'workspaces/pulse/pulseExportBuilders.ts',
  'workspaces/pulse/PulseEmptyState.tsx',
  'workspaces/pulse/PulseAuditDrawer.tsx',
  'workspaces/pulse/PulseDataPage.tsx',
  'workspaces/pulse/PulseDcrPage.tsx',
  'workspaces/pulse/PulseGittPage.tsx',
  'workspaces/pulse/PulseReportPage.tsx',
] as const;

const CROSS_MODAL_WORKSPACE_FILES = [
  'workspaces/CrossModalWorkbench.tsx',
  'workspaces/crossModal/crossModalExport.ts',
  'workspaces/crossModal/ArrheniusPanel.tsx',
  'workspaces/crossModal/ConductivityArrheniusSection.tsx',
  'workspaces/crossModal/CrossModalCoordinateTable.tsx',
  'workspaces/crossModal/SynchronizedKineticsCanvas.tsx',
] as const;

describe('ElectrochemMaster UI workbench regression guards', () => {
  it('defines unified plot surface tokens, Arial plot font, and stable shell columns in index.css', () => {
    const indexCss = readProjectFile('index.css');

    expect(indexCss).toContain('--ecm-plot-frame:');
    expect(indexCss).toContain('--ecm-plot-canvas:');
    expect(indexCss).toMatch(/html\[data-plot-surface=["']paper["']\]/);
    expect(indexCss).toMatch(/--ecm-font-plot\s*:[^;]*["']?Arial["']?/);

    const shellBlocks = indexCss.match(/\.ecm-app-shell(?:\s*,|\s*\{)[^}]*\}/g) ?? [];
    expect(shellBlocks.length).toBeGreaterThan(0);
    for (const block of shellBlocks) {
      expect(block).not.toMatch(/transition\s*:[^;}]*\bgrid-template-columns\b/i);
    }
    expect(indexCss).not.toMatch(/transition\s*:[^;}]*\bgrid-template-columns\b/i);
  });

  it('persists rail state and plot surface mode without auto-collapsing on EIS in App shell', () => {
    const appTsx = readProjectFile('App.tsx');
    const railTsx = readProjectFile('shell/NavigationRail.tsx');
    const shellCombined = `${appTsx}\n${railTsx}`;
    const storageTs = readProjectFile('platform/storage.ts');

    expect(storageTs).toContain('ecm.railCollapsed.v1');
    expect(appTsx).toContain('RAIL_COLLAPSED_STORAGE_KEY');
    expect(shellCombined).not.toContain('railExpandedOverride');
    expect(shellCombined).not.toMatch(/activeModule\s*!==\s*['"]eis['"]/);
    expect(shellCombined).not.toMatch(/\bisRailCollapsed\s*=[^;{\n]*\bactiveModule\b/);

    expect(storageTs).toContain('ecm.plotSurface.v1');
    expect(appTsx).toContain('PLOT_SURFACE_STORAGE_KEY');
    expect(appTsx).toMatch(/dataset\.plotSurface|data-plot-surface/);

    expect(railTsx).toContain('各模块独立导出');
    expect(shellCombined).not.toContain('各模块独立导数');

    for (const railLabel of [
      '交流阻抗 EIS / DRT',
      '脉冲动力学 GITT / DCR',
      '恒流充放电拼接 CC',
      '跨表征动力学联合',
    ]) {
      expect(railTsx).toContain(`aria-label="${railLabel}"`);
    }
  });

  it('prevents embedded PulseWorkbench topbar overlap and nested main landmark', () => {
    const indexCss = readProjectFile('index.css');
    const productCss = readProjectFile('product-workbench.css');
    const pulseWorkbench = readProjectBundle(PULSE_WORKSPACE_FILES);

    const indexEmbeddedBlocks =
      indexCss.match(/\.product-topbar\.product-topbar--embedded\s*\{[^}]*\}/g) ?? [];
    const productEmbeddedBlocks =
      productCss.match(/\.product-topbar\.product-topbar--embedded\s*\{[^}]*\}/g) ?? [];
    const productTopbarBlocks = productCss.match(/\.product-topbar\s*\{[^}]*\}/g) ?? [];

    expect(indexEmbeddedBlocks.length).toBeGreaterThan(0);
    expect(productEmbeddedBlocks.length).toBeGreaterThan(0);
    expect(productTopbarBlocks.length).toBeGreaterThan(0);

    for (const group of [indexEmbeddedBlocks, productEmbeddedBlocks, productTopbarBlocks]) {
      expect(group.some((b) => /display\s*:\s*flex\b/.test(b) && /flex-wrap\s*:\s*wrap\b/.test(b))).toBe(true);
      for (const block of group) {
        expect(block).not.toMatch(/grid-template-columns\s*:/);
      }
    }

    expect(pulseWorkbench).toContain('className="product-main" id="product-workspace"');
    expect(pulseWorkbench).not.toMatch(/<main\b/);
  });

  it('uses an adaptive KPI grid and removes wide-tracked eyebrow styling in product-workbench.css', () => {
    const productCss = readProjectFile('product-workbench.css');

    const kpiBlocks = productCss.match(/\.product-kpi-row\s*\{[^}]*\}/g) ?? [];
    expect(kpiBlocks.length).toBeGreaterThan(0);
    const kpiCombined = kpiBlocks.join('\n');
    expect(kpiCombined).not.toMatch(/repeat\s*\(\s*5\s*,/);
    expect(kpiCombined).toMatch(/repeat\s*\(\s*auto-(?:fit|fill)\s*,\s*minmax\s*\(/);

    const eyebrowBlocks = productCss.match(/\.product-eyebrow\s*\{[^}]*\}/g) ?? [];
    for (const block of eyebrowBlocks) {
      expect(block).not.toMatch(/text-transform\s*:\s*uppercase/i);
      expect(block).not.toMatch(/letter-spacing\s*:\s*(?:0\.(?:0[89]|[1-9]\d*)em|[1-9](?:\.\d+)?px)/i);
    }
  });

  it('removes product-eyebrow tags from PulseWorkbench and GittLiteratureDiagnostics', () => {
    const pulseWorkbench = readProjectBundle(PULSE_WORKSPACE_FILES);
    const gittDiagnostics = readProjectFile('components/workbench/GittLiteratureDiagnostics.tsx');

    expect(pulseWorkbench).not.toContain('product-eyebrow');
    expect(gittDiagnostics).not.toContain('product-eyebrow');
  });

  it('uses var(--ecm-plot-canvas) instead of hardcoded white plot rects across EIS, CC, and CrossModal plots', () => {
    const plotFiles = [
      'components/eis/NyquistChart.tsx',
      'components/eis/BodeChart.tsx',
      'components/eis/ResidualChart.tsx',
      'components/eis/BatchEisTrendChart.tsx',
      'components/eis/NativeDrtChart.tsx',
      'components/eis/ComplexCapacitanceChart.tsx',
      'components/cc/CcPlot.tsx',
      'workspaces/crossModal/ArrheniusPanel.tsx',
      'workspaces/crossModal/ConductivityArrheniusSection.tsx',
      'workspaces/crossModal/MultiDiffusivitySection.tsx',
      'workspaces/crossModal/SynchronizedKineticsCanvas.tsx',
    ];

    for (const file of plotFiles) {
      const content = readProjectFile(file);
      expect(content, `${file} should use var(--ecm-plot-canvas)`).toContain('var(--ecm-plot-canvas)');
      expect(content, `${file} should use var(--ecm-plot-frame)`).toContain('var(--ecm-plot-frame)');
      expect(
        content,
        `${file} should not hardcode white/slate-50 <rect> plot canvases`,
      ).not.toMatch(/<rect\b[^>]*\bfill\s*=\s*["']#(?:FFFFFF|F8FAFC)["']/i);
    }
  });

  it('defines light/dark themes, Apple motion tokens, reduced-motion guard, and fixed hover readouts', () => {
    const indexCss = readProjectFile('index.css');
    const mainTsx = readProjectFile('main.tsx');
    const appTsx = readProjectFile('App.tsx');
    const themeTs = readProjectFile('theme.ts');

    expect(indexCss).toContain('html[data-theme="light"]');
    expect(indexCss).toContain('--ecm-ease:');
    expect(indexCss).toContain('--ecm-ease-spring:');
    expect(indexCss).toContain('--ecm-dur-ui:');
    expect(indexCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(indexCss).toContain('.ecm-hover-readout');
    expect(indexCss).toContain('.ecm-point-inspector');
    expect(mainTsx).toContain('applyInitialDocumentTheme');
    const storageTs = readProjectFile('platform/storage.ts');
    expect(storageTs).toContain('ecm.themeMode.v1');
    expect(appTsx).toContain('THEME_MODE_STORAGE_KEY');

    expect(resolveThemeMode('light', false)).toBe('light');
    expect(resolveThemeMode('dark', true)).toBe('dark');
    expect(resolveThemeMode('system', true)).toBe('light');
    expect(loadSavedPlotSurface('light')).toBe('paper');
    expect(loadSavedPlotSurface('dark')).toBe('instrument');
  });

  it('localizes workspace status labels and removes fake temperature seeding', () => {
    const eisWorkbench = readProjectBundle(EIS_WORKSPACE_FILES);
    const statusBadge = readProjectFile('components/workbench/StatusBadge.tsx');
    const ccWorkbench = readProjectFile('workspaces/CcWorkbench.tsx');
    const crossModal = readProjectBundle(CROSS_MODAL_WORKSPACE_FILES);

    expect(eisWorkbench).not.toContain('currentFit.status.toUpperCase()');
    expect(statusBadge).not.toContain('暂定 profile');
    expect(ccWorkbench).not.toContain('(cc_segments)');
    expect(crossModal).not.toContain('handleSeedTemperatureGradient');
  });

  it('preserves narrow current spikes when TimelinePlot downsamples long DCR traces', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({
      elapsedTimeS: i * 0.1,
      voltageV: 3.3,
      currentA: i === 1234 ? 0.1 : i === 3456 ? -0.15 : 0,
    })) as unknown as CanonicalRowV1[];

    const sampled = downsample(rows, 1000);
    const maxMa = Math.max(...sampled.map((p) => p.currentMa));
    const minMa = Math.min(...sampled.map((p) => p.currentMa));

    expect(maxMa).toBeCloseTo(100, 5);
    expect(minMa).toBeCloseTo(-150, 5);
  });

  it('rejects deleted EIS spectrum results and keeps in-flight edited spectra dirty', () => {
    const kAlive = 'spec_alive.txt';
    const kDeleted = 'spec_deleted.txt';
    const aliveInitial = defaultSpectrumSettings();
    const aliveModified = { ...aliveInitial, fMinHz: 10 };
    const fitMock = {
      model_key: 'auto',
      model_label: 'R(QR)',
      status: 'ok',
      message: 'ok',
      parameters: { Rs: 1.2 },
      confidence_intervals: {},
      statistics: { chi2_reduced: 0.01 },
      correlation_matrix_max: 0.2,
      z_fit_real_ohm: [1],
      z_fit_imag_ohm: [-1],
      residuals_real_pct: [0],
      residuals_imag_pct: [0],
      diagnostics: [],
      diagnosis_explanation: '',
    } as unknown as FitOutcome;

    const merged = mergeSafeFitResults({
      activeKeys: new Set([kAlive]),
      currentFits: {},
      currentDirty: { [kAlive]: true },
      currentErrors: {},
      currentSettingsByKey: { [kAlive]: aliveModified },
      submittedSignatures: {
        [kAlive]: serializeSpectrumSettings(aliveInitial),
        [kDeleted]: serializeSpectrumSettings(aliveInitial),
      },
      incoming: [
        { key: kAlive, fit: fitMock, clearDirtyToFalse: true },
        { key: kDeleted, fit: fitMock, clearDirtyToFalse: true },
      ],
    });

    expect(merged.droppedCount).toBe(1);
    expect(merged.acceptedCount).toBe(1);
    expect(merged.nextFits[kDeleted]).toBeUndefined();
    expect(merged.nextFits[kAlive]).toBeDefined();
    expect(merged.nextDirty[kAlive]).toBe(true);
  });

  it('supports deleting single entries from AnalysisCache for error retries', () => {
    const cache = createAnalysisCache(4);
    cache.set('k1', { analysis: null, error: 'boom' });
    cache.set('k2', { analysis: null, error: null });

    expect(cache.delete('k1')).toBe(true);
    expect(cache.peek('k1')).toBeUndefined();
    expect(cache.peek('k2')).toBeDefined();
    expect(cache.delete('missing')).toBe(false);
  });

  it('keeps both narrow -10 mA pulses in a 4200-row trace and avoids CC global param leakage', () => {
    const rows = Array.from({ length: 4200 }, (_, i) => ({
      elapsedTimeS: i === 50 ? 2 : i === 56 ? 8 : i * 0.2,
      voltageV: 3.3,
      currentA: i === 50 || i === 56 ? -0.01 : 0,
    })) as unknown as CanonicalRowV1[];

    const sampled = downsample(rows, 1400);
    const negPulses = sampled.filter((p) => p.currentMa <= -9.9);
    expect(negPulses.length).toBe(2);

    const ccWorkbench = readProjectFile('workspaces/CcWorkbench.tsx');
    expect(ccWorkbench).not.toContain('ecm.ccParams.v1');
  });

  it('rejects stale delayed EIS fit when spectrum content at same path was replaced', async () => {
    const k = 'same_path.txt';
    const oldSpec = {
      metadata: { file_path: k, source_format: 'txt', instrument_model: 'CHI', recorded_at: null },
      freq_hz: [1000, 100, 10],
      z_real_ohm: [100, 110, 120],
      z_imag_ohm: [-10, -25, -5],
      z_mod_ohm: [100.5, 112.8, 120.1],
      phase_deg: [-5, -12, -2],
    } as unknown as SpectrumData;
    const newSpec = {
      ...oldSpec,
      z_real_ohm: [20, 22, 24],
    } as unknown as SpectrumData;
    const settings = defaultSpectrumSettings();
    const oldFit = {
      model_key: 'auto',
      model_label: 'R(QR)',
      status: 'ok',
      message: 'old 100',
      parameters: { Rct: 100 },
      confidence_intervals: {},
      statistics: { chi2_reduced: 0.01 },
      correlation_matrix_max: 0.1,
      z_fit_real_ohm: [],
      z_fit_imag_ohm: [],
      residuals_real_pct: [],
      residuals_imag_pct: [],
      diagnostics: [],
      diagnosis_explanation: '',
    } as unknown as FitOutcome;
    const newFit = { ...oldFit, parameters: { Rct: 20 }, message: 'new 20' } as unknown as FitOutcome;

    const merged = mergeSafeFitResults({
      activeKeys: new Set([k]),
      currentFits: { [k]: newFit },
      currentDirty: {},
      currentErrors: {},
      currentSettingsByKey: { [k]: settings },
      submittedSignatures: { [k]: serializeSpectrumSettings(settings) },
      submittedContentSignatures: { [k]: spectrumContentSignature(oldSpec) },
      currentSpectraByKey: { [k]: newSpec },
      incoming: [{ key: k, fit: oldFit, clearDirtyToFalse: true }],
    });

    expect(merged.droppedCount).toBe(1);
    expect(merged.nextFits[k].parameters.Rct).toBe(20);

    const blob = await packUnifiedWorkbenchProject(
      {
        kind: UNIFIED_PROJECT_SCHEMA,
        version: '0.4.0',
        savedAtIso: '2026-11-25T00:00:00Z',
        eisSpectra: [],
        eisFitsByKey: {},
        eisExcludedByKey: {},
        ccCurves: [],
        ccParams: { currentMaInput: '5.5', activeMassMgInput: '3.2' },
        voltageOverrides: {},
        tempOverrides: {},
      },
      null,
    );
    const unpacked = await unpackUnifiedWorkbenchProject(blob);
    expect(unpacked.workbench.ccParams).toEqual({
      currentMaInput: '5.5',
      activeMassMgInput: '3.2',
    });
  });

  it('produces collision-free EIS content signatures across 2^32 modular wraps and micro-ohm deltas', () => {
    const baseSpec = {
      metadata: { file_path: 'a.txt', source_format: 'txt', instrument_model: 'CHI', recorded_at: null },
      freq_hz: [10000, 100, 1],
      z_real_ohm: [1.0, 2.0, 3.0],
      z_imag_ohm: [-0.5, -1.5, -2.5],
      z_mod_ohm: [1.1, 2.5, 3.9],
      phase_deg: [-20, -35, -40],
    } as unknown as SpectrumData;
    const modWrappedSpec = {
      ...baseSpec,
      freq_hz: [10000 + 2 ** 32 / 1e6, 100, 1],
    } as unknown as SpectrumData;
    const microDeltaSpec = {
      ...baseSpec,
      z_real_ohm: [1.0000001, 2.0, 3.0],
    } as unknown as SpectrumData;

    expect(spectrumContentSignature(baseSpec)).not.toBe(spectrumContentSignature(modWrappedSpec));
    expect(spectrumContentSignature(baseSpec)).not.toBe(spectrumContentSignature(microDeltaSpec));
  });

  it('retains both narrow -10 mA pulses inside the same 6-row bucket of an 8400-row trace', () => {
    const rows = Array.from({ length: 8400 }, (_, i) => ({
      elapsedTimeS: i,
      voltageV: 3.3,
      currentA: i === 7 || i === 10 ? -0.01 : 0,
    })) as unknown as CanonicalRowV1[];

    const sampled = downsampleTimelineRows(rows, 1400);
    const pulseIndices = sampled
      .map((p, idx) => ({ idx, p }))
      .filter(({ p }) => p.currentMa <= -9.9 && (p.timeS === 7 || p.timeS === 10));

    expect(pulseIndices.map((x) => x.p.timeS)).toEqual([7, 10]);
    const hasRestBetweenPulses = sampled
      .slice(pulseIndices[0].idx + 1, pulseIndices[1].idx)
      .some((p) => Math.abs(p.currentMa) < 1e-6);
    expect(hasRestBetweenPulses).toBe(true);
  });

  it('prevents double drop routing, cross-project races, stem DRT leakage, and undo clobbering', () => {
    const appTsx = readProjectFile('App.tsx');
    const pulseWorkbench = readProjectBundle(PULSE_WORKSPACE_FILES);
    const eisWorkbench = readProjectBundle(EIS_WORKSPACE_FILES);
    const ccWorkbench = readProjectFile('workspaces/CcWorkbench.tsx');

    // Window drop listener respects defaultPrevented so single .pulselab / pure .ndax on PulseWorkbench runs once,
    // while mixed batches ([first.ndax, saved.pulselab]) bubble to App routeDroppedFiles
    expect(appTsx).toMatch(/const onDrop = \(e: DragEvent\) => \{[\s\S]*?if \(e\.defaultPrevented\) return;/);
    expect(appTsx).not.toContain('if (e.defaultPrevented && !hasProjectFile) return;');
    expect(pulseWorkbench).toContain('isPureRawPulse = files.every');
    expect(pulseWorkbench).toContain('isSinglePulseArchive =');

    // App project & file routing sequences project switches before async unpack/reads
    const sessionTs = readProjectFile('shell/useWorkbenchSession.ts');
    expect(sessionTs).toContain('latestProjectSwitchSeqRef');
    expect(sessionTs).toContain('isStaleProjectSwitch');
    expect(sessionTs).toContain('isStaleDataImport');
    expect(ccWorkbench).toContain('projectEpochRef');

    // EIS DRT never resolves by bare filename stem across directories, and MATLAB/batch exports guard epochs
    expect(eisWorkbench).not.toContain('d.file_label === stem');
    expect(eisWorkbench).not.toContain('drtByLabel.get(stem)');
    expect(eisWorkbench).toContain('nativeDrtByIdentity[spectrumDrtIdentity(');
    expect(eisWorkbench).toMatch(/const handleRunMatlabDrt = async \(\) => \{[\s\S]*?const startedEpoch = projectEpochRef\.current;[\s\S]*?if \(projectEpochRef\.current !== startedEpoch\) return;/);
    expect(eisWorkbench).toMatch(/const handleExportBatch = async \(\) => \{[\s\S]*?const startedEpoch = projectEpochRef\.current;[\s\S]*?if \(projectEpochRef\.current !== startedEpoch\) return;/);

    // EIS single-remove Undo skips restoring stale metadata/DRT if canonical same-path spectrum already exists
    expect(eisWorkbench).toContain('hasCanonicalSpectrumConflict');
  });

  it('retains all 9 narrow -10 mA pulses in the first bucket of a 28000-row trace', () => {
    const rows = Array.from({ length: 28000 }, (_, i) => ({
      elapsedTimeS: i,
      voltageV: 3.3,
      currentA: i >= 1 && i <= 17 && i % 2 === 1 ? -0.01 : 0,
    })) as unknown as CanonicalRowV1[];

    const sampled = downsampleTimelineRows(rows, 1400);
    const pulseTimes = sampled.filter((p) => p.currentMa <= -9.9).map((p) => p.timeS);
    expect(pulseTimes).toEqual([1, 3, 5, 7, 9, 11, 13, 15, 17]);
    for (let k = 0; k < pulseTimes.length - 1; k += 1) {
      const idxA = sampled.findIndex((p) => p.timeS === pulseTimes[k]);
      const idxB = sampled.findIndex((p) => p.timeS === pulseTimes[k + 1]);
      expect(sampled.slice(idxA + 1, idxB).some((p) => Math.abs(p.currentMa) < 1e-6)).toBe(true);
    }
  });

  it('recognizes .gittdcr as project, preserves concurrent fits on demo resolve, checks canonical Windows undo paths, merges post-clear edits, and aborts stale exports before write', async () => {
    expect(classifyFileHeader('cell_01.gittdcr', new Uint8Array(16))).toBe('project');

    const demoSpec = {
      metadata: { file_path: 'demo_ocv.txt', source_format: 'txt', instrument_model: 'CHI', recorded_at: null },
      freq_hz: [1000, 100, 10],
      z_real_ohm: [10, 12, 15],
      z_imag_ohm: [-1, -2, -1],
      z_mod_ohm: [10, 12.2, 15],
      phase_deg: [-5, -9, -3],
    } as unknown as SpectrumData;
    const userSpec = {
      ...demoSpec,
      metadata: { file_path: 'C:\\Data\\UserAdded.TXT', source_format: 'txt', instrument_model: 'CHI', recorded_at: null },
    } as unknown as SpectrumData;
    const mockFit = {
      model_key: 'auto',
      model_label: 'R(QR)',
      status: 'ok',
      message: 'ok',
      parameters: { Rct: 42 },
      confidence_intervals: {},
      statistics: { chi2_reduced: 0.01 },
      correlation_matrix_max: 0.1,
      z_fit_real_ohm: [],
      z_fit_imag_ohm: [],
      residuals_real_pct: [],
      residuals_imag_pct: [],
      diagnostics: [],
      diagnosis_explanation: '',
    } as unknown as FitOutcome;

    // Concurrent user fit (both new spectrum AND faster single-fit on modified demo spectrum) is preserved
    const fasterUserFit = { ...mockFit, parameters: { Rct: 99 }, message: 'faster single fit' } as unknown as FitOutcome;
    const modifiedSettings = { ...defaultSpectrumSettings(), fMinHz: 5 };
    const demoMerged = mergeSafeFitResults({
      activeKeys: new Set(['demo_ocv.txt', 'demo_2.txt', 'C:\\Data\\UserAdded.TXT']),
      currentFits: { 'demo_ocv.txt': fasterUserFit, 'C:\\Data\\UserAdded.TXT': mockFit },
      currentDirty: { 'demo_2.txt': true },
      currentErrors: {},
      currentSettingsByKey: {
        'demo_ocv.txt': modifiedSettings,
        'demo_2.txt': modifiedSettings,
        'C:\\Data\\UserAdded.TXT': defaultSpectrumSettings(),
      },
      submittedSignatures: {
        'demo_ocv.txt': serializeSpectrumSettings(defaultSpectrumSettings()),
        'demo_2.txt': serializeSpectrumSettings(defaultSpectrumSettings()),
      },
      submittedContentSignatures: {
        'demo_ocv.txt': spectrumContentSignature(demoSpec),
        'demo_2.txt': spectrumContentSignature({ ...demoSpec, metadata: { ...demoSpec.metadata, file_path: 'demo_2.txt' } }),
      },
      currentSpectraByKey: {
        'demo_ocv.txt': demoSpec,
        'demo_2.txt': { ...demoSpec, metadata: { ...demoSpec.metadata, file_path: 'demo_2.txt' } },
        'C:\\Data\\UserAdded.TXT': userSpec,
      },
      preserveExistingFits: true,
      incoming: [
        { key: 'demo_ocv.txt', fit: mockFit, clearDirtyToFalse: false },
        { key: 'demo_2.txt', fit: mockFit, clearDirtyToFalse: false },
      ],
    });
    expect(demoMerged.nextFits['demo_ocv.txt'].parameters.Rct).toBe(99);
    expect(demoMerged.nextDirty['demo_2.txt']).toBe(true);
    expect(demoMerged.nextFits['C:\\Data\\UserAdded.TXT']).toBeDefined();

    // Canonical Windows path conflict check catches case and slash differences
    expect(hasCanonicalSpectrumConflict([userSpec], 'c:/data/useradded.txt')).toBe(true);

    // CrossModal override undo restores untouched keys while keeping both edited values AND intentional '' blanks
    expect(
      mergeUndoOverrides(
        { specA: '3.20', specB: '3.05', specC: '2.90' },
        { specA: '3.48', specC: '' },
      ),
    ).toEqual({
      specA: '3.48',
      specB: '3.05',
      specC: '',
    });

    // CC visible-key reconciliation keeps previously unchecked curve unchecked on undo while checking newly imported curves
    const restoredVisible = reconcileCcVisibleKeys(
      new Set(['c1', 'c3']),
      ['c1', 'c2', 'c3'],
      new Set(['c1', 'c2']),
    );
    expect([...restoredVisible].sort()).toEqual(['c1', 'c3']);

    // Dense 28000-row trace exceeding 24000 extrema still preserves bucket-0 low-amplitude (-10 mA) pulses
    const denseRows = Array.from({ length: 28000 }, (_, i) => ({
      elapsedTimeS: i,
      voltageV: 3.3,
      currentA:
        i >= 1 && i <= 11 && i % 2 === 1
          ? -0.01
          : i >= 20 && i % 2 === 1
            ? -0.1
            : 0,
    })) as unknown as CanonicalRowV1[];
    const denseSampled = downsampleTimelineRows(denseRows, 1400);
    const firstBucketPulses = denseSampled
      .filter((p) => p.timeS < 20 && p.currentMa <= -9.9)
      .map((p) => p.timeS);
    expect(firstBucketPulses).toEqual([1, 3, 5, 7, 9, 11]);

    // Stale export aborts after async workbook generation before touching output sink
    let eisChecks = 0;
    const eisAborted = await exportEisData(
      [demoSpec],
      [mockFit],
      'xlsx',
      true,
      'eis_stale',
      undefined,
      () => ++eisChecks <= 1,
    );
    expect(eisAborted).toBeNull();
    expect(eisChecks).toBe(2);

    let ccChecks = 0;
    const mockCurve = {
      sample_id: 's1',
      mode: 'CP',
      total_time_s: [0, 1],
      segment_time_s: [0, 1],
      voltage_v: [3.2, 3.3],
      segment_index: [1, 1],
      source_file: ['cc1.bin', 'cc1.bin'],
      segments: [],
    } as unknown as CCCurve;
    const ccAborted = await exportCcCurves([mockCurve], 'xlsx', 'cc_stale', () => ++ccChecks <= 1);
    expect(ccAborted).toBeNull();
    expect(ccChecks).toBe(2);
  });

  it('wires multi-sample DCR time-voltage comparison controls and syncs dcrTrimInitialRest to XLSX and Origin exports', () => {
    const pulseWorkbench = readProjectBundle(PULSE_WORKSPACE_FILES);
    expect(pulseWorkbench).toContain('DCR 时间与电压曲线对比');
    expect(pulseWorkbench).toContain('脉冲区放大');
    expect(pulseWorkbench).toContain('零点：首次放电起算 (已对齐)');
    expect(pulseWorkbench).toContain('{ trimInitialRest: dcrTrimInitialRest }');
    expect(pulseWorkbench).toContain('dcrTrimInitialRest,');
  });

  it('wires GITT/DCR curve visibility toggles, legend hiding, and selective XLSX/Origin exports in PulseWorkbench', () => {
    const pulseWorkbench = readProjectBundle(PULSE_WORKSPACE_FILES);

    // SeriesVisibilityBar is wired on DCR page, GITT page, and Report page (DCR & GITT export curves)
    const barMatches = pulseWorkbench.match(/<SeriesVisibilityBar\b/g) ?? [];
    expect(barMatches.length).toBe(4);
    expect(pulseWorkbench).toContain('勾选状态同步用于 GITT 对比图及导出');
    expect(pulseWorkbench).toContain('勾选状态同步用于 DCR 时间–电压图、演变图及导出');
    expect(pulseWorkbench).toContain('label="DCR 导出曲线"');
    expect(pulseWorkbench).toContain('label="GITT 导出曲线"');

    // Both GITT BatchTrendPlots and both DCR BatchTrendPlots receive hiddenSeriesIds + onToggleSeries
    const hiddenPropMatches = pulseWorkbench.match(/hiddenSeriesIds=\{/g) ?? [];
    const togglePropMatches = pulseWorkbench.match(/onToggleSeries=\{/g) ?? [];
    expect(hiddenPropMatches.length).toBe(4);
    expect(togglePropMatches.length).toBe(4);

    // Report page export range selector & zero-selection guard
    expect(pulseWorkbench).toContain('导出曲线范围选择');
    expect(pulseWorkbench).toContain('仅导出已勾选曲线（与对比图同步）');
    expect(pulseWorkbench).toContain('导出全部已分析文件');
    expect(pulseWorkbench).toContain('请至少勾选 1 条要导出的曲线');

    // resolveExportDatasetIdsV1 wired across report data, scoped XLSX, project XLSX, and Origin .opju
    const resolveExportCalls = pulseWorkbench.match(/resolveExportDatasetIdsV1\(\{/g) ?? [];
    expect(resolveExportCalls.length).toBeGreaterThanOrEqual(7);

    // End-to-end selective export accuracy: hiding a narrow-window GITT curve recalculates Common_Voltage_Range
    // across ONLY the selected curves, and Origin payload filters samples to selected curves
    const makeGittSource = (
      id: string,
      fileName: string,
      voltages: number[],
    ): GittDirectPlotSourceV1 => ({
      sourceId: id,
      fileName,
      eligibleMedianPulseIds: new Set(voltages.map((_, idx) => `${id}:p${idx + 1}`)),
      bundle: {
        fullTraceRows: voltages.map((v, idx) => ({ rowId: `r${idx}`, timeMinutes: idx * 10, voltageV: v })),
        pulseResponseRows: [],
        tauVoltageRows: [],
        sqrtFitRows: [],
        whVoltageRows: voltages.map((v, idx) => ({
          pulseId: `${id}:p${idx + 1}`,
          pulseOrder: idx + 1,
          medianVoltageV: v,
          whEndpointResultCm2PerS: 1e-12 * (idx + 1),
          polarity: 'discharge' as const,
        })),
      } as unknown as GittDirectPlotSourceV1['bundle'],
    });

    const g1 = makeGittSource('g1', 'CFx-1.ndax', [2.8, 2.5, 2.2, 1.9]);
    const g2Narrow = makeGittSource('g2', 'CFx-narrow.ndax', [2.5, 2.4]);
    const g3 = makeGittSource('g3', 'Sample-3.ndax', [2.75, 2.5, 2.15, 1.85]);
    const allGittSources = [g1, g2Narrow, g3];

    let reconciled = reconcileVisibleSeriesIdsV1(new Set(), new Set(), ['g1', 'g2', 'g3']);
    expect([...reconciled.visibleIds]).toEqual(['g1', 'g2', 'g3']);

    // Hide g2Narrow via toggle
    const afterToggle = applySeriesSelectionActionV1(
      reconciled.visibleIds,
      ['g1', 'g2', 'g3'],
      { type: 'toggle', id: 'g2' },
    );
    expect([...afterToggle]).toEqual(['g1', 'g3']);

    // Selective export resolves only g1 and g3, expanding Common_Voltage_Range from [2.4, 2.5] to [1.9, 2.75]
    const resolvedSelected = resolveExportDatasetIdsV1({
      scope: 'gitt',
      exportSelectionMode: 'selected_curves',
      gittAvailableIds: ['g1', 'g2', 'g3'],
      gittVisibleIds: afterToggle,
      dcrAvailableIds: ['d1', 'd2'],
      dcrVisibleIds: new Set(['d1']),
    });
    expect([...resolvedSelected.gittIds]).toEqual(['g1', 'g3']);
    expect(resolvedSelected.dcrIds.size).toBe(0);

    const allPlotRows = buildDirectGittPlotRowsV1(allGittSources);
    const selectedPlotRows = buildDirectGittPlotRowsV1(
      allGittSources.filter((s) => resolvedSelected.gittIds.has(s.sourceId)),
    );
    expect(allPlotRows.commonVoltageWindow).toEqual({
      minV: 2.4,
      maxV: 2.5,
      sampleCount: 3,
      status: 'available',
    });
    expect(selectedPlotRows.commonVoltageWindow).toEqual({
      minV: 1.9,
      maxV: 2.75,
      sampleCount: 2,
      status: 'available',
    });

    const gittSheets = buildReportSheets({
      scope: 'gitt',
      dcrResults: [],
      dcrTimeVoltage: [],
      dcrTimeDcr: [],
      gittTimeVoltage: selectedPlotRows.timeVoltage,
      gittPulseResponse: selectedPlotRows.pulseResponse,
      gittTauVoltage: selectedPlotRows.tauVoltage,
      gittMedianDli: selectedPlotRows.medianDli,
      gittMedianDliCommon: selectedPlotRows.medianDliCommon,
      manifest: [],
    });
    const commonSheet = gittSheets.find((s) => s.name === 'Common_Voltage_Range');
    expect(commonSheet?.columns.some((c) => c.includes('CFx-narrow'))).toBe(false);
    expect(commonSheet?.columns.some((c) => c.includes('CFx-1'))).toBe(true);
    expect(commonSheet?.columns.some((c) => c.includes('Sample-3'))).toBe(true);

    const originPayload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'classic_heavy',
      gittSources: allGittSources.filter((s) => resolvedSelected.gittIds.has(s.sourceId)),
      dcrSources: [],
    });
    expect(originPayload.gitt_samples.map((s) => s.file_name)).toEqual(['CFx-1.ndax', 'Sample-3.ndax']);

    // All-analyzed mode ignores hidden state and exports all 3 curves
    const resolvedAll = resolveExportDatasetIdsV1({
      scope: 'gitt',
      exportSelectionMode: 'all_analyzed',
      gittAvailableIds: ['g1', 'g2', 'g3'],
      gittVisibleIds: new Set(),
      dcrAvailableIds: ['d1'],
      dcrVisibleIds: new Set(),
    });
    expect([...resolvedAll.gittIds]).toEqual(['g1', 'g2', 'g3']);

    // Deleting g2 then re-importing g2 defaults g2 back to visible
    reconciled = reconcileVisibleSeriesIdsV1(afterToggle, reconciled.knownIds, ['g1', 'g3']);
    expect(reconciled.knownIds.has('g2')).toBe(false);
    reconciled = reconcileVisibleSeriesIdsV1(reconciled.visibleIds, reconciled.knownIds, ['g1', 'g2', 'g3']);
    expect([...reconciled.visibleIds]).toEqual(['g1', 'g2', 'g3']);
  });

  it('wires multi-chemistry material presets, demo loader, bidirectional GITT axes, DCR/HPPC controls, and CrossModal mobile-ion metadata', () => {
    const pulseWorkbench = readProjectBundle(PULSE_WORKSPACE_FILES);
    const crossModal = readProjectBundle(CROSS_MODAL_WORKSPACE_FILES);
    const appOverlays = readProjectFile('shell/AppOverlays.tsx');

    // Multi-format import & routing
    expect(pulseWorkbench).toContain('RAW_PULSE_FILE_REGEX');
    expect(pulseWorkbench).toContain('accept=".ndax,.cex,.mpt,.csv,.txt,.tsv,.xlsx"');
    expect(appOverlays).toContain('.ndax / .cex / .mpt / .csv / .txt / .tsv / .xlsx');

    // Built-in demo scenarios moved to topbar dropdown & multi-chemistry recipe controls
    expect(pulseWorkbench).toContain('listMultiChemistryDemoScenarios');
    expect(pulseWorkbench).toContain('内置示例');
    expect(pulseWorkbench).not.toContain('product-demo-bar');
    expect(pulseWorkbench).toContain('材料体系预设');
    expect(pulseWorkbench).toContain('spherical_particle');
    expect(pulseWorkbench).toContain('coatedSides');

    // Data page order: global config bar -> focused params (left) -> compact files (right)
    const dataPageSlice = readProjectFile('workspaces/pulse/PulseDataPage.tsx');
    const configBarIdx = dataPageSlice.indexOf('product-data-config-bar');
    const workspaceIdx = dataPageSlice.indexOf('product-data-workspace');
    const paramsIdx = dataPageSlice.indexOf('product-data-workspace__params');
    const filesIdx = dataPageSlice.indexOf('product-data-workspace__files');
    const compactListIdx = dataPageSlice.indexOf('product-dataset-list--compact');
    expect(pulseWorkbench).toContain('globalRecipeConfigBar={renderGlobalRecipeConfigBar()}');
    expect(configBarIdx).toBeGreaterThan(-1);
    expect(workspaceIdx).toBeGreaterThan(configBarIdx);
    expect(paramsIdx).toBeGreaterThan(workspaceIdx);
    expect(filesIdx).toBeGreaterThan(paramsIdx);
    expect(compactListIdx).toBeGreaterThan(filesIdx);

    // Universal GITT controls + two-phase filtering + DCR/HPPC axis/metric controls
    expect(pulseWorkbench).toContain('隐藏疑似两相平台点');
    expect(pulseWorkbench).toContain('扩散极化 η_diff');
    expect(pulseWorkbench).toContain('半周进度 (%)');
    expect(pulseWorkbench).toContain('overpotentialEligible');
    expect(pulseWorkbench).toContain('resolveBatchDcrEffectiveXModeV1');
    expect(pulseWorkbench).toContain('yMetricMode: gittYMetricMode');
    expect(pulseWorkbench).toContain('ASR / Ω·cm²');
    expect(pulseWorkbench).toContain('触发早截断');
    expect(pulseWorkbench).toContain('earlyCutoffTerminated');
    expect(pulseWorkbench).toContain('onCrossModalChange');
    expect(pulseWorkbench).toContain('visibleInPulse: effectiveGittVisibleIds.has(entry.loaded.id)');
    expect(crossModal).toContain('diffusivityLabel');
    expect(crossModal).toContain('strokeDasharray');
    expect(crossModal).toContain('ecm-cross-await-card');
    expect(crossModal).toContain('ecm-cross-gitt-legend');
    expect(crossModal).toContain('选择参与联合的 GITT 曲线');

    // Material auto-matching, per-file geometry/ASR isolation, and sample-grouped cross-modal EIS
    expect(pulseWorkbench).toContain('reconcileRecipeAfterFileImport');
    expect(pulseWorkbench).toContain('suggestMaterialProfilesFromElectrochemistry');
    expect(pulseWorkbench).toContain('suggestMaterialProfilesFromTextHints');
    expect(pulseWorkbench).toContain('resolveEffectiveDatasetGeometry');
    expect(pulseWorkbench).toContain('resolveGeometryFieldsForMaterialSwitch');
    expect(pulseWorkbench).toContain('resolveConfirmedDcrAreaCm2');
    expect(pulseWorkbench).toContain('persistUserRecipeHabits');
    expect(pulseWorkbench).toContain('isGittExportScopePending');
    expect(pulseWorkbench).toContain('sanitizeRecipeForPersistence(recipe)');
    const storageTs = readProjectFile('platform/storage.ts');
    expect(storageTs).toContain('ecm.pulseRecipe.v2');
    expect(pulseWorkbench).toContain('STORAGE_KEYS.pulseRecipe');
    expect(crossModal).toContain('hasExplicitSampleId');
  });

  it('guards compact 1180x800 chip truncation, inline segmented-tab wrapping, select chevron clearance, and rail badge visibility', () => {
    const indexCss = readProjectFile('index.css');
    const multiDiffTsx = readProjectFile('workspaces/crossModal/MultiDiffusivitySection.tsx');
    const kineticsTsx = readProjectFile('workspaces/KineticsWorkbench.tsx');

    // [DEFECT-1] .ecm-chip-btn max-width + ellipsis & <=1280px .ecm-cross-grid 1fr stack
    expect(indexCss).toMatch(/\.ecm-chip-btn\s*\{[^}]*max-width:\s*100%;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s);
    expect(indexCss).toMatch(/\.ecm-cross-grid\s*>\s*\*\s*\{\s*min-width:\s*0;\s*\}/);
    expect(indexCss).toMatch(/@media\s*\(max-width:\s*1280px\)\s*\{\s*\.ecm-cross-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    expect(multiDiffTsx).toContain("textOverflow: 'ellipsis'");

    // [DEFECT-2] .ecm-segmented-tabs--inline wraps instead of clipping 4th tab, and compact EIS studio narrows sidebars
    expect(indexCss).toMatch(/\.ecm-segmented-tabs--inline\s*\{[^}]*display:\s*inline-flex;[^}]*flex-wrap:\s*wrap;/s);
    expect(indexCss).toMatch(/@media\s*\(min-width:\s*1121px\)\s*and\s*\(max-width:\s*1280px\)\s*\{[\s\S]*?\.ecm-eis-studio\s*\{\s*grid-template-columns:\s*208px\s+minmax\(0,\s*1fr\)\s+296px;/);

    // [DEFECT-3] All .ecm-select padding rules preserve 28px right clearance for custom chevron; rail item truncates before badge
    const selectBlocks = indexCss.match(/\.ecm-[^{]*\.ecm-select[^{]*\{[^}]*\}|^\.ecm-select(?:\.ecm-input--sm)?\s*\{[^}]*\}/gm) ?? [];
    expect(selectBlocks.length).toBeGreaterThanOrEqual(4);
    for (const block of selectBlocks) {
      if (/\bpadding\s*:/.test(block)) {
        expect(block, `Select rule must preserve 28px right chevron clearance:\n${block}`).toMatch(
          /padding\s*:\s*\d+px\s+28px\s+\d+px\s+\d+px/,
        );
      }
    }
    expect(kineticsTsx).toContain("padding: '4px 28px 4px 8px'");
    expect(indexCss).toMatch(/\.ecm-rail__item\s*>\s*span\s*\{[^}]*flex:\s*1;[^}]*min-width:\s*0;[^}]*text-overflow:\s*ellipsis;/s);
    expect(indexCss).toMatch(/\.ecm-rail__badge\s*\{[^}]*flex-shrink:\s*0;/s);
  });
});
