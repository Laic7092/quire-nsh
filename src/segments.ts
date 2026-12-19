// Splitting a chapter into bounded layout segments.
//
// A normal chapter is one segment. A malformed or unusually large chapter is
// split down its block tree into several independent document roots, so the
// scroll list only lays out and renders the segments near the viewport. The
// split is purely structural (no typography or width input), so the same plan
// can be reused when font size, theme or window width changes.

import { QuireLayout } from "quire-layout";
import { unpackChapterCss } from "./chaptercss";
import { fallbackChapterRoot, parseChapterDocument } from "./chapterFlow";
import { mediaMatches, type StyleNode } from "./css";
import { parseChapter } from "./htmlcss";
import {
  nativeSegmentHandleRoot,
  nativeSegmentRoot,
  type NativeSegmentHandle,
} from "./nativeSegment";
import { decodeEntities } from "./text";

export interface SegmentStream {
  /** Whether the chapter may have segments beyond the generated ones. */
  hasMore(): boolean;
  /** Generates segments up to `index`; false once the chapter is complete. */
  ensure(index: number): boolean;
}

export interface SegmentPrepareOptions {
  /** Use native virtual roots instead of eagerly parsing each segment DOM. */
  nativeRoots?: boolean;
}

export interface PreparedSegments {
  /** Stylesheet sources collected while parsing (inline style/link bundles). */
  sheets: string[];
  /** One independent `#document` root per segment, each holding a body slice. */
  segments: StyleNode[];
  /** First segment containing each element id / name anchor. */
  anchorSegments: Map<string, number>;
  /** Approximate text length of each segment, for mapping chapter fractions. */
  segmentChars: number[];
  totalChars: number;
  /** Present for large chapters split on demand instead of up front. */
  stream?: SegmentStream;
}

/** Rough budget: a 100-char shell per element plus just under its text. */
const MAX_SEGMENT_WEIGHT = 3200;
const ELEMENT_WEIGHT = 100;
const MAX_NODES = 120000;
const MAX_DEPTH = 160;

interface WeightCache {
  weights: WeakMap<StyleNode, number>;
  nodes: number;
}

function nodeWeight(node: StyleNode, cache: WeightCache): number {
  const cached = cache.weights.get(node);
  if (cached !== undefined) return cached;
  let weight: number;
  if (node.type === "text") {
    weight = Math.max(0, (node.text ?? "").length);
  } else {
    weight = ELEMENT_WEIGHT;
    for (const child of node.children) weight += nodeWeight(child, cache);
  }
  cache.weights.set(node, weight);
  return weight;
}

function cloneShell(node: StyleNode): StyleNode {
  return {
    type: node.type,
    tag: node.tag,
    attrs: { ...node.attrs },
    ...(node.type === "text" ? { text: node.text ?? "" } : {}),
    children: [],
    parent: null,
  };
}

function attach(parent: StyleNode, children: StyleNode[]): void {
  parent.children = children;
  for (const child of children) child.parent = parent;
}

function splitText(node: StyleNode, budget: number): StyleNode[] {
  const text = node.text ?? "";
  const size = Math.max(200, Math.floor(budget));
  if (text.length <= size) return [node];
  const parts: StyleNode[] = [];
  for (let at = 0; at < text.length; at += size) {
    const piece = cloneShell(node);
    piece.text = text.slice(at, at + size);
    parts.push(piece);
  }
  return parts;
}

