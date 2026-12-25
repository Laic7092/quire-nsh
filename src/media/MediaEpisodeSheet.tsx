import { List, safeArea, Text, token, View, type Accessor } from "nsh";
import type { EngineChapter } from "../legado/types";
import { EmptyState } from "../ui/EmptyState";
import { Sheet } from "../ui/Sheet";

export function MediaEpisodeSheet(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chapters: EngineChapter[];
  current: Accessor<number>;
  onSelect: (index: number) => void;
}) {
  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="播放列表"
      closeLabel="关闭播放列表"
      closeTestID="media-episodes-close"
      height="tall"
      testID="media-episodes-sheet"
      onClose={() => props.onOpenChange(false)}
    >
      <List
        class="flex-1"
        testID="media-episodes-list"
        each={props.chapters}
        keyExtractor={(chapter, index) => `${chapter.url}:${index}`}
        contentStyle={{ paddingBottom: 24 + safeArea().bottom }}
        separator={<View class="mx-4 h-px bg-border" />}
        empty={
          <EmptyState
            testID="media-episodes-empty"
            style={{ paddingVertical: 40 }}
            note="没有可播放的章节"
          />
        }
      >
        {(chapter, index) => {
          const active = () => index() === props.current();
          return (
            <View
              testID={`media-sheet-episode-${index()}`}
              role="button"
              accessibilityLabel={`播放 ${chapter().title || "未命名章节"}`}
              accessibilityState={{ selected: active() }}
              onPress={() => props.onSelect(index())}
              class="flex-row items-center gap-3 px-4 py-3 active:bg-muted"
              style={{ backgroundColor: active() ? token("muted") : "transparent" }}
            >
              <Text
                class="w-7 text-xs"
                style={{ color: active() ? token("primary") : token("muted-foreground") }}
              >
                {index() + 1}
              </Text>
              <Text
                class="flex-1 text-sm"
                style={{
                  color: active() ? token("primary") : token("foreground"),
                  numberOfLines: 1,
                }}
              >
                {chapter().title || "未命名章节"}
              </Text>
              <If when={active()}>
                <Text class="text-xs" style={{ color: token("primary") }}>
                  正在播放
                </Text>
              </If>
            </View>
          );
        }}
      </List>
    </Sheet>
  );
}
