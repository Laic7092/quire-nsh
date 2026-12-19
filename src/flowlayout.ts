// Shared flow-layout result types and renderer helpers. All DOM parsing, CSS
// cascade, flow building, measurement and pagination now live in the native
// Rust `quire-layout` module; this file only describes the hydrated result and
// provides pure rendering helpers (inline slicing, range lookup, image sizes).

import { Image } from "nsh";
import type { TextStyle } from "nsh";
import { resolveFontList } from "./fonts";
import type { Length, ComputedStyle } from "./styleTypes";

export type { ComputedStyle, Length } from "./styleTypes";

export interface InlineText {
  type: "text";
  text: string;
  style: ComputedStyle;
  highlight?: string;
}
export interface InlineBreak {
  type: "br";
  style: ComputedStyle;
}
export interface InlineGroup {
  type: "group";
  style: ComputedStyle;
  href?: string;
  anchor?: string;
  highlight?: string;
  children: InlineNode[];
}
export interface InlineImage {
  type: "image";
  src: string;
  alt: string;
  width: number;
  height: number;
  style: ComputedStyle;
  onImage?: boolean;
}
export interface InlineRuby {
  type: "ruby";
  base: InlineNode[];
  rt: string;
  style: ComputedStyle;
}
export type InlineNode = InlineText | InlineBreak | InlineGroup | InlineImage | InlineRuby;

export interface MeasuredLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ascender?: number;
  descender?: number;
}
export interface ImageSize {
  width: number;
  height: number;
}

export interface MarkerInfo {
  text: string;
  width: number;
  style: ComputedStyle;
}
export interface TextNode {
  kind: "text";
  id: string;
  tag: string;
  attrs: Record<string, string>;
  style: ComputedStyle;
  width: number;
  nodes: InlineNode[];
  plain: string;
  marker?: MarkerInfo;
  breakBefore: string;
  breakAfter: string;
  breakInside: string;
  keepWithNext: boolean;
  avoidGroup?: string;
  anchors: { id: string; offset: number }[];
  highlighted: boolean;
}

export interface LayoutBox {
  kind: "box";
  x: number;
  y: number;
  width: number;
  height: number;
  style: ComputedStyle;
  opacity?: number;
}
export interface LayoutText {
  kind: "text";
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  node: TextNode;
  style: ComputedStyle;
  lines: MeasuredLine[];
  ranges: LineRange[] | null;
  nativeLineCount?: number;
  nativeLineHeight?: number;
  marker?: {
    x: number;
    y: number;
    width: number;
    text: string;
    style: ComputedStyle;
  };
  hidden: boolean;
}
export interface LayoutImage {
  kind: "image";
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  src: string;
  alt: string;
  href?: string;
  style: ComputedStyle;
  hidden: boolean;
}
export type LayoutPrimitive = LayoutBox | LayoutText | LayoutImage;
export interface LineRange {
  start: number;
  end: number;
}
export interface LaidTextBlock {
  node: TextNode;
  top: number;
  height: number;
  lines: { y: number; height: number; text: string }[];
  ranges: LineRange[] | null;
  plain: string;
}
export interface BreakUnit {
  kind: "line" | "atomic";
  y: number;
  height: number;
  startHint: number;
  blockId?: string;
  lineIndex?: number;
  lineCount?: number;
  breakBefore: string;
  breakAfter: string;
  keepWithNext: boolean;
  orphans: number;
  widows: number;
  avoidGroup?: string;
  label?: string;
}
export interface FlowLayout {
  width: number;
  height: number;
  primitives: LayoutPrimitive[];
  boxes: Map<string, LayoutBox>;
  texts: Map<string, LayoutText>;
  blocks: Map<string, LaidTextBlock>;
  anchors: Map<string, number>;
  units: BreakUnit[];
  minContentHeight?: number;
  partial?: boolean;
  scrollBuckets?: Map<number, number[]>;
  nativeTextAt?: (index: number) => LayoutText | undefined;
  pages?: PagePlan[];
}

export interface PagePlan {
  start: number;
  end: number;
  height: number;
  firstUnit: number;
  endUnit: number;
  fragments?: {
    block: number;
    startLine: number;
    endLine: number;
    start?: number;
    end?: number;
    lineY?: number;
  }[];
  nativePage?: [number, number, number, number, number, number];
}

export const SCROLL_BUCKET_HEIGHT = 400;

function normalizeDecoration(value: string): TextStyle["textDecorationLine"] {
  if (!value || value === "none") return "none";
  const parts = value
    .split(/\s+/)
    .filter((part) => part === "underline" || part === "line-through");
  if (parts.length === 0) return "none";
  if (parts.includes("underline") && parts.includes("line-through")) {
    return "underline line-through";
  }
  return parts[0] as "underline" | "line-through";
}

