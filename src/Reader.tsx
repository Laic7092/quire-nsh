import {
  cleanup,
  Clipboard,
  colorScheme,
  computed,
  effect,
  keymap,
  lifecycle,
  openUrl,
  reduceMotion,
  setColorScheme,
  signal,
  untracked,
  View,
  type Accessor,
  type ViewRef,
} from "nsh";
import { Haptics } from "nsh/mobile";
import {
  loadAnnotations,
  newAnnotationId,
  sameHighlightRegion,
  saveAnnotations,
  selectionAnchorOf,
  selectionOfAnnotation,
  type BookAnnotation,
  type SelectionInfo,
} from "./annotations";
import { Page } from "./ui/Page";
import { Sheet } from "./ui/Sheet";
import { glassSurface, isMobile } from "./ui/surface";
import { showToast } from "./ui/toast";
import { ReaderBottomChrome, ReaderTopChrome } from "./reader/ReaderChrome";
import { ReaderSettingsPanel } from "./reader/ReaderSettings";
import {
  AnnotationsSheet,
  ImagePreview,
  NoteSheet,
  SearchSheet,
  TocSheet,
} from "./reader/ReaderPanels";
import {
  createHistory,
  moveHistory,
  recordHistory as recordHistoryState,
  updateHistoryPosition,
  type HistoryEntry,
  type HistoryState,
} from "./reader/history";
import { PagedView, ScrollView } from "quire-reader";
import { bookDir } from "./bookStorage";
import {
  clamp,
  externalUrl,
  linkDestination,
  type ChapterSource,
  type JumpRequest,
  type PositionReport,
  type SearchTarget,
} from "./reading";
import { searchBook, type SearchHit, type SearchSnapshot } from "./search";
import {
  INITIAL_SEARCH_STATE,
  clearSearchResults,
  failSearch,
  finishSearch,
  haltSearch,
  prepareSearch,
  searchSummaryText,
  showMoreSearchResults,
  startSearch,
  visibleSearchResults as visibleSearchResultsOf,
  withSearchSnapshot,
  type ReaderSearchState,
} from "./reader/searchState";
import { patchSettings } from "./settings";
import { loadChapter, loadFontBytes } from "./store";
import { fontRevision, registerBookFonts } from "./fonts";
import { recordReading } from "./stats";
import { PALETTES, resolveReaderTheme } from "./theme";
import type {
  BookMeta,
  BookText,
  ChapterPayload,
  ReaderSettings,
  ReadingProgress,
  TocEntry,
} from "./types";

interface JumpOptions {
  searchTarget?: SearchTarget;
  anchor?: string;
  record?: boolean;
  mark?: BookAnnotation;
  searchHitIndex?: number;
}

export interface ReaderProps {
  meta: BookMeta;
  content: BookText;
  initial: ReadingProgress;
  initialChapter?: ChapterPayload;
  settings: Accessor<ReaderSettings>;
  onSettings: (settings: ReaderSettings) => void;
  onProgress: (progress: ReadingProgress) => void;
  onBack: () => void;
  onDismiss: () => void;
}

