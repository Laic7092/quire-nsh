import { effect, List, safeAreaInsets, signal, Text, View } from "nsh";
import { BookCover } from "../ui/BookCover";
import { EmptyState } from "../ui/EmptyState";
import { Page } from "../ui/Page";
import { TextButton } from "../ui/TextButton";
import { token } from "nsh";
import {
  loadMedia,
  mediaRevision,
  type MediaEntry,
} from "./store";

function progressText(entry: MediaEntry): string {
  const progress = entry.progress;
  if (!progress) return entry.sourceType === 1 ? "音频" : "视频";
  const seconds = Math.max(0, Math.floor(progress.seconds));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const clock = `${minutes}:${String(rest).padStart(2, "0")}`;
  return `第 ${progress.chapter + 1} 集 · ${clock}`;
}

export function MediaPage(props: {
  onOpen: (entry: MediaEntry) => void;
  onOpenDiscover: () => void;
}) {
  const insets = safeAreaInsets();
  const entries = signal<MediaEntry[]>([]);
  const loaded = signal(false);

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

  return (
    <Page
      title="媒体"
      largeTitle={false}
      animation="none"
      testID="media-nav"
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
          <List
            class="flex-1"
            testID="media-list"
            each={entries()}
            keyExtractor={(entry) => entry.id}
            contentStyle={{ paddingBottom: insets().bottom + 32 }}
            separator={<View class="mx-4 h-px bg-border" />}
          >
            {(entry) => (
              <View
                testID={`media-item-${entry().id}`}
                role="button"
                accessibilityLabel={`打开媒体 ${entry().title}`}
                onPress={() => props.onOpen(entry())}
                class="flex-row items-center gap-3 px-4 py-2.5 active:bg-muted"
              >
                <BookCover
                  title={entry().title}
                  src={entry().coverUrl}
                  width={44}
                  height={60}
                  titleSize={8}
                  pad={4}
                  radius={6}
                />
                <View class="flex-1 gap-1">
                  <Text class="text-base font-medium text-foreground" style={{ numberOfLines: 1 }}>
                    {entry().title}
                  </Text>
                  <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {entry().author || "佚名"} · {entry().sourceName}
                  </Text>
                  <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {progressText(entry())}
                  </Text>
                </View>
              </View>
            )}
          </List>
        </If>
      </View>
    </Page>
  );
}
