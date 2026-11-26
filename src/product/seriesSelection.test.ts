import { describe, expect, it } from 'vitest';
import {
  applySeriesSelectionActionV1,
  reconcileVisibleSeriesIdsV1,
  resolveEffectiveComparisonIdsV1,
  resolveExportDatasetIdsV1,
} from './seriesSelection';

describe('seriesSelection', () => {
  describe('reconcileVisibleSeriesIdsV1', () => {
    it('defaults all newly imported datasets to visible and records knownIds', () => {
      const prevVisible = new Set<string>();
      const prevKnown = new Set<string>();

      const reconciled = reconcileVisibleSeriesIdsV1(prevVisible, prevKnown, ['gitt-1', 'gitt-2']);

      expect(reconciled.visibleIds).toEqual(new Set(['gitt-1', 'gitt-2']));
      expect(reconciled.knownIds).toEqual(new Set(['gitt-1', 'gitt-2']));
      expect(prevVisible.size).toBe(0);
      expect(prevKnown.size).toBe(0);
    });

    it('preserves user-unchecked datasets across updates while auto-enabling newly arrived datasets', () => {
      const prevVisible = new Set(['gitt-2']);
      const prevKnown = new Set(['gitt-1', 'gitt-2']);

      const reconciled = reconcileVisibleSeriesIdsV1(prevVisible, prevKnown, ['gitt-1', 'gitt-2', 'gitt-3']);

      expect(reconciled.visibleIds).toEqual(new Set(['gitt-2', 'gitt-3']));
      expect(reconciled.knownIds).toEqual(new Set(['gitt-1', 'gitt-2', 'gitt-3']));
    });

    it('keeps 0 visible datasets when user explicitly unchecked every known curve', () => {
      const prevVisible = new Set<string>();
      const prevKnown = new Set(['dcr-1', 'dcr-2']);

      const reconciled = reconcileVisibleSeriesIdsV1(prevVisible, prevKnown, ['dcr-1', 'dcr-2']);

      expect(reconciled.visibleIds).toEqual(new Set());
      expect(reconciled.knownIds).toEqual(new Set(['dcr-1', 'dcr-2']));
    });

    it('forgets removed datasets so re-importing them later defaults back to visible', () => {
      // Initially gitt-1 is unchecked, gitt-2 is checked
      const step1 = reconcileVisibleSeriesIdsV1(
        new Set(['gitt-2']),
        new Set(['gitt-1', 'gitt-2']),
        ['gitt-2'],
      );
      expect(step1.visibleIds).toEqual(new Set(['gitt-2']));
      expect(step1.knownIds).toEqual(new Set(['gitt-2']));

      // Re-importing gitt-1 treats it as newly arrived -> visible again
      const step2 = reconcileVisibleSeriesIdsV1(step1.visibleIds, step1.knownIds, ['gitt-2', 'gitt-1']);
      expect(step2.visibleIds).toEqual(new Set(['gitt-2', 'gitt-1']));
      expect(step2.knownIds).toEqual(new Set(['gitt-2', 'gitt-1']));
    });

    it('clears ghost IDs when project resets to empty and re-enables subsequent imports', () => {
      const cleared = reconcileVisibleSeriesIdsV1(new Set(['old-1']), new Set(['old-1', 'old-2']), []);
      expect(cleared.visibleIds).toEqual(new Set());
      expect(cleared.knownIds).toEqual(new Set());

      const reloaded = reconcileVisibleSeriesIdsV1(cleared.visibleIds, cleared.knownIds, ['old-2']);
      expect(reloaded.visibleIds).toEqual(new Set(['old-2']));
      expect(reloaded.knownIds).toEqual(new Set(['old-2']));
    });
  });

  describe('applySeriesSelectionActionV1', () => {
    const available = ['c1', 'c2', 'c3'] as const;

    it('toggles individual curves and allows unchecking down to 0 visible curves', () => {
      const afterHideC1 = applySeriesSelectionActionV1(new Set(['c1', 'c2']), available, {
        type: 'toggle',
        id: 'c1',
      });
      expect(afterHideC1).toEqual(new Set(['c2']));

      const afterHideLast = applySeriesSelectionActionV1(afterHideC1, available, {
        type: 'toggle',
        id: 'c2',
      });
      expect(afterHideLast).toEqual(new Set());

      const afterShowC3 = applySeriesSelectionActionV1(afterHideLast, available, {
        type: 'toggle',
        id: 'c3',
      });
      expect(afterShowC3).toEqual(new Set(['c3']));
    });

    it('ignores unknown IDs on toggle and drops stale ghost IDs outside availableIds', () => {
      const res = applySeriesSelectionActionV1(new Set(['c1', 'stale-ghost']), available, {
        type: 'toggle',
        id: 'missing',
      });
      expect(res).toEqual(new Set(['c1']));
    });

    it('solos a target curve and restores all available curves when soloing the sole visible curve again', () => {
      const soloC2 = applySeriesSelectionActionV1(new Set(['c1', 'c2', 'c3']), available, {
        type: 'solo',
        id: 'c2',
      });
      expect(soloC2).toEqual(new Set(['c2']));

      // Soloing a different curve while c2 is soloed switches solo focus to c3
      const soloC3 = applySeriesSelectionActionV1(soloC2, available, {
        type: 'solo',
        id: 'c3',
      });
      expect(soloC3).toEqual(new Set(['c3']));

      // Soloing c3 again when it is the only visible curve among availableIds restores all
      const restored = applySeriesSelectionActionV1(new Set(['c3', 'stale-ghost']), available, {
        type: 'solo',
        id: 'c3',
      });
      expect(restored).toEqual(new Set(['c1', 'c2', 'c3']));
    });

    it('handles solo on a single-dataset list and ignores unknown solo IDs', () => {
      expect(applySeriesSelectionActionV1(new Set(), ['only-1'], { type: 'solo', id: 'only-1' })).toEqual(
        new Set(['only-1']),
      );
      expect(
        applySeriesSelectionActionV1(new Set(['only-1']), ['only-1'], { type: 'solo', id: 'only-1' }),
      ).toEqual(new Set(['only-1']));

      expect(
        applySeriesSelectionActionV1(new Set(['c1', 'c2']), available, { type: 'solo', id: 'unknown' }),
      ).toEqual(new Set(['c1', 'c2']));
    });

    it('supports select_all and invert across availableIds', () => {
      expect(applySeriesSelectionActionV1(new Set(), available, { type: 'select_all' })).toEqual(
        new Set(['c1', 'c2', 'c3']),
      );

      const invertedPartial = applySeriesSelectionActionV1(
        new Set(['c1', 'stale-ghost']),
        available,
        { type: 'invert' },
      );
      expect(invertedPartial).toEqual(new Set(['c2', 'c3']));

      const invertedAllToNone = applySeriesSelectionActionV1(
        new Set(['c1', 'c2', 'c3']),
        available,
        { type: 'invert' },
      );
      expect(invertedAllToNone).toEqual(new Set());

      const invertedNoneToAll = applySeriesSelectionActionV1(invertedAllToNone, available, {
        type: 'invert',
      });
      expect(invertedNoneToAll).toEqual(new Set(['c1', 'c2', 'c3']));
    });
  });

  describe('resolveEffectiveComparisonIdsV1', () => {
    const available = ['f1', 'f2', 'f3'];

    it('returns visible IDs in availableIds order when showAllFiles is true', () => {
      expect(resolveEffectiveComparisonIdsV1(available, new Set(['f3', 'f1', 'ghost']), 'f2', true)).toEqual([
        'f1',
        'f3',
      ]);
      expect(resolveEffectiveComparisonIdsV1(available, new Set(), 'f2', true)).toEqual([]);
    });

    it('returns single selectedId if available when showAllFiles is false', () => {
      expect(resolveEffectiveComparisonIdsV1(available, new Set(['f1']), 'f2', false)).toEqual(['f2']);
      expect(resolveEffectiveComparisonIdsV1(available, new Set(['f1']), null, false)).toEqual([]);
      expect(resolveEffectiveComparisonIdsV1(available, new Set(['f1']), 'missing', false)).toEqual([]);
    });
  });

  describe('resolveExportDatasetIdsV1', () => {
    const baseInput = {
      gittAvailableIds: ['g1', 'g2', 'g3'],
      gittVisibleIds: new Set(['g1', 'g3', 'ghost-g']),
      dcrAvailableIds: ['d1', 'd2'],
      dcrVisibleIds: new Set(['d2', 'ghost-d']),
    };

    it('filters to visible available curves per scope in selected_curves mode', () => {
      const projectRes = resolveExportDatasetIdsV1({
        ...baseInput,
        scope: 'project',
        exportSelectionMode: 'selected_curves',
      });
      expect(projectRes).toEqual({
        gittIds: new Set(['g1', 'g3']),
        dcrIds: new Set(['d2']),
        gittSelectedCount: 2,
        dcrSelectedCount: 1,
        totalSelectedCount: 3,
      });

      const gittOnly = resolveExportDatasetIdsV1({
        ...baseInput,
        scope: 'gitt',
        exportSelectionMode: 'selected_curves',
      });
      expect(gittOnly).toEqual({
        gittIds: new Set(['g1', 'g3']),
        dcrIds: new Set(),
        gittSelectedCount: 2,
        dcrSelectedCount: 0,
        totalSelectedCount: 2,
      });

      const dcrOnly = resolveExportDatasetIdsV1({
        ...baseInput,
        scope: 'dcr',
        exportSelectionMode: 'selected_curves',
      });
      expect(dcrOnly).toEqual({
        gittIds: new Set(),
        dcrIds: new Set(['d2']),
        gittSelectedCount: 0,
        dcrSelectedCount: 1,
        totalSelectedCount: 1,
      });
    });

    it('includes all available curves per scope in all_analyzed mode even when 0 curves are visible', () => {
      const emptyVisibleInput = {
        gittAvailableIds: ['g1', 'g2'],
        gittVisibleIds: new Set<string>(),
        dcrAvailableIds: ['d1', 'd2', 'd3'],
        dcrVisibleIds: new Set<string>(),
      };

      expect(
        resolveExportDatasetIdsV1({
          ...emptyVisibleInput,
          scope: 'project',
          exportSelectionMode: 'all_analyzed',
        }),
      ).toEqual({
        gittIds: new Set(['g1', 'g2']),
        dcrIds: new Set(['d1', 'd2', 'd3']),
        gittSelectedCount: 2,
        dcrSelectedCount: 3,
        totalSelectedCount: 5,
      });

      expect(
        resolveExportDatasetIdsV1({
          ...emptyVisibleInput,
          scope: 'gitt',
          exportSelectionMode: 'all_analyzed',
        }),
      ).toEqual({
        gittIds: new Set(['g1', 'g2']),
        dcrIds: new Set(),
        gittSelectedCount: 2,
        dcrSelectedCount: 0,
        totalSelectedCount: 2,
      });

      expect(
        resolveExportDatasetIdsV1({
          ...emptyVisibleInput,
          scope: 'dcr',
          exportSelectionMode: 'all_analyzed',
        }),
      ).toEqual({
        gittIds: new Set(),
        dcrIds: new Set(['d1', 'd2', 'd3']),
        gittSelectedCount: 0,
        dcrSelectedCount: 3,
        totalSelectedCount: 3,
      });
    });

    it('reports zero counts cleanly when all curves in the target scope are unchecked in selected_curves mode', () => {
      const noneSelected = resolveExportDatasetIdsV1({
        gittAvailableIds: ['g1', 'g2'],
        gittVisibleIds: new Set(),
        dcrAvailableIds: ['d1'],
        dcrVisibleIds: new Set(['d1']),
        scope: 'gitt',
        exportSelectionMode: 'selected_curves',
      });
      expect(noneSelected).toEqual({
        gittIds: new Set(),
        dcrIds: new Set(),
        gittSelectedCount: 0,
        dcrSelectedCount: 0,
        totalSelectedCount: 0,
      });
    });
  });
});
