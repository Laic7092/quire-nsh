import { cleanup, computed, effect, Image, keymap, mount, platform, resource, signal, Text, token, untracked, View } from "nsh";
import { AlertDialog, createNavStack, Dialog, NavStack, Tab, Tabs } from "nsh/base";
import { Icon as TabBarIcon, TabBar, type TabBarItem } from "nsh/mobile";
import { Application, Menu } from "nsh/desktop";
import { ToastHost } from "./src/ui/toast";
import { Page } from "./src/ui/Page";
import { DiscoverPage } from "./src/DiscoverPage";
import { BookDetailPage } from "./src/discover/BookDetailPage";
import { ChapterPreviewPage } from "./src/discover/ChapterPreviewPage";
import { RssPage } from "./src/discover/RssPage";
import { SourceManagePage } from "./src/discover/SourceManagePage";
import { SearchPage } from "./src/discover/SearchPage";
import { MediaPage } from "./src/media/MediaPage";
import { MediaDetailPage } from "./src/media/MediaDetailPage";
import { MediaPlayerPage } from "./src/media/MediaPlayerPage";
import { hitOfMediaEntry } from "./src/media/store";
import { MediaMiniPlayer } from "./src/media/MediaMiniPlayer";
import { audioChapter, audioSession, stopAudio } from "./src/media/playback";
import { SourceBrowserHost } from "./src/discover/SourceBrowserHost";
import { VerificationCodeHost } from "./src/discover/VerificationCodeHost";
import type { EngineBook, EngineChapter, SourceSearchHit } from "./src/legado/types";
import { pickImportBatch, readDroppedItems, readOpenedPaths } from "./src/importing";
import { Library } from "./src/Library";
import { BookEditSheet } from "./src/BookEditSheet";
import { Reader } from "./src/Reader";
import { StatsPage } from "./src/StatsPage";
import { MyPage } from "./src/MyPage";
import { SyncPage } from "./src/SyncPage";
import { initContentRoot } from "./src/bookStorage";
import { messageOf } from "./src/theme";
import globeIcon from "./src/icons/globe.svg";
import shelfIcon from "./src/icons/shelf.svg";
import userIcon from "./src/icons/user.svg";
import {
  backupBookContent,
  defaultSyncStore,
  downloadBookContent,
  hasCloudCopy,
  loadSyncStore,
  saveSyncStore,
  syncConfigured,
  syncErrorMessage,
  type SyncConfig,
  type SyncProblem,
  type SyncStore,
} from "./src/sync";
import { runFullSync } from "./src/syncRun";
import { davTest } from "./src/webdav";
import { sortShelfBooks } from "./src/shelf";
import { loadStats } from "./src/stats";
import {
  importBook,
  importBookFile,
  importBookPath,
  loadBook,
  loadChapter,
  loadLibrary,
  prefetchCover,
  loadProgress,
  loadSettings,
  loadShelfView,
  releaseContent,
  saveLibrary,
  saveProgress,
  saveSettings,
  saveShelfView,
  deleteContent,
  updateBookMetadata,
  DuplicateBookError,
  ensureOnlineBook,
  type BookMetadataEdit,
} from "./src/store";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHELF_VIEW,
  type BookMeta,
  type BookText,
  type ChapterPayload,
  type ReaderSettings,
  type ReadingProgress,
  type ShelfView,
} from "./src/types";

interface ReaderState {
  meta: BookMeta;
  content: BookText;
  initial: ReadingProgress;
  initialChapter?: ChapterPayload;
}

type Route =
  | { name: "library" }
  | { name: "reader"; id: string }
  | { name: "sync" }
  | { name: "discover" }
  | { name: "discover-search" }
  | { name: "discover-rss" }
  | { name: "book-detail"; hit: SourceSearchHit }
  | {
      name: "chapter-preview";
      sourceId: string;
      book: EngineBook;
      chapter: EngineChapter;
      index: number;
    }
  | { name: "source-manage" }
  | { name: "media" }
  | { name: "media-detail"; hit: SourceSearchHit; fromMedia?: boolean }
  | {
      name: "media-player";
      sourceId: string;
      sourceName: string;
      sourceType: number;
      book: EngineBook;
      chapters: EngineChapter[];
      index: number;
    }
  | { name: "my" }
  | { name: "stats" };

