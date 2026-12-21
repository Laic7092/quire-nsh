import { engineAvailable, probeExploreSource, probeRssSource, probeSearchSource } from "./engine";
import { rssSortCategories, sourceExploreCategories } from "./sources";
import type { BookSourceEntry, RssSourceEntry, SourceEntry } from "./types";

export interface SourceCheckResult {
  id: string;
  valid: boolean;
  active: boolean;
}

async function checkBookSource(source: BookSourceEntry, testKey: string): Promise<SourceCheckResult> {
  const categories = sourceExploreCategories(source);
  let valid = false;
  for (const category of categories.slice(0, 2)) {
    try {
      const list = await probeExploreSource(source.json, category.url, category.title);
      valid = true;
      if (list.some((book) => !!book.name && !!book.bookUrl)) {
        return { id: source.id, valid: true, active: true };
      }
    } catch {
    }
  }
  try {
    const list = await probeSearchSource(source.json, testKey);
    valid = true;
    if (list.some((book) => !!book.name && !!book.bookUrl)) {
      return { id: source.id, valid: true, active: true };
    }
  } catch {
  }
  return { id: source.id, valid, active: false };
}

async function checkRssSource(source: RssSourceEntry): Promise<SourceCheckResult> {
  const categories = rssSortCategories(source);
  const urls: string[] = [];
  for (const category of categories.slice(0, 2)) {
    if (!urls.includes(category.url)) urls.push(category.url);
  }
  if (!urls.includes("")) urls.push("");
  let valid = false;
  for (const sortUrl of urls) {
    try {
      const page = await probeRssSource(source.json, sortUrl);
      valid = true;
      if (page.articles.length > 0) {
        return { id: source.id, valid: true, active: true };
      }
    } catch {
    }
  }
  return { id: source.id, valid, active: false };
}

export async function checkSource(
  kind: "book" | "rss",
  source: SourceEntry,
  testKey = "我",
): Promise<SourceCheckResult> {
  if (!engineAvailable()) {
    return { id: source.id, valid: false, active: false };
  }
  return kind === "book"
    ? await checkBookSource(source as BookSourceEntry, testKey)
    : await checkRssSource(source as RssSourceEntry);
}

export async function checkSources(
  kind: "book" | "rss",
  list: SourceEntry[],
  onProgress?: (done: number, total: number) => void,
): Promise<SourceCheckResult[]> {
  const results: SourceCheckResult[] = [];
  let next = 0;
  let done = 0;
  const total = list.length;
  const workers = Math.min(4, total);
  const worker = async () => {
    while (true) {
      const index = next++;
      const source = list[index];
      if (!source) return;
      results[index] = await checkSource(kind, source);
      done += 1;
      onProgress?.(done, total);
    }
  };
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

export function sourceCheckSummary(results: SourceCheckResult[]): {
  activeIds: string[];
  inactiveIds: string[];
} {
  const activeIds: string[] = [];
  const inactiveIds: string[] = [];
  for (const result of results) {
    if (result.valid && result.active) activeIds.push(result.id);
    else inactiveIds.push(result.id);
  }
  return { activeIds, inactiveIds };
}
