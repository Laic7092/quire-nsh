import { Storage } from "nsh";
import { QuireContent } from "quire-content";
import { bookDir, bookStorage } from "./bookStorage";
import {
  loadCover,
  readCoverBytes,
  saveCachedCover,
} from "./store";
import {
  type BookMeta,
  type BookText,
  type ReaderSettings,
  type ReadingProgress,
} from "./types";
import {
  davBlobPath,
  davCoverPath,
  davPut,
  davPutText,
  davReadBytes,
  davReadText,
  davRemove,
  NUTSTORE_SERVER,
  type DavConfig,
} from "./webdav";
import { sha256Hex } from "./hash";
import { normalizeSettings } from "./settings";
import { parseBookMeta, parseReadingProgress } from "./bookModel";
import {
  parseAnnotations,
  parseAnnotationRemovals,
  type BookAnnotation,
} from "./annotations";
import type { SourceEntry } from "./legado/types";
import { parseSourceEntries, parseSourceRemovals } from "./legado/sources";
import {
  emptyStats,
  mergeReadingStats,
  parseReadingStats,
  type ReadingStats,
} from "./stats";

export { sha256Hex } from "./hash";

const SYNC_KEY = "quire.sync";

export type SyncConfig = DavConfig;

export interface SyncStore {
  config: SyncConfig;
  auto: boolean;
  removed: Record<string, number>;
  settingsUpdatedAt: number;
  lastSync: number;
  lastMessage: string;
}

export const DEFAULT_SYNC_CONFIG: SyncConfig = {
  server: NUTSTORE_SERVER,
  account: "",
  password: "",
  folder: "quire-nsh",
};

export function defaultSyncStore(): SyncStore {
  return {
    config: { ...DEFAULT_SYNC_CONFIG },
    auto: false,
    removed: {},
    settingsUpdatedAt: 0,
    lastSync: 0,
    lastMessage: "",
  };
}

export function syncConfigured(config: SyncConfig): boolean {
  return config.account.trim().length > 0 && config.password.length > 0;
}

export async function loadSyncStore(): Promise<SyncStore> {
  const raw = await Storage.getItem(SYNC_KEY);
  const base = defaultSyncStore();
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<SyncStore> | null;
    if (!parsed || typeof parsed !== "object") return base;
    const config = parsed.config as Partial<SyncConfig> | undefined;
    return {
      config: {
        server: typeof config?.server === "string" ? config.server : base.config.server,
        account: typeof config?.account === "string" ? config.account : "",
        password: typeof config?.password === "string" ? config.password : "",
        folder: typeof config?.folder === "string" ? config.folder : base.config.folder,
      },
      auto: parsed.auto === true,
      removed: normalizeRemoved(parsed.removed),
      settingsUpdatedAt: numberOr(parsed.settingsUpdatedAt, 0),
      lastSync: numberOr(parsed.lastSync, 0),
      lastMessage: typeof parsed.lastMessage === "string" ? parsed.lastMessage : "",
    };
  } catch {
    return base;
  }
}

export async function saveSyncStore(store: SyncStore): Promise<void> {
  await Storage.setItem(SYNC_KEY, JSON.stringify(store));
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeRemoved(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!value || typeof value !== "object") return out;
  for (const [id, at] of Object.entries(value as Record<string, unknown>)) {
    if (typeof id === "string" && typeof at === "number" && Number.isFinite(at)) out[id] = at;
  }
  return out;
}

export interface SyncProgressEntry extends ReadingProgress {
  id: string;
}

export interface SyncCatalog {
  version: number;
  updated: number;
  shelf: BookMeta[];
  progress: SyncProgressEntry[];
  removed: Record<string, number>;
  settings: ReaderSettings;
  settingsUpdatedAt: number;
  annotations: Record<string, BookAnnotation[]>;
  annotationRemoved: Record<string, Record<string, number>>;
  sources: SourceEntry[];
  rssSources: SourceEntry[];
  sourcesRemoved: Record<string, number>;
  rssSourcesRemoved: Record<string, number>;
  stats: ReadingStats;
}

export interface SyncProblem {
  book: string;
  step: string;
  reason: string;
}

export interface SyncReport {
  uploaded: number;
  downloaded: number;
  deleted: number;
  added: number;
  places: number;
  data: number;
  problems: SyncProblem[];
  stopped: boolean;
}

