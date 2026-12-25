import {
  Clipboard,
  effect,
  Image,
  List,
  safeArea,
  signal,
  Text,
  token,
  View,
  type Accessor,
  type HeaderItem,
} from "nsh";
import {
  ContextMenu,
  MenuItem,
  type MenuButtonItem,
} from "nsh/base";
import { unlink } from "fs/promises";
import checkIcon from "../icons/check.svg";
import globeIcon from "../icons/globe.svg";
import plusIcon from "../icons/plus.svg";
import { findDuplicateBook } from "../dedupe";
import { downloadSourceFile } from "../legado/engine";
import { fetchSourceDetail } from "../legado/search";
import { loadSources } from "../legado/sources";
import type {
  EngineBook,
  EngineChapter,
  SourceDetail,
  SourceDownloadOption,
  SourceSearchHit,
} from "../legado/types";
import { DuplicateBookError, importBookPath, saveOnlineBook } from "../store";
import { COVER_SHADOW, messageOf } from "../theme";
import { htmlSummary } from "../text";
import type { BookMeta } from "../types";
import { BookCover } from "../ui/BookCover";
import { hapticImpact, hapticResult } from "../ui/haptics";
import { LoadingBar } from "../ui/Loading";
import { IconButton } from "../ui/IconButton";
import { Page } from "../ui/Page";
import { glassSurface } from "../ui/surface";
import { TextButton } from "../ui/TextButton";
import { showToast } from "../ui/toast";
import { SourceWebView, type WebPage } from "./SourceWebView";

function chapterMenuItems(): MenuButtonItem[] {
  return [{ id: "copy", label: "复制章节标题", icon: "doc.on.doc" }];
}

