import {
  colorScheme,
  computed,
  createAnimatedValue,
  effect,
  Image,
  Scroll,
  signal,
  Text,
  token,
  View,
  type Accessor,
  type ImageAsset,
} from "nsh";
import { Sheet } from "./ui/Sheet";
import arrowIcon from "./icons/arrow-forward.svg";
import globeIcon from "./icons/globe.svg";
import settingsIcon from "./icons/settings.svg";
import statsIcon from "./icons/stats.svg";
import syncIcon from "./icons/sync.svg";
import { ReaderSettingsPanel } from "./reader/ReaderSettings";
import { patchSettings } from "./settings";
import { emptyStats, formatCompact, loadStats, summarize } from "./stats";
import { greetingForNow } from "./statsModel";
import { PALETTES, resolveReaderTheme } from "./theme";
import type { BookMeta, ReaderSettings } from "./types";
import { Card } from "./ui/Card";
import { LargeTitleHeader, largeTitleHeaderHeight } from "./ui/LargeTitleHeader";
import { Page } from "./ui/Page";
import { glassSurface } from "./ui/surface";
import { TAB_BAR_INSET, TAB_PAGE_BOTTOM } from "./ui/tokens";

export interface MyPageProps {
  books: Accessor<BookMeta[]>;
  settings: Accessor<ReaderSettings>;
  syncSupported: boolean;
  onSettings: (settings: ReaderSettings) => void;
  onOpenStats: () => void;
  onOpenSync: () => void;
  onOpenSources: () => void;
}

interface MyEntry {
  id: string;
  label: string;
  note: string;
  icon: ImageAsset;
  testID: string;
  onPress: () => void;
}

function durationLabel(seconds: number): string {
  if (seconds <= 0) return "0 分";
  return formatCompact(seconds);
}

