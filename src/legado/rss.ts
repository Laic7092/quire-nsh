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

export function rssContentHtml(raw: string): string {
  return bodyToHtml(raw);
}