const SHELF_TAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5v-15"/><path d="M9 7h7"/><path d="M9 11h5"/></svg>`;
const DISCOVER_TAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c3 3.2 3 14.8 0 18"/><path d="M12 3c-3 3.2-3 14.8 0 18"/></svg>`;
const MY_TAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4.5 20c0-3.6 3.4-6 7.5-6s7.5 2.4 7.5 6"/></svg>`;
function tabItemsIos(): TabBarItem[] {
  return [
    {
      title: "书架",
      icon: <TabBarIcon symbol="books.vertical" />,
      selectedIcon: <TabBarIcon symbol="books.vertical.fill" />,
    },
    {
      title: "发现",
      icon: <TabBarIcon symbol="globe" />,
      selectedIcon: <TabBarIcon symbol="globe" />,
    },
    {
      title: "我的",
      icon: <TabBarIcon symbol="person.crop.circle" />,
      selectedIcon: <TabBarIcon symbol="person.crop.circle.fill" />,
    },
  ];
}
function tabItemsSvg(): TabBarItem[] {
  return [
    {
      title: "书架",
      icon: <TabBarIcon svg={SHELF_TAB_SVG} />,
      selectedIcon: <TabBarIcon svg={SHELF_TAB_SVG} />,
    },
    {
      title: "发现",
      icon: <TabBarIcon svg={DISCOVER_TAB_SVG} />,
      selectedIcon: <TabBarIcon svg={DISCOVER_TAB_SVG} />,
    },
    {
      title: "我的",
      icon: <TabBarIcon svg={MY_TAB_SVG} />,
      selectedIcon: <TabBarIcon svg={MY_TAB_SVG} />,
    },
  ];
}
function tabItems(): TabBarItem[] {
  return platform.os === "ios" ? tabItemsIos() : tabItemsSvg();
}

const DESKTOP_TABS = [
  { index: 0, testID: "tab-library", label: "书架", accessibilityLabel: "书架", icon: shelfIcon },
  { index: 1, testID: "tab-discover", label: "发现", accessibilityLabel: "发现", icon: globeIcon },
  { index: 2, testID: "tab-my", label: "我的", accessibilityLabel: "我的", icon: userIcon },
];

function reportError(message: string) {
  void AlertDialog.show({
    title: "出了点问题",
    description: message,
    actions: [{ id: "ok", label: "好" }],
  });
}

