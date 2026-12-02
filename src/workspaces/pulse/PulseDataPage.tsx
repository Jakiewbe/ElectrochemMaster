import type { ReactNode } from 'react';
import { FilePlus2, FileSearch, Trash2 } from 'lucide-react';
import type { WorkbenchDatasetV1 } from '../../app/project';
import type { WorkbenchRecipeV1 } from '../../app/recipe';
import type { BatchAnalysisEntryV1 } from '../../app/useBatchAnalysis';
import {
  formatBytes,
  formatLocalizedNumber as formatNumber,
} from '../../components/formatters';
import { getMaterialProfileById } from '../../science/materialPresets';
import { PulseEmptyState } from './PulseEmptyState';
import { resultStatus } from './pulseHelpers';

export interface PulseDataPageProps {
  entries: readonly BatchAnalysisEntryV1[];
  datasets: readonly WorkbenchDatasetV1[];
  recipe: WorkbenchRecipeV1;
  gittDraftRecipePlans: ReadonlyArray<{
    entry: BatchAnalysisEntryV1;
    plan: BatchAnalysisEntryV1['recipePlan'];
  }>;
  activeFocusedId: string | null;
  projectAnalysisSummary: { label: string; value: string | number };
  checkedDatasetIds: ReadonlySet<string>;
  isBusy: boolean;
  globalRecipeConfigBar: ReactNode;
  focusedRecipeSetupPanel: ReactNode;
  onTriggerImport: () => void;
  onSetCheckedDatasetIds: (
    updater: Set<string> | ((prev: Set<string>) => Set<string>),
  ) => void;
  onSelectEntry: (entry: BatchAnalysisEntryV1, openAudit: boolean) => void;
  onRemoveDatasets: (ids: Set<string>) => void;
}

