import { computed, Text, token, View } from "nsh";
import closeIcon from "../icons/close.svg";
import pauseIcon from "../icons/pause.svg";
import playIcon from "../icons/play.svg";
import skipNextIcon from "../icons/skip-next.svg";
import { BookCover } from "../ui/BookCover";
import { IconButton } from "../ui/IconButton";
import { audioChapter, audioDuration, audioPosition, audioSession, audioState, loadAudioChapter, stopAudio, toggleAudio } from "./playback";

export function MediaMiniPlayer(props: {
  onOpen: () => void;
}) {
  const session = () => audioSession();
  const chapter = () => {
    const current = session();
    return current?.chapters[audioChapter()];
  };
  const title = () => chapter()?.title || session()?.book.name || "正在播放";
  const subtitle = () => {
    const current = session();
    if (!current) return "";
    const count = current.chapters.length;
    return [current.book.name, count > 1 ? `第 ${audioChapter() + 1} / ${count} 集` : "", current.sourceName]
      .filter(Boolean)
      .join(" · ");
  };
  const playing = () =>
    audioState() === "playing" || audioState() === "loading";
  const percent = computed(() => {
    const duration = audioDuration();
    if (duration <= 0) return 0;
    return Math.max(0, Math.min(100, (audioPosition() / duration) * 100));
  });
  const canNext = () => {
    const current = session();
    return !!current && audioChapter() < current.chapters.length - 1;
  };
  function next() {
    if (!canNext()) return;
    void loadAudioChapter(audioChapter() + 1);
  }
  return (
    <View
      testID="media-mini-player"
      class="border-t border-border bg-card"
      style={{ paddingBottom: 2 }}
    >
      <View class="flex-row items-center gap-2 px-3 py-2">
        <View
          testID="media-mini-open"
          role="button"
          accessibilityLabel="打开播放器"
          onPress={props.onOpen}
          class="flex-1 flex-row items-center gap-3 active:opacity-80"
        >
          <BookCover
            title={session()?.book.name || title()}
            src={session()?.book.coverUrl ?? undefined}
            width={42}
            height={52}
            titleSize={8}
            pad={3}
            radius={6}
          />
          <View class="flex-1 gap-0.5">
            <Text
              testID="media-mini-title"
              class="text-sm font-medium text-foreground"
              style={{ numberOfLines: 1 }}
            >
              {title()}
            </Text>
            <Text
              class="text-xs text-muted-foreground"
              style={{ numberOfLines: 1 }}
            >
              {subtitle()}
            </Text>
          </View>
        </View>
        <IconButton
          testID="media-mini-toggle"
          icon={playing() ? pauseIcon : playIcon}
          label={playing() ? "暂停" : "播放"}
          size={40}
          iconSize={20}
          onPress={toggleAudio}
        />
        <If when={canNext()}>
          <IconButton
            testID="media-mini-next"
            icon={skipNextIcon}
            label="下一集"
            size={40}
            iconSize={20}
            onPress={next}
          />
        </If>
        <IconButton
          testID="media-mini-close"
          icon={closeIcon}
          label="停止播放"
          size={40}
          iconSize={18}
          tone="muted"
          onPress={stopAudio}
        />
      </View>
      <View
        class="w-full"
        style={{ height: 2, backgroundColor: token("muted") }}
      >
        <View
          style={{
            height: 2,
            width: `${percent()}%`,
            backgroundColor: token("primary"),
          }}
        />
      </View>
    </View>
  );
}
