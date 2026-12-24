import { expect, test } from "nsh/test";
import { deleteContent, importBook, loadBook } from "./store";
import {
  extractSearchText,
  searchBook,
  type SearchHit,
  type SearchSnapshot,
} from "./search";

async function seed(name: string, text: string) {
  const book = await importBook(name, new TextEncoder().encode(text), []);
  const content = await loadBook(book.id);
  if (!content) throw new Error("book not loaded");
  return { id: book.id, content };
}

test("extracts paragraph blocks and finds case/full-width text with highlights", async () => {
  const { id, content } = await seed(
    "search1.txt",
    [
      "第一章 一",
      "Hello World 船回来了。",
      "aaaa",
      "第二章 二",
      "再次见到 HELLO WORLD；船回来了。",
    ].join("\n"),
  );

  const extracted = extractSearchText(
    "epub",
    "一",
    "<p>first</p><p>second</p>",
  );
  expect(extracted.plain).toBe("first\nsecond");
  expect(extracted.blockList.map((block) => block.id)).toEqual(["b1", "b2"]);

  const hello = await searchBook({
    bookId: id,
    format: "txt",
    chapters: content.chapters,
    query: "hello",
  });
  expect(hello.totalHits).toBe(2);
  expect(hello.hits.map((hit) => hit.chapter)).toEqual([0, 1]);
  expect(hello.hits.map((hit) => hit.matchText)).toEqual(["Hello", "HELLO"]);
  expect(hello.hits[0].snippet).toContain("Hello World");
  expect(hello.hits[0].ranges.length).toBeGreaterThan(0);

  const fullWidth = await searchBook({
    bookId: id,
    format: "txt",
    chapters: content.chapters,
    query: "ＨＥＬＬＯ",
  });
  expect(fullWidth.totalHits).toBe(2);

  const overlap = await searchBook({
    bookId: id,
    format: "txt",
    chapters: content.chapters,
    query: "aa",
  });
  expect(overlap.totalHits).toBe(3);

  const multi = await searchBook({
    bookId: id,
    format: "txt",
    chapters: content.chapters,
    query: "hello 船回来",
  });
  expect(multi.totalHits).toBe(2);
  const ranges = multi.hits.map((hit) => hit.ranges.length);
  expect(ranges.every((count) => count >= 2)).toBe(true);

  const missing = await searchBook({
    bookId: id,
    format: "txt",
    chapters: content.chapters,
    query: "hello 不存在",
  });
  expect(missing.totalHits).toBe(0);
  expect(missing.hits).toHaveLength(0);

  await deleteContent(id);
});

test("reports block ids, truncation and cancellation", async () => {
  const lines: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    lines.push(`第${index + 1}章`, `关键词 段落${index}`);
  }
  const { id, content } = await seed("search2.txt", lines.join("\n"));

  const limited = await searchBook({
    bookId: id,
    format: "txt",
    chapters: content.chapters,
    query: "关键词",
    limit: 3,
  });
  expect(limited.totalHits).toBe(3);
  expect(limited.hits).toHaveLength(3);
  expect(limited.truncated).toBe(true);
  expect(limited.hits[0].blockId).toBe("b2");
  expect(limited.hits[0].blockOffset).toBe(0);
  expect(limited.done).toBe(true);

  let cancel = false;
  const updates: SearchSnapshot[] = [];
  const cancelled = await searchBook({
    bookId: id,
    format: "txt",
    chapters: content.chapters,
    query: "关键词",
    isCancelled: () => cancel,
    onUpdate: (snapshot) => {
      updates.push(snapshot);
      if (snapshot.searchedChapters >= 4) cancel = true;
    },
  });
  expect(cancelled.cancelled).toBe(true);
  expect(cancelled.done).toBe(false);
  expect(cancelled.searchedChapters).toBeLessThan(12);
  expect(updates.length).toBeGreaterThan(0);

  const unavailable = await searchBook({
    bookId: "missing-book",
    format: "txt",
    chapters: content.chapters.slice(0, 3),
    query: "关键词",
  });
  expect(unavailable.totalHits).toBe(0);
  expect(unavailable.unavailableChapters).toBe(3);

  await deleteContent(id);
});

test("finds a hit inside the second paragraph and keeps its block offset", async () => {
  const { id, content } = await seed(
    "search3.txt",
    ["第一章 一", "甲段落开头", "这里是乙段落的目标文字，结尾。"].join("\n"),
  );
  const result = await searchBook({
    bookId: id,
    format: "txt",
    chapters: content.chapters,
    query: "目标文字",
  });
  const hit: SearchHit | undefined = result.hits[0];
  expect(result.totalHits).toBe(1);
  expect(hit?.blockId).toBe("b3");
  expect(hit?.blockOffset).toBe(7);
  expect(hit?.fraction).toBeGreaterThan(0);
  expect(hit?.snippet).toContain("目标文字");
  await deleteContent(id);
});

test("keeps the first 100 hits by default and reports truncation", async () => {
  const { id, content } = await seed(
    "search4.txt",
    ["第一章 一", Array.from({ length: 120 }, () => "关键词").join(" ")].join("\n"),
  );
  const result = await searchBook({
    bookId: id,
    format: "txt",
    chapters: content.chapters,
    query: "关键词",
  });
  expect(result.totalHits).toBe(100);
  expect(result.hits).toHaveLength(100);
  expect(result.truncated).toBe(true);
  await deleteContent(id);
});
