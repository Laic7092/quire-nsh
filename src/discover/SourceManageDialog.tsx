import {
  computed,
  effect,
  Scroll,
  signal,
  Text,
  token,
  View,
  type Accessor,
} from "nsh";
import { Input, Tab, Tabs } from "nsh/base";
import closeIcon from "../icons/close.svg";
import editIcon from "../icons/edit.svg";
import { engineAvailable } from "../legado/engine";
import { checkSources, sourceCheckSummary } from "../legado/sourceCheck";
import {
  groupSources,
  loadRssSourceGroupNames,
  loadSourceGroupNames,
  removeRssSources,
  removeSources,
  saveRssSourceGroupNames,
  saveSourceGroupNames,
  setRssSourcesEnabled,
  setRssSourcesGroup,
  setSourcesEnabled,
  setSourcesGroup,
  sourceNeedsSession,
} from "../legado/sources";
import type { BookSourceEntry, RssSourceEntry, SourceEntry } from "../legado/types";
import { messageOf, SOFT_CONTROL_SURFACE } from "../theme";
import { CheckMark } from "../ui/CheckMark";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { SourceSessionDialog } from "./SourceSessionDialog";

function ChipButton(props: {
  label: string;
  testID?: string;
  color?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={4}
      class="items-center justify-center rounded-lg active:opacity-70 disabled:opacity-40"
      style={{
        height: 28,
        paddingHorizontal: 8,
        borderRadius: 8,
        backgroundColor: SOFT_CONTROL_SURFACE,
      }}
    >
      <Text
        class="text-xs font-medium"
        allowFontScaling={false}
        style={{ color: props.color ?? token("foreground") }}
      >
        {props.label}
      </Text>
    </View>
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
      detents={["medium", "large"]}
      defaultDetent="medium"
    >
      <View
        testID={`${props.prefix}-group-sheet`}
        class="gap-3 p-4"
      >
        <Input
          testID={`${props.prefix}-group-input`}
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
    </Sheet>
  );
}

