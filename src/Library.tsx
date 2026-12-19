// The shelf: a grid of covers or a list of books, with what is known of
// each one, and a way to bring more in.

import { computed, effect, Image, List, signal, Text, token, View, windowSize, type Accessor, type HeaderItem } from "nsh";
import { ContextMenu, Menu, MenuButton, MenuItem, type MenuButtonItem } from "nsh/base";
import type { MenuItem as SystemMenuItem } from "nsh/desktop";
import checkIcon from "./icons/check.svg";
import cloudIcon from "./icons/cloud.svg";
import cloudOffIcon from "./icons/cloud-off.svg";
import moreIcon from "./icons/more.svg";
import plusIcon from "./icons/plus.svg";
import syncIcon from "./icons/sync.svg";
import { sortShelfBooks } from "./shelf";
import { loadCover } from "./store";
import { hasCloudCopy } from "./sync";
import { COVER_SHADOW, coverColor, formatPercent } from "./theme";
import type { BookMeta, ShelfLayout, ShelfView } from "./types";
import { CoverFallback } from "./ui/CoverFallback";
import { EmptyState } from "./ui/EmptyState";
import { IconButton } from "./ui/IconButton";
import { Page } from "./ui/Page";
import { isMobile } from "./ui/surface";

export interface LibraryProps {
  books: Accessor<BookMeta[]>;
  view: Accessor<ShelfView>;
  onChangeView: (view: ShelfView) => void;
  onOpen: (book: BookMeta) => void;
  onImport: () => void;
  onSync: () => void;
  onDelete: (book: BookMeta) => void;
  onEdit: (book: BookMeta) => void;
  onBackup: (book: BookMeta) => void;
  onRelease: (book: BookMeta) => void;
  /** Files dropped on the shelf (a desktop drag, an iPad drag from Files). */
  onDrop: (items: { name: string; file?: File; uri?: string }[]) => void;
}

interface ShelfActions {
  onOpen: (book: BookMeta) => void;
  onDelete: (book: BookMeta) => void;
  onEdit: (book: BookMeta) => void;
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
    { id: "edit", label: "编辑图书信息" },
    { id: "delete", label: "删除", icon: "trash", destructive: true },
  ];
}

function handleMenuSelect(id: string, book: BookMeta, props: ShelfActions) {
  if (id === "backup") props.onBackup(book);
  else if (id === "release") props.onRelease(book);
  else if (id === "edit") props.onEdit(book);
  else if (id === "delete") props.onDelete(book);
}

function fileName(uri: string): string {
  try {
    return decodeURIComponent(new URL(uri).pathname).split("/").pop() || "书";
  } catch {
    return "书";
  }
}

const BOOK_MENU_POPUP = "min-w-40 rounded-xl border border-border bg-card p-1 shadow-lg";

interface DisplayChoice {
  id: string;
  label: string;
  patch: Partial<ShelfView>;
}

const DISPLAY_SECTIONS: { id: "layout" | "sort"; label: string; choices: DisplayChoice[] }[] = [
  {
    id: "layout",
    label: "显示",
    choices: [
      { id: "layout-grid", label: "网格", patch: { layout: "grid" } },
      { id: "layout-list", label: "列表", patch: { layout: "list" } },
    ],
  },
  {
    id: "sort",
    label: "排序",
    choices: [
      { id: "sort-recent", label: "最近阅读", patch: { sort: "recent" } },
      { id: "sort-title", label: "书名", patch: { sort: "title" } },
      { id: "sort-author", label: "作者名", patch: { sort: "author" } },
      { id: "sort-manual", label: "手动", patch: { sort: "manual" } },
    ],
  },
];

function choicePatch(id: string): Partial<ShelfView> | undefined {
  for (const section of DISPLAY_SECTIONS) {
    const choice = section.choices.find((entry) => entry.id === id);
    if (choice) return choice.patch;
  }
  return undefined;
}

function choiceSelected(view: ShelfView, patch: Partial<ShelfView>): boolean {
  if (patch.layout !== undefined) return view.layout === patch.layout;
  return patch.sort !== undefined && view.sort === patch.sort;
}

function displayMenuItems(view: ShelfView): MenuButtonItem[] {
  return DISPLAY_SECTIONS.map((section) => ({
    id: section.id,
    label: section.label,
    inline: true,
    singleSelection: true,
    items: section.choices.map((choice) => ({
      id: choice.id,
      label: choice.label,
      checked: choiceSelected(view, choice.patch),
    })),
  }));
}

