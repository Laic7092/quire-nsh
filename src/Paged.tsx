// Paged reading: the chapter's shared flow layout is cut into pages by our
// own break rules and drawn as native `<Text>` page fragments. The page list
// around the current chapter also holds its neighbours' pages, so a swipe or
// a tap at a chapter edge turns the page without rebuilding or waiting.

import {
  cleanup,
  computed,
  createAnimatedValue,
  Easing,
  effect,
  platform,
  safeArea,
  signal,
  Text,
  untracked,
  View,
  windowSize,
  type Accessor,
  type PanEvent,
  type ViewStyle,
} from "nsh";
import {
  contentFingerprint,
  fallbackChapterDocument,
  layoutChapterFlow,
} from "./chapterFlow";
import {
  paginateFlow,
  pageIndexAtY,
  yOfAnchor,
  yOfBlockOffset,
  type FlowLayout,
  type ImageSize,
  type PagePlan,
} from "./flowlayout";
import { FlowLayer } from "./FlowRender";
import {
  LayoutCache,
  flowCacheKey,
  flowSettingsSignature,
} from "./flowSession";
import { fontRevision } from "./fonts";
import {
  chapterHtml,
  clamp,
  lineHeightOf,
  placeFromJump,
  placeOf,
  type ChapterSource,
  type JumpRequest,
  type PagedApi,
  type PositionReport,
  type ReaderPlace,
  type SearchTarget,
} from "./reading";
import {
  locateFraction,
  prepareChapterWhole,
  type PreparedSegments,
} from "./segments";
import {
  type BookAnnotation,
  type SelectionInfo,
} from "./annotations";
import type { Palette } from "./theme";
import type { BookFormat, ChapterInfo, ReaderSettings } from "./types";

export interface PagedProps {
  /** The book's title, printed in each page's head. */
  title: string;
  chapters: ChapterInfo[];
  source: ChapterSource;
  format: BookFormat;
  /** Where to open: read once, when the view is made. */
  start: Accessor<{ chapter: number; fraction: number }>;
  jump: Accessor<JumpRequest>;
  settings: Accessor<ReaderSettings>;
  palette: Accessor<Palette>;
  annotations: Accessor<BookAnnotation[]>;
  annotationRevision: Accessor<number>;
  onPosition: (position: PositionReport) => void;
  onLink: (chapter: number, url: string) => void;
  onLinkLongPress: (chapter: number, url: string) => void;
  onImage: (image: { src: string; alt?: string }) => void;
  onSelection: (selection: SelectionInfo) => void;
  onHighlight: (chapter: number) => void;
  onNote: (chapter: number) => void;
  /** A swipe or a scroll turned the page: hide the chrome. */
  onTurn: () => void;
  register: (api: PagedApi | null) => void;
}

/** Room around the page's text, inside one screen-wide page. */
const PAGE_INSET = 10;
/** Height of the page's head (book title) and tail (chapter, page, percent). */
const HEADER_HEIGHT = 44;
const FOOTER_HEIGHT = 50;
/** Pages from the chapters around the current one stay in the list. */
const KEEP_BEHIND = 6;
/** Laid-out segments kept in the LRU cache (one chapter can hold many). */
const SEGMENT_CACHE_SIZE = 96;
/** Parsed segment plans kept per chapter; plans survive layout resets. */
const PLAN_CACHE_SIZE = 12;
/** Background prefetch window around the active segment, in segments. */
const PREFETCH_AHEAD = 4;
const PREFETCH_BEHIND = 2;
/** Large TXT chapters split on demand instead of scanning the whole chapter. */

interface PlanEntry {
  raw: string;
  contentKey: string;
  plan: PreparedSegments;
}

interface SegmentLayout {
  key: string;
  segment: number;
  layout: FlowLayout;
  pages: PagePlan[];
  /** Stable page ids assigned when the segment is first laid out. */
  ids: number[];
}

interface ChapterLayout {
  chapter: number;
  contentKey: string;
  plan: PreparedSegments;
  segmentCount: number;
  segments: Map<number, SegmentLayout>;
  complete: boolean;
}

interface PageEntry {
  id: number;
  chapter: number;
  layout: SegmentLayout;
  segmentIndex: number;
  pageIndex: number;
  page: PagePlan;
  /** 1-based page number and total across the chapter's loaded segments. */
  pageNumber: number;
  pageTotal: number;
}

interface SegmentRef {
  chapter: number;
  segment: number;
}

/** The contiguous loaded segment range containing `anchor`, if any. */
function runAround(
  layout: ChapterLayout,
  anchor: number,
): [number, number] | null {
  if (!layout.segments.has(anchor)) return null;
  let lo = anchor;
  while (lo > 0 && layout.segments.has(lo - 1)) lo -= 1;
  let hi = anchor;
  while (hi < layout.segmentCount - 1 && layout.segments.has(hi + 1)) hi += 1;
  return [lo, hi];
}

/** The contiguous loaded run ending at the chapter's last segment. */
function runEndingAtLast(layout: ChapterLayout): [number, number] | null {
  const last = layout.segmentCount - 1;
  if (!layout.segments.has(last)) return null;
  let lo = last;
  while (lo > 0 && layout.segments.has(lo - 1)) lo -= 1;
  return [lo, last];
}

/** The contiguous loaded run starting at the chapter's first segment. */
function runStartingAtZero(layout: ChapterLayout): [number, number] | null {
  if (!layout.segments.has(0)) return null;
  let hi = 0;
  while (hi < layout.segmentCount - 1 && layout.segments.has(hi + 1)) hi += 1;
  return [0, hi];
}

