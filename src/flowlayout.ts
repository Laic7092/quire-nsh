// Our own box/flow layout over the styled DOM. Widths and box metrics are
// resolved here in a first pass; native <Text> measures each text block at
// its final width; then this module assigns y coordinates and builds a flat
// draw list plus page-break units. Pagination slices this continuous flow by
// clipping — it never re-wraps or re-renders a paragraph fragment.

import { Image } from "nsh";
import type { TextStyle } from "nsh";
import type {
  BookAnnotation,
} from "./annotations";
import {
  resolveLength,
  textFontFamily,
  type ComputedStyle,
  type Length,
  type StyledElement,
  type StyledNode,
  type StyledText,
} from "./docstyle";
import type { Palette } from "./theme";
import type { ReaderSettings } from "./types";

// ---------------------------------------------------------------------------
// Inline content model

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

export interface MeasureRequest {
  id: string;
  width: number;
  textStyle: TextStyle;
  nodes: InlineNode[];
  plain: string;
}

export interface MeasuredLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ascender?: number;
  descender?: number;
}

export interface TextMeasure {
  lines: MeasuredLine[];
  height: number;
}

export interface ImageSize {
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// Flow tree

export interface BoxMetrics {
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  marginTopAuto: boolean;
  marginRightAuto: boolean;
  marginBottomAuto: boolean;
  marginLeftAuto: boolean;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  borderTop: number;
  borderRight: number;
  borderBottom: number;
  borderLeft: number;
  /** Border-box width. */
  width: number;
  /** Content-box width. */
  contentWidth: number;
}

export interface BoxNode {
  kind: "box";
  id: string;
  tag: string;
  attrs: Record<string, string>;
  style: ComputedStyle;
  metrics: BoxMetrics;
  children: FlowNode[];
  hidden: boolean;
  breakBefore: string;
  breakAfter: string;
  breakInside: string;
  keepWithNext: boolean;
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

export interface ImageNode {
  kind: "image";
  id: string;
  tag: string;
  attrs: Record<string, string>;
  style: ComputedStyle;
  metrics: BoxMetrics;
  src: string;
  alt: string;
  width: number;
  height: number;
  href?: string;
  breakBefore: string;
  breakAfter: string;
  breakInside: string;
  avoidGroup?: string;
  align: "left" | "center" | "right";
}

export interface RuleNode {
  kind: "rule";
  id: string;
  tag: string;
  style: ComputedStyle;
  metrics: BoxMetrics;
  height: number;
  breakBefore: string;
  breakAfter: string;
  breakInside: string;
  avoidGroup?: string;
}

export interface TableCell {
  node: BoxNode;
  colspan: number;
  rowspan: number;
  width: number;
  x: number;
}

export interface TableRow {
  cells: TableCell[];
  style: ComputedStyle;
  y: number;
  height: number;
}

export interface TableNode {
  kind: "table";
  id: string;
  tag: string;
  attrs: Record<string, string>;
  style: ComputedStyle;
  metrics: BoxMetrics;
  columns: number[];
  rows: TableRow[];
  headerRows: number;
  x?: number;
  y?: number;
  height?: number;
  hidden: boolean;
  breakBefore: string;
  breakAfter: string;
  breakInside: string;
  avoidGroup?: string;
}

export type FlowNode = BoxNode | TextNode | ImageNode | RuleNode | TableNode;

export interface BuildContext {
  width: number;
  settings: ReaderSettings;
  palette: Palette;
  annotations: readonly BookAnnotation[];
  chapter: number;
  imageSizes: Map<string, ImageSize>;
  /** Global image bounds resolved from the reading area. */
  maxImageWidth?: number;
  /** Maximum height any reader image (block or inline) may take. */
  maxImageHeight?: number;
}

export interface FlowBuild {
  root: BoxNode;
  measures: MeasureRequest[];
  texts: Map<string, TextNode>;
  images: Map<string, { src: string; alt: string; width: number; height: number }>;
  anchors: Map<string, AnchorTarget>;
  width: number;
}

export type AnchorTarget =
  | { kind: "box"; nodeId: string }
  | { kind: "text"; nodeId: string; offset: number };

// ---------------------------------------------------------------------------
// Text style mapping

export function toTextStyle(
  style: ComputedStyle,
  palette: Palette,
  indent?: number,
): TextStyle {
  const family = textFontFamily(style);
  const weight = style.fontWeight >= 600 ? "bold" : style.fontWeight <= 300 ? "normal" : style.fontWeight;
  const result: TextStyle = {
    fontSize: style.fontSize,
    lineHeight: style.lineHeight,
    fontWeight: typeof weight === "number" ? weight : weight,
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
    if (style.textDecorationThickness !== "auto") result.textDecorationThickness = style.textDecorationThickness;
    if (style.textUnderlineOffset !== "auto") result.textUnderlineOffset = style.textUnderlineOffset;
  }
  if (style.textShadow) result.textShadow = style.textShadow;
  if (style.fontVariant.includes("small-caps")) result.fontVariant = ["small-caps"];
  if (style.fontFeatureSettings && style.fontFeatureSettings !== "normal") {
    result.fontFeatureSettings = style.fontFeatureSettings;
  }
  if (style.verticalAlign === "super") result.verticalAlign = "text-top";
  else if (style.verticalAlign === "sub") result.verticalAlign = "text-bottom";
  else if (style.verticalAlign === "text-top" || style.verticalAlign === "text-bottom" || style.verticalAlign === "middle") {
    result.verticalAlign = style.verticalAlign;
  }
  if (style.visibility === "hidden") result.visibility = "hidden";
  return result;
}

function normalizeDecoration(value: string): TextStyle["textDecorationLine"] {
  if (!value || value === "none") return "none";
  const parts = value.split(/\s+/).filter((part) => part === "underline" || part === "line-through");
  if (parts.length === 0) return "none";
  if (parts.includes("underline") && parts.includes("line-through")) return "underline line-through";
  return parts[0] as "underline" | "line-through";
}

export function inlineTextStyle(style: ComputedStyle, palette: Palette): TextStyle {
  return toTextStyle(style, palette);
}

// ---------------------------------------------------------------------------
// Build: box tree + inline content + measurement requests

interface InlineState {
  nodes: InlineNode[];
  plain: string;
  pendingSpace: boolean;
  hasContent: boolean;
  lastWasBreak: boolean;
}

interface BuildState {
  nextId: number;
  nextText: number;
  measures: MeasureRequest[];
  texts: Map<string, TextNode>;
  images: Map<string, { src: string; alt: string; width: number; height: number }>;
  anchors: Map<string, AnchorTarget>;
  ctx: BuildContext;
}

function newId(state: BuildState, prefix: string): string {
  state.nextId += 1;
  return `${prefix}${state.nextId}`;
}

function newTextId(state: BuildState): string {
  state.nextText += 1;
  return `b${state.nextText}`;
}

function isBlockDisplay(display: ComputedStyle["display"]): boolean {
  return (
    display === "block" ||
    display === "list-item" ||
    display === "table" ||
    display === "table-row-group" ||
    display === "table-header-group" ||
    display === "table-footer-group" ||
    display === "table-row" ||
    display === "table-caption"
  );
}

function lenCtx(style: ComputedStyle, ctx: BuildContext) {
  return { fontSize: style.fontSize, rootFontSize: ctx.settings.fontSize };
}

function lengthPx(value: Length | undefined, base: number): number {
  return value ? resolveLength(value, base) : 0;
}

function attrLength(raw: string | undefined, base: number, fontSize: number): number | undefined {
  if (!raw) return undefined;
  const text = raw.trim().toLowerCase();
  if (!text) return undefined;
  const pct = text.match(/^([+-]?\d*\.?\d+)%$/);
  if (pct) return (Number(pct[1]) / 100) * base;
  const num = Number(text);
  if (Number.isFinite(num)) return num;
  return undefined;
}

function boxMetrics(
  attrs: Record<string, string>,
  style: ComputedStyle,
  parentWidth: number,
  isRoot: boolean,
  ctx: BuildContext,
): BoxMetrics {
  const marginTop = lengthPx(style.marginTop, parentWidth);
  const marginRight = lengthPx(style.marginRight, parentWidth);
  const marginBottom = lengthPx(style.marginBottom, parentWidth);
  const marginLeft = lengthPx(style.marginLeft, parentWidth);
  const paddingTop = Math.max(0, lengthPx(style.paddingTop, parentWidth));
  const paddingRight = Math.max(0, lengthPx(style.paddingRight, parentWidth));
  const paddingBottom = Math.max(0, lengthPx(style.paddingBottom, parentWidth));
  const paddingLeft = Math.max(0, lengthPx(style.paddingLeft, parentWidth));
  const borderTop = style.borderTopStyle === "none" || style.borderTopStyle === "hidden" ? 0 : Math.max(0, style.borderTopWidth);
  const borderRight = style.borderRightStyle === "none" || style.borderRightStyle === "hidden" ? 0 : Math.max(0, style.borderRightWidth);
  const borderBottom = style.borderBottomStyle === "none" || style.borderBottomStyle === "hidden" ? 0 : Math.max(0, style.borderBottomWidth);
  const borderLeft = style.borderLeftStyle === "none" || style.borderLeftStyle === "hidden" ? 0 : Math.max(0, style.borderLeftWidth);
  const padBorderX = paddingLeft + paddingRight + borderLeft + borderRight;
  const padBorderY = paddingTop + paddingBottom + borderTop + borderBottom;
  const available = Math.max(0, parentWidth - marginLeft - marginRight);
  let width: number;
  let cssWidth: number | undefined;
  if (style.width) {
    cssWidth = Math.max(0, resolveLength(style.width, parentWidth));
  } else if (attrs.width) {
    cssWidth = attrLength(attrs.width, parentWidth, style.fontSize);
  }
  if (cssWidth !== undefined) {
    if (style.boxSizing === "border-box") {
      width = cssWidth;
    } else {
      width = cssWidth + padBorderX;
    }
  } else {
    width = isRoot ? available : available;
  }
  if (style.minWidth) width = Math.max(width, resolveLength(style.minWidth, parentWidth));
  if (style.maxWidth) width = Math.min(width, resolveLength(style.maxWidth, parentWidth));
  width = Math.max(width, Math.min(padBorderX, Math.max(0, parentWidth - marginLeft - marginRight)));
  // A box whose paddings exceed the available width still keeps content >= 1.
  const contentWidth = Math.max(1, width - padBorderX);
  return {
    marginTop,
    marginRight,
    marginBottom,
    marginLeft,
    marginTopAuto: style.marginTopAuto,
    marginRightAuto: style.marginRightAuto,
    marginBottomAuto: style.marginBottomAuto,
    marginLeftAuto: style.marginLeftAuto,
    paddingTop,
    paddingRight,
    paddingBottom,
    paddingLeft,
    borderTop,
    borderRight,
    borderBottom,
    borderLeft,
    width,
    contentWidth,
  };
}

function resolveMetrics(
  style: ComputedStyle,
  parentWidth: number,
  isRoot: boolean,
  attrs: Record<string, string>,
  ctx: BuildContext,
  tag: string,
): BoxMetrics {
  void tag;
  return boxMetrics(attrs, style, parentWidth, isRoot, ctx);
}

function firstAttr(node: Record<string, string>, ...names: string[]): string | undefined {
  for (const name of names) {
    if (node[name] !== undefined) return node[name];
  }
  return undefined;
}

function imageSrc(el: StyledElement): string | undefined {
  const tag = el.tag;
  if (tag === "img" || tag === "image") return el.attrs.src;
  if (tag === "svg") return el.attrs.src;
  return undefined;
}
const imageSubtreeCache = new WeakMap<StyledNode, boolean>();

/** True when an element contains any replaced image somewhere below it. */
function containsImage(node: StyledNode): boolean {
  const cached = imageSubtreeCache.get(node);
  if (cached !== undefined) return cached;
  let result = false;
  if (node.type === "element") {
    if (node.style.display === "none") {
      result = false;
    } else if ((node.tag === "img" || node.tag === "svg" || node.tag === "image") && imageSrc(node)) {
      result = true;
    } else {
      for (const child of node.children) {
        if (containsImage(child)) {
          result = true;
          break;
        }
      }
    }
  }
  imageSubtreeCache.set(node, result);
  return result;
}

/** Whether every image below an inline node fits inside one text line. */
function inlineImagesFitLine(
  node: StyledNode,
  availableWidth: number,
  ctx: BuildContext,
  lineHeight: number,
): boolean {
  if (node.type === "text") return true;
  if (node.style.display === "none") return true;
  if ((node.tag === "img" || node.tag === "svg" || node.tag === "image") && imageSrc(node)) {
    const size = resolveImageSize(ctx, imageSrc(node)!, node.attrs, node.style, availableWidth, ctx.maxImageHeight);
    return size.height <= lineHeight + 0.5 && size.width <= lineHeight + 0.5;
  }
  for (const child of node.children) {
    if (!inlineImagesFitLine(child, availableWidth, ctx, lineHeight)) return false;
  }
  return true;
}


function resolveImageSize(
  ctx: BuildContext,
  src: string,
  attrs: Record<string, string>,
  style: ComputedStyle,
  availableWidth: number,
  maxHeight?: number,
): { width: number; height: number } {
  const numericAttr = (value: string | undefined): number | undefined => {
    if (!value) return undefined;
    const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(value);
    if (!match) return undefined;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  };
  const attrW = numericAttr(attrs.width);
  const attrH = numericAttr(attrs.height);
  const fallbackIntrinsic =
    attrW !== undefined && attrH !== undefined
      ? { width: attrW, height: attrH }
      : { width: 300, height: 150 };
  const measured = ctx.imageSizes.get(src);
  const intrinsic =
    measured && measured.width > 0 && measured.height > 0
      ? measured
      : fallbackIntrinsic;
  const intrinsicW = Math.max(1, intrinsic.width);
  const intrinsicH = Math.max(1, intrinsic.height);
  const aspect = intrinsicH / intrinsicW;
  let boxW: number | undefined;
  let boxH: number | undefined;
  if (style.width) boxW = Math.max(0, resolveLength(style.width, availableWidth));
  else if (attrs.width) boxW = attrLength(attrs.width, availableWidth, style.fontSize);
  if (style.height) boxH = Math.max(0, resolveLength(style.height, availableWidth));
  else if (attrs.height) boxH = attrLength(attrs.height, availableWidth, style.fontSize);

  let width: number;
  let height: number;
  if (boxW !== undefined && boxH !== undefined) {
    // Both dimensions given: contain the intrinsic image inside that box so
    // the laid-out box keeps the picture's aspect ratio (no stretching and no
    // letterbox gap counted as image height).
    const fit = Math.min(boxW / intrinsicW, boxH / intrinsicH);
    width = intrinsicW * fit;
    height = intrinsicH * fit;
  } else if (boxW !== undefined) {
    width = boxW;
    height = width * aspect;
  } else if (boxH !== undefined) {
    height = boxH;
    width = aspect > 0 ? height / aspect : intrinsicW;
  } else {
    width = intrinsicW;
    height = intrinsicH;
  }
  width = Math.max(1, width);
  height = Math.max(1, height);

  // CSS max-width/height and the global reader bounds all scale both axes
  // together, preserving the intrinsic aspect ratio and the whole image.
  let limitW = Math.max(1, availableWidth);
  if (ctx.maxImageWidth && ctx.maxImageWidth > 0) {
    limitW = Math.min(limitW, ctx.maxImageWidth);
  }
  if (style.maxWidth) {
    const cssMax = resolveLength(style.maxWidth, availableWidth);
    if (cssMax > 0) limitW = Math.min(limitW, cssMax);
  }
  let limitH = maxHeight && maxHeight > 0 ? maxHeight : Infinity;
  if (style.maxHeight) {
    const cssMax = resolveLength(style.maxHeight, availableWidth);
    if (cssMax > 0) limitH = Math.min(limitH, cssMax);
  }
  if (width > limitW) {
    height *= limitW / width;
    width = limitW;
  }
  if (limitH > 0 && height > limitH) {
    width *= limitH / height;
    height = limitH;
  }
  return { width: Math.max(1, width), height: Math.max(1, height) };
}

function applyHighlightRanges(
  nodes: InlineNode[],
  ranges: { start: number; end: number; color: string }[],
  palette: Palette,
): InlineNode[] {
  if (ranges.length === 0) return nodes;
  let cursor = 0;
  function visit(list: InlineNode[]): InlineNode[] {
    const out: InlineNode[] = [];
    for (const node of list) {
      const start = cursor;
      const end = start + inlineLength(node);
      cursor = end;
      const overlapping = ranges.filter((range) => range.start < end && range.end > start);
      if (overlapping.length === 0) {
        out.push(node);
        continue;
      }
      if (node.type === "text") {
        const endLocal = node.text.length;
        let pieceCursor = start;
        for (const range of overlapping) {
          const from = Math.max(0, Math.min(endLocal, range.start - start));
          const to = Math.max(from, Math.min(endLocal, range.end - start));
          if (from > pieceCursor - start) {
            out.push({ ...node, text: node.text.slice(pieceCursor - start, from) });
          }
          const inner = node.text.slice(from, to);
          if (inner.length > 0) {
            out.push({ ...node, text: inner, highlight: range.color });
          }
          pieceCursor = start + to;
        }
        if (pieceCursor - start < endLocal) {
          out.push({ ...node, text: node.text.slice(pieceCursor - start) });
        }
      } else if (node.type === "group") {
        out.push({ ...node, highlight: overlapping[0].color, children: visit(node.children) });
      } else {
        out.push(node);
      }
    }
    return out;
  }
  return visit(nodes);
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
    links, breaks and inline images. Used to render only the lines assigned to
    a page instead of clipping a whole paragraph. */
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
        out.push(node);
        break;
      case "image":
        out.push(node);
        break;
      case "ruby":
        // Ruby is small and usually fits on one line; keep it whole.
        out.push(node);
        break;
    }
  }
  return out;
}