export function syncReportText(report: SyncReport): string {
  if (
    report.uploaded === 0 &&
    report.downloaded === 0 &&
    report.deleted === 0 &&
    report.added === 0 &&
    report.places === 0 &&
    report.data === 0 &&
    report.problems.length === 0 &&
    !report.stopped
  ) {
    return "已同步 · 没有要改的";
  }
  const parts: string[] = [];
  if (report.added > 0) parts.push(`新增 ${report.added} 本`);
  if (report.downloaded > 0) parts.push(`下载 ${report.downloaded} 个文件`);
  if (report.uploaded > 0) parts.push(`上传 ${report.uploaded} 个文件`);
  if (report.deleted > 0) parts.push(`删除 ${report.deleted} 个文件`);
  if (report.places > 0) parts.push(`更新 ${report.places} 处进度`);
  if (report.data > 0) parts.push(`更新 ${report.data} 项数据`);
  if (report.problems.length > 0) parts.push(`${report.problems.length} 项没有完成`);
  const head = report.stopped ? "已停止（做完了这些）" : "已同步";
  return head + " · " + parts.join(" · ");
}

export function syncErrorMessage(error: unknown): string {
  const info = error as { code?: string; message?: string } | null;
  if (info?.code === "ERR_ACCESS_DENIED") return "没有网络访问权限，检查应用权限";
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : info?.message || "同步失败，请再试一次";
  if (/is not granted/i.test(message)) {
    return "网络权限被拒绝：检查 nsh.json 的 capabilities.network";
  }
  if (/Network request failed/i.test(message)) {
    const cause = message.replace(/^Network request failed:?\s*/i, "").trim();
    if (/timeout|timed out/i.test(cause)) return "连接超时，检查网络或服务器地址";
    if (cause && !/^(TypeError|fetch failed)$/i.test(cause)) {
      return clip(`连不上服务器：${cause}`, 160);
    }
    return "连不上服务器，检查网络、服务器地址和账号设置";
  }
  return message;
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + "…" : text;
}

export function hasCloudCopy(book: BookMeta): boolean {
  return book.cloud === true || (book.cloud === undefined && !!book.hash);
}

function parseProgressEntry(value: unknown): SyncProgressEntry | null {
  const progress = parseReadingProgress(value);
  if (!progress) return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" ? { id, ...progress } : null;
}

export function parseCatalog(text: string | null): SyncCatalog | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<SyncCatalog> | null;
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.shelf)) return null;
    const shelf = raw.shelf.map(parseBookMeta).filter((book): book is BookMeta => book !== null);
    const progress = Array.isArray(raw.progress)
      ? raw.progress.map(parseProgressEntry).filter((entry): entry is SyncProgressEntry => entry !== null)
      : [];
    const annotations: Record<string, BookAnnotation[]> = {};
    if (raw.annotations && typeof raw.annotations === "object" && !Array.isArray(raw.annotations)) {
      for (const [bookId, list] of Object.entries(raw.annotations as Record<string, unknown>)) {
        const parsed = parseAnnotations(list);
        if (parsed.length > 0) annotations[bookId] = parsed;
      }
    }
    return {
      version: numberOr(raw.version, 1),
      updated: numberOr(raw.updated, 0),
      shelf,
      progress,
      removed: normalizeRemoved(raw.removed),
      settings: normalizeSettings(raw.settings),
      settingsUpdatedAt: numberOr(raw.settingsUpdatedAt, 0),
      annotations,
      annotationRemoved: parseAnnotationRemovals(raw.annotationRemoved),
      sources: parseSourceEntries(raw.sources),
      rssSources: parseSourceEntries(raw.rssSources),
      sourcesRemoved: parseSourceRemovals(raw.sourcesRemoved),
      rssSourcesRemoved: parseSourceRemovals(raw.rssSourcesRemoved),
      stats: raw.stats ? parseReadingStats(raw.stats) : emptyStats(),
    };
  } catch {
    return null;
  }
}

export interface MergeResult {
  books: BookMeta[];
  progress: Record<string, ReadingProgress>;
  removed: Record<string, number>;
  settings: ReaderSettings;
  settingsUpdatedAt: number;
  annotations: Record<string, BookAnnotation[]>;
  annotationRemoved: Record<string, Record<string, number>>;
  sources: SourceEntry[];
  rssSources: SourceEntry[];
  sourcesRemoved: Record<string, number>;
  rssSourcesRemoved: Record<string, number>;
  stats: ReadingStats;
  added: number;
  places: number;
  data: number;
}

