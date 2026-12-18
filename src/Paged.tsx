// Paged reading: the chapter is measured once by native `<Text>` layout,
// turned into line boxes, paginated by our own rules, and drawn as native
// `<Text>` page fragments. Blocks that need `TextView`'s richer renderer
// (tables, formulas, images, details) stay atomic. The list around the
// current chapter also holds its neighbours' pages, so a swipe or a tap at
// a chapter edge turns the page without rebuilding or waiting.

import {
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  safeArea,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type Accessor,
  type ScrollEvent,
  type ScrollRef,
  type ViewStyle,
} from "nsh";
import { TextView, type TextViewDocument } from "nsh/base";
import { FlowFragmentView, MeasureFlowBlock } from "./FlowText";
import {
  flattenDocument,
  lineRanges,
  type FlowBlock,
  type MeasuredBlock,
} from "./flow";
import { paginateLines, type LayoutPage } from "./layout";
import { resolvePath } from "./text";
import {
  chapterHtml,
  clamp,
  lineHeightOf,
  linkTarget,
  readingStyles,
  type ChapterSource,
  type JumpRequest,
  type PagedApi,
  type PositionReport,
} from "./reading";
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
  onPosition: (position: PositionReport) => void;
  onLink: (chapter: number) => void;
  onImage: (image: { src: string; alt?: string }) => void;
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
interface ChapterLayout {
  key: string;
  blocks: FlowBlock[];
  byId: Map<string, FlowBlock>;
  measured: Map<string, MeasuredBlock>;
  pages: LayoutPage[];
}

interface PageEntry {
  id: number;
  chapter: number;
  layout: ChapterLayout;
  pageIndex: number;
  page: LayoutPage;
}

interface MeasureRequest {
  version: number;
  blocks: FlowBlock[];
}

interface MeasureJob {
  generation: number;
  version: number;
  blocks: FlowBlock[];
  width: number;
  settings: ReaderSettings;
  resolve: (results: Map<string, MeasuredBlock> | null) => void;
}

interface ActiveMeasure extends MeasureJob {
  byId: Map<string, FlowBlock>;
  results: Map<string, MeasuredBlock>;
  expected: Set<string>;
  timer: number;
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
  const measureRequest = signal<MeasureRequest | null>(null);
  // True while a swipe or a page-turn animation is in flight: neighbouring
  // pages need their own head and tail while both are on screen.
  const turning = signal(false);
  // The horizontal paging scroll view writes its offset here on the UI thread;
  // each page's native transform/opacity follows it without any JS work per
  // frame. All pages after the current one sit stacked under it, so the
  // current page slides away to reveal the next from underneath.
  const scrollX = createAnimatedValue(0);
  // Keep a small window of pages mounted around the current one. The native
  // horizontal pager still lays out every page (through spacers), so its
  // offsets never shift, while only the visible pages (and their
  // neighbours) exist as views.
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
  const styles = computed(() => readingStyles(props.settings(), props.palette()));

  let scrollRef: ScrollRef | null = null;
  let lastSeq = props.jump().seq;
  let disposed = false;
  let generation = 0;
  let nextPageId = 1;
  let nextMeasureVersion = 1;
  let activeMeasure: ActiveMeasure | null = null;
  let measureJobs: MeasureJob[] = [];
  const cache = new Map<string, ChapterLayout>();
  const activeLayouts = new Map<number, ChapterLayout>();
  const pendingLayouts = new Map<number, string>();
  const entryCache = new WeakMap<ChapterLayout, PageEntry[]>();
  let rangeLo = -1;
  let rangeHi = -1;
  let restore: { chapter: number; fraction: number } | null = {
    chapter: startChapter,
    fraction: clamp(start.fraction, 0, 1),
  };
  let activeEntryId: number | null = null;
  let pendingScroll: { index: number; animated: boolean } | null = null;
  // Where the animated turn is heading. Rapid taps read this instead of the
  // last scroll event, so every tap advances one more page instead of
  // re-issuing the same animated scroll and cancelling it.
  let destination: number | null = null;
  let lastSentChapter = -1;
  let lastSentFraction = -1;
  let lastMetrics = "";
  let interacting = false;
  let scrolling = false;
  let deferredSync = false;
  let advance: 1 | -1 | 0 = 0;
  let interactionTimer: number | undefined;
  let scrollingTimer: number | undefined;
  // After prepending pages every entry index shifts: until the list has
  // moved to the compensated offset, ignore stale scroll events.
  let adjustingOffset: number | null = null;
  let adjustingTimer: number | undefined;
  // While the finger is down (or a page-turn animation is running), both
  // pages on screen keep their own head and tail. A short idle fallback
  // clears it if a programmatic scroll ends without onScrollEnd.
  let dragging = false;
  let turnTimer: number | undefined;

