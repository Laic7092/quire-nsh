import { expect, test } from "nsh/test";
import {
  encodeStoredMeta,
  parseBookMeta,
  parseReadingProgress,
  parseStoredMeta,
} from "./bookModel";

test("round-trips stored book metadata including paths, fonts and online refs", () => {
  const raw = encodeStoredMeta({
    title: "书",
    author: "作者",
    format: "epub",
    toc: [{ title: "一", chapter: 0 }],
    chapters: [{ title: "一", src: "a.xhtml" }],
    images: [{ key: "k1", mime: "image/png", width: 10, height: 20, path: "img/k1" }],
    fonts: [{ key: "f1", mime: "font/ttf", family: "F", weight: "normal", style: "normal" }],
    cover: { key: "k1", mime: "image/png" },
    online: { sourceId: "s", bookUrl: "https://example.com/book" },
  });
  const parsed = parseStoredMeta(raw);
  expect(parsed?.chapters[0].src).toBe("a.xhtml");
  expect(parsed?.images.k1).toEqual({
    mime: "image/png",
    width: 10,
    height: 20,
    path: "img/k1",
  });
  expect(parsed?.fonts?.[0].family).toBe("F");
  expect(parsed?.online?.sourceId).toBe("s");
});

test("parses shelf book metadata and reading progress defensively", () => {
  expect(parseBookMeta(null)).toBeNull();
  expect(parseBookMeta({ id: "a", title: "书", percent: 999, local: false })).toMatchObject({
    id: "a",
    title: "书",
    percent: 100,
    local: false,
    cloud: false,
  });
  expect(parseBookMeta({ id: "a", title: "书", hash: "h" })?.cloud).toBe(true);
  expect(parseReadingProgress({ chapter: -3, fraction: 2, percent: -1 })).toEqual({
    chapter: 0,
    fraction: 1,
    percent: 0,
    updatedAt: 0,
  });
  expect(parseReadingProgress({})).toBeNull();
});
