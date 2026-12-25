import {
  Text,
  token,
  View,
  type Accessor,
} from "nsh";
import { Area, Bar, Grid, Line, Pie, Plot } from "nsh/base/plot";
import calendarIcon from "./icons/calendar.svg";
import hourglassIcon from "./icons/hourglass.svg";
import statsIcon from "./icons/stats.svg";
import { formatHour, type ReadingStats, type StatsSummary } from "./stats";
import {
  activityTip,
  axisLabels,
  formatTip,
  hourTip,
  trendTip,
  type ActivityPoint,
  type FormatRow,
  type HourPoint,
  type LibrarySummary,
  type TrendPoint,
} from "./statsModel";
import { Card } from "./ui/Card";
import { RADIUS_PX, STATS, touchHitSlop } from "./ui/tokens";
import {
  CardHeader,
  CHART_MOTION,
  ChartEmpty,
  ChartTooltip,
  GRID_STYLE,
} from "./statsPanels";

export function ActivityCard(props: {
  stats: Accessor<ReadingStats>;
  summary: Accessor<StatsSummary>;
  range: Accessor<7 | 30>;
  points: Accessor<ActivityPoint[]>;
  peak: Accessor<number>;
  hover: Accessor<number | null>;
  onRange: (days: 7 | 30) => void;
  onHover: (index: number | null) => void;
}) {
  const tip = () => {
    const index = props.hover();
    return activityTip(index === null ? undefined : props.points()[index]);
  };
  return (
    <Card class="gap-3 p-4">
      <CardHeader
        title="阅读时长"
        note={
          props.summary().peakMinutes > 0
            ? `日均 ${props.summary().averageMinutes} 分钟 · 最投入 ${formatHour(props.summary().topHour)}`
            : undefined
        }
      >
        <View
          class="flex-row items-center p-0.5"
          style={{ borderRadius: RADIUS_PX.md, backgroundColor: token("muted") }}
        >
          <Each of={[7, 30] as const} key={(days) => days}>
            {(days) => (
              <View
                testID={`stats-range-${days()}`}
                role="button"
                accessibilityLabel={days() === 7 ? "最近七天" : "最近三十天"}
                accessibilityState={{ selected: props.range() === days() }}
                hitSlop={touchHitSlop(STATS.size.rangeHeight)}
                onPress={() => props.onRange(days())}
                class="items-center justify-center px-2.5 active:opacity-75 hover:opacity-85"
                style={{
                  height: STATS.size.rangeHeight,
                  borderRadius: RADIUS_PX.sm,
                  backgroundColor: props.range() === days() ? token("card") : "transparent",
                }}
              >
                <Text
                  class="text-xs"
                  style={{
                    color:
                      props.range() === days()
                        ? token("foreground")
                        : token("muted-foreground"),
                    fontWeight: props.range() === days() ? "600" : "normal",
                  }}
                >
                  {days()} 天
                </Text>
              </View>
            )}
          </Each>
        </View>
      </CardHeader>

      <If
        when={props.summary().totalSeconds > 0}
        else={
          <ChartEmpty
            icon={statsIcon}
            title="还没有阅读记录"
          />
        }
      >
        <View testID="stats-activity-chart" class="w-full">
          <Plot
            data={props.points()}
            xScale={{
              type: "band",
              domain: props.points().map((point) => point.label),
              paddingInner: props.range() === 7 ? 0.46 : 0.28,
              paddingOuter: 0.8,
            }}
            yScale={{ type: "linear", domain: [0, Math.max(5, props.peak() * 1.15)] }}
            motion={CHART_MOTION}
            appearGeneration={`${props.range()}-${props.stats().updatedAt}`}
            onHoverChange={(event) => props.onHover(event.index)}
            accessibilityLabel={`最近 ${props.range()} 天阅读时长`}
            accessibilityValue={{ text: tip() }}
            tooltipContent={<ChartTooltip visible={() => props.hover() !== null} text={tip} />}
            style={{ height: STATS.chart.activityHeight, width: "100%" }}
          >
            <Grid style={{ ...GRID_STYLE, stroke: token("border") }} />
            <Bar
              value="value"
              cornerRadii={props.range() === 7 ? RADIUS_PX.sm : STATS.radius.tiny}
              stagger={0.45}
              inactiveOpacity={0.35}
              style={{ fill: token("primary") }}
            />
          </Plot>
          <View class="flex-row justify-between px-1 pt-1.5">
            <Each
              of={axisLabels(props.points(), props.range())}
              key={(point) => point.key}
            >
              {(point) => (
                <Text class="text-xs text-muted-foreground">
                  {props.range() === 7 ? point().axisLabel : point().label}
                </Text>
              )}
            </Each>
          </View>
        </View>
      </If>
    </Card>
  );
}

