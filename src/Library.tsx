// The shelf: a grid of covers or a list of books, with what is known of
// each one, and a way to bring more in.

import { computed, effect, Image, List, platform, signal, Text, token, View, windowSize, type Accessor, type ImageAsset } from "nsh";
import { ContextMenu, Menu, MenuButton, MenuItem, NavPage, type MenuButtonItem } from "nsh/base";
import checkIcon from "./icons/check.svg";
import cloudIcon from "./icons/cloud.svg";
import cloudOffIcon from "./icons/cloud-off.svg";
import moreIcon from "./icons/more.svg";
import plusIcon from "./icons/plus.svg";
import syncIcon from "./icons/sync.svg";
import { sortShelfBooks } from "./shelf";
import { loadCover } from "./store";
import { hasCloudCopy } from "./sync";
import { coverColor, formatPercent } from "./theme";
import type { BookMeta, ShelfLayout, ShelfView } from "./types";

export interface LibraryProps {
  books: Accessor<BookMeta[]>;
  view: Accessor<ShelfView>;
  onChangeView: (view: ShelfView) => void;
  onOpen: (book: BookMeta) => void;
  onImport: () => void;
  onSync: () => void;
  onDelete: (book: BookMeta) => void;
  onBackup: (book: BookMeta) => void;
  onRelease: (book: BookMeta) => void;
  /** Files dropped on the shelf (a desktop drag, an iPad drag from Files). */
  onDrop: (items: { name: string; file?: File; uri?: string }[]) => void;
}

interface ShelfActions {
  onOpen: (book: BookMeta) => void;
  onDelete: (book: BookMeta) => void;
  onBackup: (book: BookMeta) => void;
  onRelease: (book: BookMeta) => void;
}

interface BookCellProps extends ShelfActions {
  book: Accessor<BookMeta>;
  covers: Accessor<Record<string, string>>;
  titleSize: number;
  pad: number;
  coverWidth: number;
  coverHeight: number;
}

function bookState(book: BookMeta): string {
  const local = book.local !== false;
  if (local) return hasCloudCopy(book) ? "本机·云" : "仅本机";
  return hasCloudCopy(book) ? "云端" : "无正文";
}

function isMissing(book: BookMeta): boolean {
  return book.local === false && !hasCloudCopy(book);
}

function authorLine(book: BookMeta): string {
  if (isMissing(book)) return "未备份到云端";
  return book.author.trim() || (book.format === "epub" ? "EPUB" : "TXT");
}

function menuItems(book: BookMeta) {
  return [
    ...(book.local !== false && !hasCloudCopy(book)
      ? [{ id: "backup", label: "备份到云端" }]
      : book.local !== false && hasCloudCopy(book)
        ? [{ id: "release", label: "释放本机内容" }]
        : []),
    { id: "delete", label: "删除", icon: "trash", destructive: true },
  ];
}

function handleMenuSelect(id: string, book: BookMeta, props: ShelfActions) {
  if (id === "backup") props.onBackup(book);
  else if (id === "release") props.onRelease(book);
  else if (id === "delete") props.onDelete(book);
}

function fileName(uri: string): string {
  try {
    return decodeURIComponent(new URL(uri).pathname).split("/").pop() || "书";
  } catch {
    return "书";
  }
}

function HeaderAction(props: {
  icon: ImageAsset;
  label: string;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={8}
      class="items-center justify-center active:opacity-55"
      style={{ width: 36, height: 36, borderRadius: 18 }}
    >
      <Image
        src={props.icon}
        accessibilityElementsHidden
        style={{ width: 22, height: 22, tintColor: token("primary") }}
        fadeDuration={0}
      />
    </View>
  );
}

