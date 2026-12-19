// Splitting a chapter into bounded native layout segments.
//
// The structural split (no typography or width input) lives in the Rust
// `quire-layout` split plan, so the same plan is reused across font/theme or
// viewport changes. Quire no longer carries a JavaScript fallback splitter.

import { QuireLayout } from "quire-layout";
import { chapterParts } from "./chapterFlow";
import {
  nativeSegmentHandleRoot,
  nativeSegmentRoot,
  nativeSegmentText,
  type NativeSegmentHandle,
  type NativeSegmentRoot,
} from "./nativeSegment";

export interface SegmentStream {
  /** Whether the chapter may have segments beyond the generated ones. */
  hasMore(): boolean;
  /** Generates segments up to `index`; false once the chapter is complete. */
  ensure(index: number): boolean;
}

export interface PreparedSegments {
  /** Stylesheet sources collected while parsing (inline style/link bundles). */
  sheets: string[];
  /** One native segment root per segment, each holding a body slice. */
  segments: NativeSegmentRoot[];
  /** First segment containing each element id / name anchor. */
  anchorSegments: Map<string, number>;
  /** Approximate text length of each segment, for mapping chapter fractions. */
  segmentChars: number[];
  totalChars: number;
  /** Present for large chapters split on demand instead of up front. */
  stream?: SegmentStream;
}

function fallbackPlan(message: string): PreparedSegments {
  const escaped = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return {
    sheets: [],
    segments: [nativeSegmentRoot(`<p>${escaped}</p>`)],
    anchorSegments: new Map(),
    segmentChars: [message.length],
    totalChars: message.length,
  };
}

interface NativeSplitResult {
  id: number;
  sheets: string[];
  count: number;
  anchors: [string, number][];
  chars: number[];
  total: number;
}

interface NativePlanState {
  planId: number;
  result: NativeSplitResult;
}

function resplitNative(state: NativePlanState, rawHtml: string): NativeSplitResult {
  const retry = JSON.parse(QuireLayout.splitChapter(rawHtml)) as NativeSplitResult;
  state.planId = retry.id;
  state.result = retry;
  return retry;
}

function nativeSegmentHandle(
  state: NativePlanState,
  rawHtml: string,
  index: number,
): NativeSegmentHandle {
  return {
    layout(optionsJson) {
      let raw = QuireLayout.flatFlowLayoutSegment(state.planId, index, optionsJson);
      if (!raw) {
        resplitNative(state, rawHtml);
        raw = QuireLayout.flatFlowLayoutSegment(state.planId, index, optionsJson);
      }
      return raw || null;
    },
    images() {
      let raw = QuireLayout.flatFlowImagesSegment(state.planId, index);
      if (!raw) {
        resplitNative(state, rawHtml);
        raw = QuireLayout.flatFlowImagesSegment(state.planId, index);
      }
      return raw || "[]";
    },
    text() {
      let raw = QuireLayout.extractSearchTextSegment(state.planId, index, "epub", "");
      if (!raw) {
        resplitNative(state, rawHtml);
        raw = QuireLayout.extractSearchTextSegment(state.planId, index, "epub", "");
      }
      try {
        return (JSON.parse(raw) as { plain?: string }).plain ?? "";
      } catch {
        return "";
      }
    },
    html() {
      let part = QuireLayout.takeSegment(state.planId, index);
      if (!part) {
        resplitNative(state, rawHtml);
        part = QuireLayout.takeSegment(state.planId, index);
      }
      return part;
    },
  };
}

function lazySegments(
  result: NativeSplitResult,
  rawHtml: string,
): NativeSegmentRoot[] {
  const roots: NativeSegmentRoot[] = new Array(result.count);
  const state: NativePlanState = { planId: result.id, result };
  for (let index = 0; index < result.count; index += 1) {
    Object.defineProperty(roots, index, {
      configurable: true,
      enumerable: true,
      get() {
        const root = nativeSegmentHandleRoot(nativeSegmentHandle(state, rawHtml, index));
        Object.defineProperty(roots, index, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: root,
        });
        return root;
      },
    });
  }
  return roots;
}

/**
 * Prepares a chapter as one continuous native flow. Paged mode uses this so
 * pages break only on real typography rules, never at an artificial segment
 * boundary (which would leave a half-empty page every few pages). The paged
 * layout hydrates text blocks lazily per page, so this stays cheap even for
 * very long chapters.
 */