  function clearTurnTimer() {
    if (turnTimer !== undefined) {
      clearTimeout(turnTimer);
      turnTimer = undefined;
    }
  }

  function beginTurning() {
    clearTurnTimer();
    turning.set(true);
  }

  function stopTurning() {
    clearTurnTimer();
    dragging = false;
    turning.set(false);
  }

  function stopTurningSoon() {
    clearTurnTimer();
    if (dragging) return;
    turnTimer = setTimeout(() => {
      turnTimer = undefined;
      turning.set(false);
    }, 250);
  }

  function fallbackMeasure(
    block: FlowBlock,
    width: number,
    settings: ReaderSettings,
  ): MeasuredBlock {
    if (block.role === "atomic") {
      return { kind: "atomic", height: Math.max(block.lineHeight, 1) };
    }
    const contentWidth = Math.max(1, width - block.indent);
    const fontSize =
      typeof block.style.fontSize === "number" ? block.style.fontSize : settings.fontSize;
    const perLine = Math.max(1, Math.floor(contentWidth / Math.max(1, fontSize)));
    const count = Math.max(1, Math.ceil(block.plain.length / perLine));
    const chunk = Math.max(1, Math.ceil(block.plain.length / count));
    const lines: string[] = [];
    for (let i = 0; i < count; i += 1) {
      lines.push(block.plain.slice(i * chunk, (i + 1) * chunk));
    }
    if (lines.length === 0) lines.push("");
    return { kind: "text", lines, ranges: null };
  }

  function finishMeasure(results: Map<string, MeasuredBlock> | null) {
    const active = activeMeasure;
    if (!active) return;
    clearTimeout(active.timer);
    activeMeasure = null;
    measureRequest.set(null);
    active.resolve(results);
  }

  function cancelMeasurements() {
    const jobs = measureJobs;
    measureJobs = [];
    for (const job of jobs) job.resolve(null);
    if (activeMeasure) finishMeasure(null);
  }

  function pumpMeasure() {
    if (activeMeasure || disposed) return;
    while (measureJobs.length > 0) {
      const job = measureJobs.shift()!;
      if (job.generation !== generation) {
        job.resolve(null);
        continue;
      }
      const expected = new Set(job.blocks.map((block) => block.id));
      if (expected.size === 0) {
        job.resolve(new Map());
        continue;
      }
      const byId = new Map(job.blocks.map((block) => [block.id, block]));
      const results = new Map<string, MeasuredBlock>();
      const active: ActiveMeasure = {
        ...job,
        byId,
        results,
        expected,
        timer: 0,
      };
      active.timer = setTimeout(() => {
        if (activeMeasure !== active) return;
        for (const block of active.blocks) {
          if (!active.results.has(block.id)) {
            active.results.set(
              block.id,
              fallbackMeasure(block, active.width, active.settings),
            );
          }
        }
        const done = active.results;
        finishMeasure(done);
        pumpMeasure();
      }, 3000);
      activeMeasure = active;
      measureRequest.set({ version: active.version, blocks: active.blocks });
      return;
    }
  }

  function measureBlocks(
    blocks: FlowBlock[],
    width: number,
    settings: ReaderSettings,
    gen: number,
  ): Promise<Map<string, MeasuredBlock> | null> {
    return new Promise((resolve) => {
      if (gen !== generation || disposed) {
        resolve(null);
        return;
      }
      measureJobs.push({
        generation: gen,
        version: nextMeasureVersion++,
        blocks,
        width,
        settings,
        resolve,
      });
      pumpMeasure();
    });
  }

