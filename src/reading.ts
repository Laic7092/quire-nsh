// What both reading modes share: chapter formatting, position messages and
// the image bounds used by the flow layout.

import type { Accessor } from "nsh";
import { decodeComponent, escapeHtml, resolvePath } from "./text";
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

/** A resolved reading position inside one chapter. */
export interface ReaderPlace {
  chapter: number;
  fraction: number;
  /** An element id / fragment to land on inside the chapter. */
  anchor?: string;
  /** Set by a search result: locate a block and line instead of only a fraction. */
  target?: SearchTarget;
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

export function placeOf(
  chapter: number,
  fraction: number,
  chapterCount: number,
  extra: Pick<ReaderPlace, "anchor" | "target"> = {},
): ReaderPlace {
  return {
    chapter: clamp(Math.round(chapter), 0, Math.max(0, chapterCount - 1)),
    fraction: clamp(fraction, 0, 1),
    ...(extra.anchor ? { anchor: extra.anchor } : {}),
    ...(extra.target ? { target: extra.target } : {}),
  };
}

export function placeFromJump(request: JumpRequest, chapterCount: number): ReaderPlace {
  return placeOf(request.chapter, request.fraction, chapterCount, {
    anchor: request.anchor,
    target: request.target,
  });
}

export function copyPlace(place: ReaderPlace): ReaderPlace {
  return {
    chapter: place.chapter,
    fraction: clamp(place.fraction, 0, 1),
    ...(place.anchor ? { anchor: place.anchor } : {}),
    ...(place.target ? { target: place.target } : {}),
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
  if (url.startsWith("#")) return decodeComponent(url.slice(1));
  const hash = url.indexOf("#");
  if (hash < 0) return undefined;
  return decodeComponent(url.slice(hash + 1));
}

/** True for a same-chapter fragment link. */
export function isFragmentLink(url: string): boolean {
  return !!url && url.startsWith("#");
}


/** Resolves a chapter link to the chapter and anchor the reader should open. */
export function linkDestination(
  chapters: ChapterInfo[],
  from: number,
  url: string,
): { chapter: number; anchor?: string } | null {
  const anchor = linkAnchor(url);
  if (isFragmentLink(url)) return { chapter: from, ...(anchor ? { anchor } : {}) };
  const target = linkTarget(chapters, chapters[from], url, resolvePath);
  return target >= 0 ? { chapter: target, ...(anchor ? { anchor } : {}) } : null;
}

/** The URL to hand to the system, or null for chapter links. Some EPUBs
    write a web address without its scheme (`www.example.com`). */
export function externalUrl(url: string): string | null {
  const value = url.trim();
  if (/^(https?:|mailto:|tel:)/i.test(value)) return value;
  if (/^www\./i.test(value)) return `https://${value}`;
  if (value.startsWith("//")) return `https:${value}`;
  return null;
}

/** True for links meant to be handed to the system browser or another app. */
export function isExternalLink(url: string): boolean {
  return externalUrl(url) !== null;
}
