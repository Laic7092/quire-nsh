// Two-way sync over WebDAV. The server holds one flat folder:
//
//   catalog.json       shelf, reading places, settings, removal tombstones
//   blob-<sha256>      each book as one content pack, never rewritten
//   cover-<bookId>     each cover image, so a cloud shelf still looks right
//
// Merging is what makes it two-way: reading places and settings take the
// newer write, the shelf is a union, and books taken off the shelf are
// remembered by id so another device does not bring them back.

import { Storage } from "nsh";
import {
  exportBookContent,
  loadCover,
  readCoverBytes,
  saveBook,
  saveCachedCover,
} from "./store";
import { fromBase64, toBase64 } from "./text";
import {
  DEFAULT_SETTINGS,
  type BookContent,
  type BookFormat,
  type BookImage,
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

const SYNC_KEY = "quire.sync";

export interface SyncConfig extends DavConfig {}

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

function normalizeSettings(value: unknown): ReaderSettings {
  const parsed = (value ?? {}) as Partial<ReaderSettings>;
  const theme = parsed.theme === "sepia" || parsed.theme === "dark" || parsed.theme === "light"
    ? parsed.theme
    : DEFAULT_SETTINGS.theme;
  const mode = parsed.mode === "paged" || parsed.mode === "scroll" ? parsed.mode : DEFAULT_SETTINGS.mode;
  const pageAnimation =
    parsed.pageAnimation === "slide" || parsed.pageAnimation === "fade"
      ? parsed.pageAnimation
      : DEFAULT_SETTINGS.pageAnimation;
  const num = (input: unknown, fallback: number, min: number, max: number): number =>
    typeof input === "number" && Number.isFinite(input) ? Math.min(max, Math.max(min, input)) : fallback;
  return {
    fontSize: num(parsed.fontSize, DEFAULT_SETTINGS.fontSize, 12, 30),
    lineHeight: num(parsed.lineHeight, DEFAULT_SETTINGS.lineHeight, 1.2, 2.4),
    pageMargin: Math.round(num(parsed.pageMargin, DEFAULT_SETTINGS.pageMargin, 8, 48)),
    paragraphSpacing: num(parsed.paragraphSpacing, DEFAULT_SETTINGS.paragraphSpacing, 0, 3),
    theme,
    mode,
    pageAnimation,
  };
}

/** Whether a book's content pack is on the WebDAV server. */
export function hasCloudCopy(book: BookMeta): boolean {
  return book.cloud === true || (book.cloud === undefined && !!book.hash);
}

function parseBookMeta(value: unknown): BookMeta | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<BookMeta>;
  if (typeof row.id !== "string" || typeof row.title !== "string") return null;
  const format: BookFormat = row.format === "epub" ? "epub" : "txt";
  const cover =
    row.cover && typeof row.cover.key === "string" && typeof row.cover.mime === "string"
      ? { key: row.cover.key, mime: row.cover.mime }
      : undefined;
  const hash = typeof row.hash === "string" && row.hash ? row.hash : undefined;
  const cloud = row.cloud === true || (row.cloud === undefined && !!hash);
  return {
    id: row.id,
    title: row.title,
    author: typeof row.author === "string" ? row.author : "",
    format,
    chapters: numberOr(row.chapters, 0),
    addedAt: numberOr(row.addedAt, 0),
    openedAt: numberOr(row.openedAt, 0),
    percent: Math.min(100, Math.max(0, numberOr(row.percent, 0))),
    ...(cover ? { cover } : {}),
    ...(hash ? { hash } : {}),
    ...(typeof row.bytes === "number" && Number.isFinite(row.bytes) ? { bytes: row.bytes } : {}),
    cloud,
  };
}

function parseProgressEntry(value: unknown): SyncProgressEntry | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<SyncProgressEntry>;
  if (typeof row.id !== "string" || typeof row.chapter !== "number") return null;
  return {
    id: row.id,
    chapter: Math.max(0, Math.floor(row.chapter)),
    fraction: Math.min(1, Math.max(0, numberOr(row.fraction, 0))),
    percent: Math.min(100, Math.max(0, numberOr(row.percent, 0))),
    updatedAt: numberOr(row.updatedAt, 0),
  };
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
    return {
      version: numberOr(raw.version, 1),
      updated: numberOr(raw.updated, 0),
      shelf,
      progress,
      removed: normalizeRemoved(raw.removed),
      settings: normalizeSettings(raw.settings),
      settingsUpdatedAt: numberOr(raw.settingsUpdatedAt, 0),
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
  added: number;
  places: number;
}

