import {
  computed,
  createAnimatedValue,
  effect,
  safeArea,
  Scroll,
  signal,
  token,
  untracked,
  View,
  windowSize,
  type Accessor,
} from "nsh";
import { AlertDialog } from "nsh/base";
import { Haptics } from "nsh/mobile";
import backIcon from "./icons/back.svg";
import refreshIcon from "./icons/refresh.svg";
import { loadCover } from "./store";
import {
  emptyStats,
  loadStats,
  resetStats,
  setGoalMinutes,
  summarize,
  type ReadingStats,
} from "./stats";
import { ActivityCard, FormatCard, HourCard, TrendCard } from "./statsCharts";
import {
  achievementStates,
  activityPoints as buildActivityPoints,
  formatRows as buildFormatRows,
  goalSlices,
  greetingForNow,
  hasStats as summaryHasStats,
  heatGrid,
  hourPoints as buildHourPoints,
  librarySummary,
  peakOf,
  statCards,
  topBooks,
  trendPoints as buildTrendPoints,
} from "./statsModel";
import {
  AchievementsCard,
  HeatmapCard,
  RankingCard,
  ReportCard,
  StatCards,
} from "./statsPanels";
import type { BookMeta } from "./types";
import { IconButton } from "./ui/IconButton";
import { LargeTitleHeader, largeTitleHeaderHeight } from "./ui/LargeTitleHeader";
import { Page } from "./ui/Page";
import { isMobile } from "./ui/surface";
import { STATS, TAB_BAR_INSET, TAB_PAGE_BOTTOM } from "./ui/tokens";

export interface StatsPageProps {
  books: Accessor<BookMeta[]>;
  onOpen: (book: BookMeta) => void;
  onBack: () => void;
}