function DisplayOption(props: {
  label: string;
  selected: boolean;
  testID: string;
  onPress: () => void;
}) {
  return (
    <MenuItem
      testID={props.testID}
      checked={props.selected}
      onSelect={props.onPress}
      class="rounded-lg px-3 py-2 active:bg-muted"
    >
      <View class="flex-row items-center justify-between gap-3" style={{ flex: 1 }}>
        <Text class="text-sm text-foreground">{props.label}</Text>
        <If when={props.selected}>
          <Image
            src={checkIcon}
            accessibilityElementsHidden
            style={{ width: 16, height: 16, tintColor: token("primary") }}
            fadeDuration={0}
          />
        </If>
      </View>
    </MenuItem>
  );
}

function displayMenuItems(view: ShelfView): MenuButtonItem[] {
  return [
    {
      id: "layout",
      label: "显示",
      inline: true,
      singleSelection: true,
      items: [
        { id: "layout-grid", label: "网格", checked: view.layout === "grid" },
        { id: "layout-list", label: "列表", checked: view.layout === "list" },
      ],
    },
    {
      id: "sort",
      label: "排序",
      inline: true,
      singleSelection: true,
      items: [
        { id: "sort-recent", label: "最近阅读", checked: view.sort === "recent" },
        { id: "sort-title", label: "书名", checked: view.sort === "title" },
        { id: "sort-author", label: "作者名", checked: view.sort === "author" },
        { id: "sort-manual", label: "手动", checked: view.sort === "manual" },
      ],
    },
  ];
}

function DisplayMenu(props: { view: Accessor<ShelfView>; onChange: (view: ShelfView) => void }) {
  const choose = (patch: Partial<ShelfView>) => props.onChange({ ...props.view(), ...patch });
  const select = (id: string) => {
    if (id === "layout-grid") choose({ layout: "grid" });
    else if (id === "layout-list") choose({ layout: "list" });
    else if (id === "sort-recent") choose({ sort: "recent" });
    else if (id === "sort-title") choose({ sort: "title" });
    else if (id === "sort-author") choose({ sort: "author" });
    else if (id === "sort-manual") choose({ sort: "manual" });
  };

  // iOS / Android use the system menu (UIMenu / popup menu). The web has
  // no native menu for an arbitrary view, so it keeps the drawn popup.
  if (platform.os === "ios" || platform.os === "android") {
    return (
      <MenuButton
        testID="shelf-display"
        items={displayMenuItems(props.view())}
        title="显示与排序"
        accessibilityLabel="显示与排序"
        onSelect={(event) => select(event.id)}
        class="items-center justify-center active:opacity-55"
        style={{ width: 36, height: 36, borderRadius: 18 }}
      >
        <Image
          src={moreIcon}
          accessibilityElementsHidden
          style={{ width: 22, height: 22, tintColor: token("primary") }}
          fadeDuration={0}
        />
      </MenuButton>
    );
  }

  return (
    <Menu
      trigger={
        <HeaderAction
          testID="shelf-display"
          icon={moreIcon}
          label="显示与排序"
          onPress={() => {}}
        />
      }
      popupClass="min-w-52 rounded-xl border border-border bg-card p-1 shadow-lg"
    >
      <Text class="px-3 pb-1 pt-2 text-xs text-muted-foreground">显示</Text>
      <DisplayOption
        label="网格"
        selected={props.view().layout === "grid"}
        testID="shelf-layout-grid"
        onPress={() => choose({ layout: "grid" })}
      />
      <DisplayOption
        label="列表"
        selected={props.view().layout === "list"}
        testID="shelf-layout-list"
        onPress={() => choose({ layout: "list" })}
      />
      <Text class="px-3 pb-1 pt-3 text-xs text-muted-foreground">排序</Text>
      <DisplayOption
        label="最近阅读"
        selected={props.view().sort === "recent"}
        testID="shelf-sort-recent"
        onPress={() => choose({ sort: "recent" })}
      />
      <DisplayOption
        label="书名"
        selected={props.view().sort === "title"}
        testID="shelf-sort-title"
        onPress={() => choose({ sort: "title" })}
      />
      <DisplayOption
        label="作者名"
        selected={props.view().sort === "author"}
        testID="shelf-sort-author"
        onPress={() => choose({ sort: "author" })}
      />
      <DisplayOption
        label="手动"
        selected={props.view().sort === "manual"}
        testID="shelf-sort-manual"
        onPress={() => choose({ sort: "manual" })}
      />
    </Menu>
  );
}