function buildInline(
  children: StyledNode[],
  baseStyle: ComputedStyle,
  state: BuildState,
  ctx: BuildContext,
  anchors: { id: string; offset: number }[],
  plainOut: { value: string },
  pendingMarker: { marker?: MarkerInfo; attach?: (textNode: TextNode) => void; attached?: boolean } | undefined,
  availableWidth: number,
  linkHref?: string,
): InlineNode[] {
  const root = { nodes: [] as InlineNode[] };
  const stack: { container: InlineGroup | typeof root; state: InlineState; close?: () => void }[] = [];

  function inlineStateFor(): InlineState {
    return {
      nodes: [],
      plain: "",
      pendingSpace: false,
      hasContent: false,
      lastWasBreak: false,
    };
  }

  function pushNode(node: InlineNode) {
    const top = stack[stack.length - 1];
    top.state.nodes.push(node);
  }

  function appendText(text: string, style: ComputedStyle) {
    if (!text) return;
    const top = stack[stack.length - 1];
    const ws = style.whiteSpace;
    const preserve = ws === "pre" || ws === "pre-wrap";
    const preserveLines = ws === "pre-line" || preserve;
    if (
      !preserve &&
      !preserveLines &&
      style.textTransform === "none" &&
      !/[\s\u00a0]/.test(text)
    ) {
      let value = text;
      if (top.state.pendingSpace) {
        if (
          (top.state.hasContent || top.state.plain.length > 0) &&
          !top.state.lastWasBreak
        ) {
          value = ` ${value}`;
        }
        top.state.pendingSpace = false;
      }
      const prev = top.state.nodes[top.state.nodes.length - 1];
      if (prev && prev.type === "text" && prev.style === style) prev.text += value;
      else top.state.nodes.push({ type: "text", text: value, style });
      top.state.plain += value;
      top.state.hasContent = true;
      top.state.lastWasBreak = false;
      return;
    }
    const transform = (value: string) => {
      if (style.textTransform === "uppercase") return value.toUpperCase();
      if (style.textTransform === "lowercase") return value.toLowerCase();
      if (style.textTransform === "capitalize") return value.replace(/(^|[\s\u00a0])(\S)/g, (_, a: string, b: string) => a + b.toUpperCase());
      return value;
    };
    if (preserve) {
      const value = transform(text.replace(/\t/g, "    ").replace(/\r\n?/g, "\n"));
      if (!value) return;
      const prev = top.state.nodes[top.state.nodes.length - 1];
      if (prev && prev.type === "text" && prev.style === style) prev.text += value;
      else top.state.nodes.push({ type: "text", text: value, style });
      top.state.plain += value;
      top.state.hasContent = top.state.hasContent || value.trim().length > 0;
      top.state.lastWasBreak = value.endsWith("\n");
      return;
    }
    let buffer = "";
    const flush = () => {
      if (!buffer) return;
      const value = transform(buffer);
      const prev = top.state.nodes[top.state.nodes.length - 1];
      if (prev && prev.type === "text" && prev.style === style) prev.text += value;
      else top.state.nodes.push({ type: "text", text: value, style });
      top.state.plain += value;
      top.state.hasContent = top.state.hasContent || value.trim().length > 0;
      top.state.lastWasBreak = false;
      buffer = "";
    };
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "\u00a0") {
        top.state.pendingSpace = false;
        buffer += ch;
        continue;
      }
      const isSpace = /\s/.test(ch);
      if (isSpace) {
        if (ws === "pre-line" && ch === "\n") {
          flush();
          if (!top.state.lastWasBreak) {
            pushNode({ type: "br", style });
            top.state.plain += "\n";
            top.state.lastWasBreak = true;
          }
          top.state.pendingSpace = false;
          continue;
        }
        if (ws === "nowrap") {
          top.state.pendingSpace = true;
          continue;
        }
        top.state.pendingSpace = true;
        continue;
      }
      if (top.state.pendingSpace) {
        if ((top.state.hasContent || buffer.length > 0 || top.state.plain.length > 0) && !top.state.lastWasBreak) {
          buffer += " ";
        }
        top.state.pendingSpace = false;
      }
      buffer += ch;
    }
    flush();
  }

  function visit(node: StyledNode) {
    if (node.type === "text") {
      appendText(node.text, node.style);
      return;
    }
    const style = node.style;
    if (style.display === "none") return;
    const tag = node.tag;
    if (tag === "br") {
      const top = stack[stack.length - 1];
      if (top.state.pendingSpace) top.state.pendingSpace = false;
      pushNode({ type: "br", style });
      top.state.plain += "\n";
      top.state.lastWasBreak = true;
      top.state.hasContent = true;
      return;
    }
    if (tag === "img" || (tag === "svg" && node.attrs.src)) {
      const src = imageSrc(node);
      if (!src) return;
      const top = stack[stack.length - 1];
      const width = topWidth();
      const size = resolveImageSize(ctx, src, node.attrs, style, width, ctx.maxImageHeight);
      const alt = node.attrs.alt ?? "";
      if (node.attrs.id) anchors.push({ id: node.attrs.id, offset: top.state.plain.length });
      if (node.attrs.name) anchors.push({ id: node.attrs.name, offset: top.state.plain.length });
      pushNode({
        type: "image",
        src,
        alt,
        width: size.width,
        height: size.height,
        style,
        onImage: true,
      });
      // Native text layout reports an inline attachment as one U+FFFC
      // character whatever its alt text is; matching that keeps line ranges
      // aligned so paged fragments can slice the real image and its links.
      top.state.plain += "\ufffc";
      top.state.hasContent = true;
      top.state.lastWasBreak = false;
      top.state.pendingSpace = false;
      return;
    }
    if (tag === "ruby") {
      const top = stack[stack.length - 1];
      const baseNodes: InlineNode[] = [];
      let rt = "";
      for (const child of node.children) {
        if (child.type === "element" && child.tag === "rt") {
          rt += flattenText(child);
          continue;
        }
        if (child.type === "element" && child.tag === "rp") continue;
        const saved = stack[stack.length - 1];
        const temp: InlineGroup = { type: "group", style, children: [] };
        // Build the base children into a temporary container.
        const beforeLen = saved.state.nodes.length;
        // Simpler: recursively collect base inline nodes by temporarily pushing a group.
        stack.push({ container: temp, state: inlineStateFor() });
        visit(child);
        const popped = stack.pop()!;
        baseNodes.push(...popped.state.nodes);
        saved.state.plain += popped.state.plain;
        void beforeLen;
      }
      const basePlain = baseNodes.reduce((sum, item) => sum + inlineLength(item), 0);
      pushNode({ type: "ruby", base: baseNodes, rt, style });
      top.state.plain += rt;
      top.state.hasContent = true;
      top.state.lastWasBreak = false;
      return;
    }
    const isLink = tag === "a" && !!node.attrs.href;
    const group: InlineGroup = {
      type: "group",
      style,
      children: [],
      ...(isLink ? { href: node.attrs.href } : {}),
    };
    if (node.attrs.id) {
      const top = stack[stack.length - 1];
      anchors.push({ id: node.attrs.id, offset: currentPlain(top) });
    }
    if (node.attrs.name) {
      const top = stack[stack.length - 1];
      anchors.push({ id: node.attrs.name, offset: currentPlain(top) });
    }
    // Inline box background/padding / border approximation.
    if (style.backgroundColor) group.highlight = style.backgroundColor;
    stack.push({ container: group, state: inlineStateFor() });
    for (const child of node.children) visit(child);
    const popped = stack.pop()!;
    if (popped.state.nodes.length > 0) {
      group.children = popped.state.nodes;
      const top = stack[stack.length - 1];
      top.state.nodes.push(group);
      top.state.plain += popped.state.plain;
      top.state.hasContent = top.state.hasContent || popped.state.hasContent;
      top.state.lastWasBreak = popped.state.lastWasBreak;
    } else {
      const top = stack[stack.length - 1];
      top.state.plain += popped.state.plain;
    }
  }

  function currentPlain(top: { state: InlineState }): number {
    return top.state.plain.length;
  }

  function flattenText(node: StyledNode): string {
    if (node.type === "text") return node.text;
    return node.children.map(flattenText).join("");
  }

  function topWidth(): number {
    return availableWidth;
  }

  stack.push({ container: root, state: inlineStateFor() });
  for (const child of children) visit(child);
  const finalState = stack.pop()!;
  let nodes = finalState.state.nodes;
  // Combine trailing spaces / trim at the end.
  let plain = finalState.state.plain.trimEnd();
  plainOut.value = plain;
  // Apply annotation highlights on the plain text.
  const highlights = ctx.annotations;
  if (highlights.length > 0 && plain.length > 0) {
    const ranges: { start: number; end: number; color: string }[] = [];
    for (const item of highlights) {
      const text = item.text.trim();
      let at = plain.indexOf(text);
      while (at >= 0 && ranges.some((range) => at < range.end && at + text.length > range.start)) {
        at = plain.indexOf(text, at + 1);
      }
      if (at >= 0) {
        ranges.push({
          start: at,
          end: at + text.length,
          color: ctx.palette.background === "#131316" ? "#facc1555" : "#fde68a",
        });
      }
    }
    if (ranges.length > 0) nodes = applyHighlightRanges(nodes, ranges, ctx.palette);
  }
  // A link around block content (HTML allows it) hands its href down to
  // the inline runs built inside; wrap the run so its text and inline
  // images keep their link.
  if (linkHref && nodes.length > 0) {
    const zero: Length = { px: 0, pct: 0 };
    const linkStyle: ComputedStyle = {
      ...baseStyle,
      backgroundColor: null,
      paddingTop: zero,
      paddingRight: zero,
      paddingBottom: zero,
      paddingLeft: zero,
      borderRadius: 0,
    };
    nodes = [{ type: "group", style: linkStyle, href: linkHref, children: nodes }];
  }
  // Anchor offsets were recorded before trailing trim; clamp them.
  for (const anchor of anchors) anchor.offset = Math.min(anchor.offset, plain.length);
  return nodes;
}