/** Merges the catalog this device has with the one on the server. */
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
  return {
    books,
    progress,
    removed,
    settings,
    settingsUpdatedAt,
    added,
    places,
  };
}

interface PackedBook {
  version: number;
  title: string;
  author: string;
  format: BookFormat;
  toc: BookText["toc"];
  chapters: { title: string; src?: string; html: string }[];
  images: { key: string; mime: string; data: string }[];
  cover?: { key: string; mime: string };
}

/** One book as bytes ready to upload: chapters, images and cover together. */
export function packBook(content: BookContent): Uint8Array {
  const images = (content.images ?? []).map((image) => ({
    key: image.key,
    mime: image.mime,
    data: toBase64(image.data),
  }));
  // An old single-JSON book may carry its cover outside `images`; keep it in
  // the pack so the cover survives a round trip.
  if (content.cover && !images.some((image) => image.key === content.cover!.key)) {
    images.push({
      key: content.cover.key,
      mime: content.cover.mime,
      data: toBase64(content.cover.data),
    });
  }
  const packed: PackedBook = {
    version: 1,
    title: content.title,
    author: content.author,
    format: content.format,
    toc: content.toc,
    chapters: content.chapters.map((chapter) => ({
      title: chapter.title,
      ...(chapter.src ? { src: chapter.src } : {}),
      html: chapter.html,
    })),
    images,
    ...(content.cover ? { cover: { key: content.cover.key, mime: content.cover.mime } } : {}),
  };
  return new TextEncoder().encode(JSON.stringify(packed));
}