function CloudMark(props: { book: BookMeta }) {
  const cloud = hasCloudCopy(props.book);
  return (
    <View
      testID={`book-state-${props.book.id}`}
      accessibilityLabel={bookState(props.book)}
      role="image"
      class="items-center justify-center"
      style={{ width: 18, height: 18 }}
    >
      <Image
        src={cloud ? cloudIcon : cloudOffIcon}
        accessibilityElementsHidden
        fadeDuration={0}
        style={{
          width: 13,
          height: 13,
          tintColor: token("muted-foreground"),
          opacity: cloud ? 1 : 0.45,
        }}
      />
    </View>
  );
}

function CoverFallback(props: { book: BookMeta; titleSize: number; pad: number }) {
  return (
    <View class="items-center justify-center" style={{ width: "100%", height: "100%", padding: props.pad }}>
      <Text
        style={{
          fontSize: props.titleSize,
          lineHeight: Math.round(props.titleSize * 1.25),
          fontWeight: "600",
          color: "#f4efe6",
          textAlign: "center",
          numberOfLines: 3,
        }}
      >
        {props.book.title}
      </Text>
    </View>
  );
}

function BookTile(props: BookCellProps) {
  const cover = () => props.covers()[props.book().id];
  const width = props.coverWidth;
  const height = props.coverHeight;
  return (
    <View
      class="items-center"
      style={{ width: "100%", paddingHorizontal: 8, paddingVertical: 8, gap: 6 }}
    >
      <View class="w-full items-center justify-center" style={{ height }}>
        <ContextMenu
          items={menuItems(props.book())}
          onSelect={(event) => handleMenuSelect(event.id, props.book(), props)}
          popupClass="min-w-40 rounded-xl border border-border bg-card p-1 shadow-lg"
          trigger={
            <View
              testID={`book-${props.book().id}`}
              role="button"
              accessibilityLabel={`打开《${props.book().title}》`}
              onPress={() => props.onOpen(props.book())}
              class="items-center justify-center active:opacity-75"
              style={{ width, height, overflow: "hidden", borderRadius: 8 }}
            >
              <If
                when={cover()}
                else={
                  <View
                    class="items-center justify-center overflow-hidden"
                    style={{
                      width,
                      height,
                      backgroundColor: coverColor(props.book().title),
                      borderRadius: 8,
                      boxShadow: [{ x: 0, y: 3, blur: 6, color: "#0000002e" }],
                    }}
                  >
                    <CoverFallback book={props.book()} titleSize={props.titleSize} pad={props.pad} />
                  </View>
                }
              >
                {(src) => (
                  <Image
                    testID={`cover-${props.book().id}`}
                    src={src()}
                    fadeDuration={0}
                    style={{
                      width,
                      height,
                      objectFit: "contain",
                      objectPosition: "center bottom",
                    }}
                  />
                )}
              </If>
            </View>
          }
        >
          <If when={props.book().local !== false && !hasCloudCopy(props.book())}>
            <MenuItem
              onSelect={() => props.onBackup(props.book())}
              class="rounded-lg px-3 py-2 active:bg-muted"
            >
              <Text class="text-sm">备份到云端</Text>
            </MenuItem>
          </If>
          <If when={props.book().local !== false && hasCloudCopy(props.book())}>
            <MenuItem
              onSelect={() => props.onRelease(props.book())}
              class="rounded-lg px-3 py-2 active:bg-muted"
            >
              <Text class="text-sm">释放本机内容</Text>
            </MenuItem>
          </If>
          <MenuItem
            destructive
            onSelect={() => props.onDelete(props.book())}
            class="rounded-lg px-3 py-2 data-destructive:text-destructive active:bg-muted"
          >
            <Text class="text-sm">删除</Text>
          </MenuItem>
        </ContextMenu>
      </View>
      <View class="flex-row items-center" style={{ width, gap: 5 }}>
        <Text
          class="flex-1 text-xs"
          style={{
            color: isMissing(props.book()) ? token("destructive") : token("muted-foreground"),
            numberOfLines: 1,
          }}
        >
          {isMissing(props.book()) ? "未备份到云端" : formatPercent(props.book().percent)}
        </Text>
        <CloudMark book={props.book()} />
      </View>
    </View>
  );
}