function splitNode(node: StyleNode, budget: number, cache: WeightCache): StyleNode[] {
  if (node.type === "text") return splitText(node, budget);
  if (nodeWeight(node, cache) <= budget) return [node];
  if (node.children.length === 0) return [cloneShell(node)];

  const innerBudget = Math.max(ELEMENT_WEIGHT + 100, budget - ELEMENT_WEIGHT);
  const groups: StyleNode[][] = [];
  let current: StyleNode[] = [];
  let currentWeight = 0;
  const flush = () => {
    if (current.length === 0) return;
    groups.push(current);
    current = [];
    currentWeight = 0;
  };

  for (const child of node.children) {
    const weight = nodeWeight(child, cache);
    if (weight <= innerBudget) {
      if (current.length > 0 && currentWeight + weight > innerBudget) flush();
      current.push(child);
      currentWeight += weight;
      continue;
    }
    flush();
    for (const piece of splitNode(child, innerBudget, cache)) {
      groups.push([piece]);
    }
  }
  flush();
  if (groups.length === 0) groups.push([]);

  return groups.map((children) => {
    const clone = cloneShell(node);
    attach(clone, children);
    return clone;
  });
}

function findTag(node: StyleNode, tag: string): StyleNode | null {
  if (node.type !== "element") return null;
  if (node.tag === tag) return node;
  for (const child of node.children) {
    if (child.type !== "element") continue;
    const found = findTag(child, tag);
    if (found) return found;
  }
  return null;
}

function segmentRoot(root: StyleNode, ancestors: StyleNode[], part: StyleNode): StyleNode {
  const doc = cloneShell(root);
  doc.tag = "#document";
  let parent = doc;
  for (const shell of ancestors) {
    const ancestor = cloneShell(shell);
    attach(parent, [ancestor]);
    parent = ancestor;
  }
  attach(parent, [part]);
  return doc;
}

function scanSegment(
  node: StyleNode,
  index: number,
  anchors: Map<string, number>,
  counter: { chars: number },
): void {
  if (node.type === "text") {
    counter.chars += (node.text ?? "").length;
    return;
  }
  const anchor = node.attrs?.id || node.attrs?.name;
  if (anchor && !anchors.has(anchor)) anchors.set(anchor, index);
  for (const child of node.children) scanSegment(child, index, anchors, counter);
}

function countNodes(node: StyleNode, depth = 0): number {
  if (depth > 400) return MAX_NODES;
  let count = 1;
  for (const child of node.children) {
    count += countNodes(child, depth + 1);
    if (count >= MAX_NODES) return count;
  }
  return count;
}

function trimTree(node: StyleNode, budget: { left: number }, depth: number): void {
  if (node.type === "text") {
    budget.left -= 1;
    if (budget.left < 0) node.text = "";
    return;
  }
  const kept: StyleNode[] = [];
  for (const child of node.children) {
    if (budget.left <= 0) break;
    if (depth >= MAX_DEPTH && child.type === "element") continue;
    kept.push(child);
    budget.left -= 1;
    if (child.type === "element") trimTree(child, budget, depth + 1);
  }
  attach(node, kept);
}

function fallbackPlan(message: string): PreparedSegments {
  return {
    sheets: [],
    segments: [fallbackChapterRoot(message)],
    anchorSegments: new Map(),
    segmentChars: [message.length],
    totalChars: message.length,
  };
}

interface NativeSplitResult {
  id: number;
  sheets: string[];
  count: number;
  anchors: [string, number][];
  chars: number[];
  total: number;
}

interface NativePlanState {
  planId: number;
  result: NativeSplitResult;
}

function resplitNative(
  state: NativePlanState,
  rawHtml: string,
): NativeSplitResult {
  const retry = JSON.parse(QuireLayout.splitChapter(rawHtml)) as NativeSplitResult;
  state.planId = retry.id;
  state.result = retry;
  return retry;
}

function nativeSegmentHandle(
  state: NativePlanState,
  rawHtml: string,
  index: number,
): NativeSegmentHandle {
  return {
    layout(optionsJson) {
      let raw = QuireLayout.flatFlowLayoutSegment(state.planId, index, optionsJson);
      if (!raw) {
        resplitNative(state, rawHtml);
        raw = QuireLayout.flatFlowLayoutSegment(state.planId, index, optionsJson);
      }
      return raw || null;
    },
    html() {
      let part = QuireLayout.takeSegment(state.planId, index);
      if (!part) {
        resplitNative(state, rawHtml);
        part = QuireLayout.takeSegment(state.planId, index);
      }
      return part;
    },
  };
}

