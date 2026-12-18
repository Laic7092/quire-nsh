// Reading statistics: a local report with a daily goal ring, activity and
// time-of-day charts, a library mix, a heatmap, achievements and per-book
// records. Everything comes from src/stats.ts and the shelf.

import {
  computed,
  effect,
  Easing,
  Image,
  platform,
  Scroll,
  signal,
  Text,
  token,
  untracked,
  View,
  windowSize,
  type Accessor,
  type ImageAsset,
} from "nsh";
import { AlertDialog, NavPage, Progress } from "nsh/base";
import { Area, Bar, Grid, Line, Pie, Plot } from "nsh/base/plot";
import { Haptics } from "nsh/mobile";
import calendarIcon from "./icons/calendar.svg";
import checkIcon from "./icons/check.svg";
import clockIcon from "./icons/clock.svg";
import flameIcon from "./icons/flame.svg";
import hourglassIcon from "./icons/hourglass.svg";
import pagesIcon from "./icons/pages.svg";
import refreshIcon from "./icons/refresh.svg";
import statsIcon from "./icons/stats.svg";
import trophyIcon from "./icons/trophy.svg";
import { loadCover } from "./store";
import {
  dailyPoints,
  emptyStats,
  formatCompact,
  formatDuration,
  formatHour,
  formatToday,
  heatmapCells,
  hourlyPoints,
  loadStats,
  resetStats,
  setGoalMinutes,
  summarize,
  GOAL_OPTIONS,
  type DayPoint,
  type ReadingStats,
} from "./stats";
import type { BookMeta } from "./types";

export interface StatsPageProps {
  books: Accessor<BookMeta[]>;
  onOpen: (book: BookMeta) => void;
}

interface StatCardData {
  key: string;
  label: string;
  value: string;
  hint: string;
  icon: ImageAsset;
}

interface Achievement {
  id: string;
  label: string;
  hint: string;
  icon: ImageAsset;
  unlocked: boolean;
}

const FORMAT_NAMES = ["EPUB", "TXT", "在线"] as const;
const HEAT_COLORS = [
  "rgba(120,120,128,0.10)",
  "rgba(120,120,128,0.28)",
  "rgba(120,120,128,0.48)",
  "rgba(120,120,128,0.70)",
  "rgba(120,120,128,0.92)",
];
const CHART_MOTION = {
  appear: { duration: 650, easing: Easing.out(Easing.cubic) },
  update: { duration: 380, easing: Easing.out(Easing.cubic) },
  enter: { duration: 120 },
  exit: { duration: 100 },
};
const GRID_STYLE = {
  stroke: "rgba(120,120,128,0.25)",
  strokeWidth: 1,
  strokeDasharray: "3 4",
};

function greetingForNow(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了，还在读吗";
  if (hour < 12) return "早上好，读一会儿吧";
  if (hour < 18) return "下午好，继续阅读";
  return "晚上好，享受阅读";
}

function formatPercent(percent: number): string {
  const value = Math.max(0, Math.min(100, percent));
  return value >= 99.9 ? "已读完" : `${Math.round(value)}%`;
}

function StatCard(props: { data: StatCardData }) {
  return (
    <View
      testID={`stat-card-${props.data.key}`}
      class="border border-border bg-card"
      style={{ borderRadius: 18, padding: 14, gap: 10 }}
    >
      <View class="flex-row items-center" style={{ gap: 8 }}>
        <View
          class="items-center justify-center"
          style={{
            width: 30,
            height: 30,
            borderRadius: 10,
            backgroundColor: token("muted"),
          }}
        >
          <Image
            src={props.data.icon}
            accessibilityElementsHidden
            style={{ width: 16, height: 16, tintColor: token("primary") }}
            fadeDuration={0}
          />
        </View>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {props.data.label}
        </Text>
      </View>
      <View style={{ gap: 3 }}>
        <Text
          class="font-bold text-foreground"
          style={{ fontSize: 21, lineHeight: 26, numberOfLines: 1 }}
        >
          {props.data.value}
        </Text>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {props.data.hint}
        </Text>
      </View>
    </View>
  );
}

function ChartEmpty(props: { icon: ImageAsset; title: string; note: string }) {
  return (
    <View class="items-center justify-center" style={{ height: 150, gap: 8 }}>
      <View
        class="items-center justify-center"
        style={{ width: 42, height: 42, borderRadius: 14, backgroundColor: token("muted") }}
      >
        <Image
          src={props.icon}
          accessibilityElementsHidden
          style={{ width: 20, height: 20, tintColor: token("muted-foreground") }}
          fadeDuration={0}
        />
      </View>
      <Text class="text-sm font-medium text-foreground">{props.title}</Text>
      <Text class="text-xs text-muted-foreground">{props.note}</Text>
    </View>
  );
}

