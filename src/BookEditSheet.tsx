// Editing a shelf book's title, author and cover. The sheet opens with the
// book's current values and only writes them back when saved.

import { effect, Image, Picker, signal, Text, token, View, type Accessor } from "nsh";
import checkIcon from "./icons/check.svg";
import { loadCover, type BookMetadataEdit } from "./store";
import { COVER_SHADOW, coverColor, messageOf } from "./theme";
import { toBase64 } from "./text";
import type { BookMeta } from "./types";
import { CoverFallback } from "./ui/CoverFallback";
import { Field } from "./ui/Field";
import { IconButton } from "./ui/IconButton";
import { Sheet } from "./ui/Sheet";
import { TextButton } from "./ui/TextButton";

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
  const note = signal("");
  let loadSeq = 0;

  effect(() => {
    const book = props.book();
    const seq = ++loadSeq;
    if (!book) return;
    title.set(book.title);
    author.set(book.author);
    preview.set(null);
    originalUrl.set(null);
    newCover.set(null);
    coverRemoved.set(false);
    note.set("");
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
      note.set("");
    } catch (error) {
      note.set(messageOf(error));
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
      note.set("书名不能为空");
      return;
    }
    busy.set(true);
    note.set("");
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
      note.set(messageOf(error));
    }
    busy.set(false);
  }

  const shownTitle = () => title().trim() || props.book()?.title || "书";

  return (
    <Sheet
      open={props.book() !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title="编辑图书信息"
      closeLabel="取消"
      closeTestID="book-edit-close"
      onClose={props.onClose}
    >
      <View testID="book-edit-sheet" class="gap-4 p-4" onPress={() => {}}>
        <View class="flex-row gap-4">
          <View style={{ width: 84, height: 116, borderRadius: 8, boxShadow: COVER_SHADOW }}>
            <If
              when={preview() ?? undefined}
              else={
                <View
                  class="items-center justify-center overflow-hidden"
                  style={{
                    width: "100%",
                    height: "100%",
                    borderRadius: 8,
                    backgroundColor: coverColor(shownTitle()),
                  }}
                >
                  <CoverFallback title={shownTitle()} titleSize={11} pad={6} />
                </View>
              }
            >
              {(src) => (
                <Image
                  testID="book-edit-cover-preview"
                  src={src()}
                  fadeDuration={0}
                  style={{
                    width: "100%",
                    height: "100%",
                    borderRadius: 8,
                    objectFit: "cover",
                  }}
                />
              )}
            </If>
          </View>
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
        <Text testID="book-edit-note" class="text-xs text-muted-foreground">
          {note() || "修改只影响书架上的信息和封面，不会改动正文内容"}
        </Text>
        <View class="flex-row items-center justify-end gap-2">
          <IconButton
            testID="book-edit-save"
            icon={checkIcon}
            label={busy() ? "正在保存" : "保存"}
            tone="primary"
            disabled={busy()}
            onPress={() => void save()}
          />
        </View>
      </View>
    </Sheet>
  );
}
