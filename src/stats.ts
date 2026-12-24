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

export interface StatsBucket {
  updatedAt: number;
  days: Record<string, DayReading>;
  books: Record<string, BookReading>;
  hours: number[];
}

export interface ReadingStats {
  version: 1;
  goalMinutes: number;
  days: Record<string, DayReading>;
  books: Record<string, BookReading>;
  hours: number[];
  updatedAt: number;
  goalUpdatedAt?: number;
  resetAt?: number;
  devices?: Record<string, StatsBucket>;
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

const DEVICE_KEY = "quire.stats.device";
let cachedDeviceId: string | null = null;

export function emptyBucket(): StatsBucket {
  return {
    updatedAt: 0,
    days: {},
    books: {},
    hours: Array.from({ length: 24 }, () => 0),
  };
}

export function emptyStats(goalMinutes = 30): ReadingStats {
  return {
    version: 1,
    goalMinutes,
    days: {},
    books: {},
    hours: Array.from({ length: 24 }, () => 0),
    updatedAt: 0,
    goalUpdatedAt: 0,
    resetAt: 0,
    devices: {},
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

function normalizeDays(value: unknown): Record<string, DayReading> {
  const out: Record<string, DayReading> = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!dayOfKey(key) || !item || typeof item !== "object") continue;
    const row = item as Partial<DayReading>;
    out[key] = {
      seconds: Math.max(0, Number(row.seconds) || 0),
      pages: Math.max(0, Number(row.pages) || 0),
      chapters: Math.max(0, Number(row.chapters) || 0),
    };
  }
  return out;
}

function normalizeBooks(value: unknown): Record<string, BookReading> {
  const out: Record<string, BookReading> = {};
  if (!value || typeof value !== "object") return out;
  for (const [id, item] of Object.entries(value as Record<string, unknown>)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Partial<BookReading>;
    out[id] = {
      seconds: Math.max(0, Number(row.seconds) || 0),
      pages: Math.max(0, Number(row.pages) || 0),
      chapters: Math.max(0, Number(row.chapters) || 0),
      days: Array.isArray(row.days) ? row.days.filter((day) => typeof day === "string") : [],
      lastAt: Math.max(0, Number(row.lastAt) || 0),
    };
  }
  return out;
}

function normalizeHours(value: unknown): number[] {
  const out = Array.from({ length: 24 }, () => 0);
  if (!Array.isArray(value)) return out;
  for (let i = 0; i < 24; i += 1) out[i] = Math.max(0, Number(value[i]) || 0);
  return out;
}

function normalizeBucket(value: unknown): StatsBucket {
  const row = (value ?? {}) as Partial<StatsBucket>;
  return {
    updatedAt: Math.max(0, Number(row.updatedAt) || 0),
    days: normalizeDays(row.days),
    books: normalizeBooks(row.books),
    hours: normalizeHours(row.hours),
  };
}

function combineBuckets(devices: Record<string, StatsBucket>): {
  days: Record<string, DayReading>;
  books: Record<string, BookReading>;
  hours: number[];
} {
  const days: Record<string, DayReading> = {};
  const books: Record<string, BookReading> = {};
  const hours = Array.from({ length: 24 }, () => 0);
  for (const bucket of Object.values(devices)) {
    for (const [key, row] of Object.entries(bucket.days)) {
      const day = days[key] ?? { seconds: 0, pages: 0, chapters: 0 };
      day.seconds += row.seconds;
      day.pages += row.pages;
      day.chapters += row.chapters;
      days[key] = day;
    }
    for (const [id, row] of Object.entries(bucket.books)) {
      const book = books[id] ?? { seconds: 0, pages: 0, chapters: 0, days: [], lastAt: 0 };
      book.seconds += row.seconds;
      book.pages += row.pages;
      book.chapters += row.chapters;
      book.lastAt = Math.max(book.lastAt, row.lastAt);
      const seen = new Set(book.days);
      for (const day of row.days) {
        if (!seen.has(day)) {
          seen.add(day);
          book.days.push(day);
        }
      }
      books[id] = book;
    }
    for (let hour = 0; hour < 24; hour += 1) {
      hours[hour] += bucket.hours[hour] ?? 0;
    }
  }
  return { days, books, hours };
}

function withDevices(stats: ReadingStats, devices: Record<string, StatsBucket>): ReadingStats {
  const aggregate = combineBuckets(devices);
  return {
    ...stats,
    ...aggregate,
    devices,
  };
}

function bucketOfAggregate(stats: ReadingStats): StatsBucket {
  return {
    updatedAt: Math.max(0, stats.updatedAt || 0),
    days: normalizeDays(stats.days),
    books: normalizeBooks(stats.books),
    hours: normalizeHours(stats.hours),
  };
}

function statsHasData(stats: ReadingStats): boolean {
  return (
    Object.keys(stats.days).length > 0 ||
    Object.keys(stats.books).length > 0 ||
    stats.hours.some((value) => value > 0)
  );
}

export function parseReadingStats(value: unknown): ReadingStats {
  const base = emptyStats();
  if (!value || typeof value !== "object") return base;
  const row = value as Partial<ReadingStats>;
  const goal = Number(row.goalMinutes);
  const updatedAt = Math.max(0, Number(row.updatedAt) || 0);
  const goalUpdatedAt = Math.max(0, Number(row.goalUpdatedAt) || updatedAt);
  const resetAt = Math.max(0, Number(row.resetAt) || 0);
  const devicesRaw = row.devices;
  let parsedDevices: Record<string, StatsBucket> | undefined;
  if (devicesRaw && typeof devicesRaw === "object" && !Array.isArray(devicesRaw)) {
    parsedDevices = {};
    for (const [id, bucket] of Object.entries(devicesRaw as Record<string, unknown>)) {
      parsedDevices[id] = normalizeBucket(bucket);
    }
  }
  const next: ReadingStats = {
    version: 1,
    goalMinutes: Number.isFinite(goal) && goal >= 5 && goal <= 240 ? Math.round(goal) : 30,
    days: {},
    books: {},
    hours: Array.from({ length: 24 }, () => 0),
    updatedAt,
    goalUpdatedAt,
    resetAt,
    ...(parsedDevices !== undefined ? { devices: parsedDevices } : {}),
  };
  if (parsedDevices !== undefined) return withDevices(next, parsedDevices);
  return {
    ...next,
    days: normalizeDays(row.days),
    books: normalizeBooks(row.books),
    hours: normalizeHours(row.hours),
  };
}

async function getDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  const stored = await Storage.getItem(DEVICE_KEY);
  if (stored) {
    cachedDeviceId = stored;
    return stored;
  }
  const id = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  cachedDeviceId = id;
  await Storage.setItem(DEVICE_KEY, id);
  return id;
}

