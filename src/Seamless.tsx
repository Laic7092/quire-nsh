// Seamless reading: every chapter is one row of a virtualized list, laid out
// by our own box/flow engine (the same one paged mode uses) and rendered as
// native Text/View/Image primitives.

import {
  cleanup,
  computed,
  effect,
  List,
  safeArea,
  signal,
  untracked,
  View,
  type Accessor,
  type ListRef,
  type ScrollEvent,
} from "nsh";
import { parseChapter } from "./htmlcss";
import { unpackChapterCss } from "./chaptercss";
import { computeStyledChapter } from "./docstyle";
import {
  buildFlow,
  collectImageSources,
  createFlowLayoutSession,
  loadImageSizes,
  yOfAnchor,
  yOfBlockOffset,
  type FlowBuild,
  type FlowLayout,
  type FlowLayoutSession,
  type ImageSize,
  type LayoutPrimitive,
  type MeasureRequest,
} from "./flowlayout";
import { MeasureFlowText, FlowScrollView, primitivesInRange } from "./FlowRender";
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
  annotationSignature,
  type BookAnnotation,
  type SelectionInfo,
} from "./annotations";
import type { Palette } from "./theme";
import type { BookFormat, ChapterInfo, ReaderSettings } from "./types";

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
const MEASURE_ACTIVE = 24;
const ROW_PADDING_TOP = 24;
const ROW_PADDING_BOTTOM = 40;

function metricsOf(settings: ReaderSettings): string {
  return `${settings.fontSize}/${settings.lineHeight}/${settings.pageMargin}/${settings.paragraphSpacing}/${settings.fontFamily ?? "book"}`;
}

interface PendingPlace {
  chapter: number;
  fraction: number;
  anchor?: string;
  blockId?: string;
  blockOffset?: number;
}

interface ScrollAnchor {
  index: number;
  offset: number;
  scrollY: number;
}

type VisibleWindow = { top: number; bottom: number } | "all" | "none";

