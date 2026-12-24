import {
  cleanup,
  effect,
  signal,
  Text,
  token,
  Video,
  View,
} from "nsh";
import { fetchOnlineMedia, mediaUrlsOf } from "../legado/search";
import type { EngineBook, EngineChapter } from "../legado/types";
import { messageOf } from "../theme";
import { LoadingBar } from "../ui/Loading";
import { Page } from "../ui/Page";
import { TextButton } from "../ui/TextButton";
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
  const urlIndex = signal(0);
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
    const chapter = props.chapters[idx];
    busy.set(true);
    error.set("");
    urls.set([]);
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

  return (
    <Page
      title={chapterTitle()}
      largeTitle={false}
      testID="media-player-page"
      desktopBack={{ label: props.backLabel ?? "返回媒体详情", testID: "media-player-back", onPress: back }}
      onBackPress={back}
      style={{ flex: 1, paddingLeft: 0, paddingRight: 0, paddingBottom: 0 }}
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
        <If when={busy()}>
          <View class="flex-1 items-center justify-center gap-3">
            <LoadingBar label="正在解析播放地址" width={160} />
            <Text class="text-sm" style={{ color: "#ffffff" }}>
              正在解析播放地址…
            </Text>
          </View>
        </If>
        <If when={error().length > 0}>
          <View class="flex-1 items-center justify-center px-6">
            <Text testID="media-player-error" class="text-sm" style={{ color: "#ffffff" }}>
              {error()}
            </Text>
          </View>
        </If>
        <If when={!busy() && error().length === 0 && urls().length > 0}>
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
              class="flex-row flex-wrap items-center gap-2 px-4 py-2"
              style={{ backgroundColor: "#101014" }}
            >
              <Each of={urls()} key={(url, index) => `${index}:${url}`}>
                {(_, index) => (
                  <TextButton
                    testID={`media-url-${index()}`}
                    label={`线路 ${index() + 1}`}
                    color={index() === urlIndex() ? token("primary") : "#ffffff"}
                    onPress={() => urlIndex.set(index())}
                  />
                )}
              </Each>
            </View>
          </If>
          <If when={props.chapters.length > 1}>
            <View
              class="flex-row items-center justify-between px-4 py-3"
              style={{ backgroundColor: "#101014", paddingBottom: 12 }}
            >
              <TextButton
                testID="media-prev"
                label="上一集"
                color="#ffffff"
                disabled={current() <= 0}
                onPress={() => move(-1)}
              />
              <Text testID="media-episode-label" class="text-xs" style={{ color: "#bdbdbd" }}>
                {current() + 1} / {props.chapters.length}
              </Text>
              <TextButton
                testID="media-next"
                label="下一集"
                color="#ffffff"
                disabled={current() >= props.chapters.length - 1}
                onPress={() => move(1)}
              />
            </View>
          </If>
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
            <Text class="text-sm" style={{ color: "#ffffff" }}>
              没有可播放的地址
            </Text>
          </View>
        </If>
        <View style={{ height: 1, backgroundColor: token("background") }} />
      </View>
    </Page>
  );
}
