import { QuireContent } from "quire-content";
import { bookDir } from "./bookStorage";
import { onlineChapterHtml } from "./store";
import type { BookFormat, ChapterInfo } from "./types";

export const SEARCH_INDEX_VERSION = 3;

export interface SearchRange {
  start: number;
  end: number;
}

export interface SearchHit {
  chapter: number;
  title: string;
  offset: number;
  length: number;
  matchText: string;
  snippet: string;
  ranges: SearchRange[];
  fraction: number;
  blockId: string;
  blockOffset: number;
}

export interface SearchSnapshot {
  hits: SearchHit[];
  totalHits: number;
  searchedChapters: number;
  totalChapters: number;
  unavailableChapters: number;
  failedChapters: number;
  truncated: boolean;
  done: boolean;
  cancelled: boolean;
}

export interface SearchBookOptions {
  bookId: string;
  format: BookFormat;
  chapters: readonly ChapterInfo[];
  query: string;
  limit?: number;
  isCancelled?: () => boolean;
  onUpdate?: (snapshot: SearchSnapshot) => void;
}

export interface SearchBlock {
  id: string;
  start: number;
  end: number;
}

export interface ChapterSearchData {
  plain: string;
  blockList: SearchBlock[];
}

interface FoldedText {
  text: string;
  identity: boolean;
  starts?: Uint32Array;
  ends?: Uint32Array;
}

const MEMORY_LIMIT = 80;
const memory = new Map<string, ChapterSearchData>();

function memoryKey(bookId: string, index: number): string {
  return `${bookId}:${index}:${SEARCH_INDEX_VERSION}`;
}

function remember(key: string, data: ChapterSearchData): void {
  if (memory.size >= MEMORY_LIMIT) memory.clear();
  memory.set(key, data);
}

function parseSearchData(raw: string): ChapterSearchData {
  let plain = "";
  let blockList: SearchBlock[] = [];
  try {
    const parsed = JSON.parse(raw) as {
      plain?: string;
      blocks?: [string, number, number][];
    };
    plain = parsed.plain ?? "";
    blockList = (parsed.blocks ?? []).map(([id, start, end]) => ({ id, start, end }));
  } catch {
  }
  return { plain, blockList };
}

export function extractSearchText(
  format: BookFormat,
  title: string,
  html: string,
): ChapterSearchData {
  try {
    return parseSearchData(QuireContent.extractSearchText(html, format, title));
  } catch {
    const plain = html
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const blockList =
      plain.length > 0 ? [{ id: "b1", start: 0, end: plain.length }] : [];
    return { plain, blockList };
  }
}

export async function chapterSearchData(
  bookId: string,
  index: number,
  format: BookFormat,
  title: string,
): Promise<ChapterSearchData | null> {
  const key = memoryKey(bookId, index);
  const cached = memory.get(key);
  if (cached) return cached;

  const dir = bookDir(bookId);
  if (dir) {
    try {
      const raw = QuireContent.searchChapter(dir, index);
      if (raw && raw !== "null") {
        const data = parseSearchData(raw);
        if (data.plain.length > 0) {
          remember(key, data);
          return data;
        }
      }
    } catch {
    }
  }
  const online = onlineChapterHtml(bookId, index);
  if (online) {
    const data = extractSearchText(format, title, online);
    remember(key, data);
    return data;
  }
  return null;
}

function transformCodePoint(ch: string): string {
  if (ch === "\uFEFF" || /[\u200B-\u200F\u2060\u202A-\u202E]/.test(ch)) return "";
  if (/\s/.test(ch)) return " ";
  const normalized =
    typeof ch.normalize === "function" ? ch.normalize("NFKC") : ch;
  return normalized.toLowerCase();
}

const FOLD_FAST_SAFE =
  /^[\x00-\x7F\u2000-\u2029\u202F\u205F\u3000-\u303F\u3400-\u9FFF\uFF01-\uFF60\uFFE0-\uFFE6]*$/;
const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/;