export function unpackBook(bytes: Uint8Array): BookContent | null {
  try {
    const packed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<PackedBook>;
    if (!packed || !Array.isArray(packed.chapters) || packed.chapters.length === 0) return null;
    const images: BookImage[] = (packed.images ?? []).map((image) => ({
      key: String(image.key),
      mime: String(image.mime ?? "image/jpeg"),
      data: fromBase64(String(image.data ?? "")),
    }));
    let cover: BookImage | undefined;
    if (packed.cover && typeof packed.cover.key === "string") {
      const found = images.find((image) => image.key === packed.cover!.key);
      const mime = typeof packed.cover.mime === "string" ? packed.cover.mime : found?.mime ?? "image/jpeg";
      if (found) cover = { key: found.key, mime, data: found.data };
    }
    return {
      title: String(packed.title ?? ""),
      author: String(packed.author ?? ""),
      format: packed.format === "epub" ? "epub" : "txt",
      chapters: packed.chapters.map((chapter) => ({
        title: String(chapter.title ?? ""),
        ...(chapter.src ? { src: String(chapter.src) } : {}),
        html: String(chapter.html ?? ""),
      })),
      toc: Array.isArray(packed.toc) ? packed.toc : [],
      images,
      ...(cover ? { cover } : {}),
    };
  } catch {
    return null;
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.length; i++) hex += view[i].toString(16).padStart(2, "0");
  return hex;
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
    ...(book.bytes !== undefined ? { bytes: book.bytes } : {}),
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

export interface SyncInput {
  config: SyncConfig;
  books: BookMeta[];
  progress: Record<string, ReadingProgress>;
  settings: ReaderSettings;
  settingsUpdatedAt: number;
  removed: Record<string, number>;
  onProgress?: (done: number, total: number) => void;
  shouldStop?: () => boolean;
}

export interface SyncOutcome {
  books: BookMeta[];
  progress: Record<string, ReadingProgress>;
  settings: ReaderSettings;
  settingsUpdatedAt: number;
  removed: Record<string, number>;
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
  const merged = mergeCatalogs(catalogOf(input), remote);
  report.added = merged.added;
  report.places = merged.places;

  // The catalog is the manifest: no directory listing is needed.
  const serverCovers = new Set<string>();
  if (remote) {
    for (const row of remote.shelf) {
      if (row.cover) serverCovers.add(row.id);
    }
  }

  const droppedLocal: string[] = [];
  for (const book of input.books) {
    if (!merged.books.some((row) => row.id === book.id)) droppedLocal.push(book.id);
  }

  const uploadCovers: { book: BookMeta; bytes: Uint8Array }[] = [];
  const downloadCovers: BookMeta[] = [];

  for (const book of merged.books) {
    if (!book.cover) continue;
    if (book.local !== false) {
      if (!serverCovers.has(book.id)) {
        const cover = await readCoverBytes(book.id).catch(() => null);
        if (cover) uploadCovers.push({ book, bytes: cover.bytes });
      }
    } else if (serverCovers.has(book.id)) {
      // A cloud book: fetch its cover now so the shelf looks right.
      const cached = await loadCover(book.id).catch(() => null);
      if (!cached) downloadCovers.push(book);
    }
  }

  const liveIds = new Set(merged.books.map((book) => book.id));
  const liveHashes = new Set(
    merged.books
      .filter((book) => hasCloudCopy(book) && book.hash)
      .map((book) => book.hash!),
  );
  const removals: { path: string; book?: BookMeta }[] = [];
  if (remote) {
    for (const row of remote.shelf) {
      if (liveIds.has(row.id)) continue;
      if (hasCloudCopy(row) && row.hash && !liveHashes.has(row.hash)) {
        removals.push({ path: davBlobPath(row.hash), book: row });
      }
      if (row.cover) removals.push({ path: davCoverPath(row.id), book: row });
    }
  }

  total = removals.length + uploadCovers.length + downloadCovers.length + 1;
  input.onProgress?.(done, total);

  for (const item of removals) {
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
      serverCovers.add(item.book.id);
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
  const catalog: SyncCatalog = {
    version: 1,
    updated: Date.now(),
    shelf: merged.books.map(cleanBook),
    progress: cleanProgress(merged.progress),
    removed: merged.removed,
    settings: merged.settings,
    settingsUpdatedAt: merged.settingsUpdatedAt,
  };
  await davPutText(config, "catalog.json", JSON.stringify(catalog, null, 2));
  tick();

  return {
    books: merged.books,
    progress: merged.progress,
    settings: merged.settings,
    settingsUpdatedAt: merged.settingsUpdatedAt,
    removed: merged.removed,
    report,
    droppedLocal,
  };
}

/** Downloads one cloud book's content pack into the local store. */
export async function downloadBookContent(book: BookMeta, config: SyncConfig): Promise<BookContent> {
  if (!book.hash || !hasCloudCopy(book)) {
    throw new Error(`《${book.title}》的正文还没备份到云端`);
  }
  if (!syncConfigured(config)) throw new Error("先在「同步」里填好云端账号和密码");
  const bytes = await davReadBytes(config, davBlobPath(book.hash));
  if (!bytes) throw new Error("云端找不到这本书的文件");
  const hash = await sha256Hex(bytes);
  if (hash !== book.hash) throw new Error("云端文件不完整，请稍后再试");
  const content = unpackBook(bytes);
  if (!content) throw new Error("云端文件读不出来");
  await saveBook(book.id, content);
  return content;
}

/** Uploads one local book's content pack now, for a manual backup. */
export async function backupBookContent(book: BookMeta, config: SyncConfig): Promise<BookMeta> {
  if (!syncConfigured(config)) throw new Error("先在「同步」里填好云端账号和密码");
  if (book.local === false) throw new Error(`《${book.title}》不在本机，无法备份`);
  if (hasCloudCopy(book) && book.hash) return { ...book, cloud: true };
  const content = await exportBookContent(book.id);
  if (!content) throw new Error(`《${book.title}》的内容找不到，无法备份`);
  const bytes = packBook(content);
  const hash = await sha256Hex(bytes);
  await davPut(config, davBlobPath(hash), bytes);
  return { ...book, hash, bytes: bytes.byteLength, cloud: true, local: true };
}
