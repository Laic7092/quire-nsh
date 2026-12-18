// RSS subscriptions: article lists, next pages and article bodies.

import { fetchRssArticles, fetchRssContent } from "./engine";
import { bodyToHtml } from "./body";
import type {
  ExploreCategory,
  RssArticle,
  RssPage,
  RssSourceEntry,
} from "./types";
import { rssSortCategories } from "./sources";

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
  return fetchRssContent(source.json, article);
}

/** The engine returns whatever ruleContent yields; render HTML or plain text alike. */
export function rssContentHtml(raw: string): string {
  return bodyToHtml(raw);
}
