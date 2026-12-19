import { expect, open, test } from "nsh/test";
import {
  buildChapterFlow,
  parseChapterDocument,
  styleChapter,
} from "../src/chapterFlow";
import { computeFlowLayout, paginateFlow, type TextMeasure } from "../src/flowlayout";
import { PALETTES } from "../src/theme";
import { DEFAULT_SETTINGS, type ReaderSettings } from "../src/types";

function seed(paragraphs: number): Record<string, string> {
  const body = "<p>海风一直吹着，船一直往前。船上的灯亮了一夜，天亮时才慢慢暗下去。</p>".repeat(paragraphs);
  return {
    "quire.index": JSON.stringify([{
      id: "perf",
      title: "性能之书",
      author: "",
      format: "txt",
      chapters: 1,
      addedAt: 1,
      openedAt: 2,
      percent: 0,
    }]),
    "quire.book.perf": JSON.stringify({
      title: "性能之书",
      author: "",
      format: "txt",
      chapters: [{ title: "第 1 章", html: body }],
      toc: [{ title: "第 1 章", chapter: 0 }],
    }),
    "quire.progress.perf": JSON.stringify({ chapter: 0, fraction: 0, percent: 0, updatedAt: 3 }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.75,
      theme: "light",
      mode: "paged",
    }),
  };
}

function label(app: { texts(): string[] }): string {
  return app.texts().find((text) => /^\d+ \/ \d+$/.test(text)) ?? "none";
}

interface Counts {
  layouts: number;
  textMeasures: number;
}

/** `workCounts()` is headless-only; on a real host the counts show as `-`. */
function countsOf(app: { workCounts(): Counts }): Counts | null {
  try {
    return app.workCounts();
  } catch {
    return null;
  }
}

function diffCount(value: number | null, before: Counts | null): string {
  if (value === null || before === null) return "-";
  return String(value);
}

test("paged benchmark", async () => {
  console.log("paged benchmark (wall ms includes test-harness settling; layouts/texts are deterministic headless work counts)");
  console.log("paragraphs\topen_ms\topen_layouts\topen_texts\tturn_wait_ms\tturn_layouts\tturn_texts\tpress_ms\tpages");
  for (const count of [60, 300, 1000, 3000]) {
    const app = await open("../App.tsx", { storage: seed(count) });
    await app.waitFor("id:library");
    const beforeOpen = countsOf(app);
    const start = Date.now();
    await app.press("text:性能之书");
    await app.waitFor("id:page-text");
    const elapsed = Date.now() - start;
    const opened = countsOf(app);
    const beforeTurn = label(app);
    const beforeTurnWork = countsOf(app);
    const turnStart = Date.now();
    await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
    await app.wait(80);
    await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
    const waitStart = Date.now();
    while (label(app) === beforeTurn && Date.now() - waitStart < 2000) await app.wait(5);
    const turnMs = Date.now() - turnStart;
    const turned = countsOf(app);
    // On a real host (no work counts), keep turning for a few seconds so
    // `--fps -v` logs settle page-turn readings after the open frames age out.
    if (beforeOpen === null) {
      await app.wait(500);
      for (let i = 0; i < 3; i += 1) {
        await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
        await app.wait(80);
        await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
        await app.wait(250);
      }
      await app.wait(900);
    }
    // A press that does not paginate: the test harness's own floor.
    const pressStart = Date.now();
    await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
    const pressMs = Date.now() - pressStart;
    const openLayouts =
      beforeOpen && opened ? opened.layouts - beforeOpen.layouts : null;
    const openTexts =
      beforeOpen && opened ? opened.textMeasures - beforeOpen.textMeasures : null;
    const turnLayouts =
      beforeTurnWork && turned ? turned.layouts - beforeTurnWork.layouts : null;
    const turnTexts =
      beforeTurnWork && turned ? turned.textMeasures - beforeTurnWork.textMeasures : null;
    console.log(
      `${count}\t\t${elapsed}\t${diffCount(openLayouts, beforeOpen)}\t\t${diffCount(openTexts, beforeOpen)}\t\t${turnMs}\t\t${diffCount(turnLayouts, beforeTurnWork)}\t\t${diffCount(turnTexts, beforeTurnWork)}\t\t${pressMs}\t\t${beforeTurn}`,
    );
  }

  console.log("");
  console.log("pure pipeline (ms)");
  console.log("paragraphs\tparse\tstyle\tlayout\tpaginate\tpages");
  const settings: ReaderSettings = {
    ...DEFAULT_SETTINGS,
    fontSize: 18,
    lineHeight: 1.75,
    pageMargin: 22,
    paragraphSpacing: 0,
    theme: "light",
    mode: "paged",
    pageAnimation: "slide",
  };
  const width = 346;
  const height = 704;
  for (const count of [60, 300, 1000, 3000]) {
    const html = "<p>海风一直吹着，船一直往前。船上的灯亮了一夜，天亮时才慢慢暗下去。</p>".repeat(count);
    const t0 = performance.now();
    const document = parseChapterDocument(html);
    const t1 = performance.now();
    const styled = styleChapter(document, {
      settings,
      palette: PALETTES.light,
      width,
      height,
    });
    const t2 = performance.now();
    const flow = buildChapterFlow({
      styled,
      width,
      height,
      settings,
      palette: PALETTES.light,
      annotations: [],
      chapter: 0,
      imageSizes: new Map(),
    });
    const measured = new Map<string, TextMeasure>();
    for (const request of flow.measures) {
      const fontSize = typeof request.textStyle.fontSize === "number" ? request.textStyle.fontSize : 16;
      const lineHeight =
        typeof request.textStyle.lineHeight === "number"
          ? request.textStyle.lineHeight
          : fontSize * 1.4;
      const perLine = Math.max(1, Math.floor(request.width / Math.max(1, fontSize)));
      const lines = [];
      for (let at = 0; at < Math.max(1, request.plain.length); at += perLine) {
        const text = request.plain.slice(at, at + perLine);
        lines.push({
          text,
          x: 0,
          y: lines.length * lineHeight,
          width: request.width,
          height: lineHeight,
          ascender: lineHeight * 0.8,
          descender: lineHeight * 0.2,
        });
      }
      measured.set(request.id, { lines, height: lines.length * lineHeight });
    }
    const laidOut = computeFlowLayout(flow, measured, settings);
    const t3 = performance.now();
    const pages = paginateFlow(laidOut, height, { orphans: 2, widows: 2 });
    const t4 = performance.now();
    console.log(
      `${count}\t\t${(t1 - t0).toFixed(1)}\t${(t2 - t1).toFixed(1)}\t${(t3 - t2).toFixed(1)}\t${(t4 - t3).toFixed(1)}\t${pages.length}`,
    );
  }
  expect(true).toBe(true);
});
