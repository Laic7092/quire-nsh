import { computed, effect, List, platform, safeArea, signal, Text, token, View, type Accessor, type HeaderItem } from "nsh";
import { AlertDialog, ContextMenu, Menu, MenuItem, MenuSeparator, type MenuButtonItem } from "nsh/base";
import { Icon as TabBarIcon, TabBar, type TabBarItem } from "nsh/mobile";
import checkCircleIcon from "../icons/check-circle.svg";
import moreIcon from "../icons/more.svg";
import { BookCover } from "../ui/BookCover";
import { CheckMark } from "../ui/CheckMark";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { Page } from "../ui/Page";
import { TextButton } from "../ui/TextButton";
import { isIOS, isMobile } from "../ui/surface";
import { DELETE_TAB_SVG, DONE_TAB_SVG, SELECT_ALL_TAB_SVG } from "../ui/tabIcons";
import { TAB_BAR_INSET, TAB_PAGE_BOTTOM, touchRowClass } from "../ui/tokens";
import { mediaEntryProgressText, mediaProgressPercent } from "./format";
import {
  loadMedia,
  mediaRevision,
  removeMediaEntry,
  type MediaEntry,
} from "./store";

const MEDIA_MENU_POPUP = "min-w-40 rounded-xl border border-border bg-card p-1 shadow-lg";

type MediaFilter = "all" | "audio" | "video";

const MEDIA_FILTERS: { id: MediaFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "audio", label: "音频" },
  { id: "video", label: "视频" },
];

function mediaMenuItems(): MenuButtonItem[] {
  return [{ id: "delete", label: "删除", icon: "trash", destructive: true }];
}

function MediaMenuItems(props: { onDelete: () => void }) {
  return (
    <Each of={mediaMenuItems()} key={(item) => item.id}>
      {(item) => (
        <MenuItem
          destructive={Boolean(item().destructive)}
          onSelect={props.onDelete}
          class={`rounded-lg px-3 py-2 data-destructive:text-destructive active:bg-muted ${touchRowClass()}`}
        >
          <Text class="text-sm">{item().label}</Text>
        </MenuItem>
      )}
    </Each>
  );
}

function MediaRow(props: {
  entry: Accessor<MediaEntry>;
  selecting: Accessor<boolean>;
  selected: Accessor<boolean>;
  onOpen: (entry: MediaEntry) => void;
  onToggleSelect: (id: string) => void;
  onDelete: (entry: MediaEntry) => void;
}) {
  const press = () => {
    if (props.selecting()) props.onToggleSelect(props.entry().id);
    else props.onOpen(props.entry());
  };
  const remove = () => props.onDelete(props.entry());
  return (
    <ContextMenu
      items={mediaMenuItems()}
      onSelect={(event) => {
        if (event.id === "delete") remove();
      }}
      popupClass={MEDIA_MENU_POPUP}
      trigger={
        <View
          testID={`media-item-${props.entry().id}`}
          role={props.selecting() ? "checkbox" : "button"}
          accessibilityLabel={
            props.selecting()
              ? `选择 ${props.entry().title}`
              : `打开媒体 ${props.entry().title}`
          }
          accessibilityState={
            props.selecting() ? { checked: props.selected() } : undefined
          }
          accessibilityActions={mediaMenuItems().map((item) => ({
            name: item.id,
            label: item.label,
          }))}
          onAccessibilityAction={(event) => {
            if (event.actionName === "delete") remove();
          }}
          onPress={press}
          class="flex-row items-center gap-3 px-4 py-1 active:bg-muted"
          style={{
            backgroundColor:
              props.selecting() && props.selected() ? token("card") : "transparent",
          }}
        >
          <If when={props.selecting()}>
            <CheckMark
              testID={`media-select-${props.entry().id}`}
              checked={props.selected()}
            />
          </If>
          <BookCover
            title={props.entry().title}
            src={props.entry().coverUrl}
            width={52}
            height={72}
            titleSize={9}
            pad={4}
            radius={7}
          />
          <View class="flex-1">
            <View>
              <Text class="text-base font-medium text-foreground" style={{ numberOfLines: 1 }}>
                {props.entry().title}
              </Text>
              <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                {props.entry().author || "佚名"} · {props.entry().sourceName}
              </Text>
            </View>
            <Text class="mt-0.5 text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {mediaEntryProgressText(props.entry())}
            </Text>
            <If when={Boolean(props.entry().progress?.duration)}>
              <View
                class="mt-1.5 overflow-hidden rounded-full"
                style={{ height: 3, backgroundColor: token("muted") }}
              >
                <View
                  style={{
                    height: 3,
                    width: `${mediaProgressPercent(props.entry().progress)}%`,
                    backgroundColor: token("primary"),
                  }}
                />
              </View>
            </If>
          </View>
        </View>
      }
    >
      <MediaMenuItems onDelete={remove} />
    </ContextMenu>
  );
}

