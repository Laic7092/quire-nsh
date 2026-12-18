import { expect, test } from "nsh/test";
import { sortShelfBooks } from "./shelf";
import type { BookMeta } from "./types";

function book(id: string, title: string, author: string, openedAt = 0): BookMeta {
  return {
    id,
    title,
    author,
    format: "txt",
    chapters: 1,
    addedAt: 1,
    openedAt,
    percent: 0,
  };
}

test("sorts by recent, title, author, and keeps manual order", () => {
  const books = [book("c", "C", ""), book("a", "A", "Zed", 10), book("b", "B", "Amy", 20)];
  expect(sortShelfBooks(books, "recent").map((b) => b.id)).toEqual(["b", "a", "c"]);
  expect(sortShelfBooks(books, "title").map((b) => b.id)).toEqual(["a", "b", "c"]);
  expect(sortShelfBooks(books, "author").map((b) => b.id)).toEqual(["b", "a", "c"]);
  expect(sortShelfBooks(books, "manual").map((b) => b.id)).toEqual(["c", "a", "b"]);
});
