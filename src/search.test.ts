import { expect, test } from "nsh/test";
import { deleteContent, saveBook } from "./store";
import {
  extractSearchText,
  searchBook,
  type SearchHit,
  type SearchSnapshot,
} from "./search";
import type { BookContent } from "./types";

function book(id: string, chapters: { title: string; html: string }[]): BookContent {
  return {
    title: id,
    author: "",
    format: "epub",
    chapters,
    toc: chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
  };
}

test("extracts paragraph blocks and finds case/full-width text with highlights", async () => {
  const content = book("search1", [
    { title: "一", html: "<p>Hello World 船回来了。</p><p>aaaa</p>" },
    { title: "二", html: "<p>再次见到 HELLO WORLD；船回来了。</p>" },
  ]);
  await saveBook("search1", content);

  const extracted = extractSearchText(
    "epub",
    "一",
    "<p>first</p><p>second</p>",
  );
  expect(extracted.plain).toBe("first\nsecond");
  expect(extracted.blockList.map((block) => block.id)).toEqual(["b1", "b2"]);

  const hello = await searchBook({
    bookId: "search1",
    format: "epub",
    chapters: content.chapters,
    query: "hello",
  });
  expect(hello.totalHits).toBe(2);
  expect(hello.hits.map((hit) => hit.chapter)).toEqual([0, 1]);
  expect(hello.hits.map((hit) => hit.matchText)).toEqual(["Hello", "HELLO"]);
  expect(hello.hits[0].snippet).toContain("Hello World");
  expect(hello.hits[0].ranges.length).toBeGreaterThan(0);

  const fullWidth = await searchBook({
    bookId: "search1",
    format: "epub",
    chapters: content.chapters,
    query: "ＨＥＬＬＯ",
  });
  expect(fullWidth.totalHits).toBe(2);

  const overlap = await searchBook({
    bookId: "search1",
    format: "epub",
    chapters: content.chapters,
    query: "aa",
  });
  expect(overlap.totalHits).toBe(3);

  const multi = await searchBook({
    bookId: "search1",
    format: "epub",
    chapters: content.chapters,
    query: "hello 船回来",
  });
  expect(multi.totalHits).toBe(2);
  const ranges = multi.hits.map((hit) => hit.ranges.length);
  expect(ranges.every((count) => count >= 2)).toBe(true);

  const missing = await searchBook({
    bookId: "search1",
    format: "epub",
    chapters: content.chapters,
    query: "hello 不存在",
  });
  expect(missing.totalHits).toBe(0);
  expect(missing.hits).toHaveLength(0);

  await deleteContent("search1");
});

test("reports block ids, truncation and cancellation", async () => {
  const chapters = Array.from({ length: 12 }, (_, index) => ({
    title: `第${index + 1}章`,
    html: `<p>关键词 段落${index}</p>`,
  }));
  const content = book("search2", chapters);
  await saveBook("search2", content);

  const limited = await searchBook({
    bookId: "search2",
    format: "epub",
    chapters: content.chapters,
    query: "关键词",
    limit: 3,
  });
  expect(limited.totalHits).toBe(12);
  expect(limited.hits).toHaveLength(3);
  expect(limited.truncated).toBe(true);
  expect(limited.hits[0].blockId).toBe("b1");
  expect(limited.hits[0].blockOffset).toBe(0);
  expect(limited.done).toBe(true);

  let cancel = false;
  const updates: SearchSnapshot[] = [];
  const cancelled = await searchBook({
    bookId: "search2",
    format: "epub",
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
    format: "epub",
    chapters: content.chapters.slice(0, 3),
    query: "关键词",
  });
  expect(unavailable.totalHits).toBe(0);
  expect(unavailable.unavailableChapters).toBe(3);

  await deleteContent("search2");
});

test("finds a hit inside the second paragraph and keeps its block offset", async () => {
  const chapters = [
    { title: "一", html: "<p>甲段落开头</p><p>这里是乙段落的目标文字，结尾。</p>" },
  ];
  const content = book("search3", chapters);
  await saveBook("search3", content);
  const result = await searchBook({
    bookId: "search3",
    format: "epub",
    chapters: content.chapters,
    query: "目标文字",
  });
  const hit: SearchHit | undefined = result.hits[0];
  expect(result.totalHits).toBe(1);
  expect(hit?.blockId).toBe("b2");
  expect(hit?.blockOffset).toBe(7);
  expect(hit?.fraction).toBeGreaterThan(0);
  expect(hit?.snippet).toContain("目标文字");
  await deleteContent("search3");
});

test("keeps the first 100 hits by default and reports truncation", async () => {
  const chapters = [
    {
      title: "一",
      html: `<p>${Array.from({ length: 120 }, () => "关键词").join(" ")}</p>`,
    },
  ];
  const content = book("search4", chapters);
  await saveBook("search4", content);
  const result = await searchBook({
    bookId: "search4",
    format: "epub",
    chapters: content.chapters,
    query: "关键词",
  });
  expect(result.totalHits).toBe(120);
  expect(result.hits).toHaveLength(100);
  expect(result.truncated).toBe(true);
  await deleteContent("search4");
});
