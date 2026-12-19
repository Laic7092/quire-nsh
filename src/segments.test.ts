import { expect, test } from "nsh/test";
import {
  locateFraction,
  plainText,
  prepareChapterSegments,
  prepareChapterSegmentsLazy,
} from "./segments";

test("large chapters split into bounded segments without losing text", () => {
  const html = `<body>${Array.from(
    { length: 120 },
    (_, index) => `<p id="p${index}">长段落${index} 内容测试。</p>`,
  ).join("")}</body>`;
  const prepared = prepareChapterSegments(html);
  expect(prepared.segments.length).toBeGreaterThan(1);
  const all = prepared.segments.map((segment) => plainText(segment)).join(" ");
  for (const index of [0, 1, 40, 80, 119]) {
    expect(all).toContain(`长段落${index}`);
  }
  const anchor = prepared.anchorSegments.get("p119");
  expect(anchor).toBe(prepared.segments.length - 1);
  const middle = locateFraction(prepared, 0.5);
  expect(middle.segment).toBeGreaterThan(0);
  expect(middle.segment).toBeLessThan(prepared.segments.length - 1);
});

test("nested wrappers are cloned around split children", () => {
  const html = `<html><body><div class="chapter">${Array.from(
    { length: 100 },
    (_, index) => `<p>第${index}段。</p>`,
  ).join("")}</div></body></html>`;
  const prepared = prepareChapterSegments(html);
  expect(prepared.segments.length).toBeGreaterThan(1);
  for (const segment of prepared.segments) {
    const htmlNode = segment.children.find((child) => child.tag === "html");
    expect(htmlNode).toBeTruthy();
    const bodyNode = htmlNode!.children.find((child) => child.tag === "body");
    expect(bodyNode).toBeTruthy();
    const wrapper = bodyNode!.children.find((child) => child.tag === "div");
    expect(wrapper).toBeTruthy();
    expect(wrapper!.attrs.class).toBe("chapter");
  }
  const all = prepared.segments.map((segment) => plainText(segment)).join(" ");
  expect(all).toContain("第0段");
  expect(all).toContain("第99段");
});

test("an oversized single paragraph is chunked instead of hung", () => {
  const paragraph = "长文本测试。".repeat(4000);
  const prepared = prepareChapterSegments(`<body><p>${paragraph}</p></body>`);
  expect(prepared.segments.length).toBeGreaterThan(1);
  const all = prepared.segments.map((segment) => plainText(segment)).join("");
  expect(all.length).toBeGreaterThanOrEqual(paragraph.length - 10);
  expect(all).toContain("长文本测试。");
});

test("native splitting keeps styles, entities, anchors and attributes", () => {
  const html = `<style>p{color:red}</style><style media="print">p{color:blue}</style>` +
    `<html><body><div class="book" data-kind="a&amp;b">` +
    `<p id="first">A &amp; B &lt;中&gt; &#x4e2d;</p>` +
    `<p>two &unknown;</p>` +
    `<p id="last">three</p>` +
    `</div></body></html>`;
  const prepared = prepareChapterSegments(html);
  expect(prepared.sheets.length).toBe(1);
  expect(prepared.sheets[0]).toContain("p{color:red}");
  expect(prepared.anchorSegments.get("first")).toBe(0);
  expect(prepared.anchorSegments.get("last")).toBe(0);
  const root = prepared.segments[0];
  const htmlNode = root.children.find((child) => child.tag === "html");
  const bodyNode = htmlNode!.children.find((child) => child.tag === "body");
  const wrapper = bodyNode!.children.find((child) => child.tag === "div");
  expect(wrapper!.attrs["data-kind"]).toBe("a&b");
  const text = plainText(root);
  expect(text).toContain("A & B <中> 中");
  expect(text).toContain("two &unknown;");
});

test("split plans can still materialize segments after native cache eviction", () => {
  const html = `<body>${Array.from(
    { length: 100 },
    (_, index) => `<p id="p${index}">长段落${index} 内容测试。</p>`,
  ).join("")}</body>`;
  const first = prepareChapterSegments(html);
  for (let index = 0; index < 55; index += 1) {
    prepareChapterSegments(`<body><p>小${index}</p></body>`);
  }
  expect(plainText(first.segments[0])).toContain("长段落0");
  expect(plainText(first.segments[first.segments.length - 1])).toContain("长段落99");
});

test("lazy flat plans generate segments on demand and keep styles and anchors", () => {
  const html = `<style>p{color:red}</style><h2>标题</h2>` + Array.from(
    { length: 160 },
    (_, index) => `<p id="p${index}">第${index}段 内容测试。</p>`,
  ).join("");
  const lazy = prepareChapterSegmentsLazy(html);
  expect(lazy.sheets[0]).toContain("p{color:red}");
  expect(lazy.stream).toBeTruthy();
  expect(lazy.segments.length).toBe(1);
  expect(plainText(lazy.segments[0])).toContain("第0段");

  let guard = 0;
  while (lazy.stream!.hasMore() && guard < 200) {
    expect(lazy.stream!.ensure(lazy.segments.length)).toBe(true);
    guard += 1;
  }
  const all = lazy.segments.map((segment) => plainText(segment)).join(" ");
  expect(all).toContain("第159段");
  expect(lazy.anchorSegments.get("p159")).toBe(lazy.segments.length - 1);

  const full = prepareChapterSegments(html);
  expect(lazy.segments.length).toBe(full.segments.length);
  expect(plainText(lazy.segments[lazy.segments.length - 1])).toContain("第159段");
});
