// Turns one chapter's document into pages that each fit a screen. Native
// `TextView` has no multi-column layout, so the page breaks are found by
// measuring candidate documents: top-level blocks first, then inline runs of
// a block too tall for a page. It runs once per chapter, size and type
// settings, off the animation path, and the result is cached.

import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";

type Measure = (document: TextViewDocument) => Promise<number>;
type HeightOf = (blocks: TextViewBlock[]) => Promise<number>;

interface Split {
  head: TextViewBlock;
  tail: TextViewBlock | null;
}

const MAX_PAGES = 400;
const MAX_MEASURES = 480;

/** Page-tail rules: a page ends on a line grid, and no paragraph starts or
 * ends with a single line. Mirrors the ebook-engine's `PageRules`. */
export interface PaginateOptions {
  /** The body line height; 0 turns the page-tail rules off. */
  lineHeight?: number;
  orphans?: number;
  widows?: number;
  /** Stretch paragraph gaps into the page's last line, as `flush_bottom`. */
  flushBottom?: boolean;
}

/** A page's document, plus the per-page gap that flushes its bottom. */
export interface PaginatedDocument extends TextViewDocument {
  paragraphGap?: number;
}

export async function paginateDocument(
  document: TextViewDocument,
  pageHeight: number,
  measure: Measure,
  options: PaginateOptions = {},
): Promise<PaginatedDocument[]> {
  const lineHeight = Math.max(0, options.lineHeight ?? 0);
  const orphans = Math.max(1, options.orphans ?? 2);
  const widows = Math.max(1, options.widows ?? 2);
  const pages: PaginatedDocument[] = [];
  const rest = document.blocks.slice();
  let measures = 0;

  const heightOf: HeightOf = async (blocks) => {
    if (measures >= MAX_MEASURES) return Number.POSITIVE_INFINITY;
    measures += 1;
    return measure({ blocks });
  };

  const fits = (height: number): boolean => height > 0 && height <= pageHeight;

  async function fitCount(blocks: TextViewBlock[]): Promise<number> {
    let low = 1;
    let high = blocks.length;
    let best = 0;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const height = await heightOf(blocks.slice(0, middle));
      if (height === Number.POSITIVE_INFINITY) return best;
      if (fits(height)) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return best;
  }

  async function splitInto(base: TextViewBlock[], block: TextViewBlock): Promise<Split | null> {
    if (block.type === "paragraph") return splitInlineBlock(base, block);
    if (block.type === "heading") return null;
    if (block.type === "codeBlock") return splitCodeBlock(base, block);
    if (block.type === "list" && block.items.length > 1) return splitList(base, block);
    return null;
  }

  async function splitInlineBlock(
    base: TextViewBlock[],
    block: Extract<TextViewBlock, { type: "paragraph" }>,
  ): Promise<Split | null> {
    const total = inlineLength(block.content);
    if (total <= 1) return null;

    let first = await findInlineSplit(base, block, pageHeight);
    if (!first) return null;
    if (lineHeight <= 0) return first;

    const totalHeight = await heightOf([block]);
    const totalLines = Math.max(1, Math.round(totalHeight / lineHeight));
    if (totalLines < 3) return first;

    const headLines = await linesOf(first.head);
    let tailLines = totalLines - headLines;

    // A widow: the paragraph's last one or two lines alone on the next page.
    // Move one more line onto this page (the page keeps a line-grid remainder
    // empty) before giving up and pushing the whole paragraph over.
    if (tailLines < widows) {
      const pulled = await findInlineSplit(base, block, pageHeight - lineHeight);
      if (pulled) {
        const pulledHead = await linesOf(pulled.head);
        if (totalLines - pulledHead >= widows && (base.length === 0 || pulledHead >= orphans)) {
          return pulled;
        }
      }
      // Pulling a line up would orphan the para on this page; put the whole
      // paragraph on the next page instead.
      if (base.length > 0) return null;
    }

    // An orphan: one line of the paragraph at the bottom of this page. When
    // the paragraph did not start on this page, move the whole paragraph on.
    if (base.length > 0 && headLines < orphans) return null;
    return first;
  }

  async function linesOf(block: TextViewBlock): Promise<number> {
    const height = await heightOf([block]);
    return Math.max(1, Math.round(height / lineHeight));
  }

  async function findInlineSplit(
    base: TextViewBlock[],
    block: Extract<TextViewBlock, { type: "paragraph" }>,
    limit: number,
  ): Promise<Split | null> {
    const total = inlineLength(block.content);
    let low = 1;
    let high = total - 1;
    let best = 0;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const head = splitInline(block.content, middle).head;
      const height = await heightOf([...base, { ...block, content: head }]);
      if (height > 0 && height <= limit) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (best === 0) return null;
    const split = splitInline(block.content, best);
    if (split.tail.length === 0) return null;
    return {
      head: { ...block, content: split.head },
      tail: { ...block, content: split.tail },
    };
  }

  async function splitCodeBlock(
    base: TextViewBlock[],
    block: Extract<TextViewBlock, { type: "codeBlock" }>,
  ): Promise<Split | null> {
    const lines = block.code.split("\n");
    if (lines.length <= 1) return null;
    let low = 1;
    let high = lines.length - 1;
    let best = 0;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const height = await heightOf([
        ...base,
        { ...block, code: lines.slice(0, middle).join("\n") },
      ]);
      if (fits(height)) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (best === 0) return null;
    const totalLines = lines.length;
    if (lineHeight > 0 && totalLines >= 3) {
      // The same page-tail rules as paragraphs, counted in code lines.
      if (totalLines - best < widows) best = Math.max(0, totalLines - widows);
      if (base.length > 0 && best < orphans) return null;
      if (best === 0) return null;
    }
    return {
      head: { ...block, code: lines.slice(0, best).join("\n") },
      tail: { ...block, code: lines.slice(best).join("\n") },
    };
  }

  async function splitList(
    base: TextViewBlock[],
    block: Extract<TextViewBlock, { type: "list" }>,
  ): Promise<Split | null> {
    const items = block.items;
    let low = 1;
    let high = items.length - 1;
    let best = 0;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const height = await heightOf([...base, { ...block, items: items.slice(0, middle) }]);
      if (fits(height)) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (best === 0) return null;
    const tailItems = items.slice(best);
    return {
      head: { ...block, items: items.slice(0, best) },
      tail: {
        ...block,
        items: tailItems,
        ...(block.ordered ? { start: (block.start ?? 1) + best } : {}),
      },
    };
  }

  while (rest.length > 0 && pages.length < MAX_PAGES) {
    let fit = await fitCount(rest);
    // A heading at the bottom of a page is an orphan: carry it to the next.
    while (fit > 1 && fit < rest.length && rest[fit - 1].type === "heading") fit -= 1;

    if (fit === rest.length) {
      pages.push({ blocks: rest.splice(0) });
      break;
    }

    const base = rest.slice(0, fit);
    if (fit > 0 && fit < rest.length) {
      // Fill the page's remaining lines with the start of the next paragraph
      // or code block, instead of leaving them blank.
      const split = await splitInto(base, rest[fit]);
      if (split) {
        pages.push({ blocks: [...base, split.head] });
        rest.splice(0, fit + 1);
        if (split.tail) rest.unshift(split.tail);
        continue;
      }
    }

    if (fit > 0) {
      pages.push({ blocks: rest.splice(0, fit) });
      continue;
    }

    // Nothing whole fits: split the first block across pages, or let an
    // unsplittable one overflow rather than loop forever.
    const split = await splitInto([], rest[0]);
    if (!split) {
      pages.push({ blocks: [rest.shift()!] });
      continue;
    }
    pages.push({ blocks: [split.head] });
    if (split.tail) rest[0] = split.tail;
    else rest.shift();
  }

  if (rest.length > 0) pages.push({ blocks: rest });
  if (pages.length === 0) pages.push({ blocks: [] });
  if (options.flushBottom && lineHeight > 0) {
    // `flush_bottom`: spread the page's last line of slack over its paragraph
    // gaps, at most a tenth of a line per gap. The last page stays short.
    for (let index = 0; index + 1 < pages.length; index += 1) {
      const count = paragraphCount(pages[index].blocks);
      if (count < 2) continue;
      const used = await heightOf(pages[index].blocks);
      if (used === Number.POSITIVE_INFINITY) continue;
      const slack = pageHeight - used;
      if (slack <= 0.5) continue;
      const extra = Math.min(slack / count, lineHeight * 0.1);
      if (extra > 0) pages[index].paragraphGap = extra;
    }
  }
  if (document.footnotes && document.footnotes.length > 0) {
    pages[pages.length - 1] = {
      ...pages[pages.length - 1],
      footnotes: document.footnotes,
    };
  }
  return pages;
}

