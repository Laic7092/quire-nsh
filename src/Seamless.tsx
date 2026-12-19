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
import { computeStyledChapter } from "./docstyle";
import {
  buildFlow,
  collectImageSources,
  computeFlowLayout,
  loadImageSizes,
  yOfAnchor,
  yOfBlockOffset,
  type FlowLayout,
  type ImageSize,
  type MeasureRequest,
  type TextMeasure,
} from "./flowlayout";
import { MeasureFlowText, FlowScrollView } from "./FlowRender";
import { fontRevision } from "./fonts";
import { resolvePath } from "./text";
import {
  chapterHtml,
  clamp,
  isFragmentLink,
  linkAnchor,
  linkTarget,
  readerImageLimits,
  type ChapterSource,
  type JumpRequest,
  type PositionReport,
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
import type { StyleNode } from "./css";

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
  onLink: (chapter: number, anchor?: string) => void;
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

function metricsOf(settings: ReaderSettings): string {
  return `${settings.fontSize}/${settings.lineHeight}/${settings.pageMargin}/${settings.paragraphSpacing}/${settings.fontFamily ?? "book"}`;
}

interface SegmentRef {
  key: string;
  chapter: number;
  segment: number;
  count: number;
  root: StyleNode;
  sheets: string[];
}

interface MeasuredSegment {
  layout: FlowLayout | null;
  error: string;
  /** Full row height, including the row's top and bottom padding. */
  height: number;
}

interface WindowItem extends SegmentRef, MeasuredSegment {}

interface MeasureJob extends SegmentRef {
  id: string;
  generation: number;
  width: number;
  settings: ReaderSettings;
  palette: Palette;
  annotations: BookAnnotation[];
  imageSizes: Map<string, ImageSize>;
  onDone: (job: MeasureJob, result: MeasuredSegment) => void;
}

interface RawPlace {
  chapter: number;
  fraction: number;
  anchor?: string;
  blockId?: string;
  blockOffset?: number;
}

interface Placing {
  raw: RawPlace;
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

function rawOf(place: RawPlace): RawPlace {
  return {
    chapter: place.chapter,
    fraction: place.fraction,
    ...(place.anchor ? { anchor: place.anchor } : {}),
    ...(place.blockId ? { blockId: place.blockId, blockOffset: place.blockOffset ?? 0 } : {}),
  };
}

function windowItemOf(ref: SegmentRef, measured: MeasuredSegment): WindowItem {
  return {
    key: ref.key,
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
  const plans = new Map<number, { raw: string; plan: PreparedSegments }>();
  const cache = new Map<string, MeasuredSegment>();
  const activeJobs = new Map<string, string>();
  const imageSizes = new Map<string, ImageSize>();
  const listWidth = signal(0);
  const windowSig = signal<WindowItem[]>([]);
  const jobsSig = signal<MeasureJob[]>([]);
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
  let lastPlace: RawPlace = {
    chapter: clamp(Math.round(start.chapter), 0, Math.max(0, props.chapters.length - 1)),
    fraction: clamp(start.fraction, 0, 1),
  };
  let lastMetrics = metricsOf(props.settings());
  let lastFontRevision = fontRevision();
  let lastAnnotations = props.annotations();

  const contentWidth = computed(() => {
    const width = listWidth();
    if (width <= 0) return 0;
    const margin = clamp(props.settings().pageMargin, 8, 48);
    return Math.max(0, width - margin * 2);
  });

  function planFor(chapter: number): { raw: string; plan: PreparedSegments } | null {
    if (chapter < 0 || chapter >= props.chapters.length) return null;
    const raw = props.source.text(chapter);
    if (raw === undefined) {
      props.source.ensure(chapter);
      return null;
    }
    let entry = plans.get(chapter);
    if (!entry || entry.raw !== raw) {
      const html = chapterHtml(props.format, props.chapters[chapter]?.title ?? "", raw);
      const plan = prepareChapterSegments(html);
      entry = { raw, plan };
      plans.set(chapter, entry);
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
    if (disposed || cache.has(ref.key) || activeJobs.has(ref.key)) return;
    const id = `${generation}:${ref.key}`;
    activeJobs.set(ref.key, id);
    const job: MeasureJob = {
      id,
      generation,
      ...ref,
      width: contentWidth(),
      settings: props.settings(),
      palette: props.palette(),
      annotations: props.annotations().slice(),
      imageSizes,
      onDone: handleJobDone,
    };
    jobsSig.set([...jobsSig(), job]);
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

  function resolvePlace(raw: RawPlace): { ref: SegmentRef; localFraction: number } | null {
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
      if (pending.raw.blockId) {
        const y = yOfBlockOffset(layout, pending.raw.blockId, pending.raw.blockOffset ?? 0);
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
    const prevMeasured = prev ? cache.get(prev.key) : undefined;
    if (prev && prevMeasured) {
      const item = windowItemOf(prev, prevMeasured);
      estimatedHeightSig.set(item.height);
      current = [item, ...current];
      prependedHeight = item.height;
      changed = true;
    } else {
      let last = current[current.length - 1];
      let next = neighborRef(last, 1);
      let nextMeasured = next ? cache.get(next.key) : undefined;
      while (next && nextMeasured) {
        const item = windowItemOf(next, nextMeasured);
        estimatedHeightSig.set(item.height);
        current = [...current, item];
        last = item;
        changed = true;
        next = neighborRef(last, 1);
        nextMeasured = next ? cache.get(next.key) : undefined;
      }
    }

    if (!changed) return;
    if (prependedHeight > 0 && scrollOffset <= 0.5 && !pendingScroll) {
      // At the very start of the content List does not compensate inserted
      // rows; move the offset ourselves. Away from the start its own
      // maintainVisibleContentPosition handles the exact native offset.
      const desired = Math.max(0, scrollOffset + prependedHeight);
      pendingOffset = { offset: desired, generation };
      scrollOffset = desired;
    }
    windowSig.set(current);
    const headed = current[0];
    const trailing = current[current.length - 1];
    const prior = neighborRef(headed, -1);
    const following = neighborRef(trailing, 1);
    const hasCachedNeighbor =
      (!!prior && cache.has(prior.key)) || (!!following && cache.has(following.key));
    if (hasCachedNeighbor) {
      setTimeout(() => {
        if (!disposed) integrateCachedNeighbors();
      }, 0);
    }
  }

  function handleJobDone(job: MeasureJob, result: MeasuredSegment) {
    if (activeJobs.get(job.key) === job.id) activeJobs.delete(job.key);
    jobsSig.set(jobsSig().filter((item) => item.id !== job.id));
    if (disposed || job.generation !== generation) return;
    cache.set(job.key, result);
    if (placing && placing.resolved?.ref.key === job.key) {
      finishPlacement(placing, result);
      return;
    }
    integrateCachedNeighbors();
  }

  function tryBeginPlacement() {
    if (!placing || disposed || contentWidth() <= 0) return;
    if (!placing.resolved) {
      const resolved = resolvePlace(placing.raw);
      if (!resolved) return;
      placing.resolved = resolved;
    }
    const ref = placing.resolved.ref;
    const cached = cache.get(ref.key);
    if (cached) {
      finishPlacement(placing, cached);
      return;
    }
    requestMeasure(ref);
  }

  function place(raw: RawPlace, showOverlay: boolean) {
    lastPlace = rawOf(raw);
    props.source.ensure(lastPlace.chapter);
    generation += 1;
    activeJobs.clear();
    jobsSig.set([]);
    cache.clear();
    windowSig.set([]);
    pendingScroll = null;
    pendingOffset = null;
    prevIntent = null;
    nextIntent = null;
    placing = { raw: rawOf(raw), showOverlay };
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
    // A row ending exactly at the viewport's start is still reported as the
    // first row by the list; normalize to the row actually visible at the top.
    while (index + 1 < items.length && offset >= items[index].height - 0.5) {
      offset = Math.max(0, offset - items[index].height);
      index += 1;
    }
    const item = items[index];
    const layout = item.layout;
    let local = 0;
    if (layout) {
      const inner = Math.max(1, layout.height);
      const y = clamp(offset - ROW_PADDING_TOP, 0, inner);
      local = clamp(y / inner, 0, 1);
    }
    const fraction = clamp(
      (item.segment + local) / Math.max(1, item.count),
      0,
      1,
    );
    lastPlace = { chapter: item.chapter, fraction };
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
    const raw: RawPlace = {
      chapter: request.chapter,
      fraction: clamp(request.fraction, 0, 1),
      ...(request.anchor ? { anchor: request.anchor } : {}),
      ...(request.target
        ? { blockId: request.target.blockId, blockOffset: request.target.blockOffset }
        : {}),
    };
    untracked(() => {
      lastPlace = rawOf(raw);
      if (started) place(raw, true);
    });
  });

  effect(() => {
    const settings = props.settings();
    const metrics = metricsOf(settings);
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
            cache.clear();
            activeJobs.clear();
            jobsSig.set([]);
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
          if (moved) scheduleScrollMeasure();
        }}
        onScrollEnd={() => {
          scheduleMeasure(0);
        }}
      >
        {(item) => (
          <SegmentRow
            item={item()}
            settings={props.settings}
            palette={props.palette}
            source={props.source}
            chapters={props.chapters}
            onImage={props.onImage}
            onSelection={props.onSelection}
            onHighlight={props.onHighlight}
            onNote={props.onNote}
            onLink={(chapter, anchor) => props.onLink(chapter, anchor)}
          />
        )}
      </List>

      {jobsSig().length > 0 ? (
        <View
          style={{
            position: "absolute",
            left: -20000,
            top: 0,
            opacity: 0,
          }}
        >
          <Each of={jobsSig()} key={(job) => job.id}>
            {(job) => <SegmentMeasure job={job()} />}
          </Each>
        </View>
      ) : null}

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

/** Off-list measurement of one segment. It only reports a final layout. */
function SegmentMeasure(props: { job: MeasureJob }) {
  const job = props.job;
  const requestsSig = signal<MeasureRequest[]>([]);
  const versionSig = signal(0);
  let token = 0;
  let nextVersion = 0;
  let disposed = false;
  let active:
    | {
        token: number;
        version: number;
        flow: ReturnType<typeof buildFlow>;
        settings: ReaderSettings;
        measured: Map<string, TextMeasure>;
        total: number;
        key: string;
      }
    | null = null;

  function finishLayout(
    flow: ReturnType<typeof buildFlow>,
    measured: Map<string, TextMeasure>,
    settings: ReaderSettings,
    jobToken: number,
    key: string,
  ) {
    if (disposed || jobToken !== token) return;
    try {
      const laidOut = computeFlowLayout(flow, measured, settings);
      requestsSig.set([]);
      active = null;
      job.onDone(job, {
        layout: laidOut,
        error: "",
        height: laidOut.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM,
      });
    } catch {
      requestsSig.set([]);
      active = null;
      job.onDone(job, {
        layout: null,
        error: "此章节无法显示",
        height: PLACEHOLDER_HEIGHT,
      });
    }
  }

  async function startJob() {
    const jobToken = ++token;
    const version = ++nextVersion;
    versionSig.set(version);
    requestsSig.set([]);
    active = null;
    try {
      const styled = computeStyledChapter(
        job.root,
        job.sheets,
        {
          fontSize: job.settings.fontSize,
          lineHeight: job.settings.lineHeight,
          paragraphSpacing: job.settings.paragraphSpacing,
          fontFamily: job.settings.fontFamily,
        },
        job.palette,
        {
          width: job.width,
          height: LAYOUT_VIEWPORT_HEIGHT,
          colorScheme: job.settings.theme === "dark" ? "dark" : "light",
        },
      );
      if (disposed || jobToken !== token) return;
      const sources = collectImageSources(styled.body);
      const missing = sources.filter((src) => !job.imageSizes.has(src));
      if (missing.length > 0) {
        await loadImageSizes(missing, job.imageSizes);
        if (disposed || jobToken !== token) return;
      }
      const limits = readerImageLimits(job.width, LAYOUT_VIEWPORT_HEIGHT);
      const flow = buildFlow(styled.body, {
        width: job.width,
        settings: job.settings,
        palette: job.palette,
        annotations: job.annotations,
        chapter: job.chapter,
        imageSizes: job.imageSizes,
        maxImageWidth: limits.maxWidth,
        maxImageHeight: limits.maxHeight,
      });
      if (disposed || jobToken !== token) return;
      if (flow.measures.length === 0) {
        finishLayout(flow, new Map(), job.settings, jobToken, job.key);
        return;
      }
      active = {
        token: jobToken,
        version,
        flow,
        settings: job.settings,
        measured: new Map(),
        total: flow.measures.length,
        key: job.key,
      };
      requestsSig.set(flow.measures);
    } catch {
      if (disposed || jobToken !== token) return;
      const fallback = plainText(job.root) || "此章节无法显示";
      requestsSig.set([]);
      active = null;
      job.onDone(job, {
        layout: null,
        error: fallback.slice(0, 200),
        height: PLACEHOLDER_HEIGHT,
      });
    }
  }

  function handleMeasure(version: number | string, id: string, result: TextMeasure) {
    const current = active;
    if (!current || current.version !== Number(version)) return;
    if (disposed || current.token !== token) return;
    current.measured.set(id, result);
    if (current.measured.size >= current.total) {
      const flow = current.flow;
      const measured = current.measured;
      const settings = current.settings;
      const jobToken = current.token;
      const key = current.key;
      finishLayout(flow, measured, settings, jobToken, key);
    }
  }

  cleanup(() => {
    disposed = true;
    token += 1;
    active = null;
  });

  effect(() => {
    void startJob();
  });

  return (
    <View>
      {requestsSig().length > 0 ? (
        <Each of={requestsSig()} key={(request) => `${versionSig()}:${request.id}`}>
          {(request) => (
            <MeasureFlowText
              version={versionSig()}
              request={request()}
              palette={job.palette}
              onMeasure={handleMeasure}
            />
          )}
        </Each>
      ) : null}
    </View>
  );
}

function SegmentRow(props: {
  item: WindowItem;
  settings: Accessor<ReaderSettings>;
  palette: Accessor<Palette>;
  source: ChapterSource;
  chapters: ChapterInfo[];
  onImage: (image: { src: string; alt?: string }) => void;
  onSelection: (selection: SelectionInfo) => void;
  onHighlight: (chapter: number) => void;
  onNote: (chapter: number) => void;
  onLink: (chapter: number, anchor?: string) => void;
}) {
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
              onLink: (url) => {
                const chapter = props.item.chapter;
                const anchor = linkAnchor(url);
                if (isFragmentLink(url)) {
                  props.onLink(chapter, anchor);
                  return;
                }
                const target = linkTarget(props.chapters, props.chapters[chapter], url, resolvePath);
                if (target >= 0) props.onLink(target, anchor);
              },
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
    </View>
  );
}
