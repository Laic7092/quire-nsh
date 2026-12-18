// Reading statistics: local daily totals, per-book records and the hour of
// day the reader is open. Kept in the app's key-value storage, one JSON.

import { Storage } from "nsh";

const STATS_KEY = "quire.stats";

export interface DayReading {
  seconds: number;
  pages: number;
  chapters: number;
}

export interface BookReading {
  seconds: number;
  pages: number;
  chapters: number;
  days: string[];
  lastAt: number;
}

export interface ReadingStats {
  version: 1;
  /** Daily reading goal in minutes. */
  goalMinutes: number;
  days: Record<string, DayReading>;
  books: Record<string, BookReading>;
  /** Seconds read in each hour of the day (local time), 24 entries. */
  hours: number[];
  updatedAt: number;
}

export interface DayPoint {
  key: string;
  label: string;
  axisLabel: string;
  weekday: string;
  seconds: number;
  minutes: number;
  pages: number;
}

export interface HeatCell {
  key: string;
  seconds: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface StatsSummary {
  totalSeconds: number;
  totalPages: number;
  totalChapters: number;
  totalDays: number;
  todaySeconds: number;
  streak: number;
  bestStreak: number;
  goalMinutes: number;
  goalPercent: number;
  averageMinutes: number;
  peakMinutes: number;
  topHour: number;
  topHourMinutes: number;
}

export const GOAL_OPTIONS = [15, 30, 45, 60];
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function emptyStats(goalMinutes = 30): ReadingStats {
  return {
    version: 1,
    goalMinutes,
    days: {},
    books: {},
    hours: Array.from({ length: 24 }, () => 0),
    updatedAt: 0,
  };
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

export function dateKey(date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dayOfKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

function normalize(raw: unknown): ReadingStats {
  const base = emptyStats();
  if (!raw || typeof raw !== "object") return base;
  const value = raw as Partial<ReadingStats>;
  const goal = Number(value.goalMinutes);
  base.goalMinutes = Number.isFinite(goal) && goal >= 5 && goal <= 240 ? Math.round(goal) : 30;
  if (value.days && typeof value.days === "object") {
    for (const [key, item] of Object.entries(value.days)) {
      if (!dayOfKey(key) || !item || typeof item !== "object") continue;
      const row = item as Partial<DayReading>;
      base.days[key] = {
        seconds: Math.max(0, Number(row.seconds) || 0),
        pages: Math.max(0, Number(row.pages) || 0),
        chapters: Math.max(0, Number(row.chapters) || 0),
      };
    }
  }
  if (value.books && typeof value.books === "object") {
    for (const [id, item] of Object.entries(value.books)) {
      if (!item || typeof item !== "object") continue;
      const row = item as Partial<BookReading>;
      base.books[id] = {
        seconds: Math.max(0, Number(row.seconds) || 0),
        pages: Math.max(0, Number(row.pages) || 0),
        chapters: Math.max(0, Number(row.chapters) || 0),
        days: Array.isArray(row.days) ? row.days.filter((day) => typeof day === "string") : [],
        lastAt: Math.max(0, Number(row.lastAt) || 0),
      };
    }
  }
  if (Array.isArray(value.hours)) {
    for (let i = 0; i < 24; i += 1) {
      base.hours[i] = Math.max(0, Number(value.hours[i]) || 0);
    }
  }
  base.updatedAt = Math.max(0, Number(value.updatedAt) || 0);
  return base;
}

export async function loadStats(): Promise<ReadingStats> {
  const raw = await Storage.getItem(STATS_KEY);
  if (!raw) return emptyStats();
  try {
    return normalize(JSON.parse(raw));
  } catch {
    return emptyStats();
  }
}

async function writeStats(stats: ReadingStats): Promise<void> {
  stats.updatedAt = Date.now();
  await Storage.setItem(STATS_KEY, JSON.stringify(stats));
}

let chain: Promise<unknown> = Promise.resolve();

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const next = chain.then(work, work);
  chain = next.catch(() => undefined);
  return next;
}

/** Records reading time and page/chapter progress for one book. */
export function recordReading(
  bookId: string,
  seconds: number,
  pages = 0,
  chapters = 0,
): Promise<ReadingStats> {
  const addSeconds = Math.max(0, Math.round(seconds * 10) / 10);
  const addPages = Math.max(0, Math.round(pages));
  const addChapters = Math.max(0, Math.round(chapters));
  if (addSeconds <= 0 && addPages === 0 && addChapters === 0) return loadStats();
  return enqueue(async () => {
    const stats = await loadStats();
    const now = Date.now();
    const today = new Date(now);
    const key = dateKey(today);
    const day = stats.days[key] ?? { seconds: 0, pages: 0, chapters: 0 };
    day.seconds += addSeconds;
    day.pages += addPages;
    day.chapters += addChapters;
    stats.days[key] = day;

    const hour = today.getHours();
    stats.hours[hour] = (stats.hours[hour] ?? 0) + addSeconds;

    const book = stats.books[bookId] ?? {
      seconds: 0,
      pages: 0,
      chapters: 0,
      days: [],
      lastAt: 0,
    };
    book.seconds += addSeconds;
    book.pages += addPages;
    book.chapters += addChapters;
    if (addSeconds > 0 && !book.days.includes(key)) book.days.push(key);
    book.lastAt = now;
    stats.books[bookId] = book;

    await writeStats(stats);
    return stats;
  });
}

export function setGoalMinutes(minutes: number): Promise<ReadingStats> {
  const goal = Math.max(5, Math.min(240, Math.round(minutes)));
  return enqueue(async () => {
    const stats = await loadStats();
    stats.goalMinutes = goal;
    await writeStats(stats);
    return stats;
  });
}

/** Empties the reading totals, keeping the chosen daily goal. */
export function resetStats(): Promise<ReadingStats> {
  return enqueue(async () => {
    const current = await loadStats();
    const stats = emptyStats(current.goalMinutes);
    await writeStats(stats);
    return stats;
  });
}

export function formatDuration(seconds: number): string {
  const value = Math.max(0, Math.round(seconds));
  if (value <= 0) return "0 分钟";
  if (value < 60) return `${value} 秒`;
  const minutes = Math.floor(value / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

export function formatMinutes(seconds: number): string {
  const minutes = seconds / 60;
  if (minutes <= 0) return "0";
  if (minutes < 10) return `${Math.round(minutes * 10) / 10}`;
  return `${Math.round(minutes)}`;
}

export function formatCompact(seconds: number): string {
  const value = Math.max(0, Math.round(seconds));
  if (value < 60) return `${value}秒`;
  const minutes = Math.round(value / 60);
  if (minutes < 60) return `${minutes}分`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours}时${rest}分` : `${hours}时`;
}

function hasReading(stats: ReadingStats, key: string): boolean {
  return (stats.days[key]?.seconds ?? 0) > 0;
}

function streakEnding(stats: ReadingStats, end: Date): number {
  let count = 0;
  let cursor = end;
  while (count < 10000) {
    if (!hasReading(stats, dateKey(cursor))) break;
    count += 1;
    cursor = addDays(cursor, -1);
  }
  return count;
}

function bestStreak(stats: ReadingStats): number {
  const keys = Object.keys(stats.days)
    .filter((key) => hasReading(stats, key))
    .sort();
  let best = 0;
  let current = 0;
  let previous: Date | null = null;
  for (const key of keys) {
    const date = dayOfKey(key);
    if (!date) continue;
    if (
      previous &&
      dateKey(addDays(previous, 1)) === key
    ) {
      current += 1;
    } else {
      current = 1;
    }
    if (current > best) best = current;
    previous = date;
  }
  return best;
}

export function dailyPoints(stats: ReadingStats, count: number, now = new Date()): DayPoint[] {
  const points: DayPoint[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const date = addDays(now, -offset);
    const key = dateKey(date);
    const row = stats.days[key];
    const seconds = row?.seconds ?? 0;
    points.push({
      key,
      label: `${date.getMonth() + 1}/${date.getDate()}`,
      axisLabel:
        count <= 7
          ? WEEKDAYS[date.getDay()].replace("周", "")
          : `${date.getDate()}`,
      weekday: WEEKDAYS[date.getDay()],
      seconds,
      minutes: Math.round((seconds / 60) * 10) / 10,
      pages: row?.pages ?? 0,
    });
  }
  return points;
}

export function hourlyPoints(stats: ReadingStats): {
  hour: number;
  label: string;
  minutes: number;
  seconds: number;
}[] {
  return Array.from({ length: 24 }, (_, hour) => {
    const seconds = stats.hours[hour] ?? 0;
    return {
      hour,
      label: `${hour}`,
      minutes: Math.round((seconds / 60) * 10) / 10,
      seconds,
    };
  });
}

export function summarize(stats: ReadingStats, now = new Date()): StatsSummary {
  let totalSeconds = 0;
  let totalPages = 0;
  let totalChapters = 0;
  let totalDays = 0;
  for (const day of Object.values(stats.days)) {
    totalSeconds += day.seconds;
    totalPages += day.pages;
    totalChapters += day.chapters;
    if (day.seconds > 0) totalDays += 1;
  }
  const today = dateKey(now);
  const todaySeconds = stats.days[today]?.seconds ?? 0;
  let streak = streakEnding(stats, now);
  if (streak === 0 && todaySeconds === 0) {
    streak = streakEnding(stats, addDays(now, -1));
  }
  const goalSeconds = Math.max(1, stats.goalMinutes * 60);
  const activeDays = totalDays > 0 ? totalDays : 1;
  let topHour = 0;
  let topHourSeconds = 0;
  for (let hour = 0; hour < 24; hour += 1) {
    const seconds = stats.hours[hour] ?? 0;
    if (seconds > topHourSeconds) {
      topHourSeconds = seconds;
      topHour = hour;
    }
  }
  const totalMinutes = totalSeconds / 60;
  return {
    totalSeconds,
    totalPages,
    totalChapters,
    totalDays,
    todaySeconds,
    streak,
    bestStreak: Math.max(streak, bestStreak(stats)),
    goalMinutes: stats.goalMinutes,
    goalPercent: Math.min(100, Math.round((todaySeconds / goalSeconds) * 100)),
    averageMinutes: Math.round((totalMinutes / activeDays) * 10) / 10,
    peakMinutes: Math.round((topHourSeconds / 60) * 10) / 10,
    topHour,
    topHourMinutes: Math.round((topHourSeconds / 60) * 10) / 10,
  };
}

export function heatmapCells(stats: ReadingStats, weeks = 12, now = new Date()): HeatCell[] {
  const total = weeks * 7;
  const points = dailyPoints(stats, total, now);
  const max = points.reduce((high, point) => Math.max(high, point.seconds), 0);
  return points.map((point) => {
    if (point.seconds <= 0 || max <= 0) return { key: point.key, seconds: point.seconds, level: 0 };
    const ratio = point.seconds / max;
    const level = (ratio < 0.2 ? 1 : ratio < 0.45 ? 2 : ratio < 0.72 ? 3 : 4) as 1 | 2 | 3 | 4;
    return { key: point.key, seconds: point.seconds, level };
  });
}

export function formatToday(date = new Date()): string {
  return `${date.getMonth() + 1}月${date.getDate()}日 · ${WEEKDAYS[date.getDay()]}`;
}

export function formatHour(hour: number): string {
  return `${pad(hour)}:00`;
}
