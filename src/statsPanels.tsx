import {
  Easing,
  Image,
  Text,
  token,
  View,
  type Accessor,
  type ImageAsset,
  type JSX,
} from "nsh";
import { Progress } from "nsh/base";
import { Pie, Plot } from "nsh/base/plot";
import calendarIcon from "./icons/calendar.svg";
import checkIcon from "./icons/check.svg";
import clockIcon from "./icons/clock.svg";
import flameIcon from "./icons/flame.svg";
import pagesIcon from "./icons/pages.svg";
import statsIcon from "./icons/stats.svg";
import trophyIcon from "./icons/trophy.svg";
import { formatCompact, formatToday, GOAL_OPTIONS, type HeatCell, type StatsSummary, type ReadingStats } from "./stats";
import {
  formatPercent,
  type AchievementState,
  type GoalSlice,
  type StatCardState,
  type TopBookEntry,
} from "./statsModel";
import type { BookMeta } from "./types";
import { Card } from "./ui/Card";
import { EmptyState } from "./ui/EmptyState";
import { ICON_SIZE, RADIUS_PX, STATS, touchHitSlop } from "./ui/tokens";

export const CHART_MOTION = {
  appear: { duration: 650, easing: Easing.out(Easing.cubic) },
  update: { duration: 380, easing: Easing.out(Easing.cubic) },
  enter: { duration: 120 },
  exit: { duration: 100 },
};

export const GRID_STYLE = {
  strokeWidth: 1,
  strokeDasharray: "3 4",
};

export const HEAT_LEVELS = [0.10, 0.28, 0.48, 0.70, 0.92];

const STAT_ICONS: Record<string, ImageAsset> = {
  time: clockIcon,
  streak: flameIcon,
  pages: pagesIcon,
  shelf: statsIcon,
};

const ACHIEVEMENT_ICONS: Record<string, ImageAsset> = {
  first: pagesIcon,
  streak: flameIcon,
  hour: clockIcon,
  ten: trophyIcon,
  pages: calendarIcon,
  finish: checkIcon,
};

export function ChartEmpty(props: { icon: ImageAsset; title: string; note?: string }) {
  return (
    <EmptyState
      class="gap-2"
      style={{ height: STATS.chart.emptyHeight }}
      icon={
        <View
          class="items-center justify-center"
          style={{
            width: STATS.size.iconBadge,
            height: STATS.size.iconBadge,
            borderRadius: STATS.radius.option,
            backgroundColor: token("muted"),
          }}
        >
          <Image
            src={props.icon}
            accessibilityElementsHidden
            style={{
              width: ICON_SIZE.md,
              height: ICON_SIZE.md,
              tintColor: token("muted-foreground"),
            }}
            fadeDuration={0}
          />
        </View>
      }
      title={props.title}
      note={props.note}
    />
  );
}

export function CardHeader(props: { title: string; note?: string; children?: JSX.Element }) {
  return (
    <View class="flex-row items-center gap-2">
      <View class="flex-1 gap-0.5">
        <Text class="text-base font-semibold text-foreground">{props.title}</Text>
        <If when={!!props.note}>
          <Text class="text-xs text-muted-foreground">{props.note}</Text>
        </If>
      </View>
      {props.children}
    </View>
  );
}

export function ChartTooltip(props: { visible: Accessor<boolean>; text: Accessor<string> }) {
  return (
    <If when={props.visible()}>
      <View
        class="px-2.5 py-1.5"
        style={{
          backgroundColor: token("foreground"),
          borderRadius: RADIUS_PX.md,
        }}
      >
        <Text style={{ color: token("background"), fontSize: STATS.text.caption }}>
          {props.text()}
        </Text>
      </View>
    </If>
  );
}