function SourcePanel(props: {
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
  const note = signal("");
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
  const partlySelected = computed(() => selectedCount() > 0 && !allSelected());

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
    if (!engineAvailable()) {
      note.set("当前平台暂不支持书源引擎");
      return;
    }
    testing.set(true);
    note.set(`正在测试 0/${targets.length}`);
    try {
      const results = await checkSources(props.kind, targets, (done, total) =>
        note.set(`正在测试 ${done}/${total}`),
      );
      const { activeIds, inactiveIds } = sourceCheckSummary(results);
      let list = props.sources();
      if (activeIds.length > 0) list = await props.setEnabled(activeIds, true);
      if (inactiveIds.length > 0) list = await props.setEnabled(inactiveIds, false);
      props.onChange(list);
      note.set(`测试完成：有效 ${activeIds.length} · 无效 ${inactiveIds.length}`);
    } catch (error) {
      note.set(messageOf(error));
    } finally {
      testing.set(false);
    }
  }

  return (
    <>
      <View class="flex-1 gap-2">
        <View class="flex-row items-center gap-2">
          <ChipButton
            testID={`${props.prefix}-select-toggle`}
            label={selecting() ? "完成" : "选择"}
            onPress={toggleSelecting}
          />
          <If when={selecting()}>
            <CheckMark
              testID={`${props.prefix}-select-all`}
              label="全选"
              checked={allSelected()}
              mixed={partlySelected()}
              onPress={toggleAllSelected}
            />
          </If>
          <ChipButton
            testID={`${props.prefix}-groups`}
            label="管理分组"
            onPress={() => groupsOpen.set(true)}
          />
          <View class="flex-1" />
          <ChipButton
            testID={`${props.prefix}-test-all`}
            label={testing() ? "测试中" : "测试全部"}
            disabled={testing() || props.sources().length === 0}
            onPress={() => void testSources(props.sources())}
          />
        </View>

        <If when={selecting() && selectedCount() > 0}>
          <View
            testID={`${props.prefix}-batch-bar`}
            class="flex-row flex-wrap items-center gap-2 rounded-xl border border-border p-2"
          >
            <Text class="flex-1 text-xs text-muted-foreground">
              {`已选 ${selectedCount()}`}
            </Text>
            <ChipButton
              testID={`${props.prefix}-batch-group`}
              label="分组"
              onPress={() =>
                openAssignGroup(selectedItems().map((source) => source.id))
              }
            />
            <ChipButton
              testID={`${props.prefix}-batch-enable`}
              label="启用"
              onPress={() => void setSelectedEnabled(true)}
            />
            <ChipButton
              testID={`${props.prefix}-batch-disable`}
              label="禁用"
              onPress={() => void setSelectedEnabled(false)}
            />
            <ChipButton
              testID={`${props.prefix}-batch-delete`}
              label="删除"
              color={token("destructive")}
              onPress={() => void removeSelected()}
            />
          </View>
        </If>

        <If when={note().length > 0}>
          <Text testID={`${props.prefix}-test-note`} class="text-xs text-muted-foreground">
            {note()}
          </Text>
        </If>

        <If
          when={props.sources().length > 0}
          else={<Text class="p-4 text-sm text-muted-foreground">{props.empty}</Text>}
        >
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View class="gap-3 pb-4">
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
                      <Text
                        class="flex-1 text-xs font-medium text-muted-foreground"
                        style={{ numberOfLines: 1 }}
                      >
                        {`${group().name} · ${group().items.length}`}
                      </Text>
                      <ChipButton
                        testID={`${props.prefix}-group-enable-${groupIndex()}`}
                        label="启用本组"
                        disabled={testing() || group().items.length === 0}
                        onPress={() =>
                          void setItemsEnabled(
                            group().items.map((entry) => entry.source),
                            true,
                          )
                        }
                      />
                      <ChipButton
                        testID={`${props.prefix}-group-disable-${groupIndex()}`}
                        label="禁用本组"
                        disabled={testing() || group().items.length === 0}
                        onPress={() =>
                          void setItemsEnabled(
                            group().items.map((entry) => entry.source),
                            false,
                          )
                        }
                      />
                      <ChipButton
                        testID={`${props.prefix}-group-test-${groupIndex()}`}
                        label={testing() ? "测试中" : "测试连接"}
                        disabled={testing() || group().items.length === 0}
                        onPress={() =>
                          void testSources(group().items.map((entry) => entry.source))
                        }
                      />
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
                              selecting() ? `选择 ${source().name}` : undefined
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
                                <CheckMark
                                  testID={`${props.toggleTestID}-${index()}`}
                                  label={
                                    source().enabled
                                      ? `禁用 ${source().name}`
                                      : `启用 ${source().name}`
                                  }
                                  checked={source().enabled}
                                  onPress={() =>
                                    void setItemsEnabled([source()], !source().enabled)
                                  }
                                />
                              }
                            >
                              <CheckMark
                                testID={`${props.prefix}-select-${index()}`}
                                checked={selected()}
                              />
                            </If>
                            <View class="flex-1 gap-0.5">
                              <Text
                                class="flex-1 text-base"
                                style={{
                                  numberOfLines: 1,
                                  color: source().enabled
                                    ? token("foreground")
                                    : token("muted-foreground"),
                                }}
                              >
                                {source().name}
                              </Text>
                              <If
                                when={!selecting()}
                                else={
                                  <Text
                                    class="text-xs text-muted-foreground"
                                    style={{ numberOfLines: 1 }}
                                  >
                                    {source().group.trim() || "未分组"}
                                  </Text>
                                }
                              >
                                <View
                                  testID={`${props.prefix}-group-set-${index()}`}
                                  role="button"
                                  accessibilityLabel={`设置 ${source().name} 的分组`}
                                  onPress={() => openAssignGroup([source().id])}
                                  class="self-start active:opacity-70"
                                >
                                  <Text
                                    class="text-xs text-muted-foreground"
                                    style={{ numberOfLines: 1 }}
                                  >
                                    {source().group.trim() || "未分组"}
                                  </Text>
                                </View>
                              </If>
                            </View>
                            <If when={!selecting()}>
                              <If when={props.canEdit?.(source())}>
                                <IconButton
                                  testID={`${props.editTestID ?? `${props.prefix}-edit`}-${index()}`}
                                  icon={editIcon}
                                  label={`编辑 ${source().name}`}
                                  tone="muted"
                                  surface={{ backgroundColor: "transparent" }}
                                  onPress={() => props.onEdit?.(source())}
                                />
                              </If>
                              <IconButton
                                testID={`${props.deleteTestID}-${index()}`}
                                icon={closeIcon}
                                label={`删除${props.itemLabel} ${source().name}`}
                                tone="muted"
                                surface={{ backgroundColor: "transparent" }}
                                onPress={() =>
                                  void props.removeMany([source().id]).then(props.onChange)
                                }
                              />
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
            <ChipButton
              testID={`${props.prefix}-new-group-add`}
              label="新建"
              disabled={newGroup().trim().length === 0}
              onPress={() => void createGroup(newGroup())}
            />
          </View>
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View class="gap-2 pb-4">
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
                          icon={closeIcon}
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
    </>
  );
}

