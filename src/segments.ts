// Splitting a chapter into bounded layout segments.
//
// A normal chapter is one segment. A malformed or unusually large chapter is
// split down its block tree into several independent document roots, so the
// scroll list only lays out and renders the segments near the viewport. The
// split is purely structural (no typography or width input), so the same plan
// can be reused when font size, theme or window width changes.

import type { StyleNode } from "./css";
import { parseChapter } from "./htmlcss";
import { unpackChapterCss } from "./chaptercss";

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
  const text: StyleNode = {
    type: "text",
    tag: "",
    attrs: {},
    text: message,
    children: [],
    parent: null,
  };
  const p: StyleNode = {
    type: "element",
    tag: "p",
    attrs: {},
    children: [],
    parent: null,
  };
  attach(p, [text]);
  const body: StyleNode = {
    type: "element",
    tag: "body",
    attrs: {},
    children: [],
    parent: null,
  };
  attach(body, [p]);
  const doc: StyleNode = {
    type: "element",
    tag: "#document",
    attrs: {},
    children: [],
    parent: null,
  };
  attach(doc, [body]);
  return {
    sheets: [],
    segments: [doc],
    anchorSegments: new Map(),
    segmentChars: [message.length],
    totalChars: message.length,
  };
}

/** Parses a chapter and cuts it into bounded, independent segment roots. */
export function prepareChapterSegments(html: string): PreparedSegments {
  try {
    const unpacked = unpackChapterCss(html);
    const parsed = parseChapter(unpacked.html);
    const sheets = [
      ...unpacked.sheets,
      ...parsed.sources
        .filter((source): source is Extract<typeof source, { kind: "inline" }> => source.kind === "inline")
        .map((source) => source.text),
    ];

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
    return { sheets, segments, anchorSegments, segmentChars, totalChars };
  } catch {
    return fallbackPlan("此章节无法显示");
  }
}

export function fallbackSegments(message = "此章节无法显示"): PreparedSegments {
  return fallbackPlan(message);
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
