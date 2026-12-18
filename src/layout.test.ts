import { expect, test } from "nsh/test";
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import {
  flattenDocument,
  fragmentContent,
  isSupportedInline,
  lineRanges,
  plainOf,
  sliceInline,
  type FlowBlock,
  type MeasuredText,
} from "./flow";
import { paginateLines, type LayoutBlock } from "./layout";

function lineBlock(
  id: string,
  lines: number,
  options: Partial<LayoutBlock> = {},
): LayoutBlock {
  return {
    id,
    lines,
    lineHeight: 10,
    marginBefore: 0,
    marginAfter: 0,
    ...options,
  };
}

function paragraph(text: string): TextViewBlock {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

test("paginateLines packs whole blocks and splits tall text by lines", () => {
  const blocks = [
    lineBlock("a", 3),
    lineBlock("b", 4),
    lineBlock("c", 8),
  ];
  const pages = paginateLines(blocks, 50, { orphans: 2, widows: 2 });
  expect(pages.length).toBeGreaterThan(1);
  for (const page of pages) expect(page.used).toBeLessThanOrEqual(50.001);
  const totalLines = pages
    .flatMap((page) => page.fragments)
    .reduce((sum, fragment) => sum + (fragment.endLine - fragment.startLine), 0);
  expect(totalLines).toBe(15);
  // The third block is split between pages, not dropped.
  const cFragments = pages
    .flatMap((page) => page.fragments)
    .filter((fragment) => fragment.id === "c");
  expect(cFragments.length).toBeGreaterThan(1);
  expect(cFragments[0].startLine).toBe(0);
  expect(cFragments[0].endLine).toBeGreaterThan(0);
  expect(cFragments[cFragments.length - 1].endLine).toBe(8);
});

test("paginateLines does not leave a one-line orphan or widow", () => {
  const orphanDoc = [
    lineBlock("a", 4),
    lineBlock("b", 3),
  ];
  const orphanPages = paginateLines(orphanDoc, 50, { orphans: 2, widows: 2 });
  expect(orphanPages).toHaveLength(2);
  expect(orphanPages[0].fragments.map((fragment) => fragment.id)).toEqual(["a"]);
  expect(orphanPages[1].fragments.map((fragment) => fragment.id)).toEqual(["b"]);

  const widowDoc = [
    lineBlock("a", 3),
    lineBlock("b", 3),
  ];
  const widowPages = paginateLines(widowDoc, 50, { orphans: 2, widows: 2 });
  expect(widowPages).toHaveLength(2);
  expect(widowPages[0].fragments.map((fragment) => fragment.id)).toEqual(["a"]);
  expect(widowPages[1].fragments.map((fragment) => fragment.id)).toEqual(["b"]);
});

test("paginateLines keeps a heading with the start of the next block", () => {
  const blocks = [
    lineBlock("p1", 2),
    lineBlock("h", 1, { marginAfter: 10, keepWithNext: true }),
    lineBlock("p2", 3),
  ];
  const pages = paginateLines(blocks, 50, { orphans: 2, widows: 2 });
  expect(pages).toHaveLength(2);
  expect(pages[0].fragments.map((fragment) => fragment.id)).toEqual(["p1"]);
  expect(pages[1].fragments.map((fragment) => fragment.id)).toEqual(["h", "p2"]);
});

test("paginateLines moves an atomic block whole and keeps an oversized one", () => {
  const blocks: LayoutBlock[] = [
    lineBlock("a", 1),
    {
      id: "img",
      lines: 0,
      lineHeight: 10,
      height: 45,
      marginBefore: 0,
      marginAfter: 0,
    },
    {
      id: "huge",
      lines: 0,
      lineHeight: 10,
      height: 80,
      marginBefore: 0,
      marginAfter: 0,
    },
  ];
  const pages = paginateLines(blocks, 50);
  expect(pages).toHaveLength(3);
  expect(pages[0].fragments.map((fragment) => fragment.id)).toEqual(["a"]);
  expect(pages[1].fragments.map((fragment) => fragment.id)).toEqual(["img"]);
  expect(pages[2].fragments.map((fragment) => fragment.id)).toEqual(["huge"]);
  expect(pages[2].used).toBe(80);
});

test("paginateLines spreads bottom slack into paragraph gaps", () => {
  const blocks = [
    lineBlock("a", 2, { flushable: true }),
    lineBlock("b", 2, { flushable: true }),
    lineBlock("c", 4, { flushable: true }),
  ];
  const pages = paginateLines(blocks, 50, { flushBottom: true });
  expect(pages).toHaveLength(2);
  const fragments = pages[0].fragments;
  expect(fragments).toHaveLength(2);
  expect(fragments[1].gapBefore).toBeGreaterThan(0);
  expect(fragments[1].gapBefore).toBeLessThanOrEqual(1.001);
});

function settings() {
  return {
    fontSize: 18,
    lineHeight: 1.75,
    pageMargin: 20,
    paragraphSpacing: 0.5,
    theme: "light" as const,
    mode: "paged" as const,
    pageAnimation: "slide" as const,
  };
}

test("flattenDocument keeps nested lists, ordered markers and quotes as flow blocks", () => {
  const list: TextViewBlock = {
    type: "list",
    ordered: true,
    start: 3,
    items: [
      {
        children: [
          paragraph("one"),
          {
            type: "list",
            items: [{ children: [paragraph("nested")] }],
          },
        ],
      },
      { children: [paragraph("two")] },
    ],
  };
  const quote: TextViewBlock = {
    type: "blockquote",
    children: [paragraph("quoted")],
  };
  const document: TextViewDocument = {
    blocks: [
      { type: "heading", level: 2, content: [{ type: "text", text: "Title" }] },
      list,
      quote,
    ],
  };
  const blocks = flattenDocument(document, settings(), 340);
  const heading = blocks.find((block) => block.role === "heading")!;
  expect(heading.keepWithNext).toBe(true);
  expect(heading.marginAfter).toBe(32);

  const one = blocks.find((block) => block.plain === "one")!;
  const nested = blocks.find((block) => block.plain === "nested")!;
  const two = blocks.find((block) => block.plain === "two")!;
  expect(one.marker).toBe("3.");
  expect(nested.marker).toBe("◦");
  expect(nested.indent).toBeGreaterThan(one.indent);
  expect(two.marker).toBe("4.");
  expect(two.indent).toBe(one.indent);

  const quoted = blocks.find((block) => block.plain === "quoted")!;
  expect(quoted.role).toBe("quote");
  expect(quoted.quote).toBe(true);
  expect(quoted.indent).toBeGreaterThan(0);
  expect(quoted.marginBefore).toBeGreaterThanOrEqual(32);
});

test("inline images make a paragraph atomic, while styled inline text stays splittable", () => {
  const text: TextViewInline[] = [
    { type: "text", text: "a" },
    { type: "strong", content: [{ type: "text", text: "b" }] },
    { type: "link", url: "next.xhtml", content: [{ type: "text", text: "c" }] },
  ];
  expect(isSupportedInline(text)).toBe(true);
  expect(isSupportedInline([{ type: "image", src: "x.png" }])).toBe(false);

  const document: TextViewDocument = {
    blocks: [
      paragraph("plain"),
      {
        type: "paragraph",
        content: [
          { type: "text", text: "see " },
          { type: "image", src: "x.png" },
        ],
      },
      { type: "paragraph", content: text },
    ],
  };
  const blocks = flattenDocument(document, settings(), 340);
  expect(blocks.map((block) => block.role)).toEqual(["paragraph", "atomic", "paragraph"]);
  expect(blocks[1].atomic?.type).toBe("paragraph");
  expect(blocks[2].plain).toBe("abc");
});

test("line boundaries slice inline content without losing styles or spaces", () => {
  const content: TextViewInline[] = [
    { type: "text", text: "ab " },
    { type: "strong", content: [{ type: "text", text: "cd" }] },
    { type: "link", url: "x", content: [{ type: "text", text: " ef" }] },
  ];
  expect(plainOf(content)).toBe("ab cd ef");
  const ranges = lineRanges("ab cd ef", ["ab", "cd", "ef"])!;
  expect(ranges).toEqual([
    { start: 0, end: 2 },
    { start: 3, end: 5 },
    { start: 6, end: 8 },
  ]);
  const sliced = sliceInline(content, 3, 5);
  expect(plainOf(sliced)).toBe("cd");
  expect(sliced[0].type).toBe("strong");

  const block: FlowBlock = {
    id: "b",
    role: "paragraph",
    content,
    plain: "ab cd ef",
    style: { fontSize: 18, lineHeight: 32 },
    lineHeight: 32,
    indent: 0,
    firstIndent: 36,
    marginBefore: 0,
    marginAfter: 0,
    keepWithNext: false,
    flushable: true,
    quote: false,
  };
  const measured: MeasuredText = { kind: "text", lines: ["ab", "cd", "ef"], ranges };
  const fragment = fragmentContent(block, measured, 1, 3);
  expect(plainOf(fragment)).toBe("cd ef");
  // No leading space from the skipped line-break space.
  expect(plainOf(fragment).startsWith(" ")).toBe(false);
});
