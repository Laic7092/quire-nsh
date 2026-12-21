import { List, signal, Text, View, type Accessor } from "nsh";
import { Switch, Tab, Tabs } from "nsh/base";
import closeIcon from "../icons/close.svg";
import editIcon from "../icons/edit.svg";
import {
  removeRssSource,
  removeSource,
  setRssSourceEnabled,
  setSourceEnabled,
  sourceNeedsSession,
} from "../legado/sources";
import type { BookSourceEntry, RssSourceEntry, SourceEntry } from "../legado/types";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { SourceSessionDialog } from "./SourceSessionDialog";

function SourceRows(props: {
  sources: Accessor<SourceEntry[]>;
  rowTestID: string;
  toggleTestID: string;
  deleteTestID: string;
  itemLabel: string;
  editTestID?: string;
  empty: string;
  canEdit?: (source: SourceEntry) => boolean;
  onEdit?: (source: SourceEntry) => void;
  onToggle: (source: SourceEntry, enabled: boolean) => void;
  onRemove: (source: SourceEntry) => void;
}) {
  return (
    <If
      when={props.sources().length > 0}
      else={<Text class="p-4 text-sm text-muted-foreground">{props.empty}</Text>}
    >
      <List
        keyboardDismissMode="interactive"
        class="flex-1"
        each={props.sources()}
        keyExtractor={(source) => source.id}
        separator={<View class="ml-3 h-px bg-border" />}
      >
        {(source, index) => (
          <View
            testID={`${props.rowTestID}-${index()}`}
            class="flex-row items-center gap-1 px-2 py-2"
          >
            <View class="flex-1">
              <Text class="text-base text-foreground" style={{ numberOfLines: 1 }}>
                {source().name}
              </Text>
              <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                {source().group || source().url}
              </Text>
            </View>
            <If when={props.canEdit?.(source())}>
              <IconButton
                testID={`${props.editTestID ?? "source-edit"}-${index()}`}
                icon={editIcon}
                label={`编辑 ${source().name}`}
                tone="muted"
                surface={{ backgroundColor: "transparent" }}
                onPress={() => props.onEdit?.(source())}
              />
            </If>
            <Switch
              testID={`${props.toggleTestID}-${index()}`}
              checked={source().enabled}
              onChange={(event: { checked: boolean }) =>
                props.onToggle(source(), event.checked)
              }
            />
            <IconButton
              testID={`${props.deleteTestID}-${index()}`}
              icon={closeIcon}
              label={`删除${props.itemLabel} ${source().name}`}
              tone="muted"
              surface={{ backgroundColor: "transparent" }}
              onPress={() => props.onRemove(source())}
            />
          </View>
        )}
      </List>
    </If>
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

  async function toggle(source: BookSourceEntry, on: boolean) {
    props.onSourcesChange(await setSourceEnabled(source.id, on));
  }

  async function remove(source: BookSourceEntry) {
    props.onSourcesChange(await removeSource(source.id));
  }

  async function toggleRss(source: RssSourceEntry, on: boolean) {
    props.onRssSourcesChange(await setRssSourceEnabled(source.id, on));
  }

  async function removeRss(source: RssSourceEntry) {
    props.onRssSourcesChange(await removeRssSource(source.id));
  }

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
              <SourceRows
                sources={props.sources}
                rowTestID="source-row"
                toggleTestID="source-toggle"
                deleteTestID="source-delete"
                itemLabel="书源"
                editTestID="source-edit"
                empty="还没有书源"
                canEdit={sourceNeedsSession}
                onEdit={(source) => {
                  editSource.set(source as BookSourceEntry);
                  editOpen.set(true);
                }}
                onToggle={(source, enabled) => void toggle(source as BookSourceEntry, enabled)}
                onRemove={(source) => void remove(source as BookSourceEntry)}
              />
            </If>
            <If when={tab() === "rss"}>
              <SourceRows
                sources={props.rssSources}
                rowTestID="rss-source-row"
                toggleTestID="rss-source-toggle"
                deleteTestID="rss-source-delete"
                itemLabel="订阅源"
                empty="还没有订阅源"
                onToggle={(source, enabled) => void toggleRss(source as RssSourceEntry, enabled)}
                onRemove={(source) => void removeRss(source as RssSourceEntry)}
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
