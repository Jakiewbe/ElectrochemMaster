import type { WorkbenchSettings } from './analyze';
import type { WorkbenchDatasetV1, WorkbenchProjectV1 } from './project';
import type { WorkbenchRecipeV1 } from './recipe';

export type ProjectWorkerRequest =
  | {
      action: 'save';
      settings: WorkbenchSettings;
      datasets: WorkbenchDatasetV1[];
      recipe: WorkbenchRecipeV1;
    }
  | { action: 'open'; file: Blob };

export type ProjectWorkerResult =
  | { action: 'save'; blob: Blob }
  | { action: 'open'; project: WorkbenchProjectV1 };

export type ProjectWorkerResponse = {
  result: ProjectWorkerResult | null;
  error: string | null;
};
