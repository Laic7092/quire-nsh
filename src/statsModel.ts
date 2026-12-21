import {
  dailyPoints,
  formatCompact,
  formatDuration,
  formatHour,
  heatmapCells,
  hourlyPoints,
  type DayPoint,
  type HeatCell,
  type ReadingStats,
  type StatsSummary,
} from "./stats";
import type { BookMeta } from "./types";

export interface StatCardState {
  key: string;
  label: string;
  value: string;
  hint: string;
}

export interface AchievementState {
  id: string;
  label: string;
  hint: string;
  unlocked: boolean;
}

export interface LibrarySummary {
  total: number;
  started: number;
  finished: number;
  average: number;
}

export type FormatName = "EPUB" | "TXT" | "在线";

export interface FormatRow {
  name: FormatName | "暂无";
  value: number;
}

export interface TopBookEntry {
  book: BookMeta;
  seconds: number;
  pages: number;
  days: number;
}

export interface GoalSlice {
  name: "done" | "left";
  value: number;
}

export interface ActivityPoint extends DayPoint {
  value: number;
}

export type TrendPoint = ActivityPoint;

export interface HourPoint {
  hour: number;
  label: string;
  minutes: number;
  seconds: number;
  value: number;
  kind: "peak" | "normal";
}

export const FORMAT_NAMES: readonly FormatName[] = ["EPUB", "TXT", "在线"];

export function greetingForNow(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 6) return "夜深了，还在读吗";
  if (hour < 12) return "早上好，读一会儿吧";
  if (hour < 18) return "下午好，继续阅读";
  return "晚上好，享受阅读";
}

export function formatPercent(percent: number): string {
  const value = Math.max(0, Math.min(100, percent));
  return value >= 99.9 ? "已读完" : `${Math.round(value)}%`;
}

export function librarySummary(books: BookMeta[]): LibrarySummary {
  const started = books.filter((book) => book.percent > 0).length;
  const finished = books.filter((book) => book.percent >= 99).length;
  const average =
    books.length > 0
      ? Math.round(books.reduce((sum, book) => sum + book.percent, 0) / books.length)
      : 0;
  return { total: books.length, started, finished, average };
}

export function formatRows(books: BookMeta[]): FormatRow[] {
  const counts: Record<FormatName, number> = { EPUB: 0, TXT: 0, 在线: 0 };
  for (const book of books) {
    if (book.online) counts["在线"] += 1;
    else if (book.format === "epub") counts.EPUB += 1;
    else counts.TXT += 1;
  }
  const rows: FormatRow[] = FORMAT_NAMES.map((name) => ({ name, value: counts[name] }));
  return rows.some((row) => row.value > 0) ? rows : [{ name: "暂无", value: 1 }];
}