function sourceSignature(source: SourceEntry): string {
  return JSON.stringify([
    source.name,
    source.url,
    source.group,
    source.enabled,
    source.json,
    source.meta ?? null,
    source.addedAt ?? 0,
    source.updatedAt ?? 0,
  ]);
}

function sourceListSignature(entries: SourceEntry[], removed: Record<string, number>): string {
  const rows = [...entries].sort((a, b) => a.id.localeCompare(b.id)).map(sourceSignature);
  const gone = Object.entries(removed).sort((a, b) => a[0].localeCompare(b[0]));
  return JSON.stringify([rows, gone]);
}

function mergeSources(
  localEntries: SourceEntry[],
  localRemoved: Record<string, number>,
  remoteEntries: SourceEntry[],
  remoteRemoved: Record<string, number>,
): { entries: SourceEntry[]; removed: Record<string, number>; changed: boolean } {
  const removed: Record<string, number> = { ...localRemoved };
  for (const [id, at] of Object.entries(remoteRemoved)) {
    removed[id] = Math.max(removed[id] ?? 0, at);
  }
  const byId = new Map<string, SourceEntry>();
  for (const source of localEntries) byId.set(source.id, { ...source });
  for (const source of remoteEntries) {
    const current = byId.get(source.id);
    if (!current) {
      byId.set(source.id, { ...source });
    } else if ((source.updatedAt ?? 0) > (current.updatedAt ?? 0)) {
      byId.set(source.id, { ...source });
    }
  }
  const entries: SourceEntry[] = [];
  for (const source of byId.values()) {
    const at = removed[source.id];
    const updatedAt = source.updatedAt ?? source.addedAt ?? 0;
    if (at !== undefined) {
      if (at >= updatedAt) continue;
      delete removed[source.id];
    }
    entries.push(source);
  }
  const changed =
    sourceListSignature(entries, removed) !== sourceListSignature(localEntries, localRemoved);
  return { entries, removed, changed };
}

function annotationSignature(item: BookAnnotation): string {
  return JSON.stringify([
    item.kind,
    item.chapter,
    item.fraction,
    item.start ?? null,
    item.blockId ?? null,
    item.blockOffset ?? null,
    item.endBlockId ?? null,
    item.endBlockOffset ?? null,
    item.text,
    item.note ?? null,
    item.createdAt ?? 0,
    item.updatedAt ?? item.createdAt ?? 0,
  ]);
}

function annotationMapSignature(
  active: Record<string, BookAnnotation[]>,
  removed: Record<string, Record<string, number>>,
  shelfIds: Set<string>,
): string {
  const books = new Set<string>([...Object.keys(active), ...Object.keys(removed)]);
  const rows: unknown[] = [];
  for (const bookId of [...books].sort()) {
    if (!shelfIds.has(bookId)) continue;
    const list = [...(active[bookId] ?? [])]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(annotationSignature);
    const gone = Object.entries(removed[bookId] ?? {}).sort((a, b) => a[0].localeCompare(b[0]));
    if (list.length > 0 || gone.length > 0) rows.push([bookId, list, gone]);
  }
  return JSON.stringify(rows);
}