export function ReportCard(props: {
  stats: Accessor<ReadingStats>;
  summary: Accessor<StatsSummary>;
  greeting: Accessor<string>;
  slices: Accessor<GoalSlice[]>;
  onGoal: (minutes: number) => void;
}) {
  return (
    <Card class="gap-4 overflow-hidden p-5">
      <View class="flex-row items-start gap-3">
        <View class="flex-1" style={{ gap: STATS.space.sm2 }}>
          <Text
            class="text-muted-foreground"
            style={{
              fontSize: STATS.text.caption,
              letterSpacing: STATS.text.captionSpacing,
            }}
          >
            阅读报告 · {formatToday()}
          </Text>
          <Text
            class="font-bold text-foreground"
            style={{ fontSize: STATS.text.hero, lineHeight: STATS.text.heroLine }}
          >
            {props.greeting()}
          </Text>
        </View>
        <View
          class="items-center justify-center border border-border"
          style={{
            width: STATS.size.reportBadge,
            height: STATS.size.reportBadge,
            borderRadius: STATS.radius.icon,
            backgroundColor: token("muted"),
          }}
        >
          <Image
            src={flameIcon}
            accessibilityElementsHidden
            style={{
              width: STATS.size.icon,
              height: STATS.size.icon,
              tintColor: token("primary"),
            }}
            fadeDuration={0}
          />
        </View>
      </View>

      <View class="flex-row items-center gap-4">
        <View
          testID="stats-goal-chart"
          style={{ width: STATS.chart.goalSize, height: STATS.chart.goalSize }}
        >
          <Plot
            data={props.slices()}
            colorScale={{
              type: "ordinal",
              domain: ["done", "left"],
              range: [token("primary"), token("muted")],
              unknown: token("muted"),
            }}
            motion={CHART_MOTION}
            appearGeneration={props.stats().updatedAt + props.stats().goalMinutes}
            interactive={false}
            accessibilityLabel={`今日阅读目标 ${props.summary().goalPercent}%`}
            style={{ width: STATS.chart.goalSize, height: STATS.chart.goalSize }}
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
          <View class="absolute inset-0 items-center justify-center gap-px">
            <Text class="font-bold text-foreground" style={{ fontSize: STATS.text.percent }}>
              {props.summary().goalPercent}%
            </Text>
            <Text class="text-muted-foreground" style={{ fontSize: STATS.text.micro }}>
              今日
            </Text>
          </View>
        </View>

        <View class="flex-1 gap-2">
          <View class="gap-0.5">
            <Text
              class="font-semibold text-foreground"
              style={{ fontSize: STATS.text.heading, numberOfLines: 1 }}
            >
              今日 {formatCompact(props.summary().todaySeconds)}
            </Text>
            <Text class="text-muted-foreground" style={{ fontSize: STATS.text.small }}>
              目标 {props.stats().goalMinutes} 分钟 · 已读 {props.summary().totalDays} 天
            </Text>
          </View>
          <View class="flex-row" style={{ gap: STATS.space.md }}>
            <Each of={GOAL_OPTIONS} key={(minutes) => minutes}>
              {(minutes) => (
                <View
                  testID={`stats-goal-${minutes()}`}
                  role="button"
                  accessibilityLabel={`每日目标 ${minutes()} 分钟`}
                  accessibilityState={{ selected: props.stats().goalMinutes === minutes() }}
                  hitSlop={touchHitSlop(STATS.size.goalOptionHeight)}
                  onPress={() => props.onGoal(minutes())}
                  class="items-center justify-center px-2.5 active:opacity-75 hover:opacity-85"
                  style={{
                    height: STATS.size.goalOptionHeight,
                    borderRadius: STATS.radius.option,
                    backgroundColor:
                      props.stats().goalMinutes === minutes()
                        ? token("primary")
                        : token("muted"),
                  }}
                >
                  <Text
                    style={{
                      color:
                        props.stats().goalMinutes === minutes()
                          ? token("primary-foreground")
                          : token("muted-foreground"),
                      fontSize: STATS.text.small,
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
    </Card>
  );
}

function StatCard(props: { data: Accessor<StatCardState> }) {
  return (
    <Card testID={`stat-card-${props.data().key}`} class="gap-2.5 p-3.5">
      <View class="flex-row items-center gap-2">
        <View
          class="items-center justify-center"
          style={{
            width: STATS.size.statIcon,
            height: STATS.size.statIcon,
            borderRadius: STATS.radius.badge,
            backgroundColor: token("muted"),
          }}
        >
          <Image
            src={STAT_ICONS[props.data().key] ?? statsIcon}
            accessibilityElementsHidden
            style={{
              width: ICON_SIZE.sm,
              height: ICON_SIZE.sm,
              tintColor: token("primary"),
            }}
            fadeDuration={0}
          />
        </View>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {props.data().label}
        </Text>
      </View>
      <View style={{ gap: STATS.space.xs }}>
        <Text
          class="font-bold text-foreground"
          style={{
            fontSize: STATS.text.metric,
            lineHeight: STATS.text.metricLine,
            numberOfLines: 1,
          }}
        >
          {props.data().value}
        </Text>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {props.data().hint}
        </Text>
      </View>
    </Card>
  );
}

export function StatCards(props: {
  cards: Accessor<StatCardState[]>;
  wide: Accessor<boolean>;
}) {
  return (
    <View
      style={{
        display: "grid",
        gridTemplateColumns: props.wide() ? "repeat(4, 1fr)" : "repeat(2, 1fr)",
        gap: STATS.space.xl2,
      }}
    >
      <Each of={props.cards()} key={(card) => card.key}>
        {(card) => <StatCard data={card} />}
      </Each>
    </View>
  );
}

export function HeatmapCard(props: { cells: Accessor<HeatCell[]> }) {
  return (
    <Card class="gap-3 p-4">
      <CardHeader title="阅读热力图" note="最近 12 周">
        <View class="flex-row items-center" style={{ gap: STATS.space.xs }}>
          <Text class="text-xs text-muted-foreground">少</Text>
          <Each of={HEAT_LEVELS} key={(level) => level}>
            {(level) => (
              <View
                style={{
                  width: STATS.size.heatDot,
                  height: STATS.size.heatDot,
                  borderRadius: STATS.radius.tiny,
                  backgroundColor: token("primary"),
                  opacity: level(),
                }}
              />
            )}
          </Each>
          <Text class="text-xs text-muted-foreground">多</Text>
        </View>
      </CardHeader>
      <View
        testID="stats-heatmap"
        style={{
          display: "grid",
          width: "100%",
          maxWidth: 440,
          alignSelf: "center",
          gridTemplateColumns: "repeat(12, 1fr)",
          gap: STATS.space.sm,
        }}
      >
        <Each of={props.cells()} key={(cell) => cell.key}>
          {(cell) => (
            <View
              accessibilityLabel={`${cell().key} ${formatCompact(cell().seconds)}`}
              style={{
                aspectRatio: 1,
                borderRadius: STATS.radius.small,
                backgroundColor: token("primary"),
                opacity: HEAT_LEVELS[cell().level],
              }}
            />
          )}
        </Each>
      </View>
    </Card>
  );
}

export function AchievementsCard(props: {
  achievements: Accessor<AchievementState[]>;
  wide: Accessor<boolean>;
}) {
  const unlockedCount = () => props.achievements().filter((item) => item.unlocked).length;
  return (
    <Card class="gap-3 p-4">
      <CardHeader
        title="成就徽章"
        note={`已解锁 ${unlockedCount()} / ${props.achievements().length}`}
      />
      <View
        style={{
          display: "grid",
          gridTemplateColumns: props.wide() ? "repeat(6, 1fr)" : "repeat(3, 1fr)",
          gap: STATS.space.xl,
        }}
      >
        <Each of={props.achievements()} key={(item) => item.id}>
          {(item) => (
            <View
              class="items-center border px-1 py-2"
              style={{
                gap: STATS.space.md,
                borderRadius: STATS.radius.option,
                backgroundColor: token("muted"),
                borderColor: item().unlocked ? token("primary") : token("border"),
                opacity: item().unlocked ? 1 : 0.55,
              }}
            >
              <View
                class="items-center justify-center"
                style={{
                  width: STATS.size.achievementIcon,
                  height: STATS.size.achievementIcon,
                  borderRadius: STATS.radius.circle,
                  backgroundColor: item().unlocked ? token("primary") : token("border"),
                }}
              >
                <Image
                  src={ACHIEVEMENT_ICONS[item().id] ?? pagesIcon}
                  accessibilityElementsHidden
                  style={{
                    width: STATS.size.achievementGlyph,
                    height: STATS.size.achievementGlyph,
                    tintColor: item().unlocked
                      ? token("primary-foreground")
                      : token("muted-foreground"),
                  }}
                  fadeDuration={0}
                />
              </View>
              <Text
                class="text-center text-xs font-medium text-foreground"
                style={{ numberOfLines: 1 }}
              >
                {item().label}
              </Text>
              <Text
                class="text-center text-xs text-muted-foreground"
                style={{ numberOfLines: 1, fontSize: STATS.text.micro }}
              >
                {item().hint}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </Card>
  );
}

export function RankingCard(props: {
  entries: Accessor<TopBookEntry[]>;
  covers: Accessor<Record<string, string>>;
  onOpen: (book: BookMeta) => void;
}) {
  return (
    <Card class="gap-3 p-4">
      <CardHeader title="阅读排行" />
      <If
        when={props.entries().length > 0}
        else={
          <ChartEmpty
            icon={pagesIcon}
            title="暂无阅读记录"
          />
        }
      >
        <View testID="stats-books" class="gap-1">
          <Each of={props.entries()} key={(entry) => entry.book.id}>
            {(entry, index) => (
              <View
                testID={`stats-book-${index()}`}
                role="button"
                accessibilityLabel={`打开《${entry().book.title}》`}
                onPress={() => props.onOpen(entry().book)}
                class="flex-row items-center gap-3 py-2 active:opacity-70"
                style={{
                  borderTopWidth: index() === 0 ? 0 : 1,
                  borderColor: token("border"),
                }}
              >
                <View
                  class="items-center justify-center overflow-hidden"
                  style={{
                    width: STATS.size.rankCoverWidth,
                    height: STATS.size.rankCoverHeight,
                    borderRadius: STATS.radius.cover,
                    backgroundColor: token("muted"),
                  }}
                >
                  <If
                    when={props.covers()[entry().book.id]}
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
                        style={{
                          width: STATS.size.rankCoverWidth,
                          height: STATS.size.rankCoverHeight,
                          objectFit: "cover",
                        }}
                      />
                    )}
                  </If>
                </View>
                <View class="flex-1" style={{ gap: STATS.space.sm2 }}>
                  <View class="flex-row items-center gap-2">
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
                    style={{ height: STATS.size.progress }}
                    trackStyle={{
                      height: STATS.size.progress,
                      borderRadius: STATS.radius.dot,
                      backgroundColor: token("muted"),
                    }}
                    indicatorStyle={{
                      height: STATS.size.progress,
                      borderRadius: STATS.radius.dot,
                      backgroundColor: token("primary"),
                    }}
                  />
                  <View class="flex-row items-center gap-2">
                    <Text
                      class="flex-1 text-xs text-muted-foreground"
                      style={{ numberOfLines: 1 }}
                    >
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
    </Card>
  );
}
