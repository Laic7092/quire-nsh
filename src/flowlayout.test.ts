import { expect, test } from "nsh/test";
import { parseChapter } from "./htmlcss";
import { computeStyledChapter } from "./docstyle";
import { unpackChapterCss } from "./chaptercss";
import {
  buildFlow,
  computeFlowLayout,
  paginateFlow,
  pageIndexAtY,
  yOfAnchor,
  yOfBlockOffset,
  type TextMeasure,
} from "./flowlayout";
import { PALETTES } from "./theme";
import { DEFAULT_SETTINGS, type ReaderSettings } from "./types";

function settings(patch: Partial<ReaderSettings> = {}): ReaderSettings {
  return { ...DEFAULT_SETTINGS, ...patch };
}

function layoutOf(
  html: string,
  width: number,
  patch: Partial<ReaderSettings> = {},
  annotations: any[] = [],
  fakeMeasures?: (plain: string, width: number, size: number, lineHeight: number) => TextMeasure,
) {
  const unpacked = unpackChapterCss(html);
  const parsed = parseChapter(unpacked.html);
  const s = settings(patch);
  const sheets = [
    ...unpacked.sheets,
    ...parsed.sources
      .filter((source): source is Extract<typeof source, { kind: "inline" }> => source.kind === "inline")
      .map((source) => source.text),
  ];
  const styled = computeStyledChapter(
    parsed.root,
    sheets,
    { fontSize: s.fontSize, lineHeight: s.lineHeight, paragraphSpacing: s.paragraphSpacing },
    PALETTES.light,
    { width, height: 600, colorScheme: "light" },
  );
  const flow = buildFlow(styled.body, {
    width,
    settings: s,
    palette: PALETTES.light,
    annotations,
    chapter: 0,
    imageSizes: new Map(),
  });
  const measured = new Map<string, TextMeasure>();
  for (const request of flow.measures) {
    const size = typeof request.textStyle.fontSize === "number" ? request.textStyle.fontSize : 16;
    const lh = typeof request.textStyle.lineHeight === "number" ? request.textStyle.lineHeight : size * 1.4;
    const text = request.plain;
    const indent = typeof request.textStyle.textIndent === "number" ? request.textStyle.textIndent : 0;
    const perLine = Math.max(1, Math.floor((request.width - indent) / size));
    const lines = [];
    for (let at = 0; at < Math.max(1, text.length); at += perLine) {
      const chunk = text.slice(at, at + perLine);
      lines.push({
        text: chunk,
        x: 0,
        y: lines.length * lh,
        width: request.width,
        height: lh,
      });
      if (lines.length > 500) break;
    }
    const fake = fakeMeasures?.(text, request.width, size, lh);
    measured.set(request.id, fake ?? { lines, height: lines.length * lh });
  }
  const layout = computeFlowLayout(flow, measured, s);
  return { flow, layout, settings: s };
}

test("computed styles keep the box model, headings and text-indent", () => {
  const html = `<html><head><style>
    body { margin: 0; font-family: serif; }
    h2 { font-size: 1.5em; margin: 10px 0 8px; }
    p { margin: 0 0 6px; padding: 2px 4px; border-left: 3px solid #888; background-color: #eee; text-indent: 2em; text-align: justify; line-height: 1.5; }
    .box { width: 60%; padding: 8px; background: #ddd; }
  </style></head><body>
    <h2>标题</h2>
    <p class="box">正文段落。</p>
    <p>第二段。</p>
  </body></html>`;
  const { layout } = layoutOf(html, 300);
  const heading = [...layout.texts.values()][0];
  const paragraph = [...layout.texts.values()][1];
  const second = [...layout.texts.values()][2];
  expect(Math.abs(heading.style.fontSize - 17 * 1.5)).toBeLessThan(0.2);
  expect(heading.style.fontWeight).toBe(700);
  expect(paragraph.style.color).toBeTruthy();
  // First-line indent is applied to the measured style.
  expect(paragraph.x).toBeGreaterThan(0);
  // The p box has padding + border; its background box is drawn.
  expect(layout.boxes.size).toBeGreaterThan(0);
  expect(second.y).toBeGreaterThan(paragraph.y + paragraph.height);
});

test("reader font size and line height scale the whole book", () => {
  const html = `<style>body{margin:0} h1{font-size:2em} p{font-size:16px;line-height:1.5;margin:0}</style><body><h1>Title</h1><p>Body text</p></body>`;
  const small = layoutOf(html, 300, { fontSize: 15, lineHeight: 1.5 });
  const large = layoutOf(html, 300, { fontSize: 24, lineHeight: 2 });
  const smallP = [...small.layout.texts.values()][1];
  const largeP = [...large.layout.texts.values()][1];
  expect(largeP.style.fontSize).toBeGreaterThan(smallP.style.fontSize * 1.4);
  expect(Math.abs(largeP.style.lineHeight - largeP.style.fontSize * 2)).toBeLessThan(0.2);
});