function lazySegments(
  result: NativeSplitResult,
  rawHtml: string,
  nativeRoots = false,
): StyleNode[] {
  const roots: StyleNode[] = new Array(result.count);
  const state: NativePlanState = { planId: result.id, result };
  for (let index = 0; index < result.count; index += 1) {
    Object.defineProperty(roots, index, {
      configurable: true,
      enumerable: true,
      get() {
        let root: StyleNode;
        if (nativeRoots) {
          root = nativeSegmentHandleRoot(nativeSegmentHandle(state, rawHtml, index));
        } else {
          let part = QuireLayout.takeSegment(state.planId, index);
          if (!part) {
            resplitNative(state, rawHtml);
            part = QuireLayout.takeSegment(state.planId, index);
          }
          root = parseChapter(part).root;
        }
        Object.defineProperty(roots, index, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: root,
        });
        return root;
      },
    });
  }
  return roots;
}

/** Parses a chapter and cuts it into bounded, independent segment roots. */
export function prepareChapterSegments(
  html: string,
  options?: SegmentPrepareOptions,
): PreparedSegments {
  try {
    const unpacked = unpackChapterCss(html);
    const result = JSON.parse(QuireLayout.splitChapter(unpacked.html)) as NativeSplitResult;
    if (!result || !Number.isFinite(result.count) || result.count <= 0) {
      throw new Error("invalid split result");
    }
    const anchors = new Map<string, number>();
    for (const [key, segment] of result.anchors ?? []) {
      if (typeof key === "string" && !anchors.has(key)) anchors.set(key, segment);
    }
    const segmentChars = (result.chars ?? []).map((value) => Number(value) || 0);
    const totalChars =
      Number(result.total) || segmentChars.reduce((sum, value) => sum + value, 0);
    return {
      sheets: [...unpacked.sheets, ...(result.sheets ?? [])],
      segments: lazySegments(result, unpacked.html, options?.nativeRoots ?? false),
      anchorSegments: anchors,
      segmentChars,
      totalChars,
    };
  } catch {
    return prepareChapterSegmentsInJs(html);
  }
}

/** Pure-JS fallback splitter, also used as a benchmark baseline. */
export function prepareChapterSegmentsInJs(html: string): PreparedSegments {
  try {
    const parsed = parseChapterDocument(html);

    if (countNodes(parsed.root) > MAX_NODES) {
      const budget = { left: MAX_NODES };
      trimTree(parsed.root, budget, 0);
    }

    const body = findTag(parsed.root, "body") ?? parsed.root;
    const bodyIsRoot = body === parsed.root;
    const ancestors: StyleNode[] = [];
    if (!bodyIsRoot) {
      for (let parent = body.parent; parent && parent !== parsed.root; parent = parent.parent) {
        ancestors.unshift(parent);
      }
    }

    const cache: WeightCache = { weights: new WeakMap(), nodes: 0 };
    const bodyParts = splitNode(body, MAX_SEGMENT_WEIGHT, cache);
    const segments = bodyParts.map((part) =>
      bodyIsRoot ? part : segmentRoot(parsed.root, ancestors, part),
    );

    const anchorSegments = new Map<string, number>();
    const segmentChars: number[] = [];
    for (let index = 0; index < segments.length; index += 1) {
      const counter = { chars: 0 };
      scanSegment(segments[index], index, anchorSegments, counter);
      segmentChars.push(counter.chars);
    }
    const totalChars = segmentChars.reduce((sum, value) => sum + value, 0);
    return { sheets: parsed.sheets, segments, anchorSegments, segmentChars, totalChars };
  } catch {
    return fallbackPlan("此章节无法显示");
  }
}

// ---------------------------------------------------------------------------
// Incremental flat splitter for very large plain-text chapters.
//
// TXT chapters are generated as a sequence of top-level block elements
// (`<p>…</p>`, headings). Scanning only as far as the first page's blocks is
// enough to show it, while the rest of a huge chapter is split one segment at
// a time when the reader approaches it.

