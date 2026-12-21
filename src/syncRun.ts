import {
  deleteContent,
  ensureOnlineBook,
  loadBook,
  loadProgress,
  saveLibrary,
  saveProgress,
  saveSettings,
} from "./store";
import {
  applySyncedAnnotations,
  loadAnnotationRemovals,
  loadAnnotations,
} from "./annotations";
import {
  applySyncedRssSources,
  applySyncedSources,
  loadRssSourceRemovals,
  loadRssSources,
  loadSourceRemovals,
  loadSources,
} from "./legado/sources";
import { loadStats, saveSyncedStats } from "./stats";
import {
  performSync,
  saveSyncStore,
  syncReportText,
  type SyncProblem,
  type SyncStore,
} from "./sync";
import type { BookMeta, ReaderSettings, ReadingProgress } from "./types";

export interface FullSyncOptions {
  books: BookMeta[];
  settings: ReaderSettings;
  store: SyncStore;
  latestStore: () => SyncStore;
  onProgress?: (done: number, total: number) => void;
  shouldStop?: () => boolean;
}

export interface FullSyncResult {
  books: BookMeta[];
  settings?: ReaderSettings;
  store: SyncStore;
  message: string;
  problems: SyncProblem[];
}

export async function runFullSync(options: FullSyncOptions): Promise<FullSyncResult> {
  const progress: Record<string, ReadingProgress> = {};
  for (const book of options.books) {
    const saved = await loadProgress(book.id);
    if (saved) progress[book.id] = saved;
  }
  const books: BookMeta[] = [];
  for (const book of options.books) {
    if (book.online && !(book.online.chapters && book.online.chapters.length > 0)) {
      const stored = await loadBook(book.id).catch(() => null);
      const chapters = (stored?.chapters ?? [])
        .filter((chapter) => typeof chapter.src === "string" && chapter.src.length > 0)
        .map((chapter) => ({ title: chapter.title, url: chapter.src! }));
      if (chapters.length > 0) {
        books.push({ ...book, online: { ...book.online, chapters } });
        continue;
      }
    }
    books.push(book);
  }
  const annotations: Record<string, Awaited<ReturnType<typeof loadAnnotations>>> = {};
  await Promise.all(
    options.books.map(async (book) => {
      const list = await loadAnnotations(book.id).catch(() => []);
      if (list.length > 0) annotations[book.id] = list;
    }),
  );
  const [
    annotationRemoved,
    sources,
    rssSources,
    sourcesRemoved,
    rssSourcesRemoved,
    stats,
  ] = await Promise.all([
    loadAnnotationRemovals().catch(() => ({})),
    loadSources().catch(() => []),
    loadRssSources().catch(() => []),
    loadSourceRemovals().catch(() => ({})),
    loadRssSourceRemovals().catch(() => ({})),
    loadStats().catch(() => null),
  ]);
  const outcome = await performSync({
    config: options.store.config,
    books,
    progress,
    settings: options.settings,
    settingsUpdatedAt: options.store.settingsUpdatedAt,
    removed: options.store.removed,
    annotations,
    annotationRemoved,
    sources,
    rssSources,
    sourcesRemoved,
    rssSourcesRemoved,
    stats: stats ?? (await loadStats()),
    onProgress: options.onProgress,
    shouldStop: options.shouldStop,
  });

  const list: BookMeta[] = [];
  for (const book of outcome.books) {
    if (book.online && book.local === false) {
      list.push(await ensureOnlineBook(book).catch(() => book));
    } else {
      list.push(book);
    }
  }
  await saveLibrary(list);
  for (const [id, place] of Object.entries(outcome.progress)) {
    await saveProgress(id, place);
  }
  await applySyncedAnnotations(
    outcome.annotations,
    outcome.annotationRemoved,
    [...options.books.map((book) => book.id), ...list.map((book) => book.id)],
  );
  await applySyncedSources(outcome.sources, outcome.sourcesRemoved);
  await applySyncedRssSources(outcome.rssSources, outcome.rssSourcesRemoved);
  await saveSyncedStats(outcome.stats);
  for (const id of outcome.droppedLocal) {
    await deleteContent(id).catch(() => {});
  }

  const latest = options.latestStore();
  let nextSettingsUpdatedAt = outcome.settingsUpdatedAt;
  let nextSettings: ReaderSettings | undefined;
  if (outcome.settingsUpdatedAt > latest.settingsUpdatedAt) {
    nextSettings = outcome.settings;
    await saveSettings(outcome.settings);
  } else if (latest.settingsUpdatedAt > outcome.settingsUpdatedAt) {
    nextSettingsUpdatedAt = latest.settingsUpdatedAt;
  }

  const removed = { ...latest.removed };
  for (const [id, at] of Object.entries(outcome.removed)) {
    removed[id] = Math.max(removed[id] ?? 0, at);
  }
  const message = syncReportText(outcome.report);
  const store: SyncStore = {
    ...latest,
    removed,
    settingsUpdatedAt: nextSettingsUpdatedAt,
    lastSync: Date.now(),
    lastMessage: message,
  };
  await saveSyncStore(store);
  return {
    books: list,
    settings: nextSettings,
    store,
    message,
    problems: outcome.report.problems,
  };
}
