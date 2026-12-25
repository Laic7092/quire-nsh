import {
  applyReplaceRules,
  cancelEngine,
  fetchChapterText,
  fetchInfo,
  fetchMediaContent,
  fetchToc,
  searchSource,
} from "./engine";
import { bodyToHtml } from "./body";
import { loadReplaceRules } from "./replace";
import { escapeHtml, htmlSummary } from "../text";
import { loadSources, parseDownloadOptions, sourceKindOf, sourceTypeOf, type SourceKind } from "./sources";
import type {
  EngineBook,
  EngineChapter,
  MediaContent,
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
  options?: { kind?: SourceKind | "all" },
): Promise<{ hits: SourceSearchHit[]; failed: number; done: number }> {
  const scoped = (await loadSources()).filter((source) => source.enabled);
  const kind = options?.kind ?? "all";
  const active = scoped.filter((source) => {
    const value = sourceKindOf(source);
    if (value === "unsupported") return false;
    return kind === "all" ? true : value === kind;
  });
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
              sourceType: sourceTypeOf(source),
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
    ...(parsed.coverUrl || book.coverUrl
      ? { coverUrl: parsed.coverUrl || book.coverUrl }
      : {}),
    ...(parsed.intro || book.intro ? { intro: parsed.intro || book.intro } : {}),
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
  let raw: string;
  if (sourceKindOf(source) === "comic") {
    const content = await fetchMediaContent(source.json, book, chapter);
    const urls = mediaUrlsOf(content);
    raw =
      urls.length > 0
        ? urls
            .map(
              (url) =>
                `<img src="${escapeHtml(url)}" style="display:block;width:100%;" />`,
            )
            .join("")
        : bodyToHtml(content.text ?? "");
  } else {
    raw = await fetchChapterText(source.json, book, chapter);
  }
  const rules = (await loadReplaceRules()).filter((rule) => rule.isEnabled);
  if (rules.length > 0) {
    raw = applyReplaceRules(
      raw,
      JSON.stringify(rules),
      JSON.stringify({ bookName, bookUrl: online.bookUrl, sourceUrl: source.url }),
      "content",
    );
  }
  return bodyToHtml(raw);
}

export async function fetchOnlineMedia(
  online: OnlineBookRef,
  bookName: string,
  author: string,
  index: number,
  chapterTitle: string,
  chapterUrl: string,
): Promise<MediaContent> {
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
  return fetchMediaContent(source.json, book, chapter);
}

export function mediaUrlsOf(content: MediaContent): string[] {
  const urls: string[] = [];
  const add = (value: string) => {
    const url = value.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url) && !/^data:/i.test(url)) return;
    if (!urls.includes(url)) urls.push(url);
  };
  for (const item of content.media ?? []) add(item.url ?? "");
  if (urls.length === 0) {
    const text = (content.text ?? "").trim();
    const attr = /\b(?:src|href|data-src)\s*=\s*["']([^"']+)["']/gi;
    for (const match of text.matchAll(attr)) add(match[1]);
  }
  if (urls.length === 0) {
    const bare = /https?:\/\/[^\s"'<>]+/gi;
    for (const match of (content.text ?? "").matchAll(bare)) add(match[0]);
  }
  return urls;
}