export function StatsPage(props: StatsPageProps) {
  const mobile = isMobile();
  const scroll = createAnimatedValue(0);
  const headerHeight = signal(largeTitleHeaderHeight());
  const wide = computed(() => windowSize().width >= 720);

  const stats = signal<ReadingStats>(emptyStats());
  const range = signal<7 | 30>(7);
  const hoverDay = signal<number | null>(null);
  const hoverTrend = signal<number | null>(null);
  const hoverFormat = signal<number | null>(null);
  const hoverHour = signal<number | null>(null);
  const covers = signal<Record<string, string>>({});
  let cancelled = false;
  const loadedCovers = new Set<string>();

  effect(() => {
    void loadStats().then((next) => {
      if (!cancelled) stats.set(next);
    });
    const timer = setInterval(() => {
      void loadStats().then((next) => {
        if (!cancelled && next.updatedAt !== stats().updatedAt) stats.set(next);
      });
    }, 10000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  });

  const summary = computed(() => summarize(stats()));
  const library = computed(() => librarySummary(props.books()));
  const activityPoints = computed(() => buildActivityPoints(stats(), range()));
  const trendPoints = computed(() => buildTrendPoints(stats()));
  const hourPoints = computed(() => buildHourPoints(stats(), summary()));
  const peakActivity = computed(() => peakOf(activityPoints()));
  const peakTrend = computed(() => peakOf(trendPoints()));
  const peakHour = computed(() => peakOf(hourPoints()));
  const heatCells = computed(() => heatGrid(stats()));
  const goalRows = computed(() => goalSlices(summary(), stats().goalMinutes));
  const cards = computed(() => statCards(summary(), library()));
  const formatRows = computed(() => buildFormatRows(props.books()));
  const topBooksList = computed(() => topBooks(props.books(), stats()));
  const achievements = computed(() => achievementStates(summary(), library()));
  const greeting = computed(() => greetingForNow());
  const hasStats = computed(() => summaryHasStats(summary()));

  effect(() => {
    for (const entry of topBooksList()) {
      const id = entry.book.id;
      if (loadedCovers.has(id)) continue;
      loadedCovers.add(id);
      void loadCover(id)
        .then((url) => {
          if (!cancelled && url) {
            covers.set({ ...untracked(() => covers()), [id]: url });
          }
        })
        .catch(() => {
          loadedCovers.delete(id);
        });
    }
  });

  function selectRange(next: 7 | 30) {
    if (range() === next) return;
    if (mobile) Haptics.selection();
    range.set(next);
    hoverDay.set(null);
  }

  function updateHeaderHeight(height: number) {
    if (Math.abs(headerHeight() - height) > 0.5) headerHeight.set(height);
  }

  async function changeGoal(minutes: number) {
    if (stats().goalMinutes === minutes) return;
    if (mobile) Haptics.selection();
    const next = await setGoalMinutes(minutes).catch(() => null);
    if (next) stats.set(next);
  }

  async function confirmReset() {
    if (mobile) Haptics.impact("light");
    const result = await AlertDialog.show({
      title: "重置阅读统计？",
      description: "累计时长、翻页数、成就和每日记录会清空，书架和阅读进度不受影响。",
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "reset", label: "重置", role: "destructive" },
      ],
    });
    if (result.action !== "reset") return;
    const next = await resetStats().catch(() => null);
    if (next) {
      stats.set(next);
      hoverDay.set(null);
    }
  }

  const headerActions = (
    <If when={hasStats()}>
      <IconButton
        testID="stats-reset"
        icon={refreshIcon}
        label="重置阅读统计"
        tone="muted"
        onPress={() => void confirmReset()}
      />
    </If>
  );

  return (
    <Page
      title="阅读统计"
      headerVisible={false}
      desktopHeader={false}
      animation="none"
      testID="stats-page"
    >
      <View class="flex-1" style={{ backgroundColor: token("background") }}>
        <LargeTitleHeader
          title="阅读统计"
          scroll={scroll}
          leading={
            <IconButton
              testID="stats-back"
              icon={backIcon}
              label="返回我的"
              onPress={props.onBack}
            />
          }
          actions={headerActions}
          testID="stats-header"
          titleTestID="stats-title"
          onHeightChange={updateHeaderHeight}
        />
        <Scroll
          class="flex-1"
          keyboardDismissMode="interactive"
          testID="stats-scroll"
          scrollValue={scroll}
          scrollbarInset={{
            top: headerHeight(),
            bottom: TAB_BAR_INSET + safeArea().bottom,
          }}
        >
          <View
            class="w-full self-center gap-4 pb-10"
            style={{
              maxWidth: STATS.pageMaxWidth,
              paddingTop: headerHeight() + STATS.headerGap,
              paddingLeft: 16,
              paddingRight: 16,
              paddingBottom: TAB_PAGE_BOTTOM + safeArea().bottom,
            }}
          >
            <ReportCard
              stats={stats}
              summary={summary}
              greeting={greeting}
              slices={goalRows}
              onGoal={(minutes) => void changeGoal(minutes)}
            />
            <StatCards cards={cards} wide={wide} />
            <ActivityCard
              stats={stats}
              summary={summary}
              range={range}
              points={activityPoints}
              peak={peakActivity}
              hover={hoverDay}
              onRange={selectRange}
              onHover={(index) => hoverDay.set(index)}
            />
            <View
              style={{
                display: "grid",
                gridTemplateColumns: wide() ? "1.15fr 0.85fr" : "1fr",
                gap: STATS.space.xxl,
              }}
            >
              <TrendCard
                stats={stats}
                summary={summary}
                points={trendPoints}
                peak={peakTrend}
                hover={hoverTrend}
                onHover={(index) => hoverTrend.set(index)}
              />
              <FormatCard
                library={library}
                rows={formatRows}
                hover={hoverFormat}
                onHover={(index) => hoverFormat.set(index)}
              />
            </View>
            <HourCard
              stats={stats}
              summary={summary}
              points={hourPoints}
              peak={peakHour}
              hover={hoverHour}
              onHover={(index) => hoverHour.set(index)}
            />
            <HeatmapCard cells={heatCells} />
            <AchievementsCard achievements={achievements} wide={wide} />
            <RankingCard entries={topBooksList} covers={covers} onOpen={props.onOpen} />
          </View>
        </Scroll>
      </View>
    </Page>
  );
}
