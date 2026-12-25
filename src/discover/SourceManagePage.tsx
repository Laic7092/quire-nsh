import {
  computed,
  effect,
  Image,
  Scroll,
  signal,
  Text,
  token,
  View,
  type Accessor,
  type HeaderItem,
  type JSX,
} from "nsh";
import { Button, Input, Menu, MenuButton, MenuItem, Switch, Tab, Tabs, Toolbar, type MenuButtonItem } from "nsh/base";
import checkCircleIcon from "../icons/check-circle.svg";
import closeIcon from "../icons/close.svg";
import editIcon from "../icons/edit.svg";
import moreIcon from "../icons/more.svg";
import plusIcon from "../icons/plus.svg";
import selectAllIcon from "../icons/select-all.svg";
import trashIcon from "../icons/trash.svg";
import { engineAvailable } from "../legado/engine";
import {
  loadReplaceRules,
  nextReplaceRuleId,
  replaceRulesRevision,
  upsertReplaceRule,
  type ReplaceRule,
} from "../legado/replace";
import { checkSources, sourceCheckSummary } from "../legado/sourceCheck";
import {
  groupSources,
  loadRssSourceGroupNames,
  loadRssSources,
  loadSourceGroupNames,
  loadSources,
  removeRssSources,
  removeSources,
  saveRssSourceGroupNames,
  saveSourceGroupNames,
  setRssSourcesEnabled,
  setRssSourcesGroup,
  setSourcesEnabled,
  setSourcesGroup,
  sourceNeedsSession,
  sourceRequirementLabels,
  sourceTypeLabel,
  sourceTypeOf,
} from "../legado/sources";
import type { BookSourceEntry, RssSourceEntry, SourceEntry } from "../legado/types";
import { messageOf } from "../theme";
import { CheckMark } from "../ui/CheckMark";
import { IconButton } from "../ui/IconButton";
import { Page } from "../ui/Page";
import { ToolBar } from "../ui/ToolBar";
import { Sheet } from "../ui/Sheet";
import { TextButton } from "../ui/TextButton";
import { TAB_PAGE_BOTTOM, touchHitSlop } from "../ui/tokens";
import { isMobile } from "../ui/surface";
import { CHECK_CIRCLE_TAB_SVG, DELETE_TAB_SVG, FOLDER_TAB_SVG, MINUS_CIRCLE_TAB_SVG } from "../ui/tabIcons";
import { showToast } from "../ui/toast";
import { SourceImportDialog } from "./SourceImportDialog";
import { SourceSessionDialog } from "./SourceSessionDialog";
import { ReplaceRuleSheet, ReplaceRulesPanel } from "./ReplaceRulesPanel";

function ActionMenu(props: {
  testID: string;
  label?: string;
  items: MenuButtonItem[];
  onSelect: (id: string) => void;
  class?: string;
  children: JSX.Element;
}) {
  if (isMobile()) {
    return (
      <MenuButton
        testID={props.testID}
        accessibilityLabel={props.label}
        items={props.items}
        onSelect={(event) => props.onSelect(event.id)}
        class={props.class ?? "flex-1 flex-row items-center active:bg-muted"}
      >
        {props.children}
      </MenuButton>
    );
  }
  return (
    <Menu
      trigger={
        <View
          testID={props.testID}
          accessibilityLabel={props.label}
          class={props.class ?? "flex-1 flex-row items-center active:bg-muted"}
        >
          {props.children}
        </View>
      }
      popupClass="min-w-40 rounded-xl border border-border bg-card p-1 shadow-lg"
    >
      <Each of={props.items} key={(item) => item.id}>
        {(item) => (
          <MenuItem
            testID={item().id}
            destructive={Boolean(item().destructive)}
            disabled={Boolean(item().disabled)}
            onSelect={() => props.onSelect(item().id)}
            class={
              item().destructive
                ? "rounded-lg px-3 py-2 data-destructive:text-destructive active:bg-muted"
                : "rounded-lg px-3 py-2 active:bg-muted"
            }
          >
            <Text class="text-sm text-foreground">{item().label}</Text>
          </MenuItem>
        )}
      </Each>
    </Menu>
  );
}

