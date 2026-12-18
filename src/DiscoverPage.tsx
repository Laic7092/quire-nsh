// Book sources page: orchestrates source management, cross-source search,
// book details and the WebView fallback. Each part lives in its own module.

import { effect, Image, List, signal, Text, token, View, type HeaderItem } from "nsh";
import { Input } from "nsh/base";
import closeIcon from "./icons/close.svg";
import globeIcon from "./icons/globe.svg";
import plusIcon from "./icons/plus.svg";
import searchIcon from "./icons/search.svg";
import settingsIcon from "./icons/settings.svg";
import stopIcon from "./icons/stop.svg";
import { BookDetailDialog } from "./discover/BookDetailDialog";
import { SourceImportDialog } from "./discover/SourceImportDialog";
import { SourceManageDialog } from "./discover/SourceManageDialog";
import { SourceWebView, type WebPage } from "./discover/SourceWebView";
import { engineAvailable } from "./legado/engine";
import { cancelSearch, fetchSourceDetail, searchSources } from "./legado/search";
import { loadSources, searchUrlFor } from "./legado/sources";
import type {
  BookSourceEntry,
  SourceDetail,
  SourceSearchHit,
} from "./legado/types";
import { saveOnlineBook } from "./store";
import { messageOf } from "./theme";
import { Card } from "./ui/Card";
import { EmptyState } from "./ui/EmptyState";
import { IconButton } from "./ui/IconButton";
import { Page } from "./ui/Page";
import type { BookMeta } from "./types";

export interface DiscoverPageProps {
  onAdded: (book: BookMeta) => void;
}

