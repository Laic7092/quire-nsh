// Shared chapter pipeline for both reading views: HTML -> parsed document
// (with its merged stylesheets) -> computed styles -> flow tree. Keeping this
// in one place means scrolling and paging always agree on chapter parsing,
// image sizing, error fallbacks and cache fingerprints.

import { QuireLayout } from "quire-layout";
import type { StyleNode } from "./css";
import { unpackChapterCss } from "./chaptercss";
import { parseChapter } from "./htmlcss";
import {
  computeStyledChapter,
  type ComputedStyle,
  type StyledChapter,
} from "./docstyle";
import {
  buildFlow,
  collectImageSources,
  createFlowLayoutSession,
  loadImageSizes,
  type BreakUnit,
  type FlowBuild,
  type FlowLayout,
  type ImageSize,
  type LaidTextBlock,
  type LayoutBox,
  type LayoutPrimitive,
  type LayoutText,
  type MeasureRequest,
  type PagePlan,
  type TextMeasure,
  type TextNode,
} from "./flowlayout";
import {
  nativeSegmentHandle,
  nativeSegmentHtml,
  type NativeSegmentHandle,
} from "./nativeSegment";
import type { FlowMeasureSink } from "./flowSession";
import { chapterHtml, readerImageLimits } from "./reading";
import type { BookAnnotation } from "./annotations";
import type { Palette } from "./theme";
import type { BookFormat, ReaderSettings } from "./types";

export interface ChapterDocument {
  /** Parsed `#document` root. */
  root: StyleNode;
  /** Stylesheet sources collected while parsing (inline style/link bundles). */
  sheets: string[];
}

export interface ChapterStyleOptions {
  settings: ReaderSettings;
  palette: Palette;
  width: number;
  height: number;
}

export interface ChapterFlowOptions extends ChapterStyleOptions {
  styled: StyledChapter;
  annotations: readonly BookAnnotation[];
  chapter: number;
  imageSizes: Map<string, ImageSize>;
}

/** Parses one chapter's HTML and folds its stylesheets into one list. */
export function parseChapterDocument(html: string): ChapterDocument {
  const unpacked = unpackChapterCss(html);
  const parsed = parseChapter(unpacked.html);
  const sheets = [
    ...unpacked.sheets,
    ...parsed.sources
      .filter(
        (source): source is Extract<typeof source, { kind: "inline" }> =>
          source.kind === "inline",
      )
      .map((source) => source.text),
  ];
  return { root: parsed.root, sheets };
}

/** Parses the chapter HTML after adding format-specific wrappers (TXT title). */
export function chapterDocument(
  format: BookFormat,
  title: string,
  html: string,
): ChapterDocument {
  return parseChapterDocument(chapterHtml(format, title, html));
}

/** A minimal one-paragraph document used when a chapter cannot be parsed. */
export function fallbackChapterRoot(message: string): StyleNode {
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
  p.children = [text];
  text.parent = p;
  const body: StyleNode = {
    type: "element",
    tag: "body",
    attrs: {},
    children: [],
    parent: null,
  };
  body.children = [p];
  p.parent = body;
  const doc: StyleNode = {
    type: "element",
    tag: "#document",
    attrs: {},
    children: [],
    parent: null,
  };
  doc.children = [body];
  body.parent = doc;
  return doc;
}

export function fallbackChapterDocument(message = "此章节无法显示"): ChapterDocument {
  return { root: fallbackChapterRoot(message), sheets: [] };
}

/** Computes the chapter's styled DOM at its final layout width. */
export function styleChapter(
  document: ChapterDocument,
  options: ChapterStyleOptions,
): StyledChapter {
  const { settings, palette, width, height } = options;
  return computeStyledChapter(
    document.root,
    document.sheets,
    {
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      paragraphSpacing: settings.paragraphSpacing,
      fontFamily: settings.fontFamily,
    },
    palette,
    {
      width,
      height,
      colorScheme: settings.theme === "dark" ? "dark" : "light",
    },
  );
}