export function StatsPage(props: StatsPageProps) {
  const mobile = platform.os === "ios" || platform.os === "android";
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
  const activityPoints = computed(() =>
    dailyPoints(stats(), range()).map((point) => ({
      ...point,
      value: Math.max(0, point.minutes),
    })),
  );
  const trendPoints = computed(() =>
    dailyPoints(stats(), 14).map((point) => ({
      ...point,
      value: Math.max(0, point.minutes),
    })),
  );
  const hourPoints = computed(() => {
    const peak = summary().topHour;
    const hasPeak = summary().topHourMinutes > 0;
    return hourlyPoints(stats()).map((point) => ({
      ...point,
      value: Math.max(0, point.minutes),
      kind: hasPeak && point.hour === peak ? "peak" : "normal",
    }));
  });

  const peakActivity = computed(() =>
    activityPoints().reduce((high, point) => Math.max(high, point.value), 0),
  );
  const peakTrend = computed(() =>
    trendPoints().reduce((high, point) => Math.max(high, point.value), 0),
  );
  const peakHour = computed(() =>
    hourPoints().reduce((high, point) => Math.max(high, point.value), 0),
  );
  const heatCells = computed(() => {
    const cells = heatmapCells(stats(), 12);
    const ordered: typeof cells = [];
    for (let row = 0; row < 7; row += 1) {
      for (let week = 0; week < 12; week += 1) {
        const cell = cells[week * 7 + row];
        if (cell) ordered.push(cell);
      }
    }
    return ordered;
  });

  const goalRows = computed(() => {
    const goal = stats().goalMinutes;
    const done = Math.min(goal, summary().todaySeconds / 60);
    const rows: { name: string; value: number }[] = [];
    if (done > 0) rows.push({ name: "done", value: done });
    if (goal - done > 0 || done <= 0) {
      rows.push({ name: "left", value: Math.max(0.001, goal - done) });
    }
    return rows;
  });

  const librarySummary = computed(() => {
    const list = props.books();
    const started = list.filter((book) => book.percent > 0).length;
    const finished = list.filter((book) => book.percent >= 99).length;
    const average =
      list.length > 0
        ? Math.round(list.reduce((sum, book) => sum + book.percent, 0) / list.length)
        : 0;
    return { total: list.length, started, finished, average };
  });

  const cards = computed<StatCardData[]>(() => {
    const s = summary();
    const lib = librarySummary();
    return [
      {
        key: "time",
        label: "累计阅读",
        value: formatDuration(s.totalSeconds),
        hint: `日均 ${s.averageMinutes} 分钟`,
        icon: clockIcon,
      },
      {
        key: "streak",
        label: "连续阅读",
        value: `${s.streak} 天`,
        hint: `最长 ${s.bestStreak} 天`,
        icon: flameIcon,
      },
      {
        key: "pages",
        label: "翻页 / 章节",
        value: `${s.totalPages}`,
        hint: `${s.totalChapters} 章 · ${s.totalDays} 个阅读日`,
        icon: pagesIcon,
      },
      {
        key: "shelf",
        label: "书架藏书",
        value: `${lib.total} 本`,
        hint: `读完 ${lib.finished} 本 · 平均 ${lib.average}%`,
        icon: statsIcon,
      },
    ];
  });

  const formatRows = computed(() => {
    const list = props.books();
    const counts = { EPUB: 0, TXT: 0, 在线: 0 };
    for (const book of list) {
      if (book.online) counts["在线"] += 1;
      else if (book.format === "epub") counts.EPUB += 1;
      else counts.TXT += 1;
    }
    const rows = FORMAT_NAMES.map((name) => ({ name, value: counts[name] }));
    return rows.some((row) => row.value > 0)
      ? rows
      : [{ name: "暂无", value: 1 }];
  });

  const topBooks = computed(() => {
    const records = stats().books;
    return props
      .books()
      .map((book) => {
        const record = records[book.id];
        return {
          book,
          seconds: record?.seconds ?? 0,
          pages: record?.pages ?? 0,
          days: record?.days.length ?? 0,
        };
      })
      .sort(
        (a, b) =>
          b.seconds - a.seconds ||
          b.book.percent - a.book.percent ||
          b.book.openedAt - a.book.openedAt,
      )
      .slice(0, 6);
  });

  const achievements = computed<Achievement[]>(() => {
    const s = summary();
    const lib = librarySummary();
    return [
      {
        id: "first",
        label: "翻开第一页",
        hint: "开始阅读",
        icon: pagesIcon,
        unlocked: s.totalSeconds > 0 || lib.started > 0,
      },
      {
        id: "streak",
        label: "三日连读",
        hint: "连续 3 天",
        icon: flameIcon,
        unlocked: s.bestStreak >= 3,
      },
      {
        id: "hour",
        label: "专注一小时",
        hint: "累计 60 分钟",
        icon: clockIcon,
        unlocked: s.totalSeconds >= 3600,
      },
      {
        id: "ten",
        label: "十小时读者",
        hint: "累计 10 小时",
        icon: trophyIcon,
        unlocked: s.totalSeconds >= 36000,
      },
      {
        id: "pages",
        label: "百页读者",
        hint: "翻过 100 页",
        icon: calendarIcon,
        unlocked: s.totalPages >= 100,
      },
      {
        id: "finish",
        label: "读完一本",
        hint: "书架完成度 100%",
        icon: checkIcon,
        unlocked: lib.finished > 0,
      },
    ];
  });

  effect(() => {
    for (const entry of topBooks()) {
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

  const activityTip = computed(() => {
    const index = hoverDay();
    const point = index === null ? undefined : activityPoints()[index];
    if (!point) return "";
    const pages = point.pages > 0 ? ` · ${point.pages} 页` : "";
    return `${point.label} ${point.weekday} · ${formatDuration(point.seconds)}${pages}`;
  });
  const trendTip = computed(() => {
    const index = hoverTrend();
    const point = index === null ? undefined : trendPoints()[index];
    if (!point) return "";
    return `${point.label} · ${formatDuration(point.seconds)}`;
  });
  const hourTip = computed(() => {
    const index = hoverHour();
    const point = index === null ? undefined : hourPoints()[index];
    if (!point) return "";
    return `${formatHour(point.hour)}–${formatHour((point.hour + 1) % 24)} · ${formatCompact(point.seconds)}`;
  });
  const formatTip = computed(() => {
    const index = hoverFormat();
    const row = index === null ? undefined : formatRows()[index];
    if (!row || row.name === "暂无") return "书架还是空的";
    return `${row.name} · ${row.value} 本`;
  });

  const axisLabels = computed<DayPoint[]>(() =>
    range() === 7
      ? activityPoints()
      : activityPoints().filter((_, index) => index % 6 === 0 || index === activityPoints().length - 1),
  );

  return (
    <NavPage
      title="阅读统计"
      headerLargeTitle
      headerVisible={mobile}
      style={{ flex: 1, backgroundColor: token("background") }}
      testID="stats-page"
    >
      <View class="flex-1" style={{ backgroundColor: token("background") }}>
        <If when={!mobile}>
          <View class="flex-row items-center gap-2 border-b border-border px-5 py-2">
            <Image
              src={statsIcon}
              accessibilityElementsHidden
              style={{ width: 16, height: 16, tintColor: token("muted-foreground") }}
              fadeDuration={0}
            />
            <Text class="flex-1 text-xs text-muted-foreground">阅读统计 · 数据仅保存在本机</Text>
            <If when={summary().totalSeconds > 0 || summary().totalPages > 0}>
              <View
                testID="stats-reset"
                role="button"
                accessibilityLabel="重置阅读统计"
                hitSlop={8}
                onPress={() => void confirmReset()}
                class="items-center justify-center active:opacity-55"
                style={{ width: 28, height: 28, borderRadius: 14 }}
              >
                <Image
                  src={refreshIcon}
                  accessibilityElementsHidden
                  style={{ width: 17, height: 17, tintColor: token("muted-foreground") }}
                  fadeDuration={0}
                />
              </View>
            </If>
          </View>
        </If>

        <Scroll class="flex-1">
          <View
            style={{
              width: "100%",
              maxWidth: 880,
              alignSelf: "center",
              paddingHorizontal: 16,
              paddingTop: 14,
              paddingBottom: 40,
              gap: 16,
            }}
          >
            {/* Hero report card */}
            <View
              class="overflow-hidden border border-border bg-card"
              style={{
                borderRadius: 24,
                padding: 20,
                gap: 16,
              }}
            >
              <View class="flex-row items-start" style={{ gap: 12 }}>
                <View class="flex-1" style={{ gap: 5 }}>
                  <Text
                    class="text-muted-foreground"
                    style={{ fontSize: 11, letterSpacing: 1.1 }}
                  >
                    READING REPORT · {formatToday()}
                  </Text>
                  <Text
                    class="font-bold text-foreground"
                    style={{ fontSize: 26, lineHeight: 32 }}
                  >
                    {greetingForNow()}
                  </Text>
                  <Text class="text-muted-foreground" style={{ fontSize: 13, lineHeight: 19 }}>
                    {summary().streak > 0
                      ? `已经连续阅读 ${summary().streak} 天，今天也读一会儿吧`
                      : "从今天开始，记录每一次翻页与专注"}
                  </Text>
                </View>
                <View
                  class="items-center justify-center border border-border"
                  style={{
                    width: 46,
                    height: 46,
                    borderRadius: 15,
                    backgroundColor: token("muted"),
                  }}
                >
                  <Image
                    src={flameIcon}
                    accessibilityElementsHidden
                    style={{ width: 24, height: 24, tintColor: token("primary") }}
                    fadeDuration={0}
                  />
                </View>
              </View>

              <View class="flex-row items-center" style={{ gap: 16 }}>
                <View testID="stats-goal-chart" style={{ width: 104, height: 104 }}>
                  <Plot
                    data={goalRows()}
                    colorScale={{
                      type: "ordinal",
                      domain: ["done", "left"],
                      range: [token("primary"), token("muted")],
                      unknown: token("muted"),
                    }}
                    motion={CHART_MOTION}
                    appearGeneration={stats().updatedAt + stats().goalMinutes}
                    interactive={false}
                    accessibilityLabel={`今日阅读目标 ${summary().goalPercent}%`}
                    style={{ width: 104, height: 104 }}
                  >
                    <Pie
                      value="value"
                      color="name"
                      innerRadius="72%"
                      outerRadius="100%"
                      padAngle={0.03}
                      cornerRadius={7}
                    />
                  </Plot>
                  <View
                    class="items-center justify-center"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      bottom: 0,
                      gap: 1,
                    }}
                  >
                    <Text class="font-bold text-foreground" style={{ fontSize: 22 }}>
                      {summary().goalPercent}%
                    </Text>
                    <Text class="text-muted-foreground" style={{ fontSize: 10 }}>今日</Text>
                  </View>
                </View>

                <View class="flex-1" style={{ gap: 8 }}>
                  <View style={{ gap: 2 }}>
                    <Text
                      class="font-semibold text-foreground"
                      style={{ fontSize: 18, numberOfLines: 1 }}
                    >
                      今日 {formatCompact(summary().todaySeconds)}
                    </Text>
                    <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                      目标 {stats().goalMinutes} 分钟 · 已读 {summary().totalDays} 天
                    </Text>
                  </View>
                  <View class="flex-row" style={{ gap: 6 }}>
                    <Each of={GOAL_OPTIONS} key={(minutes) => minutes}>
                      {(minutes) => (
                        <View
                          testID={`stats-goal-${minutes()}`}
                          role="button"
                          accessibilityLabel={`每日目标 ${minutes()} 分钟`}
                          onPress={() => void changeGoal(minutes())}
                          class="items-center justify-center active:opacity-75"
                          style={{
                            paddingHorizontal: 10,
                            height: 28,
                            borderRadius: 14,
                            backgroundColor:
                              stats().goalMinutes === minutes()
                                ? token("primary")
                                : token("muted"),
                          }}
                        >
                          <Text
                            style={{
                              color:
                                stats().goalMinutes === minutes()
                                  ? token("primary-foreground")
                                  : token("muted-foreground"),
                              fontSize: 12,
                              fontWeight: "600",
                            }}
                          >
                            {minutes()}m
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              </View>
            </View>

            {/* Key numbers */}
            <View
              style={{
                display: "grid",
                gridTemplateColumns: wide() ? "repeat(4, 1fr)" : "repeat(2, 1fr)",
                gap: 12,
              }}
            >
              <Each of={cards()} key={(card) => card.key}>
                {(card) => <StatCard data={card()} />}
              </Each>
            </View>

            {/* Activity chart */}
            <View
              class="border border-border bg-card"
              style={{ borderRadius: 20, padding: 16, gap: 12 }}
            >
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View class="flex-1" style={{ gap: 2 }}>
                  <Text class="text-base font-semibold text-foreground">阅读时长</Text>
                  <Text class="text-xs text-muted-foreground">
                    {summary().peakMinutes > 0
                      ? `日均 ${summary().averageMinutes} 分钟 · 最投入 ${formatHour(summary().topHour)}`
                      : "每次阅读都会自动累计"}
                  </Text>
                </View>
                <View
                  class="flex-row items-center"
                  style={{
                    padding: 2,
                    borderRadius: 10,
                    backgroundColor: token("muted"),
                  }}
                >
                  <Each of={[7, 30] as const} key={(days) => days}>
                    {(days) => (
                      <View
                        testID={`stats-range-${days()}`}
                        role="button"
                        accessibilityLabel={days() === 7 ? "最近七天" : "最近三十天"}
                        onPress={() => selectRange(days())}
                        class="items-center justify-center active:opacity-75"
                        style={{
                          paddingHorizontal: 10,
                          height: 26,
                          borderRadius: 8,
                          backgroundColor:
                            range() === days() ? token("card") : "transparent",
                        }}
                      >
                        <Text
                          class="text-xs"
                          style={{
                            color:
                              range() === days()
                                ? token("foreground")
                                : token("muted-foreground"),
                            fontWeight: range() === days() ? "600" : "normal",
                          }}
                        >
                          {days()} 天
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </View>

              <If
                when={summary().totalSeconds > 0}
                else={
                  <ChartEmpty
                    icon={statsIcon}
                    title="还没有阅读记录"
                    note="打开一本书翻几页，这里就会开始生长"
                  />
                }
              >
                <View testID="stats-activity-chart" style={{ width: "100%" }}>
                  <Plot
                    data={activityPoints()}
                    xScale={{
                      type: "band",
                      domain: activityPoints().map((point) => point.label),
                      paddingInner: range() === 7 ? 0.46 : 0.28,
                      paddingOuter: 0.8,
                    }}
                    yScale={{ type: "linear", domain: [0, Math.max(5, peakActivity() * 1.15)] }}
                    motion={CHART_MOTION}
                    appearGeneration={`${range()}-${stats().updatedAt}`}
                    onHoverChange={(event) => hoverDay.set(event.index)}
                    accessibilityLabel={`最近 ${range()} 天阅读时长`}
                    accessibilityValue={{ text: activityTip() }}
                    tooltipContent={
                      <If when={hoverDay() !== null}>
                        <View
                          style={{
                            backgroundColor: token("foreground"),
                            borderRadius: 10,
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                          }}
                        >
                          <Text style={{ color: token("background"), fontSize: 11 }}>
                            {activityTip()}
                          </Text>
                        </View>
                      </If>
                    }
                    style={{ height: 168, width: "100%" }}
                  >
                    <Grid style={GRID_STYLE} />
                    <Bar
                      value="value"
                      cornerRadii={range() === 7 ? 8 : 3}
                      stagger={0.45}
                      inactiveOpacity={0.35}
                      style={{ fill: token("primary") }}
                    />
                  </Plot>
                  <View class="flex-row justify-between" style={{ paddingTop: 6, paddingHorizontal: 4 }}>
                    <Each of={axisLabels()} key={(point) => point.key}>
                      {(point) => (
                        <Text class="text-xs text-muted-foreground">
                          {range() === 7 ? point().axisLabel : point().label}
                        </Text>
                      )}
                    </Each>
                  </View>
                </View>
              </If>
            </View>

            {/* Trend, format and hour cards */}
            <View
              style={{
                display: "grid",
                gridTemplateColumns: wide() ? "1.15fr 0.85fr" : "1fr",
                gap: 16,
              }}
            >
              <View
                class="border border-border bg-card"
                style={{ borderRadius: 20, padding: 16, gap: 12 }}
              >
                <View style={{ gap: 2 }}>
                  <Text class="text-base font-semibold text-foreground">专注趋势</Text>
                  <Text class="text-xs text-muted-foreground">最近 14 天 · 分钟</Text>
                </View>
                <If
                  when={summary().totalSeconds > 0}
                  else={
                    <ChartEmpty
                      icon={hourglassIcon}
                      title="等待第一条曲线"
                      note="每天读一点，趋势会越来越好看"
                    />
                  }
                >
                  <View testID="stats-trend-chart">
                    <Plot
                      data={trendPoints()}
                      xScale={{
                        type: "band",
                        domain: trendPoints().map((point) => point.label),
                        paddingInner: 0.1,
                        paddingOuter: 0.1,
                      }}
                      yScale={{ type: "linear", domain: [0, Math.max(5, peakTrend() * 1.15)] }}
                      motion={CHART_MOTION}
                      appearGeneration={stats().updatedAt}
                      onHoverChange={(event) => hoverTrend.set(event.index)}
                      accessibilityLabel="最近 14 天阅读趋势"
                      accessibilityValue={{ text: trendTip() }}
                      tooltipContent={
                        <If when={hoverTrend() !== null}>
                          <View
                            style={{
                              backgroundColor: token("foreground"),
                              borderRadius: 10,
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                            }}
                          >
                            <Text style={{ color: token("background"), fontSize: 11 }}>
                              {trendTip()}
                            </Text>
                          </View>
                        </If>
                      }
                      style={{ height: 138, width: "100%" }}
                    >
                      <Grid style={GRID_STYLE} />
                      <Area curve="natural" style={{ fill: token("muted") }} />
                      <Line
                        curve="natural"
                        dot
                        dotStyle={{
                          width: 6,
                          height: 6,
                          borderRadius: 3,
                          backgroundColor: token("primary"),
                        }}
                        style={{ stroke: token("primary"), strokeWidth: 2.4 }}
                      />
                    </Plot>
                  </View>
                </If>
              </View>

              <View
                class="border border-border bg-card"
                style={{ borderRadius: 20, padding: 16, gap: 12 }}
              >
                <View style={{ gap: 2 }}>
                  <Text class="text-base font-semibold text-foreground">书架构成</Text>
                  <Text class="text-xs text-muted-foreground">
                    共 {librarySummary().total} 本 · 已读完 {librarySummary().finished} 本
                  </Text>
                </View>
                <View class="flex-row items-center" style={{ gap: 12 }}>
                  <View testID="stats-format-chart" style={{ width: 122, height: 122 }}>
                    <Plot
                      data={formatRows()}
                      colorScale={{
                        type: "ordinal",
                        domain: ["EPUB", "TXT", "在线", "暂无"],
                        range: [
                          token("primary"),
                          token("muted-foreground"),
                          token("border"),
                          token("muted"),
                        ],
                        unknown: token("muted"),
                      }}
                      motion={CHART_MOTION}
                      appearGeneration={librarySummary().total}
                      onHoverChange={(event) => hoverFormat.set(event.index)}
                      accessibilityLabel="书架格式构成"
                      accessibilityValue={{ text: formatTip() }}
                      tooltipContent={
                        <If when={hoverFormat() !== null}>
                          <View
                            style={{
                              backgroundColor: token("foreground"),
                              borderRadius: 10,
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                            }}
                          >
                            <Text style={{ color: token("background"), fontSize: 11 }}>
                              {formatTip()}
                            </Text>
                          </View>
                        </If>
                      }
                      style={{ width: 122, height: 122 }}
                    >
                      <Pie
                        value="value"
                        color="name"
                        innerRadius="68%"
                        outerRadius="100%"
                        padAngle={0.035}
                        cornerRadius={6}
                        hoverLift={5}
                        hoverDim={0.55}
                      />
                    </Plot>
                    <View
                      class="items-center justify-center"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                      }}
                    >
                      <Text class="text-xl font-bold text-foreground">
                        {librarySummary().total}
                      </Text>
                      <Text class="text-xs text-muted-foreground">本</Text>
                    </View>
                  </View>
                  <View class="flex-1" style={{ gap: 9 }}>
                    <Each of={FORMAT_ROWS} key={(row) => row.name}>
                      {(row, index) => (
                        <View class="flex-row items-center" style={{ gap: 7 }}>
                          <View
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: 4,
                              backgroundColor:
                                index() === 0
                                  ? token("primary")
                                  : index() === 1
                                    ? token("muted-foreground")
                                    : token("border"),
                            }}
                          />
                          <Text class="flex-1 text-sm text-foreground">{row().name}</Text>
                          <Text class="text-sm font-medium text-foreground">
                            {formatRows().find((item) => item.name === row().name)?.value ?? 0}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              </View>
            </View>

            <View
              class="border border-border bg-card"
              style={{ borderRadius: 20, padding: 16, gap: 12 }}
            >
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View class="flex-1" style={{ gap: 2 }}>
                  <Text class="text-base font-semibold text-foreground">阅读时段</Text>
                  <Text class="text-xs text-muted-foreground">
                    {summary().peakMinutes > 0
                      ? `最常在 ${formatHour(summary().topHour)} 阅读 · ${summary().peakMinutes} 分钟`
                      : "记录你最投入的阅读时间"}
                  </Text>
                </View>
              </View>
              <If
                when={summary().totalSeconds > 0}
                else={
                  <ChartEmpty
                    icon={calendarIcon}
                    title="还没有时段数据"
                    note="阅读时会在后台按小时累计"
                  />
                }
              >
                <View testID="stats-hour-chart">
                  <Plot
                    data={hourPoints()}
                    xScale={{
                      type: "band",
                      domain: hourPoints().map((point) => point.label),
                      paddingInner: 0.24,
                      paddingOuter: 0.4,
                    }}
                    yScale={{ type: "linear", domain: [0, Math.max(5, peakHour() * 1.15)] }}
                    motion={CHART_MOTION}
                    appearGeneration={stats().updatedAt}
                    onHoverChange={(event) => hoverHour.set(event.index)}
                    accessibilityLabel="各时段阅读时长"
                    accessibilityValue={{ text: hourTip() }}
                    tooltipContent={
                      <If when={hoverHour() !== null}>
                        <View
                          style={{
                            backgroundColor: token("foreground"),
                            borderRadius: 10,
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                          }}
                        >
                          <Text style={{ color: token("background"), fontSize: 11 }}>
                            {hourTip()}
                          </Text>
                        </View>
                      </If>
                    }
                    style={{ height: 118, width: "100%" }}
                  >
                    <Grid style={GRID_STYLE} />
                    <Bar
                      value="value"
                      cornerRadii={4}
                      inactiveOpacity={0.4}
                      style={{ fill: token("primary") }}
                    />
                  </Plot>
                  <View class="flex-row justify-between" style={{ paddingTop: 6, paddingHorizontal: 2 }}>
                    <Each of={[0, 6, 12, 18, 23]} key={(hour) => hour}>
                      {(hour) => (
                        <Text class="text-xs text-muted-foreground">{hour()}时</Text>
                      )}
                    </Each>
                  </View>
                </View>
              </If>
            </View>

            {/* Heatmap */}
            <View
              class="border border-border bg-card"
              style={{ borderRadius: 20, padding: 16, gap: 12 }}
            >
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View class="flex-1" style={{ gap: 2 }}>
                  <Text class="text-base font-semibold text-foreground">阅读热力图</Text>
                  <Text class="text-xs text-muted-foreground">最近 12 周 · 每一格是一天</Text>
                </View>
                <View class="flex-row items-center" style={{ gap: 3 }}>
                  <Text class="text-xs text-muted-foreground">少</Text>
                  <Each of={HEAT_COLORS} key={(color) => color}>
                    {(color) => (
                      <View
                        style={{
                          width: 9,
                          height: 9,
                          borderRadius: 3,
                          backgroundColor: color(),
                        }}
                      />
                    )}
                  </Each>
                  <Text class="text-xs text-muted-foreground">多</Text>
                </View>
              </View>
              <View
                testID="stats-heatmap"
                style={{
                  display: "grid",
                  width: "100%",
                  maxWidth: 440,
                  alignSelf: "center",
                  gridTemplateColumns: "repeat(12, 1fr)",
                  gap: 4,
                }}
              >
                <Each of={heatCells()} key={(cell) => cell.key}>
                  {(cell) => (
                    <View
                      accessibilityLabel={`${cell().key} ${formatCompact(cell().seconds)}`}
                      style={{
                        aspectRatio: 1,
                        borderRadius: 4,
                        backgroundColor: HEAT_COLORS[cell().level],
                      }}
                    />
                  )}
                </Each>
              </View>
            </View>

            {/* Achievements */}
            <View
              class="border border-border bg-card"
              style={{ borderRadius: 20, padding: 16, gap: 12 }}
            >
              <View class="flex-row items-center" style={{ gap: 8 }}>
                <View class="flex-1" style={{ gap: 2 }}>
                  <Text class="text-base font-semibold text-foreground">成就徽章</Text>
                  <Text class="text-xs text-muted-foreground">
                    已解锁{" "}
                    {achievements().filter((item) => item.unlocked).length} / {achievements().length}
                  </Text>
                </View>
                <If when={mobile && (summary().totalSeconds > 0 || summary().totalPages > 0)}>
                  <View
                    testID="stats-reset"
                    role="button"
                    accessibilityLabel="重置阅读统计"
                    hitSlop={8}
                    onPress={() => void confirmReset()}
                    class="items-center justify-center active:opacity-55"
                    style={{ width: 30, height: 30, borderRadius: 15 }}
                  >
                    <Image
                      src={refreshIcon}
                      accessibilityElementsHidden
                      style={{ width: 17, height: 17, tintColor: token("muted-foreground") }}
                      fadeDuration={0}
                    />
                  </View>
                </If>
              </View>
              <View
                style={{
                  display: "grid",
                  gridTemplateColumns: wide() ? "repeat(6, 1fr)" : "repeat(3, 1fr)",
                  gap: 10,
                }}
              >
                <Each of={achievements()} key={(item) => item.id}>
                  {(item) => (
                    <View
                      class="items-center"
                      style={{
                        gap: 6,
                        paddingVertical: 8,
                        paddingHorizontal: 4,
                        borderRadius: 14,
                        backgroundColor: token("muted"),
                        borderWidth: 1,
                        borderColor: item().unlocked ? token("primary") : token("border"),
                        opacity: item().unlocked ? 1 : 0.55,
                      }}
                    >
                      <View
                        class="items-center justify-center"
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: 19,
                          backgroundColor: item().unlocked ? token("primary") : token("border"),
                        }}
                      >
                        <Image
                          src={item().icon}
                          accessibilityElementsHidden
                          style={{
                            width: 19,
                            height: 19,
                            tintColor: item().unlocked
                              ? token("primary-foreground")
                              : token("muted-foreground"),
                          }}
                          fadeDuration={0}
                        />
                      </View>
                      <Text
                        class="text-xs font-medium text-foreground"
                        style={{ textAlign: "center", numberOfLines: 1 }}
                      >
                        {item().label}
                      </Text>
                      <Text
                        class="text-xs text-muted-foreground"
                        style={{ textAlign: "center", numberOfLines: 1, fontSize: 10 }}
                      >
                        {item().hint}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>

            {/* Per-book records */}
            <View
              class="border border-border bg-card"
              style={{ borderRadius: 20, padding: 16, gap: 12 }}
            >
              <View style={{ gap: 2 }}>
                <Text class="text-base font-semibold text-foreground">阅读排行</Text>
                <Text class="text-xs text-muted-foreground">按累计阅读时长排序</Text>
              </View>
              <If
                when={topBooks().length > 0}
                else={
                  <ChartEmpty
                    icon={pagesIcon}
                    title="书架还是空的"
                    note="导入或添加一本书，这里会记录每一本的陪伴"
                  />
                }
              >
                <View testID="stats-books" style={{ gap: 4 }}>
                  <Each of={topBooks()} key={(entry) => entry.book.id}>
                    {(entry, index) => (
                      <View
                        testID={`stats-book-${index()}`}
                        role="button"
                        accessibilityLabel={`打开《${entry().book.title}》`}
                        onPress={() => props.onOpen(entry().book)}
                        class="flex-row items-center active:opacity-70"
                        style={{
                          gap: 12,
                          paddingVertical: 8,
                          borderTopWidth: index() === 0 ? 0 : 1,
                          borderColor: token("border"),
                        }}
                      >
                        <View
                          class="items-center justify-center overflow-hidden"
                          style={{
                            width: 38,
                            height: 52,
                            borderRadius: 9,
                            backgroundColor: token("muted"),
                          }}
                        >
                          <If
                            when={covers()[entry().book.id]}
                            else={
                              <Text class="text-sm font-semibold text-muted-foreground">
                                {entry().book.title.slice(0, 1)}
                              </Text>
                            }
                          >
                            {(src) => (
                              <Image
                                src={src()}
                                fadeDuration={0}
                                style={{ width: 38, height: 52, objectFit: "cover" }}
                              />
                            )}
                          </If>
                        </View>
                        <View class="flex-1" style={{ gap: 5 }}>
                          <View class="flex-row items-center" style={{ gap: 8 }}>
                            <Text
                              class="flex-1 text-sm font-medium text-foreground"
                              style={{ numberOfLines: 1 }}
                            >
                              {entry().book.title}
                            </Text>
                            <Text class="text-xs text-muted-foreground">
                              {entry().seconds > 0
                                ? formatCompact(entry().seconds)
                                : "还没记录"}
                            </Text>
                          </View>
                          <Progress
                            value={entry().book.percent}
                            style={{ height: 4 }}
                            trackStyle={{
                              height: 4,
                              borderRadius: 2,
                              backgroundColor: token("muted"),
                            }}
                            indicatorStyle={{
                              height: 4,
                              borderRadius: 2,
                              backgroundColor: token("primary"),
                            }}
                          />
                          <View class="flex-row items-center" style={{ gap: 8 }}>
                            <Text class="flex-1 text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                              {entry().book.author || "佚名"}
                              {entry().seconds > 0
                                ? ` · ${entry().days} 天`
                                : entry().pages > 0
                                  ? ` · ${entry().pages} 页`
                                  : ""}
                            </Text>
                            <Text
                              class="text-xs"
                              style={{
                                color:
                                  entry().book.percent >= 99
                                    ? token("primary")
                                    : token("muted-foreground"),
                              }}
                            >
                              {formatPercent(entry().book.percent)}
                            </Text>
                          </View>
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
            </View>

            <Text class="text-xs text-muted-foreground" style={{ textAlign: "center" }}>
              所有统计只保存在这台设备 · 打开书就会自动记录
            </Text>
          </View>
        </Scroll>
      </View>
    </NavPage>
  );
}

const FORMAT_ROWS: { name: (typeof FORMAT_NAMES)[number] }[] = FORMAT_NAMES.map((name) => ({
  name,
}));
