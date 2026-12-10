import { mount, Picker, resource, signal, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { Library } from "./src/Library";
import { Reader } from "./src/Reader";
import { messageOf } from "./src/theme";
import {
  importBook,
  loadBook,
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
}

function sortBooks(books: BookMeta[]): BookMeta[] {
  return [...books].sort((a, b) => (b.openedAt || b.addedAt) - (a.openedAt || a.addedAt));
}

function App() {
  const books = signal<BookMeta[]>([]);
  const settings = signal<ReaderSettings>({ ...DEFAULT_SETTINGS });
  const readerState = signal<ReaderState | null>(null);
  const busy = signal<string | null>(null);
  const error = signal<string | null>(null);
  const pendingDelete = signal<BookMeta | null>(null);

  let lastProgress: ReadingProgress | null = null;

  const boot = resource(
    async () => {
      const [list, storedSettings] = await Promise.all([loadLibrary(), loadSettings()]);
      books.set(sortBooks(list));
      settings.set(storedSettings);
      return true;
    },
    { initialValue: false },
  );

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
      error.set(messageOf(e));
      return;
    }
    if (picked.length === 0) return;

    busy.set("正在导入…");
    const added: BookMeta[] = [];
    const failures: string[] = [];
    for (const file of picked) {
      try {
        if (file.status !== "read" || !file.file) throw new Error("文件太大，读不进来");
        const bytes = new Uint8Array(await file.file.arrayBuffer());
        added.push(await importBook(file.name, bytes));
      } catch (e) {
        failures.push(`${file.name}：${messageOf(e)}`);
      }
    }

    if (added.length > 0) {
      const list = sortBooks([...added, ...books()]);
      books.set(list);
      try {
        await saveLibrary(list);
      } catch (e) {
        error.set(messageOf(e));
      }
    }
    busy.set(null);
    if (failures.length > 0) error.set(failures.join("\n"));
  }

  async function handleOpen(book: BookMeta) {
    if (busy() !== null) return;
    busy.set("正在打开…");
    try {
      const content = await loadBook(book.id);
      if (!content) throw new Error("这本书的内容不见了，请重新导入");
      const progress = (await loadProgress(book.id)) ?? {
        chapter: 0,
        fraction: 0,
        percent: 0,
        updatedAt: 0,
      };
      const meta = { ...book, openedAt: Date.now() };
      lastProgress = progress;
      readerState.set({ meta, content, initial: progress });

      const list = sortBooks(books().map((item) => (item.id === book.id ? meta : item)));
      books.set(list);
      void saveLibrary(list);
    } catch (e) {
      error.set(messageOf(e));
    } finally {
      busy.set(null);
    }
  }

  function handleBack() {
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

  function handleProgress(progress: ReadingProgress) {
    lastProgress = progress;
    const state = readerState();
    if (state) void saveProgress(state.meta.id, progress);
  }

  function handleSettings(next: ReaderSettings) {
    settings.set(next);
    void saveSettings(next);
  }

  async function handleDelete() {
    const book = pendingDelete();
    pendingDelete.set(null);
    if (!book) return;
    busy.set("正在删除…");
    try {
      await deleteContent(book.id);
      const list = books().filter((item) => item.id !== book.id);
      books.set(list);
      await saveLibrary(list);
    } catch (e) {
      error.set(messageOf(e));
    }
    busy.set(null);
  }

  return (
    <View class="flex-1 bg-background pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]">
      <If when={boot()} else={<Splash />}>
        <If when={readerState()} else={<Library books={books} onOpen={handleOpen} onImport={handleImport} onDelete={(book) => pendingDelete.set(book)} />}>
          {(state) => (
            <Reader
              meta={state().meta}
              content={state().content}
              initial={state().initial}
              settings={settings}
              onSettings={handleSettings}
              onProgress={handleProgress}
              onBack={handleBack}
            />
          )}
        </If>
      </If>

      <Dialog
        open={busy() !== null}
        animation="fade"
        class="rounded-2xl bg-card px-6 py-5"
        style={{ minWidth: 200, marginHorizontal: "auto", marginVertical: "auto" }}
        backdropStyle={{ backgroundColor: "rgba(0,0,0,0.30)" }}
      >
        <View class="items-center gap-1">
          <Text class="text-sm text-muted-foreground">{busy() ?? ""}</Text>
        </View>
      </Dialog>

      <Dialog
        open={pendingDelete() !== null}
        onOpenChange={(event) => {
          if (!event.open) pendingDelete.set(null);
        }}
        animation="fade"
        class="rounded-2xl bg-card p-5"
        style={{ width: 320, marginHorizontal: "auto", marginVertical: "auto" }}
        backdropStyle={{ backgroundColor: "rgba(0,0,0,0.35)" }}
      >
        <View class="gap-4">
          <Text class="text-base font-semibold text-foreground">删除这本书？</Text>
          <Text class="text-sm text-muted-foreground">
            《{pendingDelete()?.title ?? ""}》会从书架上移除，阅读进度也一并删掉。
          </Text>
          <View class="flex-row justify-end gap-2">
            <View
              role="button"
              onPress={() => pendingDelete.set(null)}
              class="rounded-lg px-4 py-2 active:bg-muted"
              testID="delete-cancel"
            >
              <Text class="text-sm text-foreground">取消</Text>
            </View>
            <View
              role="button"
              onPress={handleDelete}
              class="rounded-lg bg-destructive px-4 py-2 active:opacity-85"
              testID="delete-confirm"
            >
              <Text class="text-sm text-white">删除</Text>
            </View>
          </View>
        </View>
      </Dialog>

      <Dialog
        open={error() !== null}
        onOpenChange={(event) => {
          if (!event.open) error.set(null);
        }}
        animation="fade"
        class="rounded-2xl bg-card p-5"
        style={{ width: 340, marginHorizontal: "auto", marginVertical: "auto" }}
        backdropStyle={{ backgroundColor: "rgba(0,0,0,0.35)" }}
      >
        <View class="gap-4">
          <Text class="text-base font-semibold text-foreground">出了点问题</Text>
          <Text class="text-sm text-muted-foreground" style={{ lineHeight: 20 }}>
            {error() ?? ""}
          </Text>
          <View class="flex-row justify-end">
            <View
              role="button"
              onPress={() => error.set(null)}
              class="rounded-lg bg-primary px-5 py-2 active:opacity-85"
              testID="error-close"
            >
              <Text class="text-sm text-primary-foreground">好</Text>
            </View>
          </View>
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
