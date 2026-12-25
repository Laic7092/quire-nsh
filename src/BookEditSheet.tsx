import { effect, Picker, Scroll, signal, token, untracked, View, type Accessor } from "nsh";
import { AlertDialog } from "nsh/base";
import { loadCover, type BookMetadataEdit } from "./store";
import { messageOf } from "./theme";
import { toBase64 } from "./text";
import type { BookMeta } from "./types";
import { BookCover } from "./ui/BookCover";
import { Field } from "./ui/Field";
import { Sheet } from "./ui/Sheet";
import { TextButton } from "./ui/TextButton";
import { showToast } from "./ui/toast";

export function BookEditSheet(props: {
  book: Accessor<BookMeta | null>;
  onClose: () => void;
  onSave: (book: BookMeta, edit: BookMetadataEdit) => Promise<void>;
}) {
  const title = signal("");
  const author = signal("");
  const preview = signal<string | null>(null);
  const originalUrl = signal<string | null>(null);
  const newCover = signal<{ mime: string; bytes: Uint8Array } | null>(null);
  const coverRemoved = signal(false);
  const busy = signal(false);
  let loadSeq = 0;

  effect(() => {
    const book = props.book();
    const seq = ++loadSeq;
    if (!book) return;
    untracked(() => {
      title.set(book.title);
      author.set(book.author);
      preview.set(null);
      originalUrl.set(null);
      newCover.set(null);
      coverRemoved.set(false);
    });
    void loadCover(book.id)
      .then((url) => {
        if (seq !== loadSeq) return;
        originalUrl.set(url);
        if (newCover() === null && !coverRemoved()) preview.set(url);
      })
      .catch(() => {});
  });

  async function pickCover() {
    if (busy()) return;
    try {
      const picked = await Picker.pickImages({
        multiple: false,
        maxDimension: 1200,
        quality: 0.85,
        format: "compatible",
      });
      const image = picked[0];
      if (!image) return;
      const bytes = new Uint8Array(await image.file.arrayBuffer());
      const mime = image.file.type || "image/jpeg";
      newCover.set({ mime, bytes });
      coverRemoved.set(false);
      preview.set(`data:${mime};base64,${toBase64(bytes)}`);
    } catch (error) {
      showToast(messageOf(error), { testID: "book-edit-note" });
    }
  }

  function removeCover() {
    newCover.set(null);
    coverRemoved.set(true);
    preview.set(null);
  }

  function restoreCover() {
    newCover.set(null);
    coverRemoved.set(false);
    preview.set(originalUrl());
  }

  async function save() {
    const book = props.book();
    if (!book || busy()) return;
    const nextTitle = title().trim();
    if (!nextTitle) {
      showToast("书名不能为空", { testID: "book-edit-note" });
      return;
    }
    busy.set(true);
    try {
      const pending = newCover();
      const edit: BookMetadataEdit = {
        title: nextTitle,
        author: author().trim(),
        ...(pending
          ? { cover: pending }
          : coverRemoved()
            ? { cover: null }
            : {}),
      };
      await props.onSave(book, edit);
      props.onClose();
    } catch (error) {
      showToast(messageOf(error), { testID: "book-edit-note" });
    }
    busy.set(false);
  }

  const shownTitle = () => title().trim() || props.book()?.title || "书";

  const dirty = () => {
    const book = props.book();
    if (!book) return false;
    return (
      title().trim() !== book.title ||
      author().trim() !== (book.author ?? "").trim() ||
      newCover() !== null ||
      coverRemoved()
    );
  };

  async function requestClose() {
    if (busy()) return;
    if (!dirty()) {
      props.onClose();
      return;
    }
    const result = await AlertDialog.show({
      title: "放弃修改？",
      description: "未保存的书名、作者或封面修改会丢失。",
      actions: [
        { id: "cancel", label: "继续编辑", role: "cancel" },
        { id: "discard", label: "放弃修改", role: "destructive" },
      ],
    });
    if (result.action === "discard") props.onClose();
  }

  return (
    <Sheet
      open={props.book() !== null}
      onOpenChange={(open) => {
        if (!open) void requestClose();
      }}
      title="编辑图书信息"
      closeLabel="取消"
      closeTestID="book-edit-close"
      onClose={() => void requestClose()}
      onConfirm={() => void save()}
      confirmLabel={busy() ? "正在保存" : "保存"}
      confirmTestID="book-edit-save"
      confirmDisabled={busy()}
      height="tall"
    >
      <Scroll class="flex-1" keyboardDismissMode="interactive" contentStyle={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
      <View testID="book-edit-sheet" class="gap-4 p-4" onPress={() => {}}>
        <View class="flex-row gap-4">
          <BookCover
            title={shownTitle()}
            src={preview() ?? undefined}
            width={84}
            height={116}
            titleSize={11}
            pad={6}
            imageTestID="book-edit-cover-preview"
          />
          <View class="flex-1 justify-center gap-2">
            <TextButton
              testID="book-edit-cover-pick"
              label={preview() ? "更换封面" : "选择封面"}
              color={token("primary")}
              disabled={busy()}
              onPress={() => void pickCover()}
            />
            <If when={preview() !== null && !coverRemoved()}>
              <TextButton
                testID="book-edit-cover-remove"
                label="移除封面"
                color={token("destructive")}
                disabled={busy()}
                onPress={removeCover}
              />
            </If>
            <If when={newCover() !== null || coverRemoved()}>
              <TextButton
                testID="book-edit-cover-restore"
                label="恢复原封面"
                color={token("muted-foreground")}
                disabled={busy()}
                onPress={restoreCover}
              />
            </If>
          </View>
        </View>

        <Field
          label="书名"
          value={title()}
          placeholder="输入书名"
          testID="book-edit-title"
          onChange={title.set}
        />
        <Field
          label="作者"
          value={author()}
          placeholder="作者名"
          testID="book-edit-author"
          onChange={author.set}
        />
      </View>
      </Scroll>
    </Sheet>
  );
}