function mergeAnnotations(
  local: Record<string, BookAnnotation[]>,
  localRemoved: Record<string, Record<string, number>>,
  remote: Record<string, BookAnnotation[]>,
  remoteRemoved: Record<string, Record<string, number>>,
  shelfIds: Set<string>,
): {
  active: Record<string, BookAnnotation[]>;
  removed: Record<string, Record<string, number>>;
  changed: boolean;
} {
  const removed: Record<string, Record<string, number>> = {};
  for (const [bookId, row] of Object.entries(localRemoved)) {
    if (!shelfIds.has(bookId)) continue;
    removed[bookId] = { ...row };
  }
  for (const [bookId, row] of Object.entries(remoteRemoved)) {
    if (!shelfIds.has(bookId)) continue;
    const target = { ...(removed[bookId] ?? {}) };
    for (const [id, at] of Object.entries(row)) {
      target[id] = Math.max(target[id] ?? 0, at);
    }
    removed[bookId] = target;
  }
  const books = new Set<string>([
    ...Object.keys(local),
    ...Object.keys(remote),
    ...Object.keys(removed),
  ]);
  const active: Record<string, BookAnnotation[]> = {};
  for (const bookId of books) {
    if (!shelfIds.has(bookId)) continue;
    const records = new Map<string, BookAnnotation>();
    for (const item of local[bookId] ?? []) records.set(item.id, item);
    for (const item of remote[bookId] ?? []) {
      const current = records.get(item.id);
      const nextAt = item.updatedAt ?? item.createdAt ?? 0;
      const currentAt = current ? (current.updatedAt ?? current.createdAt ?? 0) : -1;
      if (!current || nextAt > currentAt) records.set(item.id, item);
    }
    const tombstones = { ...(removed[bookId] ?? {}) };
    const list: BookAnnotation[] = [];
    for (const item of records.values()) {
      const updatedAt = item.updatedAt ?? item.createdAt ?? 0;
      const at = tombstones[item.id];
      if (at !== undefined) {
        if (at >= updatedAt) continue;
        delete tombstones[item.id];
      }
      list.push(item);
    }
    if (list.length > 0) active[bookId] = list;
    if (Object.keys(tombstones).length > 0) removed[bookId] = tombstones;
    else delete removed[bookId];
  }
  const changed =
    annotationMapSignature(active, removed, shelfIds) !==
    annotationMapSignature(local, localRemoved, shelfIds);
  return { active, removed, changed };
}

export function mergeCatalogs(local: SyncCatalog, remote: SyncCatalog | null): MergeResult {
  const removed: Record<string, number> = { ...local.removed };
  if (remote) {
    for (const [id, at] of Object.entries(remote.removed)) {
      removed[id] = Math.max(removed[id] ?? 0, at);
    }
  }
  const kept = (book: BookMeta): boolean => {
    const at = removed[book.id];
    return at === undefined || book.addedAt > at;
  };

  const books: BookMeta[] = [];
  const byId = new Map<string, BookMeta>();
  for (const book of local.shelf) {
    if (!kept(book)) continue;
    const copy: BookMeta = {
      ...book,
      ...(book.cover ? { cover: { ...book.cover } } : {}),
    };
    byId.set(copy.id, copy);
    books.push(copy);
  }

  let added = 0;
  if (remote) {
    for (const row of remote.shelf) {
      if (!kept(row)) continue;
      const existing = byId.get(row.id);
      if (existing) {
        if (!existing.hash && row.hash) {
          existing.hash = row.hash;
          existing.bytes = row.bytes;
        }
        if (existing.bytes === undefined && row.bytes !== undefined) existing.bytes = row.bytes;
        if (hasCloudCopy(row) && !hasCloudCopy(existing)) existing.cloud = true;
        if (!existing.cover && row.cover) existing.cover = { ...row.cover };
        if (row.online) {
          existing.online = { ...row.online, ...(existing.online ?? {}) };
        }
        if (existing.addedAt === 0 && row.addedAt > 0) existing.addedAt = row.addedAt;
        if (row.addedAt > 0 && row.addedAt < existing.addedAt) existing.addedAt = row.addedAt;
        if (row.openedAt > existing.openedAt) existing.openedAt = row.openedAt;
        continue;
      }
      const copy: BookMeta = {
        ...row,
        local: false,
        cloud: hasCloudCopy(row),
        ...(row.cover ? { cover: { ...row.cover } } : {}),
      };
      byId.set(copy.id, copy);
      books.push(copy);
      added += 1;
    }
  }

  const progress: Record<string, ReadingProgress> = {};
  for (const entry of local.progress) {
    const { id, ...place } = entry;
    progress[id] = place;
  }
  let places = 0;
  if (remote) {
    for (const entry of remote.progress) {
      const current = progress[entry.id];
      if (!current || entry.updatedAt > current.updatedAt) {
        const { id, ...place } = entry;
        if (
          !current ||
          current.chapter !== place.chapter ||
          current.fraction !== place.fraction ||
          current.percent !== place.percent
        ) {
          places += 1;
        }
        progress[entry.id] = place;
      }
    }
  }

  const shelfIds = new Set(books.map((book) => book.id));
  for (const id of Object.keys(progress)) {
    if (!shelfIds.has(id)) delete progress[id];
  }
  for (const book of books) {
    const place = progress[book.id];
    if (place) {
      book.percent = place.percent;
      if (place.updatedAt > book.openedAt) book.openedAt = place.updatedAt;
    }
  }

  for (const book of books) {
    const at = removed[book.id];
    if (at !== undefined && book.addedAt > at) delete removed[book.id];
  }

  let settings = local.settings;
  let settingsUpdatedAt = local.settingsUpdatedAt;
  if (remote && remote.settingsUpdatedAt > local.settingsUpdatedAt) {
    settings = remote.settings;
    settingsUpdatedAt = remote.settingsUpdatedAt;
  }

  const mergedAnnotations = mergeAnnotations(
    local.annotations,
    local.annotationRemoved,
    remote?.annotations ?? {},
    remote?.annotationRemoved ?? {},
    shelfIds,
  );
  const mergedSources = mergeSources(
    local.sources,
    local.sourcesRemoved,
    remote?.sources ?? [],
    remote?.sourcesRemoved ?? {},
  );
  const mergedRss = mergeSources(
    local.rssSources,
    local.rssSourcesRemoved,
    remote?.rssSources ?? [],
    remote?.rssSourcesRemoved ?? {},
  );
  const stats = mergeReadingStats(local.stats, remote?.stats ?? null);
  const statsChanged = JSON.stringify(stats) !== JSON.stringify(local.stats);
  const data =
    (mergedAnnotations.changed ? 1 : 0) +
    (mergedSources.changed ? 1 : 0) +
    (mergedRss.changed ? 1 : 0) +
    (statsChanged ? 1 : 0);
  return {
    books,
    progress,
    removed,
    settings,
    settingsUpdatedAt,
    annotations: mergedAnnotations.active,
    annotationRemoved: mergedAnnotations.removed,
    sources: mergedSources.entries,
    rssSources: mergedRss.entries,
    sourcesRemoved: mergedSources.removed,
    rssSourcesRemoved: mergedRss.removed,
    stats,
    added,
    places,
    data,
  };
}