function paragraphCount(blocks: TextViewBlock[]): number {
  let count = 0;
  for (const block of blocks) {
    if (block.type === "paragraph") {
      count += 1;
    } else if (block.type === "blockquote" || block.type === "details") {
      count += paragraphCount(block.children);
    } else if (block.type === "list") {
      for (const item of block.items) count += paragraphCount(item.children);
    }
  }
  return count;
}

function inlineLength(nodes: TextViewInline[]): number {
  let total = 0;
  for (const node of nodes) total += nodeLength(node);
  return total;
}

function nodeLength(node: TextViewInline): number {
  switch (node.type) {
    case "text":
      return node.text.length;
    case "code":
      return node.code.length;
    case "keyboard":
      return node.text.length;
    case "math":
      return node.tex.length;
    case "image":
    case "break":
    case "footnoteReference":
      return 1;
    case "custom":
      return node.content ? inlineLength(node.content) : (node.text?.length ?? 1);
    default:
      return inlineLength(node.content);
  }
}

/** Splits inline content after `limit` characters, keeping its styles. */
function splitInline(
  nodes: TextViewInline[],
  limit: number,
): { head: TextViewInline[]; tail: TextViewInline[] } {
  const head: TextViewInline[] = [];
  const tail: TextViewInline[] = [];
  let remaining = limit;
  let done = false;
  for (const node of nodes) {
    if (done) {
      tail.push(node);
      continue;
    }
    const length = nodeLength(node);
    if (remaining >= length) {
      head.push(node);
      remaining -= length;
      continue;
    }
    done = true;
    if (remaining <= 0) {
      tail.push(node);
      continue;
    }
    const split = splitNode(node, remaining);
    if (split.head) head.push(split.head);
    if (split.tail) tail.push(split.tail);
    remaining = 0;
  }
  return { head, tail };
}