/** Image sources in a styled chapter whose intrinsic size is still unknown. */
export function missingImageSources(
  styled: StyledChapter,
  imageSizes: Map<string, ImageSize>,
): string[] {
  return collectImageSources(styled.body).filter((src) => !imageSizes.has(src));
}

/** Loads every missing image size for a styled chapter. */
export async function loadChapterImageSizes(
  styled: StyledChapter,
  imageSizes: Map<string, ImageSize>,
): Promise<void> {
  const missing = missingImageSources(styled, imageSizes);
  if (missing.length === 0) return;
  await loadImageSizes(missing, imageSizes);
}

/** Builds the chapter's flow tree with the shared image bounds. */
export function buildChapterFlow(options: ChapterFlowOptions): FlowBuild {
  const { styled, width, height, settings, palette, annotations, chapter, imageSizes } =
    options;
  const limits = readerImageLimits(width, height);
  return buildFlow(styled.body, {
    width,
    settings,
    palette,
    annotations,
    chapter,
    imageSizes,
    maxImageWidth: limits.maxWidth,
    maxImageHeight: limits.maxHeight,
  });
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
  html: string | null,
  handle: NativeSegmentHandle | null,
  options: ChapterFlowLayoutOptions,
  isCancelled: () => boolean,
): Promise<FlowLayout | null | "unsupported"> {
  const { document, width, height, settings, palette, annotations } = options;
  if (annotations.length > 0) return "unsupported";
  const paged = options.paginate !== false;
  let finished: NativeFinished;
  try {
    const optionsJson = JSON.stringify({
      width,
      height,
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      paragraphSpacing: settings.paragraphSpacing,
      fontFamily: settings.fontFamily ?? "book",
      palette: { foreground: palette.foreground, background: palette.background },
      sheets: document.sheets,
      paginate: paged,
    });
    const raw = handle
      ? handle.layout(optionsJson)
      : QuireLayout.flatFlowLayout(html ?? "", optionsJson);
    if (!raw) return "unsupported";
    finished = JSON.parse(raw) as NativeFinished;
  } catch {
    return "unsupported";
  }
  if (isCancelled()) return null;
  const layout = hydrateNativeLayout(finished, paged);
  return layout ?? "unsupported";
}

/**
 * The shared layout job for one chapter or segment: compute styles, load any
 * missing image sizes, build the flow tree and measure its text blocks before
 * laying out the final flow. Returns null when cancelled.
 */
export async function layoutChapterFlow(
  options: ChapterFlowLayoutOptions,
  measure: FlowMeasureSink,
  isCancelled: () => boolean = () => false,
): Promise<FlowLayout | null> {
  const { document, chapter, width, height, settings, palette, annotations, imageSizes } =
    options;
  const handle = nativeSegmentHandle(document.root);
  const nativeHtml = handle ? null : nativeSegmentHtml(document.root);
  if (handle || nativeHtml !== null) {
    const nativeResult = await nativeLayoutChapterFlow(
      nativeHtml,
      handle,
      options,
      isCancelled,
    );
    if (nativeResult !== "unsupported") return nativeResult;
    if (isCancelled()) return null;
  }
  const fallbackHtml = handle ? handle.html() : nativeHtml;
  const root =
    fallbackHtml !== null ? parseChapter(fallbackHtml).root : document.root;
  const styled = styleChapter(
    { root, sheets: document.sheets },
    { settings, palette, width, height },
  );
  if (isCancelled()) return null;
  if (missingImageSources(styled, imageSizes).length > 0) {
    await loadChapterImageSizes(styled, imageSizes);
    if (isCancelled()) return null;
  }
  const flow = buildChapterFlow({
    styled,
    width,
    height,
    settings,
    palette,
    annotations,
    chapter,
    imageSizes,
  });
  const session = createFlowLayoutSession(flow, settings);
  if (flow.measures.length > 0) {
    const results = await measure.measure(flow.measures, (id, result) => {
      if (isCancelled()) return;
      session.setMeasure(id, result);
      session.step();
    });
    if (!results || isCancelled()) return null;
  }
  return session.finish();
}
