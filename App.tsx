import { computed, effect, Image, mount, Picker, platform, resource, signal, Text, token, View } from "nsh";
import { AlertDialog, createNavStack, Dialog, NavPage, NavStack, Tab, Tabs } from "nsh/base";
import { Icon as TabBarIcon, TabBar, type TabBarItem } from "nsh/mobile";
import { Application } from "nsh/desktop";
import { readFile } from "fs/promises";
import { DiscoverPage } from "./src/DiscoverPage";
import { Library } from "./src/Library";
import { Reader } from "./src/Reader";
import { StatsPage } from "./src/StatsPage";
import { SyncPage } from "./src/SyncPage";
import { messageOf } from "./src/theme";
import shelfIcon from "./src/icons/shelf.svg";
import searchIcon from "./src/icons/search.svg";
import statsIcon from "./src/icons/stats.svg";
import {
  backupBookContent,
  defaultSyncStore,
  downloadBookContent,
  hasCloudCopy,
  loadSyncStore,
  performSync,
  saveSyncStore,
  syncConfigured,
  syncErrorMessage,
  syncReportText,
  type SyncConfig,
  type SyncProblem,
  type SyncStore,
} from "./src/sync";
import { davTest } from "./src/webdav";
import {
  importBook,
  loadBook,
  loadChapter,
  loadLibrary,
  loadProgress,
  loadSettings,
  loadShelfView,
  releaseContent,
  saveLibrary,
  saveProgress,
  saveSettings,
  saveShelfView,
  deleteContent,
} from "./src/store";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHELF_VIEW,
  type BookMeta,
  type BookText,
  type ReaderSettings,
  type ReadingProgress,
  type ShelfView,
} from "./src/types";

interface ReaderState {
  meta: BookMeta;
  content: BookText;
  initial: ReadingProgress;
  initialHtml?: string;
}

type Route =
  | { name: "library" }
  | { name: "reader"; id: string }
  | { name: "sync" }
  | { name: "discover" }
  | { name: "stats" };

const SHELF_TAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5v-15"/><path d="M9 7h7"/><path d="M9 11h5"/></svg>`;
const DISCOVER_TAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5 21 21"/></svg>`;
const STATS_TAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16"/><path d="M7 16V10M12 16V5M17 16v-7"/></svg>`;
const TAB_ITEMS: TabBarItem[] = [
  {
    title: "书架",
    icon: TabBarIcon({ symbol: "books.vertical", svg: SHELF_TAB_SVG }),
    selectedIcon: TabBarIcon({ symbol: "books.vertical", svg: SHELF_TAB_SVG }),
  },
  {
    title: "发现",
    icon: TabBarIcon({ symbol: "magnifyingglass", svg: DISCOVER_TAB_SVG }),
    selectedIcon: TabBarIcon({ symbol: "magnifyingglass", svg: DISCOVER_TAB_SVG }),
  },
  {
    title: "统计",
    icon: TabBarIcon({ symbol: "chart.bar.doc.horizontal", svg: STATS_TAB_SVG }),
    selectedIcon: TabBarIcon({ symbol: "chart.bar.doc.horizontal", svg: STATS_TAB_SVG }),
  },
];


/** Errors are the platform's alert: UIAlertController, a Material dialog, a desktop one. */
function reportError(message: string) {
  void AlertDialog.show({
    title: "出了点问题",
    description: message,
    actions: [{ id: "ok", label: "好" }],
  });
}

/** A dropped local file comes as a `file:` URL. */
function pathOfFileUri(uri: string): string | null {
  if (!uri.startsWith("file:")) return null;
  try {
    let path = decodeURIComponent(new URL(uri).pathname);
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    return path;
  } catch {
    return null;
  }
}

