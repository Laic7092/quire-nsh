import { expect, test } from "nsh/test";
import {
  contentFingerprint,
  fallbackChapterDocument,
  layoutChapterFlow,
} from "./chapterFlow";
import { paginateFlow } from "./flowlayout";
import { nativeSegmentRoot } from "./nativeSegment";
import { prepareChapterWhole } from "./segments";
import { PALETTES } from "./theme";
import { DEFAULT_SETTINGS } from "./types";

const settings = { ...DEFAULT_SETTINGS, fontSize: 18, lineHeight: 1.75 };

test("content fingerprint separates same-length chapters", () => {
  const a = contentFingerprint("第一章 起风了");
  const b = contentFingerprint("第一章 落雨了");
  expect(a).toBe(contentFingerprint("第一章 起风了"));
  expect(a).not.toBe(b);
});

test("fallback chapter still lays out a visible error message", async () => {
  const layout = await layoutChapterFlow({
    document: fallbackChapterDocument("此章节无法显示"),
    chapter: 0,
    width: 320,
    height: 600,
    settings,
    palette: PALETTES.light,
    annotations: [],
    imageSizes: new Map(),
  });
  expect(layout).not.toBeNull();
  const texts = layout!.nativeTextAt?.(0)?.node.plain ?? [...layout!.texts.values()].map((text) => text.node.plain).join("");
  expect(texts).toContain("此章节无法显示");
});

test("native pipeline lays out flat blocks and rich inline markup", async () => {
  const sheets = [
    "body{margin:0}p{margin:0;text-indent:2em;text-align:justify}h2{margin:0 0 1em 0;text-align:left}",
  ];
  const html = `<h2>标题</h2><p>第一段正文。</p><p>第二段正文。</p>`;
  const native = await layoutChapterFlow({
    document: { root: nativeSegmentRoot(html), sheets },
    chapter: 0,
    width: 320,
    height: 600,
    settings,
    palette: PALETTES.light,
    annotations: [],
    imageSizes: new Map(),
  });
  expect(native).not.toBeNull();
  expect(native!.nativeTextAt?.(0)).toBeTruthy();
  expect(native!.nativeTextAt?.(1)?.node.plain).toBe("第一段正文。");
  expect(native!.height).toBeGreaterThan(0);
  expect(native!.pages).toBeTruthy();
  expect(native!.pages!.length).toBeGreaterThan(0);
  const firstPage = native!.pages![0];
  expect(firstPage.nativePage).toBeTruthy();
  expect(firstPage.nativePage![0]).toBe(0);
  expect(firstPage.nativePage![1]).toBe(0);
  expect(firstPage.nativePage![2]).toBe(0);
  const firstText = native!.nativeTextAt!(firstPage.nativePage![0])!;
  expect(firstText.node.plain).toBe("标题");

  const rich = await layoutChapterFlow({
    document: {
      root: nativeSegmentRoot(
        `<style>p{margin:0}.box{background:#eee;padding:4px}</style>` +
          `<p>前 <strong>后</strong> <a href="#note">链接</a></p>` +
          `<div class="box">盒子</div>`,
      ),
      sheets: ["p{margin:0}.box{background:#eee;padding:4px}"],
    },
    chapter: 0,
    width: 320,
    height: 600,
    settings,
    palette: PALETTES.light,
    annotations: [],
    imageSizes: new Map(),
  });
  expect(rich).not.toBeNull();
  const paragraphs = [...rich!.texts.values()];
  expect(paragraphs.map((item) => item.node.plain).join("|")).toContain("前 后 链接");
  const linkNodes = paragraphs[0]?.node.nodes ?? [];
  expect(JSON.stringify(linkNodes)).toContain("\"href\":\"#note\"");
  expect(rich!.boxes.size).toBeGreaterThan(0);
  expect(paginateFlow(rich!, 600).length).toBeGreaterThan(0);
});

test("native pipeline paginates long rich chapters and highlights annotations", async () => {
  const html = `<p>${"中间内容。".repeat(300)}</p>`;
  const layout = await layoutChapterFlow({
    document: { root: nativeSegmentRoot(html), sheets: [] },
    chapter: 1,
    width: 320,
    height: 400,
    settings,
    palette: PALETTES.light,
    annotations: [
      {
        id: "n1",
        kind: "note",
        chapter: 1,
        fraction: 0.2,
        text: "中间内容",
        note: "记一下",
        createdAt: 1,
      },
    ],
    imageSizes: new Map(),
  });
  expect(layout).not.toBeNull();
  expect(layout!.pages!.length).toBeGreaterThan(1);
  const first = [...layout!.texts.values()][0];
  expect(JSON.stringify(first.node.nodes)).toContain("\"highlight\"");
});

test("paged whole-chapter plan has no artificial gaps at segment boundaries", async () => {
  const html = `<html><body>${Array.from(
    { length: 600 },
    (_, index) =>
      `<p>第${index}段 海风一直吹着，船一直往前。船上的灯亮了一夜，天亮时才慢慢暗下去。</p>`,
  ).join("")}</body></html>`;
  const prepared = prepareChapterWhole(html);
  expect(prepared.segments.length).toBe(1);
  const pageHeight = 500;
  const layout = await layoutChapterFlow({
    document: { root: prepared.segments[0], sheets: prepared.sheets },
    chapter: 0,
    width: 350,
    height: pageHeight,
    settings,
    palette: PALETTES.light,
    annotations: [],
    imageSizes: new Map(),
  });
  expect(layout).not.toBeNull();
  const pages = layout!.pages!;
  expect(pages.length).toBeGreaterThan(20);
  // Every page except the chapter's last one should be filled to the page
  // height (within normal line/orphan slack), not cut at a 3200-char segment.
  for (const page of pages.slice(0, -1)) {
    expect((page.end - page.start) / pageHeight).toBeGreaterThan(0.8);
  }
});
