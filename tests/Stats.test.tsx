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

test("shows reading statistics and changes the daily goal", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: seedStats() });
  await app.waitFor("id:library");
  await app.press("id:tab-stats");
  await app.waitFor("id:stats-page");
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
  await app.waitFor("id:library");
  await app.press("id:tab-stats");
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