export function SourceManageDialog(props: {
  open: Accessor<boolean>;
  sources: Accessor<BookSourceEntry[]>;
  rssSources: Accessor<RssSourceEntry[]>;
  onOpenChange: (open: boolean) => void;
  onSourcesChange: (sources: BookSourceEntry[]) => void;
  onRssSourcesChange: (sources: RssSourceEntry[]) => void;
}) {
  const tab = signal<"book" | "rss">("book");
  const editOpen = signal(false);
  const editSource = signal<BookSourceEntry | null>(null);

  return (
    <>
      <Sheet
        open={props.open()}
        onOpenChange={props.onOpenChange}
        title="管理书源"
        closeLabel="关闭"
        closeTestID="source-manage-close"
        onClose={() => props.onOpenChange(false)}
        height="tall"
      >
        <View testID="source-manage-sheet" class="flex-1 gap-2 p-4">
          <Tabs
            orientation="horizontal"
            class="flex-row rounded-xl border border-border bg-muted p-1"
            indicatorClass="inset-y-1 rounded-lg bg-card"
            accessibilityLabel="书源类型"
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
          </Tabs>

          <View class="flex-1">
            <If when={tab() === "book"}>
              <SourcePanel
                sources={props.sources}
                kind="book"
                prefix="source"
                itemLabel="书源"
                rowTestID="source-row"
                toggleTestID="source-toggle"
                deleteTestID="source-delete"
                editTestID="source-edit"
                empty="还没有书源"
                canEdit={sourceNeedsSession}
                onEdit={(source) => {
                  editSource.set(source as BookSourceEntry);
                  editOpen.set(true);
                }}
                onChange={(list) => props.onSourcesChange(list as BookSourceEntry[])}
                setEnabled={(ids, enabled) => setSourcesEnabled(ids, enabled)}
                removeMany={removeSources}
                setGroup={(ids, group) => setSourcesGroup(ids, group)}
                loadGroups={loadSourceGroupNames}
                saveGroups={saveSourceGroupNames}
              />
            </If>
            <If when={tab() === "rss"}>
              <SourcePanel
                sources={props.rssSources}
                kind="rss"
                prefix="rss-source"
                itemLabel="订阅源"
                rowTestID="rss-source-row"
                toggleTestID="rss-source-toggle"
                deleteTestID="rss-source-delete"
                empty="还没有订阅源"
                onChange={(list) => props.onRssSourcesChange(list as RssSourceEntry[])}
                setEnabled={(ids, enabled) => setRssSourcesEnabled(ids, enabled)}
                removeMany={removeRssSources}
                setGroup={(ids, group) => setRssSourcesGroup(ids, group)}
                loadGroups={loadRssSourceGroupNames}
                saveGroups={saveRssSourceGroupNames}
              />
            </If>
          </View>
        </View>
      </Sheet>
      <SourceSessionDialog
        open={editOpen}
        source={editSource}
        onOpenChange={(open) => editOpen.set(open)}
        onSaved={(list) => props.onSourcesChange(list)}
      />
    </>
  );
}