export function toTextStyle(
  style: ComputedStyle,
  palette: { foreground: string },
  indent?: number,
): TextStyle {
  void palette;
  const family = resolveFontList(style.fontFamily || undefined);
  const weight =
    style.fontWeight >= 600
      ? "bold"
      : style.fontWeight <= 300
        ? "normal"
        : style.fontWeight;
  const result: TextStyle = {
    fontSize: style.fontSize,
    lineHeight: style.lineHeight,
    fontWeight: weight,
    fontStyle: style.fontStyle,
    color: style.color,
    letterSpacing: style.letterSpacing,
    textAlign: style.textAlign,
    textTransform: style.textTransform,
    textDecorationLine: normalizeDecoration(style.textDecorationLine),
  };
  if (family) result.fontFamily = family;
  if (indent !== undefined) result.textIndent = Math.max(0, indent);
  if (style.textDecorationLine !== "none") {
    if (style.textDecorationColor) result.textDecorationColor = style.textDecorationColor;
    if (style.textDecorationStyle) result.textDecorationStyle = style.textDecorationStyle;
    if (style.textDecorationThickness !== "auto") {
      result.textDecorationThickness = style.textDecorationThickness;
    }
    if (style.textUnderlineOffset !== "auto") {
      result.textUnderlineOffset = style.textUnderlineOffset;
    }
  }
  if (style.textShadow) result.textShadow = style.textShadow;
  if (style.fontVariant.includes("small-caps")) result.fontVariant = ["small-caps"];
  if (style.fontFeatureSettings && style.fontFeatureSettings !== "normal") {
    result.fontFeatureSettings = style.fontFeatureSettings;
  }
  if (style.verticalAlign === "super") result.verticalAlign = "text-top";
  else if (style.verticalAlign === "sub") result.verticalAlign = "text-bottom";
  else if (
    style.verticalAlign === "text-top" ||
    style.verticalAlign === "text-bottom" ||
    style.verticalAlign === "middle"
  ) {
    result.verticalAlign = style.verticalAlign;
  }
  if (style.visibility === "hidden") result.visibility = "hidden";
  return result;
}

export function inlineTextStyle(style: ComputedStyle, palette: { foreground: string }): TextStyle {
  return toTextStyle(style, palette);
}

function inlineLength(node: InlineNode): number {
  switch (node.type) {
    case "text":
      return node.text.length;
    case "br":
      return 1;
    case "image":
      return 1;
    case "ruby":
      return node.base.reduce((sum, item) => sum + inlineLength(item), 0) + node.rt.length;
    case "group":
      return node.children.reduce((sum, item) => sum + inlineLength(item), 0);
  }
}

/** Slices rich inline content to a UTF-16 range, preserving inline styles,
    links, breaks, images and highlights. */
export function sliceInlineNodes(
  nodes: readonly InlineNode[],
  from: number,
  to: number,
): InlineNode[] {
  const startAt = Math.max(0, from);
  const endAt = Math.max(startAt, to);
  if (endAt <= startAt) return [];
  const out: InlineNode[] = [];
  let cursor = 0;
  for (const node of nodes) {
    const length = inlineLength(node);
    const nodeStart = cursor;
    const nodeEnd = nodeStart + length;
    cursor = nodeEnd;
    if (nodeEnd <= startAt) continue;
    if (nodeStart >= endAt) break;
    const localStart = Math.max(0, startAt - nodeStart);
    const localEnd = Math.min(length, endAt - nodeStart);
    if (localEnd <= localStart) continue;
    switch (node.type) {
      case "text": {
        const text = node.text.slice(localStart, localEnd);
        if (text.length > 0) out.push({ ...node, text });
        break;
      }
      case "group": {
        const children = sliceInlineNodes(node.children, localStart, localEnd);
        if (children.length > 0) out.push({ ...node, children });
        break;
      }
      case "br":
      case "image":
      case "ruby":
        out.push(node);
        break;
    }
  }
  return out;
}

/** Native layout already carries its page plan; a layout without one is a
    single overflowing page (e.g. an error placeholder). */
export function paginateFlow(layout: FlowLayout, pageHeight: number): PagePlan[] {
  if (layout.pages) return layout.pages;
  return [{
    start: 0,
    end: layout.height,
    height: Math.max(1, pageHeight),
    firstUnit: 0,
    endUnit: 0,
  }];
}

export function pageIndexAtY(pages: readonly PagePlan[], y: number): number {
  if (pages.length === 0) return 0;
  let lo = 0;
  let hi = pages.length - 1;
  let result = pages.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pages[mid].end > y + 0.5) {
      result = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return result;
}

export function yOfBlockOffset(
  layout: FlowLayout,
  blockId: string,
  offset: number,
): number | null {
  const block = layout.blocks.get(blockId);
  if (!block) return null;
  const ranges = block.ranges;
  if (ranges && ranges.length > 0) {
    const line = ranges.findIndex((range) => offset >= range.start && offset < range.end);
    if (line >= 0) {
      const laid = block.lines[line];
      if (laid) return laid.y;
    }
  }
  const line = Math.max(
    0,
    Math.min(
      block.lines.length - 1,
      Math.floor((offset / Math.max(1, block.plain.length)) * block.lines.length),
    ),
  );
  return block.lines[line]?.y ?? block.top;
}

export function yOfAnchor(layout: FlowLayout, anchor: string): number | null {
  const y = layout.anchors.get(anchor);
  return y === undefined ? null : y;
}

/** Loads intrinsic image dimensions once per source. A failed lookup is
    cached as zero so layout falls back to the HTML width/height attributes. */
export async function loadImageSizes(
  sources: readonly string[],
  cache: Map<string, ImageSize>,
): Promise<void> {
  const missing = sources.filter((src) => !cache.has(src));
  await Promise.all(
    missing.map(async (src) => {
      try {
        const size = await Image.getSize(src);
        if (size.width > 0 && size.height > 0) {
          cache.set(src, { width: size.width, height: size.height });
        } else {
          cache.set(src, { width: 0, height: 0 });
        }
      } catch {
        cache.set(src, { width: 0, height: 0 });
      }
    }),
  );
}