function catalogOf(input: SyncInput): SyncCatalog {
  return {
    version: 1,
    updated: 0,
    shelf: input.books,
    progress: Object.entries(input.progress).map(([id, place]) => ({ id, ...place })),
    removed: input.removed,
    settings: input.settings,
    settingsUpdatedAt: input.settingsUpdatedAt,
    annotations: input.annotations,
    annotationRemoved: input.annotationRemoved,
    sources: input.sources,
    rssSources: input.rssSources,
    sourcesRemoved: input.sourcesRemoved,
    rssSourcesRemoved: input.rssSourcesRemoved,
    stats: input.stats,
  };
}

function cleanBook(book: BookMeta): BookMeta {
  return {
    id: book.id,
    title: book.title,
    author: book.author,
    format: book.format,
    chapters: book.chapters,
    addedAt: book.addedAt,
    openedAt: book.openedAt,
    percent: book.percent,
    ...(book.cover ? { cover: { key: book.cover.key, mime: book.cover.mime } } : {}),
    ...(hasCloudCopy(book) && book.hash ? { hash: book.hash, cloud: true } : {}),
    ...(book.contentHash ? { contentHash: book.contentHash } : {}),
    ...(book.sourceHash ? { sourceHash: book.sourceHash } : {}),
    ...(book.bytes !== undefined ? { bytes: book.bytes } : {}),
    ...(book.online
      ? {
          online: {
            sourceId: book.online.sourceId,
            bookUrl: book.online.bookUrl,
            ...(book.online.tocUrl ? { tocUrl: book.online.tocUrl } : {}),
            ...(book.online.coverUrl ? { coverUrl: book.online.coverUrl } : {}),
            ...(book.online.intro ? { intro: book.online.intro } : {}),
            ...(book.online.chapters && book.online.chapters.length > 0
              ? { chapters: book.online.chapters }
              : {}),
          },
        }
      : {}),
  };
}

function cleanProgress(progress: Record<string, ReadingProgress>): SyncProgressEntry[] {
  return Object.entries(progress).map(([id, place]) => ({
    id,
    chapter: place.chapter,
    fraction: place.fraction,
    percent: place.percent,
    updatedAt: place.updatedAt,
  }));
}

export interface SyncRemoval {
  path: string;
  book?: BookMeta;
}

export interface SyncOperations {
  droppedLocal: string[];
  uploadCandidates: BookMeta[];
  downloadCandidates: BookMeta[];
  removals: SyncRemoval[];
}

