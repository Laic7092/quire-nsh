// Runs one full WebDAV sync and writes its outcome to local storage, returning
// the state the app should put into its signals.

import {
  deleteContent,
  loadProgress,
  saveLibrary,
  saveProgress,
  saveSettings,
} from "./store";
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
  /** The current store after async work, so newer local changes are kept. */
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
  const outcome = await performSync({
    config: options.store.config,
    books: options.books,
    progress,
    settings: options.settings,
    settingsUpdatedAt: options.store.settingsUpdatedAt,
    removed: options.store.removed,
    onProgress: options.onProgress,
    shouldStop: options.shouldStop,
  });

  const list = outcome.books;
  await saveLibrary(list);
  for (const [id, place] of Object.entries(outcome.progress)) {
    await saveProgress(id, place);
  }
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
