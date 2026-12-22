import {
  Clipboard,
  computed,
  effect,
  Image,
  Keyboard,
  keymap,
  List,
  safeAreaInsets,
  signal,
  Text,
  token,
  View,
  type Accessor,
  type HeaderItem,
  type InputRef,
} from "nsh";
import { Input, MenuButton, type MenuButtonItem } from "nsh/base";
import type { MenuItem as SystemMenuItem } from "nsh/desktop";
import closeIcon from "../icons/close.svg";
import filterIcon from "../icons/filter.svg";
import searchIcon from "../icons/search.svg";
import { findDuplicateBook } from "../dedupe";
import stopIcon from "../icons/stop.svg";
import { engineAvailable } from "../legado/engine";
import {
  cancelSearch,
  normalizeSearchText,
  rankSearchHits,
  searchSources,
} from "../legado/search";
import { loadSources, seedSourceVariable, sourcesRevision } from "../legado/sources";
import type { BookSourceEntry, SourceSearchHit } from "../legado/types";
import { messageOf } from "../theme";
import { EmptyState } from "../ui/EmptyState";
import { hapticImpact, hapticSelection } from "../ui/haptics";
import { IconButton } from "../ui/IconButton";
import { LoadingBar } from "../ui/Loading";
import { Page } from "../ui/Page";
import { isMobile } from "../ui/surface";
import { ICON_SIZE, KEYBOARD_INSET, touchHitSlop, touchRowClass, touchTargetSize } from "../ui/tokens";
import type { BookMeta } from "../types";
import { SearchHitCard } from "./cards";
import { ListNote } from "./ListStatus";

export interface SearchPageProps {
  books: Accessor<BookMeta[]>;
  onOpenDetail: (hit: SourceSearchHit) => void;
  onBack: () => void;
}

function isExactHit(hit: SourceSearchHit, normalizedQuery: string): boolean {
  if (!normalizedQuery) return false;
  return (
    normalizeSearchText(hit.name) === normalizedQuery ||
    normalizeSearchText(hit.author) === normalizedQuery
  );
}