function nativeDisplayMenuItems(
  view: ShelfView,
  choose: (patch: Partial<ShelfView>) => void,
): SystemMenuItem[] {
  return DISPLAY_SECTIONS.map((section) => ({
    label: section.label,
    inline: true,
    submenu: section.choices.map((choice) => ({
      label: choice.label,
      checked: choiceSelected(view, choice.patch),
      onSelect: () => choose(choice.patch),
    })),
  }));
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

function DisplayMenu(props: { view: Accessor<ShelfView>; onChange: (view: ShelfView) => void }) {
  const choose = (patch: Partial<ShelfView>) => props.onChange({ ...props.view(), ...patch });
  const select = (id: string) => {
    const patch = choicePatch(id);
    if (patch) choose(patch);
  };

  // iOS / Android use the system menu (UIMenu / popup menu). The web has
  // no native menu for an arbitrary view, so it keeps the drawn popup.
  if (isMobile()) {
    return (
      <MenuButton
        testID="shelf-display"
        items={displayMenuItems(props.view())}
        title="显示与排序"
        accessibilityLabel="显示与排序"
        onSelect={(event) => select(event.id)}
        class="items-center justify-center active:opacity-70"
        style={{ width: 44, height: 44, borderRadius: 22 }}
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
        <IconButton
          testID="shelf-display"
          icon={moreIcon}
          label="显示与排序"
          onPress={() => {}}
        />
      }
      popupClass="min-w-52 rounded-xl border border-border bg-card p-1 shadow-lg"
    >
      <Text class="px-3 pb-1 pt-2 text-xs text-muted-foreground">
        {DISPLAY_SECTIONS[0].label}
      </Text>
      <DisplayOption
        label={DISPLAY_SECTIONS[0].choices[0].label}
        selected={choiceSelected(props.view(), DISPLAY_SECTIONS[0].choices[0].patch)}
        testID="shelf-layout-grid"
        onPress={() => choose(DISPLAY_SECTIONS[0].choices[0].patch)}
      />
      <DisplayOption
        label={DISPLAY_SECTIONS[0].choices[1].label}
        selected={choiceSelected(props.view(), DISPLAY_SECTIONS[0].choices[1].patch)}
        testID="shelf-layout-list"
        onPress={() => choose(DISPLAY_SECTIONS[0].choices[1].patch)}
      />
      <Text class="px-3 pb-1 pt-3 text-xs text-muted-foreground">
        {DISPLAY_SECTIONS[1].label}
      </Text>
      <DisplayOption
        label={DISPLAY_SECTIONS[1].choices[0].label}
        selected={choiceSelected(props.view(), DISPLAY_SECTIONS[1].choices[0].patch)}
        testID="shelf-sort-recent"
        onPress={() => choose(DISPLAY_SECTIONS[1].choices[0].patch)}
      />
      <DisplayOption
        label={DISPLAY_SECTIONS[1].choices[1].label}
        selected={choiceSelected(props.view(), DISPLAY_SECTIONS[1].choices[1].patch)}
        testID="shelf-sort-title"
        onPress={() => choose(DISPLAY_SECTIONS[1].choices[1].patch)}
      />
      <DisplayOption
        label={DISPLAY_SECTIONS[1].choices[2].label}
        selected={choiceSelected(props.view(), DISPLAY_SECTIONS[1].choices[2].patch)}
        testID="shelf-sort-author"
        onPress={() => choose(DISPLAY_SECTIONS[1].choices[2].patch)}
      />
      <DisplayOption
        label={DISPLAY_SECTIONS[1].choices[3].label}
        selected={choiceSelected(props.view(), DISPLAY_SECTIONS[1].choices[3].patch)}
        testID="shelf-sort-manual"
        onPress={() => choose(DISPLAY_SECTIONS[1].choices[3].patch)}
      />
    </Menu>
  );
}

function CloudMark(props: { book: Accessor<BookMeta> }) {
  return (
    <View
      testID={`book-state-${props.book().id}`}
      accessibilityLabel={bookState(props.book())}
      role="image"
      class="items-center justify-center"
      style={{ width: 18, height: 18 }}
    >
      <Image
        src={hasCloudCopy(props.book()) ? cloudIcon : cloudOffIcon}
        accessibilityElementsHidden
        fadeDuration={0}
        style={{
          width: 13,
          height: 13,
          tintColor: token("muted-foreground"),
          opacity: hasCloudCopy(props.book()) ? 1 : 0.45,
        }}
      />
    </View>
  );
}

function BookMenuItems(props: { book: Accessor<BookMeta>; actions: ShelfActions }) {
  return (
    <Each of={menuItems(props.book())} key={(item) => item.id}>
      {(item) => (
        <MenuItem
          destructive={Boolean(item().destructive)}
          onSelect={() => handleMenuSelect(item().id, props.book(), props.actions)}
          class={
            item().destructive
              ? "rounded-lg px-3 py-2 data-destructive:text-destructive active:bg-muted"
              : "rounded-lg px-3 py-2 active:bg-muted"
          }
        >
          <Text class="text-sm">{item().label}</Text>
        </MenuItem>
      )}
    </Each>
  );
}

function BookTile(props: BookCellProps) {
  const cover = () => props.covers()[props.book().id];
  const width = () => props.coverWidth;
  const height = () => props.coverHeight;
  return (
    <View
      class="items-center"
      style={{ width: "100%", paddingHorizontal: 8, paddingVertical: 8, gap: 6 }}
    >
      <View class="w-full items-center justify-center" style={{ height: height() }}>
        <View style={{ width: width(), height: height(), borderRadius: 8, boxShadow: COVER_SHADOW }}>
          <ContextMenu
            items={menuItems(props.book())}
            onSelect={(event) => handleMenuSelect(event.id, props.book(), props)}
            popupClass={BOOK_MENU_POPUP}
            trigger={
              <View
                testID={`book-${props.book().id}`}
                role="button"
                accessibilityLabel={`打开《${props.book().title}》`}
                onPress={() => props.onOpen(props.book())}
                class="items-center justify-center active:opacity-75"
                style={{ width: "100%", height: "100%", overflow: "hidden", borderRadius: 8 }}
              >
                <If
                  when={cover()}
                  else={
                    <View
                      class="items-center justify-center overflow-hidden"
                      style={{
                        width: "100%",
                        height: "100%",
                        backgroundColor: coverColor(props.book().title),
                        borderRadius: 8,
                      }}
                    >
                      <CoverFallback title={props.book().title} titleSize={props.titleSize} pad={props.pad} />
                    </View>
                  }
                >
                  {(src) => (
                    <Image
                      testID={`cover-${props.book().id}`}
                      src={src()}
                      fadeDuration={0}
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "contain",
                        objectPosition: "center bottom",
                      }}
                    />
                  )}
                </If>
              </View>
            }
          >
            <BookMenuItems book={props.book} actions={props} />
          </ContextMenu>
        </View>
      </View>
      <View class="flex-row items-center" style={{ width: width(), gap: 5 }}>
        <Text
          class="flex-1 text-xs"
          style={{
            color: isMissing(props.book()) ? token("destructive") : token("muted-foreground"),
            numberOfLines: 1,
          }}
        >
          {isMissing(props.book()) ? "未备份到云端" : formatPercent(props.book().percent)}
        </Text>
        <CloudMark book={props.book} />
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
      popupClass={BOOK_MENU_POPUP}
      trigger={
        <View
          testID={`book-${props.book().id}`}
          role="button"
          accessibilityLabel={`打开《${props.book().title}》`}
          onPress={() => props.onOpen(props.book())}
          class="w-full flex-row items-center active:opacity-75"
          style={{ gap: 12, paddingVertical: 9, paddingHorizontal: 20 }}
        >
          <View style={{ width: 44, height: rowCoverHeight, borderRadius: 8, boxShadow: COVER_SHADOW }}>
            <View
              class="items-center justify-center overflow-hidden"
              style={{
                width: "100%",
                height: "100%",
                backgroundColor: cover() ? "transparent" : coverColor(props.book().title),
                borderRadius: 8,
              }}
            >
              <If
                when={cover()}
                else={<CoverFallback title={props.book().title} titleSize={9} pad={3} />}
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
          <CloudMark book={props.book} />
        </View>
      }
    >
      <BookMenuItems book={props.book} actions={props} />
    </ContextMenu>
  );
}

