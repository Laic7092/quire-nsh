// Shared layout cache services used by both reading views: cache keys and a
// bounded LRU layout cache. Native layout replaces the old measurement queue.

import { annotationSignature, type BookAnnotation } from "./annotations";
import type { ReaderSettings } from "./types";

/** A bounded LRU cache keyed by a layout signature. */
export class LayoutCache<T> {
  private readonly entries = new Map<string, T>();

  constructor(private readonly limit: number) {}

  size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): T | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: T): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

/** The typography and theme settings that change a chapter's layout. */
export function flowSettingsSignature(settings: ReaderSettings): string {
  return `${settings.fontSize}/${settings.lineHeight}/${settings.pageMargin}/${settings.paragraphSpacing}/${settings.fontFamily ?? "book"}/${settings.theme}`;
}

export interface FlowCacheKeyInput {
  /** Identity of the chapter or segment plus a fingerprint of its content. */
  documentKey: string;
  chapter: number;
  width: number;
  height: number;
  settings: ReaderSettings;
  annotations: readonly BookAnnotation[];
  fontRevision: number;
}

/** One cache key for a laid-out chapter or segment. */
export function flowCacheKey(input: FlowCacheKeyInput): string {
  return [
    input.documentKey,
    input.width,
    input.height,
    flowSettingsSignature(input.settings),
    annotationSignature(input.annotations, input.chapter),
    input.fontRevision,
  ].join("|");
}

