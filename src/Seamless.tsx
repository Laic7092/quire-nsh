// Seamless reading: the list holds a sliding window of measured chapter
// segments. A segment is laid out off-list before it enters the list, so its
// height is already final when it appears. Loading backwards prepends fixed-
// height rows, which is the case List's maintainVisibleContentPosition is
// designed for; no visible row ever changes height after it is inserted.

import {
  cleanup,
  computed,
  effect,
  List,
  safeArea,
  signal,
  Text,
  untracked,
  View,
  type Accessor,
  type ListRef,
  type ScrollEvent,
} from "nsh";
import { contentFingerprint, layoutChapterFlow } from "./chapterFlow";
import {
  yOfAnchor,
  yOfBlockOffset,
  type FlowLayout,
  type ImageSize,
} from "./flowlayout";
import { FlowScrollView } from "./FlowRender";
import {
  LayoutCache,
  flowCacheKey,
  flowSettingsSignature,
} from "./flowSession";
import { fontRevision } from "./fonts";
import {
  chapterHtml,
  clamp,
  copyPlace,
  placeFromJump,
  placeOf,
  type ChapterSource,
  type JumpRequest,
  type PositionReport,
  type ReaderPlace,
} from "./reading";
import {
  locateFraction,
  plainText,
  prepareChapterSegments,
  type PreparedSegments,
} from "./segments";
import type { BookAnnotation, SelectionInfo } from "./annotations";
import type { Palette } from "./theme";
import type {
  BookFormat,
  ChapterInfo,
  ReaderSettings,
} from "./types";
import type { NativeSegmentRoot } from "./nativeSegment";

export interface SeamlessProps {
  chapters: ChapterInfo[];
  source: ChapterSource;
  format: BookFormat;
  /** Where to open: read once, when the list is made. */
  start: Accessor<{ chapter: number; fraction: number }>;
  jump: Accessor<JumpRequest>;
  settings: Accessor<ReaderSettings>;
  palette: Accessor<Palette>;
  annotations: Accessor<BookAnnotation[]>;
  onPosition: (position: PositionReport) => void;
  onLink: (chapter: number, url: string) => void;
  onLinkLongPress: (chapter: number, url: string) => void;
  onImage: (image: { src: string; alt?: string }) => void;
  onSelection: (selection: SelectionInfo) => void;
  onHighlight: (chapter: number) => void;
  onNote: (chapter: number) => void;
}

const MEASURE_DELAY = 120;
const ROW_PADDING_TOP = 24;
const ROW_PADDING_BOTTOM = 40;
const PLACEHOLDER_HEIGHT = 600;
const ESTIMATED_SEGMENT_HEIGHT = 900;
const LAYOUT_VIEWPORT_HEIGHT = 800;
const PREFETCH_PREV = 1;
const PREFETCH_NEXT = 4;

const PLAN_CACHE_SIZE = 16;

interface ChapterPlan {
  raw: string;
  contentKey: string;
  plan: PreparedSegments;
}

interface SegmentRef {
  key: string;
  contentKey: string;
  chapter: number;
  segment: number;
  count: number;
  root: NativeSegmentRoot;
  sheets: string[];
}

interface MeasuredSegment {
  layout: FlowLayout | null;
  error: string;
  /** Full row height, including the row's top and bottom padding. */
  height: number;
}

interface WindowItem extends SegmentRef, MeasuredSegment {}

interface Placing {
  raw: ReaderPlace;
  showOverlay: boolean;
  resolved?: { ref: SegmentRef; localFraction: number };
}

interface PendingScroll {
  key: string;
  offset: number;
  generation: number;
  fromJump: boolean;
}

interface PrefetchIntent {
  ref: SegmentRef;
  count: number;
  generation: number;
}

function windowItemOf(ref: SegmentRef, measured: MeasuredSegment): WindowItem {
  return {
    key: ref.key,
    contentKey: ref.contentKey,
    chapter: ref.chapter,
    segment: ref.segment,
    count: ref.count,
    root: ref.root,
    sheets: ref.sheets,
    layout: measured.layout,
    error: measured.error,
    height: measured.height,
  };
}

