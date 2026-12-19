import { expect, test } from "nsh/test";
import {
  locateFraction,
  plainText,
  prepareChapterSegments,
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
