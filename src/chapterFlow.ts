// Shared chapter pipeline for both reading views. All parsing, CSS cascade,
// text measurement, flow layout and pagination happen in the native Rust
// `quire-layout` module; this file prepares the options, loads intrinsic
// image sizes, and hydrates the compact native result for rendering.

import { QuireLayout } from "quire-layout";
import { unpackChapterCss } from "./chaptercss";
import {
  loadImageSizes,
  type BreakUnit,
  type FlowLayout,
  type ImageSize,
  type LaidTextBlock,
  type LayoutBox,
  type LayoutImage,
  type LayoutPrimitive,
  type LayoutText,
  type PagePlan,
  type TextNode,
} from "./flowlayout";
import type { ComputedStyle, InlineNode } from "./flowlayout";
import {
  nativeSegmentHandle,
  nativeSegmentHtml,
  nativeSegmentImages,
  nativeSegmentRoot,
  type NativeSegmentHandle,
  type NativeSegmentRoot,
} from "./nativeSegment";
import type { BookAnnotation } from "./annotations";
import type { Palette } from "./theme";
import type { ReaderSettings } from "./types";

export interface ChapterDocument {
  /** Virtual native segment root or a marker holding raw chapter HTML. */
  root: NativeSegmentRoot;
  /** Stylesheet sources collected while parsing (inline style/link bundles). */
  sheets: string[];
}

/** A minimal one-paragraph document used when a chapter cannot be parsed. */
export function fallbackChapterDocument(message = "此章节无法显示"): ChapterDocument {
  const escaped = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return { root: nativeSegmentRoot(`<p>${escaped}</p>`), sheets: [] };
}

/** Unpacks a chapter HTML bundle and returns its raw markup plus CSS. */
export function chapterParts(html: string): { html: string; sheets: string[] } {
  return unpackChapterCss(html);
}

/** Small synchronous content fingerprint for layout cache keys. */
export function contentFingerprint(text: string): string {
  try {
    return QuireLayout.contentKey(text);
  } catch {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return `${text.length.toString(36)}-${(hash >>> 0).toString(36)}`;
  }
}

export interface ChapterFlowLayoutOptions {
  document: ChapterDocument;
  /** Build native page plans during layout (false for scrolling mode). */
  paginate?: boolean;
  chapter: number;
  width: number;
  height: number;
  settings: ReaderSettings;
  palette: Palette;
  annotations: readonly BookAnnotation[];
  imageSizes: Map<string, ImageSize>;
}

type NativeBlockTuple = [
  string,
  number,
  number,
  number,
  number,
  number,
  boolean,
  string,
  string[],
  number,
];
type NativePageTuple = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

interface NativeFinished {
  ok?: boolean;
  width?: number;
  height?: number;
  styles?: unknown[];
  blocks?: NativeBlockTuple[];
  pages?: NativePageTuple[];
}


interface NativeRichInlineText {
  type: "text";
  text: string;
  style: number;
  highlight?: string;
}
interface NativeRichInlineGroup {
  type: "group";
  style: number;
  href?: string;
  highlight?: string;
  children: NativeRichInline[];
}
interface NativeRichInlineBreak {
  type: "br";
  style: number;
}
interface NativeRichInlineImage {
  type: "image";
  src: string;
  alt: string;
  width: number;
  height: number;
  style: number;
}
interface NativeRichInlineRuby {
  type: "ruby";
  base: NativeRichInline[];
  rt: string;
  style: number;
}
type NativeRichInline =
  | NativeRichInlineText
  | NativeRichInlineGroup
  | NativeRichInlineBreak
  | NativeRichInlineImage
  | NativeRichInlineRuby;

interface NativeRichBlock {
  id: string;
  tag: string;
  style: number;
  x: number;
  y: number;
  width: number;
  height: number;
  lineHeight: number;
  plain: string;
  nodes: NativeRichInline[];
  lines: [number, number, number, number, string][];
  marker: {
    x: number;
    y: number;
    width: number;
    text: string;
    style: number;
  } | null;
  hidden: boolean;
  keepWithNext: boolean;
  breakBefore: string;
  breakAfter: string;
  breakInside: string;
  orphans: number;
  widows: number;
}