export function SeamlessReader(props: SeamlessProps) {
  const heights = new Map<number, number>();
  const layouts = new Map<number, FlowLayout>();
  const scrollY = signal(0);
  const viewportHeightSig = signal(0);
  const scrollAnchor = signal<ScrollAnchor | null>(null);
  let listRef: ListRef | null = null;
  const start = props.start();
  let lastSeq = props.jump().seq;
  let lastPlace: PendingPlace = {
    chapter: start.chapter,
    fraction: clamp(start.fraction, 0, 1),
  };
  let lastMetrics = metricsOf(props.settings());
  let lastWidth = 0;
  let viewportHeight = 0;
  let measureTimer: number | undefined;
  let mountTimer: number | undefined;
  let measureToken = 0;
  let disposed = false;

  let pending: PendingPlace | null =
    start.fraction > 0.001
      ? { chapter: start.chapter, fraction: clamp(start.fraction, 0, 1) }
      : null;

  function offsetFor(chapter: number, place: PendingPlace): number | null {
    const layout = layouts.get(chapter);
    const height = heights.get(chapter) ?? (layout ? layout.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM : 0);
    if (place.blockId && layout) {
      const y = yOfBlockOffset(layout, place.blockId, place.blockOffset ?? 0);
      if (y !== null) return -Math.round(y + ROW_PADDING_TOP);
    }
    if (place.anchor && layout) {
      const y = yOfAnchor(layout, place.anchor);
      if (y !== null) return -Math.round(y + ROW_PADDING_TOP);
    }
    if (place.fraction > 0.0005) {
      if (height <= 0 || viewportHeight <= 0) return null;
      const scrollable = Math.max(0, height - viewportHeight);
      return -Math.round(clamp(place.fraction, 0, 1) * scrollable);
    }
    return 0;
  }

  function settle() {
    if (!pending || !listRef) return;
    if (!heights.has(pending.chapter)) return;
    if (pending.anchor || pending.blockId) {
      if (!layouts.has(pending.chapter)) return;
    }
    if (viewportHeight <= 0 && pending.fraction > 0 && !pending.anchor && !pending.blockId) return;
    const offset = offsetFor(pending.chapter, pending);
    if (offset === null) return;
    const { chapter } = pending;
    pending = null;
    listRef.scrollToIndex({
      index: chapter,
      viewOffset: offset,
      animated: false,
    });
    scheduleMeasure(80);
  }

  function place(target: PendingPlace) {
    pending = target;
    lastPlace = target;
    if (!listRef) return;
    if (heights.has(target.chapter)) {
      settle();
      return;
    }
    listRef.scrollToIndex({ index: target.chapter, viewOffset: 0, animated: false });
    if (target.fraction <= 0.001 && !target.anchor && !target.blockId) pending = null;
  }

  effect(() => {
    const request = props.jump();
    if (request.seq === lastSeq || disposed) return;
    lastSeq = request.seq;
    const placeTarget: PendingPlace = {
      chapter: request.chapter,
      fraction: clamp(request.fraction, 0, 1),
      ...(request.anchor ? { anchor: request.anchor } : {}),
      ...(request.target
        ? { blockId: request.target.blockId, blockOffset: request.target.blockOffset }
        : {}),
    };
    place(placeTarget);
    const timer = setTimeout(settle, 80);
    return () => clearTimeout(timer);
  });

  effect(() => {
    const settings = props.settings();
    const metrics = metricsOf(settings);
    if (metrics === lastMetrics || disposed) return;
    lastMetrics = metrics;
    heights.clear();
    layouts.clear();
    place(lastPlace);
  });

  // Web fonts arrived after opening: chapter heights changed.
  effect(() => {
    fontRevision();
    untracked(() => {
      heights.clear();
      layouts.clear();
      place(lastPlace);
    });
  });

  async function measure() {
    const ref = listRef;
    if (!ref || disposed || pending) return;
    const seq = lastSeq;
    const token = ++measureToken;
    let position: { index: number; offset: number } | null = null;
    try {
      position = await ref.measureScrollPosition();
    } catch {
      return;
    }
    if (!position || disposed || seq !== lastSeq || token !== measureToken || pending) return;
    scrollAnchor.set({
      index: position.index,
      offset: position.offset,
      scrollY: scrollY(),
    });
    props.source.ensure(position.index);
    props.source.ensure(position.index + 1);
    if (position.index > 0) props.source.ensure(position.index - 1);
    const layout = layouts.get(position.index);
    const height = heights.get(position.index) ?? 0;
    if (height > 0) {
      const inner = layout ? layout.height : height;
      const y = clamp(position.offset - ROW_PADDING_TOP, 0, Math.max(1, inner));
      const fraction = clamp(y / Math.max(1, inner), 0, 1);
      lastPlace = { chapter: position.index, fraction };
      props.onPosition({ chapter: position.index, fraction });
    } else {
      lastPlace = { chapter: position.index, fraction: 0 };
      props.onPosition({ chapter: position.index });
    }
  }

  function scheduleMeasure(delay: number) {
    if (measureTimer !== undefined) clearTimeout(measureTimer);
    measureTimer = setTimeout(() => {
      measureTimer = undefined;
      void measure();
    }, delay);
  }

  mountTimer = setTimeout(() => {
    mountTimer = undefined;
    settle();
    scheduleMeasure(0);
  }, 120);

  cleanup(() => {
    disposed = true;
    measureToken += 1;
    if (measureTimer !== undefined) clearTimeout(measureTimer);
    if (mountTimer !== undefined) clearTimeout(mountTimer);
  });

  function heightOfChapter(index: number): number {
    const measured = heights.get(index);
    if (measured && measured > 0) return measured;
    const layout = layouts.get(index);
    if (layout) return layout.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM;
    return 1200;
  }

  /** The visible y range inside a chapter row, with an overscan margin. */
  function windowFor(index: number): VisibleWindow {
    const anchor = scrollAnchor();
    if (!anchor) return "all";
    if (Math.abs(index - anchor.index) > 12) return "none";
    let relativeTop = -anchor.offset;
    if (index > anchor.index) {
      for (let at = anchor.index; at < index; at += 1) {
        relativeTop += heightOfChapter(at);
      }
    } else if (index < anchor.index) {
      for (let at = index; at < anchor.index; at += 1) {
        relativeTop -= heightOfChapter(at);
      }
    }
    const delta = scrollY() - anchor.scrollY;
    const top = -(relativeTop - delta);
    const height = Math.max(1, viewportHeightSig());
    const overscan = Math.max(320, Math.round(height * 0.8));
    return {
      top: top - overscan,
      bottom: top + height + overscan,
    };
  }

  return (
    <List
      keyboardDismissMode="interactive"
      ref={(node) => {
        listRef = node;
      }}
      class="flex-1"
      testID="reader-scroll"
      each={props.chapters}
      keyExtractor={(_item, index) => `${index}`}
      initialScrollIndex={start.chapter}
      contentInset={{ top: safeArea().top, bottom: safeArea().bottom }}
      estimatedItemSize={1200}
      onLayout={(event) => {
        const size = event.bounds.size;
        const widthChanged = lastWidth > 0 && Math.abs(size.width - lastWidth) > 0.5;
        lastWidth = size.width;
        viewportHeight = size.height;
        viewportHeightSig.set(Math.max(1, size.height));
        if (widthChanged) {
          heights.clear();
          layouts.clear();
          place(lastPlace);
        } else if (pending) {
          settle();
        }
      }}
      onScroll={(event: ScrollEvent) => {
        scrollY.set(event.offset.y);
        scheduleMeasure(MEASURE_DELAY);
      }}
      onScrollEnd={(event) => {
        if (event?.offset) scrollY.set(event.offset.y);
        scheduleMeasure(0);
      }}
    >
      {(chapter, index) => (
        <ChapterRow
          index={index()}
          chapter={chapter()}
          format={props.format}
          source={props.source}
          settings={props.settings}
          palette={props.palette}
          annotations={props.annotations}
          onHeight={(height) => {
            heights.set(index(), height);
            if (pending?.chapter === index()) settle();
          }}
          onLayoutReady={(layout) => {
            layouts.set(index(), layout);
            if (pending?.chapter === index()) settle();
          }}
          windowFor={windowFor}
          viewportHeight={viewportHeightSig}
          onImage={props.onImage}
          onSelection={props.onSelection}
          onHighlight={(chapterIndex) => props.onHighlight(chapterIndex)}
          onNote={(chapterIndex) => props.onNote(chapterIndex)}
          onLink={(url) => {
            const anchor = linkAnchor(url);
            if (isFragmentLink(url)) {
              props.onLink(index(), anchor);
              return;
            }
            const target = linkTarget(props.chapters, chapter(), url, resolvePath);
            if (target >= 0) props.onLink(target, anchor);
          }}
        />
      )}
    </List>
  );
}

