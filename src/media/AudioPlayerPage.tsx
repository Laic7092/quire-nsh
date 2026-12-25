import {
  cleanup,
  effect,
  Scroll,
  signal,
  Text,
  token,
  untracked,
  View,
} from "nsh";
import { Slider } from "nsh/base";
import arrowBackIcon from "../icons/arrow-back.svg";
import pauseIcon from "../icons/pause.svg";
import playIcon from "../icons/play.svg";
import skipNextIcon from "../icons/skip-next.svg";
import skipPrevIcon from "../icons/skip-prev.svg";
import tocIcon from "../icons/toc.svg";
import type { EngineBook, EngineChapter } from "../legado/types";
import { BookCover } from "../ui/BookCover";
import { IconButton } from "../ui/IconButton";
import { LoadingBar } from "../ui/Loading";
import { Page } from "../ui/Page";
import { TextButton } from "../ui/TextButton";
import { touchHitSlop } from "../ui/tokens";
import { formatMediaTime } from "./format";
import { MediaEpisodeSheet } from "./MediaEpisodeSheet";
import {
  audioBuffering,
  audioBusy,
  audioChapter,
  audioDuration,
  audioError,
  audioPosition,
  audioRate,
  audioState,
  audioSubContent,
  audioUrlIndex,
  audioUrls,
  loadAudioChapter,
  openAudioSession,
  persistAudioProgress,
  retryAudio,
  seekAudio,
  selectAudioUrl,
  setAudioRate,
  toggleAudio,
} from "./playback";

const RATES = [0.75, 1, 1.25, 1.5, 2];

function rateLabel(value: number): string {
  return `${value}x`;
}

function cycleRate(): void {
  const current = audioRate();
  const index = RATES.indexOf(current);
  const next = RATES[(index < 0 ? 1 : index + 1) % RATES.length];
  setAudioRate(next);
}

