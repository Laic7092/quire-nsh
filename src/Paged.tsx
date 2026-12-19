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
import { parseChapter } from "./htmlcss";
import { unpackChapterCss } from "./chaptercss";
import { computeStyledChapter } from "./docstyle";
import {
  buildFlow,
  collectImageSources,
  createFlowLayoutSession,
  loadImageSizes,
  paginateFlow,
  pageIndexAtY,
  yOfAnchor,
  yOfBlockOffset,
  type FlowBuild,
  type FlowLayout,
  type ImageSize,
  type MeasureRequest,
  type PagePlan,
  type TextMeasure,
} from "./flowlayout";
import { FlowLayer, MeasureFlowText } from "./FlowRender";
import { fontRevision } from "./fonts";
import { resolvePath } from "./text";
import {
  chapterHtml,
  clamp,
  isFragmentLink,
  lineHeightOf,
  linkAnchor,
  linkTarget,
  readerImageLimits,
  type ChapterSource,
  type JumpRequest,
  type PagedApi,
  type PositionReport,
  type SearchTarget,
} from "./reading";
import {
  annotationSignature,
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
  onLink: (chapter: number, anchor?: string) => void;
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
interface ChapterLayout {
  key: string;
  layout: FlowLayout;
  pages: PagePlan[];
}

interface PageEntry {
  id: number;
  chapter: number;
  layout: ChapterLayout;
  pageIndex: number;
  page: PagePlan;
}

interface MeasurePass {
  version: number;
  requests: MeasureRequest[];
}

interface RestorePlace {
  chapter: number;
  fraction: number;
  target?: SearchTarget;
  anchor?: string;
}

/** The page holding a search target's block and line, or -1 when unknown. */
function pageIndexForTarget(layout: ChapterLayout, target: SearchTarget): number {
  if (!target.blockId) return -1;
  const y = yOfBlockOffset(layout.layout, target.blockId, target.blockOffset);
  if (y === null) return -1;
  return pageIndexAtY(layout.pages, y);
}

interface MeasureJob {
  generation: number;
  version: number;
  requests: MeasureRequest[];
  resolve: (results: Map<string, TextMeasure> | null) => void;
  onResult?: (id: string, result: TextMeasure) => void;
}

interface ActiveMeasure extends MeasureJob {
  results: Map<string, TextMeasure>;
  queue: MeasureRequest[];
  expected: Set<string>;
  timer: number;
}

/** Text blocks measured in parallel per batch; keeps the number of hidden
    native text views bounded even for very long chapters. */
const MEASURE_BATCH_SIZE = 24;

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
  const measureRequest = signal<MeasurePass | null>(null);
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
  let nextMeasureVersion = 1;
  let activeMeasure: ActiveMeasure | null = null;
  let measureJobs: MeasureJob[] = [];
  const cache = new Map<string, ChapterLayout>();
  const imageSizes = new Map<string, ImageSize>();
  const activeLayouts = new Map<number, ChapterLayout>();
  const pendingLayouts = new Map<number, string>();
  const entryCache = new WeakMap<ChapterLayout, PageEntry[]>();
  let rangeLo = -1;
  let rangeHi = -1;
  let restore: RestorePlace | null = {
    chapter: startChapter,
    fraction: clamp(start.fraction, 0, 1),
  };
  let activeEntryId: number | null = null;
  // Where a run of taps is heading. Each tap extends the goal by one page and
  // the pager animates one page at a time towards it, so rapid taps chain
  // smoothly instead of interrupting or queuing one long jump.
  let goal: number | null = null;
  let animToken = 0;
  let animating = false;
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
  // While the finger is down (or a page-turn animation is running), both
  // pages on screen keep their own head and tail.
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

  function finishMeasure(results: Map<string, TextMeasure> | null) {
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

  function armMeasureTimeout(active: ActiveMeasure) {
    clearTimeout(active.timer);
    active.timer = setTimeout(() => {
      if (activeMeasure !== active) return;
      // Let the layout session synthesize approximate lines for anything that
      // did not report; keep whatever real measurements arrived.
      const done = active.results;
      finishMeasure(done);
      pumpMeasure();
    }, 3000);
  }

  function startMeasureBatch(active: ActiveMeasure) {
    if (active.queue.length === 0) {
      const done = active.results;
      finishMeasure(done);
      pumpMeasure();
      return;
    }
    const batch = active.queue.splice(0, MEASURE_BATCH_SIZE);
    active.expected = new Set(batch.map((request) => request.id));
    measureRequest.set({ version: active.version, requests: batch });
    armMeasureTimeout(active);
  }

  function pumpMeasure() {
    if (activeMeasure || disposed) return;
    while (measureJobs.length > 0) {
      const job = measureJobs.shift()!;
      if (job.generation !== generation) {
        job.resolve(null);
        continue;
      }
      if (job.requests.length === 0) {
        job.resolve(new Map());
        continue;
      }
      const active: ActiveMeasure = {
        ...job,
        results: new Map(),
        queue: job.requests.slice(),
        expected: new Set(),
        timer: 0,
      };
      activeMeasure = active;
      startMeasureBatch(active);
      return;
    }
  }

  function measureTexts(
    requests: MeasureRequest[],
    gen: number,
    onResult?: (id: string, result: TextMeasure) => void,
  ): Promise<Map<string, TextMeasure> | null> {
    return new Promise((resolve) => {
      if (gen !== generation || disposed) {
        resolve(null);
        return;
      }
      measureJobs.push({
        generation: gen,
        version: nextMeasureVersion++,
        requests,
        resolve,
        onResult,
      });
      pumpMeasure();
    });
  }

  function reportMeasure(
    version: number | string,
    id: string,
    result: TextMeasure,
  ) {
    const active = activeMeasure;
    if (!active || active.version !== Number(version)) return;
    if (!active.expected.has(id)) return;
    active.results.set(id, result);
    active.onResult?.(id, result);
    active.expected.delete(id);
    if (active.expected.size === 0) {
      if (active.queue.length > 0) startMeasureBatch(active);
      else {
        const done = active.results;
        finishMeasure(done);
        pumpMeasure();
      }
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
    return `${index}|${raw.length}|${width}|${height}|${settings.fontSize}|${settings.lineHeight}|${settings.pageMargin}|${settings.paragraphSpacing}|${settings.fontFamily ?? "book"}|${settings.theme}|${annotationSignature(props.annotations(), index)}|${fontRevision()}`;
  }

  function resetWindow() {
    finishTimers();
    generation += 1;
    animToken += 1;
    animating = false;
    goal = null;
    stopTurning();
    position.set(0);
    cancelMeasurements();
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

  function commitPage(index: number) {
    const list = entries();
    if (list.length === 0) return;
    const target = clamp(index, 0, list.length - 1);
    entryIndex.set(target);
    activeEntryId = list[target]?.id ?? null;
    reportEntry(target, true);
  }

  /** Place the pager at page `index`, immediately or with one page's
      animation. If a run of taps left a `goal`, the animation chains on. */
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
      goal = null;
      stopTurning();
      finishTimers();
      position.set(to);
      commitPage(target);
      if (deferredSync) flushSync();
      return;
    }
    animating = true;
    beginTurning();
    beginScrollAnimation();
    void position.stop();
    void position.timing(to, { duration, easing: Easing.out(Easing.cubic) }).then(({ finished }) => {
      if (disposed || token !== animToken) return;
      if (!finished) return;
      commitPage(target);
      position.set(to);
      const wanted = goal;
      if (wanted !== null && wanted !== target) {
        const next = target + (wanted > target ? 1 : -1);
        if (next >= 0 && next < entries().length) {
          placeAt(next, true, 170);
          return;
        }
      }
      goal = null;
      animating = false;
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
      let local =
        total <= 1
          ? 0
          : clamp(Math.round(target.fraction * (total - 1)), 0, total - 1);
      if (target.anchor) {
        const y = yOfAnchor(layout.layout, target.anchor);
        if (y !== null) local = clamp(pageIndexAtY(layout.pages, y), 0, total - 1);
      }
      if (target.target) {
        const exact = pageIndexForTarget(layout, target.target);
        if (exact >= 0) local = clamp(exact, 0, total - 1);
      }
      const first = list.findIndex((entry) => entry.chapter === target.chapter);
      const index = first < 0 ? 0 : first + local;
      entries.set(list);
      entryIndex.set(index);
      activeEntryId = list[index]?.id ?? null;
      animToken += 1;
      animating = false;
      goal = null;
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
        goal = null;
        stopTurning();
        position.set(-targetIndex * Math.max(1, areaWidth()));
      }
    } else if (targetIndex !== previousIndex || activeEntryId === null) {
      entryIndex.set(targetIndex);
      activeEntryId = list[targetIndex]?.id ?? null;
      if (targetIndex !== previousIndex) {
        animToken += 1;
        animating = false;
        goal = null;
        stopTurning();
        position.set(-targetIndex * Math.max(1, areaWidth()));
      }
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
            goal = null;
            placeAt(target, true, 200);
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

    const palette = props.palette();
    const env = {
      width,
      height,
      colorScheme: settings.theme === "dark" ? ("dark" as const) : ("light" as const),
    };
    let styled: ReturnType<typeof computeStyledChapter>;
    try {
      const unpacked = unpackChapterCss(chapterHtml(props.format, props.chapters[index]?.title ?? "", raw));
      const parsed = parseChapter(unpacked.html);
      const sheets = [
        ...unpacked.sheets,
        ...parsed.sources
          .filter((source): source is Extract<typeof source, { kind: "inline" }> => source.kind === "inline")
          .map((source) => source.text),
      ];
      styled = computeStyledChapter(
        parsed.root,
        sheets,
        {
          fontSize: settings.fontSize,
          lineHeight: settings.lineHeight,
          paragraphSpacing: settings.paragraphSpacing,
          fontFamily: settings.fontFamily,
        },
        palette,
        env,
      );
    } catch {
      const parsed = parseChapter("<body></body>");
      styled = computeStyledChapter(
        parsed.root,
        [],
        {
          fontSize: settings.fontSize,
          lineHeight: settings.lineHeight,
          paragraphSpacing: settings.paragraphSpacing,
          fontFamily: settings.fontFamily,
        },
        palette,
        env,
      );
    }
    const sources = collectImageSources(styled.body);
    const missing = sources.filter((src) => !imageSizes.has(src));
    if (missing.length > 0) {
      void loadImageSizes(missing, imageSizes).then(() => {
        if (disposed || gen !== generation) return;
        if (pendingLayouts.get(index) !== key) return;
        pendingLayouts.delete(index);
        ensureLayout(index, gen);
      });
      return;
    }
    const imageLimits = readerImageLimits(width, height);
    const flow = buildFlow(styled.body, {
      width,
      settings,
      palette,
      annotations: props.annotations(),
      chapter: index,
      imageSizes,
      maxImageWidth: imageLimits.maxWidth,
      maxImageHeight: imageLimits.maxHeight,
    });
    const session = createFlowLayoutSession(flow, settings);
    void measureTexts(flow.measures, gen, (id, result) => {
      if (disposed || gen !== generation) return;
      if (pendingLayouts.get(index) !== key) return;
      session.setMeasure(id, result);
      session.step();
    }).then((measured) => {
      if (disposed || gen !== generation) return;
      if (pendingLayouts.get(index) !== key) return;
      pendingLayouts.delete(index);
      if (!measured) return;
      const laidOut = session.finish();
      const pages = paginateFlow(laidOut, height, { orphans: 2, widows: 2 });
      const layout: ChapterLayout = {
        key,
        layout: laidOut,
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
    const metrics = `${width}|${height}|${settings.fontSize}|${settings.lineHeight}|${settings.pageMargin}|${settings.paragraphSpacing}|${settings.fontFamily ?? "book"}|${settings.theme}`;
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

  // Highlights or notes changed: decorate and paginate again around the
  // current page without moving the reader.
  effect(() => {
    const revision = props.annotationRevision();
    if (revision === lastAnnotationRevision) return;
    lastAnnotationRevision = revision;
    untracked(() => {
      const old = entries()[entryIndex()];
      if (old) {
        const total = Math.max(1, old.layout.pages.length);
        restore = {
          chapter: old.chapter,
          fraction: total > 1 ? old.pageIndex / (total - 1) : 0,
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
      restore = {
        chapter: target,
        fraction: clamp(request.fraction, 0, 1),
        ...(request.target ? { target: request.target } : {}),
        ...(request.anchor ? { anchor: request.anchor } : {}),
      };
      lastSentChapter = -1;
      lastSentFraction = -1;
      resetWindow();
      ensureNeighbors();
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

  function onPanStart() {
    dragging = true;
    animToken += 1;
    animating = false;
    goal = null;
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
          direction > 0 &&
          entry &&
          active === list.length - 1 &&
          entry.chapter < props.chapters.length - 1
        ) {
          advance = 1;
          // If the next chapter is already laid out, syncEntries turns the
          // pending advance into its own page animation; don't snap back.
          if (activeLayouts.has(entry.chapter + 1)) {
            goal = null;
            flushSync();
            return;
          }
          ensureLayout(entry.chapter + 1, generation);
        } else if (
          direction < 0 &&
          entry &&
          active === 0 &&
          entry.chapter > 0
        ) {
          advance = -1;
          if (activeLayouts.has(entry.chapter - 1)) {
            goal = null;
            flushSync();
            return;
          }
          ensureLayout(entry.chapter - 1, generation);
        }
      }
    }
    goal = null;
    if (target === active) {
      placeAt(active, true, 160);
      return;
    }
    const remaining = width - Math.min(width, Math.abs(delta));
    const speed = Math.max(Math.abs(velocity), 900);
    const duration = Math.round(clamp((remaining / speed) * 1000, 130, 230));
    placeAt(target, true, duration);
  }

  /** The page a tap should turn from: the requested goal, else the page at rest. */
  function pageIndex(): number {
    const list = entries();
    const index = goal ?? entryIndex();
    return clamp(index, 0, Math.max(0, list.length - 1));
  }

  function next(): boolean {
    const list = entries();
    if (list.length === 0) return false;
    const index = pageIndex();
    if (index < list.length - 1) {
      goal = index + 1;
      if (!animating) placeAt(entryIndex() + 1, true, 200);
      return true;
    }
    const entry = list[index];
    if (entry && entry.chapter < props.chapters.length - 1) {
      goal = null;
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
      goal = index - 1;
      if (!animating) placeAt(entryIndex() - 1, true, 200);
      return true;
    }
    const entry = list[index];
    if (entry && entry.chapter > 0) {
      goal = null;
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
    void position.stop();
    props.register(null);
    generation += 1;
    cancelMeasurements();
    if (interactionTimer !== undefined) clearTimeout(interactionTimer);
    if (scrollingTimer !== undefined) clearTimeout(scrollingTimer);
    if (turnTimer !== undefined) clearTimeout(turnTimer);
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
                        onLink: (url) => {
                          const anchor = linkAnchor(url);
                          if (isFragmentLink(url)) {
                            props.onLink(item().entry.chapter, anchor);
                            return;
                          }
                          const target = linkTarget(
                            props.chapters,
                            props.chapters[item().entry.chapter],
                            url,
                            resolvePath,
                          );
                          if (target >= 0) props.onLink(target, anchor);
                        },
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
          of={measureRequest()?.requests ?? []}
          key={(request) => `${measureRequest()?.version ?? 0}:${request.id}`}
        >
          {(request) => (
            <MeasureFlowText
              version={measureRequest()?.version ?? 0}
              request={request()}
              palette={props.palette()}
              onMeasure={reportMeasure}
            />
          )}
        </Each>
      </View>
    </View>
  );
}
