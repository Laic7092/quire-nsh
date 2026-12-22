import { expect, test } from "nsh/test";
import { chapterImageSources, parseEpub } from "./epub";
import { inlineSvgImages, prepareChapter } from "./chapterPipeline";
import { imageKey } from "./imageSize";
import { parseTxt } from "./txt";
import { decodeBytes, decodeGbk, htmlToText, resolveHref, resolvePath } from "./text";
import { SAMPLE_EPUB_BASE64 } from "./fixtures/sample-epub";

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function storedZip(files: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(text);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    chunks.push(local, data);

    const dir = new Uint8Array(46 + nameBytes.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0, true);
    dv.setUint16(10, 0, true);
    dv.setUint32(16, 0, true);
    dv.setUint32(20, data.length, true);
    dv.setUint32(24, data.length, true);
    dv.setUint16(28, nameBytes.length, true);
    dv.setUint16(30, 0, true);
    dv.setUint16(32, 0, true);
    dv.setUint32(42, offset, true);
    dir.set(nameBytes, 46);
    central.push(dir);
    offset += local.length + data.length;
  }
  const dirSize = central.reduce((sum, item) => sum + item.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  const total = offset + dirSize + eocd.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of [...chunks, ...central, eocd]) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function epubFiles(kind: "nav" | "ncx"): Record<string, string> {
  const chapter = `<?xml version="1.0"?><html><body><p>正文。</p><p id="part">第一部分。</p><p id="note">注释。</p></body></html>`;
  const container = `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  if (kind === "nav") {
    return {
      mimetype: "application/epub+zip",
      "META-INF/container.xml": container,
      "OEBPS/content.opf": `<?xml version="1.0"?><package version="3.0"><metadata><dc:title>锚点书</dc:title></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      "OEBPS/nav.xhtml": `<html><body><nav epub:type="toc"><ol><li><a href="text/one.xhtml#part">第一部分</a></li><li><a href="text/one.xhtml#note">注释</a></li></ol></nav></body></html>`,
      "OEBPS/text/one.xhtml": chapter,
    };
  }
  return {
    mimetype: "application/epub+zip",
    "META-INF/container.xml": container,
    "OEBPS/content.opf": `<?xml version="1.0"?><package version="2.0"><metadata><dc:title>锚点书</dc:title></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/></spine></package>`,
    "OEBPS/toc.ncx": `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><docTitle><text>锚点书</text></docTitle><navMap><navPoint id="a"><navLabel><text>第一部分</text></navLabel><content src="text/one.xhtml#part"/></navPoint><navPoint id="b"><navLabel><text>注释</text></navLabel><content src="text/one.xhtml#note"/></navPoint></navMap></ncx>`,
    "OEBPS/text/one.xhtml": chapter,
  };
}

test("decodes GBK text without the platform knowing it", () => {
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
  expect(book.chapters[0].html).toContain("<script");
  expect(book.chapters[0].html).toContain("<style");
  expect(book.chapters[0].html).toContain('src="../images/dot.png"');
  expect(book.chapters[0].html).not.toContain("quire-img:");
  expect(book.chapters[0].css).toBe("p{color:red}");
  expect(book.chapters[1].html).toContain("../images/missing.png");
  expect(book.images?.length).toBeGreaterThan(0);
  expect(book.images?.every((image) => image.width === 1 && image.height === 1)).toBe(true);
  expect(book.cover?.mime).toBe("image/png");
  expect(book.cover?.width).toBe(1);
  expect(book.cover?.height).toBe(1);
  expect(book.images?.some((image) => image.key === book.cover?.key)).toBe(true);
  expect(book.chapters[0].src).toBe("OEBPS/text/ch1.xhtml");
  expect(book.toc).toEqual([
    { title: "第一章 出发", chapter: 0 },
    { title: "第二章 归来", chapter: 1, anchor: "sec2" },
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

test("keeps fragments in EPUB 3 navigation and EPUB 2 NCX table of contents", async () => {
  for (const kind of ["nav", "ncx"] as const) {
    const book = await parseEpub(storedZip(epubFiles(kind)), "fallback");
    expect(book.title).toBe("锚点书");
    expect(book.toc).toEqual([
      { title: "第一部分", chapter: 0, anchor: "part" },
      { title: "注释", chapter: 0, anchor: "note" },
    ]);
  }
  expect(resolveHref("OEBPS/nav.xhtml", "#top")).toBe("OEBPS/nav.xhtml#top");
  expect(resolveHref("OEBPS/nav.xhtml", "text/a.xhtml#n%201")).toBe("OEBPS/text/a.xhtml#n%201");
});

test("imports a valid EPUB saved with a wrapper prefix", async () => {
  const sample = bytesOf(SAMPLE_EPUB_BASE64);
  const prefix = new TextEncoder().encode("------WebKitFormBoundary\r\nContent-Disposition: form-data\r\n\r\n");
  const prefixed = new Uint8Array(prefix.length + sample.length);
  prefixed.set(prefix);
  prefixed.set(sample, prefix.length);
  const book = await parseEpub(prefixed, "fallback");
  expect(book.title).toBe("星海拾遗");
  expect(book.chapters).toHaveLength(2);
});

test("rewrites SVG image references and inlines SVGs after resolution", () => {
  const chapter = "OEBPS/text/cover.xhtml";
  const source = "OEBPS/images/cover.jpg";
  const key = imageKey(source);
  const html = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 600 800"><image width="600" height="800" xlink:href="../images/cover.jpg"/></svg>`;
  expect(chapterImageSources(html, chapter)).toEqual([{ path: source, mime: "image/jpeg" }]);
  const prepared = prepareChapter(html, null, chapter, {
    [key]: { mime: "image/jpeg", width: 600, height: 800 },
  });
  expect(prepared.html).toContain(`xlink:href="quire-img:${key}"`);
  const resolved = prepared.html.replace(`quire-img:${key}`, "data:image/jpeg;base64,AA==");
  const inlined = inlineSvgImages(resolved);
  expect(inlined).toContain('<img src="data:image/svg+xml;base64,');
  expect(inlined).not.toContain("<svg");
});

test("inlines arbitrary inline SVGs without dropping their content", () => {
  const html = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="red"/></svg>';
  const inlined = inlineSvgImages(html);
  expect(inlined).toContain('<img src="data:image/svg+xml;base64,');
  expect(inlined).toContain('width="24"');
  expect(inlined).toContain('height="24"');
  expect(inlined).not.toContain("<svg");
});