export function AudioPlayerPage(props: {
  sourceId: string;
  sourceName: string;
  sourceType: number;
  book: EngineBook;
  chapters: EngineChapter[];
  index: number;
  onBack: () => void;
  backLabel?: string;
}) {
  const episodesOpen = signal(false);
  const seeking = signal<number | null>(null);

  cleanup(() => persistAudioProgress(true));

  effect(() => {
    untracked(() => {
      openAudioSession(
        {
          sourceId: props.sourceId,
          sourceName: props.sourceName,
          sourceType: props.sourceType,
          book: props.book,
          chapters: props.chapters,
        },
        props.index,
      );
    });
  });

  const chapter = () => props.chapters[audioChapter()];
  const chapterTitle = () =>
    chapter()?.title || props.book.name || "正在播放";
  const ready = () => audioUrls().length > 0 && audioError().length === 0;
  const playing = () =>
    audioState() === "playing" || audioState() === "loading";
  const displayPosition = () => seeking() ?? audioPosition();
  const duration = () => audioDuration();

  function back() {
    persistAudioProgress(true);
    props.onBack();
  }

  function toggle() {
    seeking.set(null);
    toggleAudio();
  }

  function seekBy(delta: number) {
    seeking.set(null);
    seekAudio(audioPosition() + delta);
  }

  function selectChapter(index: number) {
    if (index === audioChapter()) return;
    seeking.set(null);
    void loadAudioChapter(index);
  }

  function moveChapter(delta: number) {
    const next = audioChapter() + delta;
    if (next < 0 || next >= props.chapters.length) return;
    selectChapter(next);
  }

  return (
    <Page
      title={chapterTitle()}
      largeTitle={false}
      headerVisible={false}
      desktopHeader={false}
      testID="media-player-page"
      onBackPress={back}
      style={{ flex: 1 }}
    >
      <View class="flex-1 bg-background" testID="media-audio-player">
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
            onPress={back}
          />
          <View class="flex-1 items-center gap-0.5">
            <Text
              class="text-sm font-medium text-foreground"
              style={{ numberOfLines: 1 }}
            >
              正在播放
            </Text>
            <Text
              class="text-xs text-muted-foreground"
              style={{ numberOfLines: 1 }}
            >
              {props.sourceName || props.book.name}
            </Text>
          </View>
          <IconButton
            testID="media-episodes-open"
            icon={tocIcon}
            label="播放列表"
            onPress={() => episodesOpen.set(true)}
          />
        </View>

        <If when={audioBusy()}>
          <View class="flex-1 items-center justify-center gap-3 px-6">
            <LoadingBar label="正在解析播放地址" width={160} />
            <Text class="text-sm text-muted-foreground">
              正在解析播放地址…
            </Text>
          </View>
        </If>

        <If when={!audioBusy() && audioError().length > 0}>
          <View class="flex-1 items-center justify-center gap-3 px-6">
            <Text class="text-base font-medium text-foreground">播放失败</Text>
            <Text
              testID="media-player-error"
              class="text-center text-sm text-muted-foreground"
            >
              {audioError()}
            </Text>
            <TextButton
              testID="media-player-retry"
              label="重试"
              color={token("primary-foreground")}
              primary
              onPress={retryAudio}
            />
          </View>
        </If>

        <If when={!audioBusy() && audioError().length === 0 && ready()}>
          <Scroll
            class="flex-1"
            contentStyle={{ paddingBottom: 16 }}
            scrollbarInset={{ bottom: 8 }}
          >
            <View
              class="w-full self-center gap-4 px-5 pt-2"
              style={{ maxWidth: 520 }}
            >
              <View class="items-center">
                <BookCover
                  title={props.book.name || chapterTitle()}
                  src={props.book.coverUrl ?? undefined}
                  width={240}
                  height={240}
                  titleSize={22}
                  pad={20}
                  radius={16}
                />
              </View>

              <View class="items-center gap-1">
                <Text
                  testID="media-player-title"
                  class="text-center text-xl font-semibold text-foreground"
                  style={{ numberOfLines: 2 }}
                >
                  {chapterTitle()}
                </Text>
                <Text
                  class="text-center text-sm text-muted-foreground"
                  style={{ numberOfLines: 1 }}
                >
                  {props.book.name || "未命名媒体"} · {props.book.author || "佚名"}
                </Text>
                <Text
                  class="text-center text-xs text-muted-foreground"
                  style={{ numberOfLines: 1 }}
                >
                  {audioChapter() + 1} / {props.chapters.length}
                  {audioBuffering() ? " · 缓冲中…" : ""}
                </Text>
              </View>

              <View class="w-full gap-1">
                <Slider
                  testID="media-seek"
                  value={displayPosition()}
                  min={0}
                  max={duration() > 0 ? duration() : 1}
                  step={1}
                  disabled={duration() <= 0}
                  accessibilityLabel="播放进度"
                  class="w-full"
                  trackClass="h-7 justify-center"
                  indicatorClass="h-1.5 rounded-full bg-muted"
                  rangeClass="h-1.5 rounded-full bg-primary"
                  thumbClass="size-4 rounded-full bg-primary"
                  onChange={(event) => {
                    const value =
                      typeof event.value === "number" ? event.value : event.value[0];
                    seeking.set(value);
                  }}
                  onChangeEnd={(event) => {
                    const value =
                      typeof event.value === "number" ? event.value : event.value[0];
                    seeking.set(null);
                    seekAudio(value);
                  }}
                />
                <View class="flex-row items-center justify-between px-0.5">
                  <Text
                    testID="media-position"
                    class="text-xs text-muted-foreground"
                  >
                    {formatMediaTime(displayPosition())}
                  </Text>
                  <Text
                    testID="media-duration"
                    class="text-xs text-muted-foreground"
                  >
                    {duration() > 0 ? formatMediaTime(duration()) : "--:--"}
                  </Text>
                </View>
              </View>

              <View class="flex-row items-center justify-center gap-7">
                <IconButton
                  testID="media-prev"
                  icon={skipPrevIcon}
                  label="上一集"
                  size={44}
                  iconSize={24}
                  disabled={audioChapter() <= 0}
                  onPress={() => moveChapter(-1)}
                />
                <IconButton
                  testID="media-player-toggle"
                  icon={playing() ? pauseIcon : playIcon}
                  label={playing() ? "暂停" : "播放"}
                  tone="primary"
                  size={64}
                  iconSize={28}
                  onPress={toggle}
                />
                <IconButton
                  testID="media-next"
                  icon={skipNextIcon}
                  label="下一集"
                  size={44}
                  iconSize={24}
                  disabled={audioChapter() >= props.chapters.length - 1}
                  onPress={() => moveChapter(1)}
                />
              </View>

              <View class="flex-row items-center justify-center gap-2">
                <TextButton
                  testID="media-seek-back"
                  label="-15 秒"
                  color={token("foreground")}
                  disabled={duration() <= 0}
                  onPress={() => seekBy(-15)}
                />
                <TextButton
                  testID="media-rate"
                  label={rateLabel(audioRate())}
                  color={token("foreground")}
                  onPress={cycleRate}
                />
                <TextButton
                  testID="media-seek-forward"
                  label="+15 秒"
                  color={token("foreground")}
                  disabled={duration() <= 0}
                  onPress={() => seekBy(15)}
                />
              </View>

              <If when={audioUrls().length > 1}>
                <View class="w-full gap-1.5">
                  <Text class="text-xs font-medium text-muted-foreground">
                    播放线路
                  </Text>
                  <View class="flex-row flex-wrap gap-2">
                    <Each of={audioUrls()} key={(url, index) => `${index}:${url}`}>
                      {(_, index) => (
                        <View
                          testID={`media-url-${index()}`}
                          role="button"
                          accessibilityLabel={`线路 ${index() + 1}`}
                          accessibilityState={{
                            selected: index() === audioUrlIndex(),
                          }}
                          onPress={() => selectAudioUrl(index())}
                          hitSlop={touchHitSlop(32)}
                          class="rounded-full px-3 py-1.5 active:opacity-75"
                          style={{
                            backgroundColor:
                              index() === audioUrlIndex()
                                ? token("primary")
                                : token("muted"),
                          }}
                        >
                          <Text
                            class="text-xs font-medium"
                            style={{
                              color:
                                index() === audioUrlIndex()
                                  ? token("primary-foreground")
                                  : token("foreground"),
                            }}
                          >
                            {index() === audioUrlIndex()
                              ? `✓ 线路 ${index() + 1}`
                              : `线路 ${index() + 1}`}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              </If>

              <If when={audioSubContent().length > 0}>
                <View
                  testID="media-subcontent"
                  class="w-full gap-1.5 rounded-xl border border-border bg-card p-3"
                >
                  <Text class="text-xs font-medium text-muted-foreground">
                    {props.sourceType === 1 ? "歌词" : "弹幕"}
                  </Text>
                  <Scroll
                    style={{ maxHeight: 150 }}
                    contentStyle={{ paddingBottom: 4 }}
                  >
                    <Text
                      testID="media-subcontent-text"
                      class="text-sm leading-6 text-foreground"
                    >
                      {audioSubContent()}
                    </Text>
                  </Scroll>
                </View>
              </If>
            </View>
          </Scroll>
        </If>

        <If
          when={
            !audioBusy() &&
            audioError().length === 0 &&
            !ready() &&
            props.chapters.length > 0
          }
        >
          <View class="flex-1 items-center justify-center px-6">
            <Text class="text-sm text-muted-foreground">没有可播放的地址</Text>
          </View>
        </If>

        <MediaEpisodeSheet
          open={episodesOpen()}
          onOpenChange={(open) => episodesOpen.set(open)}
          chapters={props.chapters}
          current={audioChapter}
          onSelect={(index) => {
            episodesOpen.set(false);
            selectChapter(index);
          }}
        />
      </View>
    </Page>
  );
}
