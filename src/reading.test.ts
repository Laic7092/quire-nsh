import { expect, test } from "nsh/test";
import {
  externalUrl,
  isExternalLink,
  linkDestination,
} from "./reading";
import type { ChapterInfo } from "./types";

const chapters: ChapterInfo[] = [
  { title: "一", src: "text/one.xhtml" },
  { title: "二", src: "text/two.xhtml" },
];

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
