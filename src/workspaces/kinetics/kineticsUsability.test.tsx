import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createCvHybridDemoDataset } from '../../adapters/cv/cvDemo';
import {
  CYCLING_DEMO_NOMINAL_ONE_C_MA,
  createCyclingRateDemoDataset,
} from '../../adapters/cycling/cyclingDemo';
import { createPotentiostaticDemoDataset } from '../../adapters/potentiostatic/caDemo';
import { createPittCathodeDemoDataset } from '../../adapters/potentiostatic/pittDemo';
import {
  BValueLogLogChart,
  DunnEnvelopeChart,
  MultiScanCvChart,
  RandlesSevcikChart,
} from '../../components/kinetics/CvCharts';
import {
  PolarizationTransientChart,
  ShortTimeLogDecayChart,
} from '../../components/kinetics/TransferenceCharts';
import type { CyclingDataset } from '../../science/cycling';
import { KineticsWorkbench, createEmptyKineticsState } from '../KineticsWorkbench';
import { CvTab, evaluateCvSuite } from './CvTab';
import { buildRepresentativeCycleChipList } from './CyclingRepPicker';
import { CyclingTab, createDefaultCyclingDatasetSettings } from './CyclingTab';
import { PittTab, createDefaultPittDatasetSettings } from './PittTab';
import {
  TransferenceTab,
  createDefaultTransferenceDatasetSettings,
  evaluateTransferenceDataset,
} from './TransferenceTab';

