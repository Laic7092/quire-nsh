import { computed, createAnimatedValue, effect, Image, List, platform, safeArea, signal, Text, token, untracked, View, windowSize, type Accessor, type ViewRef } from "nsh";
import { ContextMenu, Menu, MenuButton, MenuItem, MenuSeparator, type MenuButtonItem } from "nsh/base";
import { Icon as TabBarIcon, TabBar, type TabBarItem } from "nsh/mobile";
import checkIcon from "./icons/check.svg";
import cloudIcon from "./icons/cloud.svg";
import cloudOffIcon from "./icons/cloud-off.svg";
import moreIcon from "./icons/more.svg";
import plusIcon from "./icons/plus.svg";
import { sortShelfBooks } from "./shelf";
import { loadCover } from "./store";
import { hasCloudCopy } from "./sync";
import { formatPercent } from "./theme";
import type { BookMeta, ShelfView } from "./types";
import { BookCover } from "./ui/BookCover";
import { CheckMark } from "./ui/CheckMark";
import { EmptyState } from "./ui/EmptyState";
import { IconButton } from "./ui/IconButton";
import { LargeTitleHeader, largeTitleHeaderHeight } from "./ui/LargeTitleHeader";
import { Page } from "./ui/Page";
import { glassSurface, isIOS, isMobile, screenEdge, tabBarClearance } from "./ui/surface";
import { ICON_SIZE, touchRowClass, touchTargetSize } from "./ui/tokens";

const GRID_TILE_PAD_X = 12;
const GRID_TILE_PAD_Y = 10;
const GRID_TILE_GAP = 6;

export interface LibraryProps {
  books: Accessor<BookMeta[]>;
  view: Accessor<ShelfView>;
  onChangeView: (view: ShelfView) => void;
  onOpen: (book: BookMeta) => void;
  onImport: () => void;
  onSync: () => void;
  onDelete: (book: BookMeta) => void;
  onDeleteMany?: (books: BookMeta[]) => Promise<boolean> | boolean;
  onEdit: (book: BookMeta) => void;
  onBackup: (book: BookMeta) => void;
  onRelease: (book: BookMeta) => void;
  onDrop: (items: { name: string; file?: File; uri?: string }[]) => void;
  onSelectingChange?: (selecting: boolean) => void;
}

interface ShelfActions {
  onOpen: (book: BookMeta) => void;
  onDelete: (book: BookMeta) => void;
  onDeleteMany?: (books: BookMeta[]) => Promise<boolean> | boolean;
  onEdit: (book: BookMeta) => void;
  onBackup: (book: BookMeta) => void;
  onRelease: (book: BookMeta) => void;
}