function foldText(text: string): FoldedText {
  if (
    !ZERO_WIDTH.test(text) &&
    FOLD_FAST_SAFE.test(text) &&
    typeof text.normalize === "function"
  ) {
    const folded = text.normalize("NFKC").toLowerCase().replace(/\s/g, " ");
    if (folded.length === text.length) {
      return { text: folded, identity: true, starts: undefined, ends: undefined };
    }
  }
  const parts: string[] = [];
  let identity = true;
  let index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index)!;
    const ch = String.fromCodePoint(code);
    const next = index + ch.length;
    const folded = transformCodePoint(ch);
    if (folded.length !== ch.length) identity = false;
    parts.push(folded);
    index = next;
  }
  const out = parts.join("");
  if (identity) return { text: out, identity: true, starts: undefined, ends: undefined };

  const starts = new Uint32Array(out.length);
  const ends = new Uint32Array(out.length);
  let position = 0;
  index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index)!;
    const ch = String.fromCodePoint(code);
    const next = index + ch.length;
    const folded = transformCodePoint(ch);
    for (let unit = 0; unit < folded.length && position < out.length; unit += 1) {
      starts[position] = index;
      ends[position] = next;
      position += 1;
    }
    index = next;
  }
  return { text: out, identity: false, starts, ends };
}

function originalRange(folded: FoldedText, at: number, length: number): SearchRange {
  if (folded.identity || !folded.starts || !folded.ends) {
    return { start: at, end: at + length };
  }
  return {
    start: folded.starts[at],
    end: folded.ends[at + length - 1],
  };
}

function foldedWindowFor(
  folded: FoldedText,
  plainStart: number,
  plainEnd: number,
): [number, number] {
  if (folded.identity) return [plainStart, plainEnd];
  const starts = folded.starts!;
  const ends = folded.ends!;
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid] < plainStart) lo = mid + 1;
    else hi = mid;
  }
  const from = lo;
  lo = 0;
  hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] < plainEnd) lo = mid + 1;
    else hi = mid;
  }
  return [from, lo];
}

