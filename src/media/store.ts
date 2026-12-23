import { signal, Storage } from "nsh";
import type { EngineBook, EngineChapter, SourceSearchHit } from "../legado/types";

const MEDIA_KEY = "quire.media";

export const mediaRevision = signal(0);

export interface MediaProgress {
  chapter: number;
  seconds: number;
  duration?: number;
  updatedAt: number;
}

export interface MediaEntry {
  id: string;
  title: string;
  author: string;
  sourceId: string;
  sourceName: string;
  sourceType: number;
  bookUrl: string;
  tocUrl?: string;
  coverUrl?: string;
  intro?: string;
  chapters: { title: string; url: string }[];
  addedAt: number;
  openedAt: number;
  progress?: MediaProgress;
}

export function mediaEntryId(sourceId: string, bookUrl: string): string {
  return `${sourceId}|${bookUrl}`;
}

function parseProgress(value: unknown): MediaProgress | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Partial<MediaProgress>;
  if (typeof row.chapter !== "number") return undefined;
  return {
    chapter: Math.max(0, Math.floor(row.chapter)),
    seconds: Math.max(0, Number(row.seconds) || 0),
    ...(typeof row.duration === "number" && Number.isFinite(row.duration)
      ? { duration: row.duration }
      : {}),
    updatedAt: Number(row.updatedAt) || 0,
  };
}

function parseEntry(value: unknown): MediaEntry | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<MediaEntry>;
  if (
    typeof row.id !== "string" ||
    typeof row.sourceId !== "string" ||
    typeof row.bookUrl !== "string" ||
    typeof row.title !== "string"
  ) {
    return null;
  }
  const chapters = Array.isArray(row.chapters)
    ? row.chapters
        .filter(
          (chapter): chapter is { title: string; url: string } =>
            !!chapter && typeof chapter.title === "string" && typeof chapter.url === "string",
        )
        .map((chapter) => ({ title: chapter.title, url: chapter.url }))
    : [];
  const progress = parseProgress(row.progress);
  return {
    id: row.id,
    title: row.title,
    author: typeof row.author === "string" ? row.author : "",
    sourceId: row.sourceId,
    sourceName: typeof row.sourceName === "string" ? row.sourceName : row.sourceId,
    sourceType: Number(row.sourceType) || 4,
    bookUrl: row.bookUrl,
    ...(typeof row.tocUrl === "string" && row.tocUrl ? { tocUrl: row.tocUrl } : {}),
    ...(typeof row.coverUrl === "string" && row.coverUrl ? { coverUrl: row.coverUrl } : {}),
    ...(typeof row.intro === "string" && row.intro ? { intro: row.intro } : {}),
    chapters,
    addedAt: Number(row.addedAt) || 0,
    openedAt: Number(row.openedAt) || 0,
    ...(progress ? { progress } : {}),
  };
}

export async function loadMedia(): Promise<MediaEntry[]> {
  const raw = await Storage.getItem(MEDIA_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(parseEntry)
      .filter((entry): entry is MediaEntry => entry !== null)
      .sort((a, b) => b.openedAt - a.openedAt || b.addedAt - a.addedAt);
  } catch {
    return [];
  }
}

async function writeMedia(list: MediaEntry[]): Promise<void> {
  await Storage.setItem(MEDIA_KEY, JSON.stringify(list));
  mediaRevision.set(mediaRevision() + 1);
}

export function buildMediaEntry(input: {
  sourceId: string;
  sourceName: string;
  sourceType: number;
  book: EngineBook;
  chapters: EngineChapter[];
  existing?: MediaEntry;
}): MediaEntry {
  const id = mediaEntryId(input.sourceId, input.book.bookUrl);
  const now = Date.now();
  return {
    id,
    title: input.book.name || input.existing?.title || "未命名媒体",
    author: input.book.author || input.existing?.author || "",
    sourceId: input.sourceId,
    sourceName: input.sourceName,
    sourceType: input.sourceType,
    bookUrl: input.book.bookUrl,
    ...(input.book.tocUrl ? { tocUrl: input.book.tocUrl } : input.existing?.tocUrl ? { tocUrl: input.existing.tocUrl } : {}),
    ...(input.book.coverUrl ? { coverUrl: input.book.coverUrl } : input.existing?.coverUrl ? { coverUrl: input.existing.coverUrl } : {}),
    ...(input.book.intro ? { intro: input.book.intro } : input.existing?.intro ? { intro: input.existing.intro } : {}),
    chapters: input.chapters.map((chapter) => ({
      title: chapter.title || "未命名章节",
      url: chapter.url,
    })),
    addedAt: input.existing?.addedAt ?? now,
    openedAt: input.existing?.openedAt ?? now,
    ...(input.existing?.progress ? { progress: input.existing.progress } : {}),
  };
}

export async function saveMediaEntry(entry: MediaEntry): Promise<void> {
  const list = await loadMedia();
  const existing = list.find((item) => item.id === entry.id);
  const merged: MediaEntry = {
    ...entry,
    addedAt: existing?.addedAt ?? entry.addedAt,
    openedAt: existing?.openedAt ?? entry.openedAt,
    ...(entry.progress ?? existing?.progress ? { progress: entry.progress ?? existing?.progress } : {}),
  };
  const next = [merged, ...list.filter((item) => item.id !== entry.id)];
  await writeMedia(next);
}

export async function findMediaEntry(id: string): Promise<MediaEntry | null> {
  const list = await loadMedia();
  return list.find((item) => item.id === id) ?? null;
}

export async function removeMediaEntry(id: string): Promise<void> {
  const list = await loadMedia();
  const next = list.filter((item) => item.id !== id);
  if (next.length !== list.length) await writeMedia(next);
}

export async function saveMediaProgress(
  id: string,
  chapter: number,
  seconds: number,
  duration?: number,
): Promise<void> {
  const list = await loadMedia();
  const index = list.findIndex((item) => item.id === id);
  if (index < 0) return;
  const entry = list[index];
  const next = [...list];
  next[index] = {
    ...entry,
    openedAt: Date.now(),
    progress: {
      chapter: Math.max(0, Math.floor(chapter)),
      seconds: Math.max(0, seconds),
      ...(duration !== undefined && Number.isFinite(duration) && duration > 0
        ? { duration }
        : {}),
      updatedAt: Date.now(),
    },
  };
  await writeMedia(next);
}

export function hitOfMediaEntry(entry: MediaEntry): SourceSearchHit {
  return {
    name: entry.title,
    author: entry.author,
    bookUrl: entry.bookUrl,
    coverUrl: entry.coverUrl ?? null,
    intro: entry.intro ?? null,
    sourceId: entry.sourceId,
    sourceName: entry.sourceName,
    sourceType: entry.sourceType,
  };
}