function buildTable(
  el: StyledElement,
  style: ComputedStyle,
  parentWidth: number,
  state: BuildState,
  ctx: BuildContext,
  attrs: Record<string, string>,
  inheritedBreak: { before?: string; after?: string; avoidGroup?: string },
  linkHref?: string,
): TableNode {
  const metrics = resolveMetrics(style, parentWidth, false, attrs, ctx, "table");
  const id = newId(state, "b");
  // Table width: CSS width or available width; shrink to fit isn't implemented
  // (EPUB tables almost always specify or take the column width).
  const tableWidth = metrics.width;
  const contentWidth = metrics.contentWidth;

  // Collect rows, traversing table section wrappers.
  const rowElements: { el: StyledElement; header: boolean; cells: StyledElement[] }[] = [];
  const collectRows = (node: StyledNode, inHeader: boolean) => {
    if (node.type === "text") return;
    if (node.tag === "tr") {
      rowElements.push({
        el: node,
        header: inHeader,
        cells: node.children.filter(
          (child): child is StyledElement =>
            child.type === "element" &&
            (child.tag === "td" || child.tag === "th" || child.style.display === "table-cell"),
        ),
      });
      return;
    }
    if (node.tag === "caption") return;
    const header = inHeader || node.tag === "thead";
    for (const child of node.children) {
      if (child.type === "element" && (child.tag === "tr" || child.tag === "thead" || child.tag === "tbody" || child.tag === "tfoot")) {
        collectRows(child, header);
      }
    }
  };
  collectRows(el, false);
  // A row element's direct cells: rows may also have been collected with
  // children distributed; handle direct tr children of table too.
  if (rowElements.length === 0) {
    for (const child of el.children) {
      if (child.type === "element" && child.tag === "tr") {
        rowElements.push({
          el: child,
          header: false,
          cells: child.children.filter(
            (cell): cell is StyledElement => cell.type === "element" && (cell.tag === "td" || cell.tag === "th"),
          ),
        });
      }
    }
  }

  const maxCols = rowElements.reduce(
    (max, row) =>
      Math.max(
        max,
        row.cells.reduce((sum, cell) => sum + Math.max(1, Number(cell.attrs.colspan ?? "1") || 1), 0),
      ),
    0,
  );
  const columns = new Array(Math.max(1, maxCols)).fill(0);
  const specified = new Array(columns.length).fill(0);
  const hasSpecified = new Array(columns.length).fill(false);
  for (const row of rowElements) {
    let col = 0;
    for (const cell of row.cells) {
      const span = Math.max(1, Math.floor(Number(cell.attrs.colspan ?? "1") || 1));
      if (span === 1) {
        const declWidth =
          cell.style.width ??
          (cell.attrs.width ? (() => {
            const px = attrLength(cell.attrs.width, contentWidth, cell.style.fontSize);
            return px === undefined ? undefined : { px: 0, pct: 0 };
          })() : undefined);
        if (cell.style.width) {
          const w = resolveLength(cell.style.width, contentWidth);
          if (w > 0) {
            specified[col] = Math.max(specified[col], w);
            hasSpecified[col] = true;
          }
        } else if (cell.attrs.width) {
          const w = attrLength(cell.attrs.width, contentWidth, cell.style.fontSize);
          if (w !== undefined && w > 0) {
            specified[col] = Math.max(specified[col], w);
            hasSpecified[col] = true;
          }
        }
        void declWidth;
      }
      col += span;
    }
  }
  const explicitTotal = specified.reduce((sum, value, index) => sum + (hasSpecified[index] ? value : 0), 0);
  const autoCols = hasSpecified.filter((flag) => !flag).length;
  if (autoCols === 0) {
    // Scale specified widths to the table width.
    const scale = explicitTotal > 0 ? contentWidth / explicitTotal : 1;
    for (let i = 0; i < columns.length; i += 1) columns[i] = specified[i] * scale;
  } else if (explicitTotal >= contentWidth) {
    const scale = contentWidth / explicitTotal;
    const autoWidth = Math.max(1, contentWidth / columns.length / 4);
    for (let i = 0; i < columns.length; i += 1) {
      columns[i] = hasSpecified[i] ? specified[i] * scale : autoWidth;
    }
  } else {
    const autoWidth = (contentWidth - explicitTotal) / autoCols;
    for (let i = 0; i < columns.length; i += 1) columns[i] = hasSpecified[i] ? specified[i] : autoWidth;
  }
  // Normalize slight rounding so cells never overflow the content box.
  const total = columns.reduce((sum, value) => sum + value, 0);
  if (total > 0 && Math.abs(total - contentWidth) > 1) {
    const scale = contentWidth / total;
    for (let i = 0; i < columns.length; i += 1) columns[i] *= scale;
  }

  const rows: TableRow[] = [];
  let headerRows = 0;
  for (const rowData of rowElements) {
    if (rowData.header) headerRows += 1;
    const cells: TableCell[] = [];
    let col = 0;
    for (const cellEl of rowData.cells) {
      const colspan = Math.max(1, Math.min(columns.length - col, Math.floor(Number(cellEl.attrs.colspan ?? "1") || 1)));
      const rowspan = Math.max(1, Math.floor(Number(cellEl.attrs.rowspan ?? "1") || 1));
      const cellWidth = columns.slice(col, col + colspan).reduce((sum, value) => sum + value, 0);
      const cellMetrics = boxForCell(cellEl.style, cellWidth, ctx, cellEl.tag, cellEl.attrs);
      const nodeId = newId(state, "b");
      const cellNode: BoxNode = {
        kind: "box",
        id: nodeId,
        tag: cellEl.tag,
        attrs: cellEl.attrs,
        style: cellEl.style,
        metrics: cellMetrics,
        children: [],
        hidden: cellEl.style.visibility === "hidden",
        breakBefore: "auto",
        breakAfter: "auto",
        breakInside: "avoid",
        keepWithNext: false,
      };
      if (cellEl.attrs.id || cellEl.attrs.name) {
        state.anchors.set(cellEl.attrs.id ?? cellEl.attrs.name!, { kind: "box", nodeId });
      }
      cellNode.children = buildChildren(cellEl, cellMetrics.contentWidth, state, ctx, undefined, linkHref);
      cells.push({ node: cellNode, colspan, rowspan, width: cellWidth, x: 0 });
      col += colspan;
    }
    rows.push({ cells, style: rowData.el.style, y: 0, height: 0 });
  }
  const table: TableNode = {
    kind: "table",
    id,
    tag: "table",
    attrs,
    style,
    metrics,
    columns,
    rows,
    headerRows,
    hidden: style.visibility === "hidden",
    breakBefore: normalizeBreak(style.breakBefore),
    breakAfter: normalizeBreak(style.breakAfter),
    breakInside: style.breakInside === "avoid" ? "avoid" : "auto",
    avoidGroup: style.breakInside === "avoid" ? id : inheritedBreak.avoidGroup,
  };
  if (inheritedBreak.before && table.breakBefore === "auto") table.breakBefore = inheritedBreak.before;
  if (inheritedBreak.after && table.breakAfter === "auto") table.breakAfter = inheritedBreak.after;
  return table;
}

