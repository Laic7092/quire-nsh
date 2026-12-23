import { applyReplaceRules, fetchRssArticles, fetchRssContent } from "./engine";
import { bodyToHtml } from "./body";
import { loadReplaceRules } from "./replace";
import { normalizeSearchText } from "./search";
import { loadRssSources, rssSortCategories } from "./sources";
import type {
  ExploreCategory,
  RssArticle,
  RssPage,
  RssSourceEntry,
} from "./types";

export interface RssSearchHit {
  source: RssSourceEntry;
  article: RssArticle;
}

export interface RssSearchProgress {
  total: number;
  done: number;
  failed: number;
}

export async function searchRssSources(
  query: string,
  shouldStop: () => boolean,
  onBatch?: (batch: RssSearchHit[], progress: RssSearchProgress) => void,
): Promise<{ hits: RssSearchHit[]; failed: number; done: number; total: number }> {
  const active = (await loadRssSources()).filter((source) => source.enabled);
  const key = normalizeSearchText(query);
  const hits: RssSearchHit[] = [];
  const seen = new Set<string>();
  let failed = 0;
  let completed = 0;
  const next = { index: 0 };
  const worker = async () => {
    while (!shouldStop()) {
      const index = next.index++;
      const source = active[index];
      if (!source) return;
      let batch: RssSearchHit[] = [];
      try {
        const sort = rssSortCategories(source)[0]?.url ?? "";
        const page = await fetchRssArticles(source.json, sort);
        if (!shouldStop()) {
          batch = [];
          for (const article of page.articles) {
            const haystack = normalizeSearchText(
              `${article.title ?? ""} ${article.description ?? ""}`,
            );
            if (!haystack.includes(key)) continue;
            const id = `${source.id}|${article.link || article.title}`;
            if (seen.has(id)) continue;
            seen.add(id);
            const hit = { source, article };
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
  return { hits, failed, done: completed - failed, total: active.length };
}

export function rssCategoriesFor(source: RssSourceEntry): ExploreCategory[] {
  return rssSortCategories(source);
}

export async function loadRssArticles(
  source: RssSourceEntry,
  sortUrl = "",
): Promise<RssPage> {
  return fetchRssArticles(source.json, sortUrl);
}

export async function loadRssArticleContent(
  source: RssSourceEntry,
  article: RssArticle,
): Promise<string> {
  const raw = await fetchRssContent(source.json, article);
  const rules = (await loadReplaceRules()).filter((rule) => rule.isEnabled);
  if (rules.length === 0) return raw;
  return applyReplaceRules(
    raw,
    JSON.stringify(rules),
    JSON.stringify({
      bookName: article.title ?? "",
      bookUrl: article.link ?? "",
      sourceUrl: source.url,
    }),
    "content",
  );
}

export function rssContentHtml(raw: string): string {
  return bodyToHtml(raw);
}
