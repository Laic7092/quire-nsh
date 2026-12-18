// Searching across enabled sources and loading a book's detail and contents.

import {
  cancelEngine,
  fetchChapterText,
  fetchInfo,
  fetchToc,
  searchSource,
} from "./engine";
import { loadSources } from "./sources";
import type {
  EngineBook,
  EngineChapter,
  SourceBook,
  SourceDetail,
  SourceSearchHit,
} from "./types";
import type { OnlineBookRef } from "../types";
import { escapeHtml } from "../text";

export async function searchSources(
  query: string,
  shouldStop: () => boolean,
): Promise<{ hits: SourceSearchHit[]; failed: number; done: number }> {
  const active = (await loadSources()).filter((source) => source.enabled);
  const hits: SourceSearchHit[] = [];
  const seen = new Set<string>();
  let failed = 0;
  const next = { index: 0 };
  const worker = async () => {
    while (!shouldStop()) {
      const index = next.index++;
      const source = active[index];
      if (!source) return;
      try {
        const list = await searchSource(source.json, query, 1);
        for (const raw of list) {
          const book = raw as unknown as SourceBook;
          if (!book.name || !book.bookUrl || seen.has(book.bookUrl)) continue;
          seen.add(book.bookUrl);
          hits.push({ ...book, sourceId: source.id, sourceName: source.name });
        }
      } catch {
        if (!shouldStop()) failed += 1;
      }
    }
  };
  const workers = Math.min(4, active.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return { hits, failed, done: active.length - failed };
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
  const chapters = await fetchToc(source.json, engineBook);
  return { book: engineBook, chapters };
}

function paragraphsOf(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join("");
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
  return paragraphsOf(raw);
}