function SourceInfo(props: { source: Accessor<SourceEntry>; kindLabel?: () => string }) {
  const labels = () => sourceRequirementLabels(props.source() as BookSourceEntry);
  return (
    <View class="flex-1 gap-0.5">
      <Text
        class="text-base"
        style={{
          numberOfLines: 1,
          color: props.source().enabled
            ? token("foreground")
            : token("muted-foreground"),
        }}
      >
        {props.source().name}
      </Text>
      <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
        {[
          props.source().group.trim() || "未分组",
          props.kindLabel?.() ?? "",
          ...labels().map((label) => `需${label}`),
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
    </View>
  );
}

function ChipButton(props: {
  label: string;
  testID?: string;
  color?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={touchHitSlop(28, 4)}
      class="h-7 items-center justify-center rounded-lg px-2 active:opacity-70 hover:opacity-85 disabled:opacity-40"
      style={{ backgroundColor: token("muted") }}
    >
      <Text
        class="text-xs font-medium"
        style={{ color: props.color ?? token("foreground") }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

function GroupNameSheet(props: {
  open: Accessor<boolean>;
  title: string;
  draft: Accessor<string>;
  prefix: string;
  options: Accessor<string[]>;
  onDraft: (name: string) => void;
  onOpenChange: (open: boolean) => void;
  onApply: (name: string) => void;
}) {
  return (
    <Sheet
      open={props.open()}
      onOpenChange={props.onOpenChange}
      title={props.title}
      closeLabel="关闭"
      closeTestID={`${props.prefix}-group-close`}
      onClose={() => props.onOpenChange(false)}
      onConfirm={() => {
        props.onApply(props.draft().trim());
        props.onOpenChange(false);
      }}
      confirmLabel="保存"
      confirmTestID={`${props.prefix}-group-save`}
      height="tall"
      detents={["medium"]}
    >
      <Scroll class="flex-1" keyboardDismissMode="interactive">
      <View
        testID={`${props.prefix}-group-sheet`}
        class="gap-3 p-4"
        style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}
      >
        <Input
          testID={`${props.prefix}-group-input`}
          accessibilityLabel="分组名称"
          value={props.draft()}
          placeholder="分组名称"
          onChange={(event: { value: string }) => props.onDraft(event.value)}
          class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
        />
        <View class="flex-row flex-wrap gap-2">
          <Each of={props.options()} key={(name) => name}>
            {(name, index) => (
              <ChipButton
                testID={`${props.prefix}-group-option-${index()}`}
                label={name()}
                onPress={() => props.onDraft(name())}
              />
            )}
          </Each>
        </View>
      </View>
      </Scroll>
    </Sheet>
  );
}

function createSourceManager(props: {
  sources: Accessor<SourceEntry[]>;
  kind: "book" | "rss";
  prefix: string;
  itemLabel: string;
  rowTestID: string;
  toggleTestID: string;
  deleteTestID: string;
  editTestID?: string;
  empty: string;
  canEdit?: (source: SourceEntry) => boolean;
  onEdit?: (source: SourceEntry) => void;
  kindLabel?: (source: SourceEntry) => string;
  onChange: (list: SourceEntry[]) => void;
  setEnabled: (ids: string[], enabled: boolean) => Promise<SourceEntry[]>;
  removeMany: (ids: string[]) => Promise<SourceEntry[]>;
  setGroup: (ids: string[], group: string) => Promise<SourceEntry[]>;
  loadGroups: () => Promise<string[]>;
  saveGroups: (names: string[]) => Promise<void>;
}) {
  const selecting = signal(false);
  const selectedIds = signal<Set<string>>(new Set());
  const testing = signal(false);
  const savedGroups = signal<string[]>([]);
  const groupsOpen = signal(false);
  const newGroup = signal("");
  const groupNameOpen = signal(false);
  const groupNameTitle = signal("设置分组");
  const groupNameDraft = signal("");
  const groupNameMode = signal<"assign" | "rename">("assign");
  const groupTargetIds = signal<string[]>([]);
  const groupRenameOld = signal("");

  effect(() => {
    let stopped = false;
    void props.loadGroups().then((list) => {
      if (!stopped) savedGroups.set(list);
    });
    return () => {
      stopped = true;
    };
  });

  const groups = computed(() => {
    const derived = groupSources(props.sources());
    const byName = new Map(derived.map((group) => [group.name, group] as const));
    const names: string[] = [];
    for (const name of savedGroups()) {
      if (!names.includes(name)) names.push(name);
    }
    for (const group of derived) {
      if (group.name !== "未分组" && !names.includes(group.name)) names.push(group.name);
    }
    if (byName.has("未分组")) names.push("未分组");
    return names.map((name) => byName.get(name) ?? { name, items: [] });
  });

  const groupOptions = computed(() => [
    "未分组",
    ...groups()
      .map((group) => group.name)
      .filter((name) => name !== "未分组"),
  ]);

  const selectedItems = computed(() =>
    props.sources().filter((source) => selectedIds().has(source.id)),
  );
  const selectedCount = computed(() => selectedItems().length);
  const allSelected = computed(
    () => props.sources().length > 0 && selectedCount() === props.sources().length,
  );

  function toggleSelecting() {
    const next = !selecting();
    selecting.set(next);
    if (!next) selectedIds.set(new Set());
  }

  function toggleSelected(id: string) {
    const next = new Set(selectedIds());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedIds.set(next);
  }

  function toggleAllSelected() {
    selectedIds.set(
      allSelected() ? new Set() : new Set(props.sources().map((source) => source.id)),
    );
  }

  function groupSelected(group: { items: { source: SourceEntry }[] }): boolean {
    return (
      group.items.length > 0 &&
      group.items.every((entry) => selectedIds().has(entry.source.id))
    );
  }

  function groupPartlySelected(group: { items: { source: SourceEntry }[] }): boolean {
    const count = group.items.filter((entry) => selectedIds().has(entry.source.id)).length;
    return count > 0 && count < group.items.length;
  }

  function toggleGroup(group: { items: { source: SourceEntry }[] }) {
    const next = new Set(selectedIds());
    const all = groupSelected(group);
    for (const entry of group.items) {
      if (all) next.delete(entry.source.id);
      else next.add(entry.source.id);
    }
    selectedIds.set(next);
  }

  async function setItemsEnabled(items: SourceEntry[], enabled: boolean) {
    if (items.length === 0) return;
    const next = await props.setEnabled(
      items.map((source) => source.id),
      enabled,
    );
    props.onChange(next);
  }

  async function setSelectedEnabled(enabled: boolean) {
    await setItemsEnabled(selectedItems(), enabled);
  }

  async function removeSelected() {
    const ids = selectedItems().map((source) => source.id);
    if (ids.length === 0) return;
    const next = await props.removeMany(ids);
    selectedIds.set(new Set());
    props.onChange(next);
  }

  function openAssignGroup(ids: string[]) {
    if (ids.length === 0) return;
    const selected = props.sources().filter((source) => ids.includes(source.id));
    const labels = selected.map((source) => source.group.trim());
    const initial = labels.length > 0 && labels.every((label) => label === labels[0])
      ? labels[0] || "未分组"
      : "未分组";
    groupNameTitle.set("设置分组");
    groupNameMode.set("assign");
    groupTargetIds.set(ids);
    groupRenameOld.set("");
    groupNameDraft.set(initial);
    groupNameOpen.set(true);
  }

  function openRenameGroup(name: string) {
    groupNameTitle.set("重命名分组");
    groupNameMode.set("rename");
    groupTargetIds.set([]);
    groupRenameOld.set(name);
    groupNameDraft.set(name);
    groupNameOpen.set(true);
  }

  async function ensureSavedGroup(name: string) {
    if (!name || savedGroups().includes(name)) return;
    const next = [...savedGroups(), name];
    await props.saveGroups(next);
    savedGroups.set(next);
  }

  async function createGroup(raw: string) {
    const name = raw.trim();
    if (!name || name === "未分组") return;
    if (!savedGroups().includes(name)) {
      const next = [...savedGroups(), name];
      await props.saveGroups(next);
      savedGroups.set(next);
    }
    newGroup.set("");
  }

  async function deleteGroup(name: string) {
    if (name === "未分组") return;
    const remaining = savedGroups().filter((item) => item !== name);
    await props.saveGroups(remaining);
    savedGroups.set(remaining);
    const ids = props
      .sources()
      .filter((source) => (source.group.trim() || "未分组") === name)
      .map((source) => source.id);
    if (ids.length > 0) {
      const next = await props.setGroup(ids, "");
      props.onChange(next);
    }
  }

  async function applyGroupName(raw: string) {
    const trimmed = raw.trim();
    const resolved = trimmed === "未分组" ? "" : trimmed;
    if (groupNameMode() === "assign") {
      if (resolved !== "") await ensureSavedGroup(resolved);
      const ids = groupTargetIds();
      if (ids.length === 0) return;
      const next = await props.setGroup(ids, resolved);
      props.onChange(next);
      return;
    }
    const oldName = groupRenameOld();
    if (!oldName || resolved === oldName) return;
    const remaining = savedGroups().filter((name) => name !== oldName);
    if (resolved !== "" && !remaining.includes(resolved)) remaining.push(resolved);
    await props.saveGroups(remaining);
    savedGroups.set(remaining);
    const ids = props
      .sources()
      .filter((source) => (source.group.trim() || "未分组") === oldName)
      .map((source) => source.id);
    if (ids.length > 0) {
      const next = await props.setGroup(ids, resolved);
      props.onChange(next);
    }
  }

  async function testSources(targets: SourceEntry[]) {
    if (testing() || targets.length === 0) return;
    const testID = `${props.prefix}-test-note`;
    const toastId = `${props.prefix}-test`;
    if (!engineAvailable()) {
      showToast("当前平台暂不支持书源引擎", { id: toastId, testID });
      return;
    }
    testing.set(true);
    showToast(`正在测试 0/${targets.length}`, { id: toastId, testID, timeout: null });
    try {
      const results = await checkSources(props.kind, targets, (done, total) =>
        showToast(`正在测试 ${done}/${total}`, { id: toastId, testID, timeout: null }),
      );
      const { activeIds, inactiveIds } = sourceCheckSummary(results);
      let list = props.sources();
      if (activeIds.length > 0) list = await props.setEnabled(activeIds, true);
      if (inactiveIds.length > 0) list = await props.setEnabled(inactiveIds, false);
      props.onChange(list);
      showToast(`测试完成：有效 ${activeIds.length} · 无效 ${inactiveIds.length}`, { id: toastId, testID });
    } catch (error) {
      showToast(messageOf(error), { id: toastId, testID });
    } finally {
      testing.set(false);
    }
  }

  return {
    ...props,
    selecting,
    selectedIds,
    testing,
    savedGroups,
    groupsOpen,
    newGroup,
    groupNameOpen,
    groupNameTitle,
    groupNameDraft,
    groups,
    groupOptions,
    selectedItems,
    selectedCount,
    allSelected,
    toggleSelecting,
    toggleSelected,
    toggleAllSelected,
    groupSelected,
    groupPartlySelected,
    toggleGroup,
    setItemsEnabled,
    setSelectedEnabled,
    removeSelected,
    openAssignGroup,
    openRenameGroup,
    ensureSavedGroup,
    createGroup,
    deleteGroup,
    applyGroupName,
    testSources,
  };
}

type SourceManager = ReturnType<typeof createSourceManager>;

function SourcePanel(input: { manager: SourceManager }) {
  const props = input.manager;
  const {
    selecting,
    selectedIds,
    groupsOpen,
    newGroup,
    groupNameOpen,
    groupNameTitle,
    groupNameDraft,
    groupOptions,
    groups,
    toggleSelected,
    groupSelected,
    groupPartlySelected,
    toggleGroup,
    setItemsEnabled,
    openAssignGroup,
    openRenameGroup,
    createGroup,
    deleteGroup,
    applyGroupName,
    testSources,
  } = props;

  const groupMenuItems = (): MenuButtonItem[] => [
    { id: "enable", label: "启用本组", icon: "checkmark.circle" },
    { id: "disable", label: "禁用本组", icon: "minus.circle" },
    { id: "test", label: "测试连接", icon: "checkmark.circle" },
  ];

  const detailOpen = signal(false);
  const detailSource = signal<SourceEntry | null>(null);
  const detailRulesOpen = signal(false);
  const detailJson = () => {
    const source = detailSource();
    if (!source) return "";
    try {
      return JSON.stringify(JSON.parse(source.json), null, 2);
    } catch {
      return source.json;
    }
  };

  function openDetail(source: SourceEntry) {
    detailSource.set(source);
    detailRulesOpen.set(false);
    detailOpen.set(true);
  }

  async function setDetailEnabled(enabled: boolean) {
    const source = detailSource();
    if (!source) return;
    const next = await props.setEnabled([source.id], enabled);
    props.onChange(next);
  }

  function handleGroupMenu(id: string, group: { items: { source: SourceEntry }[] }) {
    const items = group.items.map((entry) => entry.source);
    if (id === "enable") void setItemsEnabled(items, true);
    else if (id === "disable") void setItemsEnabled(items, false);
    else if (id === "test") void testSources(items);
  }

  const rowMenuItems = (source: SourceEntry): MenuButtonItem[] => [
    { id: "group", label: "设置分组", icon: "folder" },
    ...(props.canEdit?.(source)
      ? [{ id: "edit", label: "登录 / 变量", icon: "pencil" }]
      : []),
    { id: "delete", label: "删除", icon: "trash", destructive: true },
  ];

  function handleRowMenu(id: string, source: SourceEntry) {
    if (id === "group") openAssignGroup([source.id]);
    else if (id === "edit") props.onEdit?.(source);
    else if (id === "delete") void props.removeMany([source.id]).then(props.onChange);
  }

  return (
    <>
      <View class="flex-1 gap-2">
        <If
          when={props.sources().length > 0}
          else={<Text class="p-4 text-sm text-muted-foreground">{props.empty}</Text>}
        >
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View class="gap-3" style={{ paddingBottom: selecting() ? `calc(env(safe-area-inset-bottom) + ${TAB_PAGE_BOTTOM + 64}px)` : `calc(env(safe-area-inset-bottom) + ${TAB_PAGE_BOTTOM}px)` }}>
              <Each of={groups()} key={(group) => group.name}>
                {(group, groupIndex) => (
                  <View class="gap-1">
                    <View
                      testID={`${props.prefix}-group-${groupIndex()}`}
                      class="flex-row items-center gap-1.5 rounded-xl bg-muted px-3 py-1.5"
                    >
                      <If when={selecting() && group().items.length > 0}>
                        <CheckMark
                          testID={`${props.prefix}-group-select-${groupIndex()}`}
                          label={`选择 ${group().name}`}
                          checked={groupSelected(group())}
                          mixed={groupPartlySelected(group())}
                          onPress={() => toggleGroup(group())}
                        />
                      </If>
                      <If
                        when={!selecting()}
                        else={
                          <Text
                            class="flex-1 text-xs font-medium text-muted-foreground"
                            style={{ numberOfLines: 1 }}
                          >
                            {`${group().name} · ${group().items.length}`}
                          </Text>
                        }
                      >
                        <ActionMenu
                          testID={`${props.prefix}-group-menu-${groupIndex()}`}
                          items={groupMenuItems()}
                          onSelect={(id) => handleGroupMenu(id, group())}
                          class="flex-1 flex-row items-center rounded-lg py-0.5 active:opacity-70"
                        >
                          <Text
                            class="flex-1 text-xs font-medium text-muted-foreground"
                            style={{ numberOfLines: 1 }}
                          >
                            {`${group().name} · ${group().items.length}`}
                          </Text>
                        </ActionMenu>
                      </If>
                    </View>
                    <Each of={group().items} key={(entry) => entry.source.id}>
                      {(entry) => {
                        const source = () => entry().source;
                        const index = () => entry().index;
                        const selected = () => selectedIds().has(source().id);
                        return (
                          <View
                            testID={`${props.rowTestID}-${index()}`}
                            role={selecting() ? "checkbox" : undefined}
                            accessibilityLabel={
                              selecting() ? `选择 ${source().name}` : `打开 ${source().name} 详情`
                            }
                            accessibilityState={
                              selecting() ? { checked: selected() } : undefined
                            }
                            onPress={() => {
                              if (selecting()) toggleSelected(source().id);
                            }}
                            class="flex-row items-center gap-2.5 px-2 py-2"
                            style={{ opacity: source().enabled ? 1 : 0.55 }}
                          >
                            <If
                              when={selecting()}
                              else={
                                <Switch
                                  testID={`${props.toggleTestID}-${index()}`}
                                  accessibilityLabel={
                                    source().enabled
                                      ? `禁用 ${source().name}`
                                      : `启用 ${source().name}`
                                  }
                                  checked={source().enabled}
                                  onChange={(event) =>
                                    void setItemsEnabled([source()], event.checked)
                                  }
                                  trackClass="h-7 w-12 rounded-full bg-muted p-0.5 checked:bg-primary"
                                  thumbClass="h-6 w-6 rounded-full bg-white transition-transform checked:translate-x-5"
                                />
                              }
                            >
                              <CheckMark
                                testID={`${props.prefix}-select-${index()}`}
                                checked={selected()}
                              />
                            </If>
                            <View
                              role={selecting() ? undefined : "button"}
                              accessibilityLabel={
                                selecting() ? undefined : `打开 ${source().name} 详情`
                              }
                              onPress={() => {
                                if (!selecting()) openDetail(source());
                              }}
                              class="flex-1 active:opacity-70"
                            >
                              <SourceInfo
                                source={source}
                                kindLabel={
                                  props.kindLabel ? () => props.kindLabel!(source()) : undefined
                                }
                              />
                            </View>
                            <If when={!selecting()}>
                              <ActionMenu
                                testID={`${props.prefix}-row-menu-${index()}`}
                                items={rowMenuItems(source())}
                                onSelect={(id) => handleRowMenu(id, source())}
                                class="h-9 w-9 items-center justify-center rounded-full active:bg-muted"
                              >
                                <Image
                                  src={moreIcon}
                                  accessibilityElementsHidden
                                  style={{ width: 18, height: 18, tintColor: token("muted-foreground") }}
                                  fadeDuration={0}
                                />
                              </ActionMenu>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </If>
      </View>

      <Sheet
        open={groupsOpen()}
        onOpenChange={(open) => groupsOpen.set(open)}
        title="管理分组"
        closeLabel="关闭"
        closeTestID={`${props.prefix}-groups-close`}
        onClose={() => groupsOpen.set(false)}
        height="tall"
      >
        <View testID={`${props.prefix}-groups-sheet`} class="flex-1 gap-3 p-4">
          <View class="flex-row items-center gap-2">
            <Input
              testID={`${props.prefix}-new-group-input`}
              value={newGroup()}
              placeholder="新建分组"
              onChange={(event: { value: string }) => newGroup.set(event.value)}
              class="flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
            <IconButton
              testID={`${props.prefix}-new-group-add`}
              icon={plusIcon}
              label="新建分组"
              size={36}
              iconSize={18}
              surface={{ backgroundColor: token("muted") }}
              disabled={newGroup().trim().length === 0}
              onPress={() => void createGroup(newGroup())}
            />
          </View>
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View class="gap-2 pb-4" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}>
              <If
                when={groups().length > 0}
                else={
                  <Text class="p-4 text-sm text-muted-foreground">还没有分组</Text>
                }
              >
                <Each of={groups()} key={(group) => `manage:${group.name}`}>
                  {(group, groupIndex) => (
                    <View
                      testID={`${props.prefix}-manage-group-${groupIndex()}`}
                      class="flex-row items-center gap-1 rounded-xl border border-border px-3 py-2"
                    >
                      <Text
                        class="flex-1 text-sm text-foreground"
                        style={{ numberOfLines: 1 }}
                      >
                        {group().name}
                      </Text>
                      <Text class="text-xs text-muted-foreground">
                        {`${group().items.length}`}
                      </Text>
                      <If when={group().name !== "未分组"}>
                        <IconButton
                          testID={`${props.prefix}-group-rename-${groupIndex()}`}
                          icon={editIcon}
                          label={`重命名 ${group().name}`}
                          tone="muted"
                          surface={{ backgroundColor: "transparent" }}
                          onPress={() => openRenameGroup(group().name)}
                        />
                        <IconButton
                          testID={`${props.prefix}-group-delete-${groupIndex()}`}
                          icon={trashIcon}
                          label={`删除分组 ${group().name}`}
                          tone="muted"
                          surface={{ backgroundColor: "transparent" }}
                          onPress={() => void deleteGroup(group().name)}
                        />
                      </If>
                    </View>
                  )}
                </Each>
              </If>
            </View>
          </Scroll>
        </View>
      </Sheet>

      <GroupNameSheet
        open={groupNameOpen}
        title={groupNameTitle()}
        draft={groupNameDraft}
        prefix={props.prefix}
        options={groupOptions}
        onDraft={(name) => groupNameDraft.set(name)}
        onOpenChange={(open) => groupNameOpen.set(open)}
        onApply={(name) => void applyGroupName(name)}
      />

      <Sheet
        open={detailOpen()}
        onOpenChange={(open) => detailOpen.set(open)}
        title={detailSource()?.name || "源详情"}
        closeLabel="关闭"
        closeTestID={`${props.prefix}-detail-close`}
        onClose={() => detailOpen.set(false)}
        height="tall"
      >
        <Scroll class="flex-1" keyboardDismissMode="interactive">
          <View testID={`${props.prefix}-detail-sheet`} class="gap-3 p-4" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}>
            <View class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
              <View class="flex-1 gap-1">
                <Text class="text-sm font-medium text-foreground">{detailSource()?.name}</Text>
                <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {
                    [
                      detailSource()?.group.trim() || "未分组",
                      detailSource() ? props.kindLabel?.(detailSource()!) ?? "" : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  }
                </Text>
              </View>
              <Switch
                testID={`${props.prefix}-detail-enabled`}
                accessibilityLabel="启用"
                checked={detailSource()?.enabled ?? false}
                onChange={(event) => void setDetailEnabled(event.checked)}
                trackClass="h-7 w-12 rounded-full bg-muted p-0.5 checked:bg-primary"
                thumbClass="h-6 w-6 rounded-full bg-white transition-transform checked:translate-x-5"
              />
            </View>
            <Text class="text-xs text-muted-foreground">{detailSource()?.url}</Text>
            <View class="flex-row items-center justify-between">
              <Text class="text-xs font-medium text-muted-foreground">规则内容</Text>
              <TextButton
                testID={`${props.prefix}-detail-rules-toggle`}
                label={detailRulesOpen() ? "收起" : "查看"}
                color={token("primary")}
                onPress={() => detailRulesOpen.set(!detailRulesOpen())}
              />
            </View>
            <If when={detailRulesOpen()}>
              <View class="rounded-xl border border-border bg-card p-3">
                <Text testID={`${props.prefix}-detail-json`} class="text-xs text-foreground">
                  {detailJson()}
                </Text>
              </View>
            </If>
          </View>
        </Scroll>
      </Sheet>
    </>
  );
}

export function SourceManagePage(props: { onBack: () => void }) {
  const tab = signal<"book" | "rss" | "replace">("book");
  const sources = signal<BookSourceEntry[]>([]);
  const rssSources = signal<RssSourceEntry[]>([]);
  const rules = signal<ReplaceRule[]>([]);
  const query = signal("");
  const statusFilter = signal<"all" | "enabled" | "disabled">("all");
  const importOpen = signal(false);
  const editOpen = signal(false);
  const editSource = signal<BookSourceEntry | null>(null);
  const ruleSheetOpen = signal(false);
  const editingRule = signal<ReplaceRule | null>(null);

  async function reloadAll() {
    const [bookList, rssList, ruleList] = await Promise.all([
      loadSources(),
      loadRssSources(),
      loadReplaceRules(),
    ]);
    sources.set(bookList);
    rssSources.set(rssList);
    rules.set(ruleList);
  }

  effect(() => {
    let stopped = false;
    void loadSources().then((list) => {
      if (!stopped) sources.set(list);
    });
    void loadRssSources().then((list) => {
      if (!stopped) rssSources.set(list);
    });
    return () => {
      stopped = true;
    };
  });

  effect(() => {
    let stopped = false;
    void replaceRulesRevision();
    void loadReplaceRules().then((list) => {
      if (!stopped) rules.set(list);
    });
    return () => {
      stopped = true;
    };
  });

  const matchesQuery = (source: SourceEntry) => {
    const key = query().trim().toLowerCase();
    if (!key) return true;
    return [source.name, source.url, source.group, source.json]
      .join(" ")
      .toLowerCase()
      .includes(key);
  };

  const matchesStatus = (source: SourceEntry) => {
    const status = statusFilter();
    if (status === "enabled") return source.enabled;
    if (status === "disabled") return !source.enabled;
    return true;
  };

  const visibleSources = computed(() =>
    sources().filter((source) => matchesQuery(source) && matchesStatus(source)),
  );
  const visibleRssSources = computed(() =>
    rssSources().filter((source) => matchesQuery(source) && matchesStatus(source)),
  );
  const visibleRules = computed(() => {
    const key = query().trim().toLowerCase();
    const status = statusFilter();
    return rules().filter((rule) => {
      if (key) {
        const haystack = [
          rule.name,
          rule.pattern,
          rule.replacement,
          rule.group ?? "",
          rule.scope ?? "",
          rule.excludeScope ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(key)) return false;
      }
      if (status === "enabled") return rule.isEnabled;
      if (status === "disabled") return !rule.isEnabled;
      return true;
    });
  });

  function openNewRule() {
    editingRule.set({
      id: 0,
      name: "",
      pattern: "",
      replacement: "",
      scopeTitle: false,
      scopeContent: true,
      isEnabled: true,
      isRegex: false,
      timeoutMillisecond: 3000,
      order: nextReplaceRuleId(rules()),
    });
    ruleSheetOpen.set(true);
  }

  function openEditRule(rule: ReplaceRule) {
    editingRule.set({ ...rule });
    ruleSheetOpen.set(true);
  }

  async function saveRule(rule: ReplaceRule) {
    await upsertReplaceRule(rule);
    ruleSheetOpen.set(false);
  }

  const book = createSourceManager({
    sources: visibleSources,
    kind: "book",
    prefix: "source",
    itemLabel: "书源",
    rowTestID: "source-row",
    toggleTestID: "source-toggle",
    deleteTestID: "source-delete",
    editTestID: "source-edit",
    empty: "还没有书源",
    canEdit: sourceNeedsSession,
    kindLabel: (source) => sourceTypeLabel(sourceTypeOf(source as BookSourceEntry)),
    onEdit: (source) => {
      editSource.set(source as BookSourceEntry);
      editOpen.set(true);
    },
    onChange: (list) => sources.set(list as BookSourceEntry[]),
    setEnabled: (ids, enabled) => setSourcesEnabled(ids, enabled),
    removeMany: removeSources,
    setGroup: (ids, group) => setSourcesGroup(ids, group),
    loadGroups: loadSourceGroupNames,
    saveGroups: saveSourceGroupNames,
  });

  const rss = createSourceManager({
    sources: visibleRssSources,
    kind: "rss",
    prefix: "rss-source",
    itemLabel: "订阅源",
    rowTestID: "rss-source-row",
    toggleTestID: "rss-source-toggle",
    deleteTestID: "rss-source-delete",
    empty: "还没有订阅源",
    onChange: (list) => rssSources.set(list as RssSourceEntry[]),
    setEnabled: (ids, enabled) => setRssSourcesEnabled(ids, enabled),
    removeMany: removeRssSources,
    setGroup: (ids, group) => setRssSourcesGroup(ids, group),
    loadGroups: loadRssSourceGroupNames,
    saveGroups: saveRssSourceGroupNames,
  });

  const active = () => (tab() === "book" ? book : rss);

  const openOptions = (id: string, manager: SourceManager) => {
    if (id === `${manager.prefix}-select-toggle`) manager.toggleSelecting();
    else if (id === `${manager.prefix}-groups`) manager.groupsOpen.set(true);
    else if (id === `${manager.prefix}-test-all`) void manager.testSources(manager.sources());
  };

  const optionsItems = (manager: SourceManager): MenuButtonItem[] => [
    {
      id: `${manager.prefix}-select-toggle`,
      label: "选择",
      icon: "checkmark.circle",
    },
    {
      id: `${manager.prefix}-groups`,
      label: "管理分组",
      icon: "folder",
    },
    {
      id: `${manager.prefix}-test-all`,
      label: manager.testing() ? `正在测试${manager.itemLabel}` : `测试全部${manager.itemLabel}`,
      icon: "checkmark.circle",
      disabled: manager.testing() || manager.sources().length === 0,
    },
  ];

  const iosHeaderItems = (): HeaderItem[] => {
    if (tab() === "replace") {
      return [
        {
          key: "replace-add",
          symbol: "plus",
          label: "新建净化规则",
          onPress: openNewRule,
        },
        {
          key: "replace-options",
          symbol: "ellipsis.circle",
          label: "更多",
          menu: [
            {
              label: "导入",
              symbol: "square.and.arrow.down",
              onSelect: () => importOpen.set(true),
            },
          ],
        },
      ];
    }
    const manager = active();
    if (manager.selecting()) {
      return [
        {
          key: `${manager.prefix}-select-all`,
          symbol: manager.allSelected() ? "checkmark.circle.fill" : "circle",
          label: manager.allSelected() ? "取消全选" : "全选",
          onPress: () => manager.toggleAllSelected(),
        },
        {
          key: `${manager.prefix}-select-toggle`,
          symbol: "checkmark",
          label: "完成选择",
          onPress: () => manager.toggleSelecting(),
        },
      ];
    }
    return [
      {
        key: "source-import-open",
        symbol: "plus",
        label: "导入",
        onPress: () => importOpen.set(true),
      },
      {
        key: `${manager.prefix}-options`,
        symbol: "ellipsis.circle",
        label: "更多",
        menu: [
          {
            label: "选择",
            symbol: "checkmark.circle",
            onSelect: () => manager.toggleSelecting(),
          },
          {
            label: "管理分组",
            symbol: "folder",
            onSelect: () => manager.groupsOpen.set(true),
          },
          {
            label: "测试全部",
            symbol: "checkmark.circle",
            disabled: manager.testing() || manager.sources().length === 0,
            onSelect: () => void manager.testSources(manager.sources()),
          },
        ],
      },
    ];
  };

  const replaceActions = (
    <View class="flex-row items-center gap-1">
      <IconButton
        testID="replace-add"
        icon={plusIcon}
        label="新建净化规则"
        onPress={openNewRule}
      />
      <ActionMenu
        testID="replace-options"
        label="更多"
        items={[
          { id: "source-import-open", label: "导入" },
        ]}
        onSelect={(id) => {
          if (id === "source-import-open") importOpen.set(true);
        }}
        class="h-11 w-11 items-center justify-center rounded-full active:opacity-70"
      >
        <Image
          src={moreIcon}
          accessibilityElementsHidden
          style={{ width: 20, height: 20, tintColor: token("foreground") }}
          fadeDuration={0}
        />
      </ActionMenu>
    </View>
  );

  const optionsMenu = (manager: SourceManager) => (
    <ActionMenu
      testID={`${manager.prefix}-options`}
      label="更多"
      items={optionsItems(manager)}
      onSelect={(id) => openOptions(id, manager)}
      class="h-11 w-11 items-center justify-center rounded-full active:opacity-70"
    >
      <Image
        src={moreIcon}
        accessibilityElementsHidden
        style={{ width: 20, height: 20, tintColor: token("foreground") }}
        fadeDuration={0}
      />
    </ActionMenu>
  );

  const headerActions = (
    <If when={tab() === "replace"} else={
      <If when={active().selecting()} else={
        <View class="flex-row items-center gap-1">
          <IconButton
            testID="source-import-open"
            icon={plusIcon}
            label={active().itemLabel ? `导入${active().itemLabel}` : "导入"}
            onPress={() => importOpen.set(true)}
          />
          {optionsMenu(active())}
        </View>
      }>
        <View class="flex-row items-center gap-1">
          <IconButton
            testID={`${active().prefix}-select-all`}
            icon={selectAllIcon}
            label={active().allSelected() ? "取消全选" : "全选"}
            onPress={() => active().toggleAllSelected()}
          />
          <IconButton
            testID={`${active().prefix}-select-toggle`}
            icon={checkCircleIcon}
            label="完成选择"
            tone="primary"
            onPress={() => active().toggleSelecting()}
          />
        </View>
      </If>
    }>
      {replaceActions}
    </If>
  );

  return (
    <Page
      title={
        isMobile() && tab() !== "replace" && active().selecting()
          ? `已选 ${active().selectedCount()}`
          : "源管理"
      }
      largeTitle={false}
      testID="source-manage-page"
      iosHeaderItems={iosHeaderItems()}
      actions={headerActions}
      desktopBack={{ label: "返回我的", testID: "source-manage-back", onPress: props.onBack }}
      style={{ flex: 1 }}
    >
      <View class="flex-1 bg-background">
        <View testID="source-manage-body" class="flex-1 gap-2" style={{ paddingTop: 16, paddingLeft: 16, paddingRight: 16 }}>
          <Tabs
            orientation="horizontal"
            class="flex-row rounded-xl border border-border bg-muted p-1"
            indicatorClass="inset-y-1 rounded-lg bg-card"
            accessibilityLabel="源类型"
          >
            <Tab
              testID="source-tab-book"
              selected={tab() === "book"}
              onPress={() => tab.set("book")}
              class="flex-1 items-center justify-center rounded-lg py-1.5"
            >
              <Text class="text-sm font-medium text-foreground">书源</Text>
            </Tab>
            <Tab
              testID="source-tab-rss"
              selected={tab() === "rss"}
              onPress={() => tab.set("rss")}
              class="flex-1 items-center justify-center rounded-lg py-1.5"
            >
              <Text class="text-sm font-medium text-foreground">订阅源</Text>
            </Tab>
            <Tab
              testID="source-tab-replace"
              selected={tab() === "replace"}
              onPress={() => tab.set("replace")}
              class="flex-1 items-center justify-center rounded-lg py-1.5"
            >
              <Text class="text-sm font-medium text-foreground">规则净化</Text>
            </Tab>
          </Tabs>

          <View class="flex-row items-center gap-2 rounded-xl bg-muted px-3 py-1.5">
            <Input
              testID="source-manage-search"
              accessibilityLabel="搜索名称、地址或规则"
              value={query()}
              placeholder="搜索名称、地址或规则"
              autoCapitalize="none"
              onChange={(event: { value: string }) => query.set(event.value)}
              class="flex-1 bg-transparent text-sm text-foreground"
            />
            <If when={query().length > 0}>
              <IconButton
                testID="source-manage-search-clear"
                icon={closeIcon}
                label="清除搜索"
                size={26}
                iconSize={12}
                tone="muted"
                surface={{ backgroundColor: "transparent" }}
                onPress={() => query.set("")}
              />
            </If>
          </View>

          <Scroll horizontal scrollbar={false} class="w-full">
            <View class="flex-row items-center gap-2">
              <Each of={["all", "enabled", "disabled"] as const} key={(item) => item}>
                {(item) => (
                  <View
                    testID={`source-filter-${item()}`}
                    role="button"
                    accessibilityLabel={
                      item() === "all" ? "全部" : item() === "enabled" ? "已启用" : "已停用"
                    }
                    accessibilityState={{ selected: statusFilter() === item() }}
                    onPress={() => statusFilter.set(item())}
                    hitSlop={touchHitSlop(32)}
                    class="rounded-full px-3 py-1 active:opacity-70 hover:opacity-85"
                    style={{
                      backgroundColor:
                        statusFilter() === item() ? token("primary") : token("muted"),
                    }}
                  >
                    <Text
                      class={`text-xs ${statusFilter() === item() ? "font-semibold" : "font-medium"}`}
                      style={{
                        color:
                          statusFilter() === item()
                            ? token("primary-foreground")
                            : token("foreground"),
                      }}
                    >
                      {item() === "all" ? "全部" : item() === "enabled" ? "已启用" : "已停用"}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>

          <View class="flex-1">
            <If when={tab() === "book"}>
              <SourcePanel manager={book} />
            </If>
            <If when={tab() === "rss"}>
              <SourcePanel manager={rss} />
            </If>
            <If when={tab() === "replace"}>
              <ReplaceRulesPanel rules={visibleRules} onEdit={openEditRule} />
            </If>
          </View>
        </View>
        <If when={tab() !== "replace" && active().selecting()}>
          <If when={isMobile()}>
            <ToolBar
              testID={`${active().prefix}-batch-bar`}
              actions={[
                {
                  title: "分组",
                  symbol: "folder",
                  svg: FOLDER_TAB_SVG,
                  onPress: () =>
                    active().openAssignGroup(
                      active().selectedItems().map((source) => source.id),
                    ),
                },
                {
                  title: "启用",
                  symbol: "checkmark.circle",
                  svg: CHECK_CIRCLE_TAB_SVG,
                  onPress: () => void active().setSelectedEnabled(true),
                },
                {
                  title: "禁用",
                  symbol: "minus.circle",
                  svg: MINUS_CIRCLE_TAB_SVG,
                  onPress: () => void active().setSelectedEnabled(false),
                },
                {
                  title: "删除",
                  symbol: "trash",
                  svg: DELETE_TAB_SVG,
                  onPress: () => void active().removeSelected(),
                },
              ]}
            />
          </If>
          <If when={!isMobile()}>
            <Toolbar
              testID={`${active().prefix}-batch-bar`}
              accessibilityLabel={`${active().itemLabel}批量操作`}
              class="absolute bottom-0 left-0 right-0 z-20 flex-row items-center gap-2 border-t border-border bg-background"
              style={{
                paddingTop: 8,
                paddingBottom: 8,
                paddingLeft: 16,
                paddingRight: 16,
              }}
            >
              <Text class="flex-1 text-xs text-muted-foreground">
                {`已选 ${active().selectedCount()}`}
              </Text>
              <TextButton
                testID={`${active().prefix}-batch-group`}
                label="分组"
                color={token("foreground")}
                onPress={() =>
                  active().openAssignGroup(
                    active().selectedItems().map((source) => source.id),
                  )
                }
              />
              <TextButton
                testID={`${active().prefix}-batch-enable`}
                label="启用"
                color={token("foreground")}
                onPress={() => void active().setSelectedEnabled(true)}
              />
              <TextButton
                testID={`${active().prefix}-batch-disable`}
                label="禁用"
                color={token("foreground")}
                onPress={() => void active().setSelectedEnabled(false)}
              />
              <TextButton
                testID={`${active().prefix}-batch-delete`}
                label="删除"
                color={token("destructive")}
                onPress={() => void active().removeSelected()}
              />
            </Toolbar>
          </If>
        </If>
        <SourceSessionDialog
          open={editOpen}
          source={editSource}
          onOpenChange={(open) => editOpen.set(open)}
          onSaved={(list) => sources.set(list)}
        />
        <SourceImportDialog
          open={importOpen}
          onOpenChange={(open) => importOpen.set(open)}
          onImported={() => void reloadAll()}
        />
        <ReplaceRuleSheet
          open={ruleSheetOpen}
          rule={editingRule}
          onOpenChange={(open) => ruleSheetOpen.set(open)}
          onSave={(rule) => void saveRule(rule)}
        />
      </View>
    </Page>
  );
}