let cachedStats: ReadingStats | null = null;

export function peekStats(): ReadingStats | null {
  return cachedStats;
}

function rememberStats(stats: ReadingStats): ReadingStats {
  cachedStats = stats;
  return stats;
}

export async function loadStats(): Promise<ReadingStats> {
  return rememberStats(await loadStatsStorage());
}

async function loadStatsStorage(): Promise<ReadingStats> {
  const raw = await Storage.getItem(STATS_KEY);
  if (!raw) return emptyStats();
  try {
    const parsed = JSON.parse(raw) as unknown;
    const hasDevices =
      !!parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      "devices" in parsed &&
      !!(parsed as Partial<ReadingStats>).devices &&
      typeof (parsed as Partial<ReadingStats>).devices === "object";
    let stats = parseReadingStats(parsed);
    if (!hasDevices) {
      const id = await getDeviceId();
      stats = withDevices(stats, { [id]: bucketOfAggregate(stats) });
      await Storage.setItem(STATS_KEY, JSON.stringify(stats));
    }
    return stats;
  } catch {
    return emptyStats();
  }
}

async function writeStats(stats: ReadingStats): Promise<void> {
  stats.updatedAt = Date.now();
  await Storage.setItem(STATS_KEY, JSON.stringify(stats));
  rememberStats(stats);
}

let chain: Promise<unknown> = Promise.resolve();

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const next = chain.then(work, work);
  chain = next.catch(() => undefined);
  return next;
}

