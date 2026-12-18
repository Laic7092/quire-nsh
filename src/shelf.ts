// The order the shelf shows books in: the display menu's four choices.

import type { BookMeta, ShelfSort } from "./types";

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The shelf's books in chosen order; "manual" keeps the shelf's own order. */
export function sortShelfBooks(books: BookMeta[], sort: ShelfSort): BookMeta[] {
  if (sort === "manual") return books;
  if (sort === "title") {
    return [...books].sort((a, b) => byText(a.title, b.title));
  }
  if (sort === "author") {
    return [...books].sort((a, b) => {
      const aa = a.author.trim();
      const bb = b.author.trim();
      if (!aa !== !bb) return aa ? -1 : 1;
      const byAuthor = byText(aa, bb);
      if (byAuthor !== 0) return byAuthor;
      return byText(a.title, b.title);
    });
  }
  return [...books].sort((a, b) => {
    const ra = a.openedAt || 0;
    const rb = b.openedAt || 0;
    if (ra !== rb) return rb - ra;
    return byText(a.title, b.title);
  });
}
