import type { MainModule } from '../app/workbenchTypes';
import { classifyFileHeader, decodeHeaderPreview } from '../platform/fileClassification';
import type { CvParsedCurve } from '../science/cv';
import type { CyclingDataset } from '../science/cycling';
import type { PittDataset } from '../science/pitt';
import type { CaTransientDataset } from '../science/transference';
import {
  createDefaultCaStateSettings,
  createDefaultCyclingDatasetSettings,
  createDefaultPittStateSettings,
  createEmptyKineticsState,
  hasAnyKineticsData,
  normalizeKineticsPersistedState,
  pruneCvScanRateOverrides,
  resolveKineticsImportFileKey,
  type KineticsPersistedStateV1,
  type KineticsSubTab,
} from '../workspaces/kinetics/kineticsState';

export function serializeKineticsStateForArchive(state: KineticsPersistedStateV1): string | null {
  if (!hasAnyKineticsData(state)) return null;
  return JSON.stringify(state);
}

export function deserializeKineticsStateFromArchive(rawJson?: string | null): KineticsPersistedStateV1 {
  if (!rawJson || !rawJson.trim()) return createEmptyKineticsState();
  try {
    return normalizeKineticsPersistedState(JSON.parse(rawJson));
  } catch {
    return createEmptyKineticsState();
  }
}

function stripCommentNoteLines(head: string): string {
  return head
    .split(/\r\n|\n|\r/)
    .filter((line) => !/^\s*(?:note|remark|comment|备注|说明)\s*[:=]/i.test(line))
    .join('\n');
}

function hasGalvanostaticOrCapacitySignature(fileName: string, headerBytes: Uint8Array): boolean {
  const lower = fileName.toLowerCase();
  if (/\.(ndax|cex|xlsx)$/i.test(lower)) return true;
  if (!/\.(mpt|txt|csv|tsv)$/i.test(lower)) return false;
  const rawHead = decodeHeaderPreview(headerBytes.subarray(0, Math.min(headerBytes.length, 4096))).toLowerCase();
  const cleanHead = stripCommentNoteLines(rawHead);
  return (
    cleanHead.includes('charge_cap') ||
    cleanHead.includes('discharge_cap') ||
    cleanHead.includes('充电容量') ||
    cleanHead.includes('放电容量') ||
    cleanHead.includes('modulo bat') ||
    cleanHead.includes('galvanostatic cycling with potential limitation')
  );
}

function hasCyclerOrPulseStepSignature(fileName: string, headerBytes: Uint8Array): boolean {
  if (hasGalvanostaticOrCapacitySignature(fileName, headerBytes)) return true;
  if (!/\.(mpt|txt|csv|tsv)$/i.test(fileName.toLowerCase())) return false;
  const rawHead = decodeHeaderPreview(headerBytes.subarray(0, Math.min(headerBytes.length, 4096))).toLowerCase();
  const cleanHead = stripCommentNoteLines(rawHead);
  return (
    cleanHead.includes('step_type') ||
    cleanHead.includes('step type') ||
    cleanHead.includes('step_index') ||
    cleanHead.includes('step index') ||
    cleanHead.includes('step_id') ||
    cleanHead.includes('step id') ||
    cleanHead.includes('step_no') ||
    cleanHead.includes('step no') ||
    cleanHead.includes('step_time') ||
    cleanHead.includes('step time') ||
    cleanHead.includes('prog. time') ||
    cleanHead.includes('工步')
  );
}

export function hasExplicitCvHeaderSignature(fileName: string, headerBytes: Uint8Array): boolean {
  if (!/\.(mpt|txt|csv|tsv)$/i.test(fileName.toLowerCase())) return false;
  if (hasCyclerOrPulseStepSignature(fileName, headerBytes)) return false;
  const rawHead = decodeHeaderPreview(headerBytes.subarray(0, Math.min(headerBytes.length, 4096))).toLowerCase();
  const cleanHead = stripCommentNoteLines(rawHead);
  return (
    cleanHead.includes('cyclic voltammetry') ||
    cleanHead.includes('linear sweep voltammetry') ||
    cleanHead.includes('scan rate (v/s)')
  );
}