function BookRow(props: BookCellProps) {
  const cover = () => props.covers()[props.book().id];
  const rowCoverHeight = 44 / 0.68;
  return (
    <ContextMenu
      items={menuItems(props.book())}
      onSelect={(event) => handleMenuSelect(event.id, props.book(), props)}
      popupClass="min-w-40 rounded-xl border border-border bg-card p-1 shadow-lg"
      trigger={
        <View
          testID={`book-${props.book().id}`}
          role="button"
          accessibilityLabel={`打开《${props.book().title}》`}
          onPress={() => props.onOpen(props.book())}
          class="w-full flex-row items-center active:opacity-75"
          style={{ gap: 12, paddingVertical: 9, paddingHorizontal: 20 }}
        >
          <View
            class="items-center justify-center overflow-hidden"
            style={{
              width: 44,
              height: rowCoverHeight,
              backgroundColor: cover() ? "transparent" : coverColor(props.book().title),
              borderRadius: 8,
              boxShadow: cover() ? [] : [{ x: 0, y: 3, blur: 6, color: "#0000002e" }],
            }}
          >
            <If
              when={cover()}
              else={<CoverFallback book={props.book()} titleSize={9} pad={3} />}
            >
              {(src) => (
                <Image
                  testID={`cover-${props.book().id}`}
                  src={src()}
                  fadeDuration={0}
                  style={{ width: "100%", height: "100%", objectFit: "contain" }}
                />
              )}
            </If>
          </View>
          <View class="flex-1" style={{ gap: 6 }}>
            <View style={{ gap: 2 }}>
              <Text class="text-base font-medium text-foreground" style={{ numberOfLines: 2 }}>
                {props.book().title}
              </Text>
              <Text
                class="text-xs"
                style={{
                  color: isMissing(props.book()) ? token("destructive") : token("muted-foreground"),
                  numberOfLines: 1,
                }}
              >
                {authorLine(props.book())}
              </Text>
            </View>
            <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {formatPercent(props.book().percent)}
            </Text>
          </View>
          <CloudMark book={props.book()} />
        </View>
      }
    >
      <If when={props.book().local !== false && !hasCloudCopy(props.book())}>
        <MenuItem
          onSelect={() => props.onBackup(props.book())}
          class="rounded-lg px-3 py-2 active:bg-muted"
        >
          <Text class="text-sm">备份到云端</Text>
        </MenuItem>
      </If>
      <If when={props.book().local !== false && hasCloudCopy(props.book())}>
        <MenuItem
          onSelect={() => props.onRelease(props.book())}
          class="rounded-lg px-3 py-2 active:bg-muted"
        >
          <Text class="text-sm">释放本机内容</Text>
        </MenuItem>
      </If>
      <MenuItem
        destructive
        onSelect={() => props.onDelete(props.book())}
        class="rounded-lg px-3 py-2 data-destructive:text-destructive active:bg-muted"
      >
        <Text class="text-sm">删除</Text>
      </MenuItem>
    </ContextMenu>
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
    const ordered = sortShelfBooks(props.books(), props.view().sort);
    for (const book of ordered.slice(0, 12)) ensureCover(book);
  });

  const columns = computed(() => {
    const width = windowSize().width;
    if (width >= 1100) return 6;
    if (width >= 860) return 5;
    if (width >= 620) return 4;
    return 3;
  });

  const tileCoverWidth = computed(() => {
    const cell = Math.max(60, (windowSize().width - 24) / columns());
    return Math.max(40, Math.floor(cell - 16));
  });
  const tileCoverHeight = computed(() => Math.round(tileCoverWidth() / 0.68));
  const tileTitleSize = computed(() => Math.max(9, Math.min(17, tileCoverWidth() * 0.11)));
  const tilePad = computed(() => Math.max(3, Math.min(12, tileCoverWidth() * 0.07)));

  const ordered = computed(() => sortShelfBooks(props.books(), props.view().sort));
  const count = computed(() => props.books().length);
  const readCount = computed(() => props.books().filter((book) => book.percent > 0).length);
  const summary = computed(() =>
    count() === 0 ? "还没有书" : `${count()} 本 · ${readCount()} 本在读或读完`,
  );

  const actions = (): ShelfActions => ({
    onOpen: props.onOpen,
    onDelete: props.onDelete,
    onBackup: props.onBackup,
    onRelease: props.onRelease,
  });

  return (
    <NavPage
      title="书架"
      headerLargeTitle
      headerRight={
        platform.os === "ios" || platform.os === "android" ? (
          <View class="flex-row items-center gap-1">
            <DisplayMenu view={props.view} onChange={props.onChangeView} />
            <HeaderAction
              testID="sync-open"
              icon={syncIcon}
              label="同步与备份"
              onPress={props.onSync}
            />
            <HeaderAction testID="import" icon={plusIcon} label="导入书籍" onPress={props.onImport} />
          </View>
        ) : undefined
      }
      header={
        platform.os === "ios" || platform.os === "android" ? undefined : (
          <View class="flex-row items-center gap-2 border-b border-border px-5 py-3">
            <View class="flex-1">
              <Text class="text-xl font-semibold text-foreground">书架</Text>
              <Text class="text-xs text-muted-foreground">{summary()}</Text>
            </View>
            <DisplayMenu view={props.view} onChange={props.onChangeView} />
            <HeaderAction
              testID="sync-open"
              icon={syncIcon}
              label="同步与备份"
              onPress={props.onSync}
            />
            <HeaderAction testID="import" icon={plusIcon} label="导入书籍" onPress={props.onImport} />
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
        <List
          class="flex-1"
          testID={props.view().layout === "list" ? "library-list" : "library-grid"}
          each={ordered()}
          keyExtractor={(book) => book.id}
          numColumns={props.view().layout === "list" ? 1 : columns()}
          estimatedItemSize={
            props.view().layout === "list" ? 82 : Math.round(tileCoverHeight() + 48)
          }
          contentStyle={
            props.view().layout === "list"
              ? { paddingBottom: 40 }
              : { paddingHorizontal: 12, paddingBottom: 40 }
          }
          header={
            (platform.os === "ios" || platform.os === "android") && count() > 0 ? (
              <View testID="library-summary" class="px-2 pt-2 pb-3">
                <Text class="text-xs text-muted-foreground">{summary()}</Text>
              </View>
            ) : undefined
          }
          empty={
            <View
              class="items-center justify-center gap-5 px-10"
              style={{ minHeight: Math.max(320, windowSize().height - 180) }}
            >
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
          }
          onViewableItemsChange={(info) => {
            for (const token of info.viewableItems) ensureCover(token.item);
          }}
        >
          {(book) => (
            <If
              when={props.view().layout === "list"}
              else={
                <BookTile
                  book={book}
                  covers={covers}
                  titleSize={tileTitleSize()}
                  pad={tilePad()}
                  coverWidth={tileCoverWidth()}
                  coverHeight={tileCoverHeight()}
                  {...actions()}
                />
              }
            >
              <BookRow
                book={book}
                covers={covers}
                titleSize={9}
                pad={3}
                coverWidth={44}
                coverHeight={Math.round(44 / 0.68)}
                {...actions()}
              />
            </If>
          )}
        </List>
      </View>
    </NavPage>
  );
}
