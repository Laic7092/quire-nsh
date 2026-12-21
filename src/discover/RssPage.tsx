import {
  Clipboard,
  effect,
  List,
  safeAreaInsets,
  Scroll,
  signal,
  Text,
  token,
  View,
} from "nsh";
import { Progress, TextView } from "nsh/base";
import globeIcon from "../icons/globe.svg";
import {
  loadRssArticleContent,
  loadRssArticles,
  rssCategoriesFor,
  rssContentHtml,
} from "../legado/rss";
import { loadRssSources } from "../legado/sources";
import type { RssArticle, RssSourceEntry } from "../legado/types";
import { messageOf } from "../theme";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { Page } from "../ui/Page";
import { Sheet } from "../ui/Sheet";
import {
  hapticImpact,
  hapticSelection,
  RssArticleCard,
} from "./cards";
import { PickerMenu } from "./PickerMenu";
import { SourceWebView, type WebPage } from "./SourceWebView";

export interface RssPageProps {
  onBack: () => void;
}

export function RssPage(props: RssPageProps) {
  const insets = safeAreaInsets();
  const rssSources = signal<RssSourceEntry[]>([]);
  const rssSourceId = signal("");
  const rssSortUrl = signal("");
  const rssArticles = signal<RssArticle[]>([]);
  const rssNextUrl = signal("");
  const rssBusy = signal(false);
  const rssNote = signal("");
  const refreshing = signal(false);
  const articleOpen = signal(false);
  const articleTarget = signal<RssArticle | null>(null);
  const articleSource = signal<RssSourceEntry | null>(null);
  const articleContent = signal("");
  const articleBusy = signal(false);
  const articleError = signal("");
  const web = signal<WebPage | null>(null);
  let rssSeq = 0;
  let cancelled = false;

  const activeRss = () => rssSources().filter((source) => source.enabled);
  const rssSource = () =>
    activeRss().find((source) => source.id === rssSourceId()) ?? null;
  const rssCategories = () => {
    const source = rssSource();
    return source ? rssCategoriesFor(source) : [];
  };

  effect(() => {
    void loadRssSources().then((list) => {
      if (cancelled) return;
      rssSources.set(list);
      void startRss();
    });
    return () => {
      cancelled = true;
    };
  });

  async function startRss() {
    const list = activeRss();
    if (list.length === 0) {
      rssArticles.set([]);
      rssNextUrl.set("");
      rssNote.set(
        rssSources().length === 0
          ? "还没有订阅源，可以在导入书源里一起导入"
          : "没有启用的订阅源",
      );
      return;
    }
    const source = list.find((item) => item.id === rssSourceId()) ?? list[0];
    rssSourceId.set(source.id);
    const cats = rssCategoriesFor(source);
    const sort = cats.find((item) => item.url === rssSortUrl())?.url ?? "";
    rssSortUrl.set(sort);
    await loadRss(source, sort, false);
  }

  async function loadRss(source: RssSourceEntry, sortUrl: string, more: boolean) {
    const seq = ++rssSeq;
    rssBusy.set(true);
    rssNote.set(more ? "正在加载下一页…" : "正在读取订阅…");
    try {
      const page = await loadRssArticles(source, sortUrl);
      if (seq !== rssSeq || cancelled) return;
      rssArticles.set(more ? [...rssArticles(), ...page.articles] : page.articles);
      rssNextUrl.set(page.nextUrl);
      rssNote.set(
        page.articles.length > 0
          ? `${rssArticles().length} 篇文章`
          : more
            ? "没有更多文章"
            : "这个订阅源没有文章",
      );
    } catch (error) {
      if (seq !== rssSeq || cancelled) return;
      rssNote.set(messageOf(error));
    } finally {
      if (seq === rssSeq) rssBusy.set(false);
    }
  }

  function selectRssSource(source: RssSourceEntry) {
    hapticSelection();
    rssSourceId.set(source.id);
    const sort = rssCategoriesFor(source)[0]?.url ?? "";
    rssSortUrl.set(sort);
    void loadRss(source, sort, false);
  }

  function selectRssSort(url: string) {
    const source = rssSource();
    if (!source) return;
    hapticSelection();
    rssSortUrl.set(url);
    void loadRss(source, url, false);
  }

  function loadMoreRss() {
    const source = rssSource();
    const next = rssNextUrl();
    if (!source || !next || rssBusy()) return;
    hapticImpact();
    void loadRss(source, next, true);
  }

  async function refreshRss() {
    if (refreshing()) return;
    refreshing.set(true);
    try {
      await startRss();
    } finally {
      refreshing.set(false);
    }
  }

  async function openArticle(source: RssSourceEntry, article: RssArticle) {
    articleSource.set(source);
    articleTarget.set(article);
    articleContent.set("");
    articleError.set("");
    articleOpen.set(true);
    articleBusy.set(true);
    try {
      const content = await loadRssArticleContent(source, article);
      if (articleTarget()?.link === article.link) articleContent.set(content);
    } catch (error) {
      articleError.set(messageOf(error));
    }
    articleBusy.set(false);
  }

  function handleRssAction(id: string, article: RssArticle) {
    const source = rssSource();
    if (id === "open") {
      if (!source) return;
      hapticImpact();
      void openArticle(source, article);
    } else if (id === "openWeb") {
      if (!article.link) return;
      hapticImpact();
      articleOpen.set(false);
      web.set({ url: article.link, title: article.title || "文章", note: "订阅文章" });
    } else if (id === "copyLink") {
      if (!article.link) return;
      hapticImpact();
      void Clipboard.writeText(article.link).catch(() => {});
    }
  }

  return (
    <Page
      title="订阅"
      largeTitle={false}
      testID="discover-rss-page"
      desktopBack={{ label: "返回发现", testID: "discover-rss-back", onPress: props.onBack }}
      desktopSubtitle={rssSource() ? `订阅 · ${rssSource()?.name}` : "订阅源文章"}
    >
      <View class="flex-1 bg-background">
        <View class="px-4 pb-1.5 pt-1">
          <View class="flex-row gap-2">
            <PickerMenu
              testID="rss-source-menu"
              label="订阅源"
              value={rssSourceId()}
              options={activeRss().map((source) => ({
                id: source.id,
                label: source.name,
              }))}
              placeholder={rssSources().length === 0 ? "暂无订阅源" : "没有启用"}
              disabled={activeRss().length === 0}
              onChange={(id) => {
                const source = activeRss().find((item) => item.id === id);
                if (source) selectRssSource(source);
              }}
            />
            <PickerMenu
              testID="rss-sort-menu"
              label="分类"
              value={rssSortUrl() === "" ? "__all__" : rssSortUrl()}
              options={[
                { id: "__all__", label: "全部" },
                ...rssCategories().map((category) => ({
                  id: category.url,
                  label: category.title,
                })),
              ]}
              disabled={rssSource() === null}
              onChange={(id) => selectRssSort(id === "__all__" ? "" : id)}
            />
          </View>
        </View>

        <List
          keyboardDismissMode="interactive"
          class="flex-1"
          testID="discover-rss-results"
          each={rssArticles()}
          keyExtractor={(article, index) => `${article.link}:${index}`}
          refreshing={refreshing()}
          onRefresh={() => void refreshRss()}
          contentStyle={{ paddingBottom: insets().bottom + 32 }}
          onLoadMore={loadMoreRss}
          separator={<View class="ml-4 h-px bg-border" />}
          header={
            <If when={(rssArticles().length > 0 || rssBusy()) && rssNote().length > 0}>
              <View class="gap-1.5 px-4 pb-2 pt-1">
                <Text
                  testID="discover-rss-note"
                  class="text-xs text-muted-foreground"
                  style={{ numberOfLines: 1 }}
                >
                  {rssNote()}
                </Text>
                <If when={rssBusy()}>
                  <Progress
                    indeterminate
                    accessibilityLabel="正在加载"
                    style={{ height: 3 }}
                    trackStyle={{ height: 3, borderRadius: 2, backgroundColor: token("muted") }}
                    indicatorClass="w-1/3 animate-pulse"
                    indicatorStyle={{ height: 3, borderRadius: 2, backgroundColor: token("primary") }}
                  />
                </If>
              </View>
            </If>
          }
          footer={
            <If when={rssArticles().length > 0}>
              <View class="items-center justify-center py-4">
                <If
                  when={rssBusy()}
                  else={
                    <Text class="text-xs text-muted-foreground">
                      {rssNextUrl().length > 0 ? "继续上滑加载更多" : "没有更多了"}
                    </Text>
                  }
                >
                  <Progress
                    indeterminate
                    accessibilityLabel="正在加载更多"
                    style={{ height: 3, width: 140 }}
                    trackStyle={{ height: 3, borderRadius: 2, backgroundColor: token("muted") }}
                    indicatorClass="w-1/3 animate-pulse"
                    indicatorStyle={{ height: 3, borderRadius: 2, backgroundColor: token("primary") }}
                  />
                </If>
              </View>
            </If>
          }
          empty={
            <EmptyState
              testID="discover-rss-empty"
              style={{ paddingVertical: 40 }}
              action={
                <If when={rssBusy()}>
                  <Progress
                    indeterminate
                    accessibilityLabel="正在加载"
                    style={{ height: 3, width: 140 }}
                    trackStyle={{ height: 3, borderRadius: 2, backgroundColor: token("muted") }}
                    indicatorClass="w-1/3 animate-pulse"
                    indicatorStyle={{ height: 3, borderRadius: 2, backgroundColor: token("primary") }}
                  />
                </If>
              }
              note={
                rssBusy()
                  ? rssNote() || "正在加载…"
                  : rssNote() ||
                    (rssSources().length === 0
                      ? "还没有订阅源，可以在导入书源里一起导入"
                      : "选择上面的订阅源加载文章")
              }
            />
          }
        >
          {(article, index) => (
            <RssArticleCard
              article={article()}
              testID={`discover-rss-article-${index()}`}
              onPress={() => {
                hapticImpact();
                const source = rssSource();
                if (source) void openArticle(source, article());
              }}
              onAction={handleRssAction}
            />
          )}
        </List>

        <Sheet
          open={articleOpen()}
          onOpenChange={(open) => articleOpen.set(open)}
          title={articleTarget()?.title || "文章"}
          closeLabel="关闭"
          closeTestID="rss-article-close"
          onClose={() => articleOpen.set(false)}
          height="tall"
        >
          <View testID="rss-article-sheet" class="flex-1">
            <If when={articleBusy()}>
              <Text class="p-4 text-sm text-muted-foreground">正在读取正文…</Text>
            </If>
            <If when={articleError().length > 0}>
              <Text testID="rss-article-error" class="p-4 text-sm text-destructive">
                {articleError()}
              </Text>
            </If>
            <Scroll class="flex-1" keyboardDismissMode="interactive">
              <View class="gap-3 p-4">
                <Text class="text-xs text-muted-foreground">
                  {articleTarget()?.pubDate || articleTarget()?.sort || ""}
                </Text>
                <If when={articleContent().length > 0}>
                  <TextView
                    testID="rss-article-content"
                    class="w-full"
                    html={rssContentHtml(articleContent())}
                    selectable
                    links="open"
                    styles={{
                      root: {
                        fontSize: 15,
                        lineHeight: 25,
                        color: token("foreground"),
                      },
                    }}
                  />
                </If>
                <If when={articleContent().length === 0 && !articleBusy() && articleError().length === 0}>
                  <Text class="text-sm text-muted-foreground">
                    {articleTarget()?.description || "这篇订阅文章没有正文"}
                  </Text>
                </If>
              </View>
            </Scroll>
            <If
              when={
                !articleBusy() &&
                articleContent().length === 0 &&
                (articleTarget()?.link ?? "").length > 0
              }
            >
              <View class="flex-row justify-end border-t border-border p-4">
                <IconButton
                  testID="rss-article-web"
                  icon={globeIcon}
                  label="在网页中打开"
                  tone="muted"
                  onPress={() => {
                    const article = articleTarget();
                    if (!article?.link) return;
                    articleOpen.set(false);
                    web.set({ url: article.link, title: article.title || "文章", note: "订阅文章" });
                  }}
                />
              </View>
            </If>
          </View>
        </Sheet>

        <SourceWebView page={web} onClose={() => web.set(null)} />
      </View>
    </Page>
  );
}