const LAZY_BLOCK_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "section",
  "article",
  "blockquote",
  "pre",
  "figure",
  "figcaption",
  "dl",
  "dt",
  "dd",
  "ul",
  "ol",
  "li",
  "table",
  "header",
  "footer",
  "nav",
  "aside",
  "main",
]);

interface FlatBlock {
  start: number;
  end: number;
  weight: number;
  chars: number;
  anchors: string[];
  /** Consumes the rest of the chapter; used as a safe fallback. */
  rest?: boolean;
}

function tagNameEndAt(html: string, start: number): number {
  const bytes = html;
  let at = start;
  while (at < bytes.length) {
    const code = bytes.charCodeAt(at);
    const ok =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 58 ||
      code === 45 ||
      code === 95;
    if (!ok) break;
    at += 1;
  }
  return at;
}

function tagEndAt(html: string, start: number): number {
  let at = start;
  let quote = "";
  while (at < html.length) {
    const ch = html[at];
    if (quote) {
      if (ch === quote) quote = "";
      at += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      at += 1;
      continue;
    }
    if (ch === ">") return at + 1;
    at += 1;
  }
  return html.length;
}

function tagAnchors(tag: string): string[] {
  if (!/\b(id|name)/i.test(tag)) return [];
  const out: string[] = [];
  const attrs = /(?:^|\s)(id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const match of tag.matchAll(attrs)) {
    const raw = match[2] ?? match[3] ?? match[4] ?? "";
    if (!raw) continue;
    const value = decodeEntities(raw);
    if (value) out.push(value);
  }
  return out;
}

function addTextCount(text: string, counter: { chars: number }): void {
  if (text.length === 0) return;
  counter.chars += text.indexOf("&") >= 0 ? decodeEntities(text).length : text.length;
}

function lazyRoot(
  segments: StyleNode[],
  index: number,
  partHtml: string,
  nativeRoots = false,
): void {
  Object.defineProperty(segments, index, {
    configurable: true,
    enumerable: true,
    get() {
      const root = nativeRoots
        ? nativeSegmentRoot(partHtml)
        : parseChapter(partHtml).root;
      Object.defineProperty(segments, index, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: root,
      });
      return root;
    },
    set(value: StyleNode) {
      Object.defineProperty(segments, index, {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
      });
    },
  });
}

function prepareNativeLazyPlan(
  unpacked: { html: string; sheets: string[] },
  rawHtml: string,
): PreparedSegments | null {
  try {
    const first = JSON.parse(QuireLayout.splitChapter(unpacked.html)) as NativeSplitResult;
    if (!first || !Number.isFinite(first.count) || first.count <= 0) return null;
    const state: NativePlanState = { planId: first.id, result: first };
    const anchorsBySegment: string[][] = Array.from(
      { length: first.count },
      () => [],
    );
    for (const [key, segment] of first.anchors ?? []) {
      if (
        typeof key === "string" &&
        Number.isFinite(segment) &&
        segment >= 0 &&
        segment < anchorsBySegment.length
      ) {
        anchorsBySegment[segment].push(key);
      }
    }
    const allChars = (first.chars ?? []).map((value) => Number(value) || 0);
    const allTotal =
      Number(first.total) || allChars.reduce((sum, value) => sum + value, 0);
    const allCount = first.count;
    const sheets = [...unpacked.sheets, ...(first.sheets ?? [])];
    const segments: StyleNode[] = [];
    const segmentChars: number[] = [];
    const anchorSegments = new Map<string, number>();
    let producedChars = 0;
    let produced = 0;
    let totalChars = Math.max(1, Math.floor(unpacked.html.length * 0.78));
    const pushNext = (): void => {
      const index = produced;
      segments.push(
        nativeSegmentHandleRoot(nativeSegmentHandle(state, rawHtml, index)),
      );
      const chars = allChars[index] ?? 0;
      segmentChars.push(chars);
      producedChars += chars;
      for (const anchor of anchorsBySegment[index] ?? []) {
        if (!anchorSegments.has(anchor)) anchorSegments.set(anchor, index);
      }
      produced += 1;
      totalChars =
        produced >= allCount
          ? allTotal || Math.max(1, producedChars)
          : Math.max(totalChars, producedChars);
    };
    pushNext();
    const stream: SegmentStream = {
      hasMore: () => produced < allCount,
      ensure(index: number) {
        while (produced <= index && produced < allCount) pushNext();
        return index >= 0 && index < produced;
      },
    };
    return {
      sheets,
      segments,
      anchorSegments,
      segmentChars,
      totalChars,
      stream,
    };
  } catch {
    return null;
  }
}

