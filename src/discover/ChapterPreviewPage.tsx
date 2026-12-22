import { effect, safeArea, Scroll, signal, Text, View } from "nsh";
import { fetchOnlineChapterHtml } from "../legado/search";
import type { EngineBook, EngineChapter } from "../legado/types";
import { htmlToText } from "../text";
import { Page } from "../ui/Page";
import { LoadingBar } from "../ui/Loading";
import { messageOf } from "../theme";

function chapterParagraphs(html: string): string[] {
  const withBreaks = html
    .replace(/<\/(p|div|h[1-6]|li|blockquote)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n");
  return htmlToText(withBreaks)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function ChapterPreviewPage(props: {
  sourceId: string;
  book: EngineBook;
  chapter: EngineChapter;
  index: number;
  onBack: () => void;
}) {
  const busy = signal(true);
  const error = signal("");
  const paragraphs = signal<string[]>([]);

  effect(() => {
    let active = true;
    busy.set(true);
    error.set("");
    paragraphs.set([]);
    void fetchOnlineChapterHtml(
      {
        sourceId: props.sourceId,
        bookUrl: props.book.bookUrl,
        ...(props.book.tocUrl ? { tocUrl: props.book.tocUrl } : {}),
        ...(props.book.coverUrl ? { coverUrl: props.book.coverUrl } : {}),
        ...(props.book.intro ? { intro: props.book.intro } : {}),
      },
      props.book.name,
      props.book.author,
      props.index,
      props.chapter.title,
      props.chapter.url,
    )
      .then((html) => {
        if (!active) return;
        paragraphs.set(chapterParagraphs(html));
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

  return (
    <Page
      title={props.chapter.title || "章节预览"}
      largeTitle={false}
      testID="chapter-preview-page"
      desktopBack={{ label: "返回详情", testID: "chapter-preview-back", onPress: props.onBack }}
      style={{ flex: 1 }}
    >
      <View class="flex-1 bg-background">
        <Scroll class="flex-1" testID="chapter-preview-scroll">
          <View
            style={{
              width: "100%",
              maxWidth: 720,
              alignSelf: "center",
              paddingLeft: 20 + safeArea().left,
              paddingRight: 20 + safeArea().right,
              paddingBottom: 40,
              paddingTop: 16,
              gap: 12,
            }}
          >
            <Text testID="chapter-preview-title" class="text-xl font-semibold text-foreground">
              {props.chapter.title || "未命名章节"}
            </Text>
            <If when={busy()}>
              <View class="items-center gap-3 py-8">
                <LoadingBar label="正在加载章节" width={160} />
                <Text class="text-sm text-muted-foreground">正在加载章节…</Text>
              </View>
            </If>
            <If when={error().length > 0}>
              <Text testID="chapter-preview-error" class="text-sm text-destructive">
                {error()}
              </Text>
            </If>
            <If when={paragraphs().length > 0}>
              <View class="gap-3">
                <Each of={paragraphs()} key={(_, index) => `${index}`}>
                  {(paragraph) => (
                    <Text class="text-base leading-7 text-foreground">{paragraph()}</Text>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </Scroll>
      </View>
    </Page>
  );
}
