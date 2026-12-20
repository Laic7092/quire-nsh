import { expect, open, test } from "nsh/test";
import { bookStorage } from "./src/testStorage";

const TITLE = "性能测试书";

function performanceStorage(mode: "scroll" | "paged"): Record<string, string> {
  const paragraphs = Array.from({ length: 240 }, (_, index) =>
    index === 100
      ? "<p>目标段落在这里 海风一直吹着。</p>"
      : `<p>性能段落${index} 海风一直吹着。</p>`,
  ).join("");
  const chapters = [{ title: "性能章", html: paragraphs }];
  return {
    "quire.index": JSON.stringify([
      {
        id: "perf1",
        title: TITLE,
        author: "测试",
        format: "txt",
        chapters: chapters.length,
        addedAt: 1,
        openedAt: 2,
        percent: 0,
      },
    ]),
    ...bookStorage("perf1", {
      title: TITLE,
      author: "测试",
      format: "txt",
      chapters,
      toc: [{ title: "性能章", chapter: 0 }],
    }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.7,
      pageMargin: 20,
      paragraphSpacing: 0,
      theme: "light",
      mode,
      pageAnimation: "slide",
    }),
  };
}

async function openPerformanceBook(mode: "scroll" | "paged") {
  const app = await open("./App.tsx", {
    platform: "linux",
    width: 390,
    height: 844,
    storage: performanceStorage(mode),
  });
  await app.waitFor("id:library");
  await app.press(`text:${TITLE}`);
  await app.waitFor("id:reader");
  await app.wait(800);
  return app;
}

test("switching theme repaints without re-measuring reader text", async () => {
  const app = await openPerformanceBook("scroll");
  await app.press("id:reader-settings");
  await app.waitFor("id:settings-sheet");
  const beforeBackground = app.viewStyle("id:reader")?.backgroundColor;
  const beforeTextColor = app.spanStyle("text:性能段落0").color;
  const before = app.workCounts();
  await app.press("id:theme-dark");
  await app.waitUntil(() => app.viewStyle("id:reader")?.backgroundColor !== beforeBackground);
  await app.waitUntil(() => app.spanStyle("text:性能段落0").color !== beforeTextColor);
  await app.wait(120);
  const after = app.workCounts();
  // The settings sheet repaints, but the measured chapter text is reused.
  expect(after.textMeasures - before.textMeasures).toBe(0);
});

test("turning a page reuses the measured layout", async () => {
  const app = await openPerformanceBook("paged");
  const label = () => app.texts().find((text) => /^\d+ \/ \d+$/.test(text)) ?? "";
  const first = label();
  const before = app.workCounts();
  await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
  await app.waitUntil(() => {
    const current = label();
    return current.length > 0 && current !== first;
  });
  await app.wait(150);
  const after = app.workCounts();
  // Only page furniture / the newly visible page can need native text
  // measurement; a regression to full-chapter re-measure would be hundreds.
  expect(after.textMeasures - before.textMeasures).toBeLessThanOrEqual(8);
});

test("jumping to a search hit adds a render-time highlight without re-measuring", async () => {
  const app = await openPerformanceBook("scroll");
  await app.press("id:reader-search");
  await app.waitFor("id:search-sheet");
  await app.type("id:search-input", "目标段落");
  await app.press("id:search-submit");
  await app.waitFor("id:search-result-0");
  const before = app.workCounts();
  await app.press("id:search-result-0");
  await app.waitFor("id:reader");
  await app.wait(350);
  const after = app.workCounts();
  expect(app.texts().join("\n")).toContain("目标段落在这里");
  expect(app.spanStyle("text:目标段落").backgroundColor).toBeTruthy();
  expect(after.textMeasures - before.textMeasures).toBeLessThanOrEqual(8);
});

test("scrolling inside a render chunk mounts nothing new", async () => {
  const app = await openPerformanceBook("scroll");
  const before = app.workCounts();
  await app.scroll("id:reader-scroll", 6);
  await app.wait(150);
  const after = app.workCounts();
  // A tiny scroll stays inside one 512pt render chunk and emits no position
  // change, so the app core does no work at all.
  expect(after.ops - before.ops).toBe(0);
  expect(after.commits - before.commits).toBe(0);
  expect(after.mountItems - before.mountItems).toBe(0);
  expect(after.layouts - before.layouts).toBe(0);
  expect(after.textMeasures - before.textMeasures).toBe(0);
});