function mergeRanges(ranges: SearchRange[]): SearchRange[] {
  if (ranges.length <= 1) return ranges;
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: SearchRange[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      if (range.end > last.end) last.end = range.end;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function buildSnippet(
  plain: string,
  folded: FoldedText,
  terms: readonly string[],
  match: SearchRange,
): { snippet: string; ranges: SearchRange[] } {
  const before = 28;
  const after = 48;
  let start = Math.max(0, match.start - before);
  let end = Math.min(plain.length, match.end + after);
  if (
    start > 0 &&
    plain.charCodeAt(start) >= 0xdc00 &&
    plain.charCodeAt(start) <= 0xdfff
  ) {
    start -= 1;
  }
  if (
    end < plain.length &&
    plain.charCodeAt(end) >= 0xdc00 &&
    plain.charCodeAt(end) <= 0xdfff
  ) {
    end += 1;
  }
  while (start < match.start && /\s/.test(plain[start])) start += 1;
  while (end > match.end && /\s/.test(plain[end - 1])) end -= 1;

  const prefix = start > 0 ? "…" : "";
  const suffix = end < plain.length ? "…" : "";
  const body = plain.slice(start, end).replace(/\s/g, " ");

  const [foldLo, foldHi] = foldedWindowFor(folded, start, end);
  const ranges: SearchRange[] = [];
  for (const term of terms) {
    if (term.length === 0) continue;
    let at = folded.text.indexOf(term, foldLo);
    while (at >= 0 && at < foldHi) {
      const original = originalRange(folded, at, term.length);
      if (original.end > start && original.start < end) {
        ranges.push({
          start: Math.max(start, original.start) - start + prefix.length,
          end: Math.min(end, original.end) - start + prefix.length,
        });
      }
      at = folded.text.indexOf(term, at + 1);
    }
  }
  const own = {
    start: Math.max(start, match.start) - start + prefix.length,
    end: Math.min(end, match.end) - start + prefix.length,
  };
  if (own.end > own.start) ranges.push(own);
  return {
    snippet: prefix + body + suffix,
    ranges: mergeRanges(
      ranges.filter(
        (range) =>
          range.end > range.start &&
          range.start >= 0 &&
          range.end <= prefix.length + body.length + suffix.length,
      ),
    ),
  };
}

function blockAt(
  blocks: readonly { id: string; start: number; end: number }[],
  offset: number,
): { id: string; start: number; end: number } | null {
  if (blocks.length === 0) return null;
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (blocks[mid].end <= offset) lo = mid + 1;
    else hi = mid;
  }
  let block = blocks[Math.min(lo, blocks.length - 1)];
  if (offset < block.start && lo > 0) block = blocks[lo - 1];
  return block ?? null;
}

function normalizeTerms(query: string): string[] {
  const folded = foldText(query.trim()).text.trim();
  if (!folded) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const term of folded.split(/\s+/)) {
    if (!term || seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
  }
  return terms;
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeSnapshot(
  hits: SearchHit[],
  totalHits: number,
  searchedChapters: number,
  totalChapters: number,
  unavailableChapters: number,
  failedChapters: number,
  done: boolean,
  cancelled: boolean,
  limit: number,
): SearchSnapshot {
  return {
    hits: hits.slice(),
    totalHits,
    searchedChapters,
    totalChapters,
    unavailableChapters,
    failedChapters,
    truncated: totalHits > hits.length || hits.length >= limit,
    done,
    cancelled,
  };
}

export async function searchBook(options: SearchBookOptions): Promise<SearchSnapshot> {
  const terms = normalizeTerms(options.query);
  const limit = Math.max(1, options.limit ?? 100);
  const totalChapters = options.chapters.length;
  const hits: SearchHit[] = [];
  let totalHits = 0;
  let searchedChapters = 0;
  let unavailableChapters = 0;
  let failedChapters = 0;
  let limitReached = false;

  const cancelled = (): boolean => options.isCancelled?.() === true;
  const initial = makeSnapshot(
    hits,
    totalHits,
    searchedChapters,
    totalChapters,
    unavailableChapters,
    failedChapters,
    terms.length === 0,
    false,
    limit,
  );
  if (terms.length === 0) return initial;

  const batchSize = 4;
  for (let startIndex = 0; startIndex < totalChapters; startIndex += batchSize) {
    if (cancelled()) {
      const snapshot = makeSnapshot(
        hits,
        totalHits,
        searchedChapters,
        totalChapters,
        unavailableChapters,
        failedChapters,
        false,
        true,
        limit,
      );
      options.onUpdate?.(snapshot);
      return snapshot;
    }
    const endIndex = Math.min(totalChapters, startIndex + batchSize);
    const batch = await Promise.all(
      Array.from({ length: endIndex - startIndex }, (_, offset) => {
        const index = startIndex + offset;
        const info = options.chapters[index];
        return chapterSearchData(
          options.bookId,
          index,
          options.format,
          info?.title ?? "",
        )
          .then((data) => ({ index, data, failed: false }))
          .catch(() => ({ index, data: null, failed: true }));
      }),
    );
    if (cancelled()) {
      const snapshot = makeSnapshot(
        hits,
        totalHits,
        searchedChapters,
        totalChapters,
        unavailableChapters,
        failedChapters,
        false,
        true,
        limit,
      );
      options.onUpdate?.(snapshot);
      return snapshot;
    }

    for (const item of batch) {
      if (limitReached) break;
      searchedChapters += 1;
      if (item.failed) {
        failedChapters += 1;
        continue;
      }
      const data = item.data;
      if (!data || data.plain.length === 0) {
        unavailableChapters += 1;
        continue;
      }
      const folded = foldText(data.plain);
      if (terms.some((term) => folded.text.indexOf(term) < 0)) continue;
      const first = terms[0];
      let from = 0;
      while (true) {
        const at = folded.text.indexOf(first, from);
        if (at < 0) break;
        from = at + 1;
        const match = originalRange(folded, at, first.length);
        totalHits += 1;
        if (hits.length < limit) {
          const { snippet, ranges } = buildSnippet(
            data.plain,
            folded,
            terms,
            match,
          );
          const block = blockAt(data.blockList, match.start);
          hits.push({
            chapter: item.index,
            title: options.chapters[item.index]?.title ?? "",
            offset: match.start,
            length: match.end - match.start,
            matchText: data.plain.slice(match.start, match.end),
            snippet,
            ranges,
            fraction: Math.min(1, match.start / Math.max(1, data.plain.length)),
            blockId: block?.id ?? "",
            blockOffset: block ? Math.max(0, match.start - block.start) : 0,
          });
        }
        if (hits.length >= limit) {
          limitReached = true;
          break;
        }
      }
    }

    const progress = makeSnapshot(
      hits,
      totalHits,
      searchedChapters,
      totalChapters,
      unavailableChapters,
      failedChapters,
      false,
      false,
      limit,
    );
    options.onUpdate?.(progress);
    if (limitReached) break;
    await yieldToMain();
  }

  const finished = makeSnapshot(
    hits,
    totalHits,
    searchedChapters,
    totalChapters,
    unavailableChapters,
    failedChapters,
    true,
    false,
    limit,
  );
  options.onUpdate?.(finished);
  return finished;
}
