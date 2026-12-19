// One book: the text itself (seamless, chapter after chapter, or a page at a
// time), the table of contents, the reading settings, and the place the
// reader left off.

import {
  cleanup,
  Clipboard,
  computed,
  effect,
  Image,
  Keyboard,
  lifecycle,
  List,
  openUrl,
  safeArea,
  Scroll,
  setColorScheme,
  signal,
  Text,
  untracked,
  View,
  type Accessor,
  type ImageAsset,
  type ViewStyle,
} from "nsh";
import { Input } from "nsh/base";
import bookmarkIcon from "./icons/bookmark.svg";
import checkIcon from "./icons/check.svg";
import closeIcon from "./icons/close.svg";
import backIcon from "./icons/back.svg";
import plusIcon from "./icons/plus.svg";
import searchIcon from "./icons/search.svg";
import settingsIcon from "./icons/settings.svg";
import tocIcon from "./icons/toc.svg";
import {
  loadAnnotations,
  newAnnotationId,
  saveAnnotations,
  type BookAnnotation,
  type SelectionInfo,
} from "./annotations";
import { IconButton } from "./ui/IconButton";
import { CenterDialog, FullscreenDialog } from "./ui/Overlay";
import { Page } from "./ui/Page";
import { Sheet } from "./ui/Sheet";
import { glassSurface, glassTintSurface, isMobile } from "./ui/surface";
import { ReaderSettingsPanel } from "./reader/ReaderSettings";
import { PagedView, ScrollView } from "quire-reader";
import {
  clamp,
  externalUrl,
  isExternalLink,
  linkDestination,
  type ChapterSource,
  type JumpRequest,
  type PositionReport,
  type SearchTarget,
} from "./reading";
import { searchBook, type SearchHit, type SearchSnapshot } from "./search";
import { loadChapter, loadFontBytes } from "./store";
import { fontRevision, registerBookFonts } from "./fonts";
import { recordReading } from "./stats";
import { PALETTES } from "./theme";
import type {
  BookMeta,
  BookText,
  ReaderSettings,
  ReaderTheme,
  ReadingProgress,
} from "./types";

