import { expect, open, test } from "nsh/test";
import { QuireContent } from "quire-content";

import "./testStorage";

const dataDir = process.dataDir ?? ".quire-data";
const benchDir = `${dataDir}/bench`;

interface RealBook {
  file: string;
  query: string;
  highlight: string;
}

interface RustMetrics {
  chapterReads: number;
  chapterReadMs: number;
  measurePlans: number;
  measurePlanMs: number;
  measureWaits: number;
  measureWaitMs: number;
  layoutApplies: number;
  layoutApplyMs: number;
  renderIndexes: number;
  renderIndexMs: number;
  renderCalls: number;
  renderMs: number;
  renderElements: number;
  chunkActivations: number;
}

const BOOKS: RealBook[] = [
  { file: "xiyouji.epub", query: "孙悟空", highlight: "西游记" },
  { file: "guangzhizi.txt", query: "长弓", highlight: "一个懒惰的少年" },
];

function readBook(name: string): { name: string; data: Uint8Array } {
  return { name, data: QuireContent.readBytesFile(`${benchDir}/${name}`) };
}

function indexOf(app: { storage(): Record<string, string> }): { id: string; title: string; chapters?: number }[] {
  return JSON.parse(app.storage()["quire.index"] ?? "[]") as { id: string; title: string; chapters?: number }[];
}

function now(): number {
  return performance.now();
}

function resetMetrics(): void {
  QuireContent.takeMetrics();
}

function takeMetrics(): RustMetrics {
  return JSON.parse(QuireContent.takeMetrics()) as RustMetrics;
}

function stageLine(label: string, metrics: RustMetrics): string {
  const rust =
    metrics.chapterReadMs +
    metrics.measurePlanMs +
    metrics.layoutApplyMs +
    metrics.renderIndexMs +
    metrics.renderMs;
  const ms = (value: number) => value.toFixed(2);
  return [
    `${label}: rust=${ms(rust)}ms`,
    `read=${ms(metrics.chapterReadMs)}ms/${metrics.chapterReads}`,
    `plan=${ms(metrics.measurePlanMs)}ms/${metrics.measurePlans}`,
    `wait=${ms(metrics.measureWaitMs)}ms/${metrics.measureWaits}`,
    `layout=${ms(metrics.layoutApplyMs)}ms/${metrics.layoutApplies}`,
    `index=${ms(metrics.renderIndexMs)}ms/${metrics.renderIndexes}`,
    `render=${ms(metrics.renderMs)}ms/${metrics.renderCalls}/${metrics.renderElements}el`,
    `chunks=${metrics.chunkActivations}`,
  ].join(" ");
}

async function readLinear(app: any): Promise<number> {
  const steps = 10;
  for (let index = 0; index < steps; index++) {
    await app.wheel("id:reader-scroll", { y: 1200 });
  }
  return steps;
}

test("e2e real import, reading, search, jump, highlight", async () => {
  const app = await open("../App.tsx", { platform: "linux", width: 390, height: 844 });
  await app.waitFor("id:library");
  resetMetrics();
  const lines: string[] = [];
  for (const bookSpec of BOOKS) {
    const beforeIds = new Set(indexOf(app).map((item) => item.id));
    const book = readBook(bookSpec.file);
    const t0 = now();
    app.onPick(() => [book]);
    await app.press("id:import");
    await app.waitUntil(() => indexOf(app).some((item) => !beforeIds.has(item.id)));
    const meta = indexOf(app).find((item) => !beforeIds.has(item.id))!;
    await app.waitFor(`id:book-${meta.id}`);
    const importWall = now() - t0;
    const baseStorage = app.storage();

    resetMetrics();
    await app.press(`id:book-${meta.id}`);
    await app.waitFor("id:reader");
    await app.waitUntil(() => app.texts().some((text) => text.length > 20));
    const openMetrics = takeMetrics();

    resetMetrics();
    const steps = await readLinear(app);
    const scroll = takeMetrics();

    await app.press("id:reader-toc");
    await app.waitFor("id:toc-list");
    resetMetrics();
    await app.press("id:toc-item-1");
    await app.waitFor("id:reader");
    await app.waitUntil(() => app.texts().some((text) => text.length > 20));
    const tocJump = takeMetrics();

    await app.press("id:reader-search");
    await app.waitFor("id:search-sheet");
    await app.type("id:search-input", bookSpec.query);
    const t8 = now();
    await app.press("id:search-submit");
    await app.waitFor("id:search-result-0");
    const searchWall = now() - t8;

    resetMetrics();
    await app.press("id:search-result-0");
    await app.waitFor("id:reader");
    await app.waitUntil(() => app.texts().join("").includes(bookSpec.query));
    const searchJump = takeMetrics();

    await app.back();
    await app.waitFor("id:library");
    const stored = {
      ...baseStorage,
      [`quire.annotations.${meta.id}`]: JSON.stringify([
      {
        id: "bench-h1",
        kind: "highlight",
        chapter: 0,
        fraction: 0,
        text: bookSpec.highlight,
        createdAt: 1,
      },
      ]),
    };
    const highlighted = await open("../App.tsx", {
      platform: "linux",
      width: 390,
      height: 844,
      storage: stored,
    });
    await highlighted.waitFor("id:library");
    resetMetrics();
    await highlighted.press(`id:book-${meta.id}`);
    await highlighted.waitFor("id:reader");
    await highlighted.waitUntil(() => highlighted.texts().some((text) => text.length > 20));
    await highlighted.waitUntil(
      () => !!highlighted.spanStyle(`id:chapter-row-0 >> text:${bookSpec.highlight}`)?.backgroundColor,
    );
    const highlight = takeMetrics();

    const bookReport = [
      `${bookSpec.file}: size=${(book.data.length / 1024 / 1024).toFixed(2)}MB chapters=${meta.chapters ?? "?"} importWall=${importWall.toFixed(1)}ms(含harness)`,
      stageLine("open", openMetrics),
      stageLine(`scroll(${steps})`, scroll),
      stageLine("toc-jump", tocJump),
      `search: wall=${searchWall.toFixed(1)}ms(JS+debounce+harness)`,
      stageLine("search-jump", searchJump),
      stageLine("highlight", highlight),
    ].join("\n");
    lines.push(bookReport);
  }
  const report = lines.join("\n\n") + "\n";
  console.log(report);
  QuireContent.writeText(`${benchDir}/e2e_report.txt`, report);
  expect(lines.length).toBe(BOOKS.length);
}, 120000);
