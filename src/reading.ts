import { decodeComponent, resolvePath } from "./text";
import type { ChapterInfo } from "./types";

export interface PositionReport {
  chapter?: number;
  fraction?: number;
}

export interface SearchTarget {
  blockId: string;
  blockOffset: number;
  offset: number;
  length: number;
  text: string;
}

export interface JumpRequest {
  chapter: number;
  fraction: number;
  seq: number;
  target?: SearchTarget;
  anchor?: string;
}

export interface ChapterSource {
  ensure(index: number): void;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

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

export function linkAnchor(url: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith("#")) return decodeComponent(url.slice(1));
  const hash = url.indexOf("#");
  if (hash < 0) return undefined;
  return decodeComponent(url.slice(hash + 1));
}

export function isFragmentLink(url: string): boolean {
  return !!url && url.startsWith("#");
}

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

export function externalUrl(url: string): string | null {
  const value = url.trim();
  if (/^(https?:|mailto:|tel:)/i.test(value)) return value;
  if (/^www\./i.test(value)) return `https://${value}`;
  if (value.startsWith("//")) return `https:${value}`;
  return null;
}

export function isExternalLink(url: string): boolean {
  return externalUrl(url) !== null;
}