function boxForCell(
  style: ComputedStyle,
  cellWidth: number,
  ctx: BuildContext,
  tag: string,
  attrs: Record<string, string>,
): BoxMetrics {
  const pad = {
    t: Math.max(0, resolveLength(style.paddingTop, cellWidth)),
    r: Math.max(0, resolveLength(style.paddingRight, cellWidth)),
    b: Math.max(0, resolveLength(style.paddingBottom, cellWidth)),
    l: Math.max(0, resolveLength(style.paddingLeft, cellWidth)),
  };
  const border = {
    t: style.borderTopStyle === "none" || style.borderTopStyle === "hidden" ? 0 : Math.max(0, style.borderTopWidth),
    r: style.borderRightStyle === "none" || style.borderRightStyle === "hidden" ? 0 : Math.max(0, style.borderRightWidth),
    b: style.borderBottomStyle === "none" || style.borderBottomStyle === "hidden" ? 0 : Math.max(0, style.borderBottomWidth),
    l: style.borderLeftStyle === "none" || style.borderLeftStyle === "hidden" ? 0 : Math.max(0, style.borderLeftWidth),
  };
  void tag;
  void attrs;
  const width = Math.max(1, cellWidth);
  const contentWidth = Math.max(1, width - pad.l - pad.r - border.l - border.r);
  return {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    marginTopAuto: false,
    marginRightAuto: false,
    marginBottomAuto: false,
    marginLeftAuto: false,
    paddingTop: pad.t,
    paddingRight: pad.r,
    paddingBottom: pad.b,
    paddingLeft: pad.l,
    borderTop: border.t,
    borderRight: border.r,
    borderBottom: border.b,
    borderLeft: border.l,
    width,
    contentWidth,
  };
}

function normalizeBreak(value: string): string {
  if (!value) return "auto";
  if (value === "always") return "page";
  if (value === "avoid-page" || value === "avoid-column") return "avoid";
  return value;
}

function markerForList(
  listEl: StyledElement,
  index: number,
  listStyle: ComputedStyle,
): { text: string; style: ComputedStyle } {
  const type = listEl.tag === "ol"
    ? (listStyle.listStyleType === "disc" ? "decimal" : listStyle.listStyleType)
    : listStyle.listStyleType;
  if (type === "none") return { text: "", style: listStyle };
  const start = Number(listEl.attrs.start ?? "1");
  const n = (Number.isFinite(start) ? start : 1) + index;
  let text: string;
  switch (type) {
    case "circle":
      text = "◦";
      break;
    case "square":
      text = "▪";
      break;
    case "disc":
      text = "•";
      break;
    case "lower-alpha":
    case "lower-latin":
      text = toAlpha(n).toLowerCase() + ".";
      break;
    case "upper-alpha":
    case "upper-latin":
      text = toAlpha(n).toUpperCase() + ".";
      break;
    case "lower-roman":
      text = toRoman(n).toLowerCase() + ".";
      break;
    case "upper-roman":
      text = toRoman(n).toUpperCase() + ".";
      break;
    case "decimal-leading-zero":
      text = String(n).padStart(2, "0") + ".";
      break;
    case "cjk-ideographic":
    case "japanese-formal":
    case "japanese-informal":
      text = toChineseNumber(n);
      break;
    case "decimal":
    default:
      text = `${n}.`;
      break;
  }
  return { text, style: listStyle };
}

function toAlpha(n: number): string {
  let value = Math.max(1, Math.floor(n));
  let out = "";
  while (value > 0) {
    value -= 1;
    out = String.fromCharCode(97 + (value % 26)) + out;
    value = Math.floor(value / 26);
  }
  return out;
}

function toRoman(n: number): string {
  let value = Math.max(1, Math.floor(n));
  const table: [number, string][] = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let out = "";
  for (const [num, sym] of table) {
    while (value >= num) {
      out += sym;
      value -= num;
    }
  }
  return out;
}

function toChineseNumber(n: number): string {
  const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  const value = Math.floor(n);
  if (value <= 0) return String(value);
  if (value < 10) return digits[value];
  if (value < 20) return `十${value === 10 ? "" : digits[value - 10]}`;
  if (value < 100) {
    const tens = Math.floor(value / 10);
    const ones = value % 10;
    return `${digits[tens]}十${ones ? digits[ones] : ""}`;
  }
  return String(value);
}

function containsBlockElement(node: StyledNode, root = true): boolean {
  if (node.type !== "element") return false;
  if (node.style.display === "none") return false;
  if (!root && (isBlockDisplay(node.style.display) || node.tag === "table")) return true;
  return node.children.some((child) => containsBlockElement(child, false));
}

/** Collapses one plain text child exactly like the generic inline builder. */
function plainSingleText(
  style: ComputedStyle,
  raw: string,
): string | null {
  const ws = style.whiteSpace;
  if (ws === "pre" || ws === "pre-wrap" || ws === "pre-line") return null;
  if (raw.includes("\u00a0")) return null;
  let value = raw.replace(/[^\S\u00a0]+/g, " ");
  if (value.startsWith(" ")) value = value.slice(1);
  if (value.endsWith(" ")) value = value.slice(0, -1);
  if (style.textTransform === "uppercase") value = value.toUpperCase();
  else if (style.textTransform === "lowercase") value = value.toLowerCase();
  else if (style.textTransform === "capitalize") {
    value = value.replace(/(^|[\s\u00a0])(\S)/g, (_, a: string, b: string) => a + b.toUpperCase());
  }
  return value;
}

function buildSingleTextChild(
  el: StyledElement,
  contentWidth: number,
  state: BuildState,
  ctx: BuildContext,
  pendingMarker: { marker?: MarkerInfo; attach?: (node: TextNode) => void; attached?: boolean } | undefined,
): FlowNode[] | null {
  if (el.children.length !== 1) return null;
  const child = el.children[0];
  if (child.type !== "text" || child.style !== el.style) return null;
  if (ctx.annotations.length > 0) return null;
  const plain = plainSingleText(el.style, child.text);
  if (plain === null) return null;
  if (plain.length === 0) return [];
  const style = el.style;
  const nodes: InlineNode[] = [{ type: "text", text: plain, style }];
  const id = newTextId(state);
  const textNode: TextNode = {
    kind: "text",
    id,
    tag: el.tag,
    attrs: el.attrs,
    style,
    width: contentWidth,
    nodes,
    plain,
    breakBefore: normalizeBreak(style.breakBefore),
    breakAfter: normalizeBreak(style.breakAfter),
    breakInside: style.breakInside === "avoid" ? "avoid" : "auto",
    keepWithNext: el.tag === "h1" || el.tag === "h2" || el.tag === "h3" || el.tag === "h4" || el.tag === "h5" || el.tag === "h6",
    anchors: [],
    highlighted: false,
    ...(pendingMarker?.marker ? { marker: pendingMarker.marker } : {}),
  };
  if (pendingMarker?.marker) {
    pendingMarker.attached = true;
    pendingMarker.attach?.(textNode);
  }
  if (textNode.breakInside === "avoid") textNode.avoidGroup = textNode.id;
  state.texts.set(id, textNode);
  const textStyle = toTextStyle(style, ctx.palette, resolveLength(style.textIndent, contentWidth));
  state.measures.push({
    id,
    width: contentWidth,
    textStyle,
    nodes,
    plain,
  });
  return [textNode];
}