function snippetParts(hit: SearchHit): { text: string; match: boolean }[] {
  const parts: { text: string; match: boolean }[] = [];
  let cursor = 0;
  for (const range of hit.ranges) {
    const start = Math.max(cursor, Math.min(hit.snippet.length, range.start));
    const end = Math.max(start, Math.min(hit.snippet.length, range.end));
    if (start > cursor) parts.push({ text: hit.snippet.slice(cursor, start), match: false });
    if (end > start) parts.push({ text: hit.snippet.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < hit.snippet.length) {
    parts.push({ text: hit.snippet.slice(cursor), match: false });
  }
  return parts;
}

export interface ReaderProps {
  meta: BookMeta;
  content: BookText;
  initial: ReadingProgress;
  /** The chapter the reader opens on, already read from the store. */
  initialHtml?: string;
  settings: Accessor<ReaderSettings>;
  onSettings: (settings: ReaderSettings) => void;
  onProgress: (progress: ReadingProgress) => void;
  onBack: () => void;
  /** The system popped the page (a swipe back or the back key), already handled by the stack. */
  onDismiss: () => void;
}

export function Reader(props: ReaderProps) {
  const chapterCount = props.content.chapters.length;
  const startChapter = clamp(Math.round(props.initial.chapter), 0, chapterCount - 1);

  const chapter = signal(startChapter);
  const fraction = signal(clamp(props.initial.fraction, 0, 1));
  const jump = signal<JumpRequest>({ chapter: startChapter, fraction: fraction(), seq: 0 });
  const pagedTap = signal<{ seq: number; x: number }>({ seq: 0, x: 0 });
  const tocOpen = signal(false);
  const settingsOpen = signal(false);
  const annotations = signal<BookAnnotation[]>([]);
  const annotationRevision = signal(0);
  const selection = signal<SelectionInfo | null>(null);
  const notesOpen = signal(false);
  const searchOpen = signal(false);
  const searchQuery = signal("");
  const searchResults = signal<SearchHit[]>([]);
  const searching = signal(false);
  const searchProgress = signal<{ searched: number; total: number } | null>(null);
  const searchTotal = signal(0);
  const searchTruncated = signal(false);
  const searchUnavailable = signal(0);
  const searchFailed = signal(0);
  const searchStopped = signal(false);
  const searchError = signal("");
  const searchRan = signal(false);
  const searchDisplayLimit = signal(80);
  const searchMark = signal<BookAnnotation | null>(null);
  let searchToken = 0;
  let searchTimer: number | undefined;
  const noteOpen = signal(false);
  const noteDraft = signal("");
  const noteTarget = signal<SelectionInfo | null>(null);
  const preview = signal<{ src: string; alt?: string } | null>(null);
  const viewerHeight = signal(0);
  const linkMenu = signal<{
    chapter: number;
    url: string;
    destination: { chapter: number; anchor?: string } | null;
  } | null>(null);
  const linkNotice = signal<string | null>(null);
  // Immersive reading: one tap on the text brings the chrome back.
  const chrome = signal(true);
  const surfaceWidth = signal(0);
  // A press on a link must not also turn the page or toggle the chrome.
  let tapSuppressedUntil = 0;

  // Chapter text arrives on demand: a row asks for it when the list shows it.
  const chapterTexts = new Map<number, string>();
  if (props.initialHtml !== undefined) chapterTexts.set(startChapter, props.initialHtml);
  const chapterPending = new Set<number>();
  const chapterRevision = signal(0);
  const source: ChapterSource = {
    revision: chapterRevision,
    text: (index) => chapterTexts.get(index),
    ensure: (index) => {
      if (chapterTexts.has(index) || chapterPending.has(index)) return;
      chapterPending.add(index);
      void loadChapter(props.meta.id, index)
        .then((html) => {
          chapterPending.delete(index);
          chapterTexts.set(index, html);
          chapterRevision.set(chapterRevision() + 1);
        })
        .catch(() => chapterPending.delete(index));
    },
  };

  // Register the book's embedded @font-face fonts once; a font arriving late
  // bumps the chapter source revision so layouts re-run with it.
  effect(() => {
    const fonts = props.content.fonts;
    if (!fonts || fonts.length === 0) return;
    let cancelled = false;
    void registerBookFonts(fonts, (key) => loadFontBytes(props.meta.id, key)).then(() => {
      if (!cancelled) chapterRevision.set(chapterRevision() + 1);
    });
    return () => {
      cancelled = true;
    };
  });

  const mode = computed(() => props.settings().mode);
  const palette = computed(() => PALETTES[props.settings().theme]);
  const overallPercent = computed(() => {
    const value = ((chapter() + fraction()) / chapterCount) * 100;
    return Math.min(100, Math.max(0, Math.round(value)));
  });
  const chapterTitle = computed(() => props.content.chapters[chapter()]?.title ?? "");
  const bookmarks = computed(() =>
    annotations()
      .filter((item) => item.kind === "bookmark")
      .sort((a, b) => a.chapter - b.chapter || a.fraction - b.fraction),
  );
  const marks = computed(() =>
    annotations()
      .filter((item) => item.kind === "highlight" || item.kind === "note")
      .sort((a, b) => a.chapter - b.chapter || a.fraction - b.fraction),
  );
  const bookmarkHere = computed(() =>
    annotations().some(
      (item) =>
        item.kind === "bookmark" &&
        item.chapter === chapter() &&
        Math.abs(item.fraction - fraction()) < 0.01,
    ),
  );

  const linkMenuTarget = computed(() => {
    const link = linkMenu();
    if (!link) return "";
    if (!link.destination) return link.url;
    const title =
      props.content.chapters[link.destination.chapter]?.title ||
      `第 ${link.destination.chapter + 1} 章`;
    return link.destination.anchor ? `${title} · #${link.destination.anchor}` : title;
  });
  const linkMenuCanOpen = computed(() => {
    const link = linkMenu();
    return !!link && (!!link.destination || isExternalLink(link.url));
  });
  const linkMenuOpenLabel = computed(() => {
    const link = linkMenu();
    return link?.destination ? "跳转到链接" : "打开链接";
  });

  const visibleSearchResults = computed(() =>
    searchResults().slice(0, searchDisplayLimit()),
  );
  // Search marks decorate the text like highlights, but never reach storage
  // or the bookmarks/notes list.
  const displayAnnotations = computed(() => {
    const mark = searchMark();
    return mark ? [...annotations(), mark] : annotations();
  });
  const searchSummary = computed(() => {
    const query = searchQuery().trim();
    if (!query) return "";
    if (searching()) {
      const progress = searchProgress();
      let text = progress ? `正在搜索 ${progress.searched}/${progress.total} 章…` : "正在搜索…";
      if (searchTotal() > 0) text += ` · 已找到 ${searchTotal()} 处`;
      return text;
    }
    if (!searchRan()) return "";
    if (searchError()) return searchError();
    const total = searchTotal();
    if (searchStopped()) {
      return total > 0 ? `已停止，找到 ${total} 处结果` : "已停止搜索";
    }
    let text = total > 0 ? `${total} 处结果` : "没有找到";
    if (searchTruncated()) {
      text += `（仅保留前 ${searchResults().length} 条）`;
    }
    if (searchUnavailable() > 0) text += ` · ${searchUnavailable()} 章未收录`;
    if (searchFailed() > 0) text += ` · ${searchFailed()} 章读取失败`;
    return text;
  });

  const chaptersTextJson = computed(() => {
    chapterRevision();
    const map: Record<string, string> = {};
    for (const [index, html] of chapterTexts) map[String(index)] = html;
    return JSON.stringify(map);
  });
  const chaptersJson = computed(() => JSON.stringify(props.content.chapters));
  const paletteJson = computed(() => JSON.stringify(palette()));
  const jumpJson = computed(() => JSON.stringify(jump()));
  const pagedTapJson = computed(() => JSON.stringify(pagedTap()));
  const annotationsJson = computed(() => JSON.stringify(displayAnnotations()));
  const settingsJson = computed(() => JSON.stringify(props.settings()));

  let saveTimer: number | undefined;

  function percentOf(index: number, value: number): number {
    const share = ((index + clamp(value, 0, 1)) / chapterCount) * 100;
    return Math.min(100, Math.max(0, Math.round(share * 10) / 10));
  }

  function saveNow(index = chapter(), value = fraction()) {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    props.onProgress({
      chapter: index,
      fraction: clamp(value, 0, 1),
      percent: percentOf(index, value),
      updatedAt: Date.now(),
    });
  }

  function scheduleSave() {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      saveNow();
    }, 400);
  }

  cleanup(() => {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = undefined;
    searchToken += 1;
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = undefined;
  });

  // Reading statistics: count active seconds while the reader is open, page
  // turns and chapter changes, flushing every ten seconds and on leaving.
  let statLastAt = Date.now();
  let statSeconds = 0;
  let statPages = 0;
  let statChapters = 0;

  function flushReadingStats() {
    const pages = statPages;
    const chapters = statChapters;
    statPages = 0;
    statChapters = 0;
    const seconds = Math.round(statSeconds);
    if (seconds > 0) statSeconds = Math.max(0, statSeconds - seconds);
    if (seconds <= 0 && pages === 0 && chapters === 0) return;
    void recordReading(props.meta.id, seconds, pages, chapters).catch(() => {});
  }

  effect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      if (lifecycle() !== "active") {
        statLastAt = now;
        return;
      }
      const delta = (now - statLastAt) / 1000;
      statLastAt = now;
      if (delta > 0 && delta < 90) statSeconds += delta;
      if (statSeconds >= 5 || statPages >= 5 || statChapters > 0) flushReadingStats();
    }, 10000);
    return () => {
      clearInterval(timer);
      flushReadingStats();
    };
  });

  effect(() => {
    let cancelled = false;
    const id = props.meta.id;
    void loadAnnotations(id).then((list) => {
      if (cancelled) return;
      annotations.set(list);
      annotationRevision.set(annotationRevision() + 1);
    });
    return () => {
      cancelled = true;
    };
  });

  // iOS and Android draw their controls, alerts and status bar for the
  // appearance in place: follow the reading theme, not just the palette.
  const mobile = isMobile();
  effect(() => {
    if (mobile) setColorScheme(props.settings().theme === "dark" ? "dark" : "light");
  });
  cleanup(() => {
    if (mobile) setColorScheme("system");
  });

  // A phone can end the app while it sits in the background: keep the last
  // place before it may never come back.
  effect(() => {
    if (lifecycle() === "background") {
      untracked(() => {
        saveNow();
        statLastAt = Date.now();
        flushReadingStats();
      });
    }
  });

  /** A reading view moved the reader (scrolling, a page turn). */
  function reportPosition(update: PositionReport) {
    if (update.chapter !== undefined && update.chapter !== chapter()) {
      statChapters += 1;
      chapter.set(update.chapter);
    }
    if (update.fraction !== undefined) {
      const value = clamp(update.fraction, 0, 1);
      if (Math.abs(value - fraction()) > 0.0005) fraction.set(value);
    }
    scheduleSave();
  }

  function jumpTo(
    index: number,
    value: number,
    searchTarget?: SearchTarget,
    anchor?: string,
  ) {
    const targetChapter = clamp(Math.round(index), 0, chapterCount - 1);
    const place = clamp(value, 0, 1);
    if (!searchTarget && searchMark()) {
      searchMark.set(null);
      annotationRevision.set(annotationRevision() + 1);
    }
    const request: JumpRequest = {
      chapter: targetChapter,
      fraction: place,
      seq: jump().seq + 1,
      ...(searchTarget ? { target: searchTarget } : {}),
      ...(anchor ? { anchor } : {}),
    };
    jump.set(request);
    chapter.set(targetChapter);
    fraction.set(place);
    saveNow(targetChapter, place);
  }

  function handleBack() {
    saveNow();
    props.onBack();
  }

  function stepNext() {
    if (chapter() < chapterCount - 1) jumpTo(chapter() + 1, 0);
  }

  function stepPrev() {
    if (chapter() > 0) jumpTo(chapter() - 1, 1);
  }

  /** Follow a resolved in-text link, or hand an external URL to the system. */
  function followLink(
    fromChapter: number,
    url: string,
    destination: { chapter: number; anchor?: string } | null,
  ) {
    if (destination) {
      if (destination.chapter === chapter() && destination.anchor) {
        jumpTo(destination.chapter, fraction(), undefined, destination.anchor);
        return;
      }
      jumpTo(destination.chapter, 0, undefined, destination.anchor);
      return;
    }
    const external = externalUrl(url);
    if (external) {
      void openUrl(external)
        .then((result) => {
          if (!result.opened) linkNotice.set("无法打开链接");
        })
        .catch(() => linkNotice.set("无法打开链接"));
    }
  }

  /** An in-text link tap: follow it, and swallow the surface tap. */
  function handleLink(fromChapter: number, url: string) {
    tapSuppressedUntil = Date.now() + 350;
    followLink(
      fromChapter,
      url,
      linkDestination(props.content.chapters, fromChapter, url),
    );
  }

  /** A long press or secondary click on a link: offer its actions. */
  function handleLinkLongPress(fromChapter: number, url: string) {
    tapSuppressedUntil = Date.now() + 350;
    linkMenu.set({
      chapter: fromChapter,
      url,
      destination: linkDestination(props.content.chapters, fromChapter, url),
    });
  }

  function openMenuLink() {
    const link = linkMenu();
    if (!link) return;
    linkMenu.set(null);
    followLink(link.chapter, link.url, link.destination);
  }

  function copyMenuLink() {
    const link = linkMenu();
    if (!link) return;
    linkMenu.set(null);
    void Clipboard.writeText(link.url)
      .then((status) => {
        if (status === "failed") linkNotice.set("复制链接失败");
      })
      .catch(() => linkNotice.set("复制链接失败"));
  }

  function turn(delta: 1 | -1) {
    if (delta > 0) stepNext();
    else stepPrev();
    chrome.set(false);
  }

  /**
   * A tap on the text: the outer quarters turn the page (paged mode), the
   * middle hides or shows the chrome; scroll mode toggles it anywhere.
   */
  function handleTap(x: number) {
    if (Date.now() < tapSuppressedUntil) return;
    if (mode() === "paged") {
      pagedTap.set({ seq: pagedTap().seq + 1, x });
      return;
    }
    chrome.set(!chrome());
  }

  function storeAnnotations(next: BookAnnotation[]) {
    annotations.set(next);
    annotationRevision.set(annotationRevision() + 1);
    void saveAnnotations(props.meta.id, next);
  }

  function reportSelection(info: SelectionInfo) {
    if (info.text.trim().length === 0) {
      const current = selection();
      if (!current || current.chapter === info.chapter) selection.set(null);
      return;
    }
    selection.set({
      chapter: info.chapter,
      text: info.text,
      start: info.start,
    });
  }

  function addBookmark() {
    if (bookmarkHere()) return;
    const item: BookAnnotation = {
      id: newAnnotationId(),
      kind: "bookmark",
      chapter: chapter(),
      fraction: fraction(),
      text: "",
      createdAt: Date.now(),
    };
    storeAnnotations([...annotations(), item]);
  }

  function removeAnnotation(id: string) {
    storeAnnotations(annotations().filter((item) => item.id !== id));
  }

  function addHighlight(chapterIndex: number) {
    const info = selection();
    if (!info || info.chapter !== chapterIndex || info.text.trim().length === 0) return;
    const item: BookAnnotation = {
      id: newAnnotationId(),
      kind: "highlight",
      chapter: chapterIndex,
      fraction: chapterIndex === chapter() ? fraction() : 0,
      start: info.start,
      text: info.text.trim(),
      createdAt: Date.now(),
    };
    storeAnnotations([...annotations(), item]);
    selection.set(null);
  }

  function startNote(chapterIndex: number) {
    const info = selection();
    if (!info || info.chapter !== chapterIndex || info.text.trim().length === 0) return;
    noteTarget.set(info);
    noteDraft.set("");
    noteOpen.set(true);
  }

  function saveNote() {
    const target = noteTarget();
    const note = noteDraft().trim();
    if (!target || note.length === 0) return;
    const item: BookAnnotation = {
      id: newAnnotationId(),
      kind: "note",
      chapter: target.chapter,
      fraction: target.chapter === chapter() ? fraction() : 0,
      start: target.start,
      text: target.text.trim(),
      note,
      createdAt: Date.now(),
    };
    storeAnnotations([...annotations(), item]);
    noteOpen.set(false);
    noteTarget.set(null);
    noteDraft.set("");
    selection.set(null);
  }

  function applySearchSnapshot(snapshot: SearchSnapshot) {
    searchResults.set(snapshot.hits);
    searchTotal.set(snapshot.totalHits);
    searchTruncated.set(snapshot.truncated);
    searchUnavailable.set(snapshot.unavailableChapters);
    searchFailed.set(snapshot.failedChapters);
    searchProgress.set({
      searched: snapshot.searchedChapters,
      total: snapshot.totalChapters,
    });
  }

  function stopSearchWork(markStopped: boolean) {
    const wasActive = searching() || searchTimer !== undefined;
    searchToken += 1;
    if (searchTimer !== undefined) {
      clearTimeout(searchTimer);
      searchTimer = undefined;
    }
    if (searching()) searching.set(false);
    searchProgress.set(null);
    if (markStopped && wasActive) searchStopped.set(true);
  }

  function cancelSearch(clear: boolean) {
    stopSearchWork(true);
    if (!clear) return;
    searchResults.set([]);
    searchTotal.set(0);
    searchTruncated.set(false);
    searchUnavailable.set(0);
    searchFailed.set(0);
    searchStopped.set(false);
    searchError.set("");
    searchRan.set(false);
    searchDisplayLimit.set(80);
  }

  function scheduleSearch() {
    const query = searchQuery().trim();
    if (!query) {
      cancelSearch(true);
      return;
    }
    stopSearchWork(false);
    searchStopped.set(false);
    searchError.set("");
    searchRan.set(false);
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      void runSearch();
    }, 300);
  }

  async function runSearch() {
    if (searchTimer !== undefined) {
      clearTimeout(searchTimer);
      searchTimer = undefined;
    }
    const query = searchQuery().trim();
    if (!query) {
      cancelSearch(true);
      return;
    }
    stopSearchWork(false);
    const token = searchToken;
    searching.set(true);
    searchRan.set(true);
    searchStopped.set(false);
    searchError.set("");
    searchResults.set([]);
    searchTotal.set(0);
    searchTruncated.set(false);
    searchUnavailable.set(0);
    searchFailed.set(0);
    searchProgress.set({ searched: 0, total: chapterCount });
    searchDisplayLimit.set(80);
    if (searchMark()) {
      searchMark.set(null);
      annotationRevision.set(annotationRevision() + 1);
    }
    const apply = (snapshot: SearchSnapshot) => {
      if (token !== searchToken) return;
      applySearchSnapshot(snapshot);
    };
    try {
      await searchBook({
        bookId: props.meta.id,
        format: props.content.format,
        chapters: props.content.chapters,
        query,
        isCancelled: () => token !== searchToken,
        onUpdate: apply,
      });
    } catch {
      if (token === searchToken) {
        searchError.set("搜索失败");
        searchRan.set(true);
      }
    } finally {
      if (token === searchToken) {
        searching.set(false);
        searchProgress.set(null);
      }
    }
  }

  function closeSearch() {
    searchOpen.set(false);
    cancelSearch(false);
  }

  function jumpToSearchHit(hit: SearchHit) {
    searchOpen.set(false);
    cancelSearch(false);
    searchMark.set({
      id: "__search-mark",
      kind: "highlight",
      chapter: hit.chapter,
      fraction: hit.fraction,
      text: hit.matchText,
      createdAt: Date.now(),
    });
    annotationRevision.set(annotationRevision() + 1);
    jumpTo(hit.chapter, hit.fraction, {
      blockId: hit.blockId,
      blockOffset: hit.blockOffset,
      offset: hit.offset,
      length: hit.length,
      text: hit.matchText,
    });
  }

  function changeSettings(patch: Partial<ReaderSettings>) {
    props.onSettings({ ...props.settings(), ...patch });
  }

  return (
    <Page
      title={props.meta.title}
      headerVisible={false}
      desktopHeader={false}
      onDismiss={() => {
        saveNow();
        props.onDismiss();
      }}
      statusBar={{
        foreground: props.settings().theme === "dark" ? "light" : "dark",
        hidden: !chrome(),
        animated: true,
      }}
      style={{ flex: 1, backgroundColor: palette().background }}
      testID="reader-nav"
    >
    <View
      class="flex-1"
      style={{ backgroundColor: palette().background }}
      testID="reader"
    >
      <View
        class="flex-1 overflow-hidden"
        testID="reader-surface"
        onLayout={(event) => {
          const width = event.bounds.size.width;
          if (Math.abs(width - surfaceWidth()) > 0.5) surfaceWidth.set(width);
        }}
        onPress={(event) => handleTap(event.position.x)}
      >
        <If
          when={mode() === "scroll"}
          else={
            <PagedView
              title={props.meta.title}
              chaptersJson={chaptersJson()}
              chaptersTextJson={chaptersTextJson()}
              format={props.content.format}
              revision={chapterRevision()}
              settingsJson={settingsJson()}
              paletteJson={paletteJson()}
              annotationsJson={annotationsJson()}
              annotationRevision={annotationRevision()}
              startJson={JSON.stringify({ chapter: chapter(), fraction: fraction() })}
              jumpJson={jumpJson()}
              fontRevision={fontRevision()}
              tapJson={pagedTapJson()}
              onNeedChapter={({ chapter: index }) => source.ensure(index)}
              onPosition={reportPosition}
              onLink={({ chapter: from, url }) => handleLink(from, url)}
              onLinkLongPress={({ chapter: from, url }) => handleLinkLongPress(from, url)}
              onImage={(image) => preview.set(image)}
              onSelection={(info) => reportSelection(info)}
              onHighlight={({ chapter: index }) => addHighlight(index)}
              onNote={({ chapter: index }) => startNote(index)}
              onTurn={() => {
                chrome.set(false);
                statPages += 1;
              }}
              onChrome={() => chrome.set(!chrome())}
            />
          }
        >
          <ScrollView
            chaptersJson={chaptersJson()}
            chaptersTextJson={chaptersTextJson()}
            format={props.content.format}
            revision={chapterRevision()}
            settingsJson={settingsJson()}
            paletteJson={paletteJson()}
            annotationsJson={annotationsJson()}
            annotationRevision={annotationRevision()}
            startJson={JSON.stringify({ chapter: chapter(), fraction: fraction() })}
            jumpJson={jumpJson()}
            fontRevision={fontRevision()}
            onNeedChapter={({ chapter: index }) => source.ensure(index)}
            onPosition={reportPosition}
            onLink={({ chapter: from, url }) => handleLink(from, url)}
            onLinkLongPress={({ chapter: from, url }) => handleLinkLongPress(from, url)}
            onImage={(image) => preview.set(image)}
            onSelection={(info) => reportSelection(info)}
            onHighlight={({ chapter: index }) => addHighlight(index)}
            onNote={({ chapter: index }) => startNote(index)}
          />
        </If>
      </View>

      <If when={chrome()}>
        <View
          testID="reader-chrome-top"
          class="absolute top-0 left-0 right-0 z-20"
          style={{ paddingTop: safeArea().top + 8, pointerEvents: "box-none" }}
        >
          <View
            class="flex-row items-center justify-between"
            style={{
              height: 44,
              paddingHorizontal: 16,
              pointerEvents: "box-none",
            }}
          >
            <IconButton
              icon={backIcon}
              label="返回书架"
              color={palette().accent}
              surface={glassSurface(true, palette())}
              onPress={handleBack}
              testID="reader-back"
            />
            <View
              class="flex-row items-center gap-2"
              style={{ pointerEvents: "box-none" }}
            >
              <IconButton
                icon={searchIcon}
                label="全文搜索"
                color={palette().foreground}
                surface={glassSurface(true, palette())}
                onPress={() => searchOpen.set(true)}
                testID="reader-search"
              />
              <IconButton
                icon={bookmarkIcon}
                label="书签与笔记"
                color={palette().foreground}
                surface={glassSurface(true, palette())}
                onPress={() => notesOpen.set(true)}
                testID="reader-notes"
              />
              <IconButton
                icon={tocIcon}
                label="目录"
                color={palette().foreground}
                surface={glassSurface(true, palette())}
                onPress={() => tocOpen.set(true)}
                testID="reader-toc"
              />
              <IconButton
                icon={settingsIcon}
                label="阅读设置"
                color={palette().foreground}
                surface={glassSurface(true, palette())}
                onPress={() => settingsOpen.set(true)}
                testID="reader-settings"
              />
            </View>
          </View>
        </View>
      </If>

      <If when={chrome() && mode() === "scroll"}>
        <View
          testID="reader-chrome-bottom"
          class="absolute bottom-0 left-0 right-0 z-10 pb-[env(safe-area-inset-bottom)]"
        >
          <View class="items-center px-4" style={{ paddingBottom: 8 }}>
            <View
              class="flex-row items-center justify-center gap-2"
              style={{
                height: 44,
                maxWidth: "100%",
                borderRadius: 22,
                paddingHorizontal: 16,
                ...glassSurface(false, palette()),
              }}
            >
              <Text
                class="text-xs"
                allowFontScaling={false}
                style={{ color: palette().muted, flexShrink: 1, numberOfLines: 1 }}
              >
                {chapterTitle()}
              </Text>
              <Text
                testID="reader-percent"
                class="text-xs"
                allowFontScaling={false}
                style={{ color: palette().muted }}
              >
                {overallPercent()}%
              </Text>
            </View>
          </View>
        </View>
      </If>

      <Sheet
        open={tocOpen()}
        onOpenChange={(open) => tocOpen.set(open)}
        title="目录"
        closeLabel="关闭目录"
        closeTestID="toc-close"
        onClose={() => tocOpen.set(false)}
        height="tall"
        background={palette().bar}
        foreground={palette().foreground}
        border={palette().border}
        overlay={palette().overlay}
        closeSurface={glassSurface(true, palette())}
      >
        <If when={tocOpen()}>
          <List
            keyboardDismissMode="interactive"
            each={props.content.toc}
            keyExtractor={(item, index) => `${index}`}
            initialScrollIndex={Math.max(
              0,
              props.content.toc.findIndex((entry) => entry.chapter === chapter()),
            )}
            class="flex-1"
            testID="toc-list"
          >
            {(item, index) => (
              <View
                testID={`toc-item-${index()}`}
                role="button"
                onPress={() => {
                  tocOpen.set(false);
                  jumpTo(item().chapter, 0, undefined, item().anchor);
                }}
                class="flex-row items-center gap-3 px-4 py-3.5 active:opacity-70"
                style={{
                  borderBottomWidth: 1,
                  borderColor: palette().border,
                  backgroundColor:
                    item().chapter === chapter() ? `${palette().accent}14` : "transparent",
                }}
              >
                <Text class="text-xs" style={{ width: 34, textAlign: "right", color: palette().muted }}>
                  {item().chapter + 1}
                </Text>
                <Text
                  class="flex-1 text-sm"
                  style={{
                    color: item().chapter === chapter() ? palette().accent : palette().foreground,
                    fontWeight: item().chapter === chapter() ? "600" : "normal",
                    numberOfLines: 2,
                  }}
                >
                  {item().title}
                </Text>
              </View>
            )}
          </List>
        </If>
      </Sheet>

      <Sheet
        open={settingsOpen()}
        onOpenChange={(open) => settingsOpen.set(open)}
        title="阅读设置"
        closeLabel="关闭设置"
        closeTestID="settings-close"
        onClose={() => settingsOpen.set(false)}
        detents={["medium", "large"]}
        defaultDetent="large"
        background={palette().bar}
        foreground={palette().foreground}
        border={palette().border}
        overlay={palette().overlay}
        closeSurface={glassSurface(true, palette())}
      >
        <If when={settingsOpen()}>
          <ReaderSettingsPanel
            settings={props.settings}
            palette={palette}
            onChange={changeSettings}
          />
        </If>
      </Sheet>

      <Sheet
        open={notesOpen()}
        onOpenChange={(open) => notesOpen.set(open)}
        title="书签与笔记"
        closeLabel="关闭书签与笔记"
        closeTestID="notes-close"
        onClose={() => notesOpen.set(false)}
        height="tall"
        background={palette().bar}
        foreground={palette().foreground}
        border={palette().border}
        overlay={palette().overlay}
        closeSurface={glassSurface(true, palette())}
      >
        <If when={notesOpen()}>
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View testID="notes-sheet" style={{ padding: 16, gap: 12 }}>
              <View class="flex-row" style={{ justifyContent: "flex-end" }}>
                <IconButton
                  testID="bookmark-add"
                  icon={plusIcon}
                  label={bookmarkHere() ? "当前页已加书签" : "添加书签"}
                  color={palette().accentForeground}
                  onPress={addBookmark}
                  disabled={bookmarkHere()}
                  surface={glassTintSurface(palette().accent, true, palette())}
                />
              </View>

              <If when={bookmarks().length > 0}>
                <Text class="text-xs font-medium" style={{ color: palette().muted }}>
                  书签
                </Text>
                <Each of={bookmarks()} key={(item) => item.id}>
                  {(item) => (
                    <View
                      class="flex-row items-center"
                      style={{
                        gap: 8,
                        paddingVertical: 8,
                        borderBottomWidth: 1,
                        borderColor: palette().border,
                      }}
                    >
                      <View
                        testID={`annotation-${item().id}`}
                        role="button"
                        accessibilityLabel="书签"
                        onPress={() => {
                          notesOpen.set(false);
                          jumpTo(item().chapter, item().fraction);
                        }}
                        class="flex-1 active:opacity-70"
                        style={{ gap: 2 }}
                      >
                        <Text
                          class="text-sm"
                          style={{ color: palette().foreground, numberOfLines: 1 }}
                        >
                          {props.content.chapters[item().chapter]?.title ||
                            `第 ${item().chapter + 1} 章`}
                        </Text>
                        <Text class="text-xs" style={{ color: palette().muted }}>
                          {`${Math.round(item().fraction * 100)}%`}
                        </Text>
                      </View>
                      <IconButton
                        testID={`annotation-delete-${item().id}`}
                        icon={closeIcon}
                        label="删除书签"
                        color={palette().muted}
                        onPress={() => removeAnnotation(item().id)}
                        size={32}
                      />
                    </View>
                  )}
                </Each>
              </If>

              <If when={marks().length > 0}>
                <Text class="text-xs font-medium" style={{ color: palette().muted }}>
                  高亮与笔记
                </Text>
                <Each of={marks()} key={(item) => item.id}>
                  {(item) => (
                    <View
                      class="flex-row"
                      style={{
                        gap: 8,
                        paddingVertical: 8,
                        borderBottomWidth: 1,
                        borderColor: palette().border,
                      }}
                    >
                      <View
                        testID={`annotation-${item().id}`}
                        role="button"
                        accessibilityLabel={item().kind === "note" ? "笔记" : "高亮"}
                        onPress={() => {
                          notesOpen.set(false);
                          jumpTo(item().chapter, item().fraction);
                        }}
                        class="flex-1 active:opacity-70"
                        style={{ gap: 3 }}
                      >
                        <Text class="text-xs" style={{ color: palette().accent }}>
                          {item().kind === "note" ? "笔记" : "高亮"}
                        </Text>
                        <Text
                          class="text-sm"
                          style={{ color: palette().foreground, numberOfLines: 3 }}
                        >
                          {item().text}
                        </Text>
                        <If when={!!item().note}>
                          <Text
                            testID={`annotation-note-${item().id}`}
                            class="text-xs"
                            style={{ color: palette().muted, numberOfLines: 3 }}
                          >
                            {item().note ?? ""}
                          </Text>
                        </If>
                      </View>
                      <IconButton
                        testID={`annotation-delete-${item().id}`}
                        icon={closeIcon}
                        label="删除标注"
                        color={palette().muted}
                        onPress={() => removeAnnotation(item().id)}
                        size={32}
                      />
                    </View>
                  )}
                </Each>
              </If>

              <If when={bookmarks().length === 0 && marks().length === 0}>
                <Text class="text-sm" style={{ color: palette().muted }}>
                  还没有书签或笔记
                </Text>
              </If>
            </View>
          </Scroll>
        </If>
      </Sheet>

      <Sheet
        open={searchOpen()}
        onOpenChange={(open) => {
          searchOpen.set(open);
          if (!open) cancelSearch(false);
        }}
        title="全文搜索"
        closeLabel="关闭搜索"
        closeTestID="search-close"
        onClose={closeSearch}
        height="tall"
        background={palette().bar}
        foreground={palette().foreground}
        border={palette().border}
        overlay={palette().overlay}
        closeSurface={glassSurface(true, palette())}
      >
        <If when={searchOpen()}>
          <View testID="search-sheet" style={{ flex: 1 }}>
          <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 8 }} onPress={() => Keyboard.dismiss()}>
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <Input
                testID="search-input"
                value={searchQuery()}
                placeholder="输入要查找的文字"
                onChange={(event) => {
                  searchQuery.set(event.value);
                  searchDisplayLimit.set(80);
                  scheduleSearch();
                }}
                onSubmit={() => {
                  if (searchTimer !== undefined) {
                    clearTimeout(searchTimer);
                    searchTimer = undefined;
                  }
                  void runSearch();
                }}
                class="flex-1 rounded-xl border px-3 py-2 text-sm"
                style={{
                  color: palette().foreground,
                  borderColor: palette().border,
                  backgroundColor: palette().card,
                }}
              />
              <IconButton
                testID="search-submit"
                icon={searchIcon}
                label={searching() ? "重新搜索" : "搜索"}
                color={palette().accentForeground}
                onPress={() => void runSearch()}
                disabled={searchQuery().trim().length === 0}
                size={40}
                surface={glassTintSurface(palette().accent, true, palette())}
              />
            </View>
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <Text
                testID="search-summary"
                class="flex-1 text-xs"
                style={{ color: palette().muted }}
              >
                {searchSummary()}
              </Text>
              <If when={searching()}>
                <Text
                  testID="search-stop"
                  role="button"
                  accessibilityLabel="停止搜索"
                  onPress={() => cancelSearch(false)}
                  class="text-xs active:opacity-70"
                  style={{ color: palette().accent }}
                >
                  停止
                </Text>
              </If>
            </View>
          </View>
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View testID="search-results" style={{ paddingHorizontal: 16, paddingBottom: 24 }}>
              <Each
                of={visibleSearchResults()}
                key={(hit, index) => `${hit.chapter}:${hit.offset}:${index}`}
              >
                {(hit, index) => (
                  <View
                    testID={`search-result-${index()}`}
                    role="button"
                    accessibilityLabel="搜索结果"
                    onPress={() => jumpToSearchHit(hit())}
                    class="active:opacity-70"
                    style={{
                      gap: 3,
                      paddingVertical: 10,
                      borderBottomWidth: 1,
                      borderColor: palette().border,
                    }}
                  >
                    <Text class="text-xs" style={{ color: palette().accent, numberOfLines: 1 }}>
                      {`${hit().chapter + 1} · ${Math.round(hit().fraction * 100)}% · ${
                        hit().title || `第 ${hit().chapter + 1} 章`
                      }`}
                    </Text>
                    <Text
                      class="text-sm"
                      style={{ color: palette().foreground, numberOfLines: 2 }}
                    >
                      {snippetParts(hit()).map((part) =>
                        part.match ? (
                          <Text
                            style={{
                              color: palette().foreground,
                              fontWeight: "600",
                              backgroundColor: `${palette().accent}33`,
                            }}
                          >
                            {part.text}
                          </Text>
                        ) : (
                          part.text
                        ),
                      )}
                    </Text>
                  </View>
                )}
              </Each>
              <If when={visibleSearchResults().length < searchResults().length}>
                <View
                  testID="search-more"
                  role="button"
                  accessibilityLabel="显示更多结果"
                  onPress={() => searchDisplayLimit.set(searchDisplayLimit() + 80)}
                  class="items-center active:opacity-70"
                  style={{ paddingVertical: 14 }}
                >
                  <Text class="text-xs" style={{ color: palette().accent }}>
                    {`显示更多（还有 ${
                      searchResults().length - visibleSearchResults().length
                    } 条）`}
                  </Text>
                </View>
              </If>
            </View>
          </Scroll>
          </View>
        </If>
      </Sheet>

      <Sheet
        open={noteOpen()}
        onOpenChange={(open) => {
          if (!open) {
            noteOpen.set(false);
            noteTarget.set(null);
          }
        }}
        title="笔记"
        closeLabel="关闭笔记"
        closeTestID="note-close"
        onClose={() => {
          noteOpen.set(false);
          noteTarget.set(null);
        }}
        detents={["medium", "large"]}
        background={palette().bar}
        foreground={palette().foreground}
        border={palette().border}
        overlay={palette().overlay}
        closeSurface={glassSurface(true, palette())}
      >
        <If when={noteOpen()}>
          <View testID="note-sheet" onPress={() => Keyboard.dismiss()}>
            <View style={{ padding: 16, gap: 12 }}>
              <If when={noteTarget() !== null}>
                <Text
                  class="text-sm"
                  style={{ color: palette().muted, numberOfLines: 3 }}
                >
                  {`“${noteTarget()?.text.trim() ?? ""}”`}
                </Text>
              </If>
              <Input
                testID="note-input"
                multiline
                value={noteDraft()}
                placeholder="写点笔记…"
                onChange={(event) => noteDraft.set(event.value)}
                class="rounded-xl border px-3 py-2 text-sm"
                style={{
                  minHeight: 120,
                  color: palette().foreground,
                  borderColor: palette().border,
                  backgroundColor: palette().card,
                }}
              />
              <View class="flex-row justify-end" style={{ gap: 8 }}>
                <IconButton
                  testID="note-cancel"
                  icon={closeIcon}
                  label="取消"
                  color={palette().foreground}
                  onPress={() => {
                    noteOpen.set(false);
                    noteTarget.set(null);
                  }}
                  surface={glassSurface(true, palette())}
                />
                <IconButton
                  testID="note-save"
                  icon={checkIcon}
                  label="保存笔记"
                  color={palette().accentForeground}
                  onPress={saveNote}
                  disabled={noteDraft().trim().length === 0}
                  surface={glassTintSurface(palette().accent, true, palette())}
                />
              </View>
            </View>
          </View>
        </If>
      </Sheet>

      <Sheet
        open={linkMenu() !== null}
        onOpenChange={(open) => {
          if (!open) linkMenu.set(null);
        }}
        title="链接"
        closeLabel="关闭链接菜单"
        closeTestID="link-menu-close"
        onClose={() => linkMenu.set(null)}
        detents={["medium"]}
        defaultDetent="medium"
        background={palette().bar}
        foreground={palette().foreground}
        border={palette().border}
        overlay={palette().overlay}
        closeSurface={glassSurface(true, palette())}
      >
        <If when={linkMenu() !== null}>
          <View testID="link-menu-sheet">
            <View
              style={{
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderBottomWidth: 1,
                borderColor: palette().border,
              }}
            >
              <Text
                testID="link-menu-target"
                class="text-xs"
                style={{ color: palette().muted, numberOfLines: 3 }}
              >
                {linkMenuTarget()}
              </Text>
            </View>
            <If when={linkMenuCanOpen()}>
              <View
                testID="link-menu-open"
                role="button"
                accessibilityLabel={linkMenuOpenLabel()}
                onPress={openMenuLink}
                class="flex-row items-center gap-3 px-4 py-3.5 active:opacity-70"
                style={{
                  borderBottomWidth: 1,
                  borderColor: palette().border,
                }}
              >
                <Text class="text-sm" style={{ color: palette().accent }}>
                  {linkMenuOpenLabel()}
                </Text>
              </View>
            </If>
            <View
              testID="link-menu-copy"
              role="button"
              accessibilityLabel="复制链接"
              onPress={copyMenuLink}
              class="flex-row items-center gap-3 px-4 py-3.5 active:opacity-70"
              style={{
                borderBottomWidth: 1,
                borderColor: palette().border,
              }}
            >
              <Text class="text-sm" style={{ color: palette().foreground }}>
                复制链接
              </Text>
            </View>
          </View>
        </If>
      </Sheet>

      <CenterDialog open={linkNotice() !== null} testID="reader-notice">
        <View class="items-center" style={{ gap: 14 }}>
          <Text
            testID="reader-notice-text"
            class="text-sm"
            style={{ color: palette().foreground, textAlign: "center" }}
          >
            {linkNotice() ?? ""}
          </Text>
          <View
            testID="reader-notice-close"
            role="button"
            onPress={() => linkNotice.set(null)}
            class="rounded-lg px-4 py-2 active:opacity-70"
            style={{ backgroundColor: palette().accent }}
          >
            <Text
              class="text-sm font-medium"
              style={{ color: palette().accentForeground }}
            >
              知道了
            </Text>
          </View>
        </View>
      </CenterDialog>

      <FullscreenDialog
        open={preview() !== null}
        onOpenChange={(open) => {
          if (!open) preview.set(null);
        }}
        background="#000000"
        statusBarHidden
      >
        <If when={preview() !== null}>
          <View
            class="flex-1 bg-black"
            onLayout={(event) => viewerHeight.set(event.bounds.size.height)}
          >
            <Scroll
              keyboardDismissMode="interactive"
              class="flex-1"
              contentStyle={{ flexGrow: 1, justifyContent: "center" }}
              maximumZoomScale={4}
              centerContent
              bouncesZoom
              scrollbar={false}
            >
              <Image
                src={preview()?.src ?? ""}
                style={{
                  width: "100%",
                  height: Math.max(1, viewerHeight()),
                  objectFit: "contain",
                }}
              />
            </Scroll>
            <View
              class="absolute top-0 right-0"
              style={{ paddingTop: safeArea().top + 12, paddingRight: 12 }}
            >
              <IconButton
                icon={closeIcon}
                label="关闭图片"
                color="#ffffff"
                onPress={() => preview.set(null)}
                surface={glassSurface(true, PALETTES.dark)}
              />
            </View>
          </View>
        </If>
      </FullscreenDialog>
    </View>
    </Page>
  );
}

