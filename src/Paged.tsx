// Paged reading: one chapter in a scroll view whose height is a whole number
// of text lines, snapping a page at a time. The page count comes from the
// height the chapter's text laid out to, so only the current chapter is ever
// rendered — never the rest of the book.

import {
  cleanup,
  computed,
  effect,
  Scroll,
  signal,
  View,
  type Accessor,
  type ScrollEvent,
  type ScrollRef,
} from "nsh";
import { TextView } from "nsh/base";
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
  chapters: ChapterInfo[];
  source: ChapterSource;
  format: BookFormat;
  /** Where to open: read once, when the view is made. */
  start: Accessor<{ chapter: number; fraction: number }>;
  jump: Accessor<JumpRequest>;
  settings: Accessor<ReaderSettings>;
  palette: Accessor<Palette>;
  onPosition: (position: PositionReport) => void;
  onPageInfo: (page: number, pages: number) => void;
  onLink: (chapter: number) => void;
  register: (api: PagedApi | null) => void;
}

/** Room above and below the page strip, outside the text's own box. */
const PAGE_INSET = 10;

export function PagedReader(props: PagedProps) {
  const start = props.start();
  const chapter = signal(
    clamp(Math.round(start.chapter), 0, Math.max(0, props.chapters.length - 1)),
  );
  const areaHeight = signal(0);
  const contentHeight = signal(0);
  const page = signal(0);

  const lineHeight = computed(() => lineHeightOf(props.settings()));
  const pageHeight = computed(() => {
    const height = areaHeight();
    const line = lineHeight();
    if (height <= 0 || line <= 0) return 0;
    const lines = Math.max(1, Math.floor((height - PAGE_INSET * 2) / line));
    return lines * line;
  });
  const pages = computed(() => {
    const height = contentHeight();
    const step = pageHeight();
    if (height <= 0 || step <= 0) return 1;
    return Math.max(1, Math.ceil(height / step));
  });
  /** The blank below the last line that fills the last page. */
  const filler = computed(() => {
    const height = contentHeight();
    const step = pageHeight();
    if (height <= 0 || step <= 0) return 0;
    return Math.max(0, pages() * step - height);
  });
  const html = computed(() => {
    props.source.revision();
    return props.source.text(chapter());
  });
  const title = computed(() => props.chapters[chapter()]?.title ?? "");
  const styles = computed(() => readingStyles(props.settings(), props.palette()));

  effect(() => {
    const index = chapter();
    props.source.ensure(index);
    props.source.ensure(index + 1);
    if (index > 0) props.source.ensure(index - 1);
  });

  let scrollRef: ScrollRef | null = null;
  let lastSeq = props.jump().seq;
  let lastFraction = clamp(start.fraction, 0, 1);
  // The place the reader asked for, kept until the chapter's text is laid out.
  // Until then a scroll event at the old offset must not overwrite it.
  let restore: number | null = lastFraction;
  let lastSent = -1;
  let snapTimer: number | undefined;
  let jumpTimer: number | undefined;
  let disposed = false;

  function reportPage(index: number) {
    props.onPageInfo(index, pages());
  }

  function snap() {
    if (!scrollRef || disposed) return;
    const step = pageHeight();
    const height = contentHeight();
    if (step <= 0 || height <= 0) return;
    const total = Math.max(1, Math.ceil(height / step));
    const fraction = restore ?? lastFraction;
    const target =
      total <= 1 ? 0 : clamp(Math.round(fraction * (total - 1)), 0, total - 1);
    if (target !== page()) page.set(target);
    reportPage(target);
    scrollRef.scrollTo({ y: target * step, animated: false });
    lastFraction = total > 1 ? target / (total - 1) : 0;
    lastSent = lastFraction;
    restore = null;
  }

  function requestSnap() {
    if (snapTimer !== undefined) clearTimeout(snapTimer);
    snapTimer = setTimeout(() => {
      snapTimer = undefined;
      snap();
    }, 40);
  }

  function onScrollEvent(event: ScrollEvent) {
    const step = pageHeight();
    const height = contentHeight();
    if (step <= 0 || height <= 0) return;
    const y = Math.max(0, event.offset.y);
    const total = Math.max(1, Math.ceil(height / step));
    const index = clamp(Math.round(y / step), 0, total - 1);
    if (index !== page()) {
      page.set(index);
      reportPage(index);
    }
    if (restore === null) {
      lastFraction = total > 1 ? index / (total - 1) : 0;
      if (Math.abs(lastFraction - lastSent) > 0.002) {
        lastSent = lastFraction;
        props.onPosition({ chapter: chapter(), fraction: lastFraction });
      }
    }
  }

  // The text reflowed (another font or line height, a resize, an image that
  // loaded): keep the same place, rounded to a page.
  effect(() => {
    areaHeight();
    lineHeight();
    contentHeight();
    requestSnap();
  });

  effect(() => {
    const request = props.jump();
    if (request.seq === lastSeq || disposed) return;
    lastSeq = request.seq;
    chapter.set(clamp(Math.round(request.chapter), 0, Math.max(0, props.chapters.length - 1)));
    lastFraction = clamp(request.fraction, 0, 1);
    restore = lastFraction;
    lastSent = -1;
    contentHeight.set(0);
    page.set(0);
    props.onPageInfo(0, 1);
    if (jumpTimer !== undefined) clearTimeout(jumpTimer);
    jumpTimer = setTimeout(() => {
      jumpTimer = undefined;
      scrollRef?.scrollTo({ y: 0, animated: false });
      requestSnap();
    }, 30);
  });

  function onContentLayout(height: number) {
    if (height <= 0 || Math.abs(height - contentHeight()) < 1) return;
    contentHeight.set(height);
  }

  function next(): boolean {
    const step = pageHeight();
    if (step <= 0) return false;
    if (page() >= pages() - 1) return false;
    scrollRef?.scrollTo({ y: (page() + 1) * step, animated: true });
    return true;
  }

  function prev(): boolean {
    const step = pageHeight();
    if (step <= 0 || page() <= 0) return false;
    scrollRef?.scrollTo({ y: (page() - 1) * step, animated: true });
    return true;
  }

  props.register({ next, prev });

  cleanup(() => {
    disposed = true;
    props.register(null);
    if (snapTimer !== undefined) clearTimeout(snapTimer);
    if (jumpTimer !== undefined) clearTimeout(jumpTimer);
  });

  return (
    <View
      class="flex-1"
      style={{ paddingVertical: PAGE_INSET, paddingHorizontal: 22, justifyContent: "center" }}
      onLayout={(event) => {
        const height = event.bounds.size.height;
        if (Math.abs(height - areaHeight()) > 0.5) areaHeight.set(height);
      }}
    >
      <Scroll
        ref={(node) => {
          scrollRef = node;
        }}
        testID="reader-scroll"
        style={{ height: pageHeight() }}
        scrollbar={false}
        pagingEnabled
        bounces={false}
        scrollEventThrottle={32}
        onScroll={onScrollEvent}
        onScrollEnd={requestSnap}
      >
        {html() === undefined ? null : (
          <TextView
            class="w-full"
            testID="page-text"
            html={chapterHtml(props.format, title(), html() ?? "")}
            selectable
            styles={styles()}
            onLayout={(event) => onContentLayout(event.bounds.size.height)}
            onLinkPress={(event) => {
              const target = linkTarget(
                props.chapters,
                props.chapters[chapter()],
                event.url,
                resolvePath,
              );
              if (target >= 0) props.onLink(target);
            }}
          />
        )}
        <View style={{ height: filler() }} />
      </Scroll>
    </View>
  );
}
