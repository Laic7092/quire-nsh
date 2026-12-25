import {
  Clipboard,
  effect,
  Image,
  List,
  safeArea,
  Scroll,
  signal,
  Text,
  token,
  View,
  type HeaderItem,
} from "nsh";
import { MenuButton, type MenuButtonItem } from "nsh/base";
import rssIcon from "../icons/rss.svg";
import { loadRssArticles, rssCategoriesFor } from "../legado/rss";
import { loadRssSources, sourcesRevision } from "../legado/sources";
import type { RssArticle, RssSourceEntry } from "../legado/types";
import { messageOf } from "../theme";
import { EmptyState } from "../ui/EmptyState";
import { hapticImpact, hapticSelection } from "../ui/haptics";
import { LoadingBar } from "../ui/Loading";
import { Page } from "../ui/Page";
import { ICON_SIZE, touchHitSlop, touchTargetSize } from "../ui/tokens";
import { RssArticleCard } from "./cards";
import { ListNote, LoadMoreFooter } from "./ListStatus";
import { RssArticleSheet } from "./RssArticleSheet";
import { SourceWebView, type WebPage } from "./SourceWebView";

export interface RssPageProps {
  onBack: () => void;
}

export function RssPage(props: RssPageProps) {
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
  const rssCategoryOptions = () => [
    { url: "", title: "全部" },
    ...rssCategories().map((category) => ({ url: category.url, title: category.title })),
  ];
  const sourceMenuItems = (): MenuButtonItem[] =>
    activeRss().map((source) => ({
      id: source.id,
      label: source.name,
      checked: source.id === rssSourceId(),
    }));
  const sourceMenu = (
    <MenuButton
      testID="rss-source-menu"
      items={sourceMenuItems()}
      title="订阅源"
      accessibilityLabel={
        rssSource() ? `订阅源：${rssSource()?.name ?? ""}` : "订阅源"
      }
      disabled={activeRss().length === 0}
      onSelect={(event) => {
        const source = activeRss().find((item) => item.id === event.id);
        if (source) selectRssSource(source);
      }}
      class="items-center justify-center rounded-full active:opacity-70"
      style={{ width: touchTargetSize(), height: touchTargetSize() }}
    >
      <Image
        src={rssIcon}
        accessibilityElementsHidden
        style={{ width: ICON_SIZE.lg, height: ICON_SIZE.lg, tintColor: token("foreground") }}
        fadeDuration={0}
      />
    </MenuButton>
  );
  const iosHeaderItems = (): HeaderItem[] => [
    {
      key: "rss-source-menu",
      symbol: "dot.radiowaves.left.and.right",
      label: rssSource() ? `订阅源：${rssSource()?.name ?? ""}` : "订阅源",
      disabled: activeRss().length === 0,
      menu: activeRss().map((source) => ({
        label: source.name,
        checked: source.id === rssSourceId(),
        onSelect: () => selectRssSource(source),
      })),
    },
  ];

  effect(() => {
    cancelled = false;
    void sourcesRevision();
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
          ? "还没有订阅源"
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

  function openArticle(source: RssSourceEntry, article: RssArticle) {
    articleSource.set(source);
    articleTarget.set(article);
    articleOpen.set(true);
  }

  function handleRssAction(id: string, article: RssArticle) {
    const source = rssSource();
    if (id === "open") {
      if (!source) return;
      hapticImpact();
      openArticle(source, article);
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
      iosHeaderItems={iosHeaderItems()}
      actions={sourceMenu}
      desktopBack={{ label: "返回发现", testID: "discover-rss-back", onPress: props.onBack }}
      desktopSubtitle={rssSource()?.name ?? ""}
    >
      <View class="flex-1 bg-background">
        <List
          keyboardDismissMode="interactive"
          class="flex-1"
          testID="discover-rss-results"
          each={rssArticles()}
          keyExtractor={(article, index) => `${article.link}:${index}`}
          refreshing={refreshing()}
          onRefresh={() => void refreshRss()}
          contentStyle={{ paddingBottom: 32 + safeArea().bottom }}
          onLoadMore={loadMoreRss}
          separator={<View class="mx-4 h-px bg-border" />}
          header={
            <View class="gap-1.5">
              <If when={rssSource() !== null}>
                <Scroll horizontal scrollbar={false} class="w-full">
                  <View class="flex-row items-center gap-2 px-4 py-2">
                    <Each of={rssCategoryOptions()} key={(category) => category.url}>
                      {(category) => (
                        <View
                          testID={`rss-category-${category().url || "all"}`}
                          role="button"
                          accessibilityLabel={category().title}
                          accessibilityState={{
                            selected: category().url === rssSortUrl(),
                          }}
                          onPress={() => selectRssSort(category().url)}
                          hitSlop={touchHitSlop(32)}
                          class="rounded-full px-3 py-1.5 active:opacity-70 hover:opacity-85"
                          style={{
                            backgroundColor:
                              category().url === rssSortUrl()
                                ? token("primary")
                                : token("muted"),
                          }}
                        >
                          <Text
                            class={`text-sm ${category().url === rssSortUrl() ? "font-semibold" : "font-medium"}`}
                            style={{
                              color:
                                category().url === rssSortUrl()
                                  ? token("primary-foreground")
                                  : token("foreground"),
                            }}
                          >
                            {category().title}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </Scroll>
              </If>
              <ListNote
                testID="discover-rss-note"
                note={rssNote}
                busy={rssBusy}
                hasItems={() => rssArticles().length > 0}
                loadingLabel="正在加载"
              />
            </View>
          }
          footer={
            <LoadMoreFooter
              visible={() => rssArticles().length > 0}
              busy={rssBusy}
              hasMore={() => rssNextUrl().length > 0}
            />
          }
          empty={
            <EmptyState
              testID="discover-rss-empty"
              style={{ paddingVertical: 40 }}
              action={
                <If when={rssBusy()}>
                  <LoadingBar label="正在加载" width={140} />
                </If>
              }
              note={
                rssBusy()
                  ? rssNote() || "正在加载…"
                  : rssNote() || (rssSources().length === 0 ? "还没有订阅源" : undefined)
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

        <RssArticleSheet
          open={articleOpen}
          source={articleSource}
          article={articleTarget}
          onOpenChange={(open) => articleOpen.set(open)}
        />

        <SourceWebView page={web} onClose={() => web.set(null)} />
      </View>
    </Page>
  );
}