export function SeamlessReader(props: SeamlessProps) {
  const plans = new Map<number, ChapterPlan>();
  const cache = new LayoutCache<MeasuredSegment>(64);
  const activeJobs = new Map<string, string>();
  const imageSizes = new Map<string, ImageSize>();
  const listWidth = signal(0);
  const windowSig = signal<WindowItem[]>([]);
  const visibleKeysSig = signal<Set<string>>(new Set());
  const estimatedHeightSig = signal(ESTIMATED_SEGMENT_HEIGHT);
  const jumping = signal(false);
  let listRef: ListRef | null = null;
  let disposed = false;
  let viewportHeight = 0;
  let lastWidth = 0;
  let started = false;
  let generation = 0;
  let placing: Placing | null = null;
  let pendingScroll: PendingScroll | null = null;
  let pendingOffset: { offset: number; generation: number } | null = null;
  let prevIntent: PrefetchIntent | null = null;
  let nextIntent: PrefetchIntent | null = null;
  let scrollOffset = 0;
  let measureTimer: number | undefined;
  let measureToken = 0;

  const start = props.start();
  let lastSeq = props.jump().seq;
  let lastPlace: ReaderPlace = placeOf(
    start.chapter,
    start.fraction,
    props.chapters.length,
  );
  let lastMetrics = flowSettingsSignature(props.settings());
  let lastFontRevision = fontRevision();
  let lastAnnotations = props.annotations();

  const contentWidth = computed(() => {
    const width = listWidth();
    if (width <= 0) return 0;
    const margin = clamp(props.settings().pageMargin, 8, 48);
    return Math.max(0, width - margin * 2);
  });

  function updateVisibleKeys(items: WindowItem[], offset: number) {
    if (items.length === 0) {
      if (visibleKeysSig().size > 0) visibleKeysSig.set(new Set());
      return;
    }
    const viewport = viewportHeight > 0 ? viewportHeight : 800;
    // Keep a generous overscan mounted so a fast fling never exposes an
    // empty placeholder row before the next scroll event arrives.
    const overscan = Math.max(320, Math.round(viewport * 0.6));
    const top = Math.max(0, offset - overscan);
    const bottom = offset + viewport + overscan;
    const next = new Set<string>();
    let y = 0;
    for (const item of items) {
      const end = y + item.height;
      if (end > top && y < bottom) next.add(item.key);
      y = end;
    }
    const previous = visibleKeysSig();
    if (previous.size !== next.size) {
      visibleKeysSig.set(next);
      return;
    }
    for (const key of next) {
      if (!previous.has(key)) {
        visibleKeysSig.set(next);
        return;
      }
    }
  }

  /** Chapter fraction for a place inside one segment, weighted by the
      segment's text length instead of its index (segments are not equal). */
  function fractionOf(
    item: { chapter: number; segment: number; count: number },
    local: number,
  ): number {
    const plan = planFor(item.chapter)?.plan;
    if (!plan || plan.totalChars <= 0) {
      return clamp((item.segment + local) / Math.max(1, item.count), 0, 1);
    }
    let before = 0;
    for (let index = 0; index < item.segment; index += 1) {
      before += plan.segmentChars[index] ?? 0;
    }
    const chars = plan.segmentChars[item.segment] ?? 0;
    return clamp((before + local * chars) / plan.totalChars, 0, 1);
  }

  /** Refresh the remembered place from the list's current offset. This keeps
      progress and a following layout reset (font size, width) on the same
      text even before the debounced measurement runs. */
  function trackScrollPlace(items: WindowItem[], offset: number): void {
    if (items.length === 0) return;
    let y = 0;
    let index = 0;
    while (index < items.length - 1 && offset >= y + items[index].height - 0.5) {
      y += items[index].height;
      index += 1;
    }
    const item = items[index];
    if (!item) return;
    const inner =
      item.layout?.height ??
      Math.max(1, item.height - ROW_PADDING_TOP - ROW_PADDING_BOTTOM);
    const local = clamp((offset - y - ROW_PADDING_TOP) / Math.max(1, inner), 0, 1);
    lastPlace = placeOf(
      item.chapter,
      fractionOf(item, local),
      props.chapters.length,
    );
  }

  /** Start measuring the next segments as soon as the viewport approaches
      either edge of the loaded window, instead of waiting for the debounced
      scroll measurement after the list has already run out of rows. */
  function prefetchNearEdges(items: WindowItem[], offset: number): void {
    if (items.length === 0) return;
    const viewport = viewportHeight > 0 ? viewportHeight : 800;
    let y = 0;
    let topIndex = 0;
    while (
      topIndex < items.length - 1 &&
      y + items[topIndex].height <= offset + 0.5
    ) {
      y += items[topIndex].height;
      topIndex += 1;
    }
    let bottomIndex = topIndex;
    let cursor = y;
    const bottomY = offset + viewport;
    while (
      bottomIndex < items.length - 1 &&
      cursor + items[bottomIndex].height < bottomY - 0.5
    ) {
      cursor += items[bottomIndex].height;
      bottomIndex += 1;
    }
    let integrated = false;
    if (bottomIndex >= items.length - 2) {
      let ref = refOf(items[bottomIndex].chapter, items[bottomIndex].segment);
      for (let count = 0; ref && count < PREFETCH_NEXT; count += 1) {
        const next = neighborRef(ref, 1);
        if (!next) break;
        const key = cacheKeyOf(next);
        if (cache.has(key)) {
          integrated = true;
          break;
        }
        if (activeJobs.has(key)) break;
        requestMeasure(next);
        ref = next;
      }
    }
    if (topIndex <= 1) {
      let ref = refOf(items[topIndex].chapter, items[topIndex].segment);
      for (let count = 0; ref && count < PREFETCH_PREV; count += 1) {
        const prev = neighborRef(ref, -1);
        if (!prev) break;
        const key = cacheKeyOf(prev);
        if (cache.has(key)) {
          integrated = true;
          break;
        }
        if (activeJobs.has(key)) break;
        requestMeasure(prev);
        ref = prev;
      }
    }
    if (integrated) integrateCachedNeighbors();
  }

  function cacheKeyOf(ref: { key: string; contentKey: string; chapter: number }): string {
    return flowCacheKey({
      documentKey: `${ref.key}:${ref.contentKey}`,
      chapter: ref.chapter,
      width: contentWidth(),
      height: LAYOUT_VIEWPORT_HEIGHT,
      settings: props.settings(),
      annotations: props.annotations(),
      fontRevision: fontRevision(),
    });
  }

  function planFor(chapter: number): ChapterPlan | null {
    if (chapter < 0 || chapter >= props.chapters.length) return null;
    const raw = props.source.text(chapter);
    if (raw === undefined) {
      props.source.ensure(chapter);
      return null;
    }
    const existing = plans.get(chapter);
    if (existing && existing.raw === raw) {
      plans.delete(chapter);
      plans.set(chapter, existing);
      return existing;
    }
    const html = chapterHtml(props.format, props.chapters[chapter]?.title ?? "", raw);
    const plan = prepareChapterSegments(html);
    const entry: ChapterPlan = { raw, contentKey: contentFingerprint(raw), plan };
    plans.set(chapter, entry);
    while (plans.size > PLAN_CACHE_SIZE) {
      const oldest = plans.keys().next().value;
      if (oldest === undefined) break;
      plans.delete(oldest);
    }
    return entry;
  }

  function refOf(chapter: number, segment: number): SegmentRef | null {
    const entry = planFor(chapter);
    if (!entry) return null;
    const count = entry.plan.segments.length;
    if (count <= 0) return null;
    const seg = clamp(segment, 0, count - 1);
    const root = entry.plan.segments[seg];
    if (!root) return null;
    return {
      key: `${chapter}:${seg}`,
      contentKey: entry.contentKey,
      chapter,
      segment: seg,
      count,
      root,
      sheets: entry.plan.sheets,
    };
  }

  function neighborRef(ref: { chapter: number; segment: number }, direction: -1 | 1): SegmentRef | null {
    if (direction < 0) {
      if (ref.segment > 0) return refOf(ref.chapter, ref.segment - 1);
      if (ref.chapter <= 0) return null;
      const prevChapter = ref.chapter - 1;
      const entry = planFor(prevChapter);
      if (!entry) return null;
      return refOf(prevChapter, Math.max(0, entry.plan.segments.length - 1));
    }
    const entry = planFor(ref.chapter);
    if (entry && ref.segment + 1 < entry.plan.segments.length) {
      return refOf(ref.chapter, ref.segment + 1);
    }
    if (ref.chapter + 1 >= props.chapters.length) return null;
    return refOf(ref.chapter + 1, 0);
  }

  function requestMeasure(ref: SegmentRef) {
    const cacheKey = cacheKeyOf(ref);
    if (disposed || cache.has(cacheKey) || activeJobs.has(cacheKey)) return;
    const id = `${generation}:${cacheKey}`;
    const jobGeneration = generation;
    activeJobs.set(cacheKey, id);
    const width = contentWidth();
    const settings = props.settings();
    const palette = props.palette();
    const annotations = props.annotations().slice();
    const cancelled = () => disposed || jobGeneration !== generation;
    void (async () => {
      let result: MeasuredSegment | null = null;
      try {
        const layout = await layoutChapterFlow(
          {
            document: { root: ref.root, sheets: ref.sheets },
            chapter: ref.chapter,
            width,
            height: LAYOUT_VIEWPORT_HEIGHT,
            settings,
            palette,
            annotations,
            imageSizes,
            paginate: false,
          },
          cancelled,
        );
        if (layout) {
          result = {
            layout,
            error: "",
            height: layout.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM,
          };
        }
      } catch {
        if (!cancelled()) {
          const fallback = plainText(ref.root) || "此章节无法显示";
          result = {
            layout: null,
            error: fallback.slice(0, 200),
            height: PLACEHOLDER_HEIGHT,
          };
        }
      } finally {
        if (activeJobs.get(cacheKey) === id) activeJobs.delete(cacheKey);
      }
      if (disposed || jobGeneration !== generation || !result) return;
      cache.set(cacheKey, result);
      if (placing && placing.resolved?.ref.key === ref.key) {
        finishPlacement(placing, result);
        return;
      }
      integrateCachedNeighbors();
    })();
  }

  function runPrefetch(intent: PrefetchIntent, direction: -1 | 1) {
    if (intent.generation !== generation) return;
    let cursor = intent.ref;
    for (let i = 0; i < intent.count; i += 1) {
      const neighbor = neighborRef(cursor, direction);
      if (!neighbor) break;
      requestMeasure(neighbor);
      cursor = neighbor;
    }
    integrateCachedNeighbors();
  }

  function retryPrefetch() {
    if (prevIntent) runPrefetch(prevIntent, -1);
    if (nextIntent) runPrefetch(nextIntent, 1);
  }

  function prefetchFrom(ref: SegmentRef, previous: number, next: number) {
    if (previous > 0) {
      prevIntent = { ref, count: previous, generation };
      runPrefetch(prevIntent, -1);
    }
    if (next > 0) {
      nextIntent = { ref, count: next, generation };
      runPrefetch(nextIntent, 1);
    }
  }

  function resolvePlace(raw: ReaderPlace): { ref: SegmentRef; localFraction: number } | null {
    const count = props.chapters.length;
    if (count <= 0) return null;
    const chapter = clamp(Math.round(raw.chapter), 0, count - 1);
    const fraction = clamp(raw.fraction, 0, 1);
    const entry = planFor(chapter);
    if (!entry) return null;
    const plan = entry.plan;
    let segment = 0;
    let localFraction = fraction;
    if (raw.anchor) {
      const found = plan.anchorSegments.get(raw.anchor);
      if (found !== undefined) {
        segment = found;
        localFraction = locateFraction(plan, fraction).localFraction;
      } else {
        const located = locateFraction(plan, fraction);
        segment = located.segment;
        localFraction = located.localFraction;
      }
    } else {
      const located = locateFraction(plan, fraction);
      segment = located.segment;
      localFraction = located.localFraction;
    }
    const ref = refOf(chapter, segment);
    if (!ref) return null;
    return { ref, localFraction };
  }

  function placementOffset(pending: Placing, measured: MeasuredSegment): number {
    const resolved = pending.resolved!;
    const layout = measured.layout;
    if (layout) {
      let offset: number | null = null;
      const target = pending.raw.target;
      if (target?.blockId) {
        const y = yOfBlockOffset(layout, target.blockId, target.blockOffset);
        if (y !== null) offset = -Math.round(y + ROW_PADDING_TOP);
      }
      if (offset === null && pending.raw.anchor) {
        const y = yOfAnchor(layout, pending.raw.anchor);
        if (y !== null) offset = -Math.round(y + ROW_PADDING_TOP);
      }
      if (offset !== null) return offset;
    }
    if (resolved.localFraction > 0.0005) {
      if (viewportHeight <= 0) return 0;
      const scrollable = Math.max(0, measured.height - viewportHeight);
      return -Math.round(clamp(resolved.localFraction, 0, 1) * scrollable);
    }
    return 0;
  }

  function finishPlacement(pending: Placing, measured: MeasuredSegment) {
    if (!pending.resolved) return;
    const item = windowItemOf(pending.resolved.ref, measured);
    estimatedHeightSig.set(item.height);
    placing = null;
    pendingScroll = {
      key: item.key,
      offset: placementOffset(pending, measured),
      generation,
      fromJump: pending.showOverlay,
    };
    windowSig.set([item]);
    visibleKeysSig.set(new Set([item.key]));
  }

  function integrateCachedNeighbors() {
    let current = windowSig();
    if (current.length === 0) return;
    let changed = false;
    let prependedHeight = 0;

    // Prepend at most one row per update: the List uses its estimated item
    // size for a newly inserted off-screen row before measuring it, so make
    // that estimate the row's real height to keep its native scroll anchor
    // exact. Further cached predecessors are integrated on the next turn.
    const first = current[0];
    const prev = neighborRef(first, -1);
    const prevMeasured = prev ? cache.get(cacheKeyOf(prev)) : undefined;
    if (prev && prevMeasured) {
      const item = windowItemOf(prev, prevMeasured);
      estimatedHeightSig.set(item.height);
      current = [item, ...current];
      prependedHeight = item.height;
      changed = true;
    } else {
      let last = current[current.length - 1];
      let next = neighborRef(last, 1);
      let nextMeasured = next ? cache.get(cacheKeyOf(next)) : undefined;
      while (next && nextMeasured) {
        const item = windowItemOf(next, nextMeasured);
        estimatedHeightSig.set(item.height);
        current = [...current, item];
        last = item;
        changed = true;
        next = neighborRef(last, 1);
        nextMeasured = next ? cache.get(cacheKeyOf(next)) : undefined;
      }
    }

    if (!changed) return;
    if (prependedHeight > 0) {
      if (scrollOffset <= 0.5 && !pendingScroll) {
        // At the very start of the content List does not compensate inserted
        // rows; move the offset ourselves.
        const desired = Math.max(0, scrollOffset + prependedHeight);
        pendingOffset = { offset: desired, generation };
        scrollOffset = desired;
      } else {
        // Away from the start maintainVisibleContentPosition advances the
        // native offset by the prepended height to keep the visible text in
        // place; mirror that here so culling uses the same coordinates.
        scrollOffset += prependedHeight;
      }
    }
    windowSig.set(current);
    updateVisibleKeys(current, scrollOffset);
    trackScrollPlace(current, scrollOffset);
    const headed = current[0];
    const trailing = current[current.length - 1];
    const prior = neighborRef(headed, -1);
    const following = neighborRef(trailing, 1);
    const hasCachedNeighbor =
      (!!prior && cache.has(cacheKeyOf(prior))) ||
      (!!following && cache.has(cacheKeyOf(following)));
    if (hasCachedNeighbor) {
      setTimeout(() => {
        if (!disposed) integrateCachedNeighbors();
      }, 0);
    }
  }

  function tryBeginPlacement() {
    if (!placing || disposed || contentWidth() <= 0) return;
    if (!placing.resolved) {
      const resolved = resolvePlace(placing.raw);
      if (!resolved) return;
      placing.resolved = resolved;
    }
    const ref = placing.resolved.ref;
    const cached = cache.get(cacheKeyOf(ref));
    if (cached) {
      finishPlacement(placing, cached);
      return;
    }
    requestMeasure(ref);
  }

  function place(raw: ReaderPlace, showOverlay: boolean) {
    lastPlace = copyPlace(raw);
    props.source.ensure(lastPlace.chapter);
    generation += 1;
    activeJobs.clear();
    windowSig.set([]);
    visibleKeysSig.set(new Set());
    pendingScroll = null;
    pendingOffset = null;
    prevIntent = null;
    nextIntent = null;
    placing = { raw: copyPlace(raw), showOverlay };
    if (showOverlay) jumping.set(true);
    tryBeginPlacement();
  }

  function resetLayout() {
    if (!started) return;
    place(lastPlace, false);
  }

  async function measure() {
    const ref = listRef;
    if (!ref || disposed || placing || pendingScroll) return;
    const seqGen = generation;
    const token = ++measureToken;
    let position: { index: number; offset: number } | null = null;
    try {
      position = await ref.measureScrollPosition();
    } catch {
      return;
    }
    if (!position || disposed || token !== measureToken || placing || seqGen !== generation) return;
    const items = windowSig();
    let index = position.index;
    let offset = position.offset;
    if (!items[index]) return;
    let prefix = 0;
    for (let at = 0; at < index && at < items.length; at += 1) {
      prefix += items[at].height;
    }
    // A row ending exactly at the viewport's start is still reported as the
    // first row by the list; normalize to the row actually visible at the top.
    while (index + 1 < items.length && offset >= items[index].height - 0.5) {
      prefix += items[index].height;
      offset = Math.max(0, offset - items[index].height);
      index += 1;
    }
    const item = items[index];
    const absolute = Math.max(0, prefix + offset);
    if (Math.abs(absolute - scrollOffset) > 0.5) scrollOffset = absolute;
    updateVisibleKeys(items, scrollOffset);
    trackScrollPlace(items, scrollOffset);
    const layout = item.layout;
    let local = 0;
    if (layout) {
      const inner = Math.max(1, layout.height);
      const y = clamp(offset - ROW_PADDING_TOP, 0, inner);
      local = clamp(y / inner, 0, 1);
    }
    const fraction = fractionOf(item, local);
    lastPlace = placeOf(item.chapter, fraction, props.chapters.length);
    props.onPosition({ chapter: item.chapter, fraction });

    const topRef = refOf(item.chapter, item.segment) ?? item;
    prefetchFrom(topRef, PREFETCH_PREV, 0);

    let consumed = Math.max(0, viewportHeight);
    let bottomIndex = index;
    if (offset >= 0) consumed -= Math.max(0, item.height - offset);
    else consumed += -offset;
    while (consumed > 0 && bottomIndex + 1 < items.length) {
      bottomIndex += 1;
      consumed -= items[bottomIndex].height;
    }
    const bottom = items[bottomIndex];
    if (bottom) {
      const bottomRef = refOf(bottom.chapter, bottom.segment) ?? bottom;
      prefetchFrom(bottomRef, 0, PREFETCH_NEXT);
    }
  }

  function scheduleMeasure(delay: number) {
    if (measureTimer !== undefined) clearTimeout(measureTimer);
    measureTimer = setTimeout(() => {
      measureTimer = undefined;
      void measure();
    }, delay);
  }

  function scheduleScrollMeasure() {
    if (measureTimer !== undefined) return;
    scheduleMeasure(MEASURE_DELAY);
  }

  // Apply a placement once the List has the target row, or compensate a
  // prepend so the visible content does not move.
  effect(() => {
    const items = windowSig();
    if (items.length === 0) return;
    if (pendingScroll && pendingScroll.generation === generation) {
      const target = pendingScroll;
      const index = items.findIndex((item) => item.key === target.key);
      if (index < 0) return;
      pendingScroll = null;
      pendingOffset = null;
      untracked(() => {
        let prefix = 0;
        for (let i = 0; i < index; i += 1) prefix += items[i].height;
        scrollOffset = Math.max(0, prefix - target.offset);
        listRef?.scrollToIndex({ index, viewOffset: target.offset, animated: false });
        if (target.fromJump) jumping.set(false);
        const row = items[index];
        const rowRef = refOf(row.chapter, row.segment);
        if (rowRef) prefetchFrom(rowRef, 0, PREFETCH_NEXT);
        scheduleMeasure(40);
      });
      return;
    }
    if (pendingOffset && pendingOffset.generation === generation) {
      const target = pendingOffset;
      pendingOffset = null;
      untracked(() => {
        listRef?.scrollToOffset({ offset: target.offset, animated: false });
        scheduleMeasure(40);
      });
    }
  });

  effect(() => {
    const request = props.jump();
    if (request.seq === lastSeq || disposed) return;
    lastSeq = request.seq;
    const raw = placeFromJump(request, props.chapters.length);
    untracked(() => {
      lastPlace = copyPlace(raw);
      if (started) place(raw, true);
    });
  });

  effect(() => {
    const settings = props.settings();
    const metrics = flowSettingsSignature(settings);
    if (metrics === lastMetrics || disposed) return;
    lastMetrics = metrics;
    untracked(resetLayout);
  });

  effect(() => {
    const revision = fontRevision();
    if (revision === lastFontRevision || disposed) return;
    lastFontRevision = revision;
    untracked(resetLayout);
  });

  effect(() => {
    const annotations = props.annotations();
    if (annotations === lastAnnotations || disposed) return;
    lastAnnotations = annotations;
    untracked(resetLayout);
  });

  effect(() => {
    props.source.revision();
    if (disposed) return;
    untracked(() => {
      if (placing) tryBeginPlacement();
      else if (started && windowSig().length > 0) retryPrefetch();
    });
  });

  cleanup(() => {
    disposed = true;
    measureToken += 1;
    if (measureTimer !== undefined) clearTimeout(measureTimer);
  });

  return (
    <View class="flex-1">
      <List
        keyboardDismissMode="interactive"
        ref={(node) => {
          listRef = node;
        }}
        class="flex-1"
        testID="reader-scroll"
        each={windowSig()}
        keyExtractor={(item) => item.key}
        contentInset={{ top: safeArea().top, bottom: safeArea().bottom }}
        estimatedItemSize={estimatedHeightSig()}
        maintainVisibleContentPosition={{ animated: false }}
        onLayout={(event) => {
          const size = event.bounds.size;
          const widthChanged = lastWidth > 0 && Math.abs(size.width - lastWidth) > 0.5;
          lastWidth = size.width;
          viewportHeight = size.height;
          listWidth.set(size.width);
          if (widthChanged) {
            activeJobs.clear();
            resetLayout();
          } else if (!started && contentWidth() >= 40) {
            started = true;
            place(lastPlace, false);
          }
        }}
        onScroll={(event: ScrollEvent) => {
          const y = event.offset.y;
          const moved = Math.abs(y - scrollOffset) > 0.5;
          scrollOffset = y;
          const items = windowSig();
          updateVisibleKeys(items, y);
          trackScrollPlace(items, y);
          prefetchNearEdges(items, y);
          if (moved) scheduleScrollMeasure();
        }}
        onScrollEnd={() => {
          scheduleMeasure(0);
        }}
      >
        {(item) => (
          <SegmentRow
            item={item()}
            visibleKeys={visibleKeysSig}
            settings={props.settings}
            palette={props.palette}
            source={props.source}
            chapters={props.chapters}
            onImage={props.onImage}
            onSelection={props.onSelection}
            onHighlight={props.onHighlight}
            onNote={props.onNote}
            onLink={(chapter, url) => props.onLink(chapter, url)}
            onLinkLongPress={(chapter, url) => props.onLinkLongPress(chapter, url)}
          />
        )}
      </List>

      {jumping() || (started && windowSig().length === 0) ? (
        <View
          testID="reader-layouting"
          style={{
            position: "absolute",
            top: safeArea().top + 16,
            left: 0,
            right: 0,
            alignItems: "center",
            pointerEvents: "none",
          }}
        >
          <View
            style={{
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 16,
              backgroundColor: props.palette().card,
              borderWidth: 1,
              borderColor: props.palette().border,
            }}
          >
            <Text
              allowFontScaling={false}
              style={{
                fontSize: 13,
                lineHeight: 18,
                color: props.palette().muted,
              }}
            >
              正在排版…
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function SegmentRow(props: {
  item: WindowItem;
  visibleKeys: Accessor<Set<string>>;
  settings: Accessor<ReaderSettings>;
  palette: Accessor<Palette>;
  source: ChapterSource;
  chapters: ChapterInfo[];
  onImage: (image: { src: string; alt?: string }) => void;
  onSelection: (selection: SelectionInfo) => void;
  onHighlight: (chapter: number) => void;
  onNote: (chapter: number) => void;
  onLink: (chapter: number, url: string) => void;
  onLinkLongPress: (chapter: number, url: string) => void;
}) {
  const contentHeight = Math.max(
    0,
    props.item.height - ROW_PADDING_TOP - ROW_PADDING_BOTTOM,
  );
  return (
    <View
      testID={
        props.item.segment === 0
          ? `chapter-row-${props.item.chapter}`
          : `chapter-row-${props.item.chapter}-${props.item.segment}`
      }
      style={{
        paddingHorizontal: clamp(props.settings().pageMargin, 8, 48),
        paddingTop: ROW_PADDING_TOP,
        paddingBottom: ROW_PADDING_BOTTOM,
      }}
    >
      <If
        when={props.visibleKeys().has(props.item.key)}
        else={<View style={{ height: contentHeight }} />}
      >
        {props.item.layout ? (
          <View
            testID={
              props.item.segment === 0
                ? `chapter-select-${props.item.chapter}`
                : `chapter-select-${props.item.chapter}-${props.item.segment}`
            }
            selectable
            selectionMenu={[
              { label: "高亮", onSelect: () => props.onHighlight(props.item.chapter) },
              { label: "笔记", onSelect: () => props.onNote(props.item.chapter) },
            ]}
            onSelectionChange={(event) =>
              props.onSelection({
                chapter: props.item.chapter,
                text: event.text,
                start: event.start ?? null,
              })
            }
          >
            <FlowScrollView
              layout={props.item.layout}
              palette={props.palette()}
              handlers={{
                onLink: (url) => props.onLink(props.item.chapter, url),
                onLinkLongPress: (url) =>
                  props.onLinkLongPress(props.item.chapter, url),
                onImage: props.onImage,
              }}
            />
          </View>
        ) : (
          <View
            testID={`chapter-error-${props.item.chapter}-${props.item.segment}`}
            style={{
              height: Math.max(160, PLACEHOLDER_HEIGHT - ROW_PADDING_TOP - ROW_PADDING_BOTTOM),
              justifyContent: "center",
            }}
          >
            <Text
              style={{
                fontSize: props.settings().fontSize,
                lineHeight: Math.max(12, Math.round(props.settings().fontSize * props.settings().lineHeight)),
                color: props.palette().muted,
              }}
            >
              {props.item.error}
            </Text>
          </View>
        )}
      </If>
    </View>
  );
}