  function reportMeasure(
    version: number,
    id: string,
    result: {
      kind: "text";
      lines: string[];
    } | { kind: "atomic"; height: number },
  ) {
    const active = activeMeasure;
    if (!active || active.version !== version) return;
    const block = active.byId.get(id);
    if (!block || !active.expected.has(id)) return;
    let measured: MeasuredBlock;
    if (result.kind === "text") {
      measured = {
        kind: "text",
        lines: result.lines,
        ranges: lineRanges(block.plain, result.lines),
      };
    } else {
      measured = { kind: "atomic", height: Math.max(1, result.height) };
    }
    active.results.set(id, measured);
    if (active.results.size >= active.expected.size) {
      const done = active.results;
      finishMeasure(done);
      pumpMeasure();
    }
  }

  function entriesFor(layout: ChapterLayout, index: number): PageEntry[] {
    let list = entryCache.get(layout);
    if (!list) {
      list = layout.pages.map((page, pageIndex) => ({
        id: nextPageId++,
        chapter: index,
        layout,
        pageIndex,
        page,
      }));
      entryCache.set(layout, list);
    }
    return list;
  }

  function layoutKey(
    index: number,
    raw: string,
    width: number,
    height: number,
    settings: ReaderSettings,
  ): string {
    return `${index}|${raw.length}|${width}|${height}|${settings.fontSize}|${settings.lineHeight}|${settings.pageMargin}|${settings.paragraphSpacing}`;
  }

  function resetWindow() {
    generation += 1;
    stopTurning();
    scrollX.set(0);
    cancelMeasurements();
    activeLayouts.clear();
    pendingLayouts.clear();
    rangeLo = -1;
    rangeHi = -1;
    activeEntryId = null;
    pendingScroll = null;
    destination = null;
    advance = 0;
    deferredSync = false;
    entries.set([]);
    entryIndex.set(0);
    building.set(true);
  }

  function reportEntry(index: number, sendPosition = true) {
    const list = entries();
    if (list.length === 0) return;
    const entry = list[clamp(index, 0, list.length - 1)];
    if (!entry) return;
    if (entry.chapter !== chapter()) chapter.set(entry.chapter);
    const total = Math.max(1, entry.layout.pages.length);
    if (!sendPosition) return;
    const fraction = total > 1 ? entry.pageIndex / (total - 1) : 0;
    if (
      entry.chapter !== lastSentChapter ||
      Math.abs(fraction - lastSentFraction) > 0.002
    ) {
      lastSentChapter = entry.chapter;
      lastSentFraction = fraction;
      props.onPosition({ chapter: entry.chapter, fraction });
    }
  }

  function collectEntries(): PageEntry[] {
    const list: PageEntry[] = [];
    for (let index = rangeLo; index <= rangeHi; index += 1) {
      const layout = activeLayouts.get(index);
      if (!layout) continue;
      list.push(...entriesFor(layout, index));
    }
    return list;
  }