/** Splits a large flat TXT chapter lazily, producing segments on demand. */
export function prepareChapterSegmentsLazy(
  html: string,
  options?: SegmentPrepareOptions,
): PreparedSegments {
  const unpacked = unpackChapterCss(html);
  const source = unpacked.html;
  if (options?.nativeRoots) {
    const native = prepareNativeLazyPlan(unpacked, unpacked.html);
    if (native) return native;
  }
  const sheets = [...unpacked.sheets];
  const segments: StyleNode[] = [];
  const segmentChars: number[] = [];
  const anchorSegments = new Map<string, number>();
  let totalChars = Math.max(1, Math.floor(source.length * 0.78));
  let cursor = 0;
  let buffered: FlatBlock | null = null;
  let complete = false;

  function restBlock(): FlatBlock {
    const start = Math.max(0, cursor);
    const end = source.length;
    cursor = end;
    const text = source.slice(start, end);
    const anchors = text.indexOf("id") >= 0 || text.indexOf("name") >= 0
      ? tagAnchors(text.slice(0, Math.min(text.length, 512)))
      : [];
    return {
      start,
      end,
      weight: 100 + Math.max(1, Math.floor(text.length * 0.75)),
      chars: Math.max(0, Math.floor(text.length * 0.75)),
      anchors,
      rest: true,
    };
  }

  function scanNextBlock(): FlatBlock | null {
    while (cursor < source.length) {
      if (source[cursor] !== "<") {
        const lt = source.indexOf("<", cursor);
        const end = lt < 0 ? source.length : lt;
        if (source.slice(cursor, end).trim().length > 0) {
          return restBlock();
        }
        cursor = end;
        if (cursor >= source.length) return null;
        continue;
      }
      if (source.startsWith("<!--", cursor)) {
        const end = source.indexOf("-->", cursor + 4);
        cursor = end < 0 ? source.length : end + 3;
        continue;
      }
      if (source.startsWith("<![CDATA[", cursor)) {
        return restBlock();
      }
      if (source.startsWith("<!", cursor) || source.startsWith("<?", cursor)) {
        const end = source.indexOf(">", cursor + 2);
        cursor = end < 0 ? source.length : end + 1;
        continue;
      }
      const start = cursor;
      if (source[start + 1] === "/") {
        const end = source.indexOf(">", start + 2);
        cursor = end < 0 ? source.length : end + 1;
        continue;
      }
      const nameStart = start + 1;
      const nameEnd = tagNameEndAt(source, nameStart);
      if (nameEnd === nameStart) return restBlock();
      const name = source.slice(nameStart, nameEnd).toLowerCase();
      let openEnd = tagEndAt(source, nameEnd);
      const openTag = source.slice(start, openEnd);
      if (name === "style") {
        const close = source.indexOf("</style", openEnd);
        const contentEnd = close < 0 ? source.length : close;
        if (mediaMatches(mediaAttr(openTag))) {
          const raw = source.slice(openEnd, contentEnd)
            .replace(/<!\[CDATA\[/g, "")
            .replace(/\]\]>/g, "");
          if (raw) sheets.push(raw);
        }
        if (close < 0) {
          cursor = source.length;
          return null;
        }
        const gt = source.indexOf(">", close + 6);
        cursor = gt < 0 ? source.length : gt + 1;
        continue;
      }
      if (name === "script" || name === "title") {
        const close = source.indexOf(`</${name}`, openEnd);
        if (close < 0) {
          cursor = source.length;
          return null;
        }
        const gt = source.indexOf(">", close + name.length + 2);
        cursor = gt < 0 ? source.length : gt + 1;
        continue;
      }
      if (name === "link" || name === "meta" || name === "base") {
        cursor = openEnd;
        continue;
      }
      if (name === "hr") {
        cursor = openEnd;
        return { start, end: openEnd, weight: 100, chars: 0, anchors: tagAnchors(openTag) };
      }
      if (!LAZY_BLOCK_TAGS.has(name)) {
        return restBlock();
      }
      const selfClosing = openTag.endsWith("/>");
      if (selfClosing) {
        cursor = openEnd;
        return { start, end: openEnd, weight: 100, chars: 0, anchors: tagAnchors(openTag) };
      }
      const anchors = tagAnchors(openTag);
      const closeTag = source.indexOf(`</${name}`, openEnd);
      if (closeTag < 0) return restBlock();
      const firstTag = source.indexOf("<", openEnd);
      if (firstTag < 0 || firstTag >= closeTag) {
        const content = source.slice(openEnd, closeTag);
        const counter = { chars: 0 };
        addTextCount(content, counter);
        const weight = 100 + counter.chars;
        if (weight > MAX_SEGMENT_WEIGHT - ELEMENT_WEIGHT) {
          return restBlock();
        }
        const gt = source.indexOf(">", closeTag + name.length + 2);
        const blockEnd = gt < 0 ? source.length : gt + 1;
        cursor = blockEnd;
        return {
          start,
          end: blockEnd,
          weight,
          chars: counter.chars,
          anchors,
        };
      }
      // Inline markup inside the block: walk tags to find the matching close.
      let pos = openEnd;
      let inlineWeight = 0;
      const counter = { chars: 0 };
      let blockEnd = -1;
      while (pos < source.length) {
        const lt = source.indexOf("<", pos);
        if (lt < 0) break;
        addTextCount(source.slice(pos, lt), counter);
        if (source.startsWith("<!--", lt)) {
          const end = source.indexOf("-->", lt + 4);
          pos = end < 0 ? source.length : end + 3;
          continue;
        }
        if (source.startsWith("<![CDATA[", lt)) {
          const end = source.indexOf("]]>", lt + 9);
          const rawEnd = end < 0 ? source.length : end;
          counter.chars += source.slice(lt + 9, rawEnd).length;
          pos = end < 0 ? source.length : end + 3;
          continue;
        }
        if (source[lt + 1] === "/") {
          const ns = tagNameEndAt(source, lt + 2);
          const closeName = source.slice(lt + 2, ns).toLowerCase();
          const end = source.indexOf(">", ns);
          const next = end < 0 ? source.length : end + 1;
          if (closeName === name) {
            blockEnd = next;
            break;
          }
          if (LAZY_BLOCK_TAGS.has(closeName)) return restBlock();
          pos = next;
          continue;
        }
        const ns = tagNameEndAt(source, lt + 1);
        if (ns === lt + 1) return restBlock();
        const inlineName = source.slice(lt + 1, ns).toLowerCase();
        const end = tagEndAt(source, ns);
        if (
          LAZY_BLOCK_TAGS.has(inlineName) ||
          inlineName === "html" ||
          inlineName === "head" ||
          inlineName === "body" ||
          inlineName === "style" ||
          inlineName === "script" ||
          inlineName === "title" ||
          inlineName === "textarea" ||
          inlineName === "noscript" ||
          inlineName === "template" ||
          inlineName === "svg"
        ) {
          return restBlock();
        }
        inlineWeight += ELEMENT_WEIGHT;
        anchors.push(...tagAnchors(source.slice(lt, end)));
        pos = end;
      }
      if (blockEnd < 0) return restBlock();
      const weight = 100 + counter.chars + inlineWeight;
      if (weight > MAX_SEGMENT_WEIGHT - ELEMENT_WEIGHT) return restBlock();
      cursor = blockEnd;
      return {
        start,
        end: blockEnd,
        weight,
        chars: counter.chars,
        anchors,
      };
    }
    return null;
  }

  function mediaAttr(openTag: string): string | undefined {
    const match = openTag.match(/\bmedia\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    return match ? (match[1] ?? match[2] ?? match[3] ?? "") : undefined;
  }

  function produceNext(): boolean {
    if (complete && !buffered) return false;
    let start = -1;
    let end = -1;
    let chars = 0;
    let currentWeight = 0;
    const anchors: string[] = [];
    while (true) {
      let block = buffered;
      buffered = null;
      if (!block) block = scanNextBlock();
      if (!block) {
        complete = true;
        break;
      }
      if (currentWeight > 0 && currentWeight + block.weight > MAX_SEGMENT_WEIGHT - ELEMENT_WEIGHT) {
        buffered = block;
        break;
      }
      if (start < 0) start = block.start;
      end = block.end;
      currentWeight += block.weight;
      chars += block.chars;
      for (const anchor of block.anchors) anchors.push(anchor);
      if (block.rest) {
        complete = true;
        break;
      }
    }
    if (start < 0 || end <= start) {
      return false;
    }
    const index = segments.length;
    lazyRoot(
      segments,
      index,
      source.slice(start, end),
      options?.nativeRoots ?? false,
    );
    segmentChars.push(chars);
    for (const anchor of anchors) {
      if (!anchorSegments.has(anchor)) anchorSegments.set(anchor, index);
    }
    if (complete) {
      totalChars = Math.max(1, segmentChars.reduce((sum, value) => sum + value, 0));
    } else {
      totalChars = Math.max(totalChars, segmentChars.reduce((sum, value) => sum + value, 0));
    }
    return true;
  }

  // Build the first segment before returning, so its stylesheets and text
  // are ready for the first frame; the rest waits until the reader nears it.
  const ok = produceNext();
  if (!ok) return prepareChapterSegments(html);
  const stream: SegmentStream = {
    hasMore: () => !complete || buffered !== null,
    ensure(index: number) {
      while (segments.length <= index && (!complete || buffered !== null)) {
        if (!produceNext()) break;
      }
      return index >= 0 && index < segments.length;
    },
  };
  return {
    sheets,
    segments,
    anchorSegments,
    segmentChars,
    totalChars,
    stream,
  };
}

export interface LocatedSegment {
  segment: number;
  localFraction: number;
}

/** Maps a 0..1 chapter fraction to a segment and a local 0..1 fraction. */
export function locateFraction(prepared: PreparedSegments, fraction: number): LocatedSegment {
  const count = prepared.segments.length;
  const safe = Math.min(1, Math.max(0, fraction));
  if (count <= 1) return { segment: 0, localFraction: safe };
  const total = prepared.totalChars;
  if (total <= 0) {
    const at = safe * count;
    const segment = Math.min(count - 1, Math.floor(at));
    return { segment, localFraction: Math.min(1, Math.max(0, at - segment)) };
  }
  let target = safe * total;
  for (let index = 0; index < count; index += 1) {
    const chars = prepared.segmentChars[index] ?? 0;
    if (target < chars || index === count - 1) {
      return {
        segment: index,
        localFraction: chars > 0 ? Math.min(1, Math.max(0, target / chars)) : 0,
      };
    }
    target -= chars;
  }
  return { segment: count - 1, localFraction: 1 };
}

/** Collects plain text from a segment tree for the error fallback. */
export function plainText(root: StyleNode): string {
  const out: string[] = [];
  const walk = (node: StyleNode) => {
    if (node.type === "text") {
      if (node.text) out.push(node.text);
      return;
    }
    if (node.tag === "style" || node.tag === "script" || node.tag === "head") return;
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out.join("").replace(/\s+/g, " ").trim();
}
