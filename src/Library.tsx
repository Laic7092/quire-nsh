// The shelf: a grid of covers with what is known of each book, and a way to
// bring more in.

import { computed, Scroll, Text, View, windowSize, type Accessor } from "nsh";
import { coverColor, formatPercent } from "./theme";
import type { BookMeta } from "./types";

export interface LibraryProps {
  books: Accessor<BookMeta[]>;
  onOpen: (book: BookMeta) => void;
  onImport: () => void;
  onDelete: (book: BookMeta) => void;
}

export function Library(props: LibraryProps) {
  const columns = computed(() => {
    const width = windowSize().width;
    if (width >= 1100) return 6;
    if (width >= 860) return 5;
    if (width >= 620) return 4;
    return 3;
  });

  const count = computed(() => props.books().length);
  const readCount = computed(() => props.books().filter((book) => book.percent > 0).length);

  return (
    <View class="flex-1" testID="library">
      <View class="flex-row items-center gap-3 px-5 pt-3 pb-4">
        <View class="flex-1">
          <Text class="text-2xl font-semibold text-foreground">书架</Text>
          <Text class="text-xs text-muted-foreground">
            {count() === 0 ? "还没有书" : `${count()} 本 · ${readCount()} 本在读或读完`}
          </Text>
        </View>
        <View
          testID="import"
          role="button"
          onPress={props.onImport}
          class="rounded-(--radius) bg-primary px-3.5 py-2 active:bg-primary/85"
        >
          <Text class="text-sm font-medium text-primary-foreground">＋ 导入</Text>
        </View>
      </View>

      <If when={count() > 0}>
        <Scroll class="flex-1" contentClass="px-3 pb-10">
          <View class="flex-row flex-wrap">
            <Each of={props.books()} key={(book) => book.id}>
              {(book) => (
                <View class="relative p-2" style={{ width: `${100 / columns()}%` }}>
                  <View
                    testID={`book-${book().id}`}
                    role="button"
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
                      <Text class="text-4xl font-semibold text-white/85">
                        {book().title.trim().slice(0, 1) || "书"}
                      </Text>
                      <View
                        class="absolute bottom-0 left-0 h-1"
                        style={{ width: `${Math.min(100, book().percent)}%`, backgroundColor: "#ffffffcc" }}
                      />
                    </View>
                    <View class="px-0.5">
                      <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 2 }}>
                        {book().title}
                      </Text>
                      <Text
                        class="text-xs text-muted-foreground"
                        style={{ numberOfLines: 1 }}
                      >
                        {book().author || (book().format === "epub" ? "EPUB" : "TXT")} · {formatPercent(book().percent)}
                      </Text>
                    </View>
                  </View>
                  <View
                    testID={`delete-${book().id}`}
                    role="button"
                    accessibilityLabel={`删除《${book().title}》`}
                    onPress={() => props.onDelete(book())}
                    class="absolute items-center justify-center rounded-full bg-black/45"
                    style={{ top: 14, right: 14, width: 26, height: 26 }}
                  >
                    <Text class="text-xs text-white">✕</Text>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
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
            onPress={props.onImport}
            class="rounded-(--radius) bg-primary px-6 py-3 active:bg-primary/85"
          >
            <Text class="text-base font-medium text-primary-foreground">导入书籍</Text>
          </View>
          <Text class="text-center text-xs text-muted-foreground">
            支持中文 TXT 的 UTF-8 / GBK 编码，EPUB 2 与 EPUB 3
          </Text>
        </View>
      </If>
    </View>
  );
}