export function BookDetailPage(props: {
  hit: SourceSearchHit;
  books: Accessor<BookMeta[]>;
  onAdded: (book: BookMeta) => void;
  onBack: () => void;
  onPreviewChapter: (input: {
    sourceId: string;
    book: EngineBook;
    chapter: EngineChapter;
    index: number;
  }) => void;
}) {
  const detail = signal<SourceDetail | null>(null);
  const busy = signal(true);
  const error = signal("");
  const actionNote = signal("");
  const added = signal(false);
  const introExpanded = signal(false);
  const introOverflow = signal(false);
  const failedCover = signal<string | null>(null);
  const web = signal<WebPage | null>(null);

  const coverSrc = () => {
    const url = props.hit.coverUrl || detail()?.book.coverUrl || "";
    return url && failedCover() !== url ? url : "";
  };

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
    hapticImpact();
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
      const coverUrl = hit.coverUrl || info.book.coverUrl || "";
      let cover: { mime: string; bytes: Uint8Array } | undefined;
      if (coverUrl) {
        try {
          const response = await fetch(coverUrl);
          if (response.ok) {
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (bytes.length > 0) {
              const header = response.headers.get("content-type") ?? "";
              const mime = header.split(";")[0].trim() || "image/jpeg";
              cover = { mime, bytes };
            }
          }
        } catch {
        }
      }
      const book = await saveOnlineBook({
        name: info.book.name || hit.name,
        author: info.book.author || hit.author,
        online: {
          sourceId: hit.sourceId,
          bookUrl,
          ...(cover && coverUrl ? { coverUrl } : {}),
          ...(info.book.tocUrl ? { tocUrl: info.book.tocUrl } : {}),
          ...(info.book.intro || hit.intro
            ? { intro: info.book.intro || hit.intro || undefined }
            : {}),
        },
        chapters: info.chapters.map((chapter) => ({
          title: chapter.title || "未命名章节",
          url: chapter.url,
        })),
        ...(cover ? { cover } : {}),
      });
      added.set(true);
      hapticResult(true);
      props.onAdded(book);
      showToast("已加入书架", { testID: "book-detail-added-note" });
    } catch (reason) {
      hapticResult(false);
      error.set(messageOf(reason));
    }
    busy.set(false);
  }

  async function downloadBook(option: SourceDownloadOption, index: number) {
    const info = detail();
    if (!info || busy()) return;
    hapticImpact();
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
      const title = info.book.name || props.hit.name || "未命名";
      const author = info.book.author || props.hit.author || "";
      const filename =
        `${title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) || "book"}.txt`;
      const book = await importBookPath(filename, dest, props.books(), { title, author });
      added.set(true);
      hapticResult(true);
      props.onAdded(book);
      showToast("已加入书架", { testID: "book-detail-added-note" });
    } catch (reason) {
      hapticResult(false);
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

  function copyChapterTitle(title: string) {
    hapticImpact();
    void Clipboard.writeText(title || "未命名章节").catch(() => {});
  }

  function openWeb() {
    const url = detail()?.book.bookUrl || props.hit.bookUrl;
    if (!url) return;
    hapticImpact();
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

  const introText = () =>
    htmlSummary(detail()?.book.intro || props.hit.intro || "") || "没有简介";

  const metaLine = () => {
    const book = detail()?.book;
    const parts = [props.hit.sourceName];
    const kind = typeof book?.kind === "string" ? book.kind : props.hit.kind;
    const wordCount = typeof book?.wordCount === "string" ? book.wordCount : props.hit.wordCount;
    if (kind?.trim()) parts.push(kind.trim());
    if (wordCount?.trim()) parts.push(wordCount.trim());
    return parts.filter(Boolean).join(" · ");
  };

  const latestChapter = () => {
    const book = detail()?.book;
    const value = typeof book?.lastChapter === "string" ? book.lastChapter : props.hit.lastChapter;
    return typeof value === "string" ? value.trim() : "";
  };

  const latestChapterIndex = () => {
    const title = latestChapter();
    const chapters = detail()?.chapters ?? [];
    if (!title || chapters.length === 0) return -1;
    const exact = chapters.findIndex((chapter) => chapter.title.trim() === title);
    return exact >= 0 ? exact : chapters.length - 1;
  };

  function previewChapter(index: number) {
    const info = detail();
    const chapter = info?.chapters[index];
    if (!info || !chapter) return;
    hapticImpact();
    props.onPreviewChapter({
      sourceId: props.hit.sourceId,
      book: info.book,
      chapter,
      index,
    });
  }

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

  const iosHeaderItems = (): HeaderItem[] =>
    needsWeb()
      ? [
          {
            key: "book-detail-web",
            symbol: "safari",
            label: "在网页中打开",
            onPress: openWeb,
          },
        ]
      : [];

  const headerActions = (
    <If when={needsWeb()}>
      <IconButton
        testID="book-detail-web"
        icon={globeIcon}
        label="在网页中打开"
        tone="muted"
        onPress={openWeb}
      />
    </If>
  );

  return (
    <Page
      title={detail()?.book.name || props.hit.name || "书籍详情"}
      largeTitle={false}
      testID="book-detail-page"
      iosHeaderItems={iosHeaderItems()}
      actions={headerActions}
      desktopBack={{ label: "返回发现", testID: "book-detail-back", onPress: props.onBack }}
      style={{ flex: 1 }}
    >
      <View class="flex-1 bg-background" testID="book-detail">
        <View class="gap-3 px-4 pb-3 pt-4">
          <If when={busy() && detail() === null}>
            <View class="items-center gap-3 py-8">
              <LoadingBar label="正在读取详情" width={160} />
              <Text class="text-sm text-muted-foreground">正在读取详情…</Text>
            </View>
          </If>
          <If when={busy() && actionNote().length > 0}>
            <View class="flex-row items-center gap-2" style={{ minHeight: 24 }}>
              <LoadingBar label="正在处理" width={72} />
              <Text testID="book-detail-action" class="flex-1 text-sm text-muted-foreground">
                {actionNote()}
              </Text>
            </View>
          </If>
          <If when={error().length > 0}>
            <Text testID="book-detail-error" class="text-sm text-destructive">
              {error()}
            </Text>
          </If>
          <If when={detail()}>
            <View class="gap-3">
              <View class="flex-row gap-3 rounded-xl border border-border bg-card p-3">
                <If
                  when={coverSrc()}
                  else={
                    <BookCover
                      title={detail()?.book.name || props.hit.name || "书"}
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
                        testID="book-detail-cover"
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
                  <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {metaLine()}
                  </Text>
                  <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {summaryLine()}
                  </Text>
                  <If when={latestChapter().length > 0}>
                    <Text
                      testID="book-detail-latest"
                      role="link"
                      class="text-xs"
                      style={{
                        numberOfLines: 1,
                        color: token("primary"),
                        textDecorationLine: "underline",
                      }}
                      onPress={() => {
                        const index = latestChapterIndex();
                        if (index >= 0) previewChapter(index);
                      }}
                    >
                      {`最新章节：${latestChapter()}`}
                    </Text>
                  </If>
                </View>
              </View>
              <View class="gap-1 px-1">
                <View style={{ position: "relative" }}>
                  <Text
                    testID="book-detail-intro"
                    class="text-sm leading-6 text-muted-foreground"
                    style={{ numberOfLines: introExpanded() ? undefined : 2 }}
                  >
                    {introText()}
                  </Text>
                  <Text
                    accessibilityElementsHidden
                    class="text-sm leading-6"
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      opacity: 0,
                      pointerEvents: "none",
                    }}
                    onTextLayout={(event) => {
                      const overflow = event.lines.length > 2;
                      if (introOverflow() !== overflow) introOverflow.set(overflow);
                    }}
                  >
                    {introText()}
                  </Text>
                </View>
                <If when={introOverflow()}>
                  <Text
                    testID="book-detail-intro-toggle"
                    role="button"
                    accessibilityLabel={introExpanded() ? "收起简介" : "展开简介"}
                    accessibilityState={{ expanded: introExpanded() }}
                    class="min-h-11 self-start text-sm font-medium"
                    style={{ color: token("primary") }}
                    onPress={() => introExpanded.set(!introExpanded())}
                  >
                    {introExpanded() ? "收起" : "展开"}
                  </Text>
                </If>
              </View>
              <If when={(detail()?.downloads.length ?? 0) > 0}>
                <View class="gap-2 rounded-xl border border-border bg-card p-3">
                  <Text class="text-sm font-medium text-foreground">下载全本</Text>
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
                <View class="flex-row items-center justify-between gap-2 px-1 pt-1">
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
            contentStyle={{ paddingBottom: 104 + safeArea().bottom }}
            separator={<View class="mx-4 h-px bg-border" />}
            empty={
              <Text testID="book-detail-no-chapters" class="p-4 text-sm text-muted-foreground">
                没有解析到章节
              </Text>
            }
          >
            {(chapter, index) => (
              <ContextMenu
                items={chapterMenuItems()}
                onSelect={() => copyChapterTitle(chapter().title)}
                popupClass="min-w-44 rounded-xl border border-border bg-card p-1 shadow-lg"
                trigger={
                  <View
                    testID={`book-detail-chapter-${index()}`}
                    role="button"
                    accessibilityLabel={`预览 ${chapter().title || "未命名章节"}`}
                    onPress={() => previewChapter(index())}
                    class="flex-row items-center gap-2 px-4 py-2.5 active:bg-muted"
                  >
                    <Text class="flex-1 text-sm text-foreground" style={{ numberOfLines: 1 }}>
                      {chapter().title || "未命名章节"}
                    </Text>
                    <If when={chapter().isVip || chapter().isPay}>
                      <Text class="text-xs text-muted-foreground">VIP</Text>
                    </If>
                  </View>
                }
              >
                <Each of={chapterMenuItems()} key={(item) => item.id}>
                  {(item) => (
                    <MenuItem
                      onSelect={() => copyChapterTitle(chapter().title)}
                      class="rounded-lg px-3 py-2 active:bg-muted"
                    >
                      <Text class="text-sm text-foreground">{item().label}</Text>
                    </MenuItem>
                  )}
                </Each>
              </ContextMenu>
            )}
          </List>
        </If>

        <View
          class="items-end"
          style={{
            position: "absolute",
            right: 16,
            bottom: safeArea().bottom + 16,
            gap: 12,
          }}
        >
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
              disabled={added()}
              onPress={() => void addBook()}
            />
          </If>
        </View>

        <SourceWebView page={web} onClose={() => web.set(null)} />
      </View>
    </Page>
  );
}