export function DiscoverPage(props: DiscoverPageProps) {
  const available = engineAvailable();
  const sources = signal<BookSourceEntry[]>([]);
  const query = signal("");
  const searching = signal(false);
  const stopped = signal(false);
  const hits = signal<SourceSearchHit[]>([]);
  const searchNote = signal("");
  const importOpen = signal(false);
  const manageOpen = signal(false);
  const detailOpen = signal(false);
  const detailHit = signal<SourceSearchHit | null>(null);
  const detail = signal<SourceDetail | null>(null);
  const detailBusy = signal(false);
  const detailError = signal("");
  const added = signal(false);
  const web = signal<WebPage | null>(null);
  let cancelled = false;

  effect(() => {
    void loadSources().then((list) => {
      if (!cancelled) sources.set(list);
    });
    return () => {
      cancelled = true;
      cancelSearch();
    };
  });

  async function reloadSources() {
    sources.set(await loadSources());
  }

  async function search() {
    if (searching()) return;
    const key = query().trim();
    if (!key) {
      searchNote.set("输入书名或作者");
      return;
    }
    const active = sources().filter((source) => source.enabled);
    if (active.length === 0) {
      searchNote.set("先导入并启用书源");
      return;
    }
    searching.set(true);
    stopped.set(false);
    hits.set([]);
    searchNote.set(`正在搜索 ${active.length} 个书源…`);
    let shouldStop = false;
    const timer = setTimeout(() => {
      if (!cancelled && searching() && hits().length === 0) searchNote.set("还在搜索…");
    }, 4000);
    try {
      const result = await searchSources(key, () => shouldStop || cancelled);
      if (cancelled) return;
      hits.set(result.hits);
      const failed = result.failed > 0 ? `，${result.failed} 个书源失败` : "";
      if (shouldStop) searchNote.set(`已停止，找到 ${result.hits.length} 个结果${failed}`);
      else if (result.hits.length === 0) searchNote.set(`没有找到结果${failed}`);
      else searchNote.set(`找到 ${result.hits.length} 个结果${failed}`);
    } catch (error) {
      if (!cancelled) searchNote.set(messageOf(error));
    } finally {
      clearTimeout(timer);
      if (!cancelled) searching.set(false);
    }
  }

  function stopSearch() {
    if (!searching()) return;
    stopped.set(true);
    cancelSearch();
  }

  async function openDetail(hit: SourceSearchHit) {
    detailHit.set(hit);
    detail.set(null);
    detailError.set("");
    added.set(false);
    detailOpen.set(true);
    detailBusy.set(true);
    try {
      const result = await fetchSourceDetail(hit.sourceId, hit);
      if (detailHit()?.bookUrl === hit.bookUrl) detail.set(result);
    } catch (error) {
      detailError.set(messageOf(error));
    }
    detailBusy.set(false);
  }

  async function addDetail() {
    const hit = detailHit();
    const info = detail();
    if (!hit || !info || added()) return;
    detailBusy.set(true);
    try {
      const book = await saveOnlineBook({
        name: info.book.name || hit.name,
        author: info.book.author || hit.author,
        online: {
          sourceId: hit.sourceId,
          bookUrl: info.book.bookUrl || hit.bookUrl,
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
    } catch (error) {
      detailError.set(messageOf(error));
    }
    detailBusy.set(false);
  }

  function openWeb(url: string, title: string, note = "") {
    web.set({ url, title, note });
  }

  const headerActions = (
    <View class="flex-row items-center gap-1">
      <IconButton
        testID="discover-manage"
        icon={settingsIcon}
        label="管理书源"
        onPress={() => manageOpen.set(true)}
      />
      <IconButton
        testID="discover-import"
        icon={plusIcon}
        label="导入书源"
        onPress={() => importOpen.set(true)}
      />
    </View>
  );
  // Real UIBarButtonItems on iOS (Liquid Glass on iOS 26).
  const iosHeaderItems = (): HeaderItem[] => [
    {
      key: "discover-manage",
      symbol: "slider.horizontal.3",
      label: "管理书源",
      onPress: () => manageOpen.set(true),
    },
    {
      key: "discover-import",
      symbol: "plus",
      label: "导入书源",
      onPress: () => importOpen.set(true),
    },
  ];

  return (
    <Page
      title="发现"
      largeTitle
      iosHeaderItems={iosHeaderItems()}
      actions={headerActions}
      desktopSubtitle="搜索网络书源"
    >
      <View class="flex-1 bg-background" testID="discover-page">
        <List
          class="flex-1"
          testID="discover-results"
          each={hits()}
          keyExtractor={(hit, index) => `${hit.sourceId}:${hit.bookUrl}:${index}`}
          contentStyle={{ paddingHorizontal: 16, paddingBottom: 32, gap: 8 }}
          header={
            <View class="gap-3 pb-3 pt-3">
              <View class="flex-row items-center gap-2">
                <Input
                  testID="discover-search-input"
                  value={query()}
                  placeholder="搜索书名或作者"
                  onChange={(event) => query.set(event.value)}
                  onSubmit={() => void search()}
                  class="flex-1 rounded-xl border border-border bg-card px-3 py-2 text-sm text-foreground"
                />
                <If
                  when={searching()}
                  else={
                    <IconButton
                      testID="discover-search-submit"
                      icon={searchIcon}
                      label="搜索"
                      tone="primary"
                      disabled={!available}
                      onPress={() => void search()}
                    />
                  }
                >
                  <IconButton
                    testID="discover-search-stop"
                    icon={stopIcon}
                    label={stopped() ? "正在停止" : "停止搜索"}
                    disabled={stopped()}
                    onPress={stopSearch}
                  />
                </If>
              </View>
              <Text testID="discover-search-note" class="text-xs text-muted-foreground">
                {available
                  ? searchNote() || `${sources().filter((s) => s.enabled).length} 个书源已启用`
                  : "当前平台暂不支持书源引擎，可在书源管理里用 WebView 打开书源页面"}
              </Text>
              <If when={!available}>
                <Card style={{ padding: 16 }}>
                  <Text class="text-sm leading-5 text-muted-foreground">
                    书源搜索在 iOS、Android 和桌面端可用；网页端可以在书源管理里用 WebView 打开书源页面。
                  </Text>
                </Card>
              </If>
            </View>
          }
          separator={<View style={{ height: 8 }} />}
          empty={
            <EmptyState
              testID="discover-empty"
              style={{ paddingVertical: 40 }}
              note={
                sources().length === 0
                  ? "还没有书源，点右上角加号导入"
                  : "搜索后会在这里列出结果"
              }
            />
          }
        >
          {(hit, index) => (
            <Card
              testID={`discover-result-${index()}`}
              role="button"
              accessibilityLabel={`查看《${hit().name}》`}
              onPress={() => void openDetail(hit())}
              style={{ flexDirection: "row", gap: 12, padding: 12 }}
            >
              <View
                class="items-center justify-center overflow-hidden rounded-lg bg-muted"
                style={{ width: 44, height: 60 }}
              >
                <If
                  when={hit().coverUrl ?? undefined}
                  else={
                    <Image
                      src={globeIcon}
                      style={{ width: 20, height: 20, tintColor: token("muted-foreground") }}
                      fadeDuration={0}
                    />
                  }
                >
                  {(src) => (
                    <Image
                      src={src()}
                      fadeDuration={0}
                      style={{ width: 44, height: 60, objectFit: "cover" }}
                    />
                  )}
                </If>
              </View>
              <View class="flex-1 gap-1">
                <Text class="text-base font-medium text-foreground" style={{ numberOfLines: 1 }}>
                  {hit().name}
                </Text>
                <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {hit().author || "佚名"} · {hit().sourceName}
                </Text>
                <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
                  {hit().intro || hit().lastChapter || "没有简介"}
                </Text>
              </View>
            </Card>
          )}
        </List>

        <SourceImportDialog
          open={importOpen}
          onOpenChange={(open) => importOpen.set(open)}
          onImported={() => void reloadSources()}
        />

        <SourceManageDialog
          open={manageOpen}
          sources={sources}
          onOpenChange={(open) => manageOpen.set(open)}
          onSourcesChange={(list) => sources.set(list)}
          onOpenWeb={(source) => {
            manageOpen.set(false);
            openWeb(
              searchUrlFor(source, query()),
              source.name,
              query().trim() ? `搜索「${query().trim()}」` : "书源页面",
            );
          }}
        />

        <BookDetailDialog
          open={detailOpen}
          hit={detailHit}
          detail={detail}
          busy={detailBusy}
          error={detailError}
          added={added}
          onOpenChange={(open) => detailOpen.set(open)}
          onAdd={() => void addDetail()}
          onOpenWeb={() => {
            const url = detail()?.book.bookUrl || detailHit()?.bookUrl;
            if (!url) return;
            const title = detail()?.book.name || detailHit()?.name || "书源页面";
            detailOpen.set(false);
            openWeb(url, title);
          }}
        />

        <SourceWebView page={web} onClose={() => web.set(null)} />
      </View>
    </Page>
  );
}
