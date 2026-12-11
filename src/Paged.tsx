// Paged reading: the chapter split into native pages, one screen wide, in a
// horizontal scroll view that stops at each page. `TextView` has no
// multi-column layout, so `paginate.ts` measures blocks and inline runs into
// pages once per chapter, size and type settings.

import {
  cleanup,
  computed,
  effect,
  List,
  signal,
  Text,
  View,
  type Accessor,
  type ListRef,
  type ScrollEvent,
} from "nsh";
import { TextView, type TextViewDocument } from "nsh/base";
import { paginateDocument, type PaginatedDocument } from "./paginate";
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
  onImage: (image: { src: string; alt?: string }) => void;
  /** A swipe or a scroll turned the page: hide the chrome. */
  onTurn: () => void;
  register: (api: PagedApi | null) => void;
}

/** Room around the page's text, inside one screen-wide page. */
const PAGE_INSET = 10;

interface PageEntry {
  id: number;
  document: PaginatedDocument;
}

/** The page's document without the app-only `paragraphGap` field. */
function textDocument(document: PaginatedDocument): TextViewDocument {
  if (document.paragraphGap === undefined) return document;
  const { paragraphGap: _gap, ...rest } = document;
  return rest;
}

export function PagedReader(props: PagedProps) {
  const start = props.start();
  const chapter = signal(
    clamp(Math.round(start.chapter), 0, Math.max(0, props.chapters.length - 1)),
  );
  const areaWidth = signal(0);
  const areaHeight = signal(0);
  const page = signal(0);
  const entries = signal<PageEntry[]>([]);
  const building = signal(false);
  const measureEntry = signal<{ version: number; document: TextViewDocument } | null>(null);
  let measureVersion = 0;
  const rebuild = signal(0);

  const sideMargin = computed(() => clamp(props.settings().pageMargin, 8, 48));
  const textWidth = computed(() => Math.max(1, areaWidth() - sideMargin() * 2));
  const pageHeight = computed(() => Math.max(1, areaHeight()));
  const bodyLine = computed(() => lineHeightOf(props.settings()));
  // The page's type area is a whole number of body lines (ebook-engine's
  // `grid_height`): the bottom line never lands in the line grid's remainder.
  const textHeight = computed(() => {
    const available = Math.max(1, pageHeight() - PAGE_INSET * 2);
    const line = bodyLine();
    const rows = Math.floor(available / line);
    return rows > 0 ? rows * line : available;
  });
  const title = computed(() => props.chapters[chapter()]?.title ?? "");
  const styles = computed(() => readingStyles(props.settings(), props.palette()));

  effect(() => {
    const index = chapter();
    props.source.ensure(index);
    props.source.ensure(index + 1);
    if (index > 0) props.source.ensure(index - 1);
  });

  let scrollRef: ListRef | null = null;
  let lastSeq = props.jump().seq;
  let restoreFraction: number | null = clamp(start.fraction, 0, 1);
  let lastFraction = clamp(start.fraction, 0, 1);
  let lastSent = -1;
  let pendingScroll = false;
  let disposed = false;
  let buildToken = 0;
  let paginationKey = "";
  let nextPageId = 1;
  let pendingMeasure: {
    version: number;
    resolve: (height: number) => void;
    timer: number;
  } | null = null;
  const cache = new Map<string, PaginatedDocument[]>();

  function reportPage(index: number, total = entries().length) {
    props.onPageInfo(index, Math.max(1, total));
  }

  /** The measuring view: one text view offscreen, its height read after each document. */
  function measure(document: TextViewDocument): Promise<number> {
    return new Promise((resolve) => {
      if (pendingMeasure) {
        clearTimeout(pendingMeasure.timer);
        pendingMeasure.resolve(0);
      }
      const version = ++measureVersion;
      const timer = setTimeout(() => {
        if (pendingMeasure?.timer === timer) {
          pendingMeasure = null;
          resolve(0);
        }
      }, 3000);
      pendingMeasure = { version, resolve, timer };
      measureEntry.set({ version, document });
    });
  }

  function onMeasureLayout(version: number, event: { bounds: { size: { height: number } } }) {
    const pending = pendingMeasure;
    if (!pending || pending.version !== version) return;
    pendingMeasure = null;
    clearTimeout(pending.timer);
    pending.resolve(event.bounds.size.height);
  }

  function applyPages(list: PaginatedDocument[]) {
    if (disposed) return;
    const previous = entries().length;
    const previousPage = page();
    const wanted = restoreFraction ?? (previous > 1 ? previousPage / (previous - 1) : lastFraction);
    const base = nextPageId;
    nextPageId += list.length;
    entries.set(list.map((document, index) => ({ id: base + index, document })));
    building.set(false);
    const total = list.length;
    const target =
      total <= 1 ? 0 : clamp(Math.round(wanted * (total - 1)), 0, total - 1);
    page.set(target);
    restoreFraction = null;
    lastFraction = total > 1 ? target / (total - 1) : 0;
    reportPage(target, total);
    pendingScroll = true;
    if (Math.abs(lastFraction - lastSent) > 0.002) {
      lastSent = lastFraction;
      props.onPosition({ chapter: chapter(), fraction: lastFraction });
    }
  }

  // The chapter's text, its size, or the type settings changed: paginate.
  effect(() => {
    rebuild();
    props.source.revision();
    const index = chapter();
    const raw = props.source.text(index);
    const width = textWidth();
    const height = textHeight();
    const settings = props.settings();
    if (!raw || width < 40 || height < 40) return;

    const key = `${index}|${raw.length}|${Math.round(width)}|${Math.round(height)}|${settings.fontSize}|${settings.lineHeight}|${settings.pageMargin}|${settings.paragraphSpacing}`;
    if (key === paginationKey) return;
    paginationKey = key;
    props.onPageInfo(page(), Math.max(1, entries().length));

    const cached = cache.get(key);
    if (cached) {
      applyPages(cached);
      return;
    }

    const token = ++buildToken;
    building.set(true);
    let document: TextViewDocument;
    try {
      document = TextView.parseHtml(chapterHtml(props.format, title(), raw));
    } catch {
      document = { blocks: [] };
    }
    void paginateDocument(document, height, measure, {
      lineHeight: bodyLine(),
      orphans: 2,
      widows: 2,
      flushBottom: true,
    })
      .then((list) => {
        if (token !== buildToken || disposed) return;
        if (cache.size > 24) cache.clear();
        cache.set(key, list);
        applyPages(list);
      })
      .catch(() => {
        if (token !== buildToken || disposed) return;
        building.set(false);
        entries.set([]);
      });
  });

  // A position asked for from outside (a TOC pick, a chapter edge).
  effect(() => {
    const request = props.jump();
    if (request.seq === lastSeq || disposed) return;
    lastSeq = request.seq;
    chapter.set(clamp(Math.round(request.chapter), 0, Math.max(0, props.chapters.length - 1)));
    restoreFraction = clamp(request.fraction, 0, 1);
    lastFraction = restoreFraction;
    lastSent = -1;
    page.set(0);
    paginationKey = "";
    rebuild.set(rebuild() + 1);
  });

  // When pages arrive, put the wanted one under the viewport without animating.
  effect(() => {
    const list = entries();
    const index = page();
    if (list.length === 0 || !scrollRef || !pendingScroll) return;
    pendingScroll = false;
    scrollRef.scrollToOffset({ offset: index * areaWidth(), animated: false });
  });

  function onScrollEvent(event: ScrollEvent) {
    const width = areaWidth();
    const total = entries().length;
    if (width <= 0 || total === 0) return;
    const index = clamp(Math.round(event.offset.x / width), 0, total - 1);
    if (index !== page()) {
      page.set(index);
      reportPage(index, total);
    }
    const fraction = total > 1 ? index / (total - 1) : 0;
    if (Math.abs(fraction - lastFraction) > 0.002) {
      lastFraction = fraction;
      if (Math.abs(fraction - lastSent) > 0.002) {
        lastSent = fraction;
        props.onPosition({ chapter: chapter(), fraction });
      }
    }
  }

  function onScrollEnd(event: { offset: { x: number } }) {
    const width = areaWidth();
    const total = entries().length;
    if (width <= 0 || total === 0) return;
    const index = clamp(Math.round(event.offset.x / width), 0, total - 1);
    scrollRef?.scrollToOffset({ offset: index * width, animated: true });
  }

  function next(): boolean {
    const total = entries().length;
    if (total === 0 || page() >= total - 1) return false;
    scrollRef?.scrollToOffset({ offset: (page() + 1) * areaWidth(), animated: true });
    return true;
  }

  function prev(): boolean {
    if (entries().length === 0 || page() <= 0) return false;
    scrollRef?.scrollToOffset({ offset: (page() - 1) * areaWidth(), animated: true });
    return true;
  }

  props.register({ next, prev });

  cleanup(() => {
    disposed = true;
    props.register(null);
    if (pendingMeasure) {
      clearTimeout(pendingMeasure.timer);
      pendingMeasure.resolve(0);
      pendingMeasure = null;
    }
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
        <List
          ref={(node) => {
            scrollRef = node;
          }}
          testID="reader-scroll"
          class="flex-1"
          horizontal
          pagingEnabled
          bounces={false}
          scrollbar={false}
          estimatedItemSize={Math.max(1, areaWidth())}
          each={entries()}
          keyExtractor={(entry) => String(entry.id)}
          scrollEventThrottle={32}
          onScroll={onScrollEvent}
          onScrollEnd={onScrollEnd}
          onScrollDragStart={() => props.onTurn()}
        >
          {(entry, index) => (
            <View
              style={{
                width: Math.max(1, areaWidth()),
                height: pageHeight(),
                paddingHorizontal: sideMargin(),
                paddingVertical: PAGE_INSET,
                overflow: "hidden",
              }}
            >
              <TextView
                class="w-full"
                testID={index() === page() ? "page-text" : undefined}
                document={textDocument(entry().document)}
                selectable
                links="open"
                styles={
                  entry().document.paragraphGap
                    ? readingStyles(
                        props.settings(),
                        props.palette(),
                        entry().document.paragraphGap,
                      )
                    : styles()
                }
                style={{ height: textHeight() }}
                onLinkPress={(event) => {
                  const target = linkTarget(
                    props.chapters,
                    props.chapters[chapter()],
                    event.url,
                    resolvePath,
                  );
                  if (target >= 0) props.onLink(target);
                }}
                onImagePress={(event) => props.onImage(event.image)}
              />
            </View>
          )}
        </List>
      </If>

      {/* Its height is the page's: never shown, laid out once per candidate. */}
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
          of={measureEntry() ? [measureEntry()!] : []}
          key={(entry) => entry.version}
        >
          {(entry) => (
            <TextView
              class="w-full"
              document={entry().document}
              styles={styles()}
              onLayout={(event) => onMeasureLayout(entry().version, event)}
            />
          )}
        </Each>
      </View>
    </View>
  );
}