function buildChildren(
  el: StyledElement,
  contentWidth: number,
  state: BuildState,
  ctx: BuildContext,
  pendingMarker: { marker?: MarkerInfo; attach?: (node: TextNode) => void; attached?: boolean } | undefined,
  linkHref?: string,
): FlowNode[] {
  if (!linkHref) {
    const fast = buildSingleTextChild(
      el,
      contentWidth,
      state,
      ctx,
      pendingMarker,
    );
    if (fast) return fast;
  }
  const out: FlowNode[] = [];
  let listCounter = 0;
  let listType: StyledElement | null = null;
  const style = el.style;
  const listStyle = style;
  // The list's own computed style applies to its markers.
  const isList = el.tag === "ul" || el.tag === "ol" || el.tag === "menu";
  if (isList) {
    listType = el;
    listCounter = 0;
  }

  const inheritedBreak: { before?: string; after?: string; avoidGroup?: string } = {};
  if (style.breakBefore !== "auto") inheritedBreak.before = normalizeBreak(style.breakBefore);
  if (style.breakAfter !== "auto") inheritedBreak.after = normalizeBreak(style.breakAfter);
  if (style.breakInside === "avoid") inheritedBreak.avoidGroup = el.attrs.id ?? undefined;

  // Inline buffer.
  let inlineBuffer: StyledNode[] = [];
  const flushInline = () => {
    if (inlineBuffer.length === 0) return;
    const anchorMarks: { id: string; offset: number }[] = [];
    const plainBox = { value: "" };
    const nodes = buildInline(
      inlineBuffer,
      style,
      state,
      ctx,
      anchorMarks,
      plainBox,
      pendingMarker,
      contentWidth,
      linkHref,
    );
    inlineBuffer = [];
    const plain = plainBox.value;
    const hasVisible = nodes.some((node) => node.type !== "text" || node.text.trim().length > 0 || node.text === "\u00a0");
    if (plain.length === 0 && !hasVisible) return;
    const id = newTextId(state);
    const textNode: TextNode = {
      kind: "text",
      id,
      tag: el.tag,
      attrs: el.attrs,
      style,
      width: contentWidth,
      nodes,
      plain,
      breakBefore: normalizeBreak(style.breakBefore),
      breakAfter: normalizeBreak(style.breakAfter),
      breakInside: style.breakInside === "avoid" ? "avoid" : "auto",
      keepWithNext: el.tag === "h1" || el.tag === "h2" || el.tag === "h3" || el.tag === "h4" || el.tag === "h5" || el.tag === "h6",
      anchors: anchorMarks,
      highlighted: false,
      ...(pendingMarker?.marker ? { marker: pendingMarker.marker } : {}),
    };
    if (pendingMarker?.marker) {
      pendingMarker.attached = true;
      pendingMarker.attach?.(textNode);
    }
    if (textNode.breakInside === "avoid") textNode.avoidGroup = textNode.id;
    state.texts.set(id, textNode);
    const textStyle = toTextStyle(style, ctx.palette, resolveLength(style.textIndent, contentWidth));
    state.measures.push({
      id,
      width: contentWidth,
      textStyle,
      nodes,
      plain,
    });
    for (const mark of anchorMarks) {
      if (!state.anchors.has(mark.id)) {
        state.anchors.set(mark.id, { kind: "text", nodeId: id, offset: mark.offset });
      }
    }
    out.push(textNode);
  };

  for (const child of el.children) {
    if (child.type === "text") {
      inlineBuffer.push(child);
      continue;
    }
    const childStyle = child.style;
    if (childStyle.display === "none") continue;
    const tag = child.tag;
    const display = childStyle.display;
    const isTable = tag === "table" || display === "table";
    const isBlock = isBlockDisplay(display) || isTable;
    // A small inline image that fits inside one line keeps its inline
    // structure. Native Text does not add a tall inline Image's height to its
    // line boxes, so only images taller than a line are promoted to atomic
    // block content (or an inline wrapper holding such an image).
    const hasImage = !isBlock && containsImage(child);
    const inlineLineHeight = Math.max(1, style.lineHeight || style.fontSize * 1.4 || 16);
    const fitsInline =
      !hasImage ||
      inlineImagesFitLine(child, contentWidth, ctx, inlineLineHeight);
    const childHref = tag === "a" && child.attrs.href ? child.attrs.href : linkHref;
    // An <a> around blocks (or around an image too tall for a line) keeps
    // its link by unwrapping into the children with the href handed down.
    const blockLink =
      tag === "a" &&
      !!child.attrs.href &&
      (isBlock || !fitsInline || containsBlockElement(child));
    if (blockLink) {
      flushInline();
      out.push(
        ...buildChildren(child, contentWidth, state, ctx, pendingMarker, child.attrs.href),
      );
      continue;
    }

    if (!isBlock && fitsInline) {
      inlineBuffer.push(child);
      continue;
    }
    flushInline();

    if (isTable) {
      const caption = child.children.find(
        (grand): grand is StyledElement => grand.type === "element" && grand.tag === "caption",
      );
      if (caption) {
        const captionBox = buildBox(caption, contentWidth, state, ctx, {});
        if (captionBox) out.push(captionBox);
      }
      out.push(
        buildTable(child, childStyle, contentWidth, state, ctx, child.attrs, inheritedBreak, childHref),
      );
      continue;
    }
    if ((tag === "img" || tag === "svg" || tag === "image") && imageSrc(child)) {
      const src = imageSrc(child)!;
      const isFloat = childStyle.float === "left" || childStyle.float === "right";
      const metrics = resolveMetrics(childStyle, contentWidth, false, child.attrs, ctx, tag);
      const size = resolveImageSize(ctx, src, child.attrs, childStyle, Math.max(1, contentWidth - metrics.marginLeft - metrics.marginRight - metrics.paddingLeft - metrics.paddingRight), ctx.maxImageHeight);
      const id = newId(state, "b");
      if (child.attrs.id || child.attrs.name) {
        state.anchors.set(child.attrs.id ?? child.attrs.name!, { kind: "box", nodeId: id });
      }
      const align: ImageNode["align"] =
        childStyle.float === "left" ? "left" : childStyle.float === "right" ? "right"
          : childStyle.marginLeftAuto && childStyle.marginRightAuto ? "center"
          : style.textAlign === "center" ? "center"
          : style.textAlign === "right" || style.textAlign === "end" ? "right"
          : "left";
      const node: ImageNode = {
        kind: "image",
        id,
        tag,
        attrs: child.attrs,
        style: childStyle,
        metrics: { ...metrics, width: size.width, contentWidth: size.width },
        src,
        alt: child.attrs.alt ?? "",
        width: size.width,
        height: size.height,
        ...(childHref ? { href: childHref } : {}),
        breakBefore: inheritedBreak.before ?? normalizeBreak(childStyle.breakBefore),
        breakAfter: inheritedBreak.after ?? normalizeBreak(childStyle.breakAfter),
        breakInside: childStyle.breakInside === "avoid" ? "avoid" : "auto",
        align,
      };
      if (node.breakInside === "avoid") node.avoidGroup = id;
      state.images.set(src, { src, alt: node.alt, width: size.width, height: size.height });
      out.push(node);
      continue;
    }
    if (tag === "hr") {
      const metrics = resolveMetrics(childStyle, contentWidth, false, child.attrs, ctx, tag);
      const id = newId(state, "b");
      const height = Math.max(
        childStyle.borderTopWidth,
        childStyle.height ? resolveLength(childStyle.height, contentWidth) : 0,
        1,
      );
      const node: RuleNode = {
        kind: "rule",
        id,
        tag,
        style: childStyle,
        metrics: { ...metrics, width: metrics.width, contentWidth: metrics.contentWidth },
        height,
        breakBefore: inheritedBreak.before ?? normalizeBreak(childStyle.breakBefore),
        breakAfter: inheritedBreak.after ?? normalizeBreak(childStyle.breakAfter),
        breakInside: childStyle.breakInside === "avoid" ? "avoid" : "auto",
        avoidGroup: childStyle.breakInside === "avoid" ? id : inheritedBreak.avoidGroup,
      };
      out.push(node);
      continue;
    }
    if (tag === "img") continue;
    // Regular block box.
    const liMarker = (tag === "li" || display === "list-item")
      ? (() => {
          listCounter += 1;
          const markerInfo = markerForList(
            listType ?? ({ tag: "ul", attrs: {} } as StyledElement),
            listCounter - 1,
            listStyle,
          );
          if (!markerInfo.text) return undefined;
          const width = Math.max(markerInfo.style.fontSize * 1.4, 12);
          return {
            marker: { text: markerInfo.text, width, style: markerInfo.style } as MarkerInfo,
            attach: undefined as ((node: TextNode) => void) | undefined,
            attached: false,
          };
        })()
      : undefined;
    const box = buildBox(child, contentWidth, state, ctx, inheritedBreak, liMarker, childHref);
    if (box && liMarker && !liMarker.attached) {
      // No text child: attach the marker to the first descendant text node.
      attachMarkerToFirstText(box, liMarker.marker);
    }
    if (box) out.push(box);
  }
  // Merge a trailing pending marker onto the last created text when the li
  // had a single anonymous text node already handled via pendingMarker.
  flushInline();
  return out;
}

function attachMarkerToFirstText(node: FlowNode, marker: MarkerInfo) {
  if (node.kind === "text") {
    if (!node.marker) node.marker = marker;
    return;
  }
  if (node.kind === "box") {
    for (const child of node.children) {
      if (child.kind === "text" && !child.marker) {
        child.marker = marker;
        return;
      }
      if (child.kind === "box") {
        attachMarkerToFirstText(child, marker);
        return;
      }
    }
  }
}

function buildBox(
  el: StyledElement,
  parentWidth: number,
  state: BuildState,
  ctx: BuildContext,
  inheritedBreak: { before?: string; after?: string; avoidGroup?: string },
  pendingMarker?: { marker: MarkerInfo; attach?: (node: TextNode) => void; attached?: boolean },
  linkHref?: string,
): BoxNode | null {
  const style = el.style;
  if (style.display === "none") return null;
  const metrics = boxMetrics(el.attrs, style, parentWidth, el.tag === "body", ctx);
  const id = newId(state, "b");
  // Resolve list-item marker context before children.
  let markerCtx = pendingMarker;
  if (el.tag === "li" || style.display === "list-item") {
    // buildChildren assigns markers for li children; this branch is for a
    // nested box created from a li itself when li isn't handled as a marker
    // holder in buildChildren.
    markerCtx = pendingMarker;
  }
  const node: BoxNode = {
    kind: "box",
    id,
    tag: el.tag,
    attrs: el.attrs,
    style,
    metrics,
    children: [],
    hidden: style.visibility === "hidden",
    breakBefore: inheritedBreak.before ?? normalizeBreak(style.breakBefore),
    breakAfter: inheritedBreak.after ?? normalizeBreak(style.breakAfter),
    breakInside: style.breakInside === "avoid" ? "avoid" : "auto",
    keepWithNext: el.tag === "h1" || el.tag === "h2" || el.tag === "h3" || el.tag === "h4" || el.tag === "h5" || el.tag === "h6",
  };
  if (el.attrs.id || el.attrs.name) {
    state.anchors.set(el.attrs.id ?? el.attrs.name!, { kind: "box", nodeId: id });
  }
  // Propagate avoid group to all descendants when break-inside avoid.
  const groupId = style.breakInside === "avoid" ? id : inheritedBreak.avoidGroup;
  node.children = buildChildren(el, metrics.contentWidth, state, ctx, markerCtx, linkHref);
  if (groupId) markAvoidGroup(node.children, groupId);
  // Propagate break-before/after to first/last descendant unit if the box
  // itself has no direct drawable unit.
  propagateBreaks(node);
  return node;
}

function markAvoidGroup(children: FlowNode[], groupId: string) {
  for (const child of children) {
    if (child.kind === "box") {
      markAvoidGroup(child.children, groupId);
    } else if (child.kind !== "table") {
      if (!child.avoidGroup) child.avoidGroup = groupId;
    }
  }
}

function propagateBreaks(box: BoxNode) {
  const first = firstFlowNode(box.children);
  const last = lastFlowNode(box.children);
  if (first && box.breakBefore !== "auto" && "breakBefore" in first) {
    if (first.breakBefore === "auto") first.breakBefore = box.breakBefore;
  }
  if (last && box.breakAfter !== "auto" && "breakAfter" in last) {
    if (last.breakAfter === "auto") last.breakAfter = box.breakAfter;
  }
  if (box.keepWithNext && last && "keepWithNext" in last) {
    last.keepWithNext = true;
  }
}

function firstFlowNode(children: FlowNode[]): FlowNode | null {
  for (const child of children) {
    if (child.kind === "box") {
      const found = firstFlowNode(child.children);
      if (found) return found;
    } else return child;
  }
  return null;
}

function lastFlowNode(children: FlowNode[]): FlowNode | null {
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index];
    if (child.kind === "box") {
      const found = lastFlowNode(child.children);
      if (found) return found;
    } else return child;
  }
  return null;
}

export function buildFlow(body: StyledElement, inputCtx: BuildContext): FlowBuild {
  // Highlights/notes for this chapter are the same for every text block;
  // filter once instead of scanning all annotations per paragraph.
  const ctx: BuildContext = inputCtx.annotations.length > 0
    ? {
        ...inputCtx,
        annotations: inputCtx.annotations.filter(
          (item) =>
            item.chapter === inputCtx.chapter &&
            (item.kind === "highlight" || item.kind === "note") &&
            item.text.trim().length > 0,
        ),
      }
    : inputCtx;
  const state: BuildState = {
    nextId: 0,
    nextText: 0,
    measures: [],
    texts: new Map(),
    images: new Map(),
    anchors: new Map(),
    ctx,
  };
  const root = buildBox(body, ctx.width, state, ctx, {});
  if (!root) {
    // An empty body still needs a box for layout.
    const metrics = resolveMetrics(body.style, ctx.width, true, body.attrs, ctx, "body");
    const empty: BoxNode = {
      kind: "box",
      id: newId(state, "b"),
      tag: "body",
      attrs: body.attrs,
      style: body.style,
      metrics,
      children: [],
      hidden: false,
      breakBefore: "auto",
      breakAfter: "auto",
      breakInside: "auto",
      keepWithNext: false,
    };
    return {
      root: empty,
      measures: state.measures,
      texts: state.texts,
      images: state.images,
      anchors: state.anchors,
      width: ctx.width,
    };
  }
  return {
    root,
    measures: state.measures,
    texts: state.texts,
    images: state.images,
    anchors: state.anchors,
    width: ctx.width,
  };
}

// ---------------------------------------------------------------------------
// Layout output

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
  /** Native flat text line count/height for lazy page fragments. */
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

