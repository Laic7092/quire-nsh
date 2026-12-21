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

export function ChartEmpty(props: { icon: ImageAsset; title: string; note: string }) {
  return (
    <EmptyState
      style={{ height: 150, gap: 8 }}
      icon={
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
      }
      title={props.title}
      note={props.note}
    />
  );
}

export function CardHeader(props: { title: string; note: string; children?: JSX.Element }) {
  return (
    <View class="flex-row items-center" style={{ gap: 8 }}>
      <View class="flex-1" style={{ gap: 2 }}>
        <Text class="text-base font-semibold text-foreground">{props.title}</Text>
        <Text class="text-xs text-muted-foreground">{props.note}</Text>
      </View>
      {props.children}
    </View>
  );
}

export function ChartTooltip(props: { visible: Accessor<boolean>; text: Accessor<string> }) {
  return (
    <If when={props.visible()}>
      <View
        style={{
          backgroundColor: token("foreground"),
          borderRadius: 10,
          paddingHorizontal: 10,
          paddingVertical: 6,
        }}
      >
        <Text style={{ color: token("background"), fontSize: 11 }}>{props.text()}</Text>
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
    <Card style={{ overflow: "hidden", padding: 20, gap: 16 }}>
      <View class="flex-row items-start" style={{ gap: 12 }}>
        <View class="flex-1" style={{ gap: 5 }}>
          <Text class="text-muted-foreground" style={{ fontSize: 11, letterSpacing: 1.1 }}>
            阅读报告 · {formatToday()}
          </Text>
          <Text class="font-bold text-foreground" style={{ fontSize: 26, lineHeight: 32 }}>
            {props.greeting()}
          </Text>
          <Text class="text-muted-foreground" style={{ fontSize: 13, lineHeight: 19 }}>
            {props.summary().streak > 0
              ? `已经连续阅读 ${props.summary().streak} 天，今天也读一会儿吧`
              : "从今天开始，记录每一次翻页与专注"}
          </Text>
        </View>
        <View
          class="items-center justify-center border border-border"
          style={{ width: 46, height: 46, borderRadius: 15, backgroundColor: token("muted") }}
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
              {props.summary().goalPercent}%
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
              今日 {formatCompact(props.summary().todaySeconds)}
            </Text>
            <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
              目标 {props.stats().goalMinutes} 分钟 · 已读 {props.summary().totalDays} 天
            </Text>
          </View>
          <View class="flex-row" style={{ gap: 6 }}>
            <Each of={GOAL_OPTIONS} key={(minutes) => minutes}>
              {(minutes) => (
                <View
                  testID={`stats-goal-${minutes()}`}
                  role="button"
                  accessibilityLabel={`每日目标 ${minutes()} 分钟`}
                  onPress={() => props.onGoal(minutes())}
                  class="items-center justify-center active:opacity-75"
                  style={{
                    paddingHorizontal: 10,
                    height: 28,
                    borderRadius: 14,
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
    </Card>
  );
}

function StatCard(props: { data: Accessor<StatCardState> }) {
  return (
    <Card testID={`stat-card-${props.data().key}`} style={{ padding: 14, gap: 10 }}>
      <View class="flex-row items-center" style={{ gap: 8 }}>
        <View
          class="items-center justify-center"
          style={{ width: 30, height: 30, borderRadius: 10, backgroundColor: token("muted") }}
        >
          <Image
            src={STAT_ICONS[props.data().key] ?? statsIcon}
            accessibilityElementsHidden
            style={{ width: 16, height: 16, tintColor: token("primary") }}
            fadeDuration={0}
          />
        </View>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {props.data().label}
        </Text>
      </View>
      <View style={{ gap: 3 }}>
        <Text
          class="font-bold text-foreground"
          style={{ fontSize: 21, lineHeight: 26, numberOfLines: 1 }}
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
        gap: 12,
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
    <Card style={{ padding: 16, gap: 12 }}>
      <CardHeader title="阅读热力图" note="最近 12 周 · 每一格是一天">
        <View class="flex-row items-center" style={{ gap: 3 }}>
          <Text class="text-xs text-muted-foreground">少</Text>
          <Each of={HEAT_LEVELS} key={(level) => level}>
            {(level) => (
              <View
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: 3,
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
          gap: 4,
        }}
      >
        <Each of={props.cells()} key={(cell) => cell.key}>
          {(cell) => (
            <View
              accessibilityLabel={`${cell().key} ${formatCompact(cell().seconds)}`}
              style={{
                aspectRatio: 1,
                borderRadius: 4,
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
    <Card style={{ padding: 16, gap: 12 }}>
      <CardHeader
        title="成就徽章"
        note={`已解锁 ${unlockedCount()} / ${props.achievements().length}`}
      />
      <View
        style={{
          display: "grid",
          gridTemplateColumns: props.wide() ? "repeat(6, 1fr)" : "repeat(3, 1fr)",
          gap: 10,
        }}
      >
        <Each of={props.achievements()} key={(item) => item.id}>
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
                  src={ACHIEVEMENT_ICONS[item().id] ?? pagesIcon}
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
    </Card>
  );
}

export function RankingCard(props: {
  entries: Accessor<TopBookEntry[]>;
  covers: Accessor<Record<string, string>>;
  onOpen: (book: BookMeta) => void;
}) {
  return (
    <Card style={{ padding: 16, gap: 12 }}>
      <CardHeader title="阅读排行" note="按累计阅读时长排序" />
      <If
        when={props.entries().length > 0}
        else={
          <ChartEmpty
            icon={pagesIcon}
            title="书架还是空的"
            note="导入或添加一本书，这里会记录每一本的陪伴"
          />
        }
      >
        <View testID="stats-books" style={{ gap: 4 }}>
          <Each of={props.entries()} key={(entry) => entry.book.id}>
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
