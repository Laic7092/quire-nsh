import {
  Clipboard,
  computed,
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
import {
  MenuButton,
  type MenuButtonItem,
} from "nsh/base";

import pagesIcon from "./icons/pages.svg";
import searchIcon from "./icons/search.svg";
import { SearchHitCard } from "./discover/cards";
import { ListNote, LoadMoreFooter } from "./discover/ListStatus";
import { categoriesFor, loadExplorePage } from "./legado/explore";
import {
  loadRssSources,
  loadSources,
  seedSourceVariable,
  sourceNeedsSession,
  sourceRequirementLabels,
  sourceTypeOf,
  sourcesRevision,
} from "./legado/sources";
import type {
  BookSourceEntry,
  ExploreCategory,
  RssSourceEntry,
  SourceSearchHit,
} from "./legado/types";
import { messageOf } from "./theme";
import { EmptyState } from "./ui/EmptyState";
import { IconButton } from "./ui/IconButton";
import { LoadingBar } from "./ui/Loading";
import { Page } from "./ui/Page";
import { TextButton } from "./ui/TextButton";
import { ICON_SIZE, TAB_PAGE_BOTTOM, touchHitSlop, touchTargetSize } from "./ui/tokens";
import { SourceSessionDialog } from "./discover/SourceSessionDialog";

export interface DiscoverPageProps {
  onOpenDetail: (hit: SourceSearchHit) => void;
  onOpenSearch: () => void;
}

type SourceGroupId = "text" | "comic" | "audio" | "video" | "download" | "unsupported";

const SOURCE_GROUPS: { id: SourceGroupId; label: string }[] = [
  { id: "text", label: "书籍源" },
  { id: "comic", label: "漫画源" },
  { id: "audio", label: "音频源" },
  { id: "video", label: "视频源" },
  { id: "download", label: "文件下载源" },
  { id: "unsupported", label: "其他源" },
];

function sourceGroupOf(source: BookSourceEntry): SourceGroupId {
  const type = sourceTypeOf(source);
  if (type === 1) return "audio";
  if (type === 2) return "comic";
  if (type === 3) return "download";
  if (type === 4) return "video";
  if (type !== 0) return "unsupported";
  return "text";
}

export function DiscoverPage(props: DiscoverPageProps) {
  const sources = signal<BookSourceEntry[]>([]);
  const rssSources = signal<RssSourceEntry[]>([]);
  const exploreSourceId = signal("");
  const exploreCategoryUrl = signal("");
  const exploreHits = signal<SourceSearchHit[]>([]);
  const explorePage = signal(1);
  const exploreBusy = signal(false);
  const exploreNote = signal("");
  const exploreError = signal("");
  const exploreHasMore = signal(true);
  const sessionOpen = signal(false);
  const sessionSource = signal<BookSourceEntry | null>(null);
  const refreshing = signal(false);
  let exploreSeq = 0;
  let cancelled = false;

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
  const subtitle = computed(() => {
    const source = exploreSource();
    const category = exploreCategories().find((item) => item.url === exploreCategoryUrl());
    if (source && category) return `${source.name} · ${category.title}`;
    return "";
  });
  const sessionLabels = computed(() => {
    const source = exploreSource();
    return source ? sourceRequirementLabels(source) : [];
  });
  const exploreRequiresSession = computed(() => {
    const source = exploreSource();
    return !!source && sourceNeedsSession(source);
  });

  effect(() => {
    cancelled = false;
    void sourcesRevision();
    void reloadSources();
    return () => {
      cancelled = true;
    };
  });

  async function reloadSources() {
    const [bookList, rssList] = await Promise.all([loadSources(), loadRssSources()]);
    if (cancelled) return;
    sources.set(bookList);
    rssSources.set(rssList);
    for (const source of bookList) void seedSourceVariable(source);
    await startExplore();
  }

  async function startExplore() {
    const list = exploreSources();
    if (list.length === 0) {
      exploreHits.set([]);
      exploreError.set("");
      exploreNote.set(
        sources().length === 0 ? "还没有书源" : "没有可用的书源",
      );
      return;
    }
    const source = list.find((item) => item.id === exploreSourceId()) ?? list[0];
    exploreSourceId.set(source.id);
    const cats = categoriesFor(source);
    const category = cats.find((item) => item.url === exploreCategoryUrl()) ?? cats[0];
    if (!category) {
      exploreHits.set([]);
      exploreNote.set("这个书源没有分类");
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
    if (page === 1) exploreError.set("");
    try {
      const list = await loadExplorePage(source, category, page);
      if (seq !== exploreSeq || cancelled) return;
      exploreError.set("");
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
      if (seq !== exploreSeq || cancelled) return;
      if (page === 1) exploreHits.set([]);
      exploreError.set(messageOf(error));
      exploreNote.set("");
    } finally {
      if (seq === exploreSeq) exploreBusy.set(false);
    }
  }

  function selectExploreSource(source: BookSourceEntry) {
    exploreSourceId.set(source.id);
    exploreError.set("");
    const category = categoriesFor(source)[0];
    if (!category) {
      exploreHits.set([]);
      exploreNote.set("这个书源没有分类");
      return;
    }
    exploreHits.set([]);
    exploreCategoryUrl.set(category.url);
    void loadExplore(source, category, 1);
  }

  function selectExploreCategory(category: ExploreCategory) {
    const source = exploreSource();
    if (!source) return;
    exploreHits.set([]);
    exploreCategoryUrl.set(category.url);
    void loadExplore(source, category, 1);
  }

  function openSourceSession(source: BookSourceEntry | null) {
    if (!source) return;
    sessionSource.set(source);
    sessionOpen.set(true);
  }

  function retryExplore() {
    const source = exploreSource();
    const category = exploreCategories().find((item) => item.url === exploreCategoryUrl());
    if (!source || !category) return;
    exploreHits.set([]);
    void loadExplore(source, category, 1);
  }

  function loadMoreExplore() {
    const source = exploreSource();
    const category = exploreCategories().find((item) => item.url === exploreCategoryUrl());
    if (!source || !category || exploreBusy() || !exploreHasMore()) return;
    void loadExplore(source, category, explorePage() + 1);
  }

  async function refreshExplore() {
    if (refreshing()) return;
    refreshing.set(true);
    try {
      await startExplore();
    } finally {
      refreshing.set(false);
    }
  }

  function handleHitAction(id: string, hit: SourceSearchHit) {
    if (id === "open") {
      props.onOpenDetail(hit);
    } else if (id === "copyTitle") {
      void Clipboard.writeText(hit.name).catch(() => {});
    } else if (id === "copyUrl") {
      void Clipboard.writeText(hit.bookUrl).catch(() => {});
    }
  }

  const headerActions = (
    <View class="flex-row items-center gap-1">
      <IconButton
        testID="discover-search-open"
        icon={searchIcon}
        label="搜索"
        onPress={props.onOpenSearch}
      />
    </View>
  );

  const iosHeaderItems = (): HeaderItem[] => [
    {
      key: "discover-search-open",
      symbol: "magnifyingglass",
      label: "搜索",
      onPress: props.onOpenSearch,
    },
  ];

  const chooseExploreSource = (id: string) => {
    const source = exploreSources().find((item) => item.id === id);
    if (source) selectExploreSource(source);
  };

  const sourceMenuItems = (): MenuButtonItem[] =>
    SOURCE_GROUPS.flatMap((group) => {
      const items = exploreSources()
        .filter((source) => sourceGroupOf(source) === group.id)
        .map((source) => ({
          id: source.id,
          label: source.name,
          checked: source.id === exploreSourceId(),
        }));
      if (items.length === 0) return [];
      return [{ id: `source-group-${group.id}`, label: group.label, inline: true, items }];
    });

  const sourceHeaderButton = (
    <MenuButton
      testID="explore-source-menu"
      items={sourceMenuItems()}
      title="选择书源"
      accessibilityLabel={
        exploreSource() ? `选择书源：${exploreSource()?.name ?? ""}` : "选择书源"
      }
      disabled={exploreSources().length === 0}
      onSelect={(event) => chooseExploreSource(event.id)}
      class="items-center justify-center rounded-full active:opacity-70"
      style={{ width: touchTargetSize(), height: touchTargetSize() }}
    >
      <Image
        src={pagesIcon}
        accessibilityElementsHidden
        style={{ width: ICON_SIZE.lg, height: ICON_SIZE.lg, tintColor: token("foreground") }}
        fadeDuration={0}
      />
    </MenuButton>
  );

  const iosHeaderLeftItems = (): HeaderItem[] => [
    {
      key: "explore-source-menu",
      symbol: "books.vertical",
      label: exploreSource() ? `选择书源：${exploreSource()?.name ?? ""}` : "选择书源",
      disabled: exploreSources().length === 0,
      menu: SOURCE_GROUPS.flatMap((group) => {
        const items = exploreSources()
          .filter((source) => sourceGroupOf(source) === group.id)
          .map((source) => ({
            label: source.name,
            checked: source.id === exploreSourceId(),
            onSelect: () => selectExploreSource(source),
          }));
        if (items.length === 0) return [];
        return [{ label: group.label, inline: true, submenu: items }];
      }),
    },
  ];

  return (
    <Page
      title="发现"
      largeTitle={false}
      animation="none"
      iosHeaderLeftItems={iosHeaderLeftItems()}
      iosHeaderItems={iosHeaderItems()}
      leading={sourceHeaderButton}
      actions={headerActions}
      desktopSubtitle={subtitle}
    >
      <View class="flex-1 bg-background" testID="discover-page">
        <List
          keyboardDismissMode="interactive"
          class="flex-1"
          testID="discover-explore-results"
          each={exploreHits()}
          keyExtractor={(hit, index) => `${hit.sourceId}:${hit.bookUrl}:${index}`}
          refreshing={refreshing()}
          onRefresh={() => void refreshExplore()}
          contentStyle={{
            paddingBottom: TAB_PAGE_BOTTOM + safeArea().bottom,
          }}
          onLoadMore={loadMoreExplore}
          separator={<View class="mx-4 h-px bg-border" />}
          header={
            <View class="gap-1.5">
              <View class="px-4 py-2">
                <Scroll horizontal scrollbar={false} class="w-full">
                  <View class="flex-row items-center gap-2">
                    <Each of={exploreCategories()} key={(category) => category.url}>
                      {(category) => (
                        <View
                          testID={`discover-category-${category().url}`}
                          role="button"
                          accessibilityLabel={category().title}
                          accessibilityState={{
                            selected: category().url === exploreCategoryUrl(),
                          }}
                          onPress={() => selectExploreCategory(category())}
                          hitSlop={touchHitSlop(32)}
                          class="rounded-full px-3 py-1.5 active:opacity-70 hover:opacity-85"
                          style={{
                            backgroundColor:
                              category().url === exploreCategoryUrl()
                                ? token("primary")
                                : token("muted"),
                          }}
                        >
                          <Text
                            class={`text-sm ${category().url === exploreCategoryUrl() ? "font-semibold" : "font-medium"}`}
                            style={{
                              color:
                                category().url === exploreCategoryUrl()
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
              </View>
              <If when={sessionLabels().length > 0}>
                <View
                  testID="discover-session-banner"
                  class="mx-4 mb-1 flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-2"
                >
                  <View class="flex-1 gap-0.5">
                    <Text class="text-xs font-medium text-foreground">需要额外处理</Text>
                    <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {`此源需要：${sessionLabels().join(" / ")}`}
                    </Text>
                  </View>
                  <TextButton
                    testID="discover-session-configure"
                    label="配置"
                    color={token("primary")}
                    onPress={() => openSourceSession(exploreSource())}
                  />
                </View>
              </If>
              <ListNote
                testID="discover-explore-note"
                note={exploreNote}
                busy={exploreBusy}
                hasItems={() => exploreHits().length > 0}
                loadingLabel="正在加载"
              />
            </View>
          }
          footer={
            <LoadMoreFooter
              visible={() => exploreHits().length > 0}
              busy={exploreBusy}
              hasMore={exploreHasMore}
            />
          }
          empty={
            <If
              when={exploreError().length > 0}
              else={
                <EmptyState
                  testID="discover-explore-empty"
                  style={{ paddingVertical: 40 }}
                  action={
                    <If when={exploreBusy()}>
                      <LoadingBar label="正在加载" width={140} />
                    </If>
                  }
                  note={
                    exploreBusy()
                      ? exploreNote() || "正在加载…"
                      : exploreNote() ||
                        (exploreSources().length === 0 ? "没有可用的书源" : undefined)
                  }
                />
              }
            >
              <EmptyState
                testID="discover-explore-empty"
                style={{ paddingVertical: 32 }}
                title={`${exploreSource()?.name || "书源"} 加载失败`}
                note={exploreError()}
                action={
                  <View class="items-center gap-3 px-2">
                    <If when={sessionLabels().length > 0}>
                      <View class="rounded-xl border border-border bg-card px-3 py-2">
                        <Text class="text-center text-xs text-muted-foreground">
                          {`此源需要处理：${sessionLabels().join(" / ")}`}
                        </Text>
                      </View>
                    </If>
                    <View class="flex-row flex-wrap items-center justify-center gap-2">
                      <If when={exploreRequiresSession()}>
                        <TextButton
                          testID="discover-explore-session"
                          label="配置登录 / 变量"
                          color={token("primary")}
                          onPress={() => openSourceSession(exploreSource())}
                        />
                      </If>
                      <TextButton
                        testID="discover-explore-retry"
                        label="重试"
                        color={token("muted-foreground")}
                        onPress={retryExplore}
                      />
                    </View>
                  </View>
                }
              />
            </If>
          }
        >
          {(hit, index) => (
            <SearchHitCard
              hit={hit()}
              testID={`discover-explore-result-${index()}`}
              onPress={() => {
                props.onOpenDetail(hit());
              }}
              onAction={handleHitAction}
            />
          )}
        </List>
        <SourceSessionDialog
          open={sessionOpen}
          source={sessionSource}
          onOpenChange={(open) => sessionOpen.set(open)}
          onSaved={(list) => {
            sources.set(list as BookSourceEntry[]);
            const saved = list.find((item) => item.id === exploreSourceId());
            if (saved && exploreError()) {
              const source = saved as BookSourceEntry;
              const category = categoriesFor(source).find(
                (item) => item.url === exploreCategoryUrl(),
              );
              if (category) {
                exploreHits.set([]);
                void loadExplore(source, category, 1);
              }
            }
          }}
        />
      </View>
    </Page>
  );
}
