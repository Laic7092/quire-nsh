import { expect, test } from "nsh/test";
import {
  buildChapterFlow,
  chapterDocument,
  contentFingerprint,
  fallbackChapterDocument,
  layoutChapterFlow,
  parseChapterDocument,
  styleChapter,
} from "./chapterFlow";
import { paginateFlow } from "./flowlayout";
import { nativeSegmentRoot } from "./nativeSegment";
import { PALETTES } from "./theme";
import { DEFAULT_SETTINGS } from "./types";

const settings = { ...DEFAULT_SETTINGS, fontSize: 18, lineHeight: 1.75 };

test("chapter parsing folds linked and inline stylesheets into one list", () => {
  const document = parseChapterDocument(
    `<style>p{color:red}</style><body><p style="margin:0">正文</p></body>`,
  );
  const styled = styleChapter(document, {
    settings,
    palette: PALETTES.light,
    width: 320,
    height: 600,
  });
  const paragraph = styled.body.children.find(
    (node) => node.type === "element" && node.tag === "p",
  );
  expect(paragraph).toBeTruthy();
  expect(paragraph!.type === "element" && paragraph!.style.color.toLowerCase()).toBe("red");
});

test("content fingerprint separates same-length chapters", () => {
  const a = contentFingerprint("第一章 起风了");
  const b = contentFingerprint("第一章 落雨了");
  expect(a).toBe(contentFingerprint("第一章 起风了"));
  expect(a).not.toBe(b);
});

test("fallback chapter still lays out a visible error message", () => {
  const styled = styleChapter(fallbackChapterDocument("此章节无法显示"), {
    settings,
    palette: PALETTES.light,
    width: 320,
    height: 600,
  });
  const flow = buildChapterFlow({
    styled,
    width: 320,
    height: 600,
    settings,
    palette: PALETTES.light,
    annotations: [],
    chapter: 0,
    imageSizes: new Map(),
  });
  expect(flow.measures.map((request) => request.plain).join("")).toContain("此章节无法显示");
});

test("TXT chapters get their title heading in the shared document", () => {
  const document = chapterDocument("txt", "第一章 起风", "<p>风从海上来。</p>");
  expect(document.sheets.length).toBeGreaterThan(0);
  const styled = styleChapter(document, {
    settings,
    palette: PALETTES.light,
    width: 320,
    height: 600,
  });
  const tags = styled.body.children
    .filter((node) => node.type === "element")
    .map((node) => (node.type === "element" ? node.tag : ""));
  expect(tags).toContain("h2");
});

test("shared layout job measures and lays out a chapter", async () => {
  const document = parseChapterDocument("<p>第一段。</p><p>第二段。</p>");
  const measuredIds: string[] = [];
  const layout = await layoutChapterFlow(
    {
      document,
      chapter: 0,
      width: 320,
      height: 600,
      settings,
      palette: PALETTES.light,
      annotations: [],
      imageSizes: new Map(),
    },
    {
      async measure(requests, onResult) {
        const results = new Map();
        for (const request of requests) {
          const result = {
            lines: [
              {
                text: request.plain,
                x: 0,
                y: 0,
                width: request.width,
                height: 24,
                ascender: 19,
                descender: 5,
              },
            ],
            height: 24,
          };
          results.set(request.id, result);
          measuredIds.push(request.id);
          onResult?.(request.id, result);
        }
        return results;
      },
    },
  );
  expect(measuredIds.length).toBeGreaterThan(0);
  expect(layout).not.toBeNull();
  expect(layout!.height).toBeGreaterThan(0);
});

test("shared layout job returns null when measurement is cancelled", async () => {
  const document = parseChapterDocument("<p>会被取消。</p>");
  const layout = await layoutChapterFlow(
    {
      document,
      chapter: 0,
      width: 320,
      height: 600,
      settings,
      palette: PALETTES.light,
      annotations: [],
      imageSizes: new Map(),
    },
    { async measure() { return null; } },
  );
  expect(layout).toBeNull();
});

test("native DOM/CSS/flow pipeline lays out flat blocks and falls back for rich markup", async () => {
  const sheets = [
    "body{margin:0}p{margin:0;text-indent:2em;text-align:justify}h2{margin:0 0 1em 0;text-align:left}",
  ];
  const fakeSink = {
    async measure(requests: readonly { id: string; width: number; textStyle: Record<string, unknown>; plain: string }[]) {
      const results = new Map<string, { lines: { text: string; x: number; y: number; width: number; height: number }[]; height: number }>();
      for (const request of requests) {
        const fontSize = typeof request.textStyle.fontSize === "number" ? request.textStyle.fontSize : 16;
        const lineHeight = typeof request.textStyle.lineHeight === "number" ? request.textStyle.lineHeight : fontSize * 1.4;
        const perLine = Math.max(1, Math.floor(request.width / Math.max(1, fontSize)));
        const lines = [];
        for (let at = 0; at < Math.max(1, request.plain.length); at += perLine) {
          lines.push({
            text: request.plain.slice(at, at + perLine),
            x: 0,
            y: lines.length * lineHeight,
            width: request.width,
            height: lineHeight,
          });
        }
        results.set(request.id, { lines, height: lines.length * lineHeight });
      }
      return results;
    },
  };
  const html = `<h2>标题</h2><p>第一段正文。</p><p>第二段正文。</p>`;
  const native = await layoutChapterFlow(
    {
      document: { root: nativeSegmentRoot(html), sheets },
      chapter: 0,
      width: 320,
      height: 600,
      settings,
      palette: PALETTES.light,
      annotations: [],
      imageSizes: new Map(),
    },
    fakeSink as never,
  );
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

  const js = await layoutChapterFlow(
    {
      document: parseChapterDocument(`<style>${sheets[0]}</style>${html}`),
      chapter: 0,
      width: 320,
      height: 600,
      settings,
      palette: PALETTES.light,
      annotations: [],
      imageSizes: new Map(),
    },
    fakeSink as never,
  );
  expect(js).not.toBeNull();
  expect(Math.abs(native!.height - js!.height)).toBeLessThan(0.01);
  expect(native!.pages!.length).toBe(paginateFlow(js!, 600).length);

  // Inline markup is rejected by the native flat fast path and parsed into a
  // real DOM for the JS engine instead of losing the nested styling.
  const rich = await layoutChapterFlow(
    {
      document: {
        root: nativeSegmentRoot(`<p>前 <strong>后</strong></p>`),
        sheets: ["p{margin:0}"],
      },
      chapter: 0,
      width: 320,
      height: 600,
      settings,
      palette: PALETTES.light,
      annotations: [],
      imageSizes: new Map(),
    },
    fakeSink as never,
  );
  expect(rich).not.toBeNull();
  expect(rich!.texts.size).toBe(1);
  const text = rich!.texts.values().next().value;
  expect(text?.node.plain).toBe("前后");
});
