// Book sources page: cross-source search, book-source discover categories,
// RSS subscriptions and source management.

import {
  computed,
  effect,
  Image,
  List,
  safeAreaInsets,
  Scroll,
  signal,
  Text,
  token,
  View,
  type HeaderItem,
} from "nsh";
import { Input, TextView } from "nsh/base";
import checkIcon from "./icons/check.svg";
import closeIcon from "./icons/close.svg";
import globeIcon from "./icons/globe.svg";
import plusIcon from "./icons/plus.svg";
import searchIcon from "./icons/search.svg";
import stopIcon from "./icons/stop.svg";
import tocIcon from "./icons/toc.svg";
import { PickerMenu } from "./discover/PickerMenu";
import { SourceImportDialog } from "./discover/SourceImportDialog";
import { SourceManageDialog } from "./discover/SourceManageDialog";
import { SourceWebView, type WebPage } from "./discover/SourceWebView";
import { engineAvailable } from "./legado/engine";
import { categoriesFor, loadExplorePage } from "./legado/explore";
import {
  loadRssArticleContent,
  loadRssArticles,
  rssCategoriesFor,
  rssContentHtml,
} from "./legado/rss";
import {
  cancelSearch,
  fetchSourceDetail,
  normalizeSearchText,
  rankSearchHits,
  searchSources,
} from "./legado/search";
import {
  loadRssSources,
  loadSources,
  seedSourceVariable,
} from "./legado/sources";
import type {
  BookSourceEntry,
  ExploreCategory,
  RssArticle,
  RssSourceEntry,
  SourceSearchHit,
} from "./legado/types";
import { messageOf } from "./theme";
import { htmlSummary } from "./text";
import { Card } from "./ui/Card";
import { EmptyState } from "./ui/EmptyState";
import { IconButton } from "./ui/IconButton";
import { Page } from "./ui/Page";
import { Sheet } from "./ui/Sheet";
import type { BookMeta } from "./types";

export interface DiscoverPageProps {
  onAdded: (book: BookMeta) => void;
  onOpenDetail: (hit: SourceSearchHit) => void;
}

type DiscoverMode = "search" | "explore" | "rss";

function isExactHit(hit: SourceSearchHit, normalizedQuery: string): boolean {
  if (!normalizedQuery) return false;
  return (
    normalizeSearchText(hit.name) === normalizedQuery ||
    normalizeSearchText(hit.author) === normalizedQuery
  );
}