  function requestSync() {
    if (disposed) return;
    if (interacting || scrolling) {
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

  function clearAdjust() {
    adjustingOffset = null;
    if (adjustingTimer !== undefined) {
      clearTimeout(adjustingTimer);
      adjustingTimer = undefined;
    }
  }

  function queueScroll(index: number, animated: boolean) {
    pendingScroll = { index, animated };
    if (!animated) {
      destination = null;
      stopTurning();
      const width = areaWidth();
      if (width > 0) {
        adjustingOffset = index * width;
        if (adjustingTimer !== undefined) clearTimeout(adjustingTimer);
        adjustingTimer = setTimeout(() => {
          adjustingTimer = undefined;
          adjustingOffset = null;
        }, 500);
      }
    }
  }

  function syncEntries() {
    if (disposed) return;
    deferredSync = false;

    if (restore) {
      if (!activeLayouts.has(restore.chapter)) return;
      rangeLo = restore.chapter;
      rangeHi = restore.chapter;
    } else if (rangeLo < 0) {
      const current = untracked(() => chapter());
      if (!activeLayouts.has(current)) return;
      rangeLo = current;
      rangeHi = current;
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
      const total = Math.max(1, layout.pages.length);
      const local =
        total <= 1
          ? 0
          : clamp(Math.round(target.fraction * (total - 1)), 0, total - 1);
      const first = list.findIndex((entry) => entry.chapter === target.chapter);
      const index = first < 0 ? 0 : first + local;
      entries.set(list);
      entryIndex.set(index);
      activeEntryId = list[index]?.id ?? null;
      queueScroll(index, false);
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
      if (changed) queueScroll(targetIndex, false);
    } else if (targetIndex !== previousIndex || activeEntryId === null) {
      entryIndex.set(targetIndex);
      activeEntryId = list[targetIndex]?.id ?? null;
    }

    if (advance !== 0) {
      const current = list[targetIndex];
      if (current) {
        const wantedChapter = current.chapter + advance;
        if (activeLayouts.has(wantedChapter)) {
          const dir = advance;
          let target = -1;
          for (let i = 0; i < list.length; i += 1) {
            if (list[i].chapter !== wantedChapter) continue;
            target = i;
            if (dir > 0) break;
          }
          advance = 0;
          if (target >= 0) {
            pendingScroll = null;
            clearAdjust();
            moveTo(target, true);
          }
        }
      }
    }
  }

  function ensureNeighbors(gen = generation) {
    const current = untracked(() => chapter());
    ensureLayout(current, gen);
    ensureLayout(current - 1, gen);
    ensureLayout(current + 1, gen);
    // Have the chapter after next in memory already, so crossing into it has
    // no read delay when the reader swipes quickly through short chapters.
    if (current + 2 < props.chapters.length) props.source.ensure(current + 2);
  }

  function ensureLayout(index: number, gen = generation) {
    if (disposed || gen !== generation) return;
    if (index < 0 || index >= props.chapters.length) return;
    const raw = props.source.text(index);
    if (raw === undefined) {
      props.source.ensure(index);
      return;
    }
    const width = Math.round(textWidth());
    const height = Math.round(textHeight());
    if (width < 40 || height < 40) return;
    const settings = props.settings();
    const key = layoutKey(index, raw, width, height, settings);
    const existing = activeLayouts.get(index);
    if (existing && existing.key === key) {
      if (advance !== 0) requestSync();
      return;
    }

    const cached = cache.get(key);
    if (cached) {
      pendingLayouts.delete(index);
      activeLayouts.set(index, cached);
      requestSync();
      return;
    }
    if (pendingLayouts.get(index) === key) return;
    pendingLayouts.set(index, key);

    let document: TextViewDocument;
    try {
      document = TextView.parseHtml(
        chapterHtml(props.format, props.chapters[index]?.title ?? "", raw),
      );
    } catch {
      document = { blocks: [] };
    }
    const blocks = flattenDocument(document, settings, width);
    void measureBlocks(blocks, width, settings, gen).then((measured) => {
      if (disposed || gen !== generation) return;
      if (pendingLayouts.get(index) !== key) return;
      pendingLayouts.delete(index);
      if (!measured) return;
      const layoutBlocks = blocks.map((block) => {
        const result = measured.get(block.id);
        if (block.role === "atomic") {
          return {
            id: block.id,
            lines: 0,
            lineHeight: block.lineHeight,
            height:
              result && result.kind === "atomic"
                ? result.height
                : Math.max(block.lineHeight, 1),
            marginBefore: block.marginBefore,
            marginAfter: block.marginAfter,
            keepWithNext: block.keepWithNext,
            flushable: block.flushable,
          };
        }
        const lines = result && result.kind === "text" ? result.lines.length : 1;
        return {
          id: block.id,
          lines: Math.max(1, lines),
          lineHeight: block.lineHeight,
          marginBefore: block.marginBefore,
          marginAfter: block.marginAfter,
          keepWithNext: block.keepWithNext,
          flushable: block.flushable,
        };
      });
      const pages = paginateLines(layoutBlocks, height, {
        orphans: 2,
        widows: 2,
      });
      const layout: ChapterLayout = {
        key,
        blocks,
        byId: new Map(blocks.map((block) => [block.id, block])),
        measured,
        pages,
      };
      if (cache.size > 24) cache.clear();
      cache.set(key, layout);
      activeLayouts.set(index, layout);
      requestSync();
    });
  }

  // Viewport or type settings changed: every layout is stale. Keep the
  // current chapter and spot, then paginate again around it.
  effect(() => {
    const settings = props.settings();
    const width = Math.round(textWidth());
    const height = Math.round(textHeight());
    if (width < 40 || height < 40) return;
    const metrics = `${width}|${height}|${settings.fontSize}|${settings.lineHeight}|${settings.pageMargin}|${settings.paragraphSpacing}`;
    if (metrics === lastMetrics) return;
    lastMetrics = metrics;
    untracked(() => {
      const oldEntries = entries();
      const old = oldEntries[entryIndex()];
      if (old) {
        const total = Math.max(1, old.layout.pages.length);
        restore = {
          chapter: old.chapter,
          fraction: total > 1 ? old.pageIndex / (total - 1) : 0,
        };
      } else if (!restore) {
        restore = {
          chapter: chapter(),
          fraction: lastSentFraction >= 0 ? lastSentFraction : 0,
        };
      }
      resetWindow();
      ensureNeighbors();
    });
  });

  // A chapter's text arrived (now or while loading): lay out whatever the
  // current chapter and its neighbours still need.
  effect(() => {
    props.source.revision();
    untracked(() => {
      if (Math.round(textWidth()) < 40 || Math.round(textHeight()) < 40) return;
      ensureNeighbors();
    });
  });

  // The reader crossed into another chapter: preload its neighbours too.
  effect(() => {
    const current = chapter();
    untracked(() => {
      if (Math.round(textWidth()) < 40 || Math.round(textHeight()) < 40) return;
      ensureLayout(current, generation);
      ensureLayout(current - 1, generation);
      ensureLayout(current + 1, generation);
    });
  });

  // A position asked for from outside (a TOC pick, a chapter edge).
  effect(() => {
    const request = props.jump();
    if (request.seq === lastSeq || disposed) return;
    lastSeq = request.seq;
    untracked(() => {
      const target = clamp(
        Math.round(request.chapter),
        0,
        Math.max(0, props.chapters.length - 1),
      );
      chapter.set(target);
      restore = { chapter: target, fraction: clamp(request.fraction, 0, 1) };
      lastSentChapter = -1;
      lastSentFraction = -1;
      resetWindow();
      ensureNeighbors();
    });
  });

  // When entries shift (a neighbour was prepended, or a jump landed), put
  // the promised page under the viewport without animating.
  effect(() => {
    const list = entries();
    const target = pendingScroll;
    if (!target || !scrollRef || list.length === 0) return;
    pendingScroll = null;
    const width = areaWidth();
    if (width <= 0) return;
    const index = clamp(target.index, 0, list.length - 1);
    scrollRef.scrollTo({ x: index * width, animated: target.animated });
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
    destination = null;
    clearAdjust();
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

  function settle() {
    finishTimers();
    clearAdjust();
    if (deferredSync) {
      flushSync();
      if (pendingScroll) return true;
    }
    return false;
  }

  function pageStyle(index: number): ViewStyle {
    const width = Math.max(1, areaWidth());
    const offset = scrollX.sub(index * width);
    const animation = props.settings().pageAnimation;
    const base: ViewStyle = {
      position: "relative",
      width,
      height: pageHeight(),
      overflow: "hidden",
      backgroundColor: props.palette().background,
      // Only the page the reader is on takes input; pages stacked beneath
      // it stay inert (and out of the accessibility tree).
      pointerEvents: index === entryIndex() ? "auto" : "none",
      // Earlier pages stay above later ones: the page being turned slides
      // (or fades) over the page revealed beneath it.
      zIndex: 100000 - index,
    };
    if (animation === "fade") {
      return {
        ...base,
        // Every page sits at the same place; only the top page's opacity
        // changes, cross-fading it with the opaque page underneath.
        transform: [{ translateX: offset }],
        opacity: offset.interpolate({
          inputRange: [0, width],
          outputRange: [1, 0],
          extrapolate: "clamp",
        }),
      };
    }
    // Slide: pages at or after the current one are pinned to the viewport
    // (offset <= 0), while earlier pages keep their natural place and move
    // left with the screen. When the current page has moved halfway, the
    // next page is revealed across the other half from beneath it.
    const bound = width * 8;
    return {
      ...base,
      transform: [
        {
          translateX: offset.interpolate({
            inputRange: [-bound, 0],
            outputRange: [-bound, 0],
            extrapolate: "clamp",
          }),
        },
      ],
    };
  }

  function pagePercent(entry: PageEntry): number {
    const total = Math.max(1, entry.layout.pages.length);
    const fraction = total > 1 ? entry.pageIndex / (total - 1) : 0;
    const chapters = Math.max(1, props.chapters.length);
    const value = ((entry.chapter + fraction) / chapters) * 100;
    return Math.min(100, Math.max(0, Math.round(value)));
  }

  /** At rest only the current page shows its furniture; while turning, the
      pages on either side of it do too so both sides of a slide have it. */
  function furnitureVisible(index: number): boolean {
    return turning() ? Math.abs(index - entryIndex()) <= 1 : index === entryIndex();
  }

  function onScrollEvent(event: ScrollEvent) {
    if (adjustingOffset !== null) {
      if (Math.abs(event.offset.x - adjustingOffset) <= 1) clearAdjust();
      else return;
    }
    const width = areaWidth();
    const list = entries();
    const total = list.length;
    if (width <= 0 || total === 0) return;
    const index = clamp(Math.round(event.offset.x / width), 0, total - 1);
    if (index !== entryIndex()) {
      beginTurning();
      entryIndex.set(index);
      activeEntryId = list[index]?.id ?? null;
      reportEntry(index, true);
    }
    stopTurningSoon();
  }

  function onScrollEnd(event: { offset: { x: number } }) {
    if (settle()) return;
    if (pendingScroll) return;
    const width = areaWidth();
    const list = entries();
    const total = list.length;
    if (width <= 0 || total === 0) return;
    const actual = clamp(Math.round(event.offset.x / width), 0, total - 1);
    const index =
      destination !== null ? clamp(destination, 0, total - 1) : actual;
    const target = index * width;
    // Only snap when the scroll stopped between pages. Animating to the
    // offset it is already at can start another scroll-end cycle forever.
    if (Math.abs(event.offset.x - target) > 0.5) {
      beginTurning();
      if (destination !== null) beginScrollAnimation();
      scrollRef?.scrollTo({ x: target, animated: true });
      return;
    }
    if (destination !== null) {
      destination = null;
      if (index !== entryIndex()) {
        entryIndex.set(index);
        activeEntryId = list[index]?.id ?? null;
        reportEntry(index, true);
      }
    }
    stopTurning();
    // Keep only a few chapters behind the reader in the list.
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

  function moveTo(index: number, animated: boolean) {
    const width = areaWidth();
    const list = entries();
    if (width <= 0 || list.length === 0) return;
    const target = clamp(index, 0, list.length - 1);
    if (animated) {
      destination = target;
      beginTurning();
      beginScrollAnimation();
    } else {
      destination = null;
      stopTurning();
    }
    scrollRef?.scrollTo({ x: target * width, animated });
  }

  /** The page a tap should turn from: the animation in flight, else the last scroll. */
  function pageIndex(): number {
    const list = entries();
    const index = destination ?? entryIndex();
    return clamp(index, 0, Math.max(0, list.length - 1));
  }

  function next(): boolean {
    const list = entries();
    if (list.length === 0) return false;
    const index = pageIndex();
    if (index < list.length - 1) {
      moveTo(index + 1, true);
      return true;
    }
    const entry = list[index];
    if (entry && entry.chapter < props.chapters.length - 1) {
      destination = null;
      advance = 1;
      if (activeLayouts.has(entry.chapter + 1)) flushSync();
      else ensureLayout(entry.chapter + 1, generation);
      return true;
    }
    return false;
  }

  function prev(): boolean {
    const list = entries();
    if (list.length === 0) return false;
    const index = pageIndex();
    if (index > 0) {
      moveTo(index - 1, true);
      return true;
    }
    const entry = list[index];
    if (entry && entry.chapter > 0) {
      destination = null;
      advance = -1;
      if (activeLayouts.has(entry.chapter - 1)) flushSync();
      else ensureLayout(entry.chapter - 1, generation);
      return true;
    }
    return false;
  }

  props.register({ next, prev });

  cleanup(() => {
    disposed = true;
    props.register(null);
    generation += 1;
    cancelMeasurements();
    if (interactionTimer !== undefined) clearTimeout(interactionTimer);
    if (scrollingTimer !== undefined) clearTimeout(scrollingTimer);
    if (adjustingTimer !== undefined) clearTimeout(adjustingTimer);
    if (turnTimer !== undefined) clearTimeout(turnTimer);
  });

  return (
    <View
      class="flex-1"
      style={{ overflow: "hidden" }}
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
        <Scroll
          ref={(node) => {
            scrollRef = node;
          }}
          testID="reader-scroll"
          class="flex-1"
          horizontal
          pagingEnabled
          bounces={false}
          scrollbar={false}
          scrollValue={scrollX}
          scrollEventThrottle={32}
          onScroll={onScrollEvent}
          onScrollEnd={onScrollEnd}
          onScrollDragStart={() => {
            dragging = true;
            beginInteraction();
            beginTurning();
            props.onTurn();
          }}
          onScrollDragEnd={() => {
            dragging = false;
            stopTurningSoon();
          }}
        >
          <View
            style={{
              flexDirection: "row",
              width: Math.max(1, entries().length * Math.max(1, areaWidth())),
              height: pageHeight(),
            }}
          >
            <View
              style={{
                width: pageWindow().lo * Math.max(1, areaWidth()),
                height: pageHeight(),
              }}
            />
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
                    style={{
                      position: "absolute",
                      left: sideMargin(),
                      top: textTop(),
                      width: textWidth(),
                      height: textHeight(),
                      overflow: "hidden",
                    }}
                  >
                    <Each
                      of={item().entry.page.fragments}
                      key={(fragment, fragmentIndex) =>
                        `${item().entry.chapter}:${item().entry.pageIndex}:${fragmentIndex}:${fragment.id}:${fragment.startLine}:${fragment.endLine}`
                      }
                    >
                      {(fragment) => {
                        const layout = item().entry.layout;
                        const fragmentValue = fragment();
                        const block = layout.byId.get(fragmentValue.id);
                        const measured = layout.measured.get(fragmentValue.id);
                        if (!block || !measured) return null;
                        return (
                          <FlowFragmentView
                            fragment={fragmentValue}
                            block={block}
                            measured={measured}
                            textWidth={textWidth()}
                            palette={props.palette()}
                            styles={styles()}
                            onLink={(url) => {
                              const target = linkTarget(
                                props.chapters,
                                props.chapters[item().entry.chapter],
                                url,
                                resolvePath,
                              );
                              if (target >= 0) props.onLink(target);
                            }}
                            onImage={(image) => props.onImage(image)}
                          />
                        );
                      }}
                    </Each>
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
                          {`${item().entry.pageIndex + 1} / ${Math.max(
                            1,
                            item().entry.layout.pages.length,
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
            <View
              style={{
                width:
                  Math.max(0, entries().length - pageWindow().hi) *
                  Math.max(1, areaWidth()),
                height: pageHeight(),
              }}
            />
          </View>
        </Scroll>
      </If>

      {/* Offscreen measuring pass: `<Text onTextLayout>` reports the native
          line boxes once per block; atomic blocks report their height. */}
      <View
        style={{
          position: "absolute",
          left: -20000,
          top: 0,
          width: textWidth(),
          opacity: 0,
        }}
      >
        <Each
          of={measureRequest()?.blocks ?? []}
          key={(block) => `${measureRequest()?.version ?? 0}:${block.id}`}
        >
          {(block) => (
            <MeasureFlowBlock
              version={measureRequest()?.version ?? 0}
              block={block()}
              textWidth={textWidth()}
              palette={props.palette()}
              styles={styles()}
              onMeasure={reportMeasure}
            />
          )}
        </Each>
      </View>
    </View>
  );
}