export function PagedReader(props: PagedProps) {
  const start = props.start();
  const startChapter = clamp(
    Math.round(start.chapter),
    0,
    Math.max(0, props.chapters.length - 1),
  );
  const chapter = signal(startChapter);
  const areaWidth = signal(0);
  const areaHeight = signal(0);
  const entryIndex = signal(0);
  const entries = signal<PageEntry[]>([]);
  const building = signal(true);
  // True while a swipe or a page-turn animation is in flight: neighbouring
  // pages need their own head and tail while both are on screen.
  const turning = signal(false);
  // The continuous page position on the UI thread, as minus the horizontal
  // offset (`-pageIndex * width` at rest). The pager's native pan writes it
  // directly and each page's transform/opacity follows it without JS per
  // frame. Dragging left decreases it towards the next page; dragging right
  // increases it towards the previous one.
  const position = createAnimatedValue(0);
  // Keep a small window of pages mounted around the current one: the
  // visible page and its immediate neighbours (plus one extra on each side
  // for text measuring), so pages far away never become views.
  const pageWindow = computed(() => {
    const list = entries();
    if (list.length === 0) {
      return { lo: 0, hi: 0, items: [] as { entry: PageEntry; index: number }[] };
    }
    const center = clamp(entryIndex(), 0, list.length - 1);
    const lo = Math.max(0, center - 2);
    const hi = Math.min(list.length, center + 3);
    const items: { entry: PageEntry; index: number }[] = [];
    for (let index = lo; index < hi; index += 1) {
      items.push({ entry: list[index], index });
    }
    return { lo, hi, items };
  });

  const sideMargin = computed(() => clamp(props.settings().pageMargin, 8, 48));
  const textWidth = computed(() => Math.max(1, areaWidth() - sideMargin() * 2));
  const pageHeight = computed(() => Math.max(1, areaHeight()));
  const headerHeight = computed(() => safeArea().top + HEADER_HEIGHT);
  const footerHeight = computed(() => safeArea().bottom + FOOTER_HEIGHT);
  const textTop = computed(() => headerHeight() + PAGE_INSET);
  const bodyLine = computed(() => lineHeightOf(props.settings()));
  // The page's type area is a whole number of body lines: the bottom line
  // never lands in the line grid's remainder.
  const textHeight = computed(() => {
    const available = Math.max(
      1,
      pageHeight() - headerHeight() - footerHeight() - PAGE_INSET * 2,
    );
    const line = bodyLine();
    const rows = Math.floor(available / line);
    return rows > 0 ? rows * line : available;
  });
  // Round the full-bleed page to the device's screen corners on phones and
  // tablets, so the stacked sheets do not look like sharp rectangles sliding
  // inside a rounded display.
  const screenRadius = computed(() => {
    const os = platform.os;
    if (os !== "ios" && os !== "android") return 0;
    const size = windowSize();
    const safe = safeArea();
    const phone = Math.min(size.width, size.height) <= 520;
    if (os === "ios") {
      // Only devices with a notch / home indicator have rounded screens;
      // older flat-edged phones and iPads keep their own corner shape.
      if (phone) return safe.top >= 44 || safe.bottom >= 34 ? 44 : 0;
      return safe.top > 0 ? 18 : 0;
    }
    return phone && safe.top > 20 ? 28 : 0;
  });

  let lastSeq = props.jump().seq;
  let disposed = false;
  let generation = 0;
  let nextPageId = 1;
  const cache = new LayoutCache<SegmentLayout>(SEGMENT_CACHE_SIZE);
  const chapterPlans = new Map<number, PlanEntry>();
  const imageSizes = new Map<string, ImageSize>();
  const activeLayouts = new Map<number, ChapterLayout>();
  const pendingLayouts = new Map<string, string>();
  let rangeLo = -1;
  let rangeHi = -1;
  let restore: ReaderPlace | null = placeOf(
    startChapter,
    start.fraction,
    props.chapters.length,
  );
  let activeEntryId: number | null = null;
  let animToken = 0;
  let animating = false;
  /** Page index the running animation is heading towards, if any. */
  let animTarget: number | null = null;
  let lastSentChapter = -1;
  let lastSentFraction = -1;
  let lastMetrics = "";
  let lastAnnotationRevision = props.annotationRevision();
  let interacting = false;
  let scrolling = false;
  let deferredSync = false;
  let advance: 1 | -1 | 0 = 0;
  let interactionTimer: number | undefined;
  let scrollingTimer: number | undefined;
  let prefetchTimer: number | undefined;
  let backgroundKey: string | null = null;
  let streamPrefetch = false;
  // While the finger is down (or a page-turn animation is running), both
  // pages on screen keep their own head and tail.
  let dragging = false;

  function beginTurning() {
    turning.set(true);
  }

  function stopTurning() {
    dragging = false;
    turning.set(false);
  }

  function entriesFor(
    layout: ChapterLayout,
    index: number,
    lo: number,
    hi: number,
  ): PageEntry[] {
    let total = 0;
    for (let segment = lo; segment <= hi; segment += 1) {
      total += layout.segments.get(segment)?.pages.length ?? 0;
    }
    const list: PageEntry[] = [];
    let offset = 0;
    for (let segment = lo; segment <= hi; segment += 1) {
      const loaded = layout.segments.get(segment);
      if (!loaded) continue;
      for (let pageIndex = 0; pageIndex < loaded.pages.length; pageIndex += 1) {
        list.push({
          id: loaded.ids[pageIndex] ?? nextPageId++,
          chapter: index,
          layout: loaded,
          segmentIndex: segment,
          pageIndex,
          page: loaded.pages[pageIndex],
          pageNumber: offset + pageIndex + 1,
          pageTotal: total,
        });
      }
      offset += loaded.pages.length;
    }
    return list;
  }

  function resetWindow() {
    finishTimers();
    generation += 1;
    animToken += 1;
    animating = false;
    animTarget = null;
    stopTurning();
    position.set(0);
    if (prefetchTimer !== undefined) {
      clearTimeout(prefetchTimer);
      prefetchTimer = undefined;
    }
    backgroundKey = null;
    activeLayouts.clear();
    pendingLayouts.clear();
    rangeLo = -1;
    rangeHi = -1;
    activeEntryId = null;
    advance = 0;
    deferredSync = false;
    entries.set([]);
    entryIndex.set(0);
    building.set(true);
  }

  function fractionOfEntry(entry: PageEntry): number {
    const layout = activeLayouts.get(entry.chapter);
    if (!layout) {
      const pages = Math.max(1, entry.layout.pages.length);
      return pages > 1 ? entry.pageIndex / (pages - 1) : 0;
    }
    const plan = layout.plan;
    const segChars = plan.segmentChars[entry.segmentIndex] ?? 0;
    const totalChars = plan.totalChars;
    const local =
      entry.layout.pages.length > 1
        ? entry.pageIndex / (entry.layout.pages.length - 1)
        : 0;
    if (totalChars <= 0) return local;
    let before = 0;
    for (let index = 0; index < entry.segmentIndex; index += 1) {
      before += plan.segmentChars[index] ?? 0;
    }
    return clamp((before + local * segChars) / totalChars, 0, 1);
  }

  function reportEntry(index: number, sendPosition = true) {
    const list = entries();
    if (list.length === 0) return;
    const entry = list[clamp(index, 0, list.length - 1)];
    if (!entry) return;
    if (entry.chapter !== chapter()) chapter.set(entry.chapter);
    if (!sendPosition) return;
    const fraction = fractionOfEntry(entry);
    if (
      entry.chapter !== lastSentChapter ||
      Math.abs(fraction - lastSentFraction) > 0.002
    ) {
      lastSentChapter = entry.chapter;
      lastSentFraction = fraction;
      props.onPosition({ chapter: entry.chapter, fraction });
    }
  }

  function findActiveSegment(layout: ChapterLayout): number | null {
    if (activeEntryId === null) return null;
    for (const [segment, loaded] of layout.segments) {
      if (loaded.ids.includes(activeEntryId)) return segment;
    }
    return null;
  }

  /** Segment containing a saved place, without needing its layouts loaded. */
  function placeInPlan(plan: PreparedSegments, place: ReaderPlace): {
    segment: number;
    localFraction: number;
  } {
    if (plan.stream) {
      if (place.anchor) {
        while (
          !plan.anchorSegments.has(place.anchor) &&
          plan.stream.hasMore() &&
          plan.stream.ensure(plan.segments.length)
        ) {
          // Generate only until the saved anchor is located.
        }
      } else if (place.fraction > 0) {
        let loaded = 0;
        for (const value of plan.segmentChars) loaded += value;
        const target = place.fraction * Math.max(1, plan.totalChars);
        while (loaded < target && plan.stream.hasMore()) {
          const before = plan.segmentChars.length;
          if (!plan.stream.ensure(before)) break;
          for (let at = before; at < plan.segmentChars.length; at += 1) {
            loaded += plan.segmentChars[at] ?? 0;
          }
        }
      }
    }
    const count = Math.max(1, plan.segments.length);
    let segment = 0;
    let localFraction = clamp(place.fraction, 0, 1);
    if (place.anchor) {
      const found = plan.anchorSegments.get(place.anchor);
      const located = locateFraction(plan, localFraction);
      if (found !== undefined) {
        segment = clamp(found, 0, count - 1);
        localFraction = located.segment === segment ? located.localFraction : 0;
      } else {
        segment = located.segment;
        localFraction = located.localFraction;
      }
    } else if (place.target?.blockId && count === 1) {
      segment = 0;
    } else {
      const located = locateFraction(plan, localFraction);
      segment = located.segment;
      localFraction = located.localFraction;
    }
    return { segment, localFraction };
  }

  function placeSegment(layout: ChapterLayout, place: ReaderPlace): {
    segment: number;
    localFraction: number;
  } {
    return placeInPlan(layout.plan, place);
  }

  function collectEntries(): PageEntry[] {
    const focusChapter = restore
      ? restore.chapter
      : untracked(() => chapter());
    const focusLayout = activeLayouts.get(focusChapter);
    if (!focusLayout) return [];
    let focusSegment = findActiveSegment(focusLayout);
    if (focusSegment === null) {
      focusSegment = restore
        ? placeSegment(focusLayout, restore).segment
        : 0;
    }
    const focusRun = runAround(focusLayout, focusSegment);
    if (!focusRun) return [];

    let loChapter = focusChapter;
    if (focusRun[0] === 0) {
      for (let index = focusChapter - 1; index >= rangeLo; index -= 1) {
        const layout = activeLayouts.get(index);
        if (!layout) break;
        if (layout.complete) {
          loChapter = index;
          continue;
        }
        if (layout.segments.has(layout.segmentCount - 1)) loChapter = index;
        break;
      }
    }
    let hiChapter = focusChapter;
    if (
      focusRun[1] === focusLayout.segmentCount - 1 &&
      !(focusLayout.plan.stream?.hasMore() ?? false)
    ) {
      for (let index = focusChapter + 1; index <= rangeHi; index += 1) {
        const layout = activeLayouts.get(index);
        if (!layout) break;
        if (layout.complete) {
          hiChapter = index;
          continue;
        }
        if (layout.segments.has(0)) hiChapter = index;
        break;
      }
    }

    const list: PageEntry[] = [];
    for (let index = loChapter; index <= hiChapter; index += 1) {
      const layout = activeLayouts.get(index);
      if (!layout) continue;
      let run: [number, number] | null;
      if (index === focusChapter) run = focusRun;
      else if (index < focusChapter) {
        run = layout.complete
          ? [0, layout.segmentCount - 1]
          : runEndingAtLast(layout);
      } else {
        run = layout.complete
          ? [0, layout.segmentCount - 1]
          : runStartingAtZero(layout);
      }
      if (!run) continue;
      list.push(...entriesFor(layout, index, run[0], run[1]));
    }
    return list;
  }

  function requestSync() {
    if (disposed) return;
    if ((interacting || scrolling) && advance === 0) {
      deferredSync = true;
      return;
    }
    syncEntries();
  }

  function flushSync() {
    if (disposed) return;
    deferredSync = false;
    syncEntries();
  }

  function commitPage(index: number) {
    const list = entries();
    if (list.length === 0) return;
    const target = clamp(index, 0, list.length - 1);
    entryIndex.set(target);
    activeEntryId = list[target]?.id ?? null;
    reportEntry(target, true);
    schedulePump();
  }

  /**
   * Ends the running page animation immediately at its target, committing
   * that page. Rapid taps use this to turn each tap into its own page turn
   * instead of queuing animations behind the finger.
   */
  function settleRunningAnimation(): number {
    if (!animating || animTarget === null) return entryIndex();
    const list = entries();
    const target = clamp(animTarget, 0, Math.max(0, list.length - 1));
    animToken += 1;
    animating = false;
    animTarget = null;
    void position.stop();
    position.set(-target * Math.max(1, areaWidth()));
    commitPage(target);
    stopTurning();
    finishTimers();
    if (deferredSync) flushSync();
    return target;
  }

  /** Place the pager at page `index`, immediately or with one page's animation. */
  function placeAt(index: number, animated: boolean, duration = 200) {
    const width = Math.max(1, areaWidth());
    const list = entries();
    if (list.length === 0) return;
    const target = clamp(index, 0, list.length - 1);
    const to = -target * width;
    animToken += 1;
    const token = animToken;
    if (!animated) {
      animating = false;
      animTarget = null;
      void position.stop();
      stopTurning();
      finishTimers();
      position.set(to);
      commitPage(target);
      if (deferredSync) flushSync();
      return;
    }
    animating = true;
    animTarget = target;
    streamPrefetch = true;
    beginTurning();
    beginScrollAnimation();
    void position.stop();
    void position.timing(to, { duration, easing: Easing.out(Easing.cubic) }).then(({ finished }) => {
      if (disposed || token !== animToken) return;
      if (!finished) return;
      animating = false;
      animTarget = null;
      commitPage(target);
      position.set(to);
      stopTurning();
      finishTimers();
      if (deferredSync) flushSync();
      trimBehind();
    });
  }

  function trimBehind() {
    const current = untracked(() => chapter());
    const keepLo = Math.max(0, current - KEEP_BEHIND);
    if (rangeLo >= 0 && rangeLo < keepLo) {
      for (let indexToDrop = rangeLo; indexToDrop < keepLo; indexToDrop += 1) {
        activeLayouts.delete(indexToDrop);
      }
      rangeLo = keepLo;
      syncEntries();
    }
  }

  function restoreLocation(
    target: ReaderPlace,
    layout: ChapterLayout,
  ): { segment: number; pageIndex: number } | null {
    const placed = placeSegment(layout, target);
    const segment = layout.segments.get(placed.segment);
    if (!segment) return null;
    const total = Math.max(1, segment.pages.length);
    let local =
      total <= 1
        ? 0
        : clamp(
            Math.round(placed.localFraction * (total - 1)),
            0,
            total - 1,
          );
    if (target.anchor) {
      const y = yOfAnchor(segment.layout, target.anchor);
      if (y !== null) local = clamp(pageIndexAtY(segment.pages, y), 0, total - 1);
    }
    if (target.target?.blockId && layout.segmentCount === 1) {
      const y = yOfBlockOffset(
        segment.layout,
        target.target.blockId,
        target.target.blockOffset,
      );
      if (y !== null) local = clamp(pageIndexAtY(segment.pages, y), 0, total - 1);
    }
    return { segment: placed.segment, pageIndex: local };
  }

  function syncEntries() {
    if (disposed) return;
    deferredSync = false;

    if (restore) {
      const layout = activeLayouts.get(restore.chapter);
      if (!layout || !layout.complete) return;
      rangeLo = restore.chapter;
      rangeHi = restore.chapter;
    } else if (rangeLo < 0) {
      const current = untracked(() => chapter());
      const layout = activeLayouts.get(current);
      if (!layout || !layout.complete) return;
      rangeLo = current;
      rangeHi = current;
    } else {
      const current = untracked(() => chapter());
      const layout = activeLayouts.get(current);
      if (layout && !layout.complete) return;
    }
    while (rangeLo > 0 && activeLayouts.has(rangeLo - 1)) rangeLo -= 1;
    while (
      rangeHi < props.chapters.length - 1 &&
      activeLayouts.has(rangeHi + 1)
    ) {
      rangeHi += 1;
    }

    const list = collectEntries();
    if (list.length === 0) return;

    if (restore) {
      const target = restore;
      const layout = activeLayouts.get(target.chapter);
      if (!layout) return;
      const located = restoreLocation(target, layout);
      if (!located) return;
      const index = list.findIndex(
        (entry) =>
          entry.chapter === target.chapter &&
          entry.segmentIndex === located.segment &&
          entry.pageIndex === located.pageIndex,
      );
      if (index < 0) return;
      entries.set(list);
      entryIndex.set(index);
      activeEntryId = list[index]?.id ?? null;
      animToken += 1;
      animating = false;
      animTarget = null;
      stopTurning();
      position.set(-index * Math.max(1, areaWidth()));
      restore = null;
      building.set(false);
      reportEntry(index, true);
      return;
    }

    const previousIndex = entryIndex();
    let targetIndex = previousIndex;
    let changed = false;
    if (activeEntryId !== null) {
      const found = list.findIndex((entry) => entry.id === activeEntryId);
      if (found >= 0) {
        targetIndex = found;
        changed = found !== previousIndex;
      } else {
        targetIndex = clamp(previousIndex, 0, list.length - 1);
        changed = true;
      }
    } else {
      targetIndex = clamp(previousIndex, 0, list.length - 1);
      changed = targetIndex !== previousIndex;
    }

    const previous = entries();
    const same =
      previous.length === list.length &&
      list.every((entry, at) => entry.id === previous[at]?.id);
    if (!same) {
      entries.set(list);
      entryIndex.set(targetIndex);
      activeEntryId = list[targetIndex]?.id ?? null;
      if (changed) {
        animToken += 1;
        animating = false;
        animTarget = null;
        stopTurning();
        position.set(-targetIndex * Math.max(1, areaWidth()));
      }
    } else if (targetIndex !== previousIndex || activeEntryId === null) {
      entryIndex.set(targetIndex);
      activeEntryId = list[targetIndex]?.id ?? null;
      if (targetIndex !== previousIndex) {
        animToken += 1;
        animating = false;
        animTarget = null;
        stopTurning();
        position.set(-targetIndex * Math.max(1, areaWidth()));
      }
    }

    if (advance !== 0 && activeEntryId !== null) {
      const at = list.findIndex((entry) => entry.id === activeEntryId);
      const target = at + advance;
      if (at >= 0 && target >= 0 && target < list.length) {
        advance = 0;
        placeAt(target, true, 200);
      }
    }
  }

  function planFor(index: number): PlanEntry | null {
    if (index < 0 || index >= props.chapters.length) return null;
    const raw = props.source.text(index);
    if (raw === undefined) {
      props.source.ensure(index);
      return null;
    }
    const existing = chapterPlans.get(index);
    if (existing && existing.raw === raw) {
      chapterPlans.delete(index);
      chapterPlans.set(index, existing);
      return existing;
    }
    const html = chapterHtml(
      props.format,
      props.chapters[index]?.title ?? "",
      raw,
    );
    const entry: PlanEntry = {
      raw,
      contentKey: contentFingerprint(raw),
      plan: prepareChapterWhole(html),
    };
    chapterPlans.set(index, entry);
    while (chapterPlans.size > PLAN_CACHE_SIZE) {
      const oldest = chapterPlans.keys().next().value;
      if (oldest === undefined) break;
      chapterPlans.delete(oldest);
    }
    return entry;
  }

  function schedulePump(gen = generation): void {
    if (disposed || gen !== generation || prefetchTimer !== undefined) return;
    prefetchTimer = setTimeout(() => {
      prefetchTimer = undefined;
      pump(gen);
    }, 0);
  }

  function mergeSegment(
    index: number,
    segment: SegmentLayout,
    entry: PlanEntry,
    gen: number,
  ): void {
    if (disposed || gen !== generation) return;
    let layout = activeLayouts.get(index);
    if (!layout || layout.contentKey !== entry.contentKey) {
      layout = {
        chapter: index,
        contentKey: entry.contentKey,
        plan: entry.plan,
        segmentCount: Math.max(1, entry.plan.segments.length),
        segments: new Map(),
        complete: false,
      };
      activeLayouts.set(index, layout);
    }
    layout.plan = entry.plan;
    layout.segmentCount = Math.max(1, entry.plan.segments.length);
    layout.segments.set(segment.segment, segment);
    layout.complete =
      !(entry.plan.stream?.hasMore() ?? false) &&
      layout.segments.size >= layout.segmentCount;
    requestSync();
  }

  function ensureSegment(
    index: number,
    segment: number,
    gen: number,
    planHint?: PlanEntry,
    background = false,
  ): void {
    if (disposed || gen !== generation) return;
    if (index < 0 || index >= props.chapters.length) return;
    const entry = planHint ?? planFor(index);
    if (!entry) return;
    if (entry.plan.stream && segment >= entry.plan.segments.length) {
      entry.plan.stream.ensure(segment);
    }
    const segmentCount = Math.max(1, entry.plan.segments.length);
    const segIndex = clamp(segment, 0, segmentCount - 1);
    const segId = `${index}:${segIndex}`;
    const width = Math.round(textWidth());
    const height = Math.round(textHeight());
    if (width < 40 || height < 40) {
      if (background && backgroundKey === segId) backgroundKey = null;
      schedulePump(gen);
      return;
    }
    const settings = props.settings();
    const annotations = props.annotations();
    const key = flowCacheKey({
      documentKey: `${index}:${segIndex}:${entry.contentKey}`,
      chapter: index,
      width,
      height,
      settings,
      annotations,
      fontRevision: fontRevision(),
    });

    const existingChapter = activeLayouts.get(index);
    const existingSegment =
      existingChapter && existingChapter.contentKey === entry.contentKey
        ? existingChapter.segments.get(segIndex)
        : undefined;
    if (existingSegment && existingSegment.key === key) {
      if (advance !== 0) requestSync();
      if (background) schedulePump(gen);
      return;
    }

    const cached = cache.get(key);
    if (cached) {
      pendingLayouts.delete(segId);
      mergeSegment(index, cached, entry, gen);
      if (background && backgroundKey === segId) backgroundKey = null;
      schedulePump(gen);
      return;
    }
    if (pendingLayouts.get(segId) === key) {
      if (background) schedulePump(gen);
      return;
    }
    pendingLayouts.set(segId, key);
    if (background) backgroundKey = segId;

    const root = entry.plan.segments[segIndex];
    if (!root) {
      pendingLayouts.delete(segId);
      if (background && backgroundKey === segId) backgroundKey = null;
      schedulePump(gen);
      return;
    }
    const palette = props.palette();
    const isCancelled = () =>
      disposed || gen !== generation || pendingLayouts.get(segId) !== key;
    const release = () => {
      if (gen === generation && pendingLayouts.get(segId) === key) {
        pendingLayouts.delete(segId);
      }
      if (gen === generation && backgroundKey === segId) backgroundKey = null;
      if (gen === generation && !disposed) schedulePump(gen);
    };
    const commit = (laidOut: FlowLayout) => {
      if (isCancelled()) {
        release();
        return;
      }
      pendingLayouts.delete(segId);
      if (backgroundKey === segId) backgroundKey = null;
      const pages = paginateFlow(laidOut, height);
      const segmentLayout: SegmentLayout = {
        key,
        segment: segIndex,
        layout: laidOut,
        pages,
        ids: pages.map(() => nextPageId++),
      };
      cache.set(key, segmentLayout);
      mergeSegment(index, segmentLayout, entry, gen);
      schedulePump(gen);
    };
    const options = {
      chapter: index,
      width,
      height,
      settings,
      palette,
      annotations,
      imageSizes,
    };
    void (async () => {
      try {
        const laidOut = await layoutChapterFlow(
          {
            document: { root, sheets: entry.plan.sheets },
            ...options,
          },
          isCancelled,
        );
        if (laidOut) commit(laidOut);
        else release();
      } catch {
        if (isCancelled()) {
          release();
          return;
        }
        try {
          const fallback = await layoutChapterFlow(
            {
              document: fallbackChapterDocument("此章节无法显示"),
              ...options,
            },
            isCancelled,
          );
          if (fallback) commit(fallback);
          else release();
        } catch {
          release();
        }
      }
    })();
  }

  /**
   * Paged mode numbers every page of a chapter from the chapter's first page,
   * so all of its segments must be laid out before the footer can show a
   * stable "n / m". Materialize lazy TXT segments up front and queue each
   * segment's compact page plan; hydration still waits until a page is
   * actually rendered.
   */
  function ensureFullChapter(
    index: number,
    gen: number,
    entry: PlanEntry,
    preferred = 0,
  ): void {
    const existing = activeLayouts.get(index);
    if (existing && existing.complete && existing.contentKey === entry.contentKey) {
      return;
    }
    if (entry.plan.stream) {
      let guard = 0;
      while (entry.plan.stream.hasMore() && guard < 10000) {
        const before = entry.plan.segments.length;
        if (!entry.plan.stream.ensure(before)) break;
        if (entry.plan.segments.length === before) break;
        guard += 1;
      }
    }
    const count = Math.max(1, entry.plan.segments.length);
    const first = clamp(preferred, 0, count - 1);
    ensureSegment(index, first, gen, entry);
    for (let segment = 0; segment < count; segment += 1) {
      if (segment !== first) ensureSegment(index, segment, gen, entry);
    }
  }

  function ensureAround(gen = generation): void {
    if (disposed || gen !== generation) return;
    const current = untracked(() => chapter());
    const currentEntry = planFor(current);
    if (currentEntry) {
      const existing = activeLayouts.get(current);
      let preferred = 0;
      if (restore && restore.chapter === current) {
        const plan = existing ? existing.plan : currentEntry.plan;
        preferred = placeInPlan(plan, restore).segment;
      } else if (existing) {
        preferred = findActiveSegment(existing) ?? 0;
      }
      ensureFullChapter(current, gen, currentEntry, preferred);
    }
    const next = current + 1;
    if (next < props.chapters.length) {
      const entry = planFor(next);
      if (entry) ensureFullChapter(next, gen, entry);
    }
    const previous = current - 1;
    if (previous >= 0) {
      const entry = planFor(previous);
      if (entry) {
        const last = Math.max(0, entry.plan.segments.length - 1);
        ensureFullChapter(previous, gen, entry, last);
      }
    }
    if (current + 2 < props.chapters.length) props.source.ensure(current + 2);
    schedulePump(gen);
  }

  function nextMissingSegment(): SegmentRef | null {
    const current = untracked(() => chapter());
    const layout = activeLayouts.get(current);
    if (layout) {
      let focus = findActiveSegment(layout);
      if (focus === null && restore && restore.chapter === current) {
        focus = placeSegment(layout, restore).segment;
      }
      if (focus === null) focus = 0;
      let count = Math.max(1, layout.segmentCount);
      // A lazily split chapter stays small at first open; once the reader
      // moves, grow its background window a segment at a time.
      if (streamPrefetch && layout.plan.stream) {
        while (count <= focus + PREFETCH_AHEAD && layout.plan.stream.hasMore()) {
          if (!layout.plan.stream.ensure(count)) break;
          const grown = Math.max(1, layout.plan.segments.length);
          if (grown <= count) break;
          count = grown;
        }
      }
      // Keep a bounded buffer around the active segment instead of laying
      // out a whole huge chapter up front. Normal chapters fit entirely in
      // the window; long ones extend as the reader moves.
      for (let distance = 1; distance <= PREFETCH_AHEAD; distance += 1) {
        const forward = focus + distance;
        if (
          forward < count &&
          !layout.segments.has(forward) &&
          !pendingLayouts.has(`${current}:${forward}`)
        ) {
          return { chapter: current, segment: forward };
        }
      }
      for (let distance = 1; distance <= PREFETCH_BEHIND; distance += 1) {
        const backward = focus - distance;
        if (
          backward >= 0 &&
          !layout.segments.has(backward) &&
          !pendingLayouts.has(`${current}:${backward}`)
        ) {
          return { chapter: current, segment: backward };
        }
      }
    }
    // Only the immediate edge segment of each neighbouring chapter is kept
    // warm so crossing a chapter edge stays immediate.
    const next = current + 1;
    if (next < props.chapters.length) {
      const entry = planFor(next);
      if (entry) {
        const nextLayout = activeLayouts.get(next);
        if (
          (!nextLayout || !nextLayout.segments.has(0)) &&
          !pendingLayouts.has(`${next}:0`)
        ) {
          return { chapter: next, segment: 0 };
        }
      }
    }
    const previous = current - 1;
    if (previous >= 0) {
      const entry = planFor(previous);
      if (entry) {
        const prevLayout = activeLayouts.get(previous);
        const last = Math.max(0, entry.plan.segments.length - 1);
        if (
          (!prevLayout || !prevLayout.segments.has(last)) &&
          !pendingLayouts.has(`${previous}:${last}`)
        ) {
          return { chapter: previous, segment: last };
        }
      }
    }
    return null;
  }

  function pump(gen = generation): void {
    if (disposed || gen !== generation) return;
    if (backgroundKey !== null) return;
    const next = nextMissingSegment();
    if (!next) return;
    ensureSegment(next.chapter, next.segment, gen, undefined, true);
  }

  // Viewport or type settings changed: every layout is stale. Keep the
  // current chapter and spot, then paginate again around it.
  effect(() => {
    const settings = props.settings();
    const width = Math.round(textWidth());
    const height = Math.round(textHeight());
    if (width < 40 || height < 40) return;
    const metrics = `${width}|${height}|${flowSettingsSignature(settings)}`;
    if (metrics === lastMetrics) return;
    lastMetrics = metrics;
    untracked(() => {
      const oldEntries = entries();
      const old = oldEntries[entryIndex()];
      if (old) {
        restore = {
          chapter: old.chapter,
          fraction: fractionOfEntry(old),
        };
      } else if (!restore) {
        restore = {
          chapter: chapter(),
          fraction: lastSentFraction >= 0 ? lastSentFraction : 0,
        };
      }
      resetWindow();
      ensureAround();
    });
  });

  // Highlights or notes changed: decorate and paginate again around the
  // current page without moving the reader.
  effect(() => {
    const revision = props.annotationRevision();
    if (revision === lastAnnotationRevision) return;
    lastAnnotationRevision = revision;
    untracked(() => {
      const old = entries()[entryIndex()];
      if (old) {
        restore = {
          chapter: old.chapter,
          fraction: fractionOfEntry(old),
        };
      }
      resetWindow();
      ensureAround();
    });
  });

  // A chapter's text arrived (now or while loading): lay out whatever the
  // current chapter and its neighbours still need.
  effect(() => {
    props.source.revision();
    untracked(() => {
      if (Math.round(textWidth()) < 40 || Math.round(textHeight()) < 40) return;
      ensureAround();
    });
  });

  // The reader crossed into another chapter: preload its neighbours too.
  effect(() => {
    const current = chapter();
    if (current < 0) return;
    untracked(() => {
      if (Math.round(textWidth()) < 40 || Math.round(textHeight()) < 40) return;
      ensureAround();
    });
  });

  // A position asked for from outside (a TOC pick, a chapter edge).
  effect(() => {
    const request = props.jump();
    if (request.seq === lastSeq || disposed) return;
    lastSeq = request.seq;
    untracked(() => {
      const target = placeFromJump(request, props.chapters.length);
      chapter.set(target.chapter);
      restore = target;
      lastSentChapter = -1;
      lastSentFraction = -1;
      resetWindow();
      ensureAround();
    });
  });

  function finishTimers() {
    interacting = false;
    scrolling = false;
    if (interactionTimer !== undefined) {
      clearTimeout(interactionTimer);
      interactionTimer = undefined;
    }
    if (scrollingTimer !== undefined) {
      clearTimeout(scrollingTimer);
      scrollingTimer = undefined;
    }
  }

  function beginInteraction() {
    interacting = true;
    if (interactionTimer !== undefined) clearTimeout(interactionTimer);
    interactionTimer = setTimeout(() => {
      interactionTimer = undefined;
      interacting = false;
      if (deferredSync) flushSync();
    }, 600);
  }

  function beginScrollAnimation() {
    scrolling = true;
    if (scrollingTimer !== undefined) clearTimeout(scrollingTimer);
    scrollingTimer = setTimeout(() => {
      scrollingTimer = undefined;
      scrolling = false;
      if (deferredSync) flushSync();
    }, 400);
  }

  function pageStyle(index: number): ViewStyle {
    const width = Math.max(1, areaWidth());
    const active = entryIndex();
    const animation = props.settings().pageAnimation;
    const radius = screenRadius();
    const neighbor = index === active + 1 || index === active - 1;
    // `offset` is 0 at rest for the page `index`; positive when the pager is
    // before it, negative once the pager has passed it.
    const offset = position.add(index * width);
    const dark = props.palette().background === "#131316";
    const base: ViewStyle = {
      position: "absolute",
      left: 0,
      top: 0,
      width,
      height: pageHeight(),
      overflow: "hidden",
      backgroundColor: props.palette().background,
      borderRadius: radius,
      borderCurve: "continuous",
      pointerEvents: index === active ? "auto" : "none",
    };
    if (index === active) {
      if (animation === "fade") {
        return {
          ...base,
          zIndex: 200,
          opacity: 1,
          transform: [{ translateX: 0 }],
        };
      }
      return {
        ...base,
        zIndex: 300,
        opacity: 1,
        transform: [{ translateX: offset }],
        boxShadow: turning()
          ? [
              {
                x: 0,
                y: 0,
                blur: 0,
                spread: 1,
                color: dark ? "rgba(255, 255, 255, 0.14)" : "rgba(0, 0, 0, 0.10)",
              },
              {
                x: 0,
                y: 0,
                blur: 28,
                color: dark ? "rgba(0, 0, 0, 0.55)" : "rgba(0, 0, 0, 0.28)",
              },
            ]
          : undefined,
      };
    }
    if (!neighbor) {
      return {
        ...base,
        zIndex: 100,
        opacity: 0,
        transform: [{ translateX: animation === "fade" ? 0 : offset }],
      };
    }
    // The next page fades in as the current page slides away to reveal it;
    // the previous page does the same when dragging back. In the slide
    // animation the neighbours also drift a small fraction of the way with the
    // moving page, like Apple Books; in fade they stay put.
    let progress;
    if (index === active + 1) {
      // `offset` runs width -> 0 as the current page turns forward.
      progress = offset
        .div(width)
        .interpolate({
          inputRange: [0, 1],
          outputRange: [1, 0],
          extrapolate: "clamp",
        });
    } else {
      // `offset` runs -width -> 0 as the current page turns back.
      progress = offset
        .div(width)
        .add(1)
        .interpolate({
          inputRange: [0, 1],
          outputRange: [0, 1],
          extrapolate: "clamp",
        });
    }
    return {
      ...base,
      zIndex: animation === "fade" ? 300 : 200,
      opacity: progress,
      transform: [{ translateX: animation === "fade" ? 0 : offset.mul(0.12) }],
    };
  }

  function pagePercent(entry: PageEntry): number {
    const chapters = Math.max(1, props.chapters.length);
    const value = ((entry.chapter + fractionOfEntry(entry)) / chapters) * 100;
    return Math.min(100, Math.max(0, Math.round(value)));
  }

  function hasForward(entry: PageEntry): boolean {
    const layout = activeLayouts.get(entry.chapter);
    if (layout) {
      if (entry.segmentIndex < layout.segmentCount - 1) return true;
      if (layout.plan.stream?.hasMore()) return true;
    }
    return entry.chapter < props.chapters.length - 1;
  }

  function hasBackward(entry: PageEntry): boolean {
    if (entry.segmentIndex > 0) return true;
    return entry.chapter > 0;
  }

  /** Starts loading the page just beyond the current list boundary. */
  function requestBeyond(entry: PageEntry, direction: 1 | -1): void {
    const gen = generation;
    if (direction > 0) {
      const layout = activeLayouts.get(entry.chapter);
      if (layout) {
        if (entry.segmentIndex + 1 < layout.segmentCount) {
          ensureSegment(entry.chapter, entry.segmentIndex + 1, gen);
          return;
        }
        if (
          layout.plan.stream &&
          layout.plan.stream.ensure(entry.segmentIndex + 1)
        ) {
          ensureSegment(entry.chapter, entry.segmentIndex + 1, gen);
          return;
        }
      }
      const next = entry.chapter + 1;
      if (next < props.chapters.length) {
        const plan = planFor(next);
        if (plan) ensureSegment(next, 0, gen, plan);
        else props.source.ensure(next);
      }
      return;
    }
    const layout = activeLayouts.get(entry.chapter);
    if (layout && entry.segmentIndex > 0) {
      ensureSegment(entry.chapter, entry.segmentIndex - 1, gen);
      return;
    }
    const previous = entry.chapter - 1;
    if (previous >= 0) {
      const plan = planFor(previous);
      if (plan) {
        const last = Math.max(0, plan.plan.segments.length - 1);
        ensureSegment(previous, last, gen, plan);
      } else {
        props.source.ensure(previous);
      }
    }
  }

  /** Handles a swipe or tap past the currently loaded page list.
      Returns true when syncEntries already turned to the newly loaded page. */
  function beginAdvance(entry: PageEntry, direction: 1 | -1): boolean {
    advance = direction;
    requestBeyond(entry, direction);
    if ((advance as number) === 0) return true;
    flushSync();
    return (advance as number) === 0;
  }

  /** At rest only the current page shows its furniture; while turning, the
      pages on either side of it do too so both sides of a slide have it. */
  function furnitureVisible(index: number): boolean {
    return turning() ? Math.abs(index - entryIndex()) <= 1 : index === entryIndex();
  }

  function onPanStart() {
    dragging = true;
    animToken += 1;
    animating = false;
    animTarget = null;
    void position.stop();
    beginInteraction();
    beginTurning();
    props.onTurn();
  }

  function onPanEnd(event: PanEvent) {
    dragging = false;
    const width = Math.max(1, areaWidth());
    const list = entries();
    if (list.length === 0) {
      stopTurning();
      return;
    }
    const active = clamp(entryIndex(), 0, list.length - 1);
    const atRest = -active * width;
    const pos = event.value?.x ?? atRest;
    const delta = pos - atRest;
    const velocity = event.velocity?.x ?? 0;
    const threshold = Math.max(36, width * 0.2);
    let direction = 0;
    if (!event.cancelled) {
      if (delta <= -threshold || (velocity < -350 && delta < -8)) direction = 1;
      else if (delta >= threshold || (velocity > 350 && delta > 8)) direction = -1;
    }
    let target = active + direction;
    if (target < 0 || target >= list.length) {
      target = active;
      if (direction !== 0) {
        const entry = list[active];
        if (
          entry &&
          ((direction > 0 && active === list.length - 1 && hasForward(entry)) ||
            (direction < 0 && active === 0 && hasBackward(entry)))
        ) {
          if (beginAdvance(entry, direction as 1 | -1)) return;
        }
      }
    }
    if (target === active) {
      placeAt(active, true, 160);
      return;
    }
    const remaining = width - Math.min(width, Math.abs(delta));
    const speed = Math.max(Math.abs(velocity), 900);
    const duration = Math.round(clamp((remaining / speed) * 1000, 130, 230));
    placeAt(target, true, duration);
  }

  function next(): boolean {
    const list = entries();
    if (list.length === 0) return false;
    const index = clamp(settleRunningAnimation(), 0, list.length - 1);
    if (index < list.length - 1) {
      placeAt(index + 1, true, 200);
      return true;
    }
    const entry = list[index];
    if (entry && hasForward(entry)) {
      beginAdvance(entry, 1);
      return true;
    }
    return false;
  }

  function prev(): boolean {
    const list = entries();
    if (list.length === 0) return false;
    const index = clamp(settleRunningAnimation(), 0, list.length - 1);
    if (index > 0) {
      placeAt(index - 1, true, 200);
      return true;
    }
    const entry = list[index];
    if (entry && hasBackward(entry)) {
      beginAdvance(entry, -1);
      return true;
    }
    return false;
  }

  props.register({ next, prev });

  cleanup(() => {
    disposed = true;
    void position.stop();
    props.register(null);
    generation += 1;
    if (interactionTimer !== undefined) clearTimeout(interactionTimer);
    if (scrollingTimer !== undefined) clearTimeout(scrollingTimer);
    if (prefetchTimer !== undefined) clearTimeout(prefetchTimer);
  });

  return (
    <View
      class="flex-1"
      style={{
        overflow: "hidden",
        borderRadius: screenRadius(),
        borderCurve: "continuous",
      }}
      onLayout={(event) => {
        const width = event.bounds.size.width;
        const height = event.bounds.size.height;
        if (Math.abs(width - areaWidth()) > 0.5) areaWidth.set(width);
        if (Math.abs(height - areaHeight()) > 0.5) areaHeight.set(height);
      }}
    >
      <If
        when={!building() && entries().length > 0}
        else={
          <View class="flex-1 items-center justify-center">
            <Text class="text-sm" style={{ color: props.palette().muted }}>
              正在排版…
            </Text>
          </View>
        }
      >
        <View class="flex-1" style={{ position: "relative" }}>
          <View
            testID="reader-scroll"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              overflow: "hidden",
            }}
            pan={
              props.settings().pageAnimation === "fade"
                ? undefined
                : { x: position }
            }
            onPanStart={
              props.settings().pageAnimation === "fade" ? undefined : onPanStart
            }
            onPanEnd={
              props.settings().pageAnimation === "fade" ? undefined : onPanEnd
            }
          >
            <Each
              of={pageWindow().items}
              key={(item) => String(item.entry.id)}
            >
              {(item) => (
                <View
                  testID={item().index === entryIndex() ? "page-layer" : undefined}
                  accessibilityElementsHidden={item().index !== entryIndex()}
                  style={pageStyle(item().index)}
                >
                  <If when={furnitureVisible(item().index)}>
                    <View
                      testID={
                        item().index === entryIndex() ? "reader-page-header" : undefined
                      }
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        paddingTop: safeArea().top,
                        alignItems: "center",
                        pointerEvents: "none",
                      }}
                    >
                      <View
                        style={{
                          height: HEADER_HEIGHT,
                          alignItems: "center",
                          justifyContent: "center",
                          paddingHorizontal: 104,
                        }}
                      >
                        <Text
                          class="text-xs"
                          allowFontScaling={false}
                          style={{
                            color: props.palette().muted,
                            numberOfLines: 1,
                          }}
                        >
                          {props.title}
                        </Text>
                      </View>
                    </View>
                  </If>
                  <View
                    testID={item().index === entryIndex() ? "page-text" : undefined}
                    selectable
                    selectionMenu={[
                      {
                        label: "高亮",
                        onSelect: () => props.onHighlight(item().entry.chapter),
                      },
                      {
                        label: "笔记",
                        onSelect: () => props.onNote(item().entry.chapter),
                      },
                    ]}
                    onSelectionChange={(event) =>
                      props.onSelection({
                        chapter: item().entry.chapter,
                        text: event.text,
                        start: event.start ?? null,
                      })
                    }
                    style={{
                      position: "absolute",
                      left: sideMargin(),
                      top: textTop(),
                      width: textWidth(),
                      height: textHeight(),
                      overflow: "hidden",
                    }}
                  >
                    <FlowLayer
                      layout={item().entry.layout.layout}
                      page={item().entry.page}
                      height={textHeight()}
                      clip={true}
                      palette={props.palette()}
                      handlers={{
                        onLink: (url) =>
                          props.onLink(item().entry.chapter, url),
                        onLinkLongPress: (url) =>
                          props.onLinkLongPress(item().entry.chapter, url),
                        onImage: (image) => props.onImage(image),
                      }}
                    />
                  </View>
                  <If when={furnitureVisible(item().index)}>
                    <View
                      testID={
                        item().index === entryIndex() ? "reader-page-footer" : undefined
                      }
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        bottom: 0,
                        paddingBottom: safeArea().bottom,
                        alignItems: "center",
                        justifyContent: "center",
                        pointerEvents: "none",
                      }}
                    >
                      <View
                        style={{
                          height: FOOTER_HEIGHT,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 8,
                          paddingHorizontal: 12,
                        }}
                      >
                        <Text
                          class="text-xs"
                          allowFontScaling={false}
                          style={{
                            color: props.palette().muted,
                            flexShrink: 1,
                            numberOfLines: 1,
                          }}
                        >
                          {props.chapters[item().entry.chapter]?.title ?? ""}
                        </Text>
                        <Text
                          testID={
                            item().index === entryIndex() ? "reader-page" : undefined
                          }
                          class="text-xs"
                          allowFontScaling={false}
                          style={{ color: props.palette().muted }}
                        >
                          {`${item().entry.pageNumber} / ${Math.max(
                            1,
                            item().entry.pageTotal,
                          )}`}
                        </Text>
                        <Text
                          testID={
                            item().index === entryIndex() ? "reader-percent" : undefined
                          }
                          class="text-xs"
                          allowFontScaling={false}
                          style={{ color: props.palette().muted }}
                        >
                          {`${pagePercent(item().entry)}%`}
                        </Text>
                      </View>
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </View>
          {/* On iOS the left edge belongs to the stack's swipe-back gesture;
              leave it out of the page pan so the swipe still pops the reader. */}
          <If when={platform.os === "ios"}>
            <View
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                bottom: 0,
                width: 20,
                zIndex: 10,
              }}
            />
          </If>
        </View>
      </If>

    </View>
  );
}
