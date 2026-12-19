import { test } from "nsh/test";
import {
  buildChapterFlow,
  layoutChapterFlow,
  parseChapterDocument,
  styleChapter,
} from "../src/chapterFlow";
import {
  computeFlowLayout,
  paginateFlow,
  type MeasureRequest,
  type TextMeasure,
} from "../src/flowlayout";
import { chapterHtml } from "../src/reading";
import {
  plainText,
  prepareChapterSegments,
  prepareChapterSegmentsInJs,
  prepareChapterSegmentsLazy,
} from "../src/segments";
import type { FlowMeasureSink } from "../src/flowSession";
import { PALETTES } from "../src/theme";
import { DEFAULT_SETTINGS, type ReaderSettings } from "../src/types";

function fakeRequestMeasures(requests: readonly MeasureRequest[]): Map<string, TextMeasure> {
  const measured = new Map<string, TextMeasure>();
  for (const request of requests) {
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
  return measured;
}

function fakeMeasures(flow: ReturnType<typeof buildChapterFlow>): Map<string, TextMeasure> {
  return fakeRequestMeasures(flow.measures);
}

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

  const jsTotals = new Map<number, number>();

  console.log("");
  console.log("JS fallback full chapter (ms, all segments parsed/styled/built/laid out/paginated; fake text measure)");
  console.log("paragraphs\tprepare\tstyle\tbuild\tmeasure\tlayout\tpaginate\ttotal\tpages\tsegments");
  for (const count of [60, 300, 1000, 3000]) {
    const html = chapterHtml("txt", "性能之书", paragraphBody(count));
    const t0 = performance.now();
    const plan = prepareChapterSegmentsLazy(html);
    for (let index = 0; index < plan.segments.length || plan.stream!.hasMore(); index += 1) {
      if (index >= plan.segments.length) plan.stream!.ensure(index);
      void plainText(plan.segments[index]!);
    }
    const t1 = performance.now();
    let styleMs = 0;
    let buildMs = 0;
    let measureMs = 0;
    let layoutMs = 0;
    let paginateMs = 0;
    let pages = 0;
    const measured = new Map<string, TextMeasure>();
    for (const root of plan.segments) {
      if (!root) continue;
      let at = performance.now();
      const styled = styleChapter(
        { root, sheets: plan.sheets },
        { settings, palette: PALETTES.light, width, height },
      );
      styleMs += performance.now() - at;
      at = performance.now();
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
      buildMs += performance.now() - at;
      at = performance.now();
      for (const [id, measure] of fakeMeasures(flow)) measured.set(id, measure);
      measureMs += performance.now() - at;
      at = performance.now();
      const laidOut = computeFlowLayout(flow, measured, settings);
      layoutMs += performance.now() - at;
      at = performance.now();
      pages += paginateFlow(laidOut, height, { orphans: 2, widows: 2 }).length;
      paginateMs += performance.now() - at;
    }
    const t2 = performance.now();
    jsTotals.set(count, t2 - t0);
    console.log(
      `${count}\t\t${(t1 - t0).toFixed(1)}\t${styleMs.toFixed(1)}\t${buildMs.toFixed(1)}\t${measureMs.toFixed(1)}\t${layoutMs.toFixed(1)}\t${paginateMs.toFixed(1)}\t${(t2 - t0).toFixed(1)}\t${pages}\t\t${plan.segments.length}`,
    );
  }

  const sink: FlowMeasureSink = {
    async measure(requests) {
      return fakeRequestMeasures(requests);
    },
  };

  console.log("");
  console.log("native full chapter (ms, Rust DOM/CSS/flow layout, hydrated FlowLayout; fake text measure)");
  console.log("paragraphs\tprepare\tlayout\tpaginate\ttotal\tpages\tsegments");
  const nativeTotals = new Map<number, number>();
  for (const count of [60, 300, 1000, 3000]) {
    const html = chapterHtml("txt", "性能之书", paragraphBody(count));
    const t0 = performance.now();
    const plan = prepareChapterSegmentsLazy(html, { nativeRoots: true });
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
      const layout = await layoutChapterFlow(
        {
          document: { root, sheets: plan.sheets },
          chapter: 0,
          width,
          height,
          settings,
          palette: PALETTES.light,
          annotations: [],
          imageSizes: new Map(),
        },
        sink,
      );
      layoutMs += performance.now() - at;
      at = performance.now();
      if (layout) pages += paginateFlow(layout, height, { orphans: 2, widows: 2 }).length;
      paginateMs += performance.now() - at;
    }
    const t2 = performance.now();
    nativeTotals.set(count, t2 - t0);
    console.log(
      `${count}\t\t${(t1 - t0).toFixed(1)}\t${layoutMs.toFixed(1)}\t${paginateMs.toFixed(1)}\t${(t2 - t0).toFixed(1)}\t${pages}\t\t${plan.segments.length}`,
    );
  }

  console.log("");
  console.log("same-run direct comparison (full chapter total ms)");
  console.log("paragraphs\tjs_fallback\tnative\tspeedup");
  for (const count of [60, 300, 1000, 3000]) {
    const js = jsTotals.get(count) ?? 0;
    const native = nativeTotals.get(count) ?? 0;
    console.log(
      `${count}\t\t${js.toFixed(1)}\t\t${native.toFixed(1)}\t${(js / Math.max(0.01, native)).toFixed(2)}x`,
    );
  }

  console.log("");
  console.log("CSS-heavy JS pipeline (ms, 300 paragraphs)");
  console.log("css_rules\tparse\tstyle\tlayout\tpaginate\tpages");
  for (const rules of [0, 100, 500, 2000]) {
    const css = Array.from(
      { length: rules },
      (_, index) =>
        `.unused-${index} { color: #${((index * 123456) & 0xffffff).toString(16).padStart(6, "0")}; }`,
    ).join("\n");
    const html = `<style>${css}</style>${paragraphBody(300)}`;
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
    const laidOut = computeFlowLayout(flow, fakeMeasures(flow), settings);
    const t3 = performance.now();
    const pages = paginateFlow(laidOut, height, { orphans: 2, widows: 2 });
    const t4 = performance.now();
    console.log(
      `${rules}\t\t${(t1 - t0).toFixed(1)}\t${(t2 - t1).toFixed(1)}\t${(t3 - t2).toFixed(1)}\t${(t4 - t3).toFixed(1)}\t${pages.length}`,
    );
  }

  console.log("");
  console.log("segment splitting (ms, native Rust splitter vs pure-JS fallback)");
  console.log("paragraphs\tnative_plan\tnative_first\tnative_all\tjs_plan\tsegments\tspeedup");
  for (const count of [60, 300, 1000, 3000]) {
    const html = chapterHtml("txt", "性能之书", paragraphBody(count));
    const n0 = performance.now();
    const nativePlan = prepareChapterSegments(html);
    const n1 = performance.now();
    void nativePlan.segments[0];
    const n2 = performance.now();
    for (let index = 1; index < nativePlan.segmentChars.length; index += 1) {
      void nativePlan.segments[index];
    }
    const n3 = performance.now();
    const j0 = performance.now();
    prepareChapterSegmentsInJs(html);
    const j1 = performance.now();
    const nativeAll = n3 - n0;
    const jsPlan = j1 - j0;
    console.log(
      `${count}\t\t${(n1 - n0).toFixed(1)}\t\t${(n2 - n0).toFixed(1)}\t\t${nativeAll.toFixed(1)}\t\t${jsPlan.toFixed(1)}\t\t${nativePlan.segmentChars.length}\t\t${(jsPlan / Math.max(0.01, nativeAll)).toFixed(1)}x`,
    );
  }
});