function bucketMap(stats: ReadingStats, fallbackKey: string): Record<string, StatsBucket> {
  if (stats.devices && Object.keys(stats.devices).length > 0) return stats.devices;
  if (statsHasData(stats)) return { [fallbackKey]: bucketOfAggregate(stats) };
  return {};
}

export function mergeReadingStats(
  local: ReadingStats,
  remote: ReadingStats | null,
): ReadingStats {
  const localReset = Math.max(0, local.resetAt ?? 0);
  const remoteReset = Math.max(0, remote?.resetAt ?? 0);
  const resetAt = Math.max(localReset, remoteReset);
  const devices: Record<string, StatsBucket> = {};
  const mergeBuckets = (source: Record<string, StatsBucket>) => {
    for (const [id, bucket] of Object.entries(source)) {
      if (resetAt > 0 && bucket.updatedAt <= resetAt) continue;
      const current = devices[id];
      if (!current || bucket.updatedAt > current.updatedAt) {
        devices[id] = normalizeBucket(bucket);
      }
    }
  };
  mergeBuckets(bucketMap(local, "local"));
  if (remote) mergeBuckets(bucketMap(remote, "remote"));
  const localGoalAt = Math.max(0, local.goalUpdatedAt ?? local.updatedAt ?? 0);
  const remoteGoalAt = Math.max(0, remote?.goalUpdatedAt ?? remote?.updatedAt ?? 0);
  const useRemoteGoal = !!remote && remoteGoalAt > localGoalAt;
  const goalMinutes = useRemoteGoal ? remote!.goalMinutes : local.goalMinutes;
  const goalUpdatedAt = Math.max(localGoalAt, remoteGoalAt);
  const updatedAt = Math.max(
    Math.max(0, local.updatedAt ?? 0),
    Math.max(0, remote?.updatedAt ?? 0),
    resetAt,
  );
  return withDevices(
    {
      version: 1,
      goalMinutes,
      days: {},
      books: {},
      hours: Array.from({ length: 24 }, () => 0),
      updatedAt,
      goalUpdatedAt,
      resetAt,
      devices,
    },
    devices,
  );
}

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
    const id = await getDeviceId();
    const devices = { ...(stats.devices ?? {}) };
    const bucket = devices[id]
      ? normalizeBucket(devices[id])
      : emptyBucket();
    const today = new Date(now);
    const key = dateKey(today);
    const day = bucket.days[key] ?? { seconds: 0, pages: 0, chapters: 0 };
    day.seconds += addSeconds;
    day.pages += addPages;
    day.chapters += addChapters;
    bucket.days[key] = day;
    const hour = today.getHours();
    bucket.hours[hour] = (bucket.hours[hour] ?? 0) + addSeconds;
    const book = bucket.books[bookId] ?? {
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
    bucket.books[bookId] = book;
    bucket.updatedAt = now;
    devices[id] = bucket;
    const next = withDevices(stats, devices);
    next.goalUpdatedAt = stats.goalUpdatedAt ?? stats.updatedAt;
    await writeStats(next);
    return rememberStats(next);
  });
}

export function setGoalMinutes(minutes: number): Promise<ReadingStats> {
  const goal = Math.max(5, Math.min(240, Math.round(minutes)));
  return enqueue(async () => {
    const stats = await loadStats();
    const next = {
      ...stats,
      goalMinutes: goal,
      goalUpdatedAt: Date.now(),
    };
    await writeStats(next);
    return rememberStats(next);
  });
}

export function resetStats(): Promise<ReadingStats> {
  return enqueue(async () => {
    const current = await loadStats();
    const now = Date.now();
    const stats = emptyStats(current.goalMinutes);
    stats.goalUpdatedAt = current.goalUpdatedAt ?? current.updatedAt;
    stats.resetAt = now;
    stats.updatedAt = now;
    await Storage.setItem(STATS_KEY, JSON.stringify(stats));
    return rememberStats(stats);
  });
}

export function saveSyncedStats(stats: ReadingStats): Promise<ReadingStats> {
  return enqueue(async () => {
    const next = stats.devices ? withDevices(stats, stats.devices) : parseReadingStats(stats);
    await Storage.setItem(STATS_KEY, JSON.stringify(next));
    return rememberStats(next);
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
