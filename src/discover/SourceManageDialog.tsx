import { List, platform, Text, token, View, type Accessor } from "nsh";
import { Dialog, Switch } from "nsh/base";
import closeIcon from "../icons/close.svg";
import globeIcon from "../icons/globe.svg";
import { removeSource, setSourceEnabled } from "../legado/sources";
import type { BookSourceEntry } from "../legado/types";
import { ActionIcon } from "./ActionIcon";

export function SourceManageDialog(props: {
  open: Accessor<boolean>;
  sources: Accessor<BookSourceEntry[]>;
  onOpenChange: (open: boolean) => void;
  onSourcesChange: (sources: BookSourceEntry[]) => void;
  onOpenWeb: (source: BookSourceEntry) => void;
}) {
  async function toggle(source: BookSourceEntry, on: boolean) {
    props.onSourcesChange(await setSourceEnabled(source.id, on));
  }

  async function remove(source: BookSourceEntry) {
    props.onSourcesChange(await removeSource(source.id));
  }

  return (
    <Dialog
      open={props.open()}
      onOpenChange={(event) => props.onOpenChange(event.open)}
      animation="slide"
      presentation="pageSheet"
      grabber
      detents={["large"]}
      class="overflow-hidden rounded-2xl"
      style={
        platform.os === "ios"
          ? { flex: 1, backgroundColor: token("background") }
          : {
              width: "88%",
              maxWidth: 560,
              height: "70%",
              maxHeight: 640,
              marginHorizontal: "auto",
              marginVertical: "auto",
              backgroundColor: token("background"),
            }
      }
      backdropStyle={{ backgroundColor: "rgba(0,0,0,0.35)" }}
    >
      <View testID="source-manage-sheet" class="flex-1 gap-2 p-4">
        <View class="flex-row items-center justify-between">
          <Text class="text-base font-semibold text-foreground">管理书源</Text>
          <ActionIcon
            testID="source-manage-close"
            icon={closeIcon}
            label="关闭"
            muted
            onPress={() => props.onOpenChange(false)}
          />
        </View>
        <List
          class="flex-1"
          each={props.sources()}
          keyExtractor={(source) => source.id}
          empty={
            <Text class="p-4 text-sm text-muted-foreground">还没有书源</Text>
          }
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
              <ActionIcon
                testID={`source-web-${index()}`}
                icon={globeIcon}
                label={`在网页中打开 ${source().name}`}
                muted
                onPress={() => props.onOpenWeb(source())}
              />
              <Switch
                testID={`source-toggle-${index()}`}
                checked={source().enabled}
                onChange={(event) => void toggle(source(), event.checked)}
              />
              <ActionIcon
                testID={`source-delete-${index()}`}
                icon={closeIcon}
                label={`删除书源 ${source().name}`}
                muted
                onPress={() => void remove(source())}
              />
            </View>
          )}
        </List>
      </View>
    </Dialog>
  );
}
