import { expect, open, test } from "nsh/test";
import { bookStorage } from "./testStorage";

async function makeStorage(
  chapters: { title: string; html: string }[],
  mode: "scroll" | "paged",
  id = "stability1",
  title = "稳定性测试书",
): Promise<Record<string, string>> {
  return {
    "quire.index": JSON.stringify([
      {
        id,
        title,
        author: "",
        format: "txt",
        chapters: chapters.length,
        addedAt: 1,
        openedAt: 2,
        percent: 0,
      },
    ]),
    ...(await bookStorage(id, {
      title,
      author: "",
      format: "txt",
      chapters,
      toc: chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
    })),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.75,
      pageMargin: 20,
      paragraphSpacing: 0,
      theme: "light",
      mode,
      pageAnimation: "slide",
    }),
  };
}

const longHtml = (prefix: string, count: number) =>
  Array.from(
    { length: count },
    (_, index) => `<p>${prefix}段落${index}，海风一直吹着，船一直往前。</p>`,
  ).join("");

async function openBook(
  storage: Record<string, string>,
  title: string,
  size: { width: number; height: number } = { width: 390, height: 844 },
) {
  const app = await open("../App.tsx", { platform: "linux", ...size, storage });
  await app.waitFor("id:library");
  await app.press(`text:${title}`);
  await app.waitFor("id:reader");
  await app.wait(300);
  return app;
}

function progressOf(app: any, id = "stability1") {
  return JSON.parse(app.storage()[`quire.progress.${id}`] ?? "{}") as {
    chapter?: number;
    fraction?: number;
    percent?: number;
  };
}

test("scrolling chapter rows keep their natural heights without overlap", async () => {
  const chapters = [
    { title: "第一章", html: longHtml("甲章", 180) },
    { title: "第二章", html: longHtml("乙章", 160) },
  ];
  const app = await openBook(await makeStorage(chapters, "scroll"), "稳定性测试书");
  const first = app.layout("id:chapter-row-0");
  expect(first).toBeTruthy();
  expect(first!.height).toBeGreaterThan(1200);
  await app.scroll("id:reader-scroll", Math.round(first!.height * 0.88));
  await app.wait(500);
  const firstAfter = app.layout("id:chapter-row-0");
  const second = app.layout("id:chapter-row-1");
  expect(firstAfter).toBeTruthy();
  expect(second).toBeTruthy();
  expect(second!.height).toBeGreaterThan(1200);
  expect(second!.y).toBeGreaterThanOrEqual(firstAfter!.y + firstAfter!.height - 1);
});

test("jumping far down a long scroll book settles on the target chapter", async () => {
  const chapters = Array.from({ length: 6 }, (_, index) => ({
    title: `第${index + 1}章`,
    html: longHtml(`第${index + 1}章`, 140),
  }));
  const app = await openBook(await makeStorage(chapters, "scroll"), "稳定性测试书");
  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  await app.press("id:toc-item-5");
  await app.waitFor("id:reader");
  await app.waitUntil(() => {
    const progress = progressOf(app);
    return progress.chapter === 5 && (progress.fraction ?? 1) < 0.05;
  }, { timeout: 10000 });
  await app.wait(500);
  const progress = progressOf(app);
  expect(progress.chapter).toBe(5);
  expect(progress.fraction ?? 1).toBeLessThan(0.05);
  const row = app.layout("id:chapter-row-5");
  expect(row).toBeTruthy();
  expect(Math.abs(row!.y)).toBeLessThan(5);
});

test("a short final chapter is reported as complete at the bottom of scroll mode", async () => {
  const chapters = [
    { title: "第一章", html: longHtml("甲章", 120) },
    { title: "第二章", html: longHtml("乙章", 80) },
    { title: "尾声", html: "<p>最后一个字。</p>" },
  ];
  const app = await openBook(await makeStorage(chapters, "scroll"), "稳定性测试书");
  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  await app.press("id:toc-item-2");
  await app.waitFor("id:reader");
  await app.waitUntil(() => {
    const progress = progressOf(app);
    return progress.chapter === 2 && (progress.fraction ?? 0) > 0.99;
  }, { timeout: 10000 });
  await app.wait(500);
  const progress = progressOf(app);
  expect(progress.chapter).toBe(2);
  expect(progress.fraction).toBeGreaterThan(0.99);
  expect(progress.percent).toBe(100);
  expect(app.texts().join("\n")).toContain("最后一个字。");
});

test("a single-page final chapter is reported as complete in paged mode", async () => {
  const chapters = [
    { title: "第一章", html: longHtml("甲章", 120) },
    { title: "第二章", html: longHtml("乙章", 80) },
    { title: "尾声", html: "<p>最后一个字。</p>" },
  ];
  const app = await openBook(await makeStorage(chapters, "paged"), "稳定性测试书");
  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  await app.press("id:toc-item-2");
  await app.waitFor("id:reader");
  await app.waitUntil(() => {
    const progress = progressOf(app);
    return progress.chapter === 2 && (progress.fraction ?? 0) > 0.99;
  }, { timeout: 10000 });
  await app.wait(500);
  const progress = progressOf(app);
  expect(progress.chapter).toBe(2);
  expect(progress.fraction).toBeGreaterThan(0.99);
  expect(progress.percent).toBe(100);
  expect(app.texts().join("\n")).toContain("1 / 1");
  expect(app.texts().join("\n")).toContain("最后一个字。");
});

const png =
  "iVBORw0KGgoAAAANSUhEUgAAADwAAAB4CAIAAAAhVwZfAAAAgklEQVR4nO3OAQkAIBAAMSMZyUhGNob3MFiArX3uOOv7QDpMWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpa";

test("cover images keep their full width when max-height is a percentage", async () => {
  const cover =
    `<div style="text-align:center">` +
    `<img src="data:image/png;base64,${png}" width="1434" height="2048" alt="封面" ` +
    `style="width:auto;height:auto;max-width:100%;max-height:100%"></div>`;
  const chapters = [
    { title: "封面", html: cover },
    { title: "正文", html: "<p>正文。</p>" },
  ];
  const app = await openBook(await makeStorage(chapters, "scroll"), "稳定性测试书");
  const image = app.layout("label:封面");
  expect(image).toBeTruthy();
  expect(image!.width).toBeGreaterThan(335);
  expect(image!.height).toBeGreaterThan(450);
  expect(image!.height / image!.width).toBeGreaterThan(1.35);
});

test("scroll image height uses the real viewport instead of a fixed 800px", async () => {
  const chapters = [
    {
      title: "封面",
      html: `<div style="text-align:center"><img src="data:image/png;base64,${png}" width="1200" height="1800" alt="高封面"></div>`,
    },
    { title: "正文", html: "<p>正文。</p>" },
  ];
  const app = await openBook(
    await makeStorage(chapters, "scroll"),
    "稳定性测试书",
    { width: 900, height: 1400 },
  );
  await app.wait(500);
  const image = app.layout("label:高封面");
  expect(image).toBeTruthy();
  expect(image!.width).toBeGreaterThan(800);
  expect(image!.height).toBeGreaterThan(1200);
});
