import { expect, test } from "nsh/test";
import { emptyStats, summarize, type ReadingStats } from "./stats";
import {
  achievementStates,
  activityPoints,
  axisLabels,
  formatRows,
  formatTip,
  goalSlices,
  heatGrid,
  hourPoints,
  librarySummary,
  peakOf,
  statCards,
  topBooks,
} from "./statsModel";

function book(id: string, percent: number, openedAt: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: id,
    author: "",
    format: "epub" as const,
    chapters: 1,
    addedAt: 1,
    openedAt,
    percent,
    ...extra,
  };
}

test("summarizes library formats, top books and achievements", () => {
  const books = [
    book("a", 100, 2),
    book("b", 0, 3, { format: "txt" as const }),
    book("c", 50, 4, { online: true }),
  ];
  const stats: ReadingStats = {
    ...emptyStats(30),
    books: { a: { seconds: 100, pages: 2, chapters: 1, days: ["2026-01-01"], lastAt: 3 } },
  };
  const lib = librarySummary(books);
  expect(lib).toEqual({ total: 3, started: 2, finished: 1, average: 50 });
  expect(formatRows(books)).toEqual([
    { name: "EPUB", value: 1 },
    { name: "TXT", value: 1 },
    { name: "在线", value: 1 },
  ]);
  expect(formatRows([])).toEqual([{ name: "暂无", value: 1 }]);
  expect(formatTip({ name: "暂无", value: 1 })).toBe("书架还是空的");
  expect(formatTip({ name: "TXT", value: 2 })).toBe("TXT · 2 本");
  expect(topBooks(books, stats).map((entry) => entry.book.id)).toEqual(["a", "c", "b"]);
  expect(statCards(summarize(emptyStats()), lib)[0].label).toBe("累计阅读");
  const achievements = achievementStates(summarize(stats), lib);
  expect(achievements.find((item) => item.id === "first")?.unlocked).toBe(true);
  expect(achievements.find((item) => item.id === "finish")?.unlocked).toBe(true);
});

test("derives chart series, goal slices and heatmap grid", () => {
  const stats: ReadingStats = {
    ...emptyStats(30),
    days: { "2026-01-01": { seconds: 900, pages: 3, chapters: 1 } },
    hours: Array.from({ length: 24 }, (_, hour) => (hour === 21 ? 900 : 0)),
  };
  const summary = summarize(stats, new Date(2026, 0, 1));
  expect(summary.topHour).toBe(21);
  expect(goalSlices(summary, 30)).toEqual([
    { name: "done", value: 15 },
    { name: "left", value: 15 },
  ]);
  const hours = hourPoints(stats, summary);
  expect(hours[21]).toMatchObject({ kind: "peak", value: 15 });
  expect(peakOf(hours)).toBe(15);
  const now = new Date(2026, 0, 1);
  const activity = activityPoints(stats, 30, now);
  expect(activity).toHaveLength(30);
  expect(axisLabels(activityPoints(stats, 7, now), 7)).toHaveLength(7);
  expect(axisLabels(activity, 30)).toHaveLength(6);
  expect(heatGrid(stats, 12, now)).toHaveLength(84);
});
