import { List, Text, View, type Accessor } from "nsh";
import { Switch } from "nsh/base";
import closeIcon from "../icons/close.svg";
import globeIcon from "../icons/globe.svg";
import { removeSource, setSourceEnabled } from "../legado/sources";
import type { BookSourceEntry } from "../legado/types";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";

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
              <IconButton
                testID={`source-web-${index()}`}
                icon={globeIcon}
                label={`在网页中打开 ${source().name}`}
                tone="muted"
                onPress={() => props.onOpenWeb(source())}
              />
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
                onPress={() => void remove(source())}
              />
            </View>
          )}
        </List>
      </View>
    </Sheet>
  );
}
