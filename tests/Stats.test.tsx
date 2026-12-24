import { expect, open, test } from "nsh/test";

function seedStats(): Record<string, string> {
  const today = new Date();
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  return {
    "quire.index": JSON.stringify([
      {
        id: "seed1",
        title: "风之书",
        author: "某人",
        format: "txt",
        chapters: 3,
        addedAt: 1,
        openedAt: 2,
        percent: 42,
      },
    ]),
    "quire.stats": JSON.stringify({
      version: 1,
      goalMinutes: 30,
      days: { [key]: { seconds: 900, pages: 12, chapters: 1 } },
      books: {
        seed1: { seconds: 900, pages: 12, chapters: 1, days: [key], lastAt: Date.now() },
      },
      hours: Array.from({ length: 24 }, (_, hour) => (hour === 21 ? 900 : 0)),
      updatedAt: Date.now(),
    }),
  };
}

async function openStats(app: Awaited<ReturnType<typeof open>>) {
  await app.waitFor("id:library");
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.press("id:my-stats");
  await app.waitFor("id:stats-page");
}

test("shows reading statistics and changes the daily goal", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: seedStats() });
  await openStats(app);
  await app.wait(100);
  const text = app.texts().join("\n");
  expect(text).toContain("累计阅读");
  expect(text).toContain("15 分钟");
  expect(text).toContain("阅读时长");
  expect(text).toContain("阅读排行");
  expect(text).toContain("风之书");
  expect(app.layout("id:stats-activity-chart")).not.toBeNull();
  await app.press("id:stats-range-30");
  await app.press("id:stats-goal-45");
  await app.waitUntil(() => {
    const stats = JSON.parse(app.storage()["quire.stats"] ?? "{}") as { goalMinutes: number };
    return stats.goalMinutes === 45;
  });
});

test("stats title hides on scroll while the action stays", async () => {
  const app = await open("../App.tsx", {
    platform: "linux",
    height: 420,
    storage: seedStats(),
  });
  await openStats(app);
  await app.waitFor("id:stats-title");
  await app.wait(100);
  const title = app.layout("id:stats-title");
  const reset = app.layout("id:stats-reset");
  const header = app.layout("id:stats-header");
  expect(title).not.toBeNull();
  expect(reset).not.toBeNull();
  expect(header).not.toBeNull();
  expect(Math.abs(title!.y - reset!.y)).toBeLessThan(2);
  expect(reset!.x).toBeGreaterThan(title!.x + 100);
  await app.scroll("id:stats-scroll", 200);
  await app.wait(100);
  const keptHeader = app.layout("id:stats-header");
  expect(keptHeader).not.toBeNull();
  expect(keptHeader!.y).toBe(header!.y);
  const kept = app.layout("id:stats-reset");
  expect(kept).not.toBeNull();
  expect(kept!.y).toBe(reset!.y);
  expect(kept!.clipped).toBe(false);
  await app.scroll("id:stats-scroll", -240);
  await app.wait(100);
});

test("my tab gathers reading entries and edits reading settings", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: seedStats() });
  await app.waitFor("id:library");
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.waitFor("text:阅读概览");
  const text = app.texts().join("\n");
  expect(text).toContain("阅读统计");
  expect(text).toContain("阅读设置");
  expect(text).toContain("同步与备份");
  expect(text).toContain("书源与订阅");
  expect(text).toContain("15分");
  await app.press("id:my-settings");
  await app.waitFor("id:settings-sheet");
  await app.press("id:font-larger");
  await app.press("id:my-settings-close");
  await app.waitUntil(() => {
    const settings = JSON.parse(app.storage()["quire.settings"] ?? "{}") as {
      fontSize?: number;
    };
    return settings.fontSize === 18;
  });
  await app.press("id:my-sync");
  await app.waitFor("id:sync-page");
  await app.press("id:sync-back");
  await app.waitFor("id:my-page");
  await app.press("id:my-sources");
  await app.waitFor("id:source-manage-page");
  await app.press("id:source-manage-back");
  await app.waitFor("id:my-page");
});