function App() {
  const libraryNav = createNavStack<Route>([{ name: "library" }]);
  const discoverNav = createNavStack<Route>([{ name: "discover" }]);
  const myNav = createNavStack<Route>([{ name: "my" }]);
  const activeTab = signal(0);
  const shelfSelecting = signal(false);
  const mountedTabs = signal({ library: true, discover: false, my: false });
  const activeNav = () =>
    activeTab() === 1 ? discoverNav : activeTab() === 2 ? myNav : libraryNav;
  const books = signal<BookMeta[]>([]);
  const settings = signal<ReaderSettings>({ ...DEFAULT_SETTINGS });
  const shelfView = signal<ShelfView>({ ...DEFAULT_SHELF_VIEW });
  const editingBook = signal<BookMeta | null>(null);
  const appSettingsOpen = signal(false);
  const readerState = signal<ReaderState | null>(null);
  const busy = signal<string | null>(null);
  const sync = signal<SyncStore>(defaultSyncStore());
  const syncBusy = signal(false);
  const syncStopping = signal(false);
  const syncDone = signal(0);
  const syncTotal = signal(0);
  const syncMessage = signal("");
  const syncProblems = signal<SyncProblem[]>([]);
  const syncSupported = platform.os !== "web" && platform.os !== "android";
  const mobile = platform.os === "ios" || platform.os === "android";
  const rootTab = activeTab;
  const activeRouteName = computed(() => {
    const routes = activeNav().routes();
    return routes[routes.length - 1]?.name ?? "";
  });
  const tabsVisible = computed(() => {
    const routes = activeNav().routes();
    const top = routes[routes.length - 1];
    if (activeTab() === 0 && top?.name === "library" && shelfSelecting()) return false;
    return top?.name === "library" || top?.name === "discover" || top?.name === "my";
  });
  const showMiniPlayer = computed(() => {
    const route = activeRouteName();
    return audioSession() !== null && route !== "media-player" && route !== "reader";
  });
  cleanup(() => stopAudio());

  function selectTab(index: number) {
    const tab = index === 1 ? "discover" : index === 2 ? "my" : "library";
    if (!mountedTabs()[tab]) mountedTabs.set({ ...mountedTabs(), [tab]: true });
    if (activeTab() !== index) activeTab.set(index);
  }

  function openAppSettings() {
    selectTab(2);
    appSettingsOpen.set(true);
  }

  keymap.bind({
    "mod+1": () => selectTab(0),
    "mod+2": () => selectTab(1),
    "mod+3": () => selectTab(2),
    "mod+,": () => openAppSettings(),
  });

  if (!mobile) {
    Menu.setApplicationMenu([
      {
        label: "Quire",
        submenu: [
          { role: "about" },
          { type: "separator" },
          { label: "阅读设置…", shortcut: "mod+,", onSelect: () => openAppSettings() },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "showAll" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "编辑",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: "显示",
        submenu: [
          { label: "书架", shortcut: "mod+1", onSelect: () => selectTab(0) },
          { label: "发现", shortcut: "mod+2", onSelect: () => selectTab(1) },
          { label: "我的", shortcut: "mod+3", onSelect: () => selectTab(2) },
          { type: "separator" },
          { role: "minimize" },
          { role: "zoom" },
          { role: "toggleFullScreen" },
        ],
      },
    ]);
  }

  function openDiscoverHit(hit: SourceSearchHit) {
    if (hit.sourceType === 1 || hit.sourceType === 4) {
      discoverNav.push({ name: "media-detail", hit });
      return;
    }
    discoverNav.push({ name: "book-detail", hit });
  }
  let stopSyncRequested = false;
  const busyOverlay = computed(() => {
    const text = busy();
    return text !== null && text !== "正在打开…" ? text : null;
  });

  let lastProgress: ReadingProgress | null = null;
  let openingReader = false;

  const boot = resource(
    async () => {
      await initContentRoot();
      const [list, storedSettings, storedSync, storedShelfView] = await Promise.all([
        loadLibrary(),
        loadSettings(),
        loadSyncStore(),
        loadShelfView(),
        loadStats(),
      ]);
      const ordered = sortShelfBooks(list, storedShelfView.sort);
      const coverUrls = await Promise.all(
        ordered.slice(0, 12).map((book) => prefetchCover(book)),
      );
      await Promise.all(
        coverUrls
          .filter((url): url is string => !!url && url.startsWith("data:"))
          .map((url) => Image.prefetch(url).catch(() => {})),
      );
      books.set(list);
      settings.set(storedSettings);
      sync.set(storedSync);
      shelfView.set(storedShelfView);
      return true;
    },
    { initialValue: false },
  );

  async function addBooks(entries: { name: string; bytes?: Uint8Array; path?: string; file?: File }[]) {
    if (entries.length === 0 || busy() !== null) return;
    busy.set("正在导入…");
    const failures: string[] = [];
    const duplicates: string[] = [];
    const existing = [...books()];
    for (const entry of entries) {
      try {
        const book =
          entry.path && entry.bytes === undefined
            ? await importBookPath(entry.name, entry.path, existing)
            : entry.file
              ? await importBookFile(entry.name, entry.file, existing)
              : await importBook(entry.name, entry.bytes ?? new Uint8Array(), existing);
        existing.unshift(book);
        const list = [book, ...books()];
        books.set(list);
        try {
          await saveLibrary(list);
        } catch (e) {
          reportError(messageOf(e));
        }
      } catch (e) {
        if (e instanceof DuplicateBookError) duplicates.push(`${entry.name}：${e.message}`);
        else failures.push(`${entry.name}：${messageOf(e)}`);
      }
    }

    busy.set(null);
    if (duplicates.length > 0) {
      await AlertDialog.show({
        title: "已经在书架里了",
        description: duplicates.join("\n"),
        actions: [{ id: "ok", label: "好" }],
      });
    }
    if (failures.length > 0) {
      reportError(failures.join("\n"));
    }
  }

  function reportFailures(failures: string[]) {
    if (failures.length > 0) reportError(failures.join("\n"));
  }

  async function handleImport() {
    if (busy() !== null) return;
    const batch = await pickImportBatch();
    reportFailures(batch.failures);
    await addBooks(batch.entries);
  }

  async function handleOpenFiles(paths: string[]) {
    if (busy() !== null) return;
    const batch = await readOpenedPaths(paths);
    reportFailures(batch.failures);
    await addBooks(batch.entries);
  }

  async function handleDrop(items: { name: string; file?: File; uri?: string }[]) {
    if (busy() !== null) return;
    const batch = await readDroppedItems(items);
    reportFailures(batch.failures);
    await addBooks(batch.entries);
  }

  effect(() =>
    Application.on("openFiles", ({ paths }) => {
      void handleOpenFiles(paths);
    }),
  );

  async function handleOpen(book: BookMeta) {
    if (busy() !== null) return;
    busy.set("正在打开…");
    try {
      let content = await loadBook(book.id);
      if (!content && book.online) {
        await ensureOnlineBook(book).catch(() => null);
        content = await loadBook(book.id);
      }
      if (!content) {
        if (!hasCloudCopy(book)) {
          throw new Error(
            book.local === false
              ? `《${book.title}》的正文还没备份到云端`
              : "这本书的内容不见了，请重新导入",
          );
        }
        const store = sync();
        if (!syncSupported || !syncConfigured(store.config)) {
          throw new Error("这本书在云端，先在「同步」里配置并完成同步，再打开");
        }
        busy.set("正在下载…");
        await downloadBookContent(book, store.config);
        busy.set("正在打开…");
        content = await loadBook(book.id);
      }
      const storedProgress = await loadProgress(book.id);
      if (!content) throw new Error("这本书的内容不见了，请重新导入");
      const progress = storedProgress ?? {
        chapter: 0,
        fraction: 0,
        percent: 0,
        updatedAt: 0,
      };
      const initialChapter = content.online
        ? await loadChapter(book.id, progress.chapter).catch(() => undefined)
        : undefined;
      const meta = { ...book, local: true, openedAt: Date.now() };
      lastProgress = progress;
      openingReader = true;
      readerState.set({ meta, content, initial: progress, initialChapter });
      activeNav().push({ name: "reader", id: book.id });
      openingReader = false;

      const list = books().map((item) => (item.id === book.id ? meta : item));
      books.set(list);
      void saveLibrary(list);
    } catch (e) {
      reportError(messageOf(e));
    } finally {
      busy.set(null);
    }
  }

  function handleBackFromReader() {
    activeNav().pop();
    handleDismiss();
  }

  function handleDismiss() {
    const state = readerState();
    if (state) {
      const percent = lastProgress?.percent ?? state.meta.percent;
      const list = books().map((item) =>
        item.id === state.meta.id ? { ...item, percent, openedAt: Date.now() } : item,
      );
      books.set(list);
      void saveLibrary(list);
    }
    lastProgress = null;
    readerState.set(null);
  }

  effect(() => {
    const stacks = [libraryNav.routes(), discoverNav.routes(), myNav.routes()];
    if (
      !openingReader &&
      readerState() !== null &&
      !stacks.some((routes) => routes.some((route) => route.name === "reader"))
    ) {
      untracked(() => handleDismiss());
    }
  });

  function handleProgress(progress: ReadingProgress) {
    lastProgress = progress;
    const state = readerState();
    if (state) void saveProgress(state.meta.id, progress);
  }

  async function updateSyncStore(patch: Partial<SyncStore>): Promise<SyncStore> {
    const next: SyncStore = { ...sync(), ...patch };
    sync.set(next);
    await saveSyncStore(next);
    return next;
  }

  function handleSettings(next: ReaderSettings) {
    settings.set(next);
    void saveSettings(next);
    void updateSyncStore({ settingsUpdatedAt: Date.now() });
  }

  async function handleDelete(book: BookMeta) {
    busy.set("正在删除…");
    try {
      await deleteContent(book.id);
      const list = books().filter((item) => item.id !== book.id);
      books.set(list);
      await saveLibrary(list);
      await updateSyncStore({
        removed: { ...sync().removed, [book.id]: Date.now() },
      });
    } catch (e) {
      reportError(messageOf(e));
    }
    busy.set(null);
  }

  async function requestDeleteMany(targets: BookMeta[]): Promise<boolean> {
    if (targets.length === 0) return false;
    const result = await AlertDialog.show({
      title: `删除 ${targets.length} 本书？`,
      description: "选中的书会从书架上移除，阅读进度、标注和本机内容也一并删掉。",
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "delete", label: "删除", role: "destructive" },
      ],
    });
    if (result.action !== "delete") return false;
    busy.set("正在删除…");
    const ids = new Set(targets.map((book) => book.id));
    try {
      for (const book of targets) await deleteContent(book.id);
      const list = books().filter((item) => !ids.has(item.id));
      books.set(list);
      await saveLibrary(list);
      const now = Date.now();
      const removed = { ...sync().removed };
      for (const book of targets) removed[book.id] = now;
      await updateSyncStore({ removed });
      return true;
    } catch (e) {
      reportError(messageOf(e));
      return false;
    } finally {
      busy.set(null);
    }
  }

  function handleSyncConfig(patch: Partial<SyncConfig>) {
    void updateSyncStore({ config: { ...sync().config, ...patch } });
  }

  function handleSyncAuto(auto: boolean) {
    void updateSyncStore({ auto });
  }

  async function handleBackup(book: BookMeta) {
    if (busy() !== null) return;
    const config = sync().config;
    if (!syncConfigured(config)) {
      reportError("先在「同步」里填好云端账号和密码");
      return;
    }
    busy.set("正在备份…");
    try {
      const current = books().find((item) => item.id === book.id) ?? book;
      const next = await backupBookContent(current, config);
      const list = books().map((item) => (item.id === next.id ? next : item));
      books.set(list);
      await saveLibrary(list);
      const message = `已把《${next.title}》备份到云端，下次同步会同步给其它设备`;
      syncMessage.set(message);
      await updateSyncStore({ lastMessage: message });
    } catch (e) {
      reportError(messageOf(e));
    }
    busy.set(null);
  }

  async function handleRelease(book: BookMeta) {
    if (busy() !== null) return;
    const current = books().find((item) => item.id === book.id) ?? book;
    if (current.local === false) return;
    if (!hasCloudCopy(current) || !current.hash) {
      reportError("先备份到云端，才能释放本机内容");
      return;
    }
    busy.set("正在释放…");
    try {
      await releaseContent(current.id);
      const list = books().map((item) =>
        item.id === current.id ? { ...item, local: false } : item,
      );
      books.set(list);
      await saveLibrary(list);
      const message = `已释放《${current.title}》的本机内容，云端备份保留`;
      syncMessage.set(message);
      await updateSyncStore({ lastMessage: message });
    } catch (e) {
      reportError(messageOf(e));
    }
    busy.set(null);
  }

  function handleOnlineBookAdded(book: BookMeta) {
    const list = [book, ...books()];
    books.set(list);
    void saveLibrary(list).catch((error) => reportError(messageOf(error)));
  }

  function handleShelfView(next: ShelfView) {
    shelfView.set(next);
    void saveShelfView(next).catch((error) => reportError(messageOf(error)));
  }

  async function handleSaveBookMeta(book: BookMeta, edit: BookMetadataEdit) {
    const result = await updateBookMetadata(book.id, edit);
    const list = books().map((item) => {
      if (item.id !== book.id) return item;
      const next: BookMeta = { ...item, title: result.title, author: result.author };
      if (result.online !== undefined) next.online = result.online;
      if ("cover" in result) {
        if (result.cover) next.cover = result.cover;
        else delete next.cover;
      }
      return next;
    });
    books.set(list);
    await saveLibrary(list);
  }

  async function handleSync() {
    if (syncBusy()) return;
    if (!syncSupported) {
      syncMessage.set("这个平台暂时用不了 WebDAV 同步");
      return;
    }
    if (!syncConfigured(sync().config)) {
      syncMessage.set("先填写云端的账号与密码");
      return;
    }
    stopSyncRequested = false;
    syncStopping.set(false);
    syncBusy.set(true);
    syncDone.set(0);
    syncTotal.set(0);
    syncMessage.set("正在同步…");
    syncProblems.set([]);
    try {
      const result = await runFullSync({
        books: books(),
        settings: settings(),
        store: sync(),
        latestStore: () => sync(),
        onProgress: (done, total) => {
          syncDone.set(done);
          syncTotal.set(total);
        },
        shouldStop: () => stopSyncRequested,
      });
      books.set(result.books);
      if (result.settings) settings.set(result.settings);
      sync.set(result.store);
      syncMessage.set(result.message);
      syncProblems.set(result.problems);
    } catch (error) {
      syncMessage.set(syncErrorMessage(error));
    } finally {
      syncBusy.set(false);
      syncStopping.set(false);
    }
  }

  function handleStopSync() {
    stopSyncRequested = true;
    syncStopping.set(true);
  }

  async function handleTestConnection(): Promise<string> {
    const config = sync().config;
    if (!syncConfigured(config)) throw new Error("先填写云端的账号与密码");
    return davTest(config);
  }

  let bootedOnce = false;
  effect(() => {
    if (!boot()) return;
    if (bootedOnce) return;
    bootedOnce = true;
    const store = sync();
    if (store.auto && syncSupported && syncConfigured(store.config)) void handleSync();
  });

  function renderMediaPlayer(
    route: Extract<Route, { name: "media-player" }>,
  ) {
    return (
      <MediaPlayerPage
        sourceId={route.sourceId}
        sourceName={route.sourceName}
        sourceType={route.sourceType}
        book={route.book}
        chapters={route.chapters}
        index={route.index}
        onBack={() => activeNav().pop()}
        backLabel="返回详情"
      />
    );
  }

  function openMiniPlayer() {
    const session = audioSession();
    if (!session) return;
    activeNav().push({
      name: "media-player",
      sourceId: session.sourceId,
      sourceName: session.sourceName,
      sourceType: session.sourceType,
      book: session.book,
      chapters: session.chapters,
      index: audioChapter(),
    });
  }

  function renderReader() {
    const state = readerState();
    if (!state) {
      return (
        <Page title="阅读" desktopHeader={false}>
          <View class="flex-1" />
        </Page>
      );
    }
    return (
      <Reader
        meta={state.meta}
        content={state.content}
        initial={state.initial}
        initialChapter={state.initialChapter}
        settings={settings}
        onSettings={handleSettings}
        onProgress={handleProgress}
        onBack={handleBackFromReader}
        onDismiss={handleDismiss}
      />
    );
  }

  async function requestDelete(book: BookMeta) {
    const result = await AlertDialog.show({
      title: "删除这本书？",
      description: `《${book.title}》会从书架上移除，阅读进度也一并删掉。`,
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "delete", label: "删除", role: "destructive" },
      ],
    });
    if (result.action === "delete") await handleDelete(book);
  }

  return (
    <View class="flex-1 bg-background">
      <If when={boot()} else={<Splash />}>
        <View class="flex-1">
          <If when={!mobile && tabsVisible()}>
            <View class="flex-row items-center gap-4 border-b border-border bg-card px-5 py-2">
              <Text class="text-base font-semibold text-foreground">Quire</Text>
              <Tabs
                orientation="horizontal"
                accessibilityLabel="主导航"
                class="flex-row items-center"
                indicatorClass="inset-y-0 rounded-lg bg-muted"
              >
                <Each of={DESKTOP_TABS} key={(tab) => tab.testID}>
                  {(tab) => (
                    <Tab
                      testID={tab().testID}
                      selected={rootTab() === tab().index}
                      onPress={() => selectTab(tab().index)}
                      accessibilityLabel={tab().accessibilityLabel}
                      class="flex-row items-center gap-1.5 rounded-lg px-3 py-1.5"
                    >
                      <Image
                        src={tab().icon}
                        accessibilityElementsHidden
                        style={{
                          width: 18,
                          height: 18,
                          tintColor:
                            rootTab() === tab().index
                              ? token("foreground")
                              : token("muted-foreground"),
                        }}
                        fadeDuration={0}
                      />
                      <Text class="text-sm text-foreground">{tab().label}</Text>
                    </Tab>
                  )}
                </Each>
              </Tabs>
            </View>
          </If>
          <If when={mountedTabs().library}>
            <View
              class="flex-1"
              style={{ display: activeTab() === 0 ? "flex" : "none" }}
            >
              <NavStack state={libraryNav} style={{ flex: 1 }} testID="nav">
                {(route) => {
                  if (route.name === "library") {
                    return (
                      <Library
                        books={books}
                        view={shelfView}
                        onChangeView={handleShelfView}
                        onOpen={handleOpen}
                        onImport={handleImport}
                        onDelete={requestDelete}
                        onDeleteMany={requestDeleteMany}
                        onEdit={(book) => editingBook.set(book)}
                        onBackup={(book) => void handleBackup(book)}
                        onRelease={(book) => void handleRelease(book)}
                        onDrop={handleDrop}
                        onSelectingChange={(value) => shelfSelecting.set(value)}
                      />
                    );
                  }
                  if (route.name === "media-player") {
                    return renderMediaPlayer(route);
                  }
                  if (route.name === "reader") return renderReader();
                  return <View class="flex-1" />;
                }}
              </NavStack>
            </View>
          </If>
          <If when={mountedTabs().discover}>
            <View
              class="flex-1"
              style={{ display: activeTab() === 1 ? "flex" : "none" }}
            >
              <NavStack state={discoverNav} style={{ flex: 1 }} testID="nav-discover">
                {(route) => {
                  if (route.name === "discover") {
                    return (
                      <DiscoverPage
                        onOpenDetail={openDiscoverHit}
                        onOpenSearch={() => discoverNav.push({ name: "discover-search" })}
                      />
                    );
                  }
                  if (route.name === "discover-search") {
                    return (
                      <SearchPage
                        books={books}
                        onOpenDetail={openDiscoverHit}
                        onBack={() => discoverNav.pop()}
                      />
                    );
                  }
                  if (route.name === "discover-rss") {
                    return <RssPage onBack={() => discoverNav.pop()} />;
                  }
                  if (route.name === "book-detail") {
                    return (
                      <BookDetailPage
                        hit={route.hit}
                        books={books}
                        onAdded={handleOnlineBookAdded}
                        onBack={() => discoverNav.pop()}
                        onPreviewChapter={(input) =>
                          discoverNav.push({ name: "chapter-preview", ...input })
                        }
                      />
                    );
                  }
                  if (route.name === "chapter-preview") {
                    return (
                      <ChapterPreviewPage
                        sourceId={route.sourceId}
                        book={route.book}
                        chapter={route.chapter}
                        index={route.index}
                        onBack={() => discoverNav.pop()}
                      />
                    );
                  }
                  if (route.name === "media") {
                    return (
                      <MediaPage
                        onOpen={(entry) =>
                          discoverNav.push({ name: "media-detail", hit: hitOfMediaEntry(entry), fromMedia: true })
                        }
                        onOpenDiscover={() => discoverNav.pop()}
                        onBack={() => discoverNav.pop()}
                      />
                    );
                  }
                  if (route.name === "media-detail") {
                    return (
                      <MediaDetailPage
                        hit={route.hit}
                        onBack={() => discoverNav.pop()}
                        backLabel={route.fromMedia ? "返回媒体" : "返回发现"}
                        onPlay={(input) =>
                          discoverNav.push({
                            name: "media-player",
                            sourceId: route.hit.sourceId,
                            sourceName: route.hit.sourceName,
                            sourceType: input.sourceType,
                            book: input.book,
                            chapters: input.chapters,
                            index: input.index,
                          })
                        }
                      />
                    );
                  }
                  if (route.name === "media-player") {
                    return renderMediaPlayer(route);
                  }
                  return <View class="flex-1" />;
                }}
              </NavStack>
            </View>
          </If>
          <If when={mountedTabs().my}>
            <View
              class="flex-1"
              style={{ display: activeTab() === 2 ? "flex" : "none" }}
            >
              <NavStack state={myNav} style={{ flex: 1 }} testID="nav-my">
                {(route) => {
                  if (route.name === "my") {
                    return (
                      <MyPage
                        books={books}
                        settings={settings}
                        syncSupported={syncSupported}
                        settingsOpen={appSettingsOpen}
                        onSettingsOpen={(open) => appSettingsOpen.set(open)}
                        onSettings={handleSettings}
                        onOpenStats={() => myNav.push({ name: "stats" })}
                        onOpenSync={() => myNav.push({ name: "sync" })}
                        onOpenSources={() => myNav.push({ name: "source-manage" })}
                        onOpenRss={() => myNav.push({ name: "discover-rss" })}
                        onOpenMedia={() => myNav.push({ name: "media" })}
                      />
                    );
                  }
                  if (route.name === "stats") {
                    return (
                      <StatsPage
                        books={books}
                        onOpen={(book) => void handleOpen(book)}
                        onBack={() => myNav.pop()}
                      />
                    );
                  }
                  if (route.name === "sync") {
                    return (
                      <SyncPage
                        store={sync}
                        supported={syncSupported}
                        busy={syncBusy}
                        stopping={syncStopping}
                        done={syncDone}
                        total={syncTotal}
                        message={syncMessage}
                        problems={syncProblems}
                        onConfig={handleSyncConfig}
                        onAuto={handleSyncAuto}
                        onSync={() => void handleSync()}
                        onStop={handleStopSync}
                        onTest={handleTestConnection}
                        onBack={() => myNav.pop()}
                      />
                    );
                  }
                  if (route.name === "source-manage") {
                    return <SourceManagePage onBack={() => myNav.pop()} />;
                  }
                  if (route.name === "discover-rss") {
                    return <RssPage onBack={() => myNav.pop()} backLabel="返回我的" />;
                  }
                  if (route.name === "media") {
                    return (
                      <MediaPage
                        backLabel="返回我的"
                        onOpen={(entry) =>
                          myNav.push({
                            name: "media-detail",
                            hit: hitOfMediaEntry(entry),
                            fromMedia: true,
                          })
                        }
                        onOpenDiscover={() => {
                          myNav.pop();
                          selectTab(1);
                        }}
                        onBack={() => myNav.pop()}
                      />
                    );
                  }
                  if (route.name === "media-detail") {
                    return (
                      <MediaDetailPage
                        hit={route.hit}
                        onBack={() => myNav.pop()}
                        backLabel={route.fromMedia ? "返回媒体" : "返回我的"}
                        onPlay={(input) =>
                          myNav.push({
                            name: "media-player",
                            sourceId: route.hit.sourceId,
                            sourceName: route.hit.sourceName,
                            sourceType: input.sourceType,
                            book: input.book,
                            chapters: input.chapters,
                            index: input.index,
                          })
                        }
                      />
                    );
                  }
                  if (route.name === "media-player") {
                    return renderMediaPlayer(route);
                  }
                  if (route.name === "reader") return renderReader();
                  return <View class="flex-1" />;
                }}
              </NavStack>
            </View>
          </If>
          <If when={showMiniPlayer()}>
            <View
              style={{
                marginBottom: mobile
                  ? tabsVisible()
                    ? "calc(env(safe-area-inset-bottom) + 56px)"
                    : "env(safe-area-inset-bottom)"
                  : 0,
              }}
            >
              <MediaMiniPlayer onOpen={openMiniPlayer} />
            </View>
          </If>
          <If when={mobile}>
            <TabBar
              items={tabItems()}
              selectedIndex={rootTab()}
              onChange={(event) => selectTab(event.index)}
              hidden={!tabsVisible()}
              class={
                platform.os === "android"
                  ? "absolute inset-x-0 bottom-0 bg-background"
                  : "absolute inset-x-0 bottom-0"
              }
            />
          </If>
        </View>
      </If>

      <Dialog
        open={busyOverlay() !== null}
        animation="fade"
        class="rounded-2xl border border-border bg-card px-6 py-5"
        style={{ minWidth: 200, marginHorizontal: "auto", marginVertical: "auto" }}
        backdropClass="bg-black/30"
      >
        <View class="items-center gap-1">
          <Text class="text-sm text-muted-foreground">{busyOverlay() ?? ""}</Text>
        </View>
      </Dialog>
      <BookEditSheet
        book={editingBook}
        onClose={() => editingBook.set(null)}
        onSave={handleSaveBookMeta}
      />
      <SourceBrowserHost />
      <VerificationCodeHost />
      <ToastHost />
    </View>
  );
}

function Splash() {
  return (
    <View class="flex-1 items-center justify-center gap-3">
      <Text class="text-4xl">📖</Text>
      <Text class="text-sm text-muted-foreground">正在打开书架…</Text>
    </View>
  );
}

mount(App);