interface NativeRichBox {
  x: number;
  y: number;
  width: number;
  height: number;
  style: number;
  hidden: boolean;
}
interface NativeRichImage {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  src: string;
  alt: string;
  href: string | null;
  style: number;
  hidden: boolean;
}
interface NativeRichPage {
  start: number;
  end: number;
  height: number;
  fragments: [number, number, number, number, number, number][];
}
interface NativeRichFinished {
  rich?: boolean;
  ok?: boolean;
  width?: number;
  height?: number;
  styles?: ComputedStyle[];
  blocks?: NativeRichBlock[];
  boxes?: NativeRichBox[];
  images?: NativeRichImage[];
  anchors?: [string, number][];
  pages?: NativeRichPage[];
}

function hydrateRichInline(
  nodes: NativeRichInline[],
  styles: ComputedStyle[],
): import("./flowlayout").InlineNode[] {
  return nodes.map((node) => {
    const style = styles[node.style] ?? styles[0];
    switch (node.type) {
      case "text":
        return {
          type: "text" as const,
          text: node.text,
          style,
          ...(node.highlight ? { highlight: node.highlight } : {}),
        };
      case "group":
        return {
          type: "group" as const,
          style,
          ...(node.href ? { href: node.href } : {}),
          ...(node.highlight ? { highlight: node.highlight } : {}),
          children: hydrateRichInline(node.children, styles),
        };
      case "br":
        return { type: "br" as const, style };
      case "image":
        return {
          type: "image" as const,
          src: node.src,
          alt: node.alt,
          width: node.width,
          height: node.height,
          style,
          onImage: true,
        };
      case "ruby":
        return {
          type: "ruby" as const,
          base: hydrateRichInline(node.base, styles),
          rt: node.rt,
          style,
        };
    }
  });
}

function hydrateRichLayout(payload: NativeRichFinished): FlowLayout | null {
  if (!payload || payload.ok !== true) return null;
  const styles = payload.styles ?? [];
  if (styles.length === 0) return null;
  const width = payload.width ?? 0;
  const height = payload.height ?? 1;
  const primitives: LayoutPrimitive[] = [];
  const boxes = new Map<string, LayoutBox>();
  const texts = new Map<string, LayoutText>();
  const blocks = new Map<string, LaidTextBlock>();
  const anchors = new Map<string, number>();
  for (const [key, y] of payload.anchors ?? []) anchors.set(key, y);
  for (let index = 0; index < (payload.boxes?.length ?? 0); index += 1) {
    const raw = payload.boxes![index];
    const box: LayoutBox = {
      kind: "box",
      x: raw.x,
      y: raw.y,
      width: raw.width,
      height: raw.height,
      style: styles[raw.style] ?? styles[0],
      ...(raw.hidden ? { opacity: 0 } : {}),
    };
    boxes.set(`box${index + 1}`, box);
    primitives.push(box);
  }
  for (const raw of payload.images ?? []) {
    const image: LayoutImage = {
      kind: "image",
      id: raw.id,
      x: raw.x,
      y: raw.y,
      width: raw.width,
      height: raw.height,
      src: raw.src,
      alt: raw.alt,
      ...(raw.href ? { href: raw.href } : {}),
      style: styles[raw.style] ?? styles[0],
      hidden: raw.hidden,
    };
    primitives.push(image);
  }
  const richBlocks = payload.blocks ?? [];
  const textByIndex: (LayoutText | undefined)[] = new Array(richBlocks.length);
  for (let index = 0; index < richBlocks.length; index += 1) {
    const raw = richBlocks[index];
    const style = styles[raw.style] ?? styles[0];
    const nodes = hydrateRichInline(raw.nodes, styles);
    const ranges = raw.lines.map((line) => ({ start: line[2], end: line[3] }));
    const measured = raw.lines.map((line) => ({
      text: line[4],
      x: 0,
      y: line[0],
      width: raw.width,
      height: line[1],
    }));
    const textNode: TextNode = {
      kind: "text",
      id: raw.id,
      tag: raw.tag,
      attrs: {},
      style,
      width: raw.width,
      nodes,
      plain: raw.plain,
      breakBefore: raw.breakBefore,
      breakAfter: raw.breakAfter,
      breakInside: raw.breakInside,
      keepWithNext: raw.keepWithNext,
      anchors: [],
      highlighted: false,
      ...(raw.marker
        ? {
            marker: {
              text: raw.marker.text,
              width: raw.marker.width,
              style: styles[raw.marker.style] ?? styles[0],
            },
          }
        : {}),
    };
    const text: LayoutText = {
      kind: "text",
      id: raw.id,
      x: raw.x,
      y: raw.y,
      width: raw.width,
      height: raw.height,
      node: textNode,
      style,
      lines: measured,
      ranges,
      ...(raw.marker
        ? {
            marker: {
              x: raw.marker.x,
              y: raw.marker.y,
              width: raw.marker.width,
              text: raw.marker.text,
              style: styles[raw.marker.style] ?? styles[0],
            },
          }
        : {}),
      hidden: raw.hidden,
    };
    textByIndex[index] = text;
    texts.set(text.id, text);
    blocks.set(text.id, {
      node: textNode,
      top: raw.y,
      height: raw.height,
      lines: raw.lines.map((line) => ({
        y: raw.y + line[0],
        height: line[1],
        text: line[4],
      })),
      ranges,
      plain: raw.plain,
    });
    primitives.push(text);
  }
  const nativeTextAt = (index: number) => textByIndex[index];
  const pages: PagePlan[] | undefined = payload.pages?.map((page) => ({
    start: page.start,
    end: page.end,
    height: page.height,
    firstUnit: 0,
    endUnit: 0,
    fragments: page.fragments.map((fragment) => ({
      block: fragment[0],
      startLine: fragment[1],
      endLine: fragment[2],
      start: fragment[3],
      end: fragment[4],
      lineY: fragment[5],
    })),
  }));
  return {
    width,
    height,
    primitives,
    boxes,
    texts,
    blocks,
    anchors,
    units: [],
    nativeTextAt,
    ...(pages ? { pages } : {}),
  };
}