/**
 * Maps each laid-out line's text back to its UTF-16 range in the source
 * plain text. Native layout can trim spaces at line breaks; those gaps are
 * skipped. Returns null for text whose mapping is ambiguous (callers can
 * still render the line strings as plain text).
 */
function isSpaceCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 12 ||
    code === 160
  );
}

export function lineRanges(
  plain: string,
  lineTexts: readonly string[],
): LineRange[] | null {
  const ranges: LineRange[] = [];
  let cursor = 0;
  for (const text of lineTexts) {
    let start = cursor;
    if (text.length > 0 && !isSpaceCode(text.charCodeAt(0))) {
      while (start < plain.length && isSpaceCode(plain.charCodeAt(start))) start += 1;
    }
    let end: number;
    if (plain.startsWith(text, start)) {
      end = start + text.length;
    } else {
      const found = plain.indexOf(text, cursor);
      if (found < 0 || plain.slice(cursor, found).trim() !== "") return null;
      start = found;
      end = found + text.length;
    }
    ranges.push({ start, end });
    cursor = end;
  }
  if (plain.slice(cursor).trim() !== "") return null;
  return ranges;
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
  /** Top of the block's box when this unit starts a new block, for page starts. */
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
  /** A table row or other atomic piece. */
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
  /** True while an incremental session has not laid out every block yet. */
  partial?: boolean;
  /** Fixed-height y buckets indexing `primitives` for scroll virtualization. */
  scrollBuckets?: Map<number, number[]>;
  /** Lazily materializes a native flat text block by compact block index. */
  nativeTextAt?: (index: number) => LayoutText | undefined;
  pages?: PagePlan[];
}

export const SCROLL_BUCKET_HEIGHT = 400;

function fallbackMeasure(node: TextNode, lineHeight: number): TextMeasure {
  const plain = node.plain;
  const fontSize = node.style.fontSize || 16;
  const perLine = Math.max(1, Math.floor(node.width / Math.max(1, fontSize)));
  const count = Math.max(1, Math.ceil(plain.length / perLine));
  const chunk = Math.max(1, Math.ceil(plain.length / count));
  const lines: MeasuredLine[] = [];
  for (let i = 0; i < count; i += 1) {
    lines.push({
      text: plain.slice(i * chunk, (i + 1) * chunk),
      x: 0,
      y: i * lineHeight,
      width: Math.min(node.width, chunk * fontSize),
      height: lineHeight,
    });
  }
  return { lines, height: count * lineHeight };
}

interface LayoutState {
  boxes: Map<string, LayoutBox>;
  texts: Map<string, LayoutText>;
  blocks: Map<string, LaidTextBlock>;
  primitives: LayoutPrimitive[];
  units: BreakUnit[];
  anchors: Map<string, number>;
  measured: Map<string, TextMeasure>;
  /** True for an incremental session: stop at the first text block that has
      no measurement yet instead of synthesizing approximate lines. */
  waitForMeasures: boolean;
  /** Box nodes that carry one or more HTML anchors. */
  boxAnchorIds: Map<string, string[]>;
  /** Largest laid-out bottom seen so far, for O(1) partial heights. */
  maxBottom: number;
  scrollBuckets: Map<number, number[]>;
  scrollIndexed: number;
}

function makeLayoutState(
  build: FlowBuild,
  measured: Map<string, TextMeasure>,
  waitForMeasures: boolean,
): LayoutState {
  const boxAnchorIds = new Map<string, string[]>();
  for (const [anchorId, target] of build.anchors) {
    if (target.kind !== "box") continue;
    const list = boxAnchorIds.get(target.nodeId);
    if (list) list.push(anchorId);
    else boxAnchorIds.set(target.nodeId, [anchorId]);
  }
  return {
    boxes: new Map(),
    texts: new Map(),
    blocks: new Map(),
    primitives: [],
    units: [],
    anchors: new Map(),
    measured,
    waitForMeasures,
    boxAnchorIds,
    maxBottom: 0,
    scrollBuckets: new Map(),
    scrollIndexed: 0,
  };
}

function noteBottom(state: LayoutState, y: number, height: number) {
  const bottom = y + height;
  if (bottom > state.maxBottom) state.maxBottom = bottom;
}

function indexScrollPrimitives(state: LayoutState) {
  for (let index = state.scrollIndexed; index < state.primitives.length; index += 1) {
    const item = state.primitives[index];
    const height = Math.max(1, item.height);
    const first = Math.max(0, Math.floor(item.y / SCROLL_BUCKET_HEIGHT));
    const last = Math.max(first, Math.floor((item.y + height) / SCROLL_BUCKET_HEIGHT));
    for (let bucket = first; bucket <= last; bucket += 1) {
      const list = state.scrollBuckets.get(bucket);
      if (list) list.push(index);
      else state.scrollBuckets.set(bucket, [index]);
    }
  }
  state.scrollIndexed = state.primitives.length;
}

function recordBoxAnchors(state: LayoutState, nodeId: string, y: number) {
  const ids = state.boxAnchorIds.get(nodeId);
  if (!ids) return;
  for (const id of ids) state.anchors.set(id, y);
}

function lineHeightOf(node: TextNode): number {
  return Math.max(1, node.style.lineHeight || node.style.fontSize * 1.4 || 16);
}

function* measureForNode(
  node: TextNode,
  state: LayoutState,
): Generator<string, TextMeasure, void> {
  const present = state.measured.get(node.id);
  if (present && present.lines.length > 0) return present;
  if (!state.waitForMeasures) return fallbackMeasure(node, lineHeightOf(node));
  // The block is not measured yet: suspend here. The driver resumes this
  // generator once a result arrives (or falls back on timeout).
  yield node.id;
  const after = state.measured.get(node.id);
  if (after && after.lines.length > 0) return after;
  return fallbackMeasure(node, lineHeightOf(node));
}

function addMarkerUnit(
  units: BreakUnit[],
  text: LayoutText,
  marker: NonNullable<LayoutText["marker"]>,
  style: ComputedStyle,
  lineCount: number,
) {
  void marker;
  void style;
  void lineCount;
}

interface LayoutCursor {
  y: number;
  prevMarginBottom: number;
  pendingAvoid?: string;
  blockTop?: number;
}

function* layoutBox(
  box: BoxNode,
  x: number,
  cursor: LayoutCursor,
  availableWidth: number,
  state: LayoutState,
): Generator<string, void, void> {
  if (box.style.display === "none") return;
  const m = box.metrics;
  // Horizontal placement.
  let boxX = x + m.marginLeft;
  let width = m.width;
  if (box.style.width || box.attrs.width) {
    const avail = Math.max(0, availableWidth - m.marginLeft - m.marginRight);
    if (m.marginLeftAuto && m.marginRightAuto) {
      boxX = x + Math.max(0, (availableWidth - width) / 2);
    } else if (m.marginLeftAuto) {
      boxX = x + Math.max(0, availableWidth - width - m.marginRight);
    } else if (m.marginRightAuto) {
      boxX = x + m.marginLeft;
    }
    void avail;
  }
  // Margin collapse with the previous sibling.
  const collapsedTop = Math.max(cursor.prevMarginBottom, m.marginTop);
  if (boxX < x) boxX = x;
  if (boxX + width > x + availableWidth + 0.5) {
    width = Math.max(1, x + availableWidth - boxX);
  }
  const outerY = cursor.y + collapsedTop;
  const borderBoxX = boxX;
  const borderBoxY = outerY;
  const contentX = borderBoxX + m.borderLeft + m.paddingLeft;
  const contentY = borderBoxY + m.borderTop + m.paddingTop;

  // Place children.
  const childCursor: LayoutCursor = {
    y: contentY,
    prevMarginBottom: 0,
    blockTop: borderBoxY,
  };
  let contentHeight = 0;
  // Empty boxes still draw their fixed height.
  const explicitHeight = box.style.height
    ? Math.max(0, resolveLength(box.style.height, availableWidth))
    : box.attrs.height
      ? attrLength(box.attrs.height, availableWidth, box.style.fontSize)
      : undefined;
  for (const child of box.children) {
    yield* layoutNode(child, contentX, m.contentWidth, childCursor, state);
  }
  contentHeight = Math.max(0, childCursor.y - contentY);
  let innerHeight = explicitHeight !== undefined
    ? explicitHeight
    : contentHeight;
  if (box.style.minHeight) innerHeight = Math.max(innerHeight, resolveLength(box.style.minHeight, availableWidth));
  if (box.style.maxHeight) innerHeight = Math.min(innerHeight, resolveLength(box.style.maxHeight, availableWidth));
  const borderBoxHeight = Math.max(
    m.borderTop + m.paddingTop + m.paddingBottom + m.borderBottom,
    innerHeight + m.borderTop + m.paddingTop + m.paddingBottom + m.borderBottom,
  );
  const layoutBox: LayoutBox = {
    kind: "box",
    x: borderBoxX,
    y: borderBoxY,
    width,
    height: borderBoxHeight,
    style: box.style,
    ...(box.hidden ? { opacity: 0 } : {}),
  };
  state.boxes.set(box.id, layoutBox);
  recordBoxAnchors(state, box.id, layoutBox.y);
  noteBottom(state, layoutBox.y, layoutBox.height);
  if (hasBoxDecoration(box.style)) state.primitives.push(layoutBox);

  // An empty box with height still needs a break unit so pages can place it.
  if (box.children.length === 0 && borderBoxHeight > 0.5) {
    state.units.push({
      kind: "atomic",
      y: borderBoxY,
      height: borderBoxHeight,
      startHint: borderBoxY,
      breakBefore: box.breakBefore,
      breakAfter: box.breakAfter,
      keepWithNext: box.keepWithNext,
      orphans: 2,
      widows: 2,
      ...(box.breakInside === "avoid" ? { avoidGroup: box.id } : {}),
      label: box.tag,
    });
  }
  cursor.y = borderBoxY + borderBoxHeight;
  cursor.prevMarginBottom = m.marginBottom;
}

