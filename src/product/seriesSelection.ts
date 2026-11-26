export type SeriesSelectionActionV1 =
  | { type: 'toggle'; id: string }
  | { type: 'solo'; id: string }
  | { type: 'select_all' }
  | { type: 'invert' };

export type ExportSelectionModeV1 = 'selected_curves' | 'all_analyzed';

export function reconcileVisibleSeriesIdsV1(
  prevVisibleIds: ReadonlySet<string>,
  prevKnownIds: ReadonlySet<string>,
  availableIds: readonly string[],
): { visibleIds: Set<string>; knownIds: Set<string> } {
  const knownIds = new Set(availableIds);
  const visibleIds = new Set<string>();

  for (const id of knownIds) {
    if (prevVisibleIds.has(id) || !prevKnownIds.has(id)) {
      visibleIds.add(id);
    }
  }

  return { visibleIds, knownIds };
}

export function applySeriesSelectionActionV1(
  currentVisibleIds: ReadonlySet<string>,
  availableIds: readonly string[],
  action: SeriesSelectionActionV1,
): Set<string> {
  const availableSet = new Set(availableIds);
  const uniqueAvailableIds = Array.from(availableSet);

  switch (action.type) {
    case 'toggle': {
      const next = new Set(uniqueAvailableIds.filter((id) => currentVisibleIds.has(id)));
      if (!availableSet.has(action.id)) {
        return next;
      }
      if (next.has(action.id)) {
        next.delete(action.id);
      } else {
        next.add(action.id);
      }
      return next;
    }

    case 'solo': {
      const visibleInAvailable = uniqueAvailableIds.filter((id) => currentVisibleIds.has(id));
      if (!availableSet.has(action.id)) {
        return new Set(visibleInAvailable);
      }
      if (visibleInAvailable.length === 1 && visibleInAvailable[0] === action.id) {
        return new Set(uniqueAvailableIds);
      }
      return new Set([action.id]);
    }

    case 'select_all': {
      return new Set(uniqueAvailableIds);
    }

    case 'invert': {
      return new Set(uniqueAvailableIds.filter((id) => !currentVisibleIds.has(id)));
    }
  }
}

export function resolveEffectiveComparisonIdsV1(
  availableIds: readonly string[],
  visibleIds: ReadonlySet<string>,
  selectedId: string | null,
  showAllFiles: boolean,
): string[] {
  if (showAllFiles) {
    return availableIds.filter((id) => visibleIds.has(id));
  }
  return selectedId !== null && availableIds.includes(selectedId) ? [selectedId] : [];
}

export function resolveExportDatasetIdsV1(input: {
  scope: 'dcr' | 'gitt' | 'project';
  exportSelectionMode: ExportSelectionModeV1;
  gittAvailableIds: readonly string[];
  gittVisibleIds: ReadonlySet<string>;
  dcrAvailableIds: readonly string[];
  dcrVisibleIds: ReadonlySet<string>;
}): {
  gittIds: Set<string>;
  dcrIds: Set<string>;
  gittSelectedCount: number;
  dcrSelectedCount: number;
  totalSelectedCount: number;
} {
  const includeGitt = input.scope === 'gitt' || input.scope === 'project';
  const includeDcr = input.scope === 'dcr' || input.scope === 'project';

  const baseGittIds =
    input.exportSelectionMode === 'all_analyzed'
      ? input.gittAvailableIds
      : input.gittAvailableIds.filter((id) => input.gittVisibleIds.has(id));

  const baseDcrIds =
    input.exportSelectionMode === 'all_analyzed'
      ? input.dcrAvailableIds
      : input.dcrAvailableIds.filter((id) => input.dcrVisibleIds.has(id));

  const gittIds = includeGitt ? new Set(baseGittIds) : new Set<string>();
  const dcrIds = includeDcr ? new Set(baseDcrIds) : new Set<string>();

  const gittSelectedCount = gittIds.size;
  const dcrSelectedCount = dcrIds.size;

  return {
    gittIds,
    dcrIds,
    gittSelectedCount,
    dcrSelectedCount,
    totalSelectedCount: gittSelectedCount + dcrSelectedCount,
  };
}