test("paragraph spacing setting applies below paragraphs", () => {
  const html = `<p>one</p><p>two</p>`;
  const none = layoutOf(html, 300, { paragraphSpacing: 0 });
  const spaced = layoutOf(html, 300, { paragraphSpacing: 1 });
  const noneTexts = [...none.layout.texts.values()];
  const spacedTexts = [...spaced.layout.texts.values()];
  expect(spacedTexts[1].y - (spacedTexts[0].y + spacedTexts[0].height)).toBeGreaterThan(
    noneTexts[1].y - (noneTexts[0].y + noneTexts[0].height) + 10,
  );
});

test("inline breaks, images and links stay in the paragraph flow", () => {
  const html = `<style>p{margin:0; text-align:center}</style><body><p id="p1">before<br>after <a id="lnk" href="#note">note</a></p><p id="note">the note</p></body>`;
  const { flow, layout } = layoutOf(html, 300);
  // A <br> does not turn the paragraph into an atomic block.
  expect(flow.measures.length).toBe(2);
  const first = [...layout.texts.values()][0];
  expect(first.node.nodes.some((node) => node.type === "br")).toBe(true);
  expect(yOfAnchor(layout, "note")).not.toBeNull();
  const y = yOfBlockOffset(layout, first.id, 8);
  expect(y).toBe(first.y);
});

test("pagination cuts the continuous flow at line boundaries and maps anchors", () => {
  const lines = Array.from({ length: 12 }, (_, i) => `第${i}段内容。`).join("");
  const html = `<style>p{margin:0;font-size:17px}</style><body><p>${lines}</p><p id="target">目标段落</p></body>`;
  const { layout } = layoutOf(html, 170); // ~4 chars per line
  expect(layout.units.length).toBeGreaterThan(4);
  const pages = paginateFlow(layout, 170);
  expect(pages.length).toBeGreaterThan(1);
  for (const page of pages) {
    expect(page.start).toBeGreaterThanOrEqual(0);
    expect(page.height).toBe(170);
  }
  const targetY = yOfAnchor(layout, "target")!;
  const targetPage = pageIndexAtY(pages, targetY);
  expect(pages[targetPage]).toBeTruthy();
  // Every line unit belongs to exactly one page.
  const seen = new Set<number>();
  for (const page of pages) {
    for (let i = page.firstUnit; i < page.endUnit; i += 1) seen.add(i);
  }
  expect(seen.size).toBe(layout.units.length);
});

test("tables lay out cells, borders and can break between rows", () => {
  const html = `<style>table{width:100%;margin:0;border-collapse:collapse} td{padding:4px;border:1px solid #999;width:50%}</style>
  <body><table><tr><td>左上</td><td>右上</td></tr><tr><td>左下</td><td>右下</td></tr></table></body>`;
  const { layout } = layoutOf(html, 300);
  const texts = [...layout.texts.values()];
  expect(texts.length).toBe(4);
  expect(texts[1].x).toBeGreaterThan(texts[0].x);
  expect(texts[2].y).toBeGreaterThan(texts[0].y);
  const rowUnits = layout.units.filter((unit) => unit.label === "row");
  expect(rowUnits.length).toBe(2);
});

test("media queries, :nth-child and @font-face aliases are understood", () => {
  const html = `<head><style>
    @font-face { font-family: "BookSerif"; src: url("font.ttf"); }
    p:nth-child(2) { font-style: italic; }
    @media (max-width: 200px) { p { color: red; } }
  </style></head><body><p>one</p><p>two</p></body>`;
  const unpacked = unpackChapterCss(html);
  const parsed = parseChapter(unpacked.html);
  const sheets = parsed.sources.map((source) => (source.kind === "inline" ? source.text : ""));
  const styled = computeStyledChapter(
    parsed.root,
    sheets,
    { fontSize: 17, lineHeight: 1.75, paragraphSpacing: 0 },
    PALETTES.light,
    { width: 180, height: 600, colorScheme: "light" },
  );
  const ps = styled.body.children.filter((child) => child.type === "element");
  expect(ps[1].style.fontStyle).toBe("italic");
  expect(ps[0].style.color.toLowerCase()).toBe("red");
});

test("highlight annotations are painted as inline spans without changing layout", () => {
  const html = `<p>这是需要高亮的文字和别的。</p>`;
  const ann = [
    { id: "a1", kind: "highlight", chapter: 0, fraction: 0, text: "高亮的文字", createdAt: 1 },
  ];
  const { layout } = layoutOf(html, 340, {}, ann);
  const text = [...layout.texts.values()][0];
  const groups = text.node.nodes;
  expect(JSON.stringify(groups)).toContain("高亮的文字");
});