export function planSyncOperations(
  local: SyncCatalog,
  remote: SyncCatalog | null,
  merged: MergeResult,
): SyncOperations {
  const serverCovers = new Set<string>();
  if (remote) {
    for (const row of remote.shelf) {
      if (row.cover) serverCovers.add(row.id);
    }
  }

  const mergedIds = new Set(merged.books.map((book) => book.id));
  const droppedLocal = local.shelf
    .filter((book) => !mergedIds.has(book.id))
    .map((book) => book.id);

  const uploadCandidates: BookMeta[] = [];
  const downloadCandidates: BookMeta[] = [];
  for (const book of merged.books) {
    if (!book.cover) continue;
    if (book.local !== false) {
      if (!serverCovers.has(book.id)) uploadCandidates.push(book);
    } else if (serverCovers.has(book.id)) {
      downloadCandidates.push(book);
    }
  }

  const liveIds = new Set(merged.books.map((book) => book.id));
  const liveHashes = new Set(
    merged.books
      .filter((book) => hasCloudCopy(book) && book.hash)
      .map((book) => book.hash!),
  );
  const removals: SyncRemoval[] = [];
  if (remote) {
    for (const row of remote.shelf) {
      if (liveIds.has(row.id)) continue;
      if (hasCloudCopy(row) && row.hash && !liveHashes.has(row.hash)) {
        removals.push({ path: davBlobPath(row.hash), book: row });
      }
      if (row.cover) removals.push({ path: davCoverPath(row.id), book: row });
    }
  }

  return { droppedLocal, uploadCandidates, downloadCandidates, removals };
}

function catalogOfMerge(merged: MergeResult, updated: number): SyncCatalog {
  return {
    version: 1,
    updated,
    shelf: merged.books.map(cleanBook),
    progress: cleanProgress(merged.progress),
    removed: merged.removed,
    settings: merged.settings,
    settingsUpdatedAt: merged.settingsUpdatedAt,
    annotations: merged.annotations,
    annotationRemoved: merged.annotationRemoved,
    sources: merged.sources,
    rssSources: merged.rssSources,
    sourcesRemoved: merged.sourcesRemoved,
    rssSourcesRemoved: merged.rssSourcesRemoved,
    stats: merged.stats,
  };
}

export interface SyncInput {
  config: SyncConfig;
  books: BookMeta[];
  progress: Record<string, ReadingProgress>;
  settings: ReaderSettings;
  settingsUpdatedAt: number;
  removed: Record<string, number>;
  annotations: Record<string, BookAnnotation[]>;
  annotationRemoved: Record<string, Record<string, number>>;
  sources: SourceEntry[];
  rssSources: SourceEntry[];
  sourcesRemoved: Record<string, number>;
  rssSourcesRemoved: Record<string, number>;
  stats: ReadingStats;
  onProgress?: (done: number, total: number) => void;
  shouldStop?: () => boolean;
}

export interface SyncOutcome {
  books: BookMeta[];
  progress: Record<string, ReadingProgress>;
  settings: ReaderSettings;
  settingsUpdatedAt: number;
  removed: Record<string, number>;
  annotations: Record<string, BookAnnotation[]>;
  annotationRemoved: Record<string, Record<string, number>>;
  sources: SourceEntry[];
  rssSources: SourceEntry[];
  sourcesRemoved: Record<string, number>;
  rssSourcesRemoved: Record<string, number>;
  stats: ReadingStats;
  report: SyncReport;
  droppedLocal: string[];
}

