import { expect, test } from "nsh/test";
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import { paginateDocument } from "./paginate";

function textOf(content: TextViewInline[]): string {
  return content
    .map((node) => {
      if (node.type === "text") return node.text;
      if ("content" in node && node.content) return textOf(node.content);
      return "";
    })
    .join("");
}

/** Each paragraph is one height unit per ten characters; anything else is 40. */
function measure(document: TextViewDocument): Promise<number> {
  let height = 0;
  for (const block of document.blocks) {
    if (block.type === "paragraph") height += Math.max(1, Math.ceil(textOf(block.content).length / 10));
    else if (block.type === "codeBlock") height += block.code.split("\n").length * 10;
    else height += 40;
  }
  return Promise.resolve(height);
}

function paragraph(text: string): TextViewBlock {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

test("packs blocks into pages and never exceeds the page height", async () => {
  const document: TextViewDocument = {
    blocks: [paragraph("a".repeat(20)), paragraph("b".repeat(20)), paragraph("c".repeat(20))],
  };
  const pages = await paginateDocument(document, 5, measure);
  expect(pages).toHaveLength(2);
  // The last lines of the third paragraph fill the first page's remaining
  // space instead of being pushed whole to the next page.
  expect(pages[0].blocks).toHaveLength(3);
  expect(pages[1].blocks).toHaveLength(1);
  for (const page of pages) expect(await measure(page)).toBeLessThanOrEqual(5);
});

test("splits a paragraph taller than a page", async () => {
  const document: TextViewDocument = { blocks: [paragraph("x".repeat(100))] };
  const pages = await paginateDocument(document, 4, measure);
  expect(pages.length).toBeGreaterThan(2);
  for (const page of pages) {
    expect(await measure(page)).toBeLessThanOrEqual(4);
    expect(page.blocks).toHaveLength(1);
  }
  expect(pages.map((page) => textOf((page.blocks[0] as { content: TextViewInline[] }).content)).join("")).toBe(
    "x".repeat(100),
  );
});

test("splits a code block by lines", async () => {
  const code = Array.from({ length: 10 }, (_, index) => `line ${index}`).join("\n");
  const document: TextViewDocument = {
    blocks: [{ type: "codeBlock", language: "text", code }],
  };
  const pages = await paginateDocument(document, 40, measure);
  expect(pages.length).toBe(3);
  expect(pages.map((page) => (page.blocks[0] as { code: string }).code).join("\n")).toBe(code);
});

test("keeps a heading with the block after it", async () => {
  const heading: TextViewBlock = {
    type: "heading",
    level: 2,
    content: [{ type: "text", text: "Chapter" }],
  };
  const document: TextViewDocument = {
    blocks: [paragraph("a".repeat(20)), heading, paragraph("b".repeat(20))],
  };
  const pages = await paginateDocument(document, 42, measure);
  expect(pages[0].blocks).toHaveLength(1);
  expect(pages[0].blocks[0].type).toBe("paragraph");
  expect(pages[1].blocks[0].type).toBe("heading");
  expect(pages[1].blocks).toHaveLength(2);
});

test("does not leave a one-line widow at the top of the next page", async () => {
  const document: TextViewDocument = {
    blocks: [paragraph("a".repeat(30)), paragraph("b".repeat(30))],
  };
  const pages = await paginateDocument(document, 5, measure, { lineHeight: 1 });
  expect(pages).toHaveLength(2);
  expect(pages[0].blocks).toHaveLength(1);
  expect(pages[1].blocks).toHaveLength(1);
});

test("does not leave a one-line orphan at the bottom of a page", async () => {
  const document: TextViewDocument = {
    blocks: [paragraph("a".repeat(40)), paragraph("b".repeat(30))],
  };
  const pages = await paginateDocument(document, 5, measure, { lineHeight: 1 });
  expect(pages).toHaveLength(2);
  expect(pages[0].blocks).toHaveLength(1);
  expect(pages[1].blocks).toHaveLength(1);
});

test("flushes the page-bottom slack into paragraph gaps", async () => {
  const heading: TextViewBlock = {
    type: "heading",
    level: 2,
    content: [{ type: "text", text: "Chapter" }],
  };
  const document: TextViewDocument = {
    blocks: [paragraph("a".repeat(20)), paragraph("b".repeat(20)), heading],
  };
  const pages = await paginateDocument(document, 10, measure, {
    lineHeight: 1,
    flushBottom: true,
  });
  expect(pages).toHaveLength(2);
  // Two paragraphs share the first page's six units of slack, but each gap
  // grows by at most a tenth of a line.
  expect(Math.abs((pages[0].paragraphGap ?? 0) - 0.1)).toBeLessThan(1e-6);
  expect(pages[1].paragraphGap).toBeUndefined();
});