function splitNode(
  node: TextViewInline,
  limit: number,
): { head: TextViewInline | null; tail: TextViewInline | null } {
  switch (node.type) {
    case "text": {
      const head = node.text.slice(0, limit);
      const tail = node.text.slice(limit);
      return {
        head: head ? { ...node, text: head } : null,
        tail: tail ? { ...node, text: tail } : null,
      };
    }
    case "code": {
      const head = node.code.slice(0, limit);
      const tail = node.code.slice(limit);
      return {
        head: head ? { ...node, code: head } : null,
        tail: tail ? { ...node, code: tail } : null,
      };
    }
    case "keyboard": {
      const head = node.text.slice(0, limit);
      const tail = node.text.slice(limit);
      return {
        head: head ? { ...node, text: head } : null,
        tail: tail ? { ...node, text: tail } : null,
      };
    }
    case "math":
    case "image":
    case "break":
    case "footnoteReference":
    case "custom":
      return limit > 0 ? { head: node, tail: null } : { head: null, tail: node };
    default: {
      if (!("content" in node) || !node.content) {
        return limit > 0 ? { head: node, tail: null } : { head: null, tail: node };
      }
      const content = splitInline(node.content, limit);
      return {
        head: content.head.length > 0 ? { ...node, content: content.head } : null,
        tail: content.tail.length > 0 ? { ...node, content: content.tail } : null,
      };
    }
  }
}
