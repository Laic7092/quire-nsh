import { expect, test } from "nsh/test";
import { findDuplicateBook } from "./dedupe";
import type { BookMeta } from "./types";

function book(patch: Partial<BookMeta>): BookMeta {
  return {
    id: "book-1",
    title: "旧书",
    author: "作者：某人",
    format: "txt",
    chapters: 3,
    addedAt: 0,
    openedAt: 0,
    percent: 0,
    ...patch,
  };
}

test("detects duplicates by content hash, online URL and title/author", () => {
  const byHash = book({ contentHash: "abc123", title: "别的名字", author: "别人" });
  expect(findDuplicateBook([byHash], { title: "新书", author: "新作者", contentHash: "abc123" })).toBe(byHash);
  expect(findDuplicateBook([book({ hash: "cloudhash" })], {
    title: "新书",
    author: "新作者",
    contentHash: "cloudhash",
  })?.id).toBe("book-1");

  const online = book({
    online: { sourceId: "https://source.test", bookUrl: "https://book.test/1" },
    title: "源书",
    author: "源作者",
  });
  expect(
    findDuplicateBook([online], {
      title: "改名",
      author: "改作者",
      online: { sourceId: "https://source.test", bookUrl: "https://book.test/1" },
    }),
  ).toBe(online);

  const sameTitle = book({ title: "星 海", author: "林晚" });
  expect(findDuplicateBook([sameTitle], { title: "星海", author: "作者：林晚" })).toBe(sameTitle);
  expect(findDuplicateBook([sameTitle], { title: "星海", author: "另一个作者" })).toBeUndefined();
});