function* layoutNode(
  node: FlowNode,
  x: number,
  availableWidth: number,
  cursor: LayoutCursor,
  state: LayoutState,
): Generator<string, void, void> {
  switch (node.kind) {
    case "box":
      yield* layoutBox(node, x, cursor, availableWidth, state);
      break;
    case "text": {
      const present = state.measured.get(node.id);
      let measure: TextMeasure;
      if (present && present.lines.length > 0) {
        measure = present;
      } else if (!state.waitForMeasures) {
        measure = fallbackMeasure(node, lineHeightOf(node));
      } else {
        measure = yield* measureForNode(node, state);
      }
      const lh = lineHeightOf(node);
      const measureLines = measure.lines;
      const height = measure.height > 0 ? measure.height : measureLines.length * lh;
      const y = cursor.y;
      const lineTexts = new Array<string>(measureLines.length);
      for (let index = 0; index < measureLines.length; index += 1) {
        lineTexts[index] = measureLines[index].text;
      }
      const ranges = lineRanges(node.plain, lineTexts);
      const lines = new Array<{
        text: string;
        x: number;
        y: number;
        width: number;
        height: number;
      }>(measureLines.length);
      const blockLines = new Array<{ y: number; height: number; text: string }>(
        measureLines.length,
      );
      for (let index = 0; index < measureLines.length; index += 1) {
        const line = measureLines[index];
        const lineY = line.y || index * lh;
        const lineH = line.height || lh;
        lines[index] = {
          text: line.text,
          x: line.x,
          y: lineY,
          width: line.width,
          height: lineH,
        };
        blockLines[index] = { y: y + lineY, height: lineH, text: line.text };
      }
      const marker = node.marker
        ? {
            x: x - node.marker.width - Math.round(node.style.fontSize * 0.2),
            y,
            width: node.marker.width,
            text: node.marker.text,
            style: node.marker.style,
          }
        : undefined;
      const layoutText: LayoutText = {
        kind: "text",
        id: node.id,
        x,
        y,
        width: node.width,
        height,
        node,
        style: node.style,
        lines,
        ranges,
        ...(marker ? { marker } : {}),
        hidden: node.style.visibility === "hidden",
      };
      state.texts.set(node.id, layoutText);
      state.blocks.set(node.id, {
        node,
        top: y,
        height,
        lines: blockLines,
        ranges,
        plain: node.plain,
      });
      state.primitives.push(layoutText);
      // Break units: one per line.
      const lineCount = Math.max(1, lines.length);
      const orphans = Math.max(1, Math.floor(node.style.orphans || 1));
      const widows = Math.max(1, Math.floor(node.style.widows || 1));
      const avoidGroup = node.avoidGroup;
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        const lineTop = y + line.y;
        state.units.push({
          kind: "line",
          y: lineTop,
          height: Math.max(1, line.height),
          startHint: index === 0 ? (cursor.blockTop ?? y) : lineTop,
          blockId: node.id,
          lineIndex: index,
          lineCount,
          breakBefore: index === 0 ? node.breakBefore : "auto",
          breakAfter: index === lineCount - 1 ? node.breakAfter : "auto",
          keepWithNext: index === lineCount - 1 ? node.keepWithNext : false,
          orphans,
          widows,
          ...(avoidGroup ? { avoidGroup } : {}),
        });
      }
      // Anchors inside this text block.
      for (const mark of node.anchors) {
        let lineIndex = 0;
        if (ranges) {
          const found = ranges.findIndex(
            (range) => mark.offset >= range.start && mark.offset < range.end,
          );
          if (found >= 0) lineIndex = found;
        } else {
          lineIndex = Math.min(
            lines.length - 1,
            Math.max(0, Math.floor((mark.offset / Math.max(1, node.plain.length)) * lines.length)),
          );
        }
        const line = lines[lineIndex] ?? lines[0];
        if (!state.anchors.has(mark.id)) {
          state.anchors.set(mark.id, y + (line?.y ?? 0));
        }
      }
      noteBottom(state, y, height);
      cursor.y = y + height;
      cursor.prevMarginBottom = 0;
      break;
    }
    case "image": {
      const m = node.metrics;
      const topMargin = Math.max(cursor.prevMarginBottom, m.marginTop);
      const y = cursor.y + topMargin;
      let boxX = x + m.marginLeft;
      const outerWidth = node.width + m.paddingLeft + m.paddingRight + m.borderLeft + m.borderRight;
      let drawX = boxX + m.borderLeft + m.paddingLeft;
      if (node.align === "center") {
        drawX = x + Math.max(0, (availableWidth - outerWidth) / 2) + m.borderLeft + m.paddingLeft;
      } else if (node.align === "right") {
        drawX = x + Math.max(0, availableWidth - outerWidth - m.marginRight) + m.borderLeft + m.paddingLeft;
      }
      const drawH = node.height + m.paddingTop + m.paddingBottom + m.borderTop + m.borderBottom;
      const outerH = drawH + 0;
      const box: LayoutBox = {
        kind: "box",
        x: drawX - m.borderLeft - m.paddingLeft,
        y,
        width: outerWidth,
        height: drawH,
        style: node.style,
        ...(node.style.visibility === "hidden" ? { opacity: 0 } : {}),
      };
      if (hasBoxDecoration(node.style)) {
        state.boxes.set(node.id, box);
        recordBoxAnchors(state, node.id, box.y);
        state.primitives.push(box);
      }
      const image: LayoutImage = {
        kind: "image",
        id: node.id,
        x: drawX,
        y: y + m.borderTop + m.paddingTop,
        width: node.width,
        height: node.height,
        src: node.src,
        alt: node.alt,
        ...(node.href ? { href: node.href } : {}),
        style: node.style,
        hidden: node.style.visibility === "hidden",
      };
      state.primitives.push(image);
      state.units.push({
        kind: "atomic",
        y,
        height: drawH,
        startHint: y,
        breakBefore: node.breakBefore,
        breakAfter: node.breakAfter,
        keepWithNext: false,
        orphans: 1,
        widows: 1,
        ...(node.avoidGroup ? { avoidGroup: node.avoidGroup } : {}),
        label: "image",
      });
      noteBottom(state, y, drawH);
      cursor.y = y + drawH;
      cursor.prevMarginBottom = m.marginBottom;
      break;
    }
    case "rule": {
      const m = node.metrics;
      const topMargin = Math.max(cursor.prevMarginBottom, m.marginTop);
      const y = cursor.y + topMargin;
      const box: LayoutBox = {
        kind: "box",
        x: x + m.marginLeft,
        y,
        width: Math.max(1, node.metrics.width - m.marginLeft - m.marginRight),
        height: node.height,
        style: node.style,
      };
      state.boxes.set(node.id, box);
      state.primitives.push(box);
      state.units.push({
        kind: "atomic",
        y,
        height: node.height,
        startHint: y,
        breakBefore: node.breakBefore,
        breakAfter: node.breakAfter,
        keepWithNext: false,
        orphans: 1,
        widows: 1,
        ...(node.avoidGroup ? { avoidGroup: node.avoidGroup } : {}),
        label: "rule",
      });
      noteBottom(state, y, node.height);
      cursor.y = y + node.height;
      cursor.prevMarginBottom = m.marginBottom;
      break;
    }
    case "table": {
      yield* layoutTable(node, x, availableWidth, cursor, state);
      break;
    }
  }
}

function* layoutTable(
  table: TableNode,
  x: number,
  availableWidth: number,
  cursor: LayoutCursor,
  state: LayoutState,
): Generator<string, void, void> {
  const m = table.metrics;
  const topMargin = Math.max(cursor.prevMarginBottom, m.marginTop);
  const tableX = x + m.marginLeft;
  const tableY = cursor.y + topMargin;
  const tableWidth = m.width;
  const contentX = tableX + m.borderLeft + m.paddingLeft;
  let y = tableY + m.borderTop + m.paddingTop;
  table.x = tableX;
  table.y = tableY;
  const tableBox: LayoutBox = {
    kind: "box",
    x: tableX,
    y: tableY,
    width: tableWidth,
    height: 0,
    style: table.style,
    ...(table.hidden ? { opacity: 0 } : {}),
  };
  state.boxes.set(table.id, tableBox);
  recordBoxAnchors(state, table.id, tableBox.y);
  if (hasBoxDecoration(table.style)) state.primitives.push(tableBox);
  for (const row of table.rows) {
    row.y = y;
    let rowHeight = 0;
    let cellX = contentX;
    const rowBox: LayoutBox | null = hasBoxDecoration(row.style)
      ? {
          kind: "box",
          x: contentX,
          y,
          width: Math.max(1, m.contentWidth),
          height: 0,
          style: row.style,
        }
      : null;
    if (rowBox) state.primitives.push(rowBox);
    for (const cell of row.cells) {
      cell.x = cellX;
      const cellNode = cell.node;
      const cm = cellNode.metrics;
      const cellContentX = cellX + cm.borderLeft + cm.paddingLeft;
      const cellContentY = y + cm.borderTop + cm.paddingTop;
      const childCursor: LayoutCursor = {
        y: cellContentY,
        prevMarginBottom: 0,
        blockTop: y,
      };
      for (const child of cellNode.children) {
        yield* layoutNode(child, cellContentX, cm.contentWidth, childCursor, state);
      }
      const contentHeight = Math.max(0, childCursor.y - cellContentY);
      const cellHeight = Math.max(
        cm.borderTop + cm.paddingTop + cm.paddingBottom + cm.borderBottom + contentHeight,
        cm.borderTop + cm.paddingTop + cm.paddingBottom + cm.borderBottom + (cellNode.style.height ? resolveLength(cellNode.style.height, tableWidth) : 0),
      );
      const box: LayoutBox = {
        kind: "box",
        x: cellX,
        y,
        width: cell.width,
        height: cellHeight,
        style: cellNode.style,
        ...(cellNode.hidden ? { opacity: 0 } : {}),
      };
      state.boxes.set(cellNode.id, box);
      recordBoxAnchors(state, cellNode.id, box.y);
      if (hasBoxDecoration(cellNode.style)) state.primitives.push(box);
      // Anchor for cell id.
      rowHeight = Math.max(rowHeight, cellHeight);
      cellX += cell.width;
    }
    // Normalize cell heights to the row height so borders align.
    for (const cell of row.cells) {
      const box = state.boxes.get(cell.node.id);
      if (box) box.height = Math.max(box.height, rowHeight);
    }
    row.height = rowHeight;
    if (rowBox) rowBox.height = rowHeight;
    state.units.push({
      kind: "atomic",
      y,
      height: rowHeight,
      startHint: y,
      breakBefore: row === table.rows[0] ? table.breakBefore : "auto",
      breakAfter: row === table.rows[table.rows.length - 1] ? table.breakAfter : "auto",
      keepWithNext: false,
      orphans: 1,
      widows: 1,
      ...(table.avoidGroup ? { avoidGroup: table.avoidGroup } : {}),
      label: "row",
    });
    y += rowHeight;
  }
  const tableHeight = Math.max(
    m.borderTop + m.paddingTop + m.paddingBottom + m.borderBottom,
    y - tableY + m.borderBottom + m.paddingBottom,
  );
  table.height = tableHeight;
  tableBox.height = tableHeight;
  noteBottom(state, tableY, tableHeight);
  cursor.y = tableY + tableHeight;
  cursor.prevMarginBottom = m.marginBottom;
}

function effectiveBorder(style: ComputedStyle, side: "Top" | "Right" | "Bottom" | "Left"): number {
  const keyStyle = `border${side}Style` as const;
  const keyWidth = `border${side}Width` as const;
  const s = style[keyStyle];
  if (s === "none" || s === "hidden") return 0;
  return Math.max(0, style[keyWidth]);
}

function hasBoxDecoration(style: ComputedStyle): boolean {
  if (style.backgroundColor) return true;
  return (
    (style.borderTopWidth > 0 && style.borderTopStyle !== "none" && style.borderTopStyle !== "hidden") ||
    (style.borderRightWidth > 0 && style.borderRightStyle !== "none" && style.borderRightStyle !== "hidden") ||
    (style.borderBottomWidth > 0 && style.borderBottomStyle !== "none" && style.borderBottomStyle !== "hidden") ||
    (style.borderLeftWidth > 0 && style.borderLeftStyle !== "none" && style.borderLeftStyle !== "hidden")
  );
}

export function computeFlowLayout(
  build: FlowBuild,
  measured: Map<string, TextMeasure>,
  settings: ReaderSettings,
): FlowLayout {
  void settings;
  const state = makeLayoutState(build, measured, false);
  const cursor: LayoutCursor = { y: 0, prevMarginBottom: 0 };
  const generator = layoutNode(build.root, 0, build.width, cursor, state);
  while (!generator.next().done) {
    // `waitForMeasures` is false, so this generator never suspends.
  }
  return finishLayout(build, state);
}

