import { expect, test } from "nsh/test";
import { parseChapter } from "./htmlcss";
import { computeStyledChapter } from "./docstyle";
import { unpackChapterCss } from "./chaptercss";
import {
  buildFlow,
  computeFlowLayout,
  createFlowLayoutSession,
  paginateFlow,
  pageIndexAtY,
  sliceInlineNodes,
  yOfAnchor,
  yOfBlockOffset,
  type TextMeasure,
} from "./flowlayout";
import { primitivesInRange } from "./FlowRender";
import { PALETTES } from "./theme";
import { readerImageLimits } from "./reading";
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
  imageOptions?: {
    sizes?: Map<string, { width: number; height: number }>;
    maxWidth?: number;
    maxHeight?: number;
  },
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
    imageSizes: imageOptions?.sizes ?? new Map(),
    maxImageWidth: imageOptions?.maxWidth,
    maxImageHeight: imageOptions?.maxHeight,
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

test("selector index preserves classes, ids, combinators, pseudos and variables", () => {
  const html = `<style>
    #book { --accent: #123456; }
    #book .note { color: var(--accent); }
    div p.lead.second { font-weight: 700; }
    p:first-child::before { content: "★"; }
    div p:nth-child(2) { font-style: italic; }
    @media (max-width: 100px) { p { color: red; } }
  </style><body id="book"><div><p class="lead second note">一</p><p class="note">二</p></div></body>`;
  const { layout } = layoutOf(html, 300);
  const texts = [...layout.texts.values()];
  expect(texts[0].node.plain).toBe("★一");
  expect(texts[0].style.color).toBe("#123456");
  expect(texts[0].style.fontWeight).toBe(700);
  expect(texts[1].node.plain).toBe("二");
  expect(texts[1].style.color).toBe("#123456");
  expect(texts[1].style.fontStyle).toBe("italic");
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

test("pages start and end exactly at their own break units", () => {
  const html = `<style>body{margin:0}p{margin:0}h2{margin:0 0 12px;font-size:24px;line-height:40px}</style>
  <body><h2>标题</h2><p id="target">${"正文内容。".repeat(60)}</p><p>尾段。</p></body>`;
  const { layout } = layoutOf(html, 180);
  const pages = paginateFlow(layout, 120, { orphans: 2, widows: 2 });
  expect(pages.length).toBeGreaterThan(1);
  for (const page of pages) {
    const first = layout.units[page.firstUnit];
    const last = layout.units[page.endUnit - 1];
    expect(Math.abs(page.start - first.y)).toBeLessThan(0.01);
    expect(Math.abs(page.end - (last.y + last.height))).toBeLessThan(0.01);
    expect(Math.abs(pageIndexAtY(pages, first.y) - pages.indexOf(page))).toBeLessThan(0.01);
  }
  for (let i = 0; i + 1 < pages.length; i += 1) {
    expect(pages[i + 1].start).toBeGreaterThanOrEqual(pages[i].end - 0.01);
  }
  const targetY = yOfAnchor(layout, "target")!;
  expect(pageIndexAtY(pages, targetY)).toBe(0);
});

test("inline slicing keeps only the requested characters and their styles", () => {
  const html = `<p>abc<strong>def</strong>ghi</p>`;
  const { layout } = layoutOf(html, 300);
  const text = [...layout.texts.values()][0];
  const sliced = sliceInlineNodes(text.node.nodes, 1, 8);
  const rendered = JSON.stringify(sliced);
  expect(rendered).toContain("bc");
  expect(rendered).toContain("def");
  expect(rendered).toContain("g");
  expect(rendered).not.toContain("abc");
  expect(rendered).not.toContain("ghi");
});

test("incremental session lays each block once and matches sync layout", () => {
  const html = `<style>body{margin:0}p{margin:0 0 8px;font-size:17px;line-height:30px}</style>
  <body><p id="a">第一段。</p><p id="b">第二段内容。</p><p id="c">第三段内容，稍微长一点。</p></body>`;
  const unpacked = unpackChapterCss(html);
  const parsed = parseChapter(unpacked.html);
  const s = settings();
  const styled = computeStyledChapter(
    parsed.root,
    unpacked.sheets,
    { fontSize: s.fontSize, lineHeight: s.lineHeight, paragraphSpacing: s.paragraphSpacing },
    PALETTES.light,
    { width: 300, height: 600, colorScheme: "light" },
  );
  const flow = buildFlow(styled.body, {
    width: 300,
    settings: s,
    palette: PALETTES.light,
    annotations: [],
    chapter: 0,
    imageSizes: new Map(),
  });
  const measures = flow.measures.map((request, index) => ({
    id: request.id,
    measure: {
      lines: [
        {
          text: request.plain,
          x: 0,
          y: 0,
          width: request.width,
          height: 30,
          ascender: 24,
          descender: 6,
        },
      ],
      height: 30 + index,
    },
  }));
  const all = new Map(measures.map((item) => [item.id, item.measure]));
  const sync = computeFlowLayout(flow, all, s);

  const session = createFlowLayoutSession(flow, s);
  expect(session.step()).toBe(true);
  expect(session.waitingFor()).toBe(flow.measures[0].id);
  expect(session.snapshot().partial).toBe(true);
  expect(session.step()).toBe(false);

  // A later block may arrive first: it waits until the earlier frontier block.
  session.setMeasure(measures[2].id, measures[2].measure);
  expect(session.step()).toBe(false);
  session.setMeasure(measures[0].id, measures[0].measure);
  expect(session.step()).toBe(true);
  const partial = session.snapshot();
  expect(partial.partial).toBe(true);
  expect(partial.texts.size).toBe(1);
  expect(session.waitingFor()).toBe(flow.measures[1].id);

  session.setMeasure(measures[1].id, measures[1].measure);
  expect(session.step()).toBe(true);
  const final = session.snapshot();
  expect(session.complete()).toBe(true);
  expect(final.partial).toBeUndefined();
  expect(final.height).toBe(sync.height);
  expect(final.units.length).toBe(sync.units.length);
  expect(final.texts.size).toBe(3);
  expect([...final.texts.values()][2].y).toBe([...sync.texts.values()][2].y);

  // Timeout/finish with missing measurements falls back and completes.
  const fallback = createFlowLayoutSession(flow, s);
  fallback.step();
  const done = fallback.finish();
  expect(fallback.complete()).toBe(true);
  expect(done.partial).toBeUndefined();
  expect(done.texts.size).toBe(3);
});

test("scroll window index returns the same primitives as a linear filter", () => {
  const html = `<style>body{margin:0}p{margin:0;line-height:30px}</style><body>${Array.from(
    { length: 40 },
    (_, index) => `<p>第${index}段内容。</p>`,
  ).join("")}</body>`;
  const { layout } = layoutOf(html, 260);
  for (const top of [0, 120, 500, 900, 1500]) {
    const bottom = top + 260;
    const expected = layout.primitives.filter((item) => {
      const height = Math.max(1, item.height);
      return item.y < bottom && item.y + height > top;
    });
    const actual = primitivesInRange(layout.primitives, top, bottom);
    expect(actual.map((item) => item.kind === "text" ? item.id : `${item.x}:${item.y}`)).toEqual(
      expected.map((item) => item.kind === "text" ? item.id : `${item.x}:${item.y}`),
    );
  }
});

test("reader image bounds preserve aspect ratio and completeness", () => {
  const sizes = new Map([
    ["tall.png", { width: 1000, height: 4000 }],
    ["wide.png", { width: 4000, height: 1000 }],
  ]);
  const html = `<style>body{margin:0}p{margin:0}img{display:block}p img{display:inline}</style>
  <body>
    <img id="block" src="tall.png" width="300" height="300">
    <p><img id="inline" src="wide.png"></p>
    <img id="capped" src="wide.png" width="100%">
  </body>`;
  const { layout } = layoutOf(html, 300, {}, [], undefined, {
    sizes,
    maxWidth: 300,
    maxHeight: 216,
  });
  const images = layout.primitives.filter(
    (item): item is Extract<typeof item, { kind: "image" }> => item.kind === "image",
  );
  // Images inside paragraphs are laid out as their own block boxes too, so
  // native Text never has to measure an inline Image.
  expect(images.length).toBe(3);
  const block = images[0];
  expect(block.width).toBeLessThanOrEqual(300.01);
  expect(block.height).toBeLessThanOrEqual(216.01);
  expect(Math.abs(block.width / block.height - 0.25)).toBeLessThan(0.001);
  const inline = images[1];
  expect(inline.width).toBeLessThanOrEqual(300.01);
  expect(inline.height).toBeLessThanOrEqual(216.01);
  expect(Math.abs(inline.width / inline.height - 4)).toBeLessThan(0.001);
  const capped = images[2];
  expect(capped.width).toBeLessThanOrEqual(300.01);
  expect(capped.height).toBeLessThanOrEqual(216.01);
  expect(Math.abs(capped.width / capped.height - 4)).toBeLessThan(0.001);
  for (const text of layout.texts.values()) {
    const raw = JSON.stringify(text.node.nodes);
    expect(raw).not.toContain('"type":"image"');
  }
});

test("paragraph images reserve their height and stay atomic across pages", () => {
  const sizes = new Map([["tall.png", { width: 300, height: 300 }]]);
  const html = `<style>body{margin:0}p{margin:0}img{display:inline-block}</style>
  <body><p>前文</p><p><img src="tall.png"></p><p>后文</p></body>`;
  const { layout } = layoutOf(html, 300, {}, [], undefined, {
    sizes,
    maxWidth: 300,
    maxHeight: 300,
  });
  const image = layout.primitives.find(
    (item): item is Extract<typeof item, { kind: "image" }> => item.kind === "image",
  );
  expect(image).toBeTruthy();
  expect(image!.height).toBeGreaterThan(200);
  expect(layout.height).toBeGreaterThan(image!.height);
  for (const text of layout.texts.values()) {
    expect(JSON.stringify(text.node.nodes)).not.toContain('"type":"image"');
  }
  const pages = paginateFlow(layout, 400);
  const holder = pages.find(
    (page) => page.start <= image!.y + 0.01 && page.end >= image!.y + image!.height - 0.01,
  );
  expect(holder).toBeTruthy();
  for (const page of pages) {
    expect(page.start <= image!.y + 0.01 || page.start >= image!.y + image!.height - 0.01).toBe(true);
  }
});

test("reader image limits derive bounded box from the reading area", () => {
  const limits = readerImageLimits(360, 700);
  expect(limits).toEqual({ maxWidth: 360, maxHeight: 700 });
  const small = readerImageLimits(10, 20);
  expect(small).toEqual({ maxWidth: 10, maxHeight: 20 });
});

test("unmeasured images keep the aspect ratio from their width/height attributes", () => {
  const html = `<style>body{margin:0}img{display:block}</style>
  <body><img src="remote-tall.png" width="600" height="1200"></body>`;
  const { layout } = layoutOf(html, 400, {}, [], undefined, {
    sizes: new Map(),
    maxWidth: 300,
    maxHeight: 600,
  });
  const image = layout.primitives.find(
    (item): item is Extract<typeof item, { kind: "image" }> => item.kind === "image",
  );
  expect(image).toBeTruthy();
  expect(image!.width).toBeLessThanOrEqual(300.01);
  expect(image!.height).toBeLessThanOrEqual(600.01);
  expect(Math.abs(image!.height / image!.width - 2)).toBeLessThan(0.001);
});

test("small inline images stay inline inside their paragraph", () => {
  const sizes = new Map([["icon.png", { width: 16, height: 16 }]]);
  const html = `<style>body{margin:0}p{margin:0}</style>
  <body><p>前文<img src="icon.png">后文</p></body>`;
  const { layout } = layoutOf(html, 300, {}, [], undefined, {
    sizes,
    maxWidth: 300,
    maxHeight: 300,
  });
  expect(layout.texts.size).toBe(1);
  const text = [...layout.texts.values()][0];
  const inlineImages: { width: number; height: number }[] = [];
  const visit = (nodes: any[]) => {
    for (const node of nodes) {
      if (node.type === "image") inlineImages.push({ width: node.width, height: node.height });
      else if (node.type === "group") visit(node.children);
    }
  };
  visit(text.node.nodes);
  expect(inlineImages.length).toBe(1);
  expect(inlineImages[0].width).toBe(16);
  expect(inlineImages[0].height).toBe(16);
  expect(layout.primitives.some((item) => item.kind === "image")).toBe(false);
});
