import { expect, test } from "nsh/test";
import { parseEpub } from "./epub";
import { parseTxt } from "./txt";
import { decodeBytes, decodeGbk, htmlToText, resolvePath } from "./text";
import { SAMPLE_EPUB_BASE64 } from "./fixtures/sample-epub";

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

test("decodes GBK text without the platform knowing it", () => {
  // "你好，世界" in GBK
  const bytes = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3, 0xa3, 0xac, 0xca, 0xc0, 0xbd, 0xe7]);
  expect(decodeGbk(bytes)).toBe("你好，世界");
  expect(decodeBytes(bytes).text).toBe("你好，世界");
});

test("decodes UTF-8 with and without a BOM, and UTF-16", () => {
  const utf8 = new TextEncoder().encode("风从海上来");
  expect(decodeBytes(utf8)).toEqual({ text: "风从海上来", encoding: "utf-8" });

  const bom = new Uint8Array(utf8.length + 3);
  bom.set([0xef, 0xbb, 0xbf]);
  bom.set(utf8, 3);
  expect(decodeBytes(bom)).toEqual({ text: "风从海上来", encoding: "utf-8" });

  const utf16 = new Uint8Array([0xff, 0xfe, 0x60, 0x4f, 0x0a, 0x00]);
  expect(decodeBytes(utf16).text).toBe("你\n");

  const utf16be = new Uint8Array([0xfe, 0xff, 0x4f, 0x60, 0x00, 0x0a]);
  expect(decodeBytes(utf16be).text).toBe("你\n");
});

test("splits a TXT novel into chapters", () => {
  const text = [
    "星海拾遗",
    "",
    "第一章 出发",
    "",
    "他推开门，风灌了进来。",
    "外面在下雨。",
    "",
    "第二章 归来",
    "雨停了。",
    "",
    "番外 一封信",
    "见字如面。",
  ].join("\r\n");
  const book = parseTxt(text, "星海拾遗");
  expect(book.title).toBe("星海拾遗");
  expect(book.format).toBe("txt");
  expect(book.chapters).toHaveLength(3);
  expect(book.chapters[0].title).toBe("第一章 出发");
  expect(book.chapters[0].html).toContain("<p>他推开门，风灌了进来。</p>");
  expect(book.chapters[0].html).not.toContain("星海拾遗");
  expect(book.chapters[2].title).toBe("番外 一封信");
  expect(book.toc).toHaveLength(3);
});

test("chunks a TXT without chapter headings", () => {
  const paragraph = "风从海上来，吹了很多年。";
  const lines: string[] = [];
  while (lines.join("").length < 25000) lines.push(paragraph);
  const book = parseTxt(lines.join("\n"), "无题");
  expect(book.chapters.length).toBeGreaterThan(1);
  expect(book.chapters[0].title).toBe("第 1 节");
  expect(book.chapters[0].html.length).toBeGreaterThan(1000);
});

test("drops the banners a book site left in a TXT", () => {
  const text = [
    "==============================",
    "更多精校小说尽在知轩藏书下载：https://zxcs.zip/",
    "==============================",
    "第一章 起风",
    "风从海上来。",
  ].join("\n");
  const book = parseTxt(text, "书");
  expect(book.chapters).toHaveLength(1);
  expect(book.chapters[0].html).not.toContain("zxcs");
  expect(book.chapters[0].html).toContain("风从海上来");
});

test("keeps a preface before the first chapter", () => {
  const text = ["这是一段很长的前言。".repeat(30), "第一章 开始", "正文。"].join("\n");
  const book = parseTxt(text, "书");
  expect(book.chapters[0].title).toBe("前言");
  expect(book.chapters[1].title).toBe("第一章 开始");
});

test("parses an EPUB 3 book", async () => {
  const book = await parseEpub(bytesOf(SAMPLE_EPUB_BASE64), "fallback");
  expect(book.title).toBe("星海拾遗");
  expect(book.author).toBe("林晚");
  expect(book.format).toBe("epub");
  expect(book.chapters).toHaveLength(2);
  expect(book.chapters[0].title).toBe("第一章 出发");
  expect(book.chapters[0].html).toContain("风");
  expect(book.chapters[0].html).toContain("quire-img:");
  expect(book.images?.length).toBeGreaterThan(0);
  expect(book.cover?.mime).toBe("image/png");
  expect(book.images?.some((image) => image.key === book.cover?.key)).toBe(true);
  expect(book.chapters[0].html).not.toContain("<script");
  expect(book.chapters[0].html).not.toContain("<style");
  expect(book.chapters[0].html).not.toContain("missing.png");
  expect(book.chapters[1].html).not.toContain("<img");
  expect(book.chapters[0].src).toBe("OEBPS/text/ch1.xhtml");
  expect(book.toc).toEqual([
    { title: "第一章 出发", chapter: 0 },
    { title: "第二章 归来", chapter: 1 },
  ]);
});

test("resolves paths inside an archive", () => {
  expect(resolvePath("OEBPS/text/ch1.xhtml", "../images/a.png")).toBe("OEBPS/images/a.png");
  expect(resolvePath("OEBPS/content.opf", "text/ch2.xhtml#top")).toBe("OEBPS/text/ch2.xhtml");
  expect(resolvePath("content.opf", "./images/a%20b.png")).toBe("images/a b.png");
  expect(resolvePath("a/b.xhtml", "https://example.com/x.png")).toBe("https://example.com/x.png");
});

test("strips markup out of titles", () => {
  expect(htmlToText("<p>第一 <em>章</em>&nbsp;出发</p>")).toBe("第一 章 出发");
  expect(htmlToText("&amp;&lt;&#65;")).toBe("&<A");
});