export function hasExplicitPittHeaderSignature(fileName: string, headerBytes: Uint8Array): boolean {
  if (!/\.(mpt|txt|csv|tsv)$/i.test(fileName.toLowerCase())) return false;
  if (hasGalvanostaticOrCapacitySignature(fileName, headerBytes)) return false;
  const rawHead = decodeHeaderPreview(headerBytes.subarray(0, Math.min(headerBytes.length, 4096))).toLowerCase();
  const cleanHead = stripCommentNoteLines(rawHead);
  return (
    cleanHead.includes('potentiostatic intermittent titration') ||
    cleanHead.includes('multi-potential steps')
  );
}

export function hasGenuineEisTextHeader(fileName: string, headerBytes: Uint8Array): boolean {
  if (!/\.(?:txt|csv|tsv)$/i.test(fileName)) return true;
  const rawHead = decodeHeaderPreview(headerBytes.subarray(0, Math.min(headerBytes.length, 65536))).toLowerCase();
  const cleanHead = stripCommentNoteLines(rawHead);
  return (
    cleanHead.includes('freq/hz') ||
    cleanHead.includes('frequency') ||
    cleanHead.includes('|z|') ||
    cleanHead.includes("z'") ||
    cleanHead.includes('z"') ||
    cleanHead.includes('re(z)') ||
    cleanHead.includes('im(z)') ||
    cleanHead.includes('z_real') ||
    cleanHead.includes('zreal') ||
    cleanHead.includes('a.c. impedance') ||
    cleanHead.includes('nyquist') ||
    cleanHead.includes('potentio electrochemical impedance') ||
    cleanHead.includes('galvano electrochemical impedance')
  );
}

export function isUnrecognizedHeaderless2Or3ColTabular(
  fileName: string,
  headerBytes: Uint8Array,
): boolean {
  if (!/\.(?:txt|csv|tsv)$/i.test(fileName)) return false;
  if (hasGenuineEisTextHeader(fileName, headerBytes)) return false;
  const preview = decodeHeaderPreview(
    headerBytes.subarray(0, Math.min(headerBytes.length, 16384)),
  ).replace(/^\uFEFF/, '');
  const lines = preview
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
    .slice(0, 12);
  if (lines.length === 0) return false;
  const splitLine = (line: string): string[] => {
    if (line.includes('\t')) return line.split('\t').map((s) => s.trim()).filter(Boolean);
    if (line.includes(',')) return line.split(',').map((s) => s.trim()).filter(Boolean);
    if (line.includes(';')) return line.split(';').map((s) => s.trim()).filter(Boolean);
    return line.split(/\s+/).filter(Boolean);
  };
  const rows = lines.map(splitLine);
  const numericRows = rows.filter(
    (r) => r.length >= 2 && r.every((cell) => Number.isFinite(Number(cell))),
  );
  if (numericRows.length === 0) return false;
  // Pure 2-column tables (e.g. E-I CV or t-I CA) can never be EIS (needs >= 3 cols)
  if (numericRows.every((r) => r.length === 2)) return true;
  // 3-column tables whose first numeric row starts at col[0] <= 0 (e.g. t=0 s or E<=0 V; EIS freq_hz > 0)
  if (numericRows.every((r) => r.length === 3) && Number(numericRows[0][0]) <= 0) {
    return true;
  }
  return false;
}
export function hasExplicitCaHeaderSignature(fileName: string, headerBytes: Uint8Array): boolean {
  if (!/\.(mpt|txt|csv|tsv)$/i.test(fileName.toLowerCase())) return false;
  if (hasCyclerOrPulseStepSignature(fileName, headerBytes)) return false;
  if (hasExplicitPittHeaderSignature(fileName, headerBytes)) return false;
  const rawHead = decodeHeaderPreview(headerBytes.subarray(0, Math.min(headerBytes.length, 4096))).toLowerCase();
  const cleanHead = stripCommentNoteLines(rawHead);
  return (
    cleanHead.includes('chronoamperometry') ||
    cleanHead.includes('amperometric i-t curve')
  );
}

function normalizeKineticsFileKey(pathOrName: string): string {
  return pathOrName.trim().replace(/\\/g, '/').toLowerCase();
}