export function SearchPage(props: SearchPageProps) {
  const insets = safeAreaInsets();
  const available = engineAvailable();
  const sources = signal<BookSourceEntry[]>([]);
  const query = signal("");
  const searchFocused = signal(false);
  const searchedQuery = signal("");
  const exactOnly = signal(false);
  const matchScope = signal<"all" | "title" | "author">("all");
  const coverOnly = signal(false);
  const hideAdded = signal(false);
  const searching = signal(false);
  const stopped = signal(false);
  const refreshing = signal(false);
  const hits = signal<SourceSearchHit[]>([]);
  const searchNote = signal("");
  let cancelled = false;
  let searchInput: InputRef | undefined;

  const rankedHits = computed(() => rankSearchHits(hits(), searchedQuery()));
  const filtersActive = computed(
    () =>
      exactOnly() ||
      matchScope() !== "all" ||
      coverOnly() ||
      hideAdded(),
  );
  const visibleHits = computed(() => {
    const key = normalizeSearchText(searchedQuery());
    const scope = matchScope();
    let list = rankedHits();
    if (exactOnly()) {
      if (scope === "title") {
        list = list.filter((hit) => normalizeSearchText(hit.name) === key);
      } else if (scope === "author") {
        list = list.filter((hit) => normalizeSearchText(hit.author) === key);
      } else {
        list = list.filter((hit) => isExactHit(hit, key));
      }
    } else if (key) {
      if (scope === "title") {
        list = list.filter((hit) => normalizeSearchText(hit.name).includes(key));
      } else if (scope === "author") {
        list = list.filter((hit) => normalizeSearchText(hit.author).includes(key));
      }
    }
    if (coverOnly()) list = list.filter((hit) => !!hit.coverUrl);
    if (hideAdded()) {
      list = list.filter(
        (hit) =>
          !findDuplicateBook(props.books(), {
            title: hit.name,
            author: hit.author,
            online: { sourceId: hit.sourceId, bookUrl: hit.bookUrl },
          }),
      );
    }
    return list;
  });

  effect(() => keymap.bind("mod+f", () => searchInput?.focus()));

  effect(() => {
    cancelled = false;
    void sourcesRevision();
    void loadSources().then((list) => {
      if (cancelled) return;
      sources.set(list);
      for (const source of list) void seedSourceVariable(source);
    });
    return () => {
      cancelled = true;
      cancelSearch();
    };
  });

  function clearSearchInput() {
    query.set("");
    searchFocused.set(false);
    Keyboard.dismiss();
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
    hapticSelection();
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
    hapticImpact();
    stopped.set(true);
    cancelSearch();
  }

  async function refreshSearch() {
    if (refreshing()) return;
    refreshing.set(true);
    try {
      if (query().trim().length > 0) await search();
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

  const toggleExact = () => {
    hapticSelection();
    exactOnly.set(!exactOnly());
  };

  const setMatchScope = (scope: "all" | "title" | "author") => {
    hapticSelection();
    matchScope.set(scope);
  };

  const toggleCoverOnly = () => {
    hapticSelection();
    coverOnly.set(!coverOnly());
  };

  const toggleHideAdded = () => {
    hapticSelection();
    hideAdded.set(!hideAdded());
  };

  const chooseFilter = (id: string) => {
    if (id === "exact") toggleExact();
    else if (id === "scope-all") setMatchScope("all");
    else if (id === "scope-title") setMatchScope("title");
    else if (id === "scope-author") setMatchScope("author");
    else if (id === "cover") toggleCoverOnly();
    else if (id === "hide") toggleHideAdded();
  };

  const filterItems = (): MenuButtonItem[] => [
    {
      id: "exact",
      label: "精确匹配",
      checked: exactOnly(),
    },
    {
      id: "scope",
      label: "匹配范围",
      inline: true,
      singleSelection: true,
      items: [
        {
          id: "scope-all",
          label: "书名或作者",
          checked: matchScope() === "all",
        },
        {
          id: "scope-title",
          label: "仅书名",
          checked: matchScope() === "title",
        },
        {
          id: "scope-author",
          label: "仅作者",
          checked: matchScope() === "author",
        },
      ],
    },
    {
      id: "cover",
      label: "只看有封面",
      checked: coverOnly(),
    },
    {
      id: "hide",
      label: "隐藏已在书架",
      checked: hideAdded(),
    },
  ];

  const nativeFilterItems = (): SystemMenuItem[] => [
    {
      label: "精确匹配",
      checked: exactOnly(),
      onSelect: toggleExact,
    },
    {
      label: "匹配范围",
      inline: true,
      submenu: [
        {
          label: "书名或作者",
          checked: matchScope() === "all",
          onSelect: () => setMatchScope("all"),
        },
        {
          label: "仅书名",
          checked: matchScope() === "title",
          onSelect: () => setMatchScope("title"),
        },
        {
          label: "仅作者",
          checked: matchScope() === "author",
          onSelect: () => setMatchScope("author"),
        },
      ],
    },
    {
      label: "只看有封面",
      checked: coverOnly(),
      onSelect: toggleCoverOnly,
    },
    {
      label: "隐藏已在书架",
      checked: hideAdded(),
      onSelect: toggleHideAdded,
    },
  ];

  const filterButton = (
    <MenuButton
      testID="discover-exact"
      items={filterItems()}
      title="筛选"
      accessibilityLabel="筛选"
      onSelect={(event) => chooseFilter(event.id)}
      class="items-center justify-center rounded-full active:opacity-60"
      style={{ width: touchTargetSize(), height: touchTargetSize() }}
    >
      <Image
        src={filterIcon}
        accessibilityElementsHidden
        style={{
          width: ICON_SIZE.lg,
          height: ICON_SIZE.lg,
          tintColor: filtersActive() ? token("primary") : token("foreground"),
        }}
        fadeDuration={0}
      />
    </MenuButton>
  );

  const iosHeaderItems = (): HeaderItem[] => [
    {
      key: "discover-exact",
      symbol: filtersActive()
        ? "line.3.horizontal.decrease.circle.fill"
        : "line.3.horizontal.decrease.circle",
      label: filtersActive() ? "筛选：已启用" : "筛选",
      menu: nativeFilterItems(),
    },
  ];

  return (
    <Page
      title="搜索"
      largeTitle={false}
      testID="discover-search-page"
      iosHeaderItems={iosHeaderItems()}
      actions={filterButton}
      desktopBack={{ label: "返回发现", testID: "discover-search-back", onPress: props.onBack }}
    >
      <View class="flex-1 bg-background" style={{ paddingBottom: KEYBOARD_INSET }}>
        <View
          class="pb-1.5 pt-1"
          style={{
            paddingLeft: 16 + insets().left,
            paddingRight: 16 + insets().right,
          }}
        >
          <View class="flex-row items-center gap-2">
            <View
              role="search"
              class={`flex-1 flex-row items-center gap-1 rounded-lg bg-muted pl-2 pr-1 ${touchRowClass()}`}
            >
              <View
                testID="discover-search-submit"
                role="button"
                accessibilityLabel="搜索"
                disabled={!available}
                onPress={() => void search()}
                hitSlop={touchHitSlop(24, 8)}
                class="items-center justify-center rounded-full p-1 active:opacity-60 disabled:opacity-40"
              >
                <Image
                  src={searchIcon}
                  accessibilityElementsHidden
                  style={{ width: 16, height: 16, tintColor: token("muted-foreground") }}
                  fadeDuration={0}
                />
              </View>
              <Input
                ref={(ref) => {
                  searchInput = ref;
                }}
                autoFocus={!isMobile()}
                testID="discover-search-input"
                accessibilityLabel="搜索书名或作者"
                value={query()}
                placeholder="搜索书名或作者"
                returnKeyType="search"
                autoCapitalize="none"
                onFocus={() => searchFocused.set(true)}
                onBlur={() => searchFocused.set(false)}
                onChange={(event) => query.set(event.value)}
                onSubmit={() => void search()}
                class="flex-1 bg-transparent py-1.5 text-sm text-foreground"
              />
              <If when={query().length > 0}>
                <IconButton
                  testID="discover-search-clear"
                  icon={closeIcon}
                  label="清除搜索"
                  size={26}
                  iconSize={12}
                  tone="muted"
                  surface={{ backgroundColor: "transparent" }}
                  onPress={() => query.set("")}
                />
              </If>
              <If when={searching()}>
                <IconButton
                  testID="discover-search-stop"
                  icon={stopIcon}
                  label={stopped() ? "正在停止" : "停止搜索"}
                  size={26}
                  iconSize={13}
                  tone="muted"
                  surface={{ backgroundColor: "transparent" }}
                  disabled={stopped()}
                  onPress={stopSearch}
                />
              </If>
            </View>
            <If when={searchFocused() || query().length > 0}>
              <Text
                testID="discover-search-cancel"
                role="button"
                accessibilityLabel="取消搜索"
                onPress={clearSearchInput}
                class={`${touchRowClass()} items-center px-1 text-sm text-primary active:opacity-60`}
                hitSlop={touchHitSlop(20)}
              >
                取消
              </Text>
            </If>
          </View>
        </View>

        <List
          keyboardDismissMode="interactive"
          class="flex-1"
          testID="discover-results"
          each={visibleHits()}
          keyExtractor={(hit, index) => `${hit.sourceId}:${hit.bookUrl}:${index}`}
          refreshing={refreshing()}
          onRefresh={() => void refreshSearch()}
          contentStyle={{
            paddingLeft: insets().left,
            paddingRight: insets().right,
            paddingBottom: insets().bottom + 32,
          }}
          separator={<View class="mx-4 h-px bg-border" />}
          header={
            <ListNote
              testID="discover-search-note"
              note={searchNote}
              busy={searching}
              hasItems={() => hits().length > 0}
              loadingLabel="正在搜索"
            />
          }
          footer={
            <If
              when={
                hits().length > 0 &&
                filtersActive() &&
                visibleHits().length === 0
              }
            >
              <EmptyState
                testID="discover-filter-empty"
                style={{ paddingVertical: 32 }}
                note="当前筛选没有匹配结果"
              />
            </If>
          }
          empty={
            <EmptyState
              testID="discover-empty"
              style={{ paddingVertical: 40 }}
              action={
                <If when={searching()}>
                  <LoadingBar label="正在搜索" width={140} />
                </If>
              }
              note={
                !available
                  ? "当前平台不支持书源引擎"
                  : searchNote() || (sources().length === 0 ? "还没有书源" : undefined)
              }
            />
          }
        >
          {(hit, index) => (
            <SearchHitCard
              hit={hit()}
              testID={`discover-result-${index()}`}
              onPress={() => {
                hapticImpact();
                props.onOpenDetail(hit());
              }}
              onAction={handleHitAction}
            />
          )}
        </List>
      </View>
    </Page>
  );
}
