// Discover-page categories and their books, via the Legado engine.

import { exploreSourcePage } from "./engine";
import { sourceExploreCategories } from "./sources";
import type {
  BookSourceEntry,
  ExploreCategory,
  SourceBook,
  SourceSearchHit,
} from "./types";

export function categoriesFor(source: BookSourceEntry): ExploreCategory[] {
  return sourceExploreCategories(source);
}

export async function loadExplorePage(
  source: BookSourceEntry,
  category: ExploreCategory,
  page: number,
): Promise<SourceSearchHit[]> {
  const list = await exploreSourcePage(source.json, category.url, "", page);
  return list
    .map((book: SourceBook) => ({ ...book, sourceId: source.id, sourceName: source.name }))
    .filter((book) => !!book.name && !!book.bookUrl);
}