export function MyPage(props: MyPageProps) {
  const scroll = createAnimatedValue(0);
  const headerHeight = signal(largeTitleHeaderHeight());
  const settingsOpen = signal(false);
  const stats = signal(emptyStats());
  const palette = computed(() =>
    PALETTES[resolveReaderTheme(props.settings().theme, colorScheme())],
  );
  const summary = computed(() => summarize(stats()));
  const greeting = computed(() => greetingForNow());

  effect(() => {
    let active = true;
    void loadStats().then((next) => {
      if (active) stats.set(next);
    });
    const timer = setInterval(() => {
      void loadStats().then((next) => {
        if (active && next.updatedAt !== stats().updatedAt) stats.set(next);
      });
    }, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  });

  function updateHeaderHeight(height: number) {
    if (Math.abs(headerHeight() - height) > 0.5) headerHeight.set(height);
  }

  function changeSettings(patch: Partial<ReaderSettings>) {
    props.onSettings(patchSettings(props.settings(), patch));
  }

  const readingItems = (): MyEntry[] => [
    {
      id: "stats",
      label: "阅读统计",
      note: "时长、目标、成就与排行",
      icon: statsIcon,
      testID: "my-stats",
      onPress: () => props.onOpenStats(),
    },
    {
      id: "settings",
      label: "阅读设置",
      note: "字体、主题与翻页方式",
      icon: settingsIcon,
      testID: "my-settings",
      onPress: () => settingsOpen.set(true),
    },
  ];

  const dataItems = (): MyEntry[] => [
    {
      id: "sync",
      label: "同步与备份",
      note: props.syncSupported ? "WebDAV 云端同步与备份" : "当前平台暂不支持同步",
      icon: syncIcon,
      testID: "my-sync",
      onPress: () => props.onOpenSync(),
    },
    {
      id: "sources",
      label: "书源与订阅",
      note: "书源、订阅源与净化规则",
      icon: globeIcon,
      testID: "my-sources",
      onPress: () => props.onOpenSources(),
    },
  ];

  function renderGroup(title: string, items: MyEntry[]) {
    return (
      <View class="gap-2">
        <Text class="px-1 text-xs font-medium text-muted-foreground">{title}</Text>
        <Card class="overflow-hidden">
          <Each of={items} key={(item) => item.id}>
            {(item, index) => (
              <View>
                <If when={index() > 0}>
                  <View class="mx-4 h-px bg-border" />
                </If>
                <View
                  testID={item().testID}
                  role="button"
                  accessibilityLabel={item().label}
                  onPress={item().onPress}
                  class="flex-row items-center gap-3 px-4 py-3 active:bg-muted"
                >
                  <View
                    class="items-center justify-center"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 10,
                      backgroundColor: token("muted"),
                    }}
                  >
                    <Image
                      src={item().icon}
                      accessibilityElementsHidden
                      style={{
                        width: 19,
                        height: 19,
                        tintColor: token("primary"),
                      }}
                      fadeDuration={0}
                    />
                  </View>
                  <View class="flex-1 gap-0.5">
                    <Text class="text-base font-medium text-foreground">{item().label}</Text>
                    <Text
                      class="text-xs text-muted-foreground"
                      style={{ numberOfLines: 1 }}
                    >
                      {item().note}
                    </Text>
                  </View>
                  <Image
                    src={arrowIcon}
                    accessibilityElementsHidden
                    style={{
                      width: 16,
                      height: 16,
                      tintColor: token("muted-foreground"),
                    }}
                    fadeDuration={0}
                  />
                </View>
              </View>
            )}
          </Each>
        </Card>
      </View>
    );
  }

  return (
    <Page
      title="我的"
      headerVisible={false}
      desktopHeader={false}
      animation="none"
      testID="my-page"
    >
      <View class="flex-1" style={{ backgroundColor: token("background") }}>
        <LargeTitleHeader
          title="我的"
          scroll={scroll}
          testID="my-header"
          titleTestID="my-title"
          onHeightChange={updateHeaderHeight}
        />
        <Scroll
          class="flex-1"
          keyboardDismissMode="interactive"
          testID="my-scroll"
          scrollValue={scroll}
          scrollbarInset={{ top: headerHeight(), bottom: TAB_BAR_INSET }}
        >
          <View
            class="w-full self-center gap-5"
            style={{
              maxWidth: 720,
              paddingTop: headerHeight() + 4,
              paddingLeft: 16,
              paddingRight: 16,
              paddingBottom: TAB_PAGE_BOTTOM,
            }}
          >
            <Card
              testID="my-report"
              role="button"
              accessibilityLabel="查看阅读统计"
              onPress={props.onOpenStats}
              class="gap-4 p-5"
            >
              <View class="flex-row items-center gap-3">
                <View class="flex-1 gap-1">
                  <Text class="text-sm text-muted-foreground">{greeting()}</Text>
                  <Text class="text-xl font-semibold text-foreground">阅读概览</Text>
                </View>
                <View
                  class="items-center justify-center rounded-full"
                  style={{
                    width: 44,
                    height: 44,
                    backgroundColor: token("muted"),
                  }}
                >
                  <Image
                    src={statsIcon}
                    accessibilityElementsHidden
                    style={{ width: 22, height: 22, tintColor: token("primary") }}
                    fadeDuration={0}
                  />
                </View>
              </View>
              <View class="flex-row items-center">
                <View class="flex-1 gap-1">
                  <Text class="text-xs text-muted-foreground">今日阅读</Text>
                  <Text class="text-lg font-semibold text-foreground">
                    {durationLabel(summary().todaySeconds)}
                  </Text>
                </View>
                <View class="h-8 w-px bg-border" />
                <View class="flex-1 gap-1" style={{ paddingLeft: 14 }}>
                  <Text class="text-xs text-muted-foreground">连续阅读</Text>
                  <Text class="text-lg font-semibold text-foreground">
                    {`${summary().streak} 天`}
                  </Text>
                </View>
                <View class="h-8 w-px bg-border" />
                <View class="flex-1 gap-1" style={{ paddingLeft: 14 }}>
                  <Text class="text-xs text-muted-foreground">累计阅读</Text>
                  <Text class="text-lg font-semibold text-foreground">
                    {durationLabel(summary().totalSeconds)}
                  </Text>
                </View>
              </View>
              <View class="flex-row items-center justify-between border-t border-border pt-3">
                <Text class="text-xs text-muted-foreground">
                  {`书架 ${props.books().length} 本 · 今日目标 ${summary().goalPercent}%`}
                </Text>
                <View class="flex-row items-center gap-1">
                  <Text class="text-xs font-medium" style={{ color: token("primary") }}>
                    阅读统计
                  </Text>
                  <Image
                    src={arrowIcon}
                    accessibilityElementsHidden
                    style={{ width: 14, height: 14, tintColor: token("primary") }}
                    fadeDuration={0}
                  />
                </View>
              </View>
            </Card>

            {renderGroup("阅读", readingItems())}
            {renderGroup("数据与内容", dataItems())}

            <Text class="py-2 text-center text-xs text-muted-foreground">
              Quire · 本地优先的 EPUB / TXT 阅读器
            </Text>
          </View>
        </Scroll>

        <Sheet
          open={settingsOpen()}
          onOpenChange={(open) => settingsOpen.set(open)}
          title="阅读设置"
          closeLabel="关闭设置"
          closeTestID="my-settings-close"
          onClose={() => settingsOpen.set(false)}
          height="tall"
          detents={["medium"]}
          background={palette().bar}
          foreground={palette().foreground}
          border={palette().border}
          overlay={palette().overlay}
          closeSurface={glassSurface(true, palette())}
        >
          <ReaderSettingsPanel
            settings={props.settings}
            palette={palette}
            onChange={changeSettings}
          />
        </Sheet>
      </View>
    </Page>
  );
}
