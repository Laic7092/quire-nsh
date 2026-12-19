// A source book's detail page: fixed info, an independently scrolling chapter
// list, and adding the book to the shelf.

import { effect, Image, List, safeAreaInsets, signal, Text, token, View, type Accessor } from "nsh";
import checkIcon from "../icons/check.svg";
import globeIcon from "../icons/globe.svg";
import plusIcon from "../icons/plus.svg";
import { findDuplicateBook } from "../dedupe";
import { fetchSourceDetail } from "../legado/search";
import type { SourceDetail, SourceSearchHit } from "../legado/types";
import { saveOnlineBook } from "../store";
import { COVER_SHADOW, coverColor, messageOf } from "../theme";
import { htmlSummary } from "../text";
import type { BookMeta } from "../types";
import { CoverFallback } from "../ui/CoverFallback";
import { IconButton } from "../ui/IconButton";
import { glassSurface } from "../ui/surface";
import { Page } from "../ui/Page";
import { SourceWebView, type WebPage } from "./SourceWebView";

export function BookDetailPage(props: {
  hit: SourceSearchHit;
  books: Accessor<BookMeta[]>;
  onAdded: (book: BookMeta) => void;
  onBack: () => void;
}) {
  const detail = signal<SourceDetail | null>(null);
  const busy = signal(true);
  const error = signal("");
  const added = signal(false);
  const insets = safeAreaInsets();
  const web = signal<WebPage | null>(null);

  effect(() => {
    let active = true;
    void fetchSourceDetail(props.hit.sourceId, props.hit)
      .then((result) => {
        if (!active) return;
        detail.set(result);
        const duplicate = findDuplicateBook(props.books(), {
          title: result.book.name || props.hit.name,
          author: result.book.author || props.hit.author,
          online: {
            sourceId: props.hit.sourceId,
            bookUrl: result.book.bookUrl || props.hit.bookUrl,
          },
        });
        if (duplicate) added.set(true);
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

  async function addBook() {
    const hit = props.hit;
    const info = detail();
    if (!info || added() || busy()) return;
    const bookUrl = info.book.bookUrl || hit.bookUrl;
    const duplicate = findDuplicateBook(props.books(), {
      title: info.book.name || hit.name,
      author: info.book.author || hit.author,
      online: { sourceId: hit.sourceId, bookUrl },
    });
    if (duplicate) {
      added.set(true);
      return;
    }
    busy.set(true);
    error.set("");
    try {
      const book = await saveOnlineBook({
        name: info.book.name || hit.name,
        author: info.book.author || hit.author,
        online: {
          sourceId: hit.sourceId,
          bookUrl,
          ...(info.book.tocUrl ? { tocUrl: info.book.tocUrl } : {}),
          ...(info.book.coverUrl || hit.coverUrl
            ? { coverUrl: (info.book.coverUrl || hit.coverUrl) ?? undefined }
            : {}),
          ...(info.book.intro || hit.intro
            ? { intro: info.book.intro || hit.intro || undefined }
            : {}),
        },
        chapters: info.chapters.map((chapter) => ({
          title: chapter.title || "未命名章节",
          url: chapter.url,
        })),
      });
      added.set(true);
      props.onAdded(book);
    } catch (reason) {
      error.set(messageOf(reason));
    }
    busy.set(false);
  }

  function openWeb() {
    const url = detail()?.book.bookUrl || props.hit.bookUrl;
    if (!url) return;
    web.set({
      url,
      title: detail()?.book.name || props.hit.name || "书源页面",
      note: "书源页面",
    });
  }

  const needsWeb = () =>
    error().length > 0 || (detail() !== null && detail()?.chapters.length === 0);

  return (
    <Page
      title={detail()?.book.name || props.hit.name || "书籍详情"}
      largeTitle={false}
      testID="book-detail-page"
      desktopBack={{ label: "返回发现", testID: "book-detail-back", onPress: props.onBack }}
      style={{ flex: 1 }}
    >
      <View class="flex-1 bg-background" testID="book-detail">
        <View class="gap-2 p-4 pb-3">
          <If when={busy() && detail() === null}>
            <Text class="text-sm text-muted-foreground">正在读取详情…</Text>
          </If>
          <If when={error().length > 0}>
            <Text testID="book-detail-error" class="text-sm text-destructive">
              {error()}
            </Text>
          </If>
          <If when={detail()}>
            <View class="gap-2">
              <View class="flex-row gap-3">
                <View style={{ width: 68, height: 92, borderRadius: 8, boxShadow: COVER_SHADOW }}>
                  <If
                    when={detail()?.book.coverUrl ?? props.hit.coverUrl ?? undefined}
                    else={
                      <View
                        class="items-center justify-center overflow-hidden"
                        style={{
                          width: "100%",
                          height: "100%",
                          borderRadius: 8,
                          backgroundColor: coverColor(
                            detail()?.book.name || props.hit.name || "书",
                          ),
                        }}
                      >
                        <CoverFallback
                          title={detail()?.book.name || props.hit.name || "书"}
                          titleSize={10}
                          pad={6}
                        />
                      </View>
                    }
                  >
                    {(src) => (
                      <Image
                        src={src()}
                        fadeDuration={0}
                        style={{ width: "100%", height: "100%", borderRadius: 8, objectFit: "cover" }}
                      />
                    )}
                  </If>
                </View>
                <View class="flex-1 gap-1">
                  <Text class="text-sm text-muted-foreground">
                    {detail()?.book.author || props.hit.author || "佚名"}
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    共 {detail()?.chapters.length ?? 0} 章
                  </Text>
                  <Text class="text-xs leading-5 text-foreground" style={{ numberOfLines: 3 }}>
                    {htmlSummary(detail()?.book.intro || props.hit.intro || "") || "没有简介"}
                  </Text>
                </View>
              </View>
              <View class="flex-row items-center justify-between gap-2 pt-1">
                <Text class="text-sm font-medium text-foreground">章节列表</Text>
                <Text class="text-xs text-muted-foreground">
                  {detail()?.chapters.length ?? 0} 章
                </Text>
              </View>
            </View>
          </If>
        </View>

        <If when={detail()}>
          <List
            keyboardDismissMode="interactive"
            class="flex-1"
            testID="book-detail-chapters"
            each={detail()?.chapters ?? []}
            keyExtractor={(chapter, index) => `${chapter.url}:${index}`}
            contentStyle={{ paddingBottom: insets().bottom + 104 }}
            separator={<View class="ml-4 h-px bg-border" />}
            empty={
              <Text testID="book-detail-no-chapters" class="p-4 text-sm text-muted-foreground">
                没有解析到章节
              </Text>
            }
          >
            {(chapter, index) => (
              <View
                testID={`book-detail-chapter-${index()}`}
                class="flex-row items-center gap-2 px-4 py-2.5"
              >
                <Text class="w-8 text-xs text-muted-foreground">{index() + 1}</Text>
                <Text class="flex-1 text-sm text-foreground" style={{ numberOfLines: 1 }}>
                  {chapter().title || "未命名章节"}
                </Text>
                <If when={chapter().isVip || chapter().isPay}>
                  <Text class="text-xs text-muted-foreground">VIP</Text>
                </If>
              </View>
            )}
          </List>
        </If>

        <View
          class="items-end"
          style={{
            position: "absolute",
            right: 16,
            bottom: insets().bottom + 16,
            gap: 12,
          }}
        >
          <If when={needsWeb()}>
            <IconButton
              testID="book-detail-web"
              icon={globeIcon}
              label="在网页中打开"
              tone="muted"
              size={48}
              iconSize={22}
              onPress={openWeb}
            />
          </If>
          <If when={detail() !== null}>
            <IconButton
              testID="book-detail-add"
              icon={added() ? checkIcon : plusIcon}
              label={added() ? "已加入书架" : "加入书架"}
              tone="plain"
              color={token("primary")}
              surface={glassSurface(true)}
              size={56}
              iconSize={26}
              disabled={added() || busy()}
              onPress={() => void addBook()}
            />
          </If>
        </View>

        <SourceWebView page={web} onClose={() => web.set(null)} />
      </View>
    </Page>
  );
}
