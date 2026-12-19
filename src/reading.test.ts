import { expect, test } from "nsh/test";
import {
  copyPlace,
  externalUrl,
  isExternalLink,
  linkDestination,
  placeFromJump,
  placeOf,
} from "./reading";
import type { ChapterInfo } from "./types";

const chapters: ChapterInfo[] = [
  { title: "一", src: "text/one.xhtml" },
  { title: "二", src: "text/two.xhtml" },
];

test("place helpers clamp chapters and keep anchors and search targets", () => {
  const start = placeOf(9, 1.4, chapters.length, { anchor: "note1" });
  expect(start.chapter).toBe(1);
  expect(start.fraction).toBe(1);
  expect(start.anchor).toBe("note1");
  const jump = placeFromJump(
    {
      chapter: -2,
      fraction: -0.5,
      seq: 3,
      anchor: "top",
      target: { blockId: "b2", blockOffset: 4, offset: 10, length: 2, text: "海" },
    },
    chapters.length,
  );
  expect(jump.chapter).toBe(0);
  expect(jump.fraction).toBe(0);
  expect(jump.anchor).toBe("top");
  expect(jump.target?.blockId).toBe("b2");
  const copy = copyPlace(jump);
  expect(copy).toEqual(jump);
  expect(copy).not.toBe(jump);
});

test("link destinations resolve fragments, chapters and external links", () => {
  expect(linkDestination(chapters, 1, "#note2")).toEqual({
    chapter: 1,
    anchor: "note2",
  });
  expect(linkDestination(chapters, 0, "two.xhtml#part")).toEqual({
    chapter: 1,
    anchor: "part",
  });
  expect(linkDestination(chapters, 0, "missing.xhtml")).toBeNull();
  expect(linkDestination(chapters, 0, "https://example.com")).toBeNull();
  // A malformed percent escape in an anchor is kept instead of throwing.
  expect(linkDestination(chapters, 1, "#bad%E0%A4%A")).toEqual({
    chapter: 1,
    anchor: "bad%E0%A4%A",
  });
});

test("external links are limited to schemes the system can open", () => {
  expect(isExternalLink("https://example.com/a")).toBe(true);
  expect(isExternalLink("http://example.com")).toBe(true);
  expect(isExternalLink("mailto:reader@example.com")).toBe(true);
  expect(externalUrl("www.tsdm.net")).toBe("https://www.tsdm.net");
  expect(externalUrl("//example.com/a")).toBe("https://example.com/a");
  expect(isExternalLink("www.tsdm.net")).toBe(true);
  expect(isExternalLink("#note1")).toBe(false);
  expect(isExternalLink("two.xhtml#note1")).toBe(false);
  expect(isExternalLink("javascript:alert(1)")).toBe(false);
});
