import {
  Clipboard,
  computed,
  effect,
  Image,
  Keyboard,
  List,
  safeAreaInsets,
  signal,
  Text,
  token,
  View,
} from "nsh";
import { Input, Progress } from "nsh/base";
import checkIcon from "../icons/check.svg";
import closeIcon from "../icons/close.svg";
import searchIcon from "../icons/search.svg";
import stopIcon from "../icons/stop.svg";
import { engineAvailable } from "../legado/engine";
import {
  cancelSearch,
  normalizeSearchText,
  rankSearchHits,
  searchSources,
} from "../legado/search";
import { loadSources, seedSourceVariable } from "../legado/sources";
import type { BookSourceEntry, SourceSearchHit } from "../legado/types";
import { messageOf } from "../theme";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { Page } from "../ui/Page";
import {
  hapticImpact,
  hapticSelection,
  SearchHitCard,
} from "./cards";

export interface SearchPageProps {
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
  const searching = signal(false);
  const stopped = signal(false);
  const refreshing = signal(false);
  const hits = signal<SourceSearchHit[]>([]);
  const searchNote = signal("");
  let cancelled = false;

  const rankedHits = computed(() => rankSearchHits(hits(), searchedQuery()));
  const visibleHits = computed(() => {
    const list = rankedHits();
    if (!exactOnly()) return list;
    const key = normalizeSearchText(searchedQuery());
    return list.filter((hit) => isExactHit(hit, key));
  });

  effect(() => {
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

  return (
    <Page
      title="搜索"
      largeTitle={false}
      testID="discover-search-page"
      desktopBack={{ label: "返回发现", testID: "discover-search-back", onPress: props.onBack }}
      desktopSubtitle="搜索网络书源"
    >
      <View class="flex-1 bg-background">
        <View class="px-4 pb-1.5 pt-1">
          <View class="flex-row items-center gap-2">
            <View
              role="search"
              class="flex-1 flex-row items-center gap-1 rounded-lg bg-muted pl-2 pr-1"
              style={{ minHeight: 36 }}
            >
              <View
                testID="discover-search-submit"
                role="button"
                accessibilityLabel="搜索"
                disabled={!available}
                onPress={() => void search()}
                hitSlop={8}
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
                testID="discover-search-input"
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
              <View
                testID="discover-exact"
                role="checkbox"
                accessibilityLabel="精确匹配"
                accessibilityState={{ checked: exactOnly() }}
                onPress={() => {
                  hapticSelection();
                  exactOnly.set(!exactOnly());
                }}
                hitSlop={6}
                class="flex-row items-center gap-1 rounded-full active:opacity-60"
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  borderWidth: exactOnly() ? 0 : 1,
                  borderColor: token("border"),
                  backgroundColor: exactOnly() ? token("primary") : "transparent",
                }}
              >
                <If when={exactOnly()}>
                  <Image
                    src={checkIcon}
                    accessibilityElementsHidden
                    style={{ width: 10, height: 10, tintColor: token("primary-foreground") }}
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
              <If when={query().length > 0}>
                <IconButton
                  testID="discover-search-clear"
                  icon={closeIcon}
                  label="清除搜索"
                  size={26}
                  iconSize={12}
                  tone="muted"
                  surface={{ backgroundColor: "transparent" }}
                  hitSlop={4}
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
                  hitSlop={4}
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
                class="px-1 text-sm text-primary active:opacity-60"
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
          contentStyle={{ paddingBottom: insets().bottom + 32 }}
          separator={<View class="ml-20 h-px bg-border" />}
          header={
            <If when={(hits().length > 0 || searching()) && searchNote().length > 0}>
              <View class="gap-1.5 px-4 pb-2 pt-1">
                <Text
                  testID="discover-search-note"
                  class="text-xs text-muted-foreground"
                  style={{ numberOfLines: 1 }}
                >
                  {searchNote()}
                </Text>
                <If when={searching()}>
                  <Progress
                    indeterminate
                    accessibilityLabel="正在搜索"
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
              action={
                <If when={searching()}>
                  <Progress
                    indeterminate
                    accessibilityLabel="正在搜索"
                    style={{ height: 3, width: 140 }}
                    trackStyle={{ height: 3, borderRadius: 2, backgroundColor: token("muted") }}
                    indicatorClass="w-1/3 animate-pulse"
                    indicatorStyle={{ height: 3, borderRadius: 2, backgroundColor: token("primary") }}
                  />
                </If>
              }
              note={
                !available
                  ? "当前平台暂不支持书源引擎"
                  : searchNote() ||
                    (sources().length === 0
                      ? "还没有书源，回到发现页打开菜单导入"
                      : "输入书名或作者开始搜索")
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