export async function performSync(input: SyncInput): Promise<SyncOutcome> {
  if (!syncConfigured(input.config)) throw new Error("先填写云端的账号与密码");
  const config = input.config;
  const report: SyncReport = {
    uploaded: 0,
    downloaded: 0,
    deleted: 0,
    added: 0,
    places: 0,
    data: 0,
    problems: [],
    stopped: false,
  };
  const stopped = (): boolean => input.shouldStop?.() ?? false;
  let done = 0;
  let total = 0;
  const tick = (): void => {
    done += 1;
    input.onProgress?.(done, total);
  };
  const problem = (book: string, step: string, error: unknown): void => {
    report.problems.push({ book, step, reason: clip(syncErrorMessage(error), 300) });
  };

  const remote = parseCatalog(await davReadText(config, "catalog.json"));
  const local = catalogOf(input);
  const merged = mergeCatalogs(local, remote);
  report.added = merged.added;
  report.places = merged.places;
  report.data = merged.data;

  const operations = planSyncOperations(local, remote, merged);
  const uploadCovers: { book: BookMeta; bytes: Uint8Array }[] = [];
  for (const book of operations.uploadCandidates) {
    const cover = await readCoverBytes(book.id).catch(() => null);
    if (cover) uploadCovers.push({ book, bytes: cover.bytes });
  }
  const downloadCovers: BookMeta[] = [];
  for (const book of operations.downloadCandidates) {
    const cached = await loadCover(book.id).catch(() => null);
    if (!cached) downloadCovers.push(book);
  }

  total = operations.removals.length + uploadCovers.length + downloadCovers.length + 1;
  input.onProgress?.(done, total);

  for (const item of operations.removals) {
    if (stopped()) break;
    try {
      await davRemove(config, item.path);
      report.deleted += 1;
    } catch (error) {
      problem(item.book?.title ?? "", "清理云端文件", error);
    }
    tick();
  }
  for (const item of uploadCovers) {
    if (stopped()) break;
    try {
      await davPut(config, davCoverPath(item.book.id), item.bytes);
      report.uploaded += 1;
    } catch (error) {
      problem(item.book.title, "上传封面", error);
    }
    tick();
  }
  for (const book of downloadCovers) {
    if (stopped()) break;
    try {
      const bytes = await davReadBytes(config, davCoverPath(book.id));
      if (bytes) {
        await saveCachedCover(book.id, book.cover?.mime ?? "image/jpeg", bytes);
        report.downloaded += 1;
      }
    } catch (error) {
      problem(book.title, "下载封面", error);
    }
    tick();
  }
  report.stopped = stopped();

  if (merged.settingsUpdatedAt === 0) merged.settingsUpdatedAt = Date.now();
  const catalog = catalogOfMerge(merged, Date.now());
  await davPutText(config, "catalog.json", JSON.stringify(catalog, null, 2));
  tick();

  return {
    books: merged.books,
    progress: merged.progress,
    settings: merged.settings,
    settingsUpdatedAt: merged.settingsUpdatedAt,
    removed: merged.removed,
    annotations: merged.annotations,
    annotationRemoved: merged.annotationRemoved,
    sources: merged.sources,
    rssSources: merged.rssSources,
    sourcesRemoved: merged.sourcesRemoved,
    rssSourcesRemoved: merged.rssSourcesRemoved,
    stats: merged.stats,
    report,
    droppedLocal: operations.droppedLocal,
  };
}

async function writeRestoredMeta(book: BookMeta, metaJson: string): Promise<void> {
  try {
    const meta = JSON.parse(metaJson) as Record<string, unknown>;
    if (book.title.trim()) meta.title = book.title;
    meta.author = book.author;
    await bookStorage(book.id).writeMeta(JSON.stringify(meta));
  } catch {
  }
}

export async function downloadBookContent(book: BookMeta, config: SyncConfig): Promise<BookText | null> {
  if (!book.hash || !hasCloudCopy(book)) {
    throw new Error(`《${book.title}》的正文还没备份到云端`);
  }
  if (!syncConfigured(config)) throw new Error("先在「同步」里填好云端账号和密码");
  const bytes = await davReadBytes(config, davBlobPath(book.hash));
  if (!bytes) throw new Error("云端找不到这本书的文件");
  const hash = await sha256Hex(bytes);
  if (hash !== book.hash) throw new Error("云端文件不完整，请稍后再试");
  const dir = bookDir(book.id);
  if (!dir) throw new Error("没有可用的数据目录");
  let metaJson = "";
  try {
    metaJson = QuireContent.restoreBook(dir, bytes);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "云端文件读不出来");
  }
  await writeRestoredMeta(book, metaJson);
  return null;
}

export async function backupBookContent(book: BookMeta, config: SyncConfig): Promise<BookMeta> {
  if (!syncConfigured(config)) throw new Error("先在「同步」里填好云端账号和密码");
  if (book.local === false) throw new Error(`《${book.title}》不在本机，无法备份`);
  if (hasCloudCopy(book) && book.hash) return { ...book, cloud: true };
  const dir = bookDir(book.id);
  if (!dir) throw new Error(`《${book.title}》的内容找不到，无法备份`);
  let bytes: Uint8Array;
  try {
    bytes = QuireContent.exportBook(dir);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : `《${book.title}》的内容找不到，无法备份`);
  }
  const hash = await sha256Hex(bytes);
  await davPut(config, davBlobPath(hash), bytes);
  return { ...book, hash, bytes: bytes.byteLength, cloud: true, local: true };
}