function App() {
  const nav = createNavStack<Route>([{ name: "library" }]);
  const books = signal<BookMeta[]>([]);
  const settings = signal<ReaderSettings>({ ...DEFAULT_SETTINGS });
  const shelfView = signal<ShelfView>({ ...DEFAULT_SHELF_VIEW });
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
  const rootTab = computed(() => {
    const routes = nav.routes();
    const top = routes[routes.length - 1];
    if (top?.name === "discover") return 1;
    if (top?.name === "stats") return 2;
    return 0;
  });
  const tabsVisible = computed(() => {
    const routes = nav.routes();
    const top = routes[routes.length - 1];
    return top?.name === "library" || top?.name === "discover" || top?.name === "stats";
  });

  function selectTab(index: number) {
    const route: Route =
      index === 1 ? { name: "discover" } : index === 2 ? { name: "stats" } : { name: "library" };
    const routes = nav.routes();
    if (routes[routes.length - 1]?.name === route.name) return;
    nav.setRoutes([route]);
  }
  let stopSyncRequested = false;
  // Opening a book is covered by the native push transition; a modal that
  // fades in and out on top only makes a fast open feel slow.
  const busyOverlay = computed(() => {
    const text = busy();
    return text !== null && text !== "正在打开…" ? text : null;
  });

  let lastProgress: ReadingProgress | null = null;
  // Between setting the reader state and pushing its route, the route list is
  // still the old one; the route check below must not mistake that for a pop.
  let openingReader = false;

  const boot = resource(
    async () => {
      const [list, storedSettings, storedSync, storedShelfView] = await Promise.all([
        loadLibrary(),
        loadSettings(),
        loadSyncStore(),
        loadShelfView(),
      ]);
      books.set(list);
      settings.set(storedSettings);
      sync.set(storedSync);
      shelfView.set(storedShelfView);
      return true;
    },
    { initialValue: false },
  );

  async function addBooks(entries: { name: string; bytes: Uint8Array }[]) {
    if (entries.length === 0 || busy() !== null) return;
    busy.set("正在导入…");
    const added: BookMeta[] = [];
    const failures: string[] = [];
    for (const entry of entries) {
      try {
        added.push(await importBook(entry.name, entry.bytes));
      } catch (e) {
        failures.push(`${entry.name}：${messageOf(e)}`);
      }
    }

    if (added.length > 0) {
      const list = [...added, ...books()];
      books.set(list);
      try {
        await saveLibrary(list);
      } catch (e) {
        reportError(messageOf(e));
      }
    }
    busy.set(null);
    if (failures.length > 0) {
      reportError(failures.join("\n"));
    } else if (added.length > 0) {
    }
  }

  async function handleImport() {
    if (busy() !== null) return;
    let picked;
    try {
      picked = await Picker.pickFiles({
        multiple: true,
        filters: [{ name: "电子书", extensions: ["epub", "txt"] }],
        maxSize: 256 * 1024 * 1024,
      });
    } catch (e) {
      reportError(messageOf(e));
      return;
    }
    if (picked.length === 0) return;

    const entries: { name: string; bytes: Uint8Array }[] = [];
    const failures: string[] = [];
    for (const file of picked) {
      if (file.status !== "read" || !file.file) {
        failures.push(`${file.name}：文件太大，读不进来`);
        continue;
      }
      try {
        entries.push({ name: file.name, bytes: new Uint8Array(await file.file.arrayBuffer()) });
      } catch (e) {
        failures.push(`${file.name}：${messageOf(e)}`);
      }
    }
    if (failures.length > 0) {
      reportError(failures.join("\n"));
    }
    await addBooks(entries);
  }

  /** Files the system opened with the app (Files, Safari, AirDrop, a desktop double click). */
  async function handleOpenFiles(paths: string[]) {
    if (busy() !== null) return;
    const entries: { name: string; bytes: Uint8Array }[] = [];
    const failures: string[] = [];
    for (const path of paths) {
      const name = path.split("/").pop() || path;
      try {
        entries.push({ name, bytes: await readFile(path) });
      } catch (e) {
        failures.push(`${name}：${messageOf(e)}`);
      }
    }
    if (failures.length > 0) reportError(failures.join("\n"));
    await addBooks(entries);
  }

  /** Files dragged onto the shelf (an iPad drag from Files, a desktop drop). */
  async function handleDrop(items: { name: string; file?: File; uri?: string }[]) {
    if (busy() !== null) return;
    const entries: { name: string; bytes: Uint8Array }[] = [];
    const failures: string[] = [];
    for (const item of items) {
      try {
        if (item.file) {
          entries.push({ name: item.name, bytes: new Uint8Array(await item.file.arrayBuffer()) });
        } else if (item.uri) {
          const path = pathOfFileUri(item.uri);
          if (!path) throw new Error("只支持本地文件");
          entries.push({ name: item.name, bytes: await readFile(path) });
        }
      } catch (e) {
        failures.push(`${item.name}：${messageOf(e)}`);
      }
    }
    if (failures.length > 0) {
      reportError(failures.join("\n"));
    }
    await addBooks(entries);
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
      // Read the chapter the reader opens on before pushing the page, so it
      // paints its text on the first frame instead of a "正在排版…" placeholder.
      const initialHtml = await loadChapter(book.id, progress.chapter).catch(() => undefined);
      const meta = { ...book, local: true, openedAt: Date.now() };
      lastProgress = progress;
      openingReader = true;
      readerState.set({ meta, content, initial: progress, initialHtml });
      nav.push({ name: "reader", id: book.id });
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
    nav.pop();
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

  // A back that the app did not route through `onDismiss` (some hosts and
  // browser back) still leaves the shelf consistent.
  effect(() => {
    const routes = nav.routes();
    if (!openingReader && readerState() !== null && !routes.some((route) => route.name === "reader")) {
      handleDismiss();
    }
  });

  function handleProgress(progress: ReadingProgress) {
    lastProgress = progress;
    const state = readerState();
    if (state) void saveProgress(state.meta.id, progress);
  }

  function handleSettings(next: ReaderSettings) {
    settings.set(next);
    void saveSettings(next);
    const state = sync();
    const nextStore: SyncStore = { ...state, settingsUpdatedAt: Date.now() };
    sync.set(nextStore);
    void saveSyncStore(nextStore);
  }

  async function handleDelete(book: BookMeta) {
    busy.set("正在删除…");
    try {
      await deleteContent(book.id);
      const list = books().filter((item) => item.id !== book.id);
      books.set(list);
      await saveLibrary(list);
      const state = sync();
      const nextStore: SyncStore = {
        ...state,
        removed: { ...state.removed, [book.id]: Date.now() },
      };
      sync.set(nextStore);
      await saveSyncStore(nextStore);
    } catch (e) {
      reportError(messageOf(e));
    }
    busy.set(null);
  }

  function handleSyncConfig(patch: Partial<SyncConfig>) {
    const state = sync();
    const nextStore: SyncStore = { ...state, config: { ...state.config, ...patch } };
    sync.set(nextStore);
    void saveSyncStore(nextStore);
  }

  function handleSyncAuto(auto: boolean) {
    const state = sync();
    const nextStore: SyncStore = { ...state, auto };
    sync.set(nextStore);
    void saveSyncStore(nextStore);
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
      const state = sync();
      const message = `已把《${next.title}》备份到云端，下次同步会同步给其它设备`;
      const nextStore: SyncStore = { ...state, lastMessage: message };
      sync.set(nextStore);
      syncMessage.set(message);
      await saveSyncStore(nextStore);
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
      const state = sync();
      const message = `已释放《${current.title}》的本机内容，云端备份保留`;
      const nextStore: SyncStore = { ...state, lastMessage: message };
      sync.set(nextStore);
      syncMessage.set(message);
      await saveSyncStore(nextStore);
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
      const currentBooks = books();
      const progress: Record<string, ReadingProgress> = {};
      for (const book of currentBooks) {
        const saved = await loadProgress(book.id);
        if (saved) progress[book.id] = saved;
      }
      const state = sync();
      const outcome = await performSync({
        config: state.config,
        books: currentBooks,
        progress,
        settings: settings(),
        settingsUpdatedAt: state.settingsUpdatedAt,
        removed: state.removed,
        onProgress: (done, total) => {
          syncDone.set(done);
          syncTotal.set(total);
        },
        shouldStop: () => stopSyncRequested,
      });

      const list = outcome.books;
      books.set(list);
      await saveLibrary(list);
      for (const [id, place] of Object.entries(outcome.progress)) {
        await saveProgress(id, place);
      }
      for (const id of outcome.droppedLocal) {
        await deleteContent(id).catch(() => {});
      }

      const latest = sync();
      let nextSettingsUpdatedAt = outcome.settingsUpdatedAt;
      if (outcome.settingsUpdatedAt > latest.settingsUpdatedAt) {
        settings.set(outcome.settings);
        await saveSettings(outcome.settings);
      } else if (latest.settingsUpdatedAt > outcome.settingsUpdatedAt) {
        nextSettingsUpdatedAt = latest.settingsUpdatedAt;
      }

      const removed = { ...latest.removed };
      for (const [id, at] of Object.entries(outcome.removed)) {
        removed[id] = Math.max(removed[id] ?? 0, at);
      }
      const message = syncReportText(outcome.report);
      const nextStore: SyncStore = {
        ...latest,
        removed,
        settingsUpdatedAt: nextSettingsUpdatedAt,
        lastSync: Date.now(),
        lastMessage: message,
      };
      sync.set(nextStore);
      await saveSyncStore(nextStore);
      syncMessage.set(message);
      syncProblems.set(outcome.report.problems);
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

  /** The platform's own confirmation, with the system's destructive button. */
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
                <Tab
                  testID="tab-library"
                  selected={rootTab() === 0}
                  onPress={() => selectTab(0)}
                  accessibilityLabel="书架"
                  class="flex-row items-center gap-1.5 rounded-lg px-3 py-1.5"
                >
                  <Image
                    src={shelfIcon}
                    accessibilityElementsHidden
                    style={{
                      width: 18,
                      height: 18,
                      tintColor: rootTab() === 0 ? token("foreground") : token("muted-foreground"),
                    }}
                    fadeDuration={0}
                  />
                  <Text class="text-sm text-foreground">书架</Text>
                </Tab>
                <Tab
                  testID="tab-discover"
                  selected={rootTab() === 1}
                  onPress={() => selectTab(1)}
                  accessibilityLabel="发现"
                  class="flex-row items-center gap-1.5 rounded-lg px-3 py-1.5"
                >
                  <Image
                    src={searchIcon}
                    accessibilityElementsHidden
                    style={{
                      width: 18,
                      height: 18,
                      tintColor: rootTab() === 1 ? token("foreground") : token("muted-foreground"),
                    }}
                    fadeDuration={0}
                  />
                  <Text class="text-sm text-foreground">发现</Text>
                </Tab>
                <Tab
                  testID="tab-stats"
                  selected={rootTab() === 2}
                  onPress={() => selectTab(2)}
                  accessibilityLabel="阅读统计"
                  class="flex-row items-center gap-1.5 rounded-lg px-3 py-1.5"
                >
                  <Image
                    src={statsIcon}
                    accessibilityElementsHidden
                    style={{
                      width: 18,
                      height: 18,
                      tintColor: rootTab() === 2 ? token("foreground") : token("muted-foreground"),
                    }}
                    fadeDuration={0}
                  />
                  <Text class="text-sm text-foreground">统计</Text>
                </Tab>
              </Tabs>
            </View>
          </If>
          <NavStack state={nav} style={{ flex: 1 }} testID="nav">
            {(route) => {
              if (route.name === "library") {
                return (
                  <Library
                    books={books}
                    view={shelfView}
                    onChangeView={handleShelfView}
                    onOpen={handleOpen}
                    onImport={handleImport}
                    onSync={() => nav.push({ name: "sync" })}
                    onDelete={requestDelete}
                    onBackup={(book) => void handleBackup(book)}
                    onRelease={(book) => void handleRelease(book)}
                    onDrop={handleDrop}
                  />
                );
              }
              if (route.name === "discover") {
                return <DiscoverPage onAdded={handleOnlineBookAdded} />;
              }
              if (route.name === "stats") {
                return <StatsPage books={books} onOpen={(book) => void handleOpen(book)} />;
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
                  onBack={() => nav.pop()}
                />
              );
            }
            const state = readerState();
            if (!state) {
              return (
                <NavPage title="阅读" style={{ flex: 1 }}>
                  <View class="flex-1" />
                </NavPage>
              );
            }
            return (
              <Reader
                meta={state.meta}
                content={state.content}
                initial={state.initial}
                initialHtml={state.initialHtml}
                settings={settings}
                onSettings={handleSettings}
                onProgress={handleProgress}
                onBack={handleBackFromReader}
                onDismiss={handleDismiss}
              />
            );
            }}
          </NavStack>
          <If when={mobile && tabsVisible()}>
            <TabBar
              items={TAB_ITEMS}
              selectedIndex={rootTab()}
              onChange={(event) => selectTab(event.index)}
              class="bg-background"
            />
          </If>
        </View>
      </If>

      <Dialog
        open={busyOverlay() !== null}
        animation="fade"
        class="rounded-2xl bg-card px-6 py-5"
        style={{ minWidth: 200, marginHorizontal: "auto", marginVertical: "auto" }}
        backdropStyle={{ backgroundColor: "rgba(0,0,0,0.30)" }}
      >
        <View class="items-center gap-1">
          <Text class="text-sm text-muted-foreground">{busyOverlay() ?? ""}</Text>
        </View>
      </Dialog>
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