function ToggleChip(props: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      class="rounded-full border px-3 py-1.5 active:opacity-70"
      style={{
        borderColor: props.selected ? token("primary") : token("border"),
        backgroundColor: props.selected ? token("primary") : token("card"),
      }}
    >
      <Text
        class="text-xs font-medium"
        style={{ color: props.selected ? token("primary-foreground") : token("foreground") }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function ModeTab(props: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID: string;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      class="active:opacity-60"
      style={{ paddingHorizontal: 10, paddingVertical: 5 }}
    >
      <Text
        class="text-sm"
        style={{
          color: props.selected ? token("primary") : token("muted-foreground"),
          fontWeight: props.selected ? "600" : "500",
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function SearchHitCard(props: {
  hit: SourceSearchHit;
  testID: string;
  onPress: () => void;
}) {
  return (
    <Card
      testID={props.testID}
      role="button"
      accessibilityLabel={`查看《${props.hit.name}》`}
      onPress={props.onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12 }}
    >
      <View
        class="items-center justify-center overflow-hidden rounded-lg bg-muted"
        style={{ width: 44, height: 60 }}
      >
        <If
          when={props.hit.coverUrl ?? undefined}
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
          {props.hit.name}
        </Text>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {props.hit.author || "佚名"} · {props.hit.sourceName}
        </Text>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
          {htmlSummary(props.hit.intro || props.hit.lastChapter || "") || "没有简介"}
        </Text>
      </View>
    </Card>
  );
}

function RssArticleCard(props: {
  article: RssArticle;
  testID: string;
  onPress: () => void;
}) {
  return (
    <Card
      testID={props.testID}
      role="button"
      accessibilityLabel={`阅读 ${props.article.title}`}
      onPress={props.onPress}
      style={{ flexDirection: "row", gap: 12, padding: 12 }}
    >
      <View class="flex-1 gap-1">
        <Text class="text-base font-medium text-foreground" style={{ numberOfLines: 2 }}>
          {props.article.title || "未命名文章"}
        </Text>
        <If when={(props.article.description ?? "").length > 0}>
          <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
            {props.article.description ?? ""}
          </Text>
        </If>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {props.article.pubDate || props.article.sort || "订阅文章"}
        </Text>
      </View>
      <If when={props.article.image ?? undefined}>
        {(src) => (
          <Image
            src={src()}
            fadeDuration={0}
            style={{ width: 56, height: 56, borderRadius: 8, objectFit: "cover" }}
          />
        )}
      </If>
    </Card>
  );
}

export function DiscoverPage(props: DiscoverPageProps) {
  const insets = safeAreaInsets();
  const available = engineAvailable();
  const sources = signal<BookSourceEntry[]>([]);
  const rssSources = signal<RssSourceEntry[]>([]);
  const mode = signal<DiscoverMode>("search");

  const query = signal("");
  const searchedQuery = signal("");
  const exactOnly = signal(false);
  const searching = signal(false);
  const stopped = signal(false);
  const hits = signal<SourceSearchHit[]>([]);
  const searchNote = signal("");
  const importOpen = signal(false);
  const manageOpen = signal(false);
  const web = signal<WebPage | null>(null);

  const exploreSourceId = signal("");
  const exploreCategoryUrl = signal("");
  const exploreHits = signal<SourceSearchHit[]>([]);
  const explorePage = signal(1);
  const exploreBusy = signal(false);
  const exploreNote = signal("");
  const exploreHasMore = signal(true);
  let exploreSeq = 0;

  const rssSourceId = signal("");
  const rssSortUrl = signal("");
  const rssArticles = signal<RssArticle[]>([]);
  const rssNextUrl = signal("");
  const rssBusy = signal(false);
  const rssNote = signal("");
  let rssSeq = 0;

  const articleOpen = signal(false);
  const articleTarget = signal<RssArticle | null>(null);
  const articleSource = signal<RssSourceEntry | null>(null);
  const articleContent = signal("");
  const articleBusy = signal(false);
  const articleError = signal("");

  let cancelled = false;

  const rankedHits = computed(() => rankSearchHits(hits(), searchedQuery()));
  const visibleHits = computed(() => {
    const list = rankedHits();
    if (!exactOnly()) return list;
    const key = normalizeSearchText(searchedQuery());
    return list.filter((hit) => isExactHit(hit, key));
  });

  const exploreSources = computed(() =>
    sources().filter((source) => source.enabled && categoriesFor(source).length > 0),
  );
  const exploreSource = computed(() =>
    exploreSources().find((source) => source.id === exploreSourceId()) ?? null,
  );
  const exploreCategories = computed(() => {
    const source = exploreSource();
    return source ? categoriesFor(source) : [];
  });
  const activeRss = computed(() => rssSources().filter((source) => source.enabled));
  const rssSource = computed(() =>
    activeRss().find((source) => source.id === rssSourceId()) ?? null,
  );
  const rssCategories = computed(() => {
    const source = rssSource();
    return source ? rssCategoriesFor(source) : [];
  });

  effect(() => {
    void Promise.all([loadSources(), loadRssSources()]).then(([list, rssList]) => {
      if (cancelled) return;
      sources.set(list);
      rssSources.set(rssList);
      for (const source of list) void seedSourceVariable(source);
      if (mode() === "explore") void startExplore();
      if (mode() === "rss") void startRss();
    });
    return () => {
      cancelled = true;
      cancelSearch();
    };
  });

  async function reloadSources() {
    const [bookList, rssList] = await Promise.all([loadSources(), loadRssSources()]);
    sources.set(bookList);
    rssSources.set(rssList);
    if (mode() === "explore") await startExplore();
    if (mode() === "rss") await startRss();
  }

  function switchMode(next: DiscoverMode) {
    if (next === mode()) return;
    if (searching() && next !== "search") {
      stopped.set(true);
      cancelSearch();
    }
    mode.set(next);
    if (next === "explore") void startExplore();
    if (next === "rss") void startRss();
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
    searchedQuery.set(key);
    hits.set([]);
    searchNote.set(`正在搜索 ${active.length} 个书源…`);
    const exactQuery = normalizeSearchText(key);
    let shouldStop = false;
    const timer = setTimeout(() => {
      if (!cancelled && searching() && hits().length === 0) searchNote.set("还在搜索…");
    }, 4000);
    try {
      const result = await searchSources(
        key,
        () => shouldStop || cancelled,
        (batch, progress) => {
          if (cancelled || shouldStop) return;
          if (batch.length > 0) hits.set([...hits(), ...batch]);
          const exact = hits().filter((hit) => isExactHit(hit, exactQuery)).length;
          const failed = progress.failed > 0 ? `，${progress.failed} 个失败` : "";
          const found = hits().length;
          searchNote.set(
            `已搜索 ${progress.done}/${progress.total} 个书源 · ${found} 个结果${
              exact > 0 ? `（精确 ${exact}）` : ""
            }${failed}`,
          );
        },
      );
      if (cancelled) return;
      const exact = hits().filter((hit) => isExactHit(hit, exactQuery)).length;
      const failed = result.failed > 0 ? `，${result.failed} 个书源失败` : "";
      const exactNote = exact > 0 ? `，其中精确匹配 ${exact} 个` : "";
      if (shouldStop) {
        searchNote.set(`已停止，找到 ${result.hits.length} 个结果${exactNote}${failed}`);
      } else if (result.hits.length === 0) {
        searchNote.set(`没有找到结果${failed}`);
      } else {
        searchNote.set(`找到 ${result.hits.length} 个结果${exactNote}${failed}`);
      }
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

  function openWeb(url: string, title: string, note = "") {
    web.set({ url, title, note });
  }

  async function startExplore() {
    const list = exploreSources();
    if (list.length === 0) {
      exploreHits.set([]);
      exploreNote.set(
        sources().length === 0
          ? "还没有书源，点右上角加号导入"
          : "没有启用带发现页（exploreUrl）的书源",
      );
      return;
    }
    const source = list.find((item) => item.id === exploreSourceId()) ?? list[0];
    exploreSourceId.set(source.id);
    const cats = categoriesFor(source);
    const category = cats.find((item) => item.url === exploreCategoryUrl()) ?? cats[0];
    if (!category) {
      exploreHits.set([]);
      exploreNote.set("这个书源没有发现分类");
      return;
    }
    exploreCategoryUrl.set(category.url);
    await loadExplore(source, category, 1);
  }

  async function loadExplore(
    source: BookSourceEntry,
    category: ExploreCategory,
    page: number,
  ) {
    const seq = ++exploreSeq;
    exploreBusy.set(true);
    exploreNote.set(`正在加载「${category.title}」…`);
    try {
      const list = await loadExplorePage(source, category, page);
      if (seq !== exploreSeq) return;
      explorePage.set(page);
      exploreHasMore.set(list.length > 0);
      exploreHits.set(page === 1 ? list : [...exploreHits(), ...list]);
      exploreNote.set(
        list.length > 0
          ? `第 ${page} 页 · ${list.length} 本`
          : page === 1
            ? "这个分类还没有书"
            : "没有更多了",
      );
    } catch (error) {
      if (seq !== exploreSeq) return;
      exploreNote.set(messageOf(error));
    } finally {
      if (seq === exploreSeq) exploreBusy.set(false);
    }
  }

  function selectExploreSource(source: BookSourceEntry) {
    exploreSourceId.set(source.id);
    const category = categoriesFor(source)[0];
    if (!category) {
      exploreHits.set([]);
      exploreNote.set("这个书源没有发现分类");
      return;
    }
    exploreCategoryUrl.set(category.url);
    void loadExplore(source, category, 1);
  }

  function selectExploreCategory(category: ExploreCategory) {
    const source = exploreSource();
    if (!source) return;
    exploreCategoryUrl.set(category.url);
    void loadExplore(source, category, 1);
  }

  function loadMoreExplore() {
    const source = exploreSource();
    const category = exploreCategories().find(
      (item) => item.url === exploreCategoryUrl(),
    );
    if (!source || !category || exploreBusy() || !exploreHasMore()) return;
    void loadExplore(source, category, explorePage() + 1);
  }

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
      if (seq !== rssSeq) return;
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
      if (seq !== rssSeq) return;
      rssNote.set(messageOf(error));
    } finally {
      if (seq === rssSeq) rssBusy.set(false);
    }
  }

  function selectRssSource(source: RssSourceEntry) {
    rssSourceId.set(source.id);
    const sort = rssCategoriesFor(source)[0]?.url ?? "";
    rssSortUrl.set(sort);
    void loadRss(source, sort, false);
  }

  function selectRssSort(url: string) {
    const source = rssSource();
    if (!source) return;
    rssSortUrl.set(url);
    void loadRss(source, url, false);
  }

  function loadMoreRss() {
    const source = rssSource();
    const next = rssNextUrl();
    if (!source || !next || rssBusy()) return;
    void loadRss(source, next, true);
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

  const headerActions = (
    <View class="flex-row items-center gap-1">
      <IconButton
        testID="discover-manage"
        icon={tocIcon}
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
      symbol: "list.bullet.rectangle",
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
      animation="none"
      iosHeaderItems={iosHeaderItems()}
      actions={headerActions}
      desktopSubtitle="搜索网络书源"
    >
      <View class="flex-1 bg-background" testID="discover-page">
        <Scroll class="flex-1" keyboardDismissMode="interactive">
        <View
          class="gap-2 bg-background px-4 pb-2 pt-1"
          style={{ position: "sticky", top: insets().top, zIndex: 10 }}
        >
          <View class="flex-row items-center gap-1" accessibilityLabel="发现方式">
            <ModeTab
              testID="discover-mode-search"
              label="搜索"
              selected={mode() === "search"}
              onPress={() => switchMode("search")}
            />
            <ModeTab
              testID="discover-mode-explore"
              label="发现"
              selected={mode() === "explore"}
              onPress={() => switchMode("explore")}
            />
            <ModeTab
              testID="discover-mode-rss"
              label="订阅"
              selected={mode() === "rss"}
              onPress={() => switchMode("rss")}
            />
          </View>

          <If when={mode() === "search"}>
            <View
              role="search"
              class="flex-row items-center gap-1.5 rounded-xl bg-muted pl-2.5 pr-2"
              style={{ minHeight: 42 }}
            >
              <View
                testID="discover-search-submit"
                role="button"
                accessibilityLabel="搜索"
                disabled={!available}
                onPress={() => void search()}
                hitSlop={8}
                class="items-center justify-center rounded-full p-1.5 active:opacity-60 disabled:opacity-40"
              >
                <Image
                  src={searchIcon}
                  accessibilityElementsHidden
                  style={{ width: 17, height: 17, tintColor: token("muted-foreground") }}
                  fadeDuration={0}
                />
              </View>
              <Input
                testID="discover-search-input"
                value={query()}
                placeholder="搜索书名或作者"
                returnKeyType="search"
                onChange={(event) => query.set(event.value)}
                onSubmit={() => void search()}
                class="flex-1 bg-transparent py-2 text-sm text-foreground"
              />
              <View
                testID="discover-exact"
                role="button"
                accessibilityLabel="精确匹配"
                accessibilityState={{ checked: exactOnly() }}
                onPress={() => exactOnly.set(!exactOnly())}
                hitSlop={6}
                class="flex-row items-center gap-1 rounded-full active:opacity-60"
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderWidth: exactOnly() ? 0 : 1,
                  borderColor: token("border"),
                  backgroundColor: exactOnly() ? token("primary") : "transparent",
                }}
              >
                <If when={exactOnly()}>
                  <Image
                    src={checkIcon}
                    accessibilityElementsHidden
                    style={{ width: 11, height: 11, tintColor: token("primary-foreground") }}
                    fadeDuration={0}
                  />
                </If>
                <Text
                  class="text-xs font-medium"
                  style={{
                    color: exactOnly() ? token("primary-foreground") : token("muted-foreground"),
                  }}
                >
                  精确
                </Text>
              </View>
              <If when={searching()}>
                <IconButton
                  testID="discover-search-stop"
                  icon={stopIcon}
                  label={stopped() ? "正在停止" : "停止搜索"}
                  size={30}
                  iconSize={15}
                  tone="muted"
                  surface={{ backgroundColor: "transparent" }}
                  hitSlop={4}
                  disabled={stopped()}
                  onPress={stopSearch}
                />
              </If>
            </View>
          </If>

          <If when={mode() === "explore"}>
            <View class="flex-row gap-2">
              <PickerMenu
                testID="explore-source-menu"
                label="书源"
                value={exploreSourceId()}
                options={exploreSources().map((source) => ({
                  id: source.id,
                  label: source.name,
                }))}
                placeholder="没有可用书源"
                disabled={exploreSources().length === 0}
                onChange={(id) => {
                  const source = exploreSources().find((item) => item.id === id);
                  if (source) selectExploreSource(source);
                }}
              />
              <PickerMenu
                testID="explore-category-menu"
                label="分类"
                value={exploreCategoryUrl()}
                options={exploreCategories().map((category) => ({
                  id: category.url,
                  label: category.title,
                }))}
                placeholder="暂无分类"
                disabled={exploreCategories().length === 0}
                onChange={(url) => {
                  const category = exploreCategories().find((item) => item.url === url);
                  if (category) selectExploreCategory(category);
                }}
              />
            </View>
          </If>

          <If when={mode() === "rss"}>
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
          </If>
        </View>

        <If when={mode() === "search"}>
          <List
            keyboardDismissMode="interactive"
            viewport="parent"
            testID="discover-results"
            each={visibleHits()}
            keyExtractor={(hit, index) => `${hit.sourceId}:${hit.bookUrl}:${index}`}
            contentStyle={{ paddingHorizontal: 16, paddingBottom: 32, gap: 8 }}
            separator={<View style={{ height: 8 }} />}
            header={
              <If when={hits().length > 0 && searchNote().length > 0}>
                <View class="px-1 pb-2 pt-1">
                  <Text
                    testID="discover-search-note"
                    class="text-xs text-muted-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    {searchNote()}
                  </Text>
                </View>
              </If>
            }
            footer={
              <If when={hits().length > 0 && exactOnly() && visibleHits().length === 0}>
                <EmptyState
                  testID="discover-exact-empty"
                  style={{ paddingVertical: 32 }}
                  note="没有精确匹配书名或作者的结果，关闭「精确匹配」可查看全部"
                />
              </If>
            }
            empty={
              <EmptyState
                testID="discover-empty"
                style={{ paddingVertical: 40 }}
                note={
                  !available
                    ? "当前平台暂不支持书源引擎"
                    : searchNote() ||
                      (sources().length === 0
                        ? "还没有书源，点右上角加号导入"
                        : "搜索后会在这里列出结果")
                }
              />
            }
          >
            {(hit, index) => (
              <SearchHitCard
                hit={hit()}
                testID={`discover-result-${index()}`}
                onPress={() => props.onOpenDetail(hit())}
              />
            )}
          </List>
        </If>

        <If when={mode() === "explore"}>
          <List
            keyboardDismissMode="interactive"
            viewport="parent"
            testID="discover-explore-results"
            each={exploreHits()}
            keyExtractor={(hit, index) => `${hit.sourceId}:${hit.bookUrl}:${index}`}
            contentStyle={{ paddingHorizontal: 16, paddingBottom: 32, gap: 8 }}
            onLoadMore={loadMoreExplore}
            separator={<View style={{ height: 8 }} />}
            header={
              <If when={exploreHits().length > 0 && exploreNote().length > 0}>
                <View class="px-1 pb-2 pt-1">
                  <Text
                    testID="discover-explore-note"
                    class="text-xs text-muted-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    {exploreNote()}
                  </Text>
                </View>
              </If>
            }
            footer={
              <If when={exploreHits().length > 0}>
                <View class="items-center py-3">
                  <Text class="text-xs text-muted-foreground">
                    {exploreBusy()
                      ? "正在加载…"
                      : exploreHasMore()
                        ? "继续上滑加载更多"
                        : "没有更多了"}
                  </Text>
                </View>
              </If>
            }
            empty={
              <EmptyState
                testID="discover-explore-empty"
                style={{ paddingVertical: 40 }}
                note={
                  exploreBusy()
                    ? "正在加载…"
                    : exploreNote() ||
                      (exploreSources().length === 0
                        ? "没有启用的书源带发现页"
                        : "选择上面的分类加载书籍")
                }
              />
            }
          >
            {(hit, index) => (
              <SearchHitCard
                hit={hit()}
                testID={`discover-explore-result-${index()}`}
                onPress={() => props.onOpenDetail(hit())}
              />
            )}
          </List>
        </If>

        <If when={mode() === "rss"}>
          <List
            keyboardDismissMode="interactive"
            viewport="parent"
            testID="discover-rss-results"
            each={rssArticles()}
            keyExtractor={(article, index) => `${article.link}:${index}`}
            contentStyle={{ paddingHorizontal: 16, paddingBottom: 32, gap: 8 }}
            onLoadMore={loadMoreRss}
            separator={<View style={{ height: 8 }} />}
            header={
              <If when={rssArticles().length > 0 && rssNote().length > 0}>
                <View class="px-1 pb-2 pt-1">
                  <Text
                    testID="discover-rss-note"
                    class="text-xs text-muted-foreground"
                    style={{ numberOfLines: 1 }}
                  >
                    {rssNote()}
                  </Text>
                </View>
              </If>
            }
            footer={
              <If when={rssArticles().length > 0}>
                <View class="items-center py-3">
                  <Text class="text-xs text-muted-foreground">
                    {rssBusy()
                      ? "正在加载…"
                      : rssNextUrl().length > 0
                        ? "继续上滑加载更多"
                        : "没有更多了"}
                  </Text>
                </View>
              </If>
            }
            empty={
              <EmptyState
                testID="discover-rss-empty"
                style={{ paddingVertical: 40 }}
                note={
                  rssBusy()
                    ? "正在加载…"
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
                  const source = rssSource();
                  if (source) void openArticle(source, article());
                }}
              />
            )}
          </List>
        </If>

        </Scroll>

        <SourceImportDialog
          open={importOpen}
          onOpenChange={(open) => importOpen.set(open)}
          onImported={() => void reloadSources()}
        />

        <SourceManageDialog
          open={manageOpen}
          sources={sources}
          rssSources={rssSources}
          onOpenChange={(open) => manageOpen.set(open)}
          onSourcesChange={(list) => sources.set(list)}
          onRssSourcesChange={(list) => rssSources.set(list)}
        />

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
                    openWeb(article.link, article.title || "文章");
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
