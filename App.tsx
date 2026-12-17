import { computed, effect, mount, Picker, resource, signal, Text, View } from "nsh";
import { AlertDialog, createNavStack, Dialog, NavPage, NavStack } from "nsh/base";
import { Application } from "nsh/desktop";
import { readFile } from "fs/promises";
import { Library } from "./src/Library";
import { Reader } from "./src/Reader";
import { messageOf } from "./src/theme";
import {
  importBook,
  loadBook,
  loadChapter,
  loadLibrary,
  loadProgress,
  loadSettings,
  saveLibrary,
  saveProgress,
  saveSettings,
  deleteContent,
} from "./src/store";
import {
  DEFAULT_SETTINGS,
  type BookMeta,
  type BookText,
  type ReaderSettings,
  type ReadingProgress,
} from "./src/types";

interface ReaderState {
  meta: BookMeta;
  content: BookText;
  initial: ReadingProgress;
  initialHtml?: string;
}

type Route = { name: "library" } | { name: "reader"; id: string };

function sortBooks(books: BookMeta[]): BookMeta[] {
  return [...books].sort((a, b) => (b.openedAt || b.addedAt) - (a.openedAt || a.addedAt));
}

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
  const readerState = signal<ReaderState | null>(null);
  const busy = signal<string | null>(null);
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
      const [list, storedSettings] = await Promise.all([loadLibrary(), loadSettings()]);
      books.set(sortBooks(list));
      settings.set(storedSettings);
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
      const list = sortBooks([...added, ...books()]);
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
      const [content, storedProgress] = await Promise.all([
        loadBook(book.id),
        loadProgress(book.id),
      ]);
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
      const meta = { ...book, openedAt: Date.now() };
      lastProgress = progress;
      openingReader = true;
      readerState.set({ meta, content, initial: progress, initialHtml });
      nav.push({ name: "reader", id: book.id });
      openingReader = false;

      const list = sortBooks(books().map((item) => (item.id === book.id ? meta : item)));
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
      const list = sortBooks(
        books().map((item) =>
          item.id === state.meta.id ? { ...item, percent, openedAt: Date.now() } : item,
        ),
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
  }

  async function handleDelete(book: BookMeta) {
    busy.set("正在删除…");
    try {
      await deleteContent(book.id);
      const list = books().filter((item) => item.id !== book.id);
      books.set(list);
      await saveLibrary(list);
    } catch (e) {
      reportError(messageOf(e));
    }
    busy.set(null);
  }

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
        <NavStack state={nav} style={{ flex: 1 }} testID="nav">
          {(route) => {
            if (route.name === "library") {
              return (
                <Library
                  books={books}
                  onOpen={handleOpen}
                  onImport={handleImport}
                  onDelete={requestDelete}
                  onDrop={handleDrop}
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