function materializeNativeText(
  rawBlocks: NativeBlockTuple[],
  styles: ComputedStyle[],
  index: number,
): LayoutText | undefined {
  const raw = rawBlocks[index];
  if (!raw) return undefined;
  const tag = raw[0];
  const style = styles[raw[1]] ?? styles[0];
  const boxX = raw[2];
  const boxY = raw[3];
  const boxWidth = raw[4];
  const textHeight = raw[5];
  const keepWithNext = raw[6];
  const lineCount = raw[9];
  const plain = raw[7];
  if (plain.length === 0) return undefined;
  const textId = `t${index + 1}`;
  const node: TextNode = {
    kind: "text",
    id: textId,
    tag,
    attrs: {},
    style,
    width: boxWidth,
    nodes: [{ type: "text", text: plain, style }],
    plain,
    breakBefore: "auto",
    breakAfter: "auto",
    breakInside: "auto",
    keepWithNext,
    anchors: [],
    highlighted: false,
  };
  return {
    kind: "text",
    id: textId,
    x: boxX,
    y: boxY,
    width: boxWidth,
    height: textHeight,
    node,
    style,
    lines: [],
    ranges: null,
    nativeLineCount: lineCount,
    nativeLineHeight:
      typeof style.lineHeight === "number"
        ? style.lineHeight
        : textHeight / Math.max(1, lineCount),
    hidden: false,
  };
}

