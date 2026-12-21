import {
  Clipboard,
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
import {
  Menu,
  MenuButton,
  MenuItem,
  type MenuButtonItem,
} from "nsh/base";
import type { MenuItem as SystemMenuItem } from "nsh/desktop";
import filterIcon from "./icons/filter.svg";
import moreIcon from "./icons/more.svg";
import searchIcon from "./icons/search.svg";
import { MENU_POPUP, SearchHitCard } from "./discover/cards";
import { ListNote, LoadMoreFooter } from "./discover/ListStatus";
import { hapticImpact, hapticSelection } from "./ui/haptics";
import { SourceImportDialog } from "./discover/SourceImportDialog";
import { SourceManageDialog } from "./discover/SourceManageDialog";
import { categoriesFor, loadExplorePage } from "./legado/explore";
import {
  loadRssSources,
  loadSources,
  seedSourceVariable,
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
import { isMobile } from "./ui/surface";

export interface DiscoverPageProps {
  onOpenDetail: (hit: SourceSearchHit) => void;
  onOpenSearch: () => void;
  onOpenRss: () => void;
}

const MORE_ITEMS = [
  { id: "rss", label: "订阅", icon: "newspaper" },
  { id: "manage", label: "管理书源", icon: "list.bullet.rectangle" },
  { id: "import", label: "导入书源", icon: "plus" },
] as const;

function moreMenuItems(): MenuButtonItem[] {
  return MORE_ITEMS.map((item) => ({ ...item }));
}

function nativeMoreMenuItems(
  onOpenRss: () => void,
  onManage: () => void,
  onImport: () => void,
): SystemMenuItem[] {
  const actions = { rss: onOpenRss, manage: onManage, import: onImport };
  return MORE_ITEMS.map((item) => ({
    label: item.label,
    symbol: item.icon,
    onSelect: actions[item.id],
  }));
}

function MoreMenu(props: {
  onOpenRss: () => void;
  onManage: () => void;
  onImport: () => void;
}) {
  const actions: Record<string, () => void> = {
    rss: props.onOpenRss,
    manage: props.onManage,
    import: props.onImport,
  };
  const choose = (id: string) => actions[id]?.();

  const trigger = (
    <View
      class="items-center justify-center rounded-full active:opacity-70"
      style={{ width: 44, height: 44, borderRadius: 22 }}
    >
      <Image
        src={moreIcon}
        accessibilityElementsHidden
        style={{ width: 22, height: 22, tintColor: token("foreground") }}
        fadeDuration={0}
      />
    </View>
  );

  if (isMobile()) {
    return (
      <MenuButton
        testID="discover-more"
        items={moreMenuItems()}
        title="发现"
        accessibilityLabel="更多"
        onSelect={(event) => choose(event.id)}
      >
        {trigger}
      </MenuButton>
    );
  }

  return (
    <Menu trigger={trigger} popupClass={MENU_POPUP}>
      <Each of={MORE_ITEMS} key={(item) => item.id}>
        {(item) => (
          <MenuItem onSelect={actions[item().id]} class="rounded-lg px-3 py-2 active:bg-muted">
            <Text class="text-sm text-foreground">{item().label}</Text>
          </MenuItem>
        )}
      </Each>
    </Menu>
  );
}

export function DiscoverPage(props: DiscoverPageProps) {
  const insets = safeAreaInsets();
  const sources = signal<BookSourceEntry[]>([]);
  const rssSources = signal<RssSourceEntry[]>([]);
  const exploreSourceId = signal("");
  const exploreCategoryUrl = signal("");
  const exploreHits = signal<SourceSearchHit[]>([]);
  const explorePage = signal(1);
  const exploreBusy = signal(false);
  const exploreNote = signal("");
  const exploreHasMore = signal(true);
  const refreshing = signal(false);
  const importOpen = signal(false);
  const manageOpen = signal(false);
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
    return "发现书源分类";
  });

  effect(() => {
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
      exploreNote.set(
        sources().length === 0
          ? "还没有书源，点右上角菜单选择「导入书源」"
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
      if (seq !== exploreSeq || cancelled) return;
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
      exploreNote.set(messageOf(error));
    } finally {
      if (seq === exploreSeq) exploreBusy.set(false);
    }
  }

  function selectExploreSource(source: BookSourceEntry) {
    hapticSelection();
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
    hapticSelection();
    exploreCategoryUrl.set(category.url);
    void loadExplore(source, category, 1);
  }

  function loadMoreExplore() {
    const source = exploreSource();
    const category = exploreCategories().find((item) => item.url === exploreCategoryUrl());
    if (!source || !category || exploreBusy() || !exploreHasMore()) return;
    hapticImpact();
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
      hapticImpact();
      props.onOpenDetail(hit);
    } else if (id === "copyTitle") {
      hapticImpact();
      void Clipboard.writeText(hit.name).catch(() => {});
    } else if (id === "copyUrl") {
      hapticImpact();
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
      <MoreMenu
        onOpenRss={() => {
          hapticSelection();
          props.onOpenRss();
        }}
        onManage={() => manageOpen.set(true)}
        onImport={() => importOpen.set(true)}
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
    {
      key: "discover-more",
      symbol: "ellipsis.circle",
      label: "更多",
      menu: nativeMoreMenuItems(
        props.onOpenRss,
        () => manageOpen.set(true),
        () => importOpen.set(true),
      ),
    },
  ];

  const chooseExploreSource = (id: string) => {
    const source = exploreSources().find((item) => item.id === id);
    if (source) selectExploreSource(source);
  };

  const sourceMenuItems = (): MenuButtonItem[] =>
    exploreSources().map((source) => ({
      id: source.id,
      label: source.name,
      checked: source.id === exploreSourceId(),
    }));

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
      style={{ width: 44, height: 44, borderRadius: 22 }}
    >
      <Image
        src={filterIcon}
        accessibilityElementsHidden
        style={{ width: 22, height: 22, tintColor: token("foreground") }}
        fadeDuration={0}
      />
    </MenuButton>
  );

  const iosHeaderLeftItems = (): HeaderItem[] => [
    {
      key: "explore-source-menu",
      symbol: "line.3.horizontal.decrease",
      label: exploreSource() ? `选择书源：${exploreSource()?.name ?? ""}` : "选择书源",
      disabled: exploreSources().length === 0,
      menu: exploreSources().map((source) => ({
        label: source.name,
        checked: source.id === exploreSourceId(),
        onSelect: () => selectExploreSource(source),
      })),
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
          contentStyle={{ paddingBottom: insets().bottom + 32 }}
          onLoadMore={loadMoreExplore}
          separator={<View class="ml-20 h-px bg-border" />}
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
                          class="rounded-full px-3 py-1.5 active:opacity-70"
                          style={{
                            backgroundColor:
                              category().url === exploreCategoryUrl()
                                ? token("primary")
                                : token("muted"),
                          }}
                        >
                          <Text
                            class="text-sm font-medium"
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
              onPress={() => {
                hapticImpact();
                props.onOpenDetail(hit());
              }}
              onAction={handleHitAction}
            />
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
          rssSources={rssSources}
          onOpenChange={(open) => manageOpen.set(open)}
          onSourcesChange={(list) => {
            sources.set(list);
            void startExplore();
          }}
          onRssSourcesChange={(list) => rssSources.set(list)}
        />
      </View>
    </Page>
  );
}