export function prepareChapterWhole(html: string): PreparedSegments {
  try {
    const unpacked = chapterParts(html);
    const source = html.includes("quire-css:") ? unpacked.html : html;
    const result = JSON.parse(QuireLayout.splitChapter(source)) as NativeSplitResult;
    if (!result || !Number.isFinite(result.total)) {
      throw new Error("invalid chapter metadata");
    }
    const total = Math.max(1, Number(result.total) || 0);
    const anchors = new Map<string, number>();
    for (const [key] of result.anchors ?? []) {
      if (typeof key === "string" && !anchors.has(key)) anchors.set(key, 0);
    }
    const sheets = [...unpacked.sheets, ...(result.sheets ?? [])];
    return {
      sheets,
      segments: [nativeSegmentRoot(source)],
      anchorSegments: anchors,
      segmentChars: [total],
      totalChars: total,
    };
  } catch {
    return fallbackPlan("此章节无法显示");
  }
}

/** Parses a chapter and cuts it into bounded, independent native segment roots. */
export function prepareChapterSegments(html: string): PreparedSegments {
  try {
    const unpacked = chapterParts(html);
    const splitSource = html.includes("quire-css:") ? unpacked.html : html;
    const result = JSON.parse(QuireLayout.splitChapter(splitSource)) as NativeSplitResult;
    if (!result || !Number.isFinite(result.count) || result.count <= 0) {
      throw new Error("invalid split result");
    }
    const anchors = new Map<string, number>();
    for (const [key, segment] of result.anchors ?? []) {
      if (typeof key === "string" && !anchors.has(key)) anchors.set(key, segment);
    }
    const segmentChars = (result.chars ?? []).map((value) => Number(value) || 0);
    const totalChars =
      Number(result.total) || segmentChars.reduce((sum, value) => sum + value, 0);
    return {
      sheets: [...unpacked.sheets, ...(result.sheets ?? [])],
      segments: lazySegments(result, splitSource),
      anchorSegments: anchors,
      segmentChars,
      totalChars,
    };
  } catch {
    return fallbackPlan("此章节无法显示");
  }
}

function prepareNativeLazyPlan(
  html: string,
  sheets: string[],
  result: NativeSplitResult,
): PreparedSegments | null {
  try {
    const state: NativePlanState = { planId: result.id, result };
    const anchorsBySegment: string[][] = Array.from({ length: result.count }, () => []);
    for (const [key, segment] of result.anchors ?? []) {
      if (
        typeof key === "string" &&
        Number.isFinite(segment) &&
        segment >= 0 &&
        segment < anchorsBySegment.length
      ) {
        anchorsBySegment[segment].push(key);
      }
    }
    const allChars = (result.chars ?? []).map((value) => Number(value) || 0);
    const allTotal =
      Number(result.total) || allChars.reduce((sum, value) => sum + value, 0);
    const allCount = result.count;
    const segments: NativeSegmentRoot[] = [];
    const segmentChars: number[] = [];
    const anchorSegments = new Map<string, number>();
    let producedChars = 0;
    let produced = 0;
    let totalChars = Math.max(1, Math.floor(html.length * 0.78));
    const pushNext = (): void => {
      const index = produced;
      segments.push(nativeSegmentHandleRoot(nativeSegmentHandle(state, html, index)));
      const chars = allChars[index] ?? 0;
      segmentChars.push(chars);
      producedChars += chars;
      for (const anchor of anchorsBySegment[index] ?? []) {
        if (!anchorSegments.has(anchor)) anchorSegments.set(anchor, index);
      }
      produced += 1;
      totalChars =
        produced >= allCount
          ? allTotal || Math.max(1, producedChars)
          : Math.max(totalChars, producedChars);
    };
    pushNext();
    const stream: SegmentStream = {
      hasMore: () => produced < allCount,
      ensure(index: number) {
        while (produced <= index && produced < allCount) pushNext();
        return index >= 0 && index < produced;
      },
    };
    return { sheets, segments, anchorSegments, segmentChars, totalChars, stream };
  } catch {
    return null;
  }
}

/** Splits a large flat chapter lazily, producing native segments on demand. */
export function prepareChapterSegmentsLazy(html: string): PreparedSegments {
  const unpacked = chapterParts(html);
  const source = html.includes("quire-css:") ? unpacked.html : html;
  try {
    const result = JSON.parse(QuireLayout.splitChapter(source)) as NativeSplitResult;
    if (!result || !Number.isFinite(result.count) || result.count <= 0) {
      throw new Error("invalid split result");
    }
    const sheets = [...unpacked.sheets, ...(result.sheets ?? [])];
    const native = prepareNativeLazyPlan(source, sheets, result);
    if (native) return native;
  } catch {
    // fall through to the non-lazy native split
  }
  return prepareChapterSegments(html);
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

/** Extracts a segment's plain text natively for error placeholders/tests. */
export function plainText(root: NativeSegmentRoot): string {
  return nativeSegmentText(root);
}
