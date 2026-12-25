import {
  cleanup,
  effect,
  Scroll,
  signal,
  Text,
  Video,
  View,
} from "nsh";
import arrowBackIcon from "../icons/arrow-back.svg";
import arrowForwardIcon from "../icons/arrow-forward.svg";
import { fetchOnlineMedia, mediaUrlsOf } from "../legado/search";
import type { EngineBook, EngineChapter } from "../legado/types";
import { htmlToText } from "../text";
import { messageOf, PALETTES } from "../theme";
import { IconButton } from "../ui/IconButton";
import { LoadingBar } from "../ui/Loading";
import { touchHitSlop } from "../ui/tokens";
import { Page } from "../ui/Page";
import { glassSurface } from "../ui/surface";
import { mediaEntryId, saveMediaProgress } from "./store";

export function MediaPlayerPage(props: {
  sourceId: string;
  sourceName: string;
  sourceType: number;
  book: EngineBook;
  chapters: EngineChapter[];
  index: number;
  onBack: () => void;
  backLabel?: string;
}) {
  const current = signal(props.index);
  const busy = signal(true);
  const error = signal("");
  const urls = signal<string[]>([]);
  const subContent = signal("");
  const urlIndex = signal(0);
  const attempt = signal(0);
  const progress = { chapter: props.index, seconds: 0, duration: 0, savedAt: 0 };
  const entryId = mediaEntryId(props.sourceId, props.book.bookUrl);

  function persist(force = false) {
    if (progress.chapter < 0) return;
    if (!force && progress.seconds <= 0) return;
    const now = Date.now();
    if (!force && now - progress.savedAt < 3000) return;
    progress.savedAt = now;
    void saveMediaProgress(entryId, progress.chapter, progress.seconds, progress.duration);
  }

  cleanup(() => persist(true));

  effect(() => {
    let active = true;
    const idx = current();
    void attempt();
    const chapter = props.chapters[idx];
    busy.set(true);
    error.set("");
    urls.set([]);
    subContent.set("");
    urlIndex.set(0);
    progress.chapter = idx;
    progress.seconds = 0;
    progress.duration = 0;
    if (!chapter) {
      busy.set(false);
      error.set("没有可播放的章节");
      return;
    }
    void fetchOnlineMedia(
      {
        sourceId: props.sourceId,
        bookUrl: props.book.bookUrl,
        ...(props.book.tocUrl ? { tocUrl: props.book.tocUrl } : {}),
        ...(props.book.coverUrl ? { coverUrl: props.book.coverUrl } : {}),
        ...(props.book.intro ? { intro: props.book.intro } : {}),
      },
      props.book.name,
      props.book.author,
      idx,
      chapter.title,
      chapter.url,
    )
      .then((content) => {
        if (!active) return;
        const list = mediaUrlsOf(content);
        if (list.length === 0) throw new Error("没有解析到可播放的媒体地址");
        subContent.set(htmlToText(content.subContent ?? ""));
        urls.set(list);
      })
      .catch((reason) => {
        if (active) error.set(messageOf(reason));
      })
      .finally(() => {
        if (active) busy.set(false);
      });
    return () => {
      active = false;
    };
  });

  const chapterTitle = () => {
    const chapter = props.chapters[current()];
    return chapter?.title || props.book.name || "播放器";
  };

  function move(delta: number) {
    const next = current() + delta;
    if (next < 0 || next >= props.chapters.length) return;
    persist(true);
    current.set(next);
  }

  function back() {
    persist(true);
    props.onBack();
  }

  function retry() {
    error.set("");
    attempt.set(attempt() + 1);
  }

  const playing = () => !busy() && error().length === 0 && urls().length > 0;

  return (
    <Page
      title={chapterTitle()}
      largeTitle={false}
      headerVisible={false}
      desktopHeader={false}
      statusBar={{ foreground: "light" }}
      testID="media-player-page"
      onBackPress={back}
      style={{
        flex: 1,
        backgroundColor: "#000000",
        paddingLeft: 0,
        paddingRight: 0,
        paddingBottom: 0,
      }}
    >
      <View
        class="flex-1"
        style={{
          backgroundColor: "#000000",
          paddingLeft: "env(safe-area-inset-left)",
          paddingRight: "env(safe-area-inset-right)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <View
          class="flex-row items-center gap-3"
          style={{
            paddingTop: "calc(env(safe-area-inset-top) + 8px)",
            paddingHorizontal: 12,
            paddingBottom: 8,
          }}
        >
          <IconButton
            testID="media-player-back"
            icon={arrowBackIcon}
            label={props.backLabel ?? "返回"}
            color="#ffffff"
            surface={glassSurface(true, PALETTES.dark)}
            onPress={back}
          />
          <View class="flex-1 items-center gap-0.5">
            <Text
              class="text-sm font-medium"
              style={{ color: "#ffffff", numberOfLines: 1 }}
            >
              {chapterTitle()}
            </Text>
            <Text
              class="text-xs"
              style={{ color: "#9b9ba1", numberOfLines: 1 }}
            >
              {props.sourceName || props.book.name}
            </Text>
          </View>
          <View style={{ width: 44, height: 44 }} />
        </View>

        <If when={busy()}>
          <View class="flex-1 items-center justify-center gap-3 px-6">
            <LoadingBar label="正在解析播放地址" width={160} />
            <Text class="text-sm" style={{ color: "#bdbdbd" }}>
              正在解析播放地址…
            </Text>
          </View>
        </If>

        <If when={error().length > 0}>
          <View class="flex-1 items-center justify-center gap-3 px-6">
            <Text class="text-base font-medium" style={{ color: "#ffffff" }}>
              播放失败
            </Text>
            <Text
              testID="media-player-error"
              class="text-center text-sm"
              style={{ color: "#bdbdbd" }}
            >
              {error()}
            </Text>
            <View
              testID="media-player-retry"
              role="button"
              accessibilityLabel="重试"
              onPress={retry}
              class="mt-1 rounded-full px-4 py-2 active:opacity-75"
              style={{ backgroundColor: "#ffffff" }}
            >
              <Text class="text-sm font-medium" style={{ color: "#000000" }}>
                重试
              </Text>
            </View>
          </View>
        </If>

        <If when={playing()}>
          <View class="flex-1">
            <Video
              testID="media-video"
              src={urls()[Math.min(urlIndex(), urls().length - 1)] ?? ""}
              controls
              style={{ width: "100%", height: "100%", flex: 1 }}
              onLoad={(event) => {
                progress.duration = event.duration;
              }}
              onProgress={(event) => {
                progress.seconds = event.currentTime;
                progress.duration = event.duration;
                persist();
              }}
              onEnd={() => persist(true)}
              onError={(event) => error.set(event.message || "媒体加载失败")}
            />
          </View>

          <If when={urls().length > 1}>
            <View
              class="flex-row flex-wrap items-center gap-2"
              style={{
                paddingHorizontal: 16,
                paddingVertical: 10,
                borderTopWidth: 1,
                borderColor: "rgba(255, 255, 255, 0.08)",
              }}
            >
              <Text class="text-xs" style={{ color: "#8e8e93" }}>
                线路
              </Text>
              <Each of={urls()} key={(url, index) => `${index}:${url}`}>
                {(_, index) => (
                  <View
                    testID={`media-url-${index()}`}
                    role="button"
                    accessibilityLabel={`线路 ${index() + 1}`}
                    accessibilityState={{ selected: index() === urlIndex() }}
                    onPress={() => urlIndex.set(index())}
                    hitSlop={touchHitSlop(32)}
                    class="rounded-full px-3 py-1.5 active:opacity-75 hover:opacity-85"
                    style={{
                      backgroundColor:
                        index() === urlIndex() ? "#ffffff" : "rgba(255, 255, 255, 0.12)",
                    }}
                  >
                    <Text
                      class="text-xs font-medium"
                      style={{ color: index() === urlIndex() ? "#000000" : "#ffffff" }}
                    >
                      {index() === urlIndex() ? `✓ 线路 ${index() + 1}` : `线路 ${index() + 1}`}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If when={props.chapters.length > 1}>
            <View
              class="flex-row items-center gap-3"
              style={{
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderTopWidth: 1,
                borderColor: "rgba(255, 255, 255, 0.08)",
              }}
            >
              <IconButton
                testID="media-prev"
                icon={arrowBackIcon}
                label="上一集"
                color="#ffffff"
                disabled={current() <= 0}
                surface={glassSurface(true, PALETTES.dark)}
                onPress={() => move(-1)}
              />
              <View class="flex-1 items-center gap-0.5">
                <Text
                  class="text-sm font-medium"
                  style={{ color: "#ffffff", numberOfLines: 1 }}
                >
                  {chapterTitle()}
                </Text>
                <Text
                  testID="media-episode-label"
                  class="text-xs"
                  style={{ color: "#8e8e93" }}
                >
                  {current() + 1} / {props.chapters.length}
                </Text>
              </View>
              <IconButton
                testID="media-next"
                icon={arrowForwardIcon}
                label="下一集"
                color="#ffffff"
                disabled={current() >= props.chapters.length - 1}
                surface={glassSurface(true, PALETTES.dark)}
                onPress={() => move(1)}
              />
            </View>
          </If>
        </If>

        <If when={subContent().length > 0}>
          <View
            testID="media-subcontent"
            style={{
              maxHeight: 168,
              borderTopWidth: 1,
              borderColor: "rgba(255, 255, 255, 0.08)",
            }}
          >
            <Text
              class="px-4 pb-1 pt-3 text-xs"
              style={{ color: "#8e8e93" }}
            >
              {props.sourceType === 1 ? "歌词" : "弹幕"}
            </Text>
            <Scroll style={{ maxHeight: 128 }} contentStyle={{ paddingHorizontal: 16, paddingBottom: 12 }}>
              <Text
                testID="media-subcontent-text"
                class="text-xs leading-5"
                style={{ color: "#d1d1d6" }}
              >
                {subContent()}
              </Text>
            </Scroll>
          </View>
        </If>

        <If
          when={
            !busy() &&
            error().length === 0 &&
            urls().length === 0 &&
            props.chapters.length > 0
          }
        >
          <View class="flex-1 items-center justify-center px-6">
            <Text class="text-sm" style={{ color: "#bdbdbd" }}>
              没有可播放的地址
            </Text>
          </View>
        </If>
      </View>
    </Page>
  );
}
