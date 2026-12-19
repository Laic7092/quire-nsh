// A source book's detail page: fixed info, an independently scrolling chapter
// list, and adding the book to the shelf.

import { effect, Image, List, safeAreaInsets, signal, Text, token, View, type Accessor } from "nsh";
import { readFile, unlink } from "fs/promises";
import checkIcon from "../icons/check.svg";
import globeIcon from "../icons/globe.svg";
import plusIcon from "../icons/plus.svg";
import { findDuplicateBook } from "../dedupe";
import { downloadSourceFile } from "../legado/engine";
import { fetchSourceDetail } from "../legado/search";
import { loadSources } from "../legado/sources";
import type { SourceDetail, SourceDownloadOption, SourceSearchHit } from "../legado/types";
import { DuplicateBookError, importBook, saveOnlineBook } from "../store";
import { COVER_SHADOW, coverColor, messageOf } from "../theme";
import { htmlSummary } from "../text";
import type { BookMeta } from "../types";
import { CoverFallback } from "../ui/CoverFallback";
import { IconButton } from "../ui/IconButton";
import { glassSurface } from "../ui/surface";
import { Page } from "../ui/Page";
import { TextButton } from "../ui/TextButton";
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
  const actionNote = signal("");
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
    actionNote.set("正在加入书架…");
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
    actionNote.set("");
    busy.set(false);
  }

  async function downloadBook(option: SourceDownloadOption, index: number) {
    const info = detail();
    if (!info || busy()) return;
    const dir = process.dataDir;
    if (!dir) {
      error.set("当前环境没有可用的数据目录，无法保存下载文件");
      return;
    }
    const dest = `${dir}/source-download/${Date.now()}-${index}.txt`;
    busy.set(true);
    actionNote.set(`正在下载 ${option.name}…`);
    error.set("");
    try {
      const source = (await loadSources()).find((item) => item.id === props.hit.sourceId);
      if (!source) throw new Error("书源已被删除");
      await downloadSourceFile(source.json, option.url, dest);
      actionNote.set("正在导入书架…");
      const bytes = await readFile(dest);
      const title = info.book.name || props.hit.name || "未命名";
      const author = info.book.author || props.hit.author || "";
      const filename =
        `${title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) || "book"}.txt`;
      const book = await importBook(filename, bytes, props.books(), { title, author });
      added.set(true);
      props.onAdded(book);
    } catch (reason) {
      if (reason instanceof DuplicateBookError) {
        added.set(true);
        error.set("这本书已经在书架里了");
      } else {
        error.set(messageOf(reason));
      }
    } finally {
      await unlink(dest).catch(() => {});
      actionNote.set("");
      busy.set(false);
    }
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

  const isDownloadOnly = () => {
    const info = detail();
    return !!info && info.sourceType === 3 && info.chapters.length === 0;
  };

  const summaryLine = () => {
    const info = detail();
    if (!info) return "";
    if (isDownloadOnly()) return `下载型书源 · ${info.downloads.length} 个文件`;
    const extra = info.downloads.length > 0 ? ` · 可下载 ${info.downloads.length} 个文件` : "";
    return `共 ${info.chapters.length} 章${extra}`;
  };

  const needsWeb = () =>
    error().length > 0 ||
    (detail() !== null &&
      (detail()?.chapters.length ?? 0) === 0 &&
      (detail()?.downloads.length ?? 0) === 0);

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
          <If when={busy() && detail() !== null}>
            <Text testID="book-detail-action" class="text-sm text-muted-foreground">
              {actionNote() || "正在处理…"}
            </Text>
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
                    {summaryLine()}
                  </Text>
                  <Text class="text-xs leading-5 text-foreground" style={{ numberOfLines: 3 }}>
                    {htmlSummary(detail()?.book.intro || props.hit.intro || "") || "没有简介"}
                  </Text>
                </View>
              </View>
              <If when={(detail()?.downloads.length ?? 0) > 0}>
                <View class="gap-1.5 pt-1">
                  <Text class="text-sm font-medium text-foreground">下载全本</Text>
                  <Text class="text-xs text-muted-foreground">
                    TXT 下载完成后会自动导入书架并分章，可直接离线阅读。
                  </Text>
                  <View class="flex-row flex-wrap gap-2">
                    <Each
                      of={detail()?.downloads ?? []}
                      key={(option, index) => `${option.url}:${index}`}
                    >
                      {(option, index) => (
                        <TextButton
                          testID={`book-detail-download-${index()}`}
                          label={busy() ? "正在下载…" : option().name}
                          color={token("primary")}
                          disabled={busy()}
                          onPress={() => void downloadBook(option(), index())}
                        />
                      )}
                    </Each>
                  </View>
                </View>
              </If>
              <If when={!isDownloadOnly()}>
                <View class="flex-row items-center justify-between gap-2 pt-1">
                  <Text class="text-sm font-medium text-foreground">章节列表</Text>
                  <Text class="text-xs text-muted-foreground">
                    {detail()?.chapters.length ?? 0} 章
                  </Text>
                </View>
              </If>
            </View>
          </If>
        </View>

        <If when={detail() && !isDownloadOnly()}>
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
          <If
            when={
              detail() !== null &&
              ((detail()?.chapters.length ?? 0) > 0 || added())
            }
          >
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
