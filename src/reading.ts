// What both reading modes share: how a chapter turns into the text a
// `TextView` shows, the styles that keep pages line-aligned, and the little
// messages between the reader and the screen that holds it.

import type { Accessor } from "nsh";
import type { TextViewStyles } from "nsh/base";
import { escapeHtml } from "./text";
import type { Palette } from "./theme";
import type { BookFormat, ChapterInfo, ReaderSettings } from "./types";

/** One part of where the reader is: a chapter and how far into it. */
export interface PositionReport {
  chapter?: number;
  fraction?: number;
}

/** Where in a chapter a search hit is, for the view to locate more exactly. */
export interface SearchTarget {
  /** Flow block id from the search extraction (matches the paged layout). */
  blockId: string;
  /** Offset inside that block's plain text. */
  blockOffset: number;
  /** Offset in the chapter's searchable plain text. */
  offset: number;
  length: number;
  /** The matched text as it appears in the chapter. */
  text: string;
}

/** Asks the reading view to put this place at the top of its viewport. */
export interface JumpRequest {
  chapter: number;
  fraction: number;
  seq: number;
  /** Set by a search result: locate a block and line instead of only a fraction. */
  target?: SearchTarget;
  /** An element id / fragment to land on inside the chapter. */
  anchor?: string;
}

/** What the footer's arrows can ask a paged chapter. */
export interface PagedApi {
  /** Turns one page forward; false at the chapter's last page. */
  next(): boolean;
  /** Turns one page back; false at the chapter's first page. */
  prev(): boolean;
}

/** The chapters' text as the reading views see it: loaded on demand, cached. */
export interface ChapterSource {
  /** Grows when a chapter's text arrives, so a view re-renders. */
  readonly revision: Accessor<number>;
  /** The chapter's HTML, once loaded. */
  text(index: number): string | undefined;
  /** Asks for the text of a chapter the view is about to show. */
  ensure(index: number): void;
}

/**
 * Global display bounds for reader images. The native `<Image>` keeps its
 * original source (tapping opens it full-screen at full resolution); the
 * in-flow box stays within one reading area, preserves the intrinsic aspect
 * ratio and shows the whole picture (`contain`). Both paged and scrolling
 * layouts use these same limits.
 */
export const READER_IMAGE_LIMITS = {
  /** Never wider than this share of the reading column. */
  maxWidthRatio: 1,
  /** Never taller than this share of the visible reading area. */
  maxHeightRatio: 1,
  /** Optional absolute ceilings in points (0: no absolute ceiling). */
  absoluteMaxWidth: 0,
  absoluteMaxHeight: 0,
} as const;

export interface ReaderImageLimits {
  maxWidth: number;
  maxHeight: number;
}

/** Resolves the global image bounds for a reading area of this size. */
export function readerImageLimits(
  areaWidth: number,
  areaHeight: number,
): ReaderImageLimits {
  const width = Math.max(1, areaWidth);
  const height = Math.max(1, areaHeight);
  const capWidth = Math.round(width * READER_IMAGE_LIMITS.maxWidthRatio);
  const capHeight = Math.round(height * READER_IMAGE_LIMITS.maxHeightRatio);
  return {
    maxWidth: Math.max(
      1,
      READER_IMAGE_LIMITS.absoluteMaxWidth > 0
        ? Math.min(capWidth, READER_IMAGE_LIMITS.absoluteMaxWidth)
        : capWidth,
    ),
    maxHeight: Math.max(
      1,
      READER_IMAGE_LIMITS.absoluteMaxHeight > 0
        ? Math.min(capHeight, READER_IMAGE_LIMITS.absoluteMaxHeight)
        : capHeight,
    ),
  };
}

/** The line box height every block of the reading text is built on. */
export function lineHeightOf(settings: ReaderSettings): number {
  return Math.max(12, Math.round(settings.fontSize * settings.lineHeight));
}

const TXT_CSS =
  "body{margin:0}p{margin:0;text-indent:2em;text-align:justify}h2{margin:0 0 1em 0;text-align:left}";

/** A TXT chapter's title is not inside its HTML: a heading opens the text. */
export function chapterHtml(format: BookFormat, title: string, html: string): string {
  if (format !== "txt") return html;
  return `<style>${TXT_CSS}</style><h2>${escapeHtml(title)}</h2>${html}`;
}

/**
 * The text styles of both modes. Paragraphs are indented and have no margins,
 * and every margin is a whole line: in paged mode a page starts at a multiple
 * of the line height, so no page boundary cuts a line in half.
 */
export function readingStyles(
  settings: ReaderSettings,
  palette: Palette,
  paragraphGap = 0,
): TextViewStyles {
  const line = lineHeightOf(settings);
  return {
    root: {
      fontSize: settings.fontSize,
      lineHeight: line,
      color: palette.foreground,
      gap: 0,
    },
    paragraph: {
      marginTop: 0,
      marginBottom: Math.round(line * settings.paragraphSpacing) + paragraphGap,
      textIndent: "2em",
      // Chinese books justify their body text (ebook-engine's ZH profile).
      textAlign: "justify",
    },
    heading: {
      fontSize: settings.fontSize + 2,
      lineHeight: line,
      fontWeight: "bold",
      marginTop: 0,
      marginBottom: line,
      color: palette.foreground,
    },
    blockquote: { marginTop: line, marginBottom: line, color: palette.muted },
    link: { color: palette.accent },
    code: { color: palette.foreground },
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The chapter a link in `chapter` points at, or -1. */
export function linkTarget(
  chapters: ChapterInfo[],
  chapter: ChapterInfo | undefined,
  url: string,
  resolve: (from: string, to: string) => string,
): number {
  if (!url || url.startsWith("#") || url.startsWith("http")) return -1;
  if (!chapter?.src) return -1;
  const path = resolve(chapter.src, url).split("#")[0];
  return chapters.findIndex((item) => item.src === path);
}

/** The fragment part of a link (`#fn1` -> `fn1`). */
export function linkAnchor(url: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith("#")) return decodeURIComponent(url.slice(1));
  const hash = url.indexOf("#");
  if (hash < 0) return undefined;
  return decodeURIComponent(url.slice(hash + 1));
}

/** True for a same-chapter fragment link. */
export function isFragmentLink(url: string): boolean {
  return !!url && url.startsWith("#");
}

