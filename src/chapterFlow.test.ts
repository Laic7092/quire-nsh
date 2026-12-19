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