describe('Workstream B KineticsWorkbench Clean-UI & usability guards', () => {
  it('embeds counts in the 4 sub-tab buttons, drops redundant counter text, and clarifies bundle .xlsx export', () => {
    const cycDemo = createCyclingRateDemoDataset();
    const cvDemo = createCvHybridDemoDataset();
    const caDemo = createPotentiostaticDemoDataset();
    const pittDemo = createPittCathodeDemoDataset();

    const state = createEmptyKineticsState();
    state.cyclingDatasets = [cycDemo];
    state.selectedCyclingId = cycDemo.datasetId;
    state.cyclingSettingsById[cycDemo.datasetId] = createDefaultCyclingDatasetSettings(cycDemo, {
      nominalOneCMa: CYCLING_DEMO_NOMINAL_ONE_C_MA,
    });
    state.cvCurves = cvDemo.curves;
    state.cvConfig = cvDemo.config;
    state.caDatasets = [caDemo];
    state.selectedCaId = caDemo.datasetId;
    state.caSettingsById[caDemo.datasetId] = createDefaultTransferenceDatasetSettings(caDemo);
    state.pittDatasets = [pittDemo.dataset];
    state.selectedPittId = pittDemo.dataset.datasetId;
    state.pittSettingsById[pittDemo.dataset.datasetId] = createDefaultPittDatasetSettings(
      pittDemo.dataset,
      pittDemo.config,
    );

    const html = renderToStaticMarkup(
      createElement(KineticsWorkbench, {
        state,
        setState: () => undefined,
        onNotify: () => undefined,
      }),
    );

    expect(html).toContain('循环与倍率 (1)');
    expect(html).toContain(`多扫速 CV (${cvDemo.curves.length})`);
    expect(html).toContain('迁移数 t+ (1)');
    expect(html).toContain('平面 PITT (1)');
    expect(html).not.toContain('<span>循环 1</span>');
    expect(html).toContain('导出全套工作簿 (.xlsx)');
    expect(html).not.toContain('导出综合工作簿 (.xlsx)');
  });

  it('strips raw Markdown backticks from empty states and unifies TransferenceTab to ecm-canvas-empty', () => {
    const cycEmpty = renderToStaticMarkup(
      createElement(CyclingTab, {
        datasets: [],
        setDatasets: () => undefined,
        settingsByDatasetId: {},
        setSettingsByDatasetId: () => undefined,
        selectedDatasetId: null,
        setSelectedDatasetId: () => undefined,
        onNotify: () => undefined,
      }),
    );
    const transEmpty = renderToStaticMarkup(
      createElement(TransferenceTab, {
        datasets: [],
        setDatasets: () => undefined,
        settingsByDatasetId: {},
        setSettingsByDatasetId: () => undefined,
        selectedDatasetId: null,
        setSelectedDatasetId: () => undefined,
        onNotify: () => undefined,
      }),
    );
    const pittEmpty = renderToStaticMarkup(
      createElement(PittTab, {
        datasets: [],
        setDatasets: () => undefined,
        settingsByDatasetId: {},
        setSettingsByDatasetId: () => undefined,
        selectedDatasetId: null,
        setSelectedDatasetId: () => undefined,
        onNotify: () => undefined,
      }),
    );

    expect(cycEmpty).not.toContain('`');
    expect(transEmpty).not.toContain('`');
    expect(pittEmpty).not.toContain('`');
    expect(transEmpty).toContain('ecm-canvas-empty');
  });

  it('caps rendered buttons under 40 for 1,000-cycle datasets and exposes cycle jump input', () => {
    const baseDemo = createCyclingRateDemoDataset();
    const cycleNumbers = Array.from({ length: 1000 }, (_, i) => i + 1);
    const branches = cycleNumbers.flatMap((cyc, idx) => [
      {
        cycleNumber: cyc,
        polarity: 'charge' as const,
        branchOrder: idx * 2,
        stepIndices: [cyc * 2 - 1],
        timeS: [0, 1800, 3600],
        voltageV: [3.0, 3.7, 4.2],
        currentMa: [50, 50, 50],
        capacityMah: [0, 25, 50],
        hasCvHoldTail: false,
        cvTailStartIndex: null,
        hadTimeGap: false,
      },
      {
        cycleNumber: cyc,
        polarity: 'discharge' as const,
        branchOrder: idx * 2 + 1,
        stepIndices: [cyc * 2],
        timeS: [0, 1800, 3600],
        voltageV: [4.2, 3.65, 3.0],
        currentMa: [-50, -50, -50],
        capacityMah: [0, 24.8, 49.6 - cyc * 0.005],
        hasCvHoldTail: false,
        cvTailStartIndex: null,
        hadTimeGap: false,
      },
    ]);

    const thousandCycleDs: CyclingDataset = {
      ...baseDemo,
      datasetId: 'cyc-1000-test',
      fileName: 'long_life_1000cyc.csv',
      cycleNumbers,
      branches,
    };

    const sampledChips = buildRepresentativeCycleChipList(cycleNumbers, [1, 2, 500, 1000]);
    expect(sampledChips.length).toBeLessThanOrEqual(24);
    expect(sampledChips).toContain(1);
    expect(sampledChips).toContain(500);
    expect(sampledChips).toContain(1000);

    const html = renderToStaticMarkup(
      createElement(CyclingTab, {
        datasets: [thousandCycleDs],
        setDatasets: () => undefined,
        settingsByDatasetId: {
          [thousandCycleDs.datasetId]: createDefaultCyclingDatasetSettings(thousandCycleDs),
        },
        setSettingsByDatasetId: () => undefined,
        selectedDatasetId: thousandCycleDs.datasetId,
        setSelectedDatasetId: () => undefined,
        onNotify: () => undefined,
      }),
    );

    const buttonCount = (html.match(/<button\b/g) ?? []).length;
    expect(buttonCount).toBeLessThan(40);
    expect(html).toContain('aria-label="输入代表圈号切换叠加"');
    expect(html).toContain('repeat(auto-fit, minmax(128px, 1fr))');
    expect(html).toContain('9 点 SG 二次导数');
  });

  it('gives CvTab outer padding, 304px parameter pane, full-width table placement, and concise select labels', () => {
    const cvDemo = createCvHybridDemoDataset();
    const html = renderToStaticMarkup(
      createElement(CvTab, {
        curves: cvDemo.curves,
        setCurves: () => undefined,
        config: cvDemo.config,
        setConfig: () => undefined,
        onNotify: () => undefined,
      }),
    );

    expect(html).toContain('padding:16px 20px 24px');
    expect(html).toContain('minmax(0, 1fr) 304px');
    expect(html).toContain('自动 (按表头)');
    expect(html).toContain('末个完整循环');
    // 13-col verification table renders after the right-hand Randles-Sevcik parameter section
    expect(html.indexOf('多扫速特征峰与队列核验明细')).toBeGreaterThan(
      html.indexOf('Randles-Ševčík 参数'),
    );
  });

  it('removes duplicate .opju button from PittTab, adds queue clear to TransferenceTab, and omits idle chart prose captions', () => {
    const pittDemo = createPittCathodeDemoDataset();
    const pittHtml = renderToStaticMarkup(
      createElement(PittTab, {
        datasets: [pittDemo.dataset],
        setDatasets: () => undefined,
        settingsByDatasetId: {
          [pittDemo.dataset.datasetId]: createDefaultPittDatasetSettings(
            pittDemo.dataset,
            pittDemo.config,
          ),
        },
        setSelectedDatasetId: () => undefined,
        selectedDatasetId: pittDemo.dataset.datasetId,
        onNotify: () => undefined,
      }),
    );
    expect(pittHtml).not.toContain('导出 Origin (.opju)');
    expect(pittHtml).toContain('repeat(auto-fit, minmax(128px, 1fr))');

    const caDemo = createPotentiostaticDemoDataset();
    const caSettings = createDefaultTransferenceDatasetSettings(caDemo);
    const transHtml = renderToStaticMarkup(
      createElement(TransferenceTab, {
        datasets: [caDemo],
        setDatasets: () => undefined,
        settingsByDatasetId: { [caDemo.datasetId]: caSettings },
        setSettingsByDatasetId: () => undefined,
        selectedDatasetId: caDemo.datasetId,
        setSelectedDatasetId: () => undefined,
        onNotify: () => undefined,
      }),
    );
    expect(transHtml).toContain('清空极化队列');
    expect(transHtml).toContain('minmax(min(100%, 372px), 1fr)');

    const bvResult = evaluateTransferenceDataset({ dataset: caDemo, config: caSettings.config });
    const bvChartsHtml =
      renderToStaticMarkup(createElement(PolarizationTransientChart, { dataset: caDemo, result: bvResult })) +
      renderToStaticMarkup(createElement(ShortTimeLogDecayChart, { result: bvResult }));
    expect(bvChartsHtml).not.toContain('高亮带为稳态电流评估窗口');
    expect(bvChartsHtml).not.toContain('高亮圆点为前段指数衰减线性拟合区间');

    const cvDemo = createCvHybridDemoDataset();
    const cvEval = evaluateCvSuite(cvDemo.curves, cvDemo.config, {});
    const cvChartsHtml =
      renderToStaticMarkup(createElement(MultiScanCvChart, { curves: cvEval.curves })) +
      renderToStaticMarkup(createElement(BValueLogLogChart, { bValue: cvEval.bValue })) +
      renderToStaticMarkup(
        createElement(DunnEnvelopeChart, {
          dunn: cvEval.dunn,
          availableRatesMvS: cvEval.availableScanRatesMvPerS,
        }),
      ) +
      renderToStaticMarkup(createElement(RandlesSevcikChart, { randlesSevcik: cvEval.randlesSevcik }));
    expect(cvChartsHtml).not.toContain('悬停查看各扫速伏安点电位');
    expect(cvChartsHtml).not.toContain('is-idle');
  });
});