interface BookCellProps extends ShelfActions {
  book: Accessor<BookMeta>;
  covers: Accessor<Record<string, string>>;
  selecting: Accessor<boolean>;
  selected: Accessor<boolean>;
  onToggleSelect: (id: string) => void;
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
const SELECT_ALL_TAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5l1.5 1.5L7 5.5"/><path d="M3 12l1.5 1.5L7 11"/><path d="M3 17.5l1.5 1.5L7 16.5"/><path d="M10 6h11"/><path d="M10 12h11"/><path d="M10 18h11"/></svg>`;
const DELETE_TAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`;
const DONE_TAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>`;

interface DisplayChoice {
  id: string;
  label: string;
  testID: string;
  patch: Partial<ShelfView>;
}

const DISPLAY_SECTIONS: { id: "layout" | "sort"; label: string; choices: DisplayChoice[] }[] = [
  {
    id: "layout",
    label: "显示",
    choices: [
      { id: "layout-grid", label: "网格", testID: "shelf-layout-grid", patch: { layout: "grid" } },
      { id: "layout-list", label: "列表", testID: "shelf-layout-list", patch: { layout: "list" } },
    ],
  },
  {
    id: "sort",
    label: "排序",
    choices: [
      { id: "sort-recent", label: "最近阅读", testID: "shelf-sort-recent", patch: { sort: "recent" } },
      { id: "sort-title", label: "书名", testID: "shelf-sort-title", patch: { sort: "title" } },
      { id: "sort-author", label: "作者名", testID: "shelf-sort-author", patch: { sort: "author" } },
      { id: "sort-manual", label: "手动", testID: "shelf-sort-manual", patch: { sort: "manual" } },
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

function displayMenuItems(view: ShelfView, selecting: boolean): MenuButtonItem[] {
  const icons: Record<string, string> = {
    "layout-grid": "square.grid.2x2",
    "layout-list": "list.bullet",
    "sort-recent": "clock",
    "sort-title": "textformat",
    "sort-author": "person",
    "sort-manual": "hand.draw",
  };
  return [
    { id: "select", label: selecting ? "完成选择" : "选择", icon: "checkmark.circle" },
    ...DISPLAY_SECTIONS.map((section) => ({
      id: section.id,
      label: section.id === "sort" ? section.label : "",
      inline: true,
      singleSelection: true,
      items: section.choices.map((choice) => ({
        id: choice.id,
        label: choice.label,
        icon: icons[choice.id],
        checked: choiceSelected(view, choice.patch),
      })),
    })),
    {
      id: "actions",
      label: "",
      inline: true,
      items: [
        { id: "sync", label: "同步与备份", icon: "icloud.and.arrow.up" },
      ],
    },
  ];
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
      class={`rounded-lg px-3 py-2 active:bg-muted ${touchRowClass()}`}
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

function DisplayMenu(props: {
  view: Accessor<ShelfView>;
  onChange: (view: ShelfView) => void;
  selecting: Accessor<boolean>;
  onToggleSelect: () => void;
  onSync: () => void;
  triggerRef?: (ref: ViewRef) => void;
}) {
  const choose = (patch: Partial<ShelfView>) => props.onChange({ ...props.view(), ...patch });
  const select = (id: string) => {
    if (id === "select") {
      props.onToggleSelect();
      return;
    }
    if (id === "sync") {
      props.onSync();
      return;
    }
    const patch = choicePatch(id);
    if (patch) choose(patch);
  };

  if (isMobile()) {
    return (
      <MenuButton
        ref={props.triggerRef}
        testID="shelf-display"
        items={displayMenuItems(props.view(), props.selecting())}
        accessibilityLabel="显示与排序"
        onSelect={(event) => select(event.id)}
        class="items-center justify-center rounded-full active:opacity-70"
        style={{ width: touchTargetSize(), height: touchTargetSize(), ...glassSurface(true) }}
      >
        <Image
          src={moreIcon}
          accessibilityElementsHidden
          style={{ width: ICON_SIZE.lg, height: ICON_SIZE.lg, tintColor: token("primary") }}
          fadeDuration={0}
        />
      </MenuButton>
    );
  }

  return (
    <Menu
      trigger={
        <IconButton
          ref={props.triggerRef}
          testID="shelf-display"
          icon={moreIcon}
          label="显示与排序"
          onPress={() => {}}
        />
      }
      popupClass="min-w-52 rounded-xl border border-border bg-card p-1 shadow-lg"
    >
      <MenuItem
        testID="shelf-select"
        onSelect={props.onToggleSelect}
        class="rounded-lg px-3 py-2 active:bg-muted"
      >
        <Text class="text-sm text-foreground">
          {props.selecting() ? "完成选择" : "选择"}
        </Text>
      </MenuItem>
      <MenuSeparator class="mx-2 my-1 h-px bg-border" />
      <Each of={DISPLAY_SECTIONS} key={(section) => section.id}>
        {(section) => (
          <>
            <If when={section().id === "sort"}>
              <MenuSeparator class="mx-2 my-1 h-px bg-border" />
              <Text class="px-3 pb-1 pt-3 text-xs text-muted-foreground">{section().label}</Text>
            </If>
            <Each of={section().choices} key={(choice) => choice.id}>
              {(choice) => (
                <DisplayOption
                  label={choice().label}
                  selected={choiceSelected(props.view(), choice().patch)}
                  testID={choice().testID}
                  onPress={() => choose(choice().patch)}
                />
              )}
            </Each>
          </>
        )}
      </Each>
      <MenuSeparator class="mx-2 my-1 h-px bg-border" />
      <MenuItem
        testID="sync-open"
        onSelect={props.onSync}
        class="rounded-lg px-3 py-2 active:bg-muted"
      >
        <Text class="text-sm text-foreground">同步与备份</Text>
      </MenuItem>
    </Menu>
  );
}

function SelectionMenu(props: {
  allSelected: Accessor<boolean>;
  selectedCount: Accessor<number>;
  onSelectAll: () => void;
  onDelete: () => void;
  onDone: () => void;
}) {
  return (
    <Menu
      trigger={
        <IconButton
          testID="shelf-selection-menu"
          icon={moreIcon}
          label="选择操作"
          onPress={() => {}}
        />
      }
      popupClass={BOOK_MENU_POPUP}
    >
      <MenuItem
        testID="shelf-select-all"
        onSelect={props.onSelectAll}
        class="rounded-lg px-3 py-2 active:bg-muted"
      >
        <Text class="text-sm text-foreground">
          {props.allSelected() ? "取消全选" : "全选"}
        </Text>
      </MenuItem>
      <MenuItem
        testID="shelf-batch-delete"
        disabled={props.selectedCount() === 0}
        destructive
        onSelect={props.onDelete}
        class="rounded-lg px-3 py-2 data-destructive:text-destructive active:bg-muted disabled:opacity-40"
      >
        <Text class="text-sm">删除</Text>
      </MenuItem>
      <MenuSeparator class="mx-2 my-1 h-px bg-border" />
      <MenuItem
        testID="shelf-select-done"
        onSelect={props.onDone}
        class="rounded-lg px-3 py-2 active:bg-muted"
      >
        <Text class="text-sm text-foreground">完成</Text>
      </MenuItem>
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
              ? `rounded-lg px-3 py-2 data-destructive:text-destructive active:bg-muted ${touchRowClass()}`
              : `rounded-lg px-3 py-2 active:bg-muted ${touchRowClass()}`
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
  const press = () => {
    if (props.selecting()) props.onToggleSelect(props.book().id);
    else props.onOpen(props.book());
  };
  return (
    <View
      class="items-center"
      style={{
        width: "100%",
        paddingHorizontal: GRID_TILE_PAD_X,
        paddingVertical: GRID_TILE_PAD_Y,
        gap: GRID_TILE_GAP,
      }}
    >
      <View class="w-full items-center justify-center" style={{ height: height() }}>
        <ContextMenu
          items={menuItems(props.book())}
          onSelect={(event) => handleMenuSelect(event.id, props.book(), props)}
          popupClass={BOOK_MENU_POPUP}
          trigger={
            <View
              testID={`book-${props.book().id}`}
              role={props.selecting() ? "checkbox" : "button"}
              accessibilityLabel={
                props.selecting()
                  ? `选择《${props.book().title}》`
                  : `打开《${props.book().title}》`
              }
              accessibilityState={
                props.selecting() ? { checked: props.selected() } : undefined
              }
              accessibilityActions={menuItems(props.book()).map((item) => ({
                name: item.id,
                label: item.label,
              }))}
              onAccessibilityAction={(event) =>
                handleMenuSelect(event.actionName, props.book(), props)
              }
              onPress={press}
              class="items-center justify-center active:opacity-75"
              style={{ position: "relative" }}
            >
              <If when={props.selecting()}>
                <View style={{ position: "absolute", right: 6, bottom: 6, zIndex: 1 }}>
                  <CheckMark
                    testID={`book-select-${props.book().id}`}
                    checked={props.selected()}
                  />
                </View>
              </If>
              <BookCover
                title={props.book().title}
                src={cover()}
                width={width()}
                height={height()}
                titleSize={props.titleSize}
                pad={props.pad}
                imageTestID={`cover-${props.book().id}`}
              />
            </View>
          }
        >
          <BookMenuItems book={props.book} actions={props} />
        </ContextMenu>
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
  const press = () => {
    if (props.selecting()) props.onToggleSelect(props.book().id);
    else props.onOpen(props.book());
  };
  return (
    <ContextMenu
      items={menuItems(props.book())}
      onSelect={(event) => handleMenuSelect(event.id, props.book(), props)}
      popupClass={BOOK_MENU_POPUP}
      trigger={
        <View
          testID={`book-${props.book().id}`}
          role={props.selecting() ? "checkbox" : "button"}
          accessibilityLabel={
            props.selecting()
              ? `选择《${props.book().title}》`
              : `打开《${props.book().title}》`
          }
          accessibilityState={
            props.selecting() ? { checked: props.selected() } : undefined
          }
          accessibilityActions={menuItems(props.book()).map((item) => ({
            name: item.id,
            label: item.label,
          }))}
          onAccessibilityAction={(event) =>
            handleMenuSelect(event.actionName, props.book(), props)
          }
          onPress={press}
          class="w-full flex-row items-center active:opacity-75"
          style={{
            gap: 14,
            paddingVertical: 15,
            paddingLeft: screenEdge(20, "left"),
            paddingRight: screenEdge(20, "right"),
            backgroundColor:
              props.selecting() && props.selected() ? token("card") : "transparent",
          }}
        >
          <If when={props.selecting()}>
            <CheckMark
              testID={`book-select-${props.book().id}`}
              checked={props.selected()}
            />
          </If>
          <BookCover
            title={props.book().title}
            src={cover()}
            width={44}
            height={rowCoverHeight}
            titleSize={9}
            pad={3}
            imageTestID={`cover-${props.book().id}`}
          />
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
  const loadedKeys = new Map<string, string>();
  const selecting = signal(false);
  const selectedIds = signal<Set<string>>(new Set());
  const scroll = createAnimatedValue(0);
  const headerHeight = signal(largeTitleHeaderHeight());
  const tabBarInset = computed(() => tabBarClearance());
  let displayButton: ViewRef | undefined;
  let wasSelecting = false;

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

  effect(() => {
    const all = props.books();
    const ordered = sortShelfBooks(all, props.view().sort);
    untracked(() => {
      for (const book of all) {
        const key = coverKey(book);
        if (loadedKeys.has(book.id) && loadedKeys.get(book.id) !== key) {
          ensureCover(book);
        }
      }
      for (const book of ordered.slice(0, 12)) ensureCover(book);
    });
  });

  const columns = computed(() => {
    const width = windowSize().width;
    if (width >= 1100) return 6;
    if (width >= 860) return 5;
    if (width >= 620) return 4;
    if (width >= 480) return 3;
    if (width >= 300) return 2;
    return 1;
  });

  const gridPadLeft = computed(() =>
    Math.max(0, Math.max(20, safeArea().left) - GRID_TILE_PAD_X),
  );
  const gridPadRight = computed(() =>
    Math.max(0, Math.max(20, safeArea().right) - GRID_TILE_PAD_X),
  );
  const tileCoverWidth = computed(() => {
    const cell = Math.max(
      60,
      (windowSize().width - gridPadLeft() - gridPadRight()) / columns(),
    );
    return Math.max(40, Math.floor(cell - GRID_TILE_PAD_X * 2));
  });
  const tileCoverHeight = computed(() => Math.round(tileCoverWidth() / 0.68));
  const tileTitleSize = computed(() => Math.max(9, Math.min(17, tileCoverWidth() * 0.11)));
  const tilePad = computed(() => Math.max(3, Math.min(12, tileCoverWidth() * 0.07)));

  const ordered = computed(() => sortShelfBooks(props.books(), props.view().sort));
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
  const selectedBooks = computed(() =>
    props.books().filter((book) => selectedIds().has(book.id)),
  );
  const selectedCount = computed(() => selectedBooks().length);
  const allSelected = computed(() => count() > 0 && selectedCount() === count());

  function updateHeaderHeight(height: number) {
    if (Math.abs(headerHeight() - height) > 0.5) headerHeight.set(height);
  }

  effect(() => {
    const current = selecting();
    if (wasSelecting && !current) {
      queueMicrotask(() => displayButton?.focus());
    }
    wasSelecting = current;
  });


  function toggleSelecting() {
    const next = !selecting();
    selecting.set(next);
    if (!next) selectedIds.set(new Set());
    props.onSelectingChange?.(next);
  }

  function toggleSelected(id: string) {
    const next = new Set(selectedIds());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedIds.set(next);
  }

  function toggleAllSelected() {
    selectedIds.set(allSelected() ? new Set() : new Set(props.books().map((book) => book.id)));
  }

  async function deleteSelected() {
    const books = selectedBooks();
    if (books.length === 0) return;
    const deleted = props.onDeleteMany
      ? await props.onDeleteMany(books)
      : (() => {
          for (const book of books) props.onDelete(book);
          return true;
        })();
    if (deleted !== false) {
      selectedIds.set(new Set());
      selecting.set(false);
      props.onSelectingChange?.(false);
    }
  }

  const actions = (): ShelfActions => ({
    onOpen: props.onOpen,
    onDelete: props.onDelete,
    onEdit: props.onEdit,
    onBackup: props.onBackup,
    onRelease: props.onRelease,
  });
  const selectionTabItems = (): TabBarItem[] =>
    isIOS()
      ? [
          {
            title: allSelected() ? "取消全选" : "全选",
            icon: (
              <TabBarIcon
                symbol={allSelected() ? "checkmark.circle.fill" : "checkmark.circle"}
              />
            ),
          },
          { title: "删除", icon: <TabBarIcon symbol="trash" /> },
          { title: "完成", icon: <TabBarIcon symbol="checkmark" /> },
        ]
      : [
          {
            title: allSelected() ? "取消全选" : "全选",
            icon: <TabBarIcon svg={SELECT_ALL_TAB_SVG} />,
          },
          { title: "删除", icon: <TabBarIcon svg={DELETE_TAB_SVG} /> },
          { title: "完成", icon: <TabBarIcon svg={DONE_TAB_SVG} /> },
        ];

  function handleSelectionTab(event: { index: number }) {
    if (event.index === 0) toggleAllSelected();
    else if (event.index === 1) void deleteSelected();
    else if (event.index === 2) toggleSelecting();
  }

  const headerActions = (
    <If
      when={selecting()}
      else={
        <View class="flex-row items-center gap-1">
          <DisplayMenu
            view={props.view}
            onChange={props.onChangeView}
            selecting={selecting}
            onToggleSelect={toggleSelecting}
            onSync={props.onSync}
            triggerRef={(ref) => {
              displayButton = ref;
            }}
          />
          <IconButton testID="import" icon={plusIcon} label="导入书籍" onPress={props.onImport} />
        </View>
      }
    >
      <If when={!isMobile()}>
        <SelectionMenu
          allSelected={allSelected}
          selectedCount={selectedCount}
          onSelectAll={toggleAllSelected}
          onDelete={() => void deleteSelected()}
          onDone={toggleSelecting}
        />
      </If>
    </If>
  );

  return (
    <Page
      title="书架"
      headerVisible={false}
      desktopHeader={false}
      animation="none"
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
        <LargeTitleHeader
          title={selecting() ? `已选 ${selectedCount()} 本` : "书架"}
          scroll={scroll}
          actions={headerActions}
          testID="library-header"
          titleTestID="library-title"
          onHeightChange={updateHeaderHeight}
        />
        <List
          keyboardDismissMode="interactive"
          class="flex-1"
          testID={props.view().layout === "list" ? "library-list" : "library-grid"}
          each={rows()}
          keyExtractor={(row) => row[0].id}
          numColumns={1}
          estimatedItemSize={
            props.view().layout === "list" ? 96 : Math.round(tileCoverHeight() + 48)
          }
          scrollValue={scroll}
          scrollbarInset={{
            top: Math.max(0, headerHeight() - safeArea().top),
            bottom: isMobile() ? 56 : 0,
          }}
          contentStyle={
            props.view().layout === "list"
              ? {
                  paddingTop: headerHeight(),
                  paddingBottom: 40 + tabBarInset(),
                }
              : {
                  paddingTop: headerHeight(),
                  paddingLeft: gridPadLeft(),
                  paddingRight: gridPadRight(),
                  paddingBottom: 40 + tabBarInset(),
                }
          }
          separator={
            props.view().layout === "list" ? (
              <View
                testID="shelf-separator"
                class="h-px bg-border"
                style={{
                  marginLeft: screenEdge(20, "left"),
                  marginRight: screenEdge(20, "right"),
                }}
              />
            ) : undefined
          }
          footer={
            count() > 0 ? (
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
                          selecting={selecting}
                          selected={() => selectedIds().has(book().id)}
                          onToggleSelect={toggleSelected}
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
                selecting={selecting}
                selected={() => selectedIds().has(row()[0].id)}
                onToggleSelect={toggleSelected}
                titleSize={9}
                pad={3}
                coverWidth={44}
                coverHeight={Math.round(44 / 0.68)}
                {...actions()}
              />
            </If>
          )}
        </List>
        <If when={selecting() && isMobile()}>
          <TabBar
            testID="shelf-batch-bar"
            items={selectionTabItems()}
            selectedIndex={3}
            onChange={handleSelectionTab}
            class={
              platform.os === "android"
                ? "absolute inset-x-0 bottom-0 bg-background"
                : "absolute inset-x-0 bottom-0"
            }
          />
        </If>
      </View>
    </Page>
  );
}
