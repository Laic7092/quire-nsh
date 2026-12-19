import { test } from "nsh/test";
import { layoutChapterFlow } from "../src/chapterFlow";
import { paginateFlow } from "../src/flowlayout";
import { chapterHtml } from "../src/reading";
import {
  plainText,
  prepareChapterSegments,
  prepareChapterSegmentsLazy,
} from "../src/segments";
import { PALETTES } from "../src/theme";
import { DEFAULT_SETTINGS, type ReaderSettings } from "../src/types";

function paragraph(index: number): string {
  return `第${index}段：海风一直吹着，船一直往前。船上的灯亮了一夜，天亮时才慢慢暗下去。`;
}

function paragraphBody(count: number, offset = 0): string {
  let out = "";
  for (let index = 0; index < count; index += 1) {
    out += `<p>${paragraph(offset + index)}</p>`;
  }
  return out;
}

test("full chapter layout benchmark", async () => {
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

  console.log("");
  console.log("native full chapter (ms, Rust DOM/CSS/flow layout, hydrated FlowLayout; fake text measure)");
  console.log("paragraphs\tprepare\tlayout\tpaginate\ttotal\tpages\tsegments");
  for (const count of [60, 300, 1000, 3000]) {
    const html = chapterHtml("txt", "性能之书", paragraphBody(count));
    const t0 = performance.now();
    const plan = prepareChapterSegmentsLazy(html);
    for (let index = 0; index < plan.segments.length || plan.stream!.hasMore(); index += 1) {
      if (index >= plan.segments.length) plan.stream!.ensure(index);
      void plan.segments[index];
    }
    const t1 = performance.now();
    let layoutMs = 0;
    let paginateMs = 0;
    let pages = 0;
    for (const root of plan.segments) {
      if (!root) continue;
      let at = performance.now();
      const layout = await layoutChapterFlow({
        document: { root, sheets: plan.sheets },
        chapter: 0,
        width,
        height,
        settings,
        palette: PALETTES.light,
        annotations: [],
        imageSizes: new Map(),
      });
      layoutMs += performance.now() - at;
      at = performance.now();
      if (layout) pages += paginateFlow(layout, height).length;
      paginateMs += performance.now() - at;
    }
    const t2 = performance.now();
    console.log(
      `${count}\t\t${(t1 - t0).toFixed(1)}\t${layoutMs.toFixed(1)}\t${paginateMs.toFixed(1)}\t${(t2 - t0).toFixed(1)}\t${pages}\t\t${plan.segments.length}`,
    );
    void plainText;
  }

  console.log("");
  console.log("native CSS-heavy pipeline (ms, 300 paragraphs)");
  console.log("css_rules\tprepare\tlayout\tpaginate\tpages");
  for (const rules of [0, 100, 500, 2000]) {
    const css = Array.from(
      { length: rules },
      (_, index) =>
        `.unused-${index} { color: #${((index * 123456) & 0xffffff).toString(16).padStart(6, "0")}; }`,
    ).join("\n");
    const html = `<style>${css}</style>${paragraphBody(300)}`;
    const t0 = performance.now();
    const plan = prepareChapterSegments(html);
    const t1 = performance.now();
    const layout = await layoutChapterFlow({
      document: { root: plan.segments[0], sheets: plan.sheets },
      chapter: 0,
      width,
      height,
      settings,
      palette: PALETTES.light,
      annotations: [],
      imageSizes: new Map(),
    });
    const t2 = performance.now();
    const pages = layout ? paginateFlow(layout, height) : [];
    const t3 = performance.now();
    console.log(
      `${rules}\t\t${(t1 - t0).toFixed(1)}\t${(t2 - t1).toFixed(1)}\t${(t3 - t2).toFixed(1)}\t${pages.length}`,
    );
  }
});
