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
import type { BookSourceEntry, RssSourceEntry } from "../legado/types";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { SourceSessionDialog } from "./SourceSessionDialog";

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
              <If
                when={props.sources().length > 0}
                else={
                  <Text class="p-4 text-sm text-muted-foreground">
                    还没有书源
                  </Text>
                }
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
                      testID={`source-row-${index()}`}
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
                      <If when={sourceNeedsSession(source())}>
                        <IconButton
                          testID={`source-edit-${index()}`}
                          icon={editIcon}
                          label={`编辑 ${source().name}`}
                          tone="muted"
                          surface={{ backgroundColor: "transparent" }}
                          onPress={() => {
                            editSource.set(source());
                            editOpen.set(true);
                          }}
                        />
                      </If>
                      <Switch
                        testID={`source-toggle-${index()}`}
                        checked={source().enabled}
                        onChange={(event: { checked: boolean }) => void toggle(source(), event.checked)}
                      />
                      <IconButton
                        testID={`source-delete-${index()}`}
                        icon={closeIcon}
                        label={`删除书源 ${source().name}`}
                        tone="muted"
                        surface={{ backgroundColor: "transparent" }}
                        onPress={() => void remove(source())}
                      />
                    </View>
                  )}
                </List>
              </If>
            </If>
            <If when={tab() === "rss"}>
              <If
                when={props.rssSources().length > 0}
                else={
                  <Text class="p-4 text-sm text-muted-foreground">
                    还没有订阅源
                  </Text>
                }
              >
                <List
                  keyboardDismissMode="interactive"
                  class="flex-1"
                  each={props.rssSources()}
                  keyExtractor={(source) => source.id}
                  separator={<View class="ml-3 h-px bg-border" />}
                >
                  {(source, index) => (
                    <View
                      testID={`rss-source-row-${index()}`}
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
                      <Switch
                        testID={`rss-source-toggle-${index()}`}
                        checked={source().enabled}
                        onChange={(event: { checked: boolean }) => void toggleRss(source(), event.checked)}
                      />
                      <IconButton
                        testID={`rss-source-delete-${index()}`}
                        icon={closeIcon}
                        label={`删除订阅源 ${source().name}`}
                        tone="muted"
                        surface={{ backgroundColor: "transparent" }}
                        onPress={() => void removeRss(source())}
                      />
                    </View>
                  )}
                </List>
              </If>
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
