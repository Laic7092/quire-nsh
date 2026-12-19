// Shared chapter pipeline for both reading views: HTML -> parsed document
// (with its merged stylesheets) -> computed styles -> flow tree. Keeping this
// in one place means scrolling and paging always agree on chapter parsing,
// image sizing, error fallbacks and cache fingerprints.

import type { StyleNode } from "./css";
import { unpackChapterCss } from "./chaptercss";
import { parseChapter } from "./htmlcss";
import { computeStyledChapter, type StyledChapter } from "./docstyle";
import {
  buildFlow,
  collectImageSources,
  createFlowLayoutSession,
  loadImageSizes,
  type FlowBuild,
  type FlowLayout,
  type ImageSize,
} from "./flowlayout";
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
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length.toString(36)}-${(hash >>> 0).toString(36)}`;
}

export interface ChapterFlowLayoutOptions {
  document: ChapterDocument;
  chapter: number;
  width: number;
  height: number;
  settings: ReaderSettings;
  palette: Palette;
  annotations: readonly BookAnnotation[];
  imageSizes: Map<string, ImageSize>;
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
  const styled = styleChapter(document, { settings, palette, width, height });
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