function hydrateNativeLayout(payload: NativeFinished, paged: boolean): FlowLayout | null {
  if (!payload || payload.ok !== true) return null;
  const styles = (payload.styles ?? []) as ComputedStyle[];
  if (styles.length === 0) return null;
  const width = payload.width ?? 0;
  const height = payload.height ?? 1;
  const rawBlocks = payload.blocks ?? [];
  const primitives: LayoutPrimitive[] = [];
  const texts = new Map<string, LayoutText>();
  const boxes = new Map<string, LayoutBox>();
  const blocks = new Map<string, LaidTextBlock>();
  const anchors = new Map<string, number>();
  const units: BreakUnit[] = [];
  let nativeTextAt: ((index: number) => LayoutText | undefined) | undefined;
  if (paged) {
    const cache = new Array<LayoutText | undefined>(rawBlocks.length);
    nativeTextAt = (index: number) => {
      const cached = cache[index];
      if (cached) return cached;
      const text = materializeNativeText(rawBlocks, styles, index);
      if (text) cache[index] = text;
      return text;
    };
    for (const raw of rawBlocks) {
      const boxY = raw[3];
      for (const key of raw[8]) anchors.set(key, boxY);
    }
  } else {
    for (let index = 0; index < rawBlocks.length; index += 1) {
      const raw = rawBlocks[index];
      const text = materializeNativeText(rawBlocks, styles, index);
      if (text) {
        primitives.push(text);
        texts.set(text.id, text);
      }
      const boxY = raw[3];
      for (const key of raw[8]) anchors.set(key, boxY);
    }
  }
  let pages: PagePlan[] | undefined;
  if (paged && payload.pages) {
    pages = payload.pages.map((page) => ({
      start: page[0],
      end: page[1],
      height: page[2],
      firstUnit: 0,
      endUnit: 0,
      nativePage: [page[3], page[4], page[5], page[6], page[7], page[8]],
    }));
  }
  const layout: FlowLayout = {
    width,
    height,
    primitives: paged ? [] : primitives,
    boxes,
    texts,
    blocks,
    anchors,
    units,
    ...(nativeTextAt ? { nativeTextAt } : {}),
    ...(pages ? { pages } : {}),
  };
  return layout;
}

async function nativeLayoutChapterFlow(
  root: NativeSegmentRoot,
  html: string | null,
  handle: NativeSegmentHandle | null,
  options: ChapterFlowLayoutOptions,
  isCancelled: () => boolean,
): Promise<FlowLayout | null> {
  const { document, width, height, settings, palette, annotations, chapter, imageSizes } = options;
  const paged = options.paginate !== false;
  try {
    const sourcesRaw = nativeSegmentImages(root);
    const sources = JSON.parse(sourcesRaw || "[]") as string[];
    const missing = sources.filter((src) => !imageSizes.has(src));
    if (missing.length > 0) await loadImageSizes(missing, imageSizes);
    if (isCancelled()) return null;
    const sizes: Record<string, { width: number; height: number }> = {};
    for (const src of sources) {
      const size = imageSizes.get(src);
      if (size) sizes[src] = size;
    }
    const highlights = annotations
      .filter(
        (item) =>
          item.chapter === chapter &&
          (item.kind === "highlight" || item.kind === "note") &&
          item.text.trim().length > 0,
      )
      .map((item) => item.text.trim());
    const optionsJson = JSON.stringify({
      width,
      height,
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      paragraphSpacing: settings.paragraphSpacing,
      fontFamily: settings.fontFamily ?? "book",
      palette: { foreground: palette.foreground, background: palette.background, accent: palette.accent, card: palette.card },
      sheets: document.sheets,
      paginate: paged,
      highlights,
      highlightColor: palette.background === "#131316" ? "#facc1555" : "#fde68a",
      imageSizes: sizes,
    });
    const raw = handle
      ? handle.layout(optionsJson)
      : QuireLayout.flatFlowLayout(html ?? "", optionsJson);
    if (!raw) return null;
    const finished = JSON.parse(raw) as NativeRichFinished & NativeFinished;
    if (isCancelled()) return null;
    if (finished.rich) return hydrateRichLayout(finished);
    return hydrateNativeLayout(finished, paged);
  } catch {
    return null;
  }
}

/**
 * The shared layout job for one chapter or segment. Everything runs in the
 * native Rust layout module; this only loads intrinsic image sizes and
 * hydrates the compact result for rendering.
 */
export async function layoutChapterFlow(
  options: ChapterFlowLayoutOptions,
  isCancelled: () => boolean = () => false,
): Promise<FlowLayout | null> {
  const { document } = options;
  const handle = nativeSegmentHandle(document.root);
  const nativeHtml = handle ? null : nativeSegmentHtml(document.root);
  if (!handle && nativeHtml === null) return null;
  return nativeLayoutChapterFlow(document.root, nativeHtml, handle, options, isCancelled);
}
