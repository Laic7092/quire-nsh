import {
  effect,
  Image,
  List,
  safeArea,
  signal,
  Text,
  token,
  View,
  type HeaderItem,
} from "nsh";
import bookmarkIcon from "../icons/bookmark.svg";
import { fetchSourceDetail } from "../legado/search";
import type {
  EngineBook,
  EngineChapter,
  SourceDetail,
  SourceSearchHit,
} from "../legado/types";
import {
  buildMediaEntry,
  findMediaEntry,
  mediaEntryId,
  mediaRevision,
  removeMediaEntry,
  saveMediaEntry,
  type MediaEntry,
} from "./store";
import { COVER_SHADOW, messageOf } from "../theme";
import { htmlSummary } from "../text";
import { BookCover } from "../ui/BookCover";
import { EmptyState } from "../ui/EmptyState";
import { LoadingBar } from "../ui/Loading";
import { IconButton } from "../ui/IconButton";
import { Page } from "../ui/Page";
import { TextButton } from "../ui/TextButton";
import { showToast } from "../ui/toast";
import { formatMediaTime } from "./format";

export interface MediaPlayRequest {
  sourceType: number;
  book: EngineBook;
  chapters: EngineChapter[];
  index: number;
}

export function MediaDetailPage(props: {
  hit: SourceSearchHit;
  onBack: () => void;
  onPlay: (input: MediaPlayRequest) => void;
  backLabel?: string;
}) {
  const detail = signal<SourceDetail | null>(null);
  const entry = signal<MediaEntry | null>(null);
  const busy = signal(true);
  const error = signal("");
  const failedCover = signal<string | null>(null);

  const entryId = () => mediaEntryId(props.hit.sourceId, props.hit.bookUrl);

  effect(() => {
    let active = true;
    busy.set(true);
    error.set("");
    void fetchSourceDetail(props.hit.sourceId, props.hit)
      .then((result) => {
        if (active) detail.set(result);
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

  effect(() => {
    let active = true;
    void mediaRevision();
    void findMediaEntry(entryId()).then((result) => {
      if (active) entry.set(result);
    });
    return () => {
      active = false;
    };
  });

  const saved = () => entry() !== null;
  const progress = () => entry()?.progress;

  const coverSrc = () => {
    const url = detail()?.book.coverUrl || props.hit.coverUrl || "";
    return url && failedCover() !== url ? url : "";
  };

  const sourceType = () => {
    const type = detail()?.sourceType;
    return typeof type === "number" && type !== 0
      ? type
      : props.hit.sourceType ?? 4;
  };

  async function persistEntry(): Promise<MediaEntry | null> {
    const info = detail();
    if (!info) return null;
    const existing = entry() ?? (await findMediaEntry(entryId()));
    const next = buildMediaEntry({
      sourceId: props.hit.sourceId,
      sourceName: props.hit.sourceName,
      sourceType: sourceType(),
      book: {
        ...info.book,
        name: info.book.name || props.hit.name,
        bookUrl: info.book.bookUrl || props.hit.bookUrl,
      },
      chapters: info.chapters,
      ...(existing ? { existing } : {}),
    });
    await saveMediaEntry(next);
    entry.set(next);
    return next;
  }

  async function toggleSaved() {
    if (saved()) {
      await removeMediaEntry(entryId());
      entry.set(null);
      showToast("已取消收藏", { testID: "media-detail-note" });
      return;
    }
    await persistEntry();
    showToast("已收藏到媒体，可在媒体页查看", { testID: "media-detail-note" });
  }

  async function play(index: number) {
    const info = detail();
    const chapter = info?.chapters[index];
    if (!info || !chapter) return;
    await persistEntry();
    props.onPlay({
      sourceType: sourceType(),
      book: {
        ...info.book,
        name: info.book.name || props.hit.name,
        bookUrl: info.book.bookUrl || props.hit.bookUrl,
      },
      chapters: info.chapters,
      index,
    });
  }

  const resumeIndex = () => {
    const current = progress();
    const count = detail()?.chapters.length ?? 0;
    if (current && current.chapter >= 0 && current.chapter < count) {
      return current.chapter;
    }
    return 0;
  };

  const progressSummary = () => {
    const current = progress();
    if (!current) return "";
    const chapter = detail()?.chapters[current.chapter];
    return `上次播放到 第 ${current.chapter + 1} 集${chapter?.title ? `「${chapter.title}」` : ""} · ${formatMediaTime(current.seconds)}`;
  };

  const introText = () =>
    htmlSummary(detail()?.book.intro || props.hit.intro || "") || "没有简介";

  const metaLine = () =>
    [props.hit.sourceName, sourceType() === 1 ? "音频" : "视频"]
      .filter(Boolean)
      .join(" · ");

  const iosHeaderItems = (): HeaderItem[] => [
    {
      key: "media-detail-favorite",
      symbol: saved() ? "bookmark.fill" : "bookmark",
      label: saved() ? "取消收藏" : "收藏",
      disabled: detail() === null,
      onPress: () => void toggleSaved(),
    },
  ];

  const headerActions = (
    <IconButton
      testID="media-detail-favorite"
      icon={bookmarkIcon}
      label={saved() ? "取消收藏" : "收藏"}
      color={saved() ? token("muted-foreground") : token("primary")}
      disabled={detail() === null}
      onPress={() => void toggleSaved()}
    />
  );

  return (
    <Page
      title={detail()?.book.name || props.hit.name || "媒体详情"}
      largeTitle={false}
      testID="media-detail-page"
      desktopBack={{
        label: props.backLabel ?? "返回媒体",
        testID: "media-detail-back",
        onPress: props.onBack,
      }}
      iosHeaderItems={iosHeaderItems()}
      actions={headerActions}
      style={{ flex: 1 }}
    >
      <View class="flex-1 bg-background" testID="media-detail">
        <View class="gap-3 px-4 pb-3 pt-4">
          <If when={busy() && detail() === null}>
            <View class="items-center gap-3 py-8">
              <LoadingBar label="正在读取媒体详情" width={160} />
              <Text class="text-sm text-muted-foreground">
                正在读取媒体详情…
              </Text>
            </View>
          </If>
          <If when={error().length > 0}>
            <Text testID="media-detail-error" class="text-sm text-destructive">
              {error()}
            </Text>
          </If>
          <If when={detail() !== null}>
            <View class="gap-3">
              <View class="flex-row gap-3 rounded-xl border border-border bg-card p-3">
                <If
                  when={coverSrc()}
                  else={
                    <BookCover
                      title={detail()?.book.name || props.hit.name || "媒体"}
                      width={64}
                      height={90}
                      titleSize={10}
                      pad={6}
                    />
                  }
                >
                  {(src) => (
                    <View
                      class="overflow-hidden"
                      style={{
                        width: 64,
                        height: 90,
                        borderRadius: 7,
                        backgroundColor: "transparent",
                        boxShadow: COVER_SHADOW,
                      }}
                    >
                      <Image
                        src={src()}
                        fadeDuration={0}
                        onError={() => failedCover.set(src())}
                        style={{
                          width: 64,
                          height: 90,
                          backgroundColor: "transparent",
                          objectFit: "cover",
                        }}
                      />
                    </View>
                  )}
                </If>
                <View class="flex-1 justify-center gap-1.5">
                  <Text class="text-sm font-medium text-foreground">
                    {detail()?.book.author || props.hit.author || "佚名"}
                  </Text>
                  <Text
                    class="text-xs text-muted-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    {metaLine()}
                  </Text>
                  <Text
                    class="text-xs text-muted-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    共 {detail()?.chapters.length ?? 0} 集
                  </Text>
                </View>
              </View>
              <Text class="px-1 text-sm leading-6 text-muted-foreground">
                {introText()}
              </Text>
              <View class="flex-row items-center gap-3">
                <TextButton
                  testID="media-detail-play"
                  label={
                    progress()
                      ? `继续播放 · 第 ${resumeIndex() + 1} 集`
                      : "开始播放"
                  }
                  color={token("primary-foreground")}
                  primary
                  large
                  disabled={
                    detail() === null ||
                    (detail()?.chapters.length ?? 0) === 0
                  }
                  onPress={() => void play(resumeIndex())}
                />
                <If when={!!progress()}>
                  <Text
                    testID="media-detail-progress"
                    class="flex-1 text-xs text-muted-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    {progressSummary()}
                  </Text>
                </If>
              </View>
            </View>
          </If>
        </View>

        <If when={detail() !== null}>
          <List
            class="flex-1"
            testID="media-episode-list"
            each={detail()?.chapters ?? []}
            keyExtractor={(chapter, index) => `${chapter.url}:${index}`}
            contentStyle={{ paddingBottom: 32 + safeArea().bottom }}
            scrollbarInset={{ bottom: safeArea().bottom }}
            separator={<View class="mx-4 h-px bg-border" />}
            empty={
              <EmptyState
                testID="media-no-episodes"
                style={{ paddingVertical: 40 }}
                note="没有解析到可播放的章节"
              />
            }
          >
            {(chapter, index) => {
              const active = () => progress()?.chapter === index();
              return (
                <View
                  testID={`media-episode-${index()}`}
                  role="button"
                  accessibilityLabel={`播放 ${chapter().title || "未命名章节"}`}
                  accessibilityState={{ selected: active() }}
                  onPress={() => void play(index())}
                  class="flex-row items-center gap-2 px-4 py-2.5 active:bg-muted"
                  style={{
                    backgroundColor: active() ? token("muted") : "transparent",
                  }}
                >
                  <Text
                    class="w-8 text-xs"
                    style={{
                      color: active()
                        ? token("primary")
                        : token("muted-foreground"),
                    }}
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
                  <Text
                    testID={`media-episode-state-${index()}`}
                    class="text-xs"
                    style={{
                      color: active()
                        ? token("primary")
                        : token("muted-foreground"),
                    }}
                  >
                    {active()
                      ? `上次 ${formatMediaTime(progress()?.seconds ?? 0)}`
                      : "播放"}
                  </Text>
                </View>
              );
            }}
          </List>
        </If>
      </View>
    </Page>
  );
}
