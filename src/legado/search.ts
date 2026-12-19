// Searching across enabled sources and loading a book's detail and contents.

import {
  cancelEngine,
  fetchChapterText,
  fetchInfo,
  fetchToc,
  searchSource,
} from "./engine";
import { bodyToHtml } from "./body";
import { htmlSummary } from "../text";
import { loadSources, parseDownloadOptions, sourceTypeOf } from "./sources";
import type {
  EngineBook,
  EngineChapter,
  SourceBook,
  SourceDetail,
  SourceSearchHit,
} from "./types";
import type { OnlineBookRef } from "../types";

function cleanIntro(value: string | null | undefined): string | undefined {
  const text = value ? htmlSummary(value) : "";
  return text || undefined;
}

export interface SearchProgress {
  total: number;
  done: number;
  failed: number;
}

export function normalizeSearchText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/** 0 = exact book name, 1 = exact author, 2 = partial name, 3 = partial author, 4 = other. */
export function searchHitScore(hit: Pick<SourceSearchHit, "name" | "author">, query: string): number {
  const q = normalizeSearchText(query);
  if (!q) return 4;
  const name = normalizeSearchText(hit.name || "");
  const author = normalizeSearchText(hit.author || "");
  if (name === q) return 0;
  if (author === q) return 1;
  if (name.includes(q)) return 2;
  if (author.includes(q)) return 3;
  return 4;
}

/** Exact matches are ranked first, keeping source order for equal scores. */
export function rankSearchHits(hits: SourceSearchHit[], query: string): SourceSearchHit[] {
  if (!normalizeSearchText(query)) return hits;
  return hits
    .map((hit, index) => ({ hit, index, score: searchHitScore(hit, query) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.hit);
}

export async function searchSources(
  query: string,
  shouldStop: () => boolean,
  onBatch?: (batch: SourceSearchHit[], progress: SearchProgress) => void,
): Promise<{ hits: SourceSearchHit[]; failed: number; done: number }> {
  const active = (await loadSources()).filter((source) => source.enabled);
  const hits: SourceSearchHit[] = [];
  const seen = new Set<string>();
  let failed = 0;
  let completed = 0;
  const next = { index: 0 };
  const worker = async () => {
    while (!shouldStop()) {
      const index = next.index++;
      const source = active[index];
      if (!source) return;
      let batch: SourceSearchHit[] = [];
      try {
        const list = await searchSource(source.json, query, 1);
        if (!shouldStop()) {
          batch = [];
          for (const raw of list) {
            const book = raw as unknown as SourceBook;
            if (!book.name || !book.bookUrl || seen.has(book.bookUrl)) continue;
            seen.add(book.bookUrl);
            const hit = {
              ...book,
              intro: cleanIntro(book.intro),
              sourceId: source.id,
              sourceName: source.name,
            };
            hits.push(hit);
            batch.push(hit);
          }
        }
      } catch {
        if (!shouldStop()) failed += 1;
      }
      completed += 1;
      if (!shouldStop()) {
        onBatch?.(batch, { total: active.length, done: completed, failed });
      }
    }
  };
  const workers = Math.min(4, active.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return { hits, failed, done: completed - failed };
}

export function cancelSearch(): void {
  cancelEngine();
}

export async function fetchSourceDetail(
  sourceId: string,
  book: SourceBook,
): Promise<SourceDetail> {
  const source = (await loadSources()).find((item) => item.id === sourceId);
  if (!source) throw new Error("书源已被删除");
  const parsed = await fetchInfo(source.json, book.bookUrl);
  const engineBook: EngineBook = {
    ...parsed,
    name: parsed.name || book.name,
    author: parsed.author || book.author,
    bookUrl: parsed.bookUrl || book.bookUrl,
  };
  const sourceType =
    typeof parsed.sourceType === "number" ? parsed.sourceType : sourceTypeOf(source);
  const downloads = parseDownloadOptions(parsed.downloadUrls);
  let chapters: EngineChapter[] = [];
  if (sourceType === 3) {
    if (downloads.length === 0) {
      throw new Error("这是下载型书源，但没有解析到可下载的文件链接");
    }
  } else {
    try {
      chapters = await fetchToc(source.json, engineBook);
    } catch (error) {
      if (downloads.length === 0) throw error;
      // A source with download links can still be readable after downloading;
      // do not strand the user on a toc error.
    }
    if (chapters.length === 0 && downloads.length === 0) {
      throw new Error("没有解析到章节或下载链接");
    }
  }
  return {
    book: {
      ...engineBook,
      intro: cleanIntro(engineBook.intro) ?? null,
    },
    chapters,
    sourceType,
    downloads,
  };
}

/** Fetches one chapter's text from its source and turns it into reader HTML. */
export async function fetchOnlineChapterHtml(
  online: OnlineBookRef,
  bookName: string,
  author: string,
  index: number,
  chapterTitle: string,
  chapterUrl: string,
): Promise<string> {
  const source = (await loadSources()).find((item) => item.id === online.sourceId);
  if (!source) throw new Error("书源已被删除");
  const book: EngineBook = {
    name: bookName,
    author,
    bookUrl: online.bookUrl,
    ...(online.tocUrl ? { tocUrl: online.tocUrl } : {}),
    ...(online.coverUrl ? { coverUrl: online.coverUrl } : {}),
    ...(online.intro ? { intro: online.intro } : {}),
  };
  const chapter: EngineChapter = { title: chapterTitle, url: chapterUrl, index };
  const raw = await fetchChapterText(source.json, book, chapter);
  return bodyToHtml(raw);
}