export function MediaPage(props: {
  onOpen: (entry: MediaEntry) => void;
  onOpenDiscover: () => void;
  onBack?: () => void;
  onSelectingChange?: (selecting: boolean) => void;
}) {
  const entries = signal<MediaEntry[]>([]);
  const loaded = signal(false);
  const selecting = signal(false);
  const selectedIds = signal<Set<string>>(new Set());
  const filter = signal<MediaFilter>("all");

  effect(() => {
    let active = true;
    void mediaRevision();
    void loadMedia().then((list) => {
      if (!active) return;
      entries.set(list);
      loaded.set(true);
    });
    return () => {
      active = false;
    };
  });

  const filteredEntries = computed(() =>
    entries().filter((entry) => {
      const kind = filter();
      if (kind === "all") return true;
      if (kind === "audio") return entry.sourceType === 1;
      return entry.sourceType !== 1;
    }),
  );
  const selectedEntries = computed(() =>
    entries().filter((entry) => selectedIds().has(entry.id)),
  );
  const selectedCount = computed(() => selectedEntries().length);
  const allSelected = computed(
    () => entries().length > 0 && selectedCount() === entries().length,
  );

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
    selectedIds.set(
      allSelected() ? new Set() : new Set(entries().map((entry) => entry.id)),
    );
  }

  async function deleteEntries(targets: MediaEntry[]) {
    if (targets.length === 0) return;
    const result = await AlertDialog.show({
      title:
        targets.length === 1
          ? `删除《${targets[0].title}》？`
          : `删除 ${targets.length} 项媒体？`,
      description: "会从媒体列表移除，播放进度也一并删掉。",
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "delete", label: "删除", role: "destructive" },
      ],
    });
    if (result.action !== "delete") return;
    for (const entry of targets) await removeMediaEntry(entry.id);
    const ids = new Set(targets.map((entry) => entry.id));
    const next = new Set([...selectedIds()].filter((id) => !ids.has(id)));
    selectedIds.set(next);
    if (selecting() && next.size === 0) {
      selecting.set(false);
      props.onSelectingChange?.(false);
    }
  }

  function handleSelectionTab(event: { index: number }) {
    if (event.index === 0) toggleAllSelected();
    else if (event.index === 1) void deleteEntries(selectedEntries());
    else if (event.index === 2) toggleSelecting();
  }

  const iosHeaderItems = (): HeaderItem[] =>
    selecting()
      ? [
          {
            key: "media-selection-menu",
            systemItem: "done",
            label: "完成选择",
            onPress: toggleSelecting,
          },
        ]
      : [
          {
            key: "media-actions",
            symbol: "checkmark.circle",
            label: "选择",
            onPress: toggleSelecting,
          },
        ];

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

  return (
    <Page
      title={selecting() ? `已选 ${selectedCount()} 项` : "媒体"}
      largeTitle={false}
      animation="none"
      testID="media-nav"
      desktopBack={
        props.onBack
          ? { label: "返回发现", testID: "media-back", onPress: props.onBack }
          : undefined
      }
      iosHeaderItems={iosHeaderItems()}
      actions={
        <If
          when={selecting()}
          else={
            <IconButton
              testID="media-actions"
              icon={checkCircleIcon}
              label="选择"
              onPress={toggleSelecting}
            />
          }
        >
          <If when={!isMobile()}>
            <Menu
              trigger={
                <IconButton
                  testID="media-selection-menu"
                  icon={moreIcon}
                  label="选择操作"
                  onPress={() => {}}
                />
              }
              popupClass={MEDIA_MENU_POPUP}
            >
              <MenuItem
                testID="media-select-all"
                onSelect={toggleAllSelected}
                class="rounded-lg px-3 py-2 active:bg-muted"
              >
                <Text class="text-sm text-foreground">
                  {allSelected() ? "取消全选" : "全选"}
                </Text>
              </MenuItem>
              <MenuItem
                testID="media-batch-delete"
                disabled={selectedCount() === 0}
                destructive
                onSelect={() => void deleteEntries(selectedEntries())}
                class="rounded-lg px-3 py-2 data-destructive:text-destructive active:bg-muted disabled:opacity-40"
              >
                <Text class="text-sm">删除</Text>
              </MenuItem>
              <MenuSeparator class="mx-2 my-1 h-px bg-border" />
              <MenuItem
                testID="media-select-done"
                onSelect={toggleSelecting}
                class="rounded-lg px-3 py-2 active:bg-muted"
              >
                <Text class="text-sm text-foreground">完成</Text>
              </MenuItem>
            </Menu>
          </If>
        </If>
      }
    >
      <View class="flex-1 bg-background" testID="media-page">
        <If
          when={entries().length > 0}
          else={
            <If when={loaded()}>
              <EmptyState
                testID="media-empty"
                style={{ paddingVertical: 60 }}
                title="还没有媒体"
                note="从发现页打开音频或视频源，播放或收藏后会出现在这里"
                action={
                  <TextButton
                    testID="media-open-discover"
                    label="去发现"
                    color={token("primary")}
                    onPress={props.onOpenDiscover}
                  />
                }
              />
            </If>
          }
        >
          <View class="flex-1">
            <View class="flex-row items-center gap-2 px-4 py-2">
              <Each of={MEDIA_FILTERS} key={(item) => item.id}>
                {(item) => (
                  <View
                    testID={`media-filter-${item().id}`}
                    role="button"
                    accessibilityLabel={`筛选${item().label}`}
                    accessibilityState={{ selected: filter() === item().id }}
                    onPress={() => filter.set(item().id)}
                    class="rounded-full px-3 py-1 active:opacity-75"
                    style={{
                      backgroundColor:
                        filter() === item().id ? token("primary") : token("muted"),
                    }}
                  >
                    <Text
                      class="text-xs font-medium"
                      style={{
                        color:
                          filter() === item().id
                            ? token("primary-foreground")
                            : token("foreground"),
                      }}
                    >
                      {item().label}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
            <List
              class="flex-1"
              testID="media-list"
              each={filteredEntries()}
              keyExtractor={(entry) => entry.id}
              scrollbarInset={{ bottom: TAB_BAR_INSET + safeArea().bottom }}
              contentStyle={{ paddingBottom: TAB_PAGE_BOTTOM + safeArea().bottom }}
              separator={<View class="mx-4 h-px bg-border" />}
              empty={
                <EmptyState
                  testID="media-filter-empty"
                  style={{ paddingVertical: 50 }}
                  note="没有这类媒体"
                />
              }
            >
              {(entry) => (
                <MediaRow
                  entry={entry}
                  selecting={selecting}
                  selected={() => selectedIds().has(entry().id)}
                  onOpen={props.onOpen}
                  onToggleSelect={toggleSelected}
                  onDelete={(target) => void deleteEntries([target])}
                />
              )}
            </List>
          </View>
        </If>
        <If when={selecting() && isMobile()}>
          <TabBar
            testID="media-batch-bar"
            items={selectionTabItems()}
            selectedIndex={-1}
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
