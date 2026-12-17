// The shelf: a grid of covers with what is known of each book, and a way to
// bring more in.

import { computed, effect, Image, List, platform, signal, Text, token, View, windowSize, type Accessor } from "nsh";
import { ContextMenu, MenuItem, NavPage } from "nsh/base";
import plusIcon from "./icons/plus.svg";
import { loadCover } from "./store";
import { coverColor, formatPercent } from "./theme";
import type { BookMeta } from "./types";

export interface LibraryProps {
  books: Accessor<BookMeta[]>;
  onOpen: (book: BookMeta) => void;
  onImport: () => void;
  onDelete: (book: BookMeta) => void;
  /** Files dropped on the shelf (a desktop drag, an iPad drag from Files). */
  onDrop: (items: { name: string; file?: File; uri?: string }[]) => void;
}

function fileName(uri: string): string {
  try {
    return decodeURIComponent(new URL(uri).pathname).split("/").pop() || "书";
  } catch {
    return "书";
  }
}

function ImportAction(props: { onPress: () => void; testID?: string }) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel="导入书籍"
      onPress={props.onPress}
      hitSlop={8}
      class="items-center justify-center active:opacity-55"
      style={{ width: 36, height: 36, borderRadius: 18 }}
    >
      <Image
        src={plusIcon}
        accessibilityElementsHidden
        style={{ width: 22, height: 22, tintColor: token("primary") }}
        fadeDuration={0}
      />
    </View>
  );
}

export function Library(props: LibraryProps) {
  const covers = signal<Record<string, string>>({});
  const loading = new Set<string>();

  function ensureCover(book: BookMeta) {
    if (!book.cover || covers()[book.id] !== undefined || loading.has(book.id)) return;
    loading.add(book.id);
    void loadCover(book.id)
      .then((url) => {
        if (url) covers.set({ ...covers(), [book.id]: url });
      })
      .finally(() => loading.delete(book.id));
  }

  // The first screenful is what a reader sees: warm those covers now, the
  // rest as their cells come into view.
  effect(() => {
    for (const book of props.books().slice(0, 12)) ensureCover(book);
  });

  const columns = computed(() => {
    const width = windowSize().width;
    if (width >= 1100) return 6;
    if (width >= 860) return 5;
    if (width >= 620) return 4;
    return 3;
  });

  const count = computed(() => props.books().length);
  const readCount = computed(() => props.books().filter((book) => book.percent > 0).length);
  const summary = computed(() =>
    count() === 0 ? "还没有书" : `${count()} 本 · ${readCount()} 本在读或读完`,
  );

  return (
    <NavPage
      title="书架"
      headerLargeTitle
      headerRight={
        platform.os === "ios" || platform.os === "android" ? (
          <ImportAction testID="import" onPress={props.onImport} />
        ) : undefined
      }
      header={
        platform.os === "ios" || platform.os === "android" ? undefined : (
          <View class="flex-row items-center gap-3 border-b border-border px-5 py-3">
            <View class="flex-1">
              <Text class="text-xl font-semibold text-foreground">书架</Text>
              <Text class="text-xs text-muted-foreground">{summary()}</Text>
            </View>
            <ImportAction testID="import" onPress={props.onImport} />
          </View>
        )
      }
      style={{ flex: 1 }}
    >
    <View
      class="flex-1 pb-[env(safe-area-inset-bottom)]"
      testID="library"
      onFileDrop={(event) => {
        const items = [
          ...event.files
            .filter((file) => file.status === "read" && file.file)
            .map((file) => ({ name: file.name, file: file.file! })),
          ...event.uris.map((uri) => ({ name: fileName(uri), uri })),
        ];
        if (items.length > 0) props.onDrop(items);
      }}
    >
      <If when={count() > 0}>
        <List
          class="flex-1"
          testID="library-grid"
          each={props.books()}
          keyExtractor={(book) => book.id}
          numColumns={columns()}
          estimatedItemSize={220}
          contentStyle={{ paddingHorizontal: 12, paddingBottom: 40 }}
          header={
            platform.os === "ios" || platform.os === "android" ? (
              <View testID="library-summary" class="px-2 pt-2 pb-3">
                <Text class="text-xs text-muted-foreground">{summary()}</Text>
              </View>
            ) : undefined
          }
          onViewableItemsChange={(info) => {
            for (const token of info.viewableItems) ensureCover(token.item);
          }}
        >
          {(book) => (
            <View class="relative p-2">
              <ContextMenu
                items={[
                  { id: "delete", label: "删除", icon: "trash", destructive: true },
                ]}
                onSelect={(event) => {
                  if (event.id === "delete") props.onDelete(book());
                }}
                popupClass="min-w-40 rounded-xl border border-border bg-card p-1 shadow-lg"
                trigger={
                  <View
                    testID={`book-${book().id}`}
                    role="button"
                    accessibilityLabel={`打开《${book().title}》`}
                    onPress={() => props.onOpen(book())}
                    class="gap-2 active:opacity-75"
                  >
                    <View
                      class="w-full items-center justify-center overflow-hidden"
                      style={{
                        aspectRatio: 3 / 4,
                        backgroundColor: coverColor(book().title),
                        borderRadius: 10,
                      }}
                    >
                      <If
                        when={covers()[book().id]}
                        else={
                          <Text class="text-4xl font-semibold text-white/85">
                            {book().title.trim().slice(0, 1) || "书"}
                          </Text>
                        }
                      >
                        {(src) => (
                          <Image
                            testID={`cover-${book().id}`}
                            src={src()}
                            style={{ width: "100%", height: "100%", objectFit: "cover" }}
                          />
                        )}
                      </If>
                      <View
                        class="absolute bottom-0 left-0 h-1"
                        style={{
                          width: `${Math.min(100, book().percent)}%`,
                          backgroundColor: "#ffffffcc",
                        }}
                      />
                    </View>
                    <View class="px-0.5">
                      <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 2 }}>
                        {book().title}
                      </Text>
                      <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                        {book().author || (book().format === "epub" ? "EPUB" : "TXT")} ·{" "}
                        {formatPercent(book().percent)}
                      </Text>
                    </View>
                  </View>
                }
              >
                <MenuItem
                  destructive
                  onSelect={() => props.onDelete(book())}
                  class="rounded-lg px-3 py-2 data-destructive:text-destructive active:bg-muted"
                >
                  <Text class="text-sm">删除</Text>
                </MenuItem>
              </ContextMenu>
            </View>
          )}
        </List>
      </If>

      <If when={count() === 0}>
        <View class="flex-1 items-center justify-center gap-5 px-10">
          <Text class="text-6xl">📖</Text>
          <View class="items-center gap-1.5">
            <Text class="text-lg font-medium text-foreground">书架还是空的</Text>
            <Text class="text-center text-sm text-muted-foreground">
              导入一本 EPUB 或 TXT，就可以开始阅读了。
            </Text>
          </View>
          <View
            testID="import-empty"
            role="button"
            accessibilityLabel="导入书籍"
            onPress={props.onImport}
            class="items-center justify-center active:opacity-80"
            style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: token("primary") }}
          >
            <Image
              src={plusIcon}
              accessibilityElementsHidden
              style={{ width: 24, height: 24, tintColor: token("primary-foreground") }}
              fadeDuration={0}
            />
          </View>
          <Text class="text-center text-xs text-muted-foreground">
            支持中文 TXT 的 UTF-8 / GBK 编码，EPUB 2 与 EPUB 3
          </Text>
        </View>
      </If>
    </View>
    </NavPage>
  );
}