export function TrendCard(props: {
  stats: Accessor<ReadingStats>;
  summary: Accessor<StatsSummary>;
  points: Accessor<TrendPoint[]>;
  peak: Accessor<number>;
  hover: Accessor<number | null>;
  onHover: (index: number | null) => void;
}) {
  const tip = () => {
    const index = props.hover();
    return trendTip(index === null ? undefined : props.points()[index]);
  };
  return (
    <Card class="gap-3 p-4">
      <CardHeader title="专注趋势" note="最近 14 天" />
      <If
        when={props.summary().totalSeconds > 0}
        else={
          <ChartEmpty
            icon={hourglassIcon}
            title="还没有趋势数据"
          />
        }
      >
        <View testID="stats-trend-chart">
          <Plot
            data={props.points()}
            xScale={{
              type: "band",
              domain: props.points().map((point) => point.label),
              paddingInner: 0.1,
              paddingOuter: 0.1,
            }}
            yScale={{ type: "linear", domain: [0, Math.max(5, props.peak() * 1.15)] }}
            motion={CHART_MOTION}
            appearGeneration={props.stats().updatedAt}
            onHoverChange={(event) => props.onHover(event.index)}
            accessibilityLabel="最近 14 天阅读趋势"
            accessibilityValue={{ text: tip() }}
            tooltipContent={<ChartTooltip visible={() => props.hover() !== null} text={tip} />}
            style={{ height: STATS.chart.trendHeight, width: "100%" }}
          >
            <Grid style={{ ...GRID_STYLE, stroke: token("border") }} />
            <Area curve="natural" style={{ fill: token("muted") }} />
            <Line
              curve="natural"
              dot
              dotStyle={{
                width: STATS.chart.dotSize,
                height: STATS.chart.dotSize,
                borderRadius: STATS.chart.dotRadius,
                backgroundColor: token("primary"),
              }}
              style={{ stroke: token("primary"), strokeWidth: STATS.chart.lineWidth }}
            />
          </Plot>
        </View>
      </If>
    </Card>
  );
}

export function FormatCard(props: {
  library: Accessor<LibrarySummary>;
  rows: Accessor<FormatRow[]>;
  hover: Accessor<number | null>;
  onHover: (index: number | null) => void;
}) {
  const tip = () => {
    const index = props.hover();
    return formatTip(index === null ? undefined : props.rows()[index]);
  };
  return (
    <Card class="gap-3 p-4">
      <CardHeader
        title="书架构成"
        note={`共 ${props.library().total} 本 · 已读完 ${props.library().finished} 本`}
      />
      <View class="flex-row items-center gap-3">
        <View
          testID="stats-format-chart"
          style={{ width: STATS.chart.formatSize, height: STATS.chart.formatSize }}
        >
          <Plot
            data={props.rows()}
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
            appearGeneration={props.library().total}
            onHoverChange={(event) => props.onHover(event.index)}
            accessibilityLabel="书架格式构成"
            accessibilityValue={{ text: tip() }}
            tooltipContent={<ChartTooltip visible={() => props.hover() !== null} text={tip} />}
            style={{ width: STATS.chart.formatSize, height: STATS.chart.formatSize }}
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
          <View class="absolute inset-0 items-center justify-center">
            <Text class="text-xl font-bold text-foreground">{props.library().total}</Text>
            <Text class="text-xs text-muted-foreground">本</Text>
          </View>
        </View>
        <View class="flex-1" style={{ gap: STATS.space.lg2 }}>
          <Each of={["EPUB", "TXT", "在线"] as const} key={(name) => name}>
            {(name, index) => (
              <View class="flex-row items-center" style={{ gap: STATS.space.md2 }}>
                <View
                  class="size-2 rounded"
                  style={{
                    backgroundColor:
                      index() === 0
                        ? token("primary")
                        : index() === 1
                          ? token("muted-foreground")
                          : token("border"),
                  }}
                />
                <Text class="flex-1 text-sm text-foreground">{name()}</Text>
                <Text class="text-sm font-medium text-foreground">
                  {props.rows().find((item) => item.name === name())?.value ?? 0}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </View>
    </Card>
  );
}

export function HourCard(props: {
  stats: Accessor<ReadingStats>;
  summary: Accessor<StatsSummary>;
  points: Accessor<HourPoint[]>;
  peak: Accessor<number>;
  hover: Accessor<number | null>;
  onHover: (index: number | null) => void;
}) {
  const tip = () => {
    const index = props.hover();
    return hourTip(index === null ? undefined : props.points()[index]);
  };
  return (
    <Card class="gap-3 p-4">
      <CardHeader
        title="阅读时段"
        note={
          props.summary().peakMinutes > 0
            ? `最常在 ${formatHour(props.summary().topHour)} 阅读 · ${props.summary().peakMinutes} 分钟`
            : undefined
        }
      />
      <If
        when={props.summary().totalSeconds > 0}
        else={
          <ChartEmpty
            icon={calendarIcon}
            title="还没有时段数据"
          />
        }
      >
        <View testID="stats-hour-chart">
          <Plot
            data={props.points()}
            xScale={{
              type: "band",
              domain: props.points().map((point) => point.label),
              paddingInner: 0.24,
              paddingOuter: 0.4,
            }}
            yScale={{ type: "linear", domain: [0, Math.max(5, props.peak() * 1.15)] }}
            motion={CHART_MOTION}
            appearGeneration={props.stats().updatedAt}
            onHoverChange={(event) => props.onHover(event.index)}
            accessibilityLabel="各时段阅读时长"
            accessibilityValue={{ text: tip() }}
            tooltipContent={<ChartTooltip visible={() => props.hover() !== null} text={tip} />}
            style={{ height: STATS.chart.hourHeight, width: "100%" }}
          >
            <Grid style={{ ...GRID_STYLE, stroke: token("border") }} />
            <Bar
              value="value"
              cornerRadii={4}
              inactiveOpacity={0.4}
              style={{ fill: token("primary") }}
            />
          </Plot>
          <View class="flex-row justify-between px-0.5 pt-1.5">
            <Each of={[0, 6, 12, 18, 23]} key={(hour) => hour}>
              {(hour) => (
                <Text class="text-xs text-muted-foreground">{hour()}时</Text>
              )}
            </Each>
          </View>
        </View>
      </If>
    </Card>
  );
}