export function topBooks(books: BookMeta[], stats: ReadingStats, limit = 6): TopBookEntry[] {
  return books
    .map((book) => {
      const record = stats.books[book.id];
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
    .slice(0, limit);
}

export function statCards(summary: StatsSummary, lib: LibrarySummary): StatCardState[] {
  return [
    {
      key: "time",
      label: "累计阅读",
      value: formatDuration(summary.totalSeconds),
      hint: `日均 ${summary.averageMinutes} 分钟`,
    },
    {
      key: "streak",
      label: "连续阅读",
      value: `${summary.streak} 天`,
      hint: `最长 ${summary.bestStreak} 天`,
    },
    {
      key: "pages",
      label: "翻页 / 章节",
      value: `${summary.totalPages}`,
      hint: `${summary.totalChapters} 章 · ${summary.totalDays} 个阅读日`,
    },
    {
      key: "shelf",
      label: "书架藏书",
      value: `${lib.total} 本`,
      hint: `读完 ${lib.finished} 本 · 平均 ${lib.average}%`,
    },
  ];
}

export function achievementStates(
  summary: StatsSummary,
  lib: LibrarySummary,
): AchievementState[] {
  return [
    {
      id: "first",
      label: "翻开第一页",
      hint: "开始阅读",
      unlocked: summary.totalSeconds > 0 || lib.started > 0,
    },
    {
      id: "streak",
      label: "三日连读",
      hint: "连续 3 天",
      unlocked: summary.bestStreak >= 3,
    },
    {
      id: "hour",
      label: "专注一小时",
      hint: "累计 60 分钟",
      unlocked: summary.totalSeconds >= 3600,
    },
    {
      id: "ten",
      label: "十小时读者",
      hint: "累计 10 小时",
      unlocked: summary.totalSeconds >= 36000,
    },
    {
      id: "pages",
      label: "百页读者",
      hint: "翻过 100 页",
      unlocked: summary.totalPages >= 100,
    },
    {
      id: "finish",
      label: "读完一本",
      hint: "书架完成度 100%",
      unlocked: lib.finished > 0,
    },
  ];
}

export function goalSlices(summary: StatsSummary, goalMinutes: number): GoalSlice[] {
  const done = Math.min(goalMinutes, summary.todaySeconds / 60);
  const rows: GoalSlice[] = [];
  if (done > 0) rows.push({ name: "done", value: done });
  if (goalMinutes - done > 0 || done <= 0) {
    rows.push({ name: "left", value: Math.max(0.001, goalMinutes - done) });
  }
  return rows;
}

export function activityPoints(
  stats: ReadingStats,
  days: number,
  now = new Date(),
): ActivityPoint[] {
  return dailyPoints(stats, days, now).map((point) => ({
    ...point,
    value: Math.max(0, point.minutes),
  }));
}

export function trendPoints(stats: ReadingStats, now = new Date()): TrendPoint[] {
  return dailyPoints(stats, 14, now).map((point) => ({
    ...point,
    value: Math.max(0, point.minutes),
  }));
}

export function hourPoints(stats: ReadingStats, summary: StatsSummary): HourPoint[] {
  const hasPeak = summary.topHourMinutes > 0;
  return hourlyPoints(stats).map((point) => ({
    ...point,
    value: Math.max(0, point.minutes),
    kind: hasPeak && point.hour === summary.topHour ? "peak" : "normal",
  }));
}

export function peakOf(points: { value: number }[]): number {
  return points.reduce((high, point) => Math.max(high, point.value), 0);
}

export function heatGrid(stats: ReadingStats, weeks = 12, now = new Date()): HeatCell[] {
  const cells = heatmapCells(stats, weeks, now);
  const ordered: HeatCell[] = [];
  for (let row = 0; row < 7; row += 1) {
    for (let week = 0; week < weeks; week += 1) {
      const cell = cells[week * 7 + row];
      if (cell) ordered.push(cell);
    }
  }
  return ordered;
}

export function axisLabels(points: ActivityPoint[], range: 7 | 30): ActivityPoint[] {
  return range === 7
    ? points
    : points.filter((_, index) => index % 6 === 0 || index === points.length - 1);
}

export function activityTip(point?: DayPoint): string {
  if (!point) return "";
  const pages = point.pages > 0 ? ` · ${point.pages} 页` : "";
  return `${point.label} ${point.weekday} · ${formatDuration(point.seconds)}${pages}`;
}

export function trendTip(point?: DayPoint): string {
  if (!point) return "";
  return `${point.label} · ${formatDuration(point.seconds)}`;
}

export function hourTip(point?: { hour: number; seconds: number }): string {
  if (!point) return "";
  return `${formatHour(point.hour)}–${formatHour((point.hour + 1) % 24)} · ${formatCompact(point.seconds)}`;
}

export function formatTip(row?: FormatRow): string {
  if (!row || row.name === "暂无") return "书架还是空的";
  return `${row.name} · ${row.value} 本`;
}

export function hasStats(summary: StatsSummary): boolean {
  return summary.totalSeconds > 0 || summary.totalPages > 0;
}