/** One chapter of the list: its own continuous flow layout, measured in place. */
function ChapterRow(props: {
  index: number;
  chapter: ChapterInfo;
  format: BookFormat;
  source: ChapterSource;
  settings: Accessor<ReaderSettings>;
  palette: Accessor<Palette>;
  annotations: Accessor<BookAnnotation[]>;
  windowFor: (index: number) => VisibleWindow;
  viewportHeight: Accessor<number>;
  onHeight: (height: number) => void;
  onLayoutReady: (layout: FlowLayout) => void;
  onLink: (url: string) => void;
  onImage: (image: { src: string; alt?: string }) => void;
  onSelection: (selection: SelectionInfo) => void;
  onHighlight: (chapter: number) => void;
  onNote: (chapter: number) => void;
}) {
  const textWidth = signal(0);
  const imageRevision = signal(0);
  const measureRevision = signal(0);
  const imageSizes = new Map<string, ImageSize>();
  let activeSession: { key: string; value: FlowLayoutSession } | null = null;
  let requestList: MeasureRequest[] = [];
  let nextRequest = 0;
  let activeBatch: MeasureRequest[] = [];
  const measuredIds = new Set<string>();
  let disposed = false;
  let loadedSources = "";
  let measureFlush: number | undefined;
  let measureTimeout: number | undefined;
  cleanup(() => {
    disposed = true;
    if (measureFlush !== undefined) clearTimeout(measureFlush);
    if (measureTimeout !== undefined) clearTimeout(measureTimeout);
  });

  const html = computed(() => {
    props.source.revision();
    return props.source.text(props.index);
  });

  const styled = computed(() => {
    fontRevision();
    const raw = html();
    if (raw === undefined) return null;
    const width = Math.max(40, textWidth());
    const settings = props.settings();
    try {
      const unpacked = unpackChapterCss(chapterHtml(props.format, props.chapter.title, raw));
      const parsed = parseChapter(unpacked.html);
      const sheets = [
        ...unpacked.sheets,
        ...parsed.sources
          .filter((source): source is Extract<typeof source, { kind: "inline" }> => source.kind === "inline")
          .map((source) => source.text),
      ];
      return computeStyledChapter(
        parsed.root,
        sheets,
        {
          fontSize: settings.fontSize,
          lineHeight: settings.lineHeight,
          paragraphSpacing: settings.paragraphSpacing,
          fontFamily: settings.fontFamily,
        },
        props.palette(),
        {
          width,
          height: Math.max(200, props.viewportHeight() || 800),
          colorScheme: settings.theme === "dark" ? "dark" : "light",
        },
      );
    } catch {
      return null;
    }
  });

  effect(() => {
    const current = styled();
    if (!current) return;
    const sources = collectImageSources(current.body);
    const key = sources.join("|");
    const missing = sources.filter((src) => !imageSizes.has(src));
    if (missing.length === 0) {
      if (key !== loadedSources) loadedSources = key;
      return;
    }
    if (key === loadedSources) return;
    loadedSources = key;
    void loadImageSizes(missing, imageSizes).then(() => {
      if (!disposed) imageRevision.set(imageRevision() + 1);
    });
  });

  const buildResult = computed(() => {
    imageRevision();
    fontRevision();
    const current = styled();
    if (!current) return null;
    const width = textWidth();
    if (width < 40) return null;
    const settings = props.settings();
    const annotations = props.annotations();
    const imageLimits = readerImageLimits(
      width,
      Math.max(200, props.viewportHeight() || 800),
    );
    const flow = buildFlow(current.body, {
      width,
      settings,
      palette: props.palette(),
      annotations,
      chapter: props.index,
      imageSizes,
      maxImageWidth: imageLimits.maxWidth,
      maxImageHeight: imageLimits.maxHeight,
    });
    const key = `${props.index}|${html()?.length ?? 0}|${width}|${settings.fontSize}|${settings.lineHeight}|${settings.paragraphSpacing}|${settings.fontFamily ?? "book"}|${settings.theme}|${annotationSignature(annotations, props.index)}|${imageLimits.maxWidth}|${imageLimits.maxHeight}|${imageRevision()}|${fontRevision()}`;
    return { flow, key };
  });

  function refillActive(): MeasureRequest[] {
    const keep = activeBatch.filter((request) => !measuredIds.has(request.id));
    while (keep.length < MEASURE_ACTIVE && nextRequest < requestList.length) {
      const request = requestList[nextRequest];
      nextRequest += 1;
      if (!measuredIds.has(request.id)) keep.push(request);
    }
    activeBatch = keep;
    return activeBatch;
  }

  function resetSession(built: { flow: FlowBuild; key: string }) {
    activeSession = {
      key: built.key,
      value: createFlowLayoutSession(built.flow, props.settings()),
    };
    requestList = built.flow.measures;
    nextRequest = 0;
    measuredIds.clear();
    activeBatch = [];
    refillActive();
  }

  const activeRequests = computed<MeasureRequest[]>(() => {
    measureRevision();
    const built = buildResult();
    if (!built) return [];
    if (!activeSession || activeSession.key !== built.key) resetSession(built);
    if (activeSession!.value.complete()) return [];
    return refillActive().slice();
  });

  const layout = computed<FlowLayout | null>(() => {
    measureRevision();
    fontRevision();
    const built = buildResult();
    if (!built) {
      activeSession = null;
      return null;
    }
    if (!activeSession || activeSession.key !== built.key) resetSession(built);
    activeSession!.value.step();
    return activeSession!.value.snapshot();
  });

  const visibleItems = computed<LayoutPrimitive[] | null>(() => {
    const current = layout();
    if (!current) return null;
    const window = props.windowFor(props.index);
    if (window === "all") return current.primitives.slice();
    if (window === "none") return [];
    return primitivesInRange(current, window.top, window.bottom);
  });

  effect(() => {
    const current = layout();
    if (!current || current.partial) return;
    untracked(() => {
      props.onLayoutReady(current);
      props.onHeight(current.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM);
    });
  });

  effect(() => {
    const requests = activeRequests();
    if (measureTimeout !== undefined) {
      clearTimeout(measureTimeout);
      measureTimeout = undefined;
    }
    if (requests.length === 0 || disposed) return;
    measureTimeout = setTimeout(() => {
      measureTimeout = undefined;
      if (disposed) return;
      activeSession?.value.finish();
      measureRevision.set(measureRevision() + 1);
    }, 4000);
  });

  effect(() => {
    props.source.ensure(props.index);
  });

  return (
    <View
      testID={`chapter-row-${props.index}`}
      style={{
        paddingHorizontal: clamp(props.settings().pageMargin, 8, 48),
        paddingTop: ROW_PADDING_TOP,
        paddingBottom: ROW_PADDING_BOTTOM,
      }}
      onLayout={(event) => {
        if (html() === undefined) return;
        const width = event.bounds.size.width;
        const margin = clamp(props.settings().pageMargin, 8, 48);
        const inner = Math.max(1, width - margin * 2);
        if (Math.abs(inner - textWidth()) > 0.5) textWidth.set(inner);
        const current = layout();
        if (current === null || current.partial) return;
        if (event.bounds.size.height > 0) {
          // Keep the parent's height map in sync with native row layout.
          props.onHeight(event.bounds.size.height);
        }
      }}
    >
      {html() === undefined ? (
        <View style={{ height: 600 }} />
      ) : layout() && textWidth() > 0 && (!layout()!.partial || layout()!.primitives.length > 0) ? (
        <View
          testID={`chapter-select-${props.index}`}
          selectable
          selectionMenu={[
            { label: "高亮", onSelect: () => props.onHighlight(props.index) },
            { label: "笔记", onSelect: () => props.onNote(props.index) },
          ]}
          onSelectionChange={(event) =>
            props.onSelection({
              chapter: props.index,
              text: event.text,
              start: event.start ?? null,
            })
          }
        >
          <FlowScrollView
            layout={layout()!}
            items={visibleItems()}
            palette={props.palette()}
            handlers={{
              onLink: props.onLink,
              onImage: props.onImage,
            }}
          />
        </View>
      ) : (
        <View style={{ height: 1200 }} />
      )}
      <View
        style={{
          position: "absolute",
          left: -20000,
          top: 0,
          opacity: 0,
        }}
      >
        <Each
          of={activeRequests()}
          key={(request) => `${buildResult()?.key ?? ""}:${request.id}`}
        >
          {(request) => (
            <MeasureFlowText
              version={buildResult()?.key ?? 0}
              request={request()}
              palette={props.palette()}
              onMeasure={(version, id, result) => {
                const key = String(version);
                if (!activeSession || activeSession.key !== key) return;
                measuredIds.add(id);
                activeSession.value.setMeasure(id, result);
                if (disposed || measureFlush !== undefined) return;
                measureFlush = setTimeout(() => {
                  measureFlush = undefined;
                  if (disposed) return;
                  refillActive();
                  measureRevision.set(measureRevision() + 1);
                }, 0);
              }}
            />
          )}
        </Each>
      </View>
    </View>
  );
}
