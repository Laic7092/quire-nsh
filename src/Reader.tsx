import {
  cleanup,
  Clipboard,
  colorScheme,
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
} from "nsh";
import { Input } from "nsh/base";
import { Haptics } from "nsh/mobile";
import arrowBackIcon from "./icons/arrow-back.svg";
import arrowForwardIcon from "./icons/arrow-forward.svg";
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
  sameHighlightRegion,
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
import { PALETTES, resolveReaderTheme } from "./theme";
import type {
  BookMeta,
  BookText,
  ReaderSettings,
  ReadingProgress,
  TocEntry,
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

interface HistoryEntry {
  chapter: number;
  fraction: number;
  target?: SearchTarget;
  mark?: BookAnnotation;
  searchHitIndex?: number;
}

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
  initialHtml?: string;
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
  const historyCanBack = signal(false);
  const historyCanForward = signal(false);
  let history: HistoryEntry[] = [{ chapter: startChapter, fraction: fraction() }];
  let historyIndex = 0;
  const pagedTap = signal<{ seq: number; x: number }>({ seq: 0, x: 0 });
  const tocOpen = signal(false);
  const settingsOpen = signal(false);
  const annotations = signal<BookAnnotation[]>([]);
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
  const searchHitIndex = signal(-1);
  let searchToken = 0;
  let searchTimer: number | undefined;
  const noteOpen = signal(false);
  const noteDraft = signal("");
  const noteTarget = signal<SelectionInfo | null>(null);
  const noteEditing = signal<string | null>(null);
  const activeAnnotation = signal<string | null>(null);
  const preview = signal<{ src: string; alt?: string } | null>(null);
  const viewerHeight = signal(0);
  const linkNotice = signal<string | null>(null);
  const chrome = signal(true);
  const surfaceWidth = signal(0);
  let tapSuppressedUntil = 0;

  const chapterTexts = new Map<number, string>();
  if (props.initialHtml !== undefined) chapterTexts.set(startChapter, props.initialHtml);
  const chapterPending = new Set<number>();
  const chapterUpdate = signal<{ seq: number; chapter: number; html: string }>(
    props.initialHtml !== undefined
      ? { seq: 1, chapter: startChapter, html: props.initialHtml }
      : { seq: 0, chapter: 0, html: "" },
  );
  let chapterSeq = chapterUpdate().seq;
  function pushChapter(index: number, html: string) {
    chapterSeq += 1;
    chapterUpdate.set({ seq: chapterSeq, chapter: index, html });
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
        .then((html) => {
          chapterPending.delete(index);
          chapterTexts.set(index, html);
          pushChapter(index, html);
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
  const activeAnnotationItem = computed(() => {
    const id = activeAnnotation();
    return id ? annotations().find((item) => item.id === id) ?? null : null;
  });
  const bookmarkHere = computed(() =>
    annotations().some(
      (item) =>
        item.kind === "bookmark" &&
        item.chapter === chapter() &&
        Math.abs(item.fraction - fraction()) < 0.01,
    ),
  );

  const visibleSearchResults = computed(() =>
    searchResults().slice(0, searchDisplayLimit()),
  );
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

  const chaptersJson = computed(() => JSON.stringify(props.content.chapters));
  const chapterUpdateJson = computed(() => {
    const update = chapterUpdate();
    return update.seq > 0 ? JSON.stringify(update) : "{}";
  });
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
    const entry = history[historyIndex];
    if (entry) {
      if (update.chapter !== undefined) entry.chapter = chapter();
      if (update.fraction !== undefined) entry.fraction = fraction();
    }
    scheduleSave();
  }

  function updateHistoryAvailability() {
    historyCanBack.set(historyIndex > 0);
    historyCanForward.set(historyIndex < history.length - 1);
  }

  function recordHistory(targetChapter: number, place: number, options: JumpOptions) {
    const current = history[historyIndex];
    if (current) {
      current.chapter = chapter();
      current.fraction = fraction();
    }
    const entry: HistoryEntry = { chapter: targetChapter, fraction: place };
    if (options.searchTarget) entry.target = options.searchTarget;
    if (options.mark) entry.mark = options.mark;
    if (options.searchHitIndex !== undefined) entry.searchHitIndex = options.searchHitIndex;
    history = history.slice(0, historyIndex + 1);
    history.push(entry);
    historyIndex = history.length - 1;
    updateHistoryAvailability();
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
      searchMark.set(options.mark ?? null);
      searchHitIndex.set(options.searchHitIndex ?? -1);
    } else {
      if (searchMark()) searchMark.set(null);
      searchHitIndex.set(-1);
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
    const nextIndex = historyIndex + delta;
    if (nextIndex < 0 || nextIndex >= history.length) return;
    const current = history[historyIndex];
    if (current) {
      current.chapter = chapter();
      current.fraction = fraction();
    }
    historyIndex = nextIndex;
    const entry = history[historyIndex];
    jumpTo(entry.chapter, entry.fraction, {
      record: false,
      searchTarget: entry.target,
      mark: entry.mark,
      searchHitIndex: entry.searchHitIndex,
    });
    updateHistoryAvailability();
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
          if (!result.opened) linkNotice.set("无法打开链接");
        })
        .catch(() => linkNotice.set("无法打开链接"));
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
          if (status === "failed") linkNotice.set("复制链接失败");
        })
        .catch(() => linkNotice.set("复制链接失败"));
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

  function storeAnnotations(next: BookAnnotation[]) {
    annotations.set(next);
    void saveAnnotations(props.meta.id, next);
  }

  function selectionAnchor(info: SelectionInfo): {
    blockId?: string;
    blockOffset?: number;
    endBlockId?: string;
    endBlockOffset?: number;
  } {
    if (
      !info.blockId ||
      typeof info.blockOffset !== "number" ||
      !Number.isFinite(info.blockOffset) ||
      info.blockOffset < 0
    ) {
      return {};
    }
    const start = { blockId: info.blockId, blockOffset: Math.floor(info.blockOffset) };
    if (
      !info.endBlockId ||
      typeof info.endBlockOffset !== "number" ||
      !Number.isFinite(info.endBlockOffset) ||
      info.endBlockOffset <= 0
    ) {
      return start;
    }
    return {
      ...start,
      endBlockId: info.endBlockId,
      endBlockOffset: Math.floor(info.endBlockOffset),
    };
  }

  function reportSelection(info: SelectionInfo) {
    if (info.text.trim().length === 0) {
      const current = selection();
      if (!current || current.chapter === info.chapter) selection.set(null);
      return;
    }
    const anchor = selectionAnchor(info);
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
    const anchor = selectionAnchor(info);
    const region = {
      chapter: chapterIndex,
      text,
      start: info.start,
      ...anchor,
    };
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
    noteEditing.set(null);
    noteTarget.set(info);
    noteDraft.set("");
    noteOpen.set(true);
  }

  function saveNote() {
    const target = noteTarget();
    const note = noteDraft().trim();
    if (!target || note.length === 0) return;
    const anchor = selectionAnchor(target);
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

  function handleAnnotation(id: string) {
    tapSuppressedUntil = Date.now() + 350;
    const item = annotations().find((entry) => entry.id === id);
    if (!item) return;
    if (isMobile()) Haptics.selection();
    activeAnnotation.set(id);
  }

  function editAnnotationNote(item: BookAnnotation) {
    activeAnnotation.set(null);
    noteEditing.set(item.id);
    noteTarget.set({
      chapter: item.chapter,
      text: item.text,
      start: item.start ?? null,
      ...(item.blockId !== undefined ? { blockId: item.blockId } : {}),
      ...(item.blockOffset !== undefined ? { blockOffset: item.blockOffset } : {}),
      ...(item.endBlockId !== undefined ? { endBlockId: item.endBlockId } : {}),
      ...(item.endBlockOffset !== undefined
        ? { endBlockOffset: item.endBlockOffset }
        : {}),
    });
    noteDraft.set(item.note ?? "");
    noteOpen.set(true);
  }

  function copyAnnotationText(item: BookAnnotation) {
    void Clipboard.writeText(item.text)
      .then((status) => {
        if (status === "failed") linkNotice.set("复制文字失败");
      })
      .catch(() => linkNotice.set("复制文字失败"));
    activeAnnotation.set(null);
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
    searchMark.set(null);
    searchHitIndex.set(-1);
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
    if (searchMark()) searchMark.set(null);
    searchHitIndex.set(-1);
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
    }
    searchHitIndex.set(-1);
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

  function jumpToSearchHit(hit: SearchHit, index?: number) {
    searchOpen.set(false);
    cancelSearch(false);
    const resolvedIndex =
      index ??
      searchResults().findIndex(
        (item) => item.chapter === hit.chapter && item.offset === hit.offset,
      );
    const mark: BookAnnotation = {
      id: "__search-mark",
      kind: "highlight",
      chapter: hit.chapter,
      fraction: hit.fraction,
      text: hit.matchText,
      createdAt: Date.now(),
    };
    searchMark.set(mark);
    searchHitIndex.set(resolvedIndex);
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
    const hits = searchResults();
    if (hits.length === 0) return;
    const current = searchHitIndex();
    const next =
      current < 0
        ? delta > 0
          ? 0
          : hits.length - 1
        : (current + delta + hits.length) % hits.length;
    jumpToSearchHit(hits[next], next);
  }

  function clearSearch() {
    searchOpen.set(false);
    searchQuery.set("");
    cancelSearch(true);
  }

  function changeSettings(patch: Partial<ReaderSettings>) {
    if (patch.mode && patch.mode !== mode()) {
      jump.set({ chapter: chapter(), fraction: fraction(), seq: jump().seq + 1 });
    }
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
        foreground: resolvedTheme() === "dark" ? "light" : "dark",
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
              onAnnotation={({ id }) => handleAnnotation(id)}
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
            chapterUpdateJson={chapterUpdateJson()}
            format={props.content.format}
            settingsJson={settingsJson()}
            paletteJson={paletteJson()}
            annotationsJson={annotationsJson()}
            jumpJson={jumpJson()}
            fontRevision={fontRevision()}
            onNeedChapter={({ chapter: index }) => source.ensure(index)}
            onPosition={reportPosition}
            onLink={({ chapter: from, url }) => handleLink(from, url)}
            onLinkAction={({ chapter: from, url, action }) => handleLinkAction(from, url, action)}
            onImage={(image) => preview.set(image)}
            onSelection={(info) => reportSelection(info)}
            onHighlight={({ chapter: index }) => addHighlight(index)}
            onNote={({ chapter: index }) => startNote(index)}
            onAnnotation={({ id }) => handleAnnotation(id)}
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
          <If when={historyCanBack() || historyCanForward()}>
            <View class="items-center" style={{ paddingTop: 8, pointerEvents: "box-none" }}>
              <View
                testID="reader-history"
                class="flex-row items-center"
                style={{
                  gap: 2,
                  padding: 4,
                  borderRadius: 21,
                  ...glassSurface(false, palette()),
                }}
              >
                <IconButton
                  icon={arrowBackIcon}
                  label="后退"
                  color={palette().foreground}
                  size={34}
                  iconSize={16}
                  surface={{}}
                  onPress={() => goHistory(-1)}
                  disabled={!historyCanBack()}
                  testID="reader-history-back"
                />
                <IconButton
                  icon={arrowForwardIcon}
                  label="前进"
                  color={palette().foreground}
                  size={34}
                  iconSize={16}
                  surface={{}}
                  onPress={() => goHistory(1)}
                  disabled={!historyCanForward()}
                  testID="reader-history-forward"
                />
              </View>
            </View>
          </If>
          <If when={searchResults().length > 0 && searchQuery().trim().length > 0}>
            <View class="items-center" style={{ paddingTop: 8, pointerEvents: "box-none" }}>
              <View
                testID="search-nav"
                class="flex-row items-center"
                style={{
                  height: 40,
                  gap: 12,
                  paddingHorizontal: 14,
                  borderRadius: 20,
                  ...glassSurface(false, palette()),
                }}
              >
                <Text
                  testID="search-nav-count"
                  class="text-xs"
                  style={{ color: palette().muted }}
                >
                  {searchHitIndex() >= 0
                    ? `${searchHitIndex() + 1} / ${searchResults().length}`
                    : `${searchResults().length} 条`}
                </Text>
                <Text
                  testID="search-nav-prev"
                  role="button"
                  accessibilityLabel="上一个搜索结果"
                  onPress={() => stepSearchHit(-1)}
                  class="text-xs active:opacity-70"
                  style={{ color: palette().accent }}
                >
                  上一个
                </Text>
                <Text
                  testID="search-nav-next"
                  role="button"
                  accessibilityLabel="下一个搜索结果"
                  onPress={() => stepSearchHit(1)}
                  class="text-xs active:opacity-70"
                  style={{ color: palette().accent }}
                >
                  下一个
                </Text>
                <Text
                  testID="search-nav-close"
                  role="button"
                  accessibilityLabel="清除搜索"
                  onPress={clearSearch}
                  class="text-xs active:opacity-70"
                  style={{ color: palette().muted }}
                >
                  清除
                </Text>
              </View>
            </View>
          </If>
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
            keyExtractor={(_, index) => `${index}`}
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
                accessibilityLabel={`跳转到 ${item().title}`}
                onPress={() => openTocEntry(item())}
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
            <If when={searchResults().length > 0}>
              <View class="flex-row items-center" style={{ gap: 12 }}>
                <Text
                  testID="search-position"
                  class="flex-1 text-xs"
                  style={{ color: palette().muted }}
                >
                  {searchHitIndex() >= 0
                    ? `${searchHitIndex() + 1} / ${searchResults().length}`
                    : `${searchResults().length} 条`}
                </Text>
                <Text
                  testID="search-prev"
                  role="button"
                  accessibilityLabel="上一个结果"
                  onPress={() => stepSearchHit(-1)}
                  class="text-xs active:opacity-70"
                  style={{ color: palette().accent }}
                >
                  上一个
                </Text>
                <Text
                  testID="search-next"
                  role="button"
                  accessibilityLabel="下一个结果"
                  onPress={() => stepSearchHit(1)}
                  class="text-xs active:opacity-70"
                  style={{ color: palette().accent }}
                >
                  下一个
                </Text>
              </View>
            </If>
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
                    onPress={() => jumpToSearchHit(hit(), index())}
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
        open={activeAnnotation() !== null}
        onOpenChange={(open) => {
          if (!open) activeAnnotation.set(null);
        }}
        title={activeAnnotationItem()?.kind === "note" ? "笔记" : "高亮"}
        closeLabel="关闭标注"
        closeTestID="annotation-close"
        onClose={() => activeAnnotation.set(null)}
        detents={["medium"]}
        defaultDetent="medium"
        background={palette().bar}
        foreground={palette().foreground}
        border={palette().border}
        overlay={palette().overlay}
        closeSurface={glassSurface(true, palette())}
      >
        <If when={activeAnnotationItem() !== null}>
          <View testID="annotation-sheet" style={{ padding: 16, gap: 12 }}>
            <Text
              testID="annotation-quote"
              class="text-sm"
              style={{ color: palette().foreground, numberOfLines: 5 }}
            >
              {activeAnnotationItem()?.text ?? ""}
            </Text>
            <If when={!!activeAnnotationItem()?.note}>
              <Text
                testID="annotation-detail-note"
                class="text-sm"
                style={{ color: palette().muted }}
              >
                {activeAnnotationItem()?.note ?? ""}
              </Text>
            </If>
            <View class="flex-row" style={{ gap: 8, justifyContent: "flex-end" }}>
              <View
                testID="annotation-copy"
                role="button"
                accessibilityLabel="复制文字"
                onPress={() => {
                  const item = activeAnnotationItem();
                  if (item) copyAnnotationText(item);
                }}
                class="rounded-lg px-4 py-2 active:opacity-70"
                style={{ backgroundColor: palette().card }}
              >
                <Text class="text-sm" style={{ color: palette().foreground }}>
                  复制
                </Text>
              </View>
              <View
                testID="annotation-edit-note"
                role="button"
                accessibilityLabel="编辑笔记"
                onPress={() => {
                  const item = activeAnnotationItem();
                  if (item) editAnnotationNote(item);
                }}
                class="rounded-lg px-4 py-2 active:opacity-70"
                style={{ backgroundColor: palette().card }}
              >
                <Text class="text-sm" style={{ color: palette().foreground }}>
                  {activeAnnotationItem()?.note ? "编辑笔记" : "添加笔记"}
                </Text>
              </View>
              <View
                testID="annotation-delete-detail"
                role="button"
                accessibilityLabel="删除标注"
                onPress={() => {
                  const item = activeAnnotationItem();
                  if (!item) return;
                  removeAnnotation(item.id);
                  activeAnnotation.set(null);
                }}
                class="rounded-lg px-4 py-2 active:opacity-70"
                style={{ backgroundColor: palette().accent }}
              >
                <Text class="text-sm font-medium" style={{ color: palette().accentForeground }}>
                  删除
                </Text>
              </View>
            </View>
          </View>
        </If>
      </Sheet>

      <Sheet
        open={noteOpen()}
        onOpenChange={(open) => {
          if (!open) {
            noteOpen.set(false);
            noteEditing.set(null);
            noteTarget.set(null);
          }
        }}
        title="笔记"
        closeLabel="关闭笔记"
        closeTestID="note-close"
        onClose={() => {
          noteOpen.set(false);
          noteEditing.set(null);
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
                    noteEditing.set(null);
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
