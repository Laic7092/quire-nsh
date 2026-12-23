import { exploreSourcePage } from "./engine";
import { sourceExploreCategories, sourceTypeOf } from "./sources";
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
    .map((book: SourceBook) => ({
      ...book,
      sourceId: source.id,
      sourceName: source.name,
      sourceType: sourceTypeOf(source),
    }))
    .filter((book) => !!book.name && !!book.bookUrl);
}