function fileBasenameKey(pathOrName: string): string {
  return normalizeKineticsFileKey(pathOrName).replace(/^.*\//, '');
}

export interface KineticsImportGate {
  reserveCallOrder(): number;
  claimKinetics(callOrder: number): void;
  releaseOrder(callOrder: number): void;
  nextCallOrder(): number;
  invalidateAll(): void;
  beginParse(callOrder: number): AbortSignal | null;
  canCommit(callOrder: number, signal?: AbortSignal | null): boolean;
  canCommitImmediately(callOrder: number, signal?: AbortSignal | null): boolean;
  waitNextGateChange(signal?: AbortSignal | null): Promise<void>;
  waitForCommitReady(callOrder: number, signal?: AbortSignal | null): Promise<boolean>;
}

export function createKineticsImportGate(): KineticsImportGate {
  let seq = 0;
  let latestIssuedOrder = 0;
  let activeAbort: AbortController | null = null;
  const pendingOrders = new Set<number>();
  const waiters = new Set<() => void>();

  const notifyWaiters = () => {
    for (const w of [...waiters]) w();
  };

  const claimKinetics = (callOrder: number) => {
    if (callOrder > 0) pendingOrders.delete(callOrder);
    if (callOrder > latestIssuedOrder) {
      latestIssuedOrder = callOrder;
      activeAbort?.abort();
      activeAbort = null;
    }
    notifyWaiters();
  };

  const releaseOrder = (callOrder: number) => {
    if (callOrder > 0 && pendingOrders.delete(callOrder)) {
      notifyWaiters();
    }
  };

  const canCommit = (callOrder: number, signal?: AbortSignal | null): boolean => {
    if (signal?.aborted) return false;
    return callOrder >= latestIssuedOrder && !(activeAbort?.signal.aborted ?? false);
  };

  const hasNewerPending = (callOrder: number): boolean => {
    for (const p of pendingOrders) {
      if (p > callOrder) return true;
    }
    return false;
  };

  const canCommitImmediately = (callOrder: number, signal?: AbortSignal | null): boolean =>
    canCommit(callOrder, signal) && !hasNewerPending(callOrder);

  const waitNextGateChange = (signal?: AbortSignal | null): Promise<void> =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const done = () => {
        waiters.delete(done);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      waiters.add(done);
      signal?.addEventListener('abort', done, { once: true });
    });

  return {
    reserveCallOrder() {
      seq += 1;
      pendingOrders.add(seq);
      return seq;
    },
    claimKinetics,
    releaseOrder,
    nextCallOrder() {
      seq += 1;
      claimKinetics(seq);
      return seq;
    },
    invalidateAll() {
      seq += 1;
      latestIssuedOrder = seq;
      pendingOrders.clear();
      activeAbort?.abort();
      activeAbort = null;
      notifyWaiters();
    },
    beginParse(callOrder: number): AbortSignal | null {
      if (callOrder < latestIssuedOrder) {
        releaseOrder(callOrder);
        return null;
      }
      claimKinetics(callOrder);
      activeAbort?.abort();
      const controller = new AbortController();
      activeAbort = controller;
      return controller.signal;
    },
    canCommit,
    canCommitImmediately,
    waitNextGateChange,
    async waitForCommitReady(callOrder: number, signal?: AbortSignal | null): Promise<boolean> {
      while (!canCommitImmediately(callOrder, signal)) {
        if (!canCommit(callOrder, signal)) return false;
        await waitNextGateChange(signal);
      }
      return canCommitImmediately(callOrder, signal);
    },
  };
}