function finishLayout(build: FlowBuild, state: LayoutState): FlowLayout {
  const rootBox = state.boxes.get(build.root.id);
  const height = Math.max(1, rootBox ? rootBox.y + rootBox.height : 1);
  // Resolve box anchors; incremental layout resolves them as boxes finish,
  // but redo here for parity with the synchronous path.
  for (const [id, target] of build.anchors) {
    if (target.kind === "box") {
      const box = state.boxes.get(target.nodeId);
      if (box) state.anchors.set(id, box.y);
    }
  }
  let unitsSorted = true;
  for (let index = 1; index < state.units.length; index += 1) {
    if (state.units[index].y < state.units[index - 1].y) {
      unitsSorted = false;
      break;
    }
  }
  if (!unitsSorted) {
    state.units.sort(
      (a, b) => a.y - b.y || (a.kind === "line" ? 0 : 1) - (b.kind === "line" ? 0 : 1),
    );
  }
  indexScrollPrimitives(state);
  return {
    width: build.width,
    height,
    primitives: state.primitives,
    boxes: state.boxes,
    texts: state.texts,
    blocks: state.blocks,
    anchors: state.anchors,
    units: state.units,
    scrollBuckets: state.scrollBuckets,
  };
}

/**
 * A block-by-block layout session. Text blocks are laid out in document
 * order exactly once: `step()` runs until the next block whose measurement
 * has not arrived, so each new measurement advances the frontier by only the
 * newly available blocks (O(current block)) instead of rebuilding the whole
 * chapter. `snapshot()` exposes the laid-out prefix for progressive render;
 * `finish()` falls back for missing blocks on timeout.
 */
export interface FlowLayoutSession {
  setMeasure(id: string, result: TextMeasure): void;
  /** Lay out as many contiguous measured blocks as possible. */
  step(): boolean;
  /** Current laid-out prefix (cached until something changes). */
  snapshot(): FlowLayout;
  /** Finish with fallback metrics for anything still missing. */
  finish(): FlowLayout;
  complete(): boolean;
  waitingFor(): string | null;
}

export function createFlowLayoutSession(
  build: FlowBuild,
  settings: ReaderSettings,
): FlowLayoutSession {
  void settings;
  const state = makeLayoutState(build, new Map(), true);
  const cursor: LayoutCursor = { y: 0, prevMarginBottom: 0 };
  const generator = layoutNode(build.root, 0, build.width, cursor, state);
  let started = false;
  let done = false;
  let waiting: string | null = null;
  let dirty = true;
  let last: FlowLayout | null = null;

  function finalize() {
    for (const [id, target] of build.anchors) {
      if (target.kind === "box") {
        const box = state.boxes.get(target.nodeId);
        if (box) state.anchors.set(id, box.y);
      }
    }
    state.units.sort(
      (a, b) => a.y - b.y || (a.kind === "line" ? 0 : 1) - (b.kind === "line" ? 0 : 1),
    );
    dirty = true;
  }

  function partialHeight(): number {
    if (done) {
      const rootBox = state.boxes.get(build.root.id);
      return Math.max(1, rootBox ? rootBox.y + rootBox.height : 1);
    }
    return Math.max(1, state.maxBottom);
  }

  function step(): boolean {
    if (done) return false;
    if (started) {
      if (waiting === null || !state.measured.has(waiting)) return false;
    }
    started = true;
    const result = generator.next();
    dirty = true;
    if (result.done) {
      done = true;
      waiting = null;
      finalize();
    } else {
      waiting = String(result.value);
    }
    return true;
  }

  return {
    setMeasure(id, result) {
      state.measured.set(id, result);
    },
    step,
    snapshot() {
      if (!dirty && last) return last;
      const partial = !done;
      if (done) finalize();
      indexScrollPrimitives(state);
      const layout: FlowLayout = {
        width: build.width,
        height: partialHeight(),
        primitives: state.primitives,
        boxes: state.boxes,
        texts: state.texts,
        blocks: state.blocks,
        anchors: state.anchors,
        units: state.units,
        scrollBuckets: state.scrollBuckets,
        ...(partial ? { partial: true } : {}),
      };
      dirty = false;
      last = layout;
      return layout;
    },
    finish() {
      while (!done) {
        const result = generator.next();
        dirty = true;
        if (result.done) {
          done = true;
          waiting = null;
          finalize();
        } else {
          waiting = String(result.value);
        }
      }
      return this.snapshot();
    },
    complete: () => done,
    waitingFor: () => waiting,
  };
}

// ---------------------------------------------------------------------------
// Pagination over the continuous flow

export interface PagePlan {
  /** Top of the first break unit on this page. */
  start: number;
  /** Bottom of the last break unit on this page. */
  end: number;
  /** Page text-area height (the visual clip). */
  height: number;
  /** Index of the first break unit on this page (into `FlowLayout.units`). */
  firstUnit: number;
  /** Index one past the last unit on this page (into `FlowLayout.units`). */
  endUnit: number;
  /** Native flat pages carry direct render fragments (line + UTF-16 offsets). */
  fragments?: {
    block: number;
    startLine: number;
    endLine: number;
    start?: number;
    end?: number;
    lineY?: number;
  }[];
  /**
   * Compact [firstBlock, firstLine, firstChar, lastBlock, lastEndLine, lastChar]
   * span for lazily computed native page fragments.
   */
  nativePage?: [number, number, number, number, number, number];
}

const EPS = 0.01;

export function paginateFlow(
  layout: FlowLayout,
  pageHeight: number,
  options: { orphans?: number; widows?: number } = {},
): PagePlan[] {
  if (layout.pages) return layout.pages;
  const height = Math.max(1, pageHeight);
  const units = layout.units.filter((unit) => unit.height > 0.001);
  if (units.length === 0) return [{ start: 0, end: 0, height, firstUnit: 0, endUnit: 0 }];
  const sourceIndexes: number[] = [];
  for (let at = 0; at < layout.units.length; at += 1) {
    if (layout.units[at].height > 0.001) sourceIndexes.push(at);
  }
  const pages: PagePlan[] = [];
  let index = 0;
  while (index < units.length) {
    const first = units[index];
    // Start exactly at the first unit's top. `startHint` points at a block's
    // outer box, which can be above its text line; using it would let a page
    // window overlap the previous page.
    const start = first.y;
    const limit = start + height;
    let end = index;
    // Include all units that fit, plus empty trailing units at the same y.
    while (end < units.length) {
      const unit = units[end];
      const previous = end > index ? units[end - 1] : undefined;
      if (end > index && (unit.breakBefore === "page" || previous?.breakAfter === "page")) break;
      const bottom = unit.y + unit.height;
      if (bottom > limit + EPS) break;
      end += 1;
    }
    if (end === index) {
      // A unit taller than a page: give it a page of its own and clip.
      end = index + 1;
    }

    // Helper to check whether cutting between units `cut-1` and `cut` is ok.
    const blockCutInfo = (a: number, b: number) => {
      const left = units[a];
      const right = units[b];
      if (left && right && left.kind === "line" && right.kind === "line" && left.blockId === right.blockId) {
        return { sameBlock: true, left, right };
      }
      return { sameBlock: false, left, right };
    };

    // Break-before handling: a page break requested mid-page.
    // Keep-with-next headings: if the cut leaves a heading's last line at the
    // bottom with none of the next block, move the heading to the next page.
    // Orphans/widows for paragraphs split here.
    let changed = true;
    while (changed) {
      changed = false;
      if (end <= index) break;
      // Look at the cut before `end`.
      const last = units[end - 1];
      const next = units[end];
      if (next) {
        if (next.breakBefore === "page" || next.breakBefore === "left" || next.breakBefore === "right") {
          // Already cut here.
        } else if (next.avoidGroup && next.avoidGroup === last.avoidGroup && end - index > 1) {
          // Keep break-inside: avoid groups together: cut before the group.
          let groupStart = end - 1;
          while (groupStart > index && units[groupStart - 1].avoidGroup === next.avoidGroup) groupStart -= 1;
          if (groupStart > index) {
            end = groupStart;
            changed = true;
            continue;
          }
        }
        if (last.keepWithNext) {
          // Find the block of the last unit and ensure next block has at
          // least one line on the page (it doesn't, by definition of cut).
          let blockStart = end - 1;
          while (blockStart > index && units[blockStart - 1].blockId === last.blockId && last.blockId) blockStart -= 1;
          if (blockStart > index) {
            end = blockStart;
            changed = true;
            continue;
          }
          // If only the heading is on the page, try including the next line
          // if it actually fits by height? It doesn't. If the next block is
          // small enough to fit on a fresh page, move the heading.
          const nextBlock = next.blockId;
          if (blockStart === index && nextBlock) {
            // leaving heading alone: acceptable only if page would be empty
            // otherwise; move to next page when heading + next can fit.
          }
        }
      }
      const cut = blockCutInfo(end - 1, end);
      if (cut.sameBlock && cut.left && cut.right) {
        const leftLines = (cut.left.lineIndex ?? 0) + 1;
        const remaining = (cut.left.lineCount ?? 1) - leftLines;
        const orphans = cut.left.orphans;
        const widows = cut.left.widows;
        if (leftLines < orphans && end - index > 1) {
          // Move the whole paragraph start part to next page if it started here.
          let blockStart = end - 1;
          while (blockStart > index && units[blockStart - 1].blockId === cut.left.blockId) blockStart -= 1;
          if (blockStart > index) {
            end = blockStart;
            changed = true;
          } else if (units[end] && (units[end].y + units[end].height <= limit + EPS)) {
            end += 1;
            changed = true;
          } else {
            // Can't satisfy orphans: keep what fits.
          }
        } else if (remaining < widows) {
          const need = widows - remaining;
          let blockStart = end - 1;
          while (blockStart > index && units[blockStart - 1].blockId === cut.left.blockId) blockStart -= 1;
          const linesThisPage = end - blockStart;
          if (linesThisPage - need >= Math.max(1, orphans)) {
            end -= need;
            changed = true;
          } else if (blockStart > index) {
            end = blockStart;
            changed = true;
          }
        }
      }
      // break-inside avoid single blocks (first/last on page): if page has
      // only part of an avoid group and group starts on page, move whole.
      if (next && next.avoidGroup && last.avoidGroup !== next.avoidGroup) {
        // cut between groups is fine
      }
    }
    const firstUnit = units[index];
    const lastUnit = units[end - 1];
    const firstSource = sourceIndexes[index] ?? 0;
    const endSource = end < sourceIndexes.length ? sourceIndexes[end] : layout.units.length;
    pages.push({
      start: firstUnit.y,
      end: lastUnit ? lastUnit.y + lastUnit.height : firstUnit.y,
      height,
      firstUnit: firstSource,
      endUnit: endSource,
    });
    index = end;
  }
  return pages;
}

/** The page holding a flow y coordinate. Maps a line's top or an anchor box
    top to the page whose content interval contains it (falling into the
    following page when the coordinate sits in the gap between pages). */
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

/** Y of a search block offset inside the laid out flow, or null. */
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

/** Collects every image source in a styled DOM for Image.getSize(). */
export function collectImageSources(root: StyledElement): string[] {
  const out = new Set<string>();
  const visit = (node: StyledNode) => {
    if (node.type === "text") return;
    if ((node.tag === "img" || node.tag === "image" || node.tag === "svg") && node.attrs.src) {
      out.add(node.attrs.src);
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return Array.from(out);
}

/** Loads intrinsic image dimensions once per source. A failed lookup is
    cached as zero so layout can fall back to the HTML width/height attributes
    instead of guessing a misleading flat aspect ratio. */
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