export function Library(props: LibraryProps) {
  const covers = signal<Record<string, string>>({});
  // The cover key each id was last loaded for, so an edited or removed cover
  // reloads instead of keeping the old image.
  const loadedKeys = new Map<string, string>();

  function coverKey(book: BookMeta): string {
    return book.online?.coverUrl || book.cover?.key || "";
  }

  function clearCover(id: string) {
    const current = covers();
    if (current[id] === undefined) return;
    const next = { ...current };
    delete next[id];
    covers.set(next);
  }

  function ensureCover(book: BookMeta) {
    const key = coverKey(book);
    if (!key) {
      loadedKeys.delete(book.id);
      clearCover(book.id);
      return;
    }
    if (loadedKeys.get(book.id) === key) return;
    loadedKeys.set(book.id, key);
    clearCover(book.id);
    void loadCover(book.id)
      .then((url) => {
        if (loadedKeys.get(book.id) !== key) return;
        if (url) covers.set({ ...covers(), [book.id]: url });
      })
      .catch(() => {});
  }

  // The first screenful is what a reader sees: warm those covers now, the
  // rest as their cells come into view. A changed cover key refreshes even
  // outside the first screenful.
  effect(() => {
    const all = props.books();
    for (const book of all) {
      const key = coverKey(book);
      if (loadedKeys.has(book.id) && loadedKeys.get(book.id) !== key) {
        ensureCover(book);
      }
    }
    const ordered = sortShelfBooks(all, props.view().sort);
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
  // One List for both layouts: switching a mounted List's columns breaks on
  // iOS, and replacing it loses the safe-area inset. Grid rows are grouped
  // here instead, so the list keeps one column and just swaps its row body.
  const rows = computed(() => {
    const list = ordered();
    if (props.view().layout === "list") return list.map((book) => [book]);
    const perRow = columns();
    const grouped: BookMeta[][] = [];
    for (let i = 0; i < list.length; i += perRow) grouped.push(list.slice(i, i + perRow));
    return grouped;
  });
  const count = computed(() => props.books().length);
  const readCount = computed(() => props.books().filter((book) => book.percent > 0).length);
  const summary = computed(() =>
    count() === 0 ? "还没有书" : `${count()} 本 · ${readCount()} 本在读或读完`,
  );

  const actions = (): ShelfActions => ({
    onOpen: props.onOpen,
    onDelete: props.onDelete,
    onEdit: props.onEdit,
    onBackup: props.onBackup,
    onRelease: props.onRelease,
  });
  const choose = (patch: Partial<ShelfView>) => props.onChangeView({ ...props.view(), ...patch });
  // iOS draws real UIBarButtonItems (Liquid Glass on iOS 26): an ellipsis
  // menu for display and sorting, then the sync and import actions.
  const iosHeaderItems = (): HeaderItem[] => [
    {
      key: "shelf-display",
      symbol: "ellipsis.circle",
      label: "显示与排序",
      menu: nativeDisplayMenuItems(props.view(), choose),
    },
    {
      key: "sync-open",
      symbol: "icloud.and.arrow.up",
      label: "同步与备份",
      onPress: props.onSync,
    },
    {
      key: "import",
      symbol: "plus",
      label: "导入书籍",
      onPress: props.onImport,
    },
  ];

  const headerActions = (
    <View class="flex-row items-center gap-1">
      <DisplayMenu view={props.view} onChange={props.onChangeView} />
      <IconButton
        testID="sync-open"
        icon={syncIcon}
        label="同步与备份"
        onPress={props.onSync}
      />
      <IconButton testID="import" icon={plusIcon} label="导入书籍" onPress={props.onImport} />
    </View>
  );

  return (
    <Page
      title="书架"
      largeTitle
      animation="none"
      iosHeaderItems={iosHeaderItems()}
      actions={headerActions}
      desktopSubtitle={summary}
      style={{ flex: 1 }}
    >
      <View
        class="flex-1"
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
          keyboardDismissMode="interactive"
          class="flex-1"
          testID={props.view().layout === "list" ? "library-list" : "library-grid"}
          each={rows()}
          keyExtractor={(row) => row[0].id}
          numColumns={1}
          estimatedItemSize={
            props.view().layout === "list" ? 82 : Math.round(tileCoverHeight() + 48)
          }
          contentStyle={
            props.view().layout === "list"
              ? { paddingBottom: 40 }
              : { paddingHorizontal: 12, paddingBottom: 40 }
          }
          footer={
            isMobile() && count() > 0 ? (
              <View testID="library-summary" class="items-center px-2 pt-3 pb-4">
                <Text class="text-xs text-muted-foreground">{summary()}</Text>
              </View>
            ) : undefined
          }
          empty={
            <EmptyState
              style={{ minHeight: Math.max(320, windowSize().height - 180), gap: 20 }}
              icon={<Text class="text-6xl">📖</Text>}
              title="书架还是空的"
              note="导入一本 EPUB 或 TXT，就可以开始阅读了。"
              action={
                <View class="items-center gap-4">
                  <IconButton
                    testID="import-empty"
                    icon={plusIcon}
                    label="导入书籍"
                    tone="primary"
                    size={56}
                    iconSize={24}
                    onPress={props.onImport}
                  />
                  <Text class="text-center text-xs text-muted-foreground">
                    支持中文 TXT 的 UTF-8 / GBK 编码，EPUB 2 与 EPUB 3
                  </Text>
                </View>
              }
            />
          }
          onViewableItemsChange={(info) => {
            for (const token of info.viewableItems) for (const book of token.item) ensureCover(book);
          }}
        >
          {(row) => (
            <If
              when={props.view().layout === "list"}
              else={
                <View class="flex-row" style={{ width: "100%" }}>
                  <Each of={row()} key={(book) => book.id}>
                    {(book) => (
                      <View style={{ width: `${100 / columns()}%` }}>
                        <BookTile
                          book={book}
                          covers={covers}
                          titleSize={tileTitleSize()}
                          pad={tilePad()}
                          coverWidth={tileCoverWidth()}
                          coverHeight={tileCoverHeight()}
                          {...actions()}
                        />
                      </View>
                    )}
                  </Each>
                </View>
              }
            >
              <BookRow
                book={() => row()[0]}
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
    </Page>
  );
}