export async function runGatedKineticsParseAndCommit(params: {
  gate: KineticsImportGate;
  kinOrder: number;
  items: ReadonlyArray<{ name: string; bytes: Uint8Array; targetTab: KineticsSubTab }>;
  getActiveSubTab: () => KineticsSubTab;
  isStaleDataImport: () => boolean;
  onCommit: (parsed: Awaited<ReturnType<typeof parseRoutedKineticsItems>>) => void;
}): Promise<boolean> {
  const { gate, kinOrder, items, getActiveSubTab, isStaleDataImport, onCommit } = params;
  if (items.length === 0) return false;
  const kinSignal = gate.beginParse(kinOrder);
  if (!kinSignal) return false;
  const parsedKin = await parseRoutedKineticsItems(items, getActiveSubTab(), kinSignal);
  while (!gate.canCommitImmediately(kinOrder, kinSignal)) {
    if (!gate.canCommit(kinOrder, kinSignal) || isStaleDataImport()) return false;
    await gate.waitNextGateChange(kinSignal);
  }
  if (isStaleDataImport()) return false;
  onCommit(parsedKin);
  return hasImportedKineticsItems(parsedKin);
}

export async function classifyAndStageDroppedFiles(params: {
  files: ReadonlyArray<File & { path?: string; webkitRelativePath?: string }>;
  gate: KineticsImportGate;
  kinOrder: number;
  getActiveModule: () => MainModule;
  getKineticsState: () => KineticsPersistedStateV1;
  isStaleDataImport: () => boolean;
}): Promise<{
  eisCandidates: Array<{ name: string; bytes: Uint8Array }>;
  ccCandidates: Array<{ name: string; bytes: Uint8Array }>;
  pulseCandidates: File[];
  kineticsCandidates: Array<{ name: string; bytes: Uint8Array; targetTab: KineticsSubTab }>;
  projectCandidate: File | null;
  unsupported: string[];
}> {
  const { files, gate, kinOrder, getActiveModule, getKineticsState, isStaleDataImport } = params;
  const eisCandidates: Array<{ name: string; bytes: Uint8Array }> = [];
  const ccCandidates: Array<{ name: string; bytes: Uint8Array }> = [];
  const pulseCandidates: File[] = [];
  const kineticsCandidates: Array<{ name: string; bytes: Uint8Array; targetTab: KineticsSubTab }> = [];
  let projectCandidate: File | null = null;
  const unsupported: string[] = [];
  const bareSeen = new Map<string, number>();

  for (const f of files) {
    if (isStaleDataImport()) break;
    let buf: Uint8Array;
    try {
      buf = new Uint8Array(await f.arrayBuffer());
    } catch (err) {
      if (isStaleDataImport()) break;
      unsupported.push(`${f.name} (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }
    if (isStaleDataImport()) break;

    const domain = classifyFileHeader(f.name, buf.subarray(0, 65536));
    if (domain === 'eis') {
      if (!hasGenuineEisTextHeader(f.name, buf)) {
        const kinTab = shouldInterceptDropForKinetics(f.name, buf, getActiveModule());
        if (kinTab) {
          gate.claimKinetics(kinOrder);
          kineticsCandidates.push({
            name: resolveDroppedFileImportName(f, bareSeen, buf, getKineticsState()),
            bytes: buf,
            targetTab: kinTab,
          });
          continue;
        }
        if (isUnrecognizedHeaderless2Or3ColTabular(f.name, buf)) {
          unsupported.push(f.name);
          continue;
        }
      }
      eisCandidates.push({ name: f.name, bytes: buf });
    } else if (domain === 'cc') {
      ccCandidates.push({ name: f.name, bytes: buf });
    } else if (domain === 'project') {
      projectCandidate = f;
    } else {
      const kinTab = shouldInterceptDropForKinetics(f.name, buf, getActiveModule());
      if (kinTab) {
        gate.claimKinetics(kinOrder);
        kineticsCandidates.push({
          name: resolveDroppedFileImportName(f, bareSeen, buf, getKineticsState()),
          bytes: buf,
          targetTab: kinTab,
        });
      } else if (domain === 'pulse') {
        pulseCandidates.push(f);
      } else {
        unsupported.push(f.name);
      }
    }
  }
  return { eisCandidates, ccCandidates, pulseCandidates, kineticsCandidates, projectCandidate, unsupported };
}

export function mayBatchTouchKinetics(names: readonly string[]): boolean {
  return names.some(
    (n) =>
      !/\.(?:ecproject|pulselab|ecmaster|gittdcr)$/i.test(n) &&
      /\.(?:ndax|cex|mpt|csv|tsv|txt|xlsx)$/i.test(n),
  );
}

export function resolveDroppedFileImportName(
  file: File,
  bareNameSeenCount: Map<string, number>,
  bytes?: Uint8Array,
  existingState?: KineticsPersistedStateV1,
): string {
  const withMeta = file as File & { path?: string; webkitRelativePath?: string };
  const explicitPath = (withMeta.path || withMeta.webkitRelativePath || '').trim();
  if (explicitPath) return explicitPath;
  if (bytes) {
    const assigned = new Set<string>();
    for (const [k, cnt] of bareNameSeenCount.entries()) {
      if (cnt > 0) assigned.add(k);
    }
    const existingItems = existingState
      ? [
          ...existingState.cyclingDatasets,
          ...existingState.cvCurves,
          ...existingState.caDatasets,
          ...existingState.pittDatasets,
        ]
      : [];
    const resolved = resolveKineticsImportFileKey(withMeta, bytes, existingItems, assigned);
    bareNameSeenCount.set(resolved.toLowerCase(), 1);
    return resolved;
  }
  const key = file.name.trim().toLowerCase();
  const nextCnt = (bareNameSeenCount.get(key) ?? 0) + 1;
  bareNameSeenCount.set(key, nextCnt);
  return nextCnt > 1 ? `batch-${nextCnt}/${file.name}` : file.name;
}

function datasetIdentityKey(ds: { fileName: string; sourcePath?: string }): string {
  return normalizeKineticsFileKey(ds.sourcePath && ds.sourcePath.trim() ? ds.sourcePath : ds.fileName);
}

export function shouldInterceptDropForKinetics(
  fileName: string,
  headerBytes: Uint8Array,
  activeModule: MainModule,
): KineticsSubTab | null {
  if (hasExplicitCvHeaderSignature(fileName, headerBytes)) return 'cv';
  if (hasExplicitPittHeaderSignature(fileName, headerBytes)) return 'pitt';
  if (hasExplicitCaHeaderSignature(fileName, headerBytes)) return 'transference';
  if (activeModule !== 'kinetics') return null;
  if (/\.(ndax|cex|mpt|csv|tsv|txt|xlsx)$/i.test(fileName)) {
    return 'cycling';
  }
  return null;
}

function resolveEffectiveKineticsSubTab(
  item: { name: string; bytes: Uint8Array; targetTab: KineticsSubTab },
  preferredSubTab: KineticsSubTab,
): KineticsSubTab {
  if (hasGalvanostaticOrCapacitySignature(item.name, item.bytes)) return 'cycling';
  if (item.targetTab === 'cv' || item.targetTab === 'pitt' || item.targetTab === 'transference') {
    return item.targetTab;
  }
  const isTextData = /\.(mpt|txt|csv|tsv)$/i.test(item.name);
  if (!isTextData) return 'cycling';
  if (preferredSubTab === 'pitt') return 'pitt';
  if (hasCyclerOrPulseStepSignature(item.name, item.bytes)) return 'cycling';
  if (preferredSubTab === 'cv') return 'cv';
  if (preferredSubTab === 'transference') return 'transference';
  return 'cycling';
}

export async function parseRoutedKineticsItems(
  items: ReadonlyArray<{ name: string; bytes: Uint8Array; targetTab: KineticsSubTab }>,
  preferredSubTab: KineticsSubTab,
  signal?: AbortSignal,
): Promise<{
  cyclingDatasets: CyclingDataset[];
  cvCurves: CvParsedCurve[];
  caDatasets: CaTransientDataset[];
  pittDatasets: PittDataset[];
  errors: string[];
}> {
  const cyclingDatasets: CyclingDataset[] = [];
  const cvCurves: CvParsedCurve[] = [];
  const caDatasets: CaTransientDataset[] = [];
  const pittDatasets: PittDataset[] = [];
  const errors: string[] = [];

  for (const item of items) {
    if (signal?.aborted) break;
    const effectiveTab = resolveEffectiveKineticsSubTab(item, preferredSubTab);
    try {
      if (effectiveTab === 'cv') {
        const { parseCvFileBytes } = await import('../adapters/cv/parseCvDataset');
        if (signal?.aborted) break;
        cvCurves.push(...parseCvFileBytes(item.name, item.bytes));
      } else if (effectiveTab === 'transference') {
        const { parseCaTransientBytes } = await import('../adapters/potentiostatic/parseCaTransient');
        if (signal?.aborted) break;
        caDatasets.push(
          parseCaTransientBytes(item.bytes, {
            fileName: item.name.replace(/^.*[\\/]/, ''),
            sourcePath: item.name,
            signal,
          }),
        );
      } else if (effectiveTab === 'pitt') {
        const { parsePittDataset } = await import('../adapters/potentiostatic/parsePittDataset');
        if (signal?.aborted) break;
        pittDatasets.push(parsePittDataset(item.name, item.bytes));
      } else {
        const { parseAndAnalyzeCyclingBytes } = await import('../app/cyclingWorker');
        if (signal?.aborted) break;
        const { dataset } = await parseAndAnalyzeCyclingBytes({
          fileName: item.name,
          bytes: item.bytes,
          signal,
        });
        if (signal?.aborted) break;
        cyclingDatasets.push(dataset);
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) break;
      const shortName = item.name.replace(/^.*[\\/]/, '');
      errors.push(`${shortName} (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  return { cyclingDatasets, cvCurves, caDatasets, pittDatasets, errors };
}

function isLegacySingleNameMatch(
  oldPath: string | undefined,
  oldName: string,
  oldSig: string,
  _newPath: string | undefined,
  newName: string,
  newSig: string,
): boolean {
  if (oldSig !== newSig) return false;
  if (oldPath) return false;
  return fileBasenameKey(oldName) === fileBasenameKey(newName);
}

function isUnambiguousLegacyMatch<
  A extends { fileName: string; sourcePath?: string; contentSignature: string; ambiguousLegacy?: boolean },
  B extends { fileName: string; sourcePath?: string; contentSignature: string },
>(
  oldItem: A,
  newItem: B,
  allPrev: readonly A[],
  allIncoming: readonly B[],
): boolean {
  if (oldItem.ambiguousLegacy) return false;
  if (!isLegacySingleNameMatch(
    oldItem.sourcePath,
    oldItem.fileName,
    oldItem.contentSignature,
    newItem.sourcePath,
    newItem.fileName,
    newItem.contentSignature,
  )) {
    return false;
  }
  const baseKey = fileBasenameKey(newItem.fileName);
  const prevMatches = allPrev.filter(
    (p) => !p.sourcePath && p.contentSignature === newItem.contentSignature && fileBasenameKey(p.fileName) === baseKey,
  );
  if (prevMatches.length !== 1) return false;
  const distinctPathedKeys = new Set<string>();
  for (const item of [...allPrev, ...allIncoming]) {
    if (item.contentSignature !== newItem.contentSignature || fileBasenameKey(item.fileName) !== baseKey) {
      continue;
    }
    const sp = (item.sourcePath ?? '').trim().replace(/\\/g, '/');
    if (sp.includes('/')) distinctPathedKeys.add(sp.toLowerCase());
  }
  if (distinctPathedKeys.size > 1) return false;
  const incomingMatches = allIncoming.filter(
    (inc) => inc.contentSignature === newItem.contentSignature && fileBasenameKey(inc.fileName) === baseKey,
  );
  return incomingMatches.length === 1;
}

function hasAmbiguousPathedPeers<
  A extends { fileName: string; sourcePath?: string; contentSignature: string },
  B extends { fileName: string; sourcePath?: string; contentSignature: string },
>(target: A, allPrev: readonly A[], allIncoming: readonly B[]): boolean {
  if (target.sourcePath) return false;
  const baseKey = fileBasenameKey(target.fileName);
  const pathedKeys = new Set<string>();
  for (const item of [...allPrev, ...allIncoming]) {
    if (item.contentSignature !== target.contentSignature || fileBasenameKey(item.fileName) !== baseKey) {
      continue;
    }
    const sp = (item.sourcePath ?? '').trim().replace(/\\/g, '/');
    if (sp.includes('/')) pathedKeys.add(sp.toLowerCase());
  }
  return pathedKeys.size > 1;
}

function mergeKeyedDatasets<
  T extends { datasetId: string; fileName: string; sourcePath?: string; contentSignature: string },
  S extends { datasetId: string; contentSignature: string },
>(
  prevList: readonly T[],
  prevSettings: Readonly<Record<string, S>>,
  incoming: readonly T[],
  prevSelectedId: string | null,
  makeDefault: (ds: T) => S,
): { datasets: T[]; settings: Record<string, S>; selectedId: string | null } {
  if (incoming.length === 0) {
    return {
      datasets: [...prevList],
      settings: { ...prevSettings },
      selectedId: prevSelectedId ?? prevList[0]?.datasetId ?? null,
    };
  }
  const replacedKeys = new Set(incoming.map(datasetIdentityKey));
  const nextList = prevList
    .filter((ds) => {
      if (replacedKeys.has(datasetIdentityKey(ds))) return false;
      // Retire an un-pathed legacy dataset ONLY on unambiguous 1-to-1 replacement
      return !incoming.some(
        (inc) =>
          Boolean(inc.sourcePath && inc.sourcePath.replace(/\\/g, '/').includes('/')) &&
          isUnambiguousLegacyMatch(ds, inc, prevList, incoming),
      );
    })
    .map((ds) =>
      hasAmbiguousPathedPeers(ds, prevList, incoming)
        ? ({ ...ds, ambiguousLegacy: true } as T)
        : ds,
    );

  const nextSettings: Record<string, S> = { ...prevSettings };
  let nextSelected = prevSelectedId;

  for (const ds of incoming) {
    const existingIdx = nextList.findIndex((x) => x.datasetId === ds.datasetId);
    if (existingIdx >= 0) nextList[existingIdx] = ds;
    else nextList.push(ds);

    const directPrior = prevSettings[ds.datasetId];
    let migratedPrior =
      directPrior && directPrior.contentSignature === ds.contentSignature ? directPrior : undefined;
    if (!migratedPrior) {
      const legacyOld = prevList.find(
        (oldDs) =>
          oldDs.datasetId !== ds.datasetId &&
          isUnambiguousLegacyMatch(oldDs, ds, prevList, incoming),
      );
      if (legacyOld) {
        const cand = prevSettings[legacyOld.datasetId];
        if (cand && cand.contentSignature === ds.contentSignature) {
          migratedPrior = cand;
        }
      }
    }
    nextSettings[ds.datasetId] = migratedPrior
      ? { ...migratedPrior, datasetId: ds.datasetId }
      : makeDefault(ds);
    nextSelected = ds.datasetId;
  }

  const activeIds = new Set(nextList.map((d) => d.datasetId));
  for (const id of Object.keys(nextSettings)) {
    if (!activeIds.has(id)) delete nextSettings[id];
  }

  return {
    datasets: nextList,
    settings: nextSettings,
    selectedId: nextSelected && activeIds.has(nextSelected) ? nextSelected : nextList[0]?.datasetId ?? null,
  };
}

export interface ImportedKineticsBatch {
  cyclingDatasets: CyclingDataset[];
  cvCurves: CvParsedCurve[];
  caDatasets?: CaTransientDataset[];
  pittDatasets?: PittDataset[];
}

export function hasImportedKineticsItems(imported: ImportedKineticsBatch): boolean {
  return (
    imported.cyclingDatasets.length > 0 ||
    imported.cvCurves.length > 0 ||
    (imported.caDatasets?.length ?? 0) > 0 ||
    (imported.pittDatasets?.length ?? 0) > 0
  );
}

export function formatKineticsImportSummary(imported: ImportedKineticsBatch): string[] {
  const parts: string[] = [];
  if (imported.cyclingDatasets.length > 0) parts.push(`循环/倍率数据 ${imported.cyclingDatasets.length} 组`);
  if (imported.cvCurves.length > 0) parts.push(`CV 伏安曲线 ${imported.cvCurves.length} 条`);
  if ((imported.caDatasets?.length ?? 0) > 0) parts.push(`恒压极化迁移数 ${imported.caDatasets!.length} 组`);
  if ((imported.pittDatasets?.length ?? 0) > 0) parts.push(`PITT 阶跃滴定 ${imported.pittDatasets!.length} 组`);
  return parts;
}

export function mergeImportedKineticsState(
  prev: KineticsPersistedStateV1,
  imported: ImportedKineticsBatch,
): KineticsPersistedStateV1 {
  const cycMerged = mergeKeyedDatasets(
    prev.cyclingDatasets,
    prev.cyclingSettingsById,
    imported.cyclingDatasets,
    prev.selectedCyclingId,
    createDefaultCyclingDatasetSettings,
  );
  const caMerged = mergeKeyedDatasets(
    prev.caDatasets,
    prev.caSettingsById,
    imported.caDatasets ?? [],
    prev.selectedCaId,
    createDefaultCaStateSettings,
  );
  const pittMerged = mergeKeyedDatasets(
    prev.pittDatasets,
    prev.pittSettingsById,
    imported.pittDatasets ?? [],
    prev.selectedPittId,
    createDefaultPittStateSettings,
  );

  const replacedCvKeys = new Set(imported.cvCurves.map(datasetIdentityKey));
  const nextCv = prev.cvCurves
    .filter((c) => {
      if (replacedCvKeys.has(datasetIdentityKey(c))) return false;
      return !imported.cvCurves.some(
        (inc) =>
          Boolean(inc.sourcePath && inc.sourcePath.replace(/\\/g, '/').includes('/')) &&
          isUnambiguousLegacyMatch(c, inc, prev.cvCurves, imported.cvCurves),
      );
    })
    .map((c) =>
      hasAmbiguousPathedPeers(c, prev.cvCurves, imported.cvCurves)
        ? ({ ...c, ambiguousLegacy: true } as CvParsedCurve)
        : c,
    );

  const migratedRawOverrides = { ...prev.cvScanRateOverrides };
  for (const curve of imported.cvCurves) {
    const existingIdx = nextCv.findIndex((x) => x.curveId === curve.curveId);
    if (existingIdx >= 0) nextCv[existingIdx] = curve;
    else nextCv.push(curve);

    const directOv = migratedRawOverrides[curve.curveId];
    if (!directOv || directOv.contentSignature !== curve.contentSignature) {
      const legacyOldCurve = prev.cvCurves.find(
        (oldC) =>
          oldC.curveId !== curve.curveId &&
          isUnambiguousLegacyMatch(oldC, curve, prev.cvCurves, imported.cvCurves),
      );
      if (legacyOldCurve) {
        const legacyOv = prev.cvScanRateOverrides[legacyOldCurve.curveId];
        if (legacyOv && legacyOv.contentSignature === curve.contentSignature) {
          migratedRawOverrides[curve.curveId] = {
            ...legacyOv,
            contentSignature: curve.contentSignature,
          };
        }
      }
    }
  }
  const nextCvOverrides = pruneCvScanRateOverrides(migratedRawOverrides, nextCv);

  const nonEmptyTabs: KineticsSubTab[] = [];
  if (imported.cyclingDatasets.length > 0) nonEmptyTabs.push('cycling');
  if (imported.cvCurves.length > 0) nonEmptyTabs.push('cv');
  if ((imported.caDatasets?.length ?? 0) > 0) nonEmptyTabs.push('transference');
  if ((imported.pittDatasets?.length ?? 0) > 0) nonEmptyTabs.push('pitt');

  const activeSubTab: KineticsSubTab =
    nonEmptyTabs.length === 1
      ? nonEmptyTabs[0]
      : nonEmptyTabs.includes(prev.activeSubTab) || nonEmptyTabs.length === 0
        ? prev.activeSubTab
        : nonEmptyTabs[0];

  return {
    ...prev,
    activeSubTab,
    cyclingDatasets: cycMerged.datasets,
    cyclingSettingsById: cycMerged.settings,
    selectedCyclingId: cycMerged.selectedId,
    cvCurves: nextCv,
    cvScanRateOverrides: nextCvOverrides,
    caDatasets: caMerged.datasets,
    caSettingsById: caMerged.settings,
    selectedCaId: caMerged.selectedId,
    pittDatasets: pittMerged.datasets,
    pittSettingsById: pittMerged.settings,
    selectedPittId: pittMerged.selectedId,
  };
}