export function Reader(props: ReaderProps) {
  const chapterCount = props.content.chapters.length;
  const startChapter = clamp(Math.round(props.initial.chapter), 0, chapterCount - 1);

  const chapter = signal(startChapter);
  const fraction = signal(clamp(props.initial.fraction, 0, 1));
  const jump = signal<JumpRequest>({ chapter: startChapter, fraction: fraction(), seq: 0 });
  const historyState = signal<HistoryState>(createHistory(startChapter, fraction()));
  const historyCanBack = computed(() => historyState().index > 0);
  const historyCanForward = computed(
    () => historyState().index < historyState().entries.length - 1,
  );
  const pagedTap = signal<{ seq: number; x: number }>({ seq: 0, x: 0 });
  const scrollBy = signal<{ seq: number; delta: number }>({ seq: 0, delta: 0 });
  const tocOpen = signal(false);
  const settingsOpen = signal(false);
  const annotations = signal<BookAnnotation[]>([]);
  const selection = signal<SelectionInfo | null>(null);
  const notesOpen = signal(false);
  const searchOpen = signal(false);
  const search = signal<ReaderSearchState>({ ...INITIAL_SEARCH_STATE });
  let searchToken = 0;
  let searchTimer: number | undefined;

  function updateSearch(patch: Partial<ReaderSearchState>) {
    search.set({ ...search(), ...patch });
  }
  const noteOpen = signal(false);
  const noteDraft = signal("");
  const noteTarget = signal<SelectionInfo | null>(null);
  const noteEditing = signal<string | null>(null);
  const preview = signal<{ src: string; alt?: string } | null>(null);
  const viewerHeight = signal(0);
  const chrome = signal(true);
  const surfaceWidth = signal(0);
  let surfaceRef: ViewRef | undefined;
  let tapSuppressedUntil = 0;

  const localBookDir = props.content.online ? "" : (bookDir(props.meta.id) ?? "");
  const chapterTexts = new Map<number, ChapterPayload>();
  if (props.initialChapter !== undefined) chapterTexts.set(startChapter, props.initialChapter);
  const chapterPending = new Set<number>();
  const chapterUpdates = signal<{ seq: number; chapter: number; html: string; css?: string }[]>(
    props.initialChapter !== undefined
      ? [{ seq: 1, chapter: startChapter, ...props.initialChapter }]
      : [],
  );
  let chapterSeq = chapterUpdates()[0]?.seq ?? 0;
  function pushChapter(index: number, payload: ChapterPayload) {
    chapterSeq += 1;
    const next = { seq: chapterSeq, chapter: index, ...payload };
    const current = chapterUpdates();
    chapterUpdates.set([...current.slice(-15), next]);
  }
  const source: ChapterSource = {
    ensure: (index) => {
      const cached = chapterTexts.get(index);
      if (cached !== undefined) {
        pushChapter(index, cached);
        return;
      }
      if (chapterPending.has(index)) return;
      chapterPending.add(index);
      void loadChapter(props.meta.id, index)
        .then((payload) => {
          chapterPending.delete(index);
          chapterTexts.set(index, payload);
          pushChapter(index, payload);
        })
        .catch(() => chapterPending.delete(index));
    },
  };

  effect(() => {
    const fonts = props.content.fonts;
    if (!fonts || fonts.length === 0) return;
    void registerBookFonts(fonts, (key) => loadFontBytes(props.meta.id, key));
  });

  const mode = computed(() => props.settings().mode);
  const resolvedTheme = computed(() =>
    resolveReaderTheme(props.settings().theme, colorScheme()),
  );
  const palette = computed(() => PALETTES[resolvedTheme()]);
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

  const visibleSearchResults = computed(() => visibleSearchResultsOf(search()));
  const displayAnnotations = computed(() => {
    const mark = search().mark;
    return mark ? [...annotations(), mark] : annotations();
  });
  const searchSummary = computed(() => searchSummaryText(search()));

  const chaptersJson = computed(() => JSON.stringify(props.content.chapters));
  const chapterUpdateJson = computed(() => {
    const updates = chapterUpdates();
    return updates.length > 0 ? JSON.stringify({ updates }) : "{}";
  });
  const paletteJson = computed(() => JSON.stringify(palette()));
  const jumpJson = computed(() => JSON.stringify(jump()));
  const pagedTapJson = computed(() => JSON.stringify(pagedTap()));
  const scrollByJson = computed(() => JSON.stringify(scrollBy()));
  const annotationsJson = computed(() => JSON.stringify(displayAnnotations()));
  const settingsJson = computed(() =>
    JSON.stringify({
      ...props.settings(),
      pageAnimation: reduceMotion() ? "fade" : props.settings().pageAnimation,
    }),
  );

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
    });
    return () => {
      cancelled = true;
    };
  });

  const mobile = isMobile();
  effect(() => {
    if (!mobile) return;
    const theme = props.settings().theme;
    setColorScheme(theme === "auto" ? "system" : theme === "dark" ? "dark" : "light");
  });
  cleanup(() => {
    if (mobile) setColorScheme("system");
  });

  effect(() => {
    if (lifecycle() === "background") {
      untracked(() => {
        saveNow();
        statLastAt = Date.now();
        flushReadingStats();
      });
    }
  });

  function reportPosition(update: PositionReport) {
    if (update.chapter !== undefined && update.chapter !== chapter()) {
      statChapters += 1;
      chapter.set(update.chapter);
    }
    if (update.fraction !== undefined) {
      const value = clamp(update.fraction, 0, 1);
      if (Math.abs(value - fraction()) > 0.0005) fraction.set(value);
    }
    historyState.set(
      updateHistoryPosition(historyState(), { chapter: chapter(), fraction: fraction() }),
    );
    scheduleSave();
  }

  function recordHistory(targetChapter: number, place: number, options: JumpOptions) {
    const entry: HistoryEntry = { chapter: targetChapter, fraction: place };
    if (options.searchTarget) entry.target = options.searchTarget;
    if (options.mark) entry.mark = options.mark;
    if (options.searchHitIndex !== undefined) entry.searchHitIndex = options.searchHitIndex;
    historyState.set(
      recordHistoryState(
        historyState(),
        { chapter: chapter(), fraction: fraction() },
        entry,
      ),
    );
  }

  function jumpTo(index: number, value: number, options: JumpOptions = {}) {
    const targetChapter = clamp(Math.round(index), 0, chapterCount - 1);
    const place = clamp(value, 0, 1);
    const searchTarget = options.searchTarget;
    const anchor = options.anchor;
    if (options.record !== false) {
      const same =
        targetChapter === chapter() &&
        Math.abs(place - fraction()) < 0.0005 &&
        !anchor &&
        !searchTarget;
      if (!same) recordHistory(targetChapter, place, options);
    }
    if (searchTarget) {
      updateSearch({ mark: options.mark ?? null, hitIndex: options.searchHitIndex ?? -1 });
    } else if (search().mark || search().hitIndex !== -1) {
      updateSearch({ mark: null, hitIndex: -1 });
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

  function goHistory(delta: number) {
    const moved = moveHistory(historyState(), delta, {
      chapter: chapter(),
      fraction: fraction(),
    });
    if (!moved) return;
    historyState.set(moved.state);
    const entry = moved.entry;
    jumpTo(entry.chapter, entry.fraction, {
      record: false,
      searchTarget: entry.target,
      mark: entry.mark,
      searchHitIndex: entry.searchHitIndex,
    });
    if (isMobile()) Haptics.selection();
  }

  function handleBack() {
    saveNow();
    props.onBack();
  }

  function followLink(
    url: string,
    destination: { chapter: number; anchor?: string } | null,
  ) {
    if (destination) {
      if (destination.chapter === chapter() && destination.anchor) {
        jumpTo(destination.chapter, fraction(), { anchor: destination.anchor });
        return;
      }
      jumpTo(destination.chapter, 0, { anchor: destination.anchor });
      return;
    }
    const external = externalUrl(url);
    if (external) {
      void openUrl(external)
        .then((result) => {
          if (!result.opened) showToast("无法打开链接");
        })
        .catch(() => showToast("无法打开链接"));
    }
  }

  function handleLink(fromChapter: number, url: string) {
    tapSuppressedUntil = Date.now() + 350;
    if (isMobile()) Haptics.selection();
    followLink(
      url,
      linkDestination(props.content.chapters, fromChapter, url),
    );
  }

  function handleLinkAction(fromChapter: number, url: string, action: string) {
    tapSuppressedUntil = Date.now() + 350;
    if (action === "copy") {
      void Clipboard.writeText(url)
        .then((status) => {
          if (status === "failed") showToast("复制链接失败");
        })
        .catch(() => showToast("复制链接失败"));
      return;
    }
    if (isMobile()) Haptics.impact("light");
    followLink(
      url,
      linkDestination(props.content.chapters, fromChapter, url),
    );
  }

  function openTocEntry(entry: TocEntry) {
    if (isMobile()) Haptics.selection();
    tocOpen.set(false);
    jumpTo(entry.chapter, 0, { anchor: entry.anchor });
  }

  function handleTap(x: number) {
    if (Date.now() < tapSuppressedUntil) return;
    if (mode() === "paged") {
      pagedTap.set({ seq: pagedTap().seq + 1, x });
      return;
    }
    chrome.set(!chrome());
  }

  function overlayOpen() {
    return (
      tocOpen() ||
      settingsOpen() ||
      notesOpen() ||
      searchOpen() ||
      noteOpen() ||
      preview() !== null
    );
  }

  function turnPage(delta: number) {
    const width = surfaceWidth() > 1 ? surfaceWidth() : 1000;
    pagedTap.set({
      seq: pagedTap().seq + 1,
      x: delta < 0 ? 1 : width - 1,
    });
  }

  function scrollByViewport(delta: number) {
    scrollBy.set({ seq: scrollBy().seq + 1, delta });
  }

  effect(() => {
    if (mode() === "paged") {
      return keymap.bind(
        {
          left: () => {
            if (!overlayOpen()) turnPage(-1);
          },
          right: () => {
            if (!overlayOpen()) turnPage(1);
          },
          space: () => {
            if (!overlayOpen()) turnPage(1);
          },
        },
        { when: "notEditing" },
      );
    }
    const scroll = (delta: number) => {
      if (!overlayOpen()) scrollByViewport(delta);
    };
    return keymap.bind(
      {
        up: () => scroll(-1),
        left: () => scroll(-1),
        pageup: () => scroll(-1),
        "shift+space": () => scroll(-1),
        down: () => scroll(1),
        right: () => scroll(1),
        pagedown: () => scroll(1),
        space: () => scroll(1),
      },
      { when: "notEditing", repeat: true },
    );
  });

  function storeAnnotations(next: BookAnnotation[]) {
    annotations.set(next);
    void saveAnnotations(props.meta.id, next);
  }

  function reportSelection(info: SelectionInfo) {
    if (info.text.trim().length === 0) {
      const current = selection();
      if (!current || current.chapter === info.chapter) selection.set(null);
      return;
    }
    const anchor = selectionAnchorOf(info);
    const start =
      typeof info.start === "number" && Number.isFinite(info.start) && info.start >= 0
        ? info.start
        : null;
    selection.set({
      chapter: info.chapter,
      text: info.text,
      start,
      ...anchor,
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
    const text = info?.text.trim() ?? "";
    if (!info || info.chapter !== chapterIndex || text.length === 0) return;
    const anchor = selectionAnchorOf(info);
    const region = {
      chapter: chapterIndex,
      text,
      start: info.start,
      ...anchor,
    };
    surfaceRef?.clearSelection();
    const existing = annotations().filter(
      (entry) => entry.kind === "highlight" && sameHighlightRegion(entry, region),
    );
    if (existing.length > 0) {
      const ids = new Set(existing.map((entry) => entry.id));
      storeAnnotations(annotations().filter((entry) => !ids.has(entry.id)));
      selection.set(null);
      return;
    }
    const item: BookAnnotation = {
      id: newAnnotationId(),
      kind: "highlight",
      chapter: chapterIndex,
      fraction: chapterIndex === chapter() ? fraction() : 0,
      start: info.start,
      ...anchor,
      text,
      createdAt: Date.now(),
    };
    storeAnnotations([...annotations(), item]);
    selection.set(null);
  }

  function startNote(chapterIndex: number) {
    const info = selection();
    if (!info || info.chapter !== chapterIndex || info.text.trim().length === 0) return;
    surfaceRef?.clearSelection();
    noteEditing.set(null);
    noteTarget.set(info);
    noteDraft.set("");
    noteOpen.set(true);
  }

  function saveNote() {
    const target = noteTarget();
    const note = noteDraft().trim();
    if (!target || note.length === 0) return;
    const anchor = selectionAnchorOf(target);
    const editing = noteEditing();
    if (editing) {
      storeAnnotations(
        annotations().map((entry) =>
          entry.id === editing
            ? {
                ...entry,
                kind: "note",
                start: target.start,
                ...anchor,
                text: target.text.trim(),
                note,
              }
            : entry,
        ),
      );
    } else {
      const item: BookAnnotation = {
        id: newAnnotationId(),
        kind: "note",
        chapter: target.chapter,
        fraction: target.chapter === chapter() ? fraction() : 0,
        start: target.start,
        ...anchor,
        text: target.text.trim(),
        note,
        createdAt: Date.now(),
      };
      storeAnnotations([...annotations(), item]);
    }
    noteOpen.set(false);
    noteEditing.set(null);
    noteTarget.set(null);
    noteDraft.set("");
    selection.set(null);
  }

  function closeNote() {
    noteOpen.set(false);
    noteEditing.set(null);
    noteTarget.set(null);
  }

  function handleAnnotationAction(id: string, action: string) {
    tapSuppressedUntil = Date.now() + 350;
    const item = annotations().find((entry) => entry.id === id);
    if (!item) return;
    if (isMobile()) Haptics.selection();
    if (action === "copy") {
      copyAnnotationText(item);
    } else if (action === "note") {
      editAnnotationNote(item);
    } else if (action === "delete") {
      removeAnnotation(item.id);
    }
  }

  function editAnnotationNote(item: BookAnnotation) {
    noteEditing.set(item.id);
    noteTarget.set(selectionOfAnnotation(item));
    noteDraft.set(item.note ?? "");
    noteOpen.set(true);
  }

  function copyAnnotationText(item: BookAnnotation) {
    void Clipboard.writeText(item.text)
      .then((status) => {
        if (status === "failed") showToast("复制文字失败");
      })
      .catch(() => showToast("复制文字失败"));
  }

  function stopSearchWork(markStopped: boolean) {
    const wasActive = search().searching || searchTimer !== undefined;
    searchToken += 1;
    if (searchTimer !== undefined) {
      clearTimeout(searchTimer);
      searchTimer = undefined;
    }
    const halted = haltSearch(search());
    search.set(markStopped && wasActive ? { ...halted, stopped: true } : halted);
  }

  function cancelSearch(clear: boolean) {
    stopSearchWork(true);
    if (clear) search.set(clearSearchResults(search()));
  }

  function scheduleSearch() {
    const query = search().query.trim();
    if (!query) {
      cancelSearch(true);
      return;
    }
    stopSearchWork(false);
    search.set(prepareSearch(search(), search().query));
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
    const query = search().query.trim();
    if (!query) {
      cancelSearch(true);
      return;
    }
    stopSearchWork(false);
    const token = searchToken;
    search.set(startSearch(search(), chapterCount));
    const apply = (snapshot: SearchSnapshot) => {
      if (token !== searchToken) return;
      search.set(withSearchSnapshot(search(), snapshot));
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
      if (token === searchToken) search.set(failSearch(search()));
    } finally {
      if (token === searchToken) search.set(finishSearch(search()));
    }
  }

  function closeSearch() {
    searchOpen.set(false);
    cancelSearch(false);
  }

  function jumpToSearchHit(hit: SearchHit, index?: number) {
    const resolvedIndex =
      index ??
      search().results.findIndex(
        (item) => item.chapter === hit.chapter && item.offset === hit.offset,
      );
    const mark: BookAnnotation = {
      id: "__search-mark",
      kind: "highlight",
      chapter: hit.chapter,
      fraction: hit.fraction,
      text: hit.matchText,
      blockId: hit.blockId || undefined,
      blockOffset: hit.blockId ? hit.blockOffset : undefined,
      endBlockId: hit.blockId || undefined,
      endBlockOffset: hit.blockId ? hit.blockOffset + hit.length : undefined,
      createdAt: Date.now(),
    };
    searchOpen.set(false);
    cancelSearch(false);
    jumpTo(hit.chapter, hit.fraction, {
      searchTarget: {
        blockId: hit.blockId,
        blockOffset: hit.blockOffset,
        offset: hit.offset,
        length: hit.length,
        text: hit.matchText,
      },
      mark,
      searchHitIndex: resolvedIndex,
    });
  }

  function stepSearchHit(delta: number) {
    const hits = search().results;
    if (hits.length === 0) return;
    const current = search().hitIndex;
    const next =
      current < 0
        ? delta > 0
          ? 0
          : hits.length - 1
        : (current + delta + hits.length) % hits.length;
    jumpToSearchHit(hits[next], next);
  }

  function clearSearch() {
    stopSearchWork(false);
    search.set({ ...INITIAL_SEARCH_STATE });
  }

  function changeSettings(patch: Partial<ReaderSettings>) {
    if (patch.mode && patch.mode !== mode()) {
      jump.set({ chapter: chapter(), fraction: fraction(), seq: jump().seq + 1 });
    }
    props.onSettings(patchSettings(props.settings(), patch));
  }

  return (
    <Page
      title={props.meta.title}
      headerVisible={false}
      desktopHeader={false}
      onBackPress={() => saveNow()}
      onDismiss={() => {
        saveNow();
        props.onDismiss();
      }}
      statusBar={{
        foreground: resolvedTheme() === "dark" ? "light" : "dark",
        hidden: !chrome(),
        animated: true,
      }}
      style={{ flex: 1, backgroundColor: palette().background, paddingLeft: 0, paddingRight: 0, paddingBottom: 0 }}
      testID="reader-nav"
    >
    <View
      class="flex-1"
      style={{ backgroundColor: palette().background }}
      testID="reader"
    >
      <View
        ref={(ref) => {
          surfaceRef = ref;
        }}
        class="flex-1 overflow-hidden"
        testID="reader-surface"
        style={{
          paddingLeft: "env(safe-area-inset-left)",
          paddingRight: "env(safe-area-inset-right)",
        }}
        accessibilityLabel={
          mode() === "paged"
            ? "阅读正文，点按左右两侧翻页"
            : "阅读正文，点按显示或隐藏控制栏"
        }
        accessibilityHint={
          mode() === "paged"
            ? "点按左侧上一页，点按右侧下一页，点按中间显示或隐藏控制栏"
            : "点按正文显示或隐藏控制栏"
        }
        accessibilityActions={
          mode() === "paged"
            ? [
                { name: "previous", label: "上一页" },
                { name: "next", label: "下一页" },
              ]
            : undefined
        }
        onAccessibilityAction={(event) => {
          if (event.actionName === "previous") turnPage(-1);
          else if (event.actionName === "next") turnPage(1);
        }}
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
              bookDir={localBookDir}
              chaptersJson={chaptersJson()}
              chapterUpdateJson={chapterUpdateJson()}
              format={props.content.format}
              settingsJson={settingsJson()}
              paletteJson={paletteJson()}
              annotationsJson={annotationsJson()}
              jumpJson={jumpJson()}
              fontRevision={fontRevision()}
              tapJson={pagedTapJson()}
              onNeedChapter={({ chapter: index }) => source.ensure(index)}
              onPosition={reportPosition}
              onLink={({ chapter: from, url }) => handleLink(from, url)}
              onLinkAction={({ chapter: from, url, action }) => handleLinkAction(from, url, action)}
              onImage={(image) => preview.set(image)}
              onSelection={(info) => reportSelection(info)}
              onHighlight={({ chapter: index }) => addHighlight(index)}
              onNote={({ chapter: index }) => startNote(index)}
              onAnnotationAction={({ id, action }) => handleAnnotationAction(id, action)}
              onTurn={() => {
                chrome.set(false);
                statPages += 1;
              }}
              onChrome={() => chrome.set(!chrome())}
            />
          }
        >
          <ScrollView
            bookDir={localBookDir}
            chaptersJson={chaptersJson()}
            chapterUpdateJson={chapterUpdateJson()}
            format={props.content.format}
            settingsJson={settingsJson()}
            paletteJson={paletteJson()}
            annotationsJson={annotationsJson()}
            jumpJson={jumpJson()}
            scrollByJson={scrollByJson()}
            fontRevision={fontRevision()}
            onNeedChapter={({ chapter: index }) => source.ensure(index)}
            onPosition={reportPosition}
            onLink={({ chapter: from, url }) => handleLink(from, url)}
            onLinkAction={({ chapter: from, url, action }) => handleLinkAction(from, url, action)}
            onImage={(image) => preview.set(image)}
            onSelection={(info) => reportSelection(info)}
            onHighlight={({ chapter: index }) => addHighlight(index)}
            onNote={({ chapter: index }) => startNote(index)}
            onAnnotationAction={({ id, action }) => handleAnnotationAction(id, action)}
          />
        </If>
      </View>

      <ReaderTopChrome
        visible={chrome}
        palette={palette}
        onBack={handleBack}
        onOpenSearch={() => searchOpen.set(true)}
        onOpenNotes={() => notesOpen.set(true)}
        onOpenToc={() => tocOpen.set(true)}
        onOpenSettings={() => settingsOpen.set(true)}
      />

      <ReaderBottomChrome
        visible={chrome}
        palette={palette}
        mode={mode}
        title={chapterTitle}
        percent={overallPercent}
        historyCanBack={historyCanBack}
        historyCanForward={historyCanForward}
        onHistory={goHistory}
        search={search}
        onStepSearch={stepSearchHit}
        onClearSearch={clearSearch}
      />

      <TocSheet
        open={tocOpen}
        toc={props.content.toc}
        chapter={chapter}
        palette={palette}
        onOpenChange={(open) => tocOpen.set(open)}
        onClose={() => tocOpen.set(false)}
        onSelect={openTocEntry}
      />

      <Sheet
        open={settingsOpen()}
        onOpenChange={(open) => settingsOpen.set(open)}
        title="阅读设置"
        closeLabel="关闭设置"
        closeTestID="settings-close"
        onClose={() => settingsOpen.set(false)}
        height="tall"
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

      <AnnotationsSheet
        open={notesOpen}
        chapters={props.content.chapters}
        bookmarks={bookmarks}
        marks={marks}
        bookmarkHere={bookmarkHere}
        palette={palette}
        onOpenChange={(open) => notesOpen.set(open)}
        onClose={() => notesOpen.set(false)}
        onAddBookmark={addBookmark}
        onRemove={removeAnnotation}
        onJump={(index, value) => jumpTo(index, value)}
      />

      <SearchSheet
        open={searchOpen}
        search={search}
        results={visibleSearchResults}
        summary={searchSummary}
        palette={palette}
        onOpenChange={(open) => {
          searchOpen.set(open);
          if (!open) cancelSearch(false);
        }}
        onClose={closeSearch}
        onQueryChange={(value) => {
          updateSearch({ query: value, displayLimit: 80 });
          scheduleSearch();
        }}
        onSubmit={() => {
          if (searchTimer !== undefined) {
            clearTimeout(searchTimer);
            searchTimer = undefined;
          }
          void runSearch();
        }}
        onRun={() => void runSearch()}
        onStop={() => cancelSearch(false)}
        onJump={jumpToSearchHit}
        onShowMore={() => search.set(showMoreSearchResults(search()))}
      />

      <NoteSheet
        open={noteOpen}
        target={noteTarget}
        draft={noteDraft}
        palette={palette}
        onOpenChange={(open) => {
          if (!open) closeNote();
        }}
        onClose={closeNote}
        onDraftChange={(value) => noteDraft.set(value)}
        onSave={saveNote}
      />

      <ImagePreview
        image={preview}
        height={viewerHeight}
        onHeightChange={(height) => viewerHeight.set(height)}
        onClose={() => preview.set(null)}
      />

    </View>
    </Page>
  );
}