export function PulseDataPage({
  entries,
  datasets,
  recipe,
  gittDraftRecipePlans,
  activeFocusedId,
  projectAnalysisSummary,
  checkedDatasetIds,
  isBusy,
  globalRecipeConfigBar,
  focusedRecipeSetupPanel,
  onTriggerImport,
  onSetCheckedDatasetIds,
  onSelectEntry,
  onRemoveDatasets,
}: PulseDataPageProps) {
  if (entries.length === 0) {
    return (
      <PulseEmptyState
        title="导入测试数据，开始分析"
        detail="支持 Neware NDAX、LAND CEX（含 1–7 档电流）、BioLogic EC-Lab .mpt 及标准化 CSV / TXT / TSV / XLSX 脉冲表。"
        action={
          <button
            className="product-button product-button--primary"
            onClick={onTriggerImport}
            disabled={isBusy}
          >
            <FilePlus2 aria-hidden="true" />
            导入脉冲数据
          </button>
        }
      />
    );
  }

  const dcrCount = entries.filter((entry) => entry.classification.analysisKind === 'dcr').length;
  const gittCount = entries.filter((entry) => entry.classification.analysisKind === 'gitt').length;
  const gittPlanByDatasetId = new Map(
    gittDraftRecipePlans.map(({ entry: fileEntry, plan: filePlan }) => [
      fileEntry.loaded.id,
      filePlan,
    ]),
  );

  return (
    <>
      <section className="product-page-header product-page-header--compact">
        <div>
          <h2>实验参数与项目数据</h2>
          <div className="product-data-inline-stats" aria-label="项目数据摘要">
            <span>
              <strong>{entries.length}</strong> 个文件
            </span>
            <span>
              <strong>{gittCount}</strong> GITT
            </span>
            <span>
              <strong>{dcrCount}</strong> DCR / HPPC
            </span>
            <span>
              {projectAnalysisSummary.label} · <strong>{projectAnalysisSummary.value}</strong>
            </span>
          </div>
        </div>
        <div className="product-section-heading__actions">
          <button
            type="button"
            className="product-button product-button--primary"
            onClick={onTriggerImport}
            disabled={isBusy}
          >
            <FilePlus2 aria-hidden="true" />
            继续导入
          </button>
        </div>
      </section>

      <section className="product-data-config-bar" aria-label="实验体系、构型与协议设置">
        {globalRecipeConfigBar}
      </section>

      <div className="product-data-workspace">
        <div className="product-data-workspace__params">{focusedRecipeSetupPanel}</div>

        <aside className="product-data-workspace__files" aria-label="数据文件列表">
          <div className="product-data-files__header">
            <div>
              <h3>数据文件</h3>
              <span className="product-nav-count">{entries.length}</span>
            </div>
            <div className="product-data-files__batch">
              <label className="product-file-selection product-file-selection--compact">
                <input
                  type="checkbox"
                  aria-label="选择全部文件"
                  disabled={isBusy}
                  checked={datasets.length > 0 && checkedDatasetIds.size === datasets.length}
                  onChange={(event) =>
                    onSetCheckedDatasetIds(
                      event.target.checked
                        ? new Set(datasets.map((dataset) => dataset.id))
                        : new Set(),
                    )
                  }
                />
                <span>全选</span>
              </label>
              <div className="product-data-files__batch-actions">
                <button
                  type="button"
                  className="product-button product-button--secondary product-button--xs"
                  disabled={isBusy || checkedDatasetIds.size === 0}
                  onClick={() => onRemoveDatasets(new Set(checkedDatasetIds))}
                >
                  移除 ({checkedDatasetIds.size})
                </button>
                <button
                  type="button"
                  className="product-button product-button--secondary product-button--xs"
                  disabled={isBusy || datasets.length === 0}
                  onClick={() => onRemoveDatasets(new Set(datasets.map((dataset) => dataset.id)))}
                >
                  清空
                </button>
              </div>
            </div>
          </div>

          <div className="product-dataset-list product-dataset-list--compact">
            {entries.map((entry) => {
              const status = resultStatus(entry);
              const isSelected = entry.loaded.id === activeFocusedId;
              const kindLabel =
                entry.classification.analysisKind === 'dcr'
                  ? entry.classification.dcrProtocolKind === 'hppc_bidirectional'
                    ? 'HPPC'
                    : entry.classification.dcrProtocolKind === 'single_pulse'
                      ? 'DCIR'
                      : 'DCR'
                  : entry.classification.analysisKind === 'gitt'
                    ? 'GITT'
                    : '未识别';
              const filePlan = gittPlanByDatasetId.get(entry.loaded.id) ?? null;
              const fileSelection = filePlan
                ? recipe.datasetSelectionsBySourceFileHash[filePlan.sourceFileHash] ?? null
                : null;
              const fileMassMg = filePlan
                ? fileSelection?.activeMassOverrideMg ??
                  (filePlan.resolved.activeMassG === null
                    ? null
                    : filePlan.resolved.activeMassG * 1000)
                : null;
              const fileMaterialId = filePlan?.resolved.material?.profileId ?? null;
              const fileMaterialShort = fileMaterialId
                ? getMaterialProfileById(fileMaterialId)?.shortLabel ?? fileMaterialId
                : null;
              const secondaryMeta = filePlan
                ? `${fileMaterialShort ?? '待确认材料'} · ${
                    fileMassMg !== null ? `${formatNumber(fileMassMg, 4)} mg` : '质量待确认'
                  }`
                : `${formatBytes(entry.loaded.fileSize)} · ${status.label}`;

              return (
                <article
                  className={`product-dataset-row product-dataset-row--compact ${
                    isSelected ? 'is-selected' : ''
                  }`}
                  key={entry.loaded.id}
                >
                  <input
                    type="checkbox"
                    aria-label={`选择文件 ${entry.loaded.fileName}`}
                    disabled={isBusy}
                    checked={checkedDatasetIds.has(entry.loaded.id)}
                    onChange={(event) =>
                      onSetCheckedDatasetIds((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(entry.loaded.id);
                        else next.delete(entry.loaded.id);
                        return next;
                      })
                    }
                  />
                  <button
                    type="button"
                    className="product-dataset-row__select"
                    onClick={() => onSelectEntry(entry, false)}
                    disabled={isBusy}
                    title={`${entry.loaded.fileName}（点击在左侧微调参数）`}
                  >
                    <span
                      className="product-dataset-row__dot"
                      style={{ backgroundColor: entry.loaded.displayColor }}
                      aria-hidden="true"
                    />
                    <span className="product-dataset-row__copy">
                      <strong title={entry.loaded.fileName}>{entry.loaded.fileName}</strong>
                      <small
                        className={filePlan && !fileMaterialShort ? 'is-pending-material' : undefined}
                      >
                        {kindLabel} · {secondaryMeta}
                      </small>
                    </span>
                  </button>
                  <div className="product-dataset-row__actions">
                    <button
                      type="button"
                      className="product-icon-button product-icon-button--compact"
                      onClick={() => onSelectEntry(entry, true)}
                      aria-label={`查看 ${entry.loaded.fileName} 详情与审计`}
                      title="查看详情与审计"
                      disabled={isBusy}
                    >
                      <FileSearch aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="product-icon-button product-icon-button--compact product-icon-button--danger"
                      onClick={() => onRemoveDatasets(new Set([entry.loaded.id]))}
                      aria-label={`移除 ${entry.loaded.fileName}`}
                      title="移除文件"
                      disabled={isBusy}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </aside>
      </div>
    </>
  );
}
