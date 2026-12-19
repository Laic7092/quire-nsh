// Seamless reading: every chapter is one row of a virtualized list, so the
// text runs from chapter to chapter without a break and only the rows near
// the viewport are rendered (and measured) — never the whole book.

import {
  cleanup,
  computed,
  effect,
  List,
  safeArea,
  View,
  type Accessor,
  type ListRef,
  type ScrollEvent,
} from "nsh";
import { TextView } from "nsh/base";
import { resolvePath } from "./text";
import {
  chapterHtml,
  clamp,
  linkTarget,
  readingStyles,
  type ChapterSource,
  type JumpRequest,
  type PositionReport,
} from "./reading";
import {
  decorateDocument,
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
  onLink: (chapter: number) => void;
  onImage: (image: { src: string; alt?: string }) => void;
  onSelection: (selection: SelectionInfo) => void;
  onHighlight: (chapter: number) => void;
  onNote: (chapter: number) => void;
}

const MEASURE_DELAY = 120;

function metricsOf(settings: ReaderSettings): string {
  return `${settings.fontSize}/${settings.lineHeight}/${settings.pageMargin}/${settings.paragraphSpacing}`;
}

export function SeamlessReader(props: SeamlessProps) {
  const heights = new Map<number, number>();
  let listRef: ListRef | null = null;
  const start = props.start();
  let lastSeq = props.jump().seq;
  let lastPlace = { chapter: start.chapter, fraction: clamp(start.fraction, 0, 1) };
  let lastMetrics = metricsOf(props.settings());
  let lastWidth = 0;
  let viewportHeight = 0;
  let measureTimer: number | undefined;
  let mountTimer: number | undefined;
  let disposed = false;

  // Where the list should go once the row that holds it has a height: `null`
  // when it is already there (or the place is the chapter's start).
  let pending: { chapter: number; fraction: number } | null =
    start.fraction > 0.001
      ? { chapter: start.chapter, fraction: clamp(start.fraction, 0, 1) }
      : null;

  function settle() {
    if (!pending || !listRef) return;
    const height = heights.get(pending.chapter);
    if (height === undefined || height <= 0) return;
    if (viewportHeight <= 0 && pending.fraction > 0) return;
    const { chapter, fraction } = pending;
    pending = null;
    const scrollable = Math.max(0, height - viewportHeight);
    listRef.scrollToIndex({
      index: chapter,
      viewOffset: -Math.round(clamp(fraction, 0, 1) * scrollable),
      animated: false,
    });
  }

  function place(target: { chapter: number; fraction: number }) {
    pending = target;
    if (!listRef) return;
    if (heights.has(target.chapter)) {
      settle();
      return;
    }
    listRef.scrollToIndex({ index: target.chapter, viewOffset: 0, animated: false });
    if (target.fraction <= 0.001) pending = null;
  }

  effect(() => {
    const request = props.jump();
    if (request.seq === lastSeq || disposed) return;
    lastSeq = request.seq;
    place({ chapter: request.chapter, fraction: clamp(request.fraction, 0, 1) });
    // The row may only get its height after the list lays it out.
    const timer = setTimeout(settle, 80);
    return () => clearTimeout(timer);
  });

  // A new font size or line height reflows every chapter: the heights
  // measured for the old one would put a jump at the wrong place.
  effect(() => {
    const settings = props.settings();
    const metrics = metricsOf(settings);
    if (metrics === lastMetrics || disposed) return;
    lastMetrics = metrics;
    heights.clear();
    place(lastPlace);
  });

  async function measure() {
    const ref = listRef;
    if (!ref || disposed) return;
    const seq = lastSeq;
    let position: { index: number; offset: number } | null = null;
    try {
      position = await ref.measureScrollPosition();
    } catch {
      return;
    }
    // A jump asked for another place while this was measured: its answer is stale.
    if (!position || disposed || seq !== lastSeq) return;
    // The chapters on either side are read now, so scrolling into them has no blank.
    props.source.ensure(position.index);
    props.source.ensure(position.index + 1);
    if (position.index > 0) props.source.ensure(position.index - 1);
    const height = heights.get(position.index) ?? 0;
    if (height > 0) {
      const scrollable = Math.max(1, height - viewportHeight);
      const fraction = clamp(position.offset / scrollable, 0, 1);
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
    if (measureTimer !== undefined) clearTimeout(measureTimer);
    if (mountTimer !== undefined) clearTimeout(mountTimer);
  });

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
        if (widthChanged) {
          // The text reflowed to the new width: every measured height is stale.
          heights.clear();
          place(lastPlace);
        } else if (pending) {
          settle();
        }
      }}
      onScroll={(_event: ScrollEvent) => scheduleMeasure(MEASURE_DELAY)}
      onScrollEnd={() => scheduleMeasure(0)}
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
          onImage={props.onImage}
          onSelection={props.onSelection}
          onHighlight={(chapterIndex) => props.onHighlight(chapterIndex)}
          onNote={(chapterIndex) => props.onNote(chapterIndex)}
          onLink={(url) => {
            const target = linkTarget(props.chapters, chapter(), url, resolvePath);
            if (target >= 0) props.onLink(target);
          }}
        />
      )}
    </List>
  );
}

/** One chapter of the list, its text asked for when the list mounts the row. */
function ChapterRow(props: {
  index: number;
  chapter: ChapterInfo;
  format: BookFormat;
  source: ChapterSource;
  settings: Accessor<ReaderSettings>;
  palette: Accessor<Palette>;
  annotations: Accessor<BookAnnotation[]>;
  onHeight: (height: number) => void;
  onLink: (url: string) => void;
  onImage: (image: { src: string; alt?: string }) => void;
  onSelection: (selection: SelectionInfo) => void;
  onHighlight: (chapter: number) => void;
  onNote: (chapter: number) => void;
}) {
  const html = computed(() => {
    props.source.revision();
    return props.source.text(props.index);
  });
  const document = computed(() => {
    const raw = html();
    if (raw === undefined) return null;
    try {
      const parsed = TextView.parseHtml(
        chapterHtml(props.format, props.chapter.title, raw),
      );
      return decorateDocument(parsed, props.annotations(), props.index);
    } catch {
      return { blocks: [] };
    }
  });

  effect(() => {
    props.source.ensure(props.index);
  });

  return (
    <View
      testID={`chapter-row-${props.index}`}
      style={{
        paddingHorizontal: clamp(props.settings().pageMargin, 8, 48),
        paddingTop: 24,
        paddingBottom: 40,
      }}
      onLayout={(event) => {
        // A placeholder row must not pass for the chapter's real height.
        if (html() === undefined) return;
        if (event.bounds.size.height > 0) props.onHeight(event.bounds.size.height);
      }}
    >
      {html() === undefined ? (
        <View style={{ height: 1200 }} />
      ) : (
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
          <TextView
            class="w-full"
            document={document()}
            selectable
            links="open"
            styles={readingStyles(props.settings(), props.palette())}
            onLinkPress={(event) => props.onLink(event.url)}
            onImagePress={(event) => props.onImage(event.image)}
          />
        </View>
      )}
    </View>
  );
}
