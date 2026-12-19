import { expect, test } from "nsh/test";
import { DEFAULT_SETTINGS } from "./types";
import type { MeasureRequest, TextMeasure } from "./flowlayout";
import {
  LayoutCache,
  createFlowMeasurer,
  flowCacheKey,
  flowSettingsSignature,
} from "./flowSession";

function request(id: string): MeasureRequest {
  return { id, width: 300, textStyle: {}, nodes: [], plain: id };
}

function result(height = 20): TextMeasure {
  return { lines: [], height };
}

test("layout cache is bounded and refreshes entries on use", () => {
  const cache = new LayoutCache<number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  expect(cache.get("a")).toBe(1);
  cache.set("c", 3);
  expect(cache.has("a")).toBe(true);
  expect(cache.has("b")).toBe(false);
  expect(cache.size()).toBe(2);
  cache.set("a", 4);
  expect(cache.get("a")).toBe(4);
  expect(cache.size()).toBe(2);
  cache.delete("a");
  expect(cache.has("a")).toBe(false);
  cache.clear();
  expect(cache.size()).toBe(0);
});

test("layout cache keys include content, viewport, settings, annotations and fonts", () => {
  const base = {
    documentKey: "0:abc",
    chapter: 0,
    width: 320,
    height: 500,
    settings: DEFAULT_SETTINGS,
    annotations: [],
    fontRevision: 0,
  };
  const key = flowCacheKey(base);
  expect(flowCacheKey({ ...base })).toBe(key);
  expect(flowCacheKey({ ...base, documentKey: "0:def" })).not.toBe(key);
  expect(flowCacheKey({ ...base, width: 321 })).not.toBe(key);
  expect(flowCacheKey({ ...base, height: 501 })).not.toBe(key);
  expect(flowCacheKey({ ...base, fontRevision: 1 })).not.toBe(key);
  expect(
    flowCacheKey({ ...base, settings: { ...DEFAULT_SETTINGS, theme: "dark" } }),
  ).not.toBe(key);
  expect(
    flowCacheKey({
      ...base,
      annotations: [
        {
          id: "h1",
          kind: "highlight",
          chapter: 0,
          fraction: 0.2,
          text: "海风",
          createdAt: 1,
        },
      ],
    }),
  ).not.toBe(key);
  // An annotation in another chapter does not invalidate this chapter.
  expect(
    flowCacheKey({
      ...base,
      annotations: [
        {
          id: "h2",
          kind: "highlight",
          chapter: 1,
          fraction: 0.2,
          text: "海风",
          createdAt: 1,
        },
      ],
    }),
  ).toBe(key);
});

test("settings signature tracks typography and theme", () => {
  const key = flowSettingsSignature(DEFAULT_SETTINGS);
  expect(flowSettingsSignature({ ...DEFAULT_SETTINGS })).toBe(key);
  expect(flowSettingsSignature({ ...DEFAULT_SETTINGS, fontSize: 22 })).not.toBe(key);
  expect(flowSettingsSignature({ ...DEFAULT_SETTINGS, theme: "dark" })).not.toBe(key);
});

test("flow measurer runs jobs in order and batches their requests", async () => {
  const measurer = createFlowMeasurer(2);
  const seen: string[] = [];
  const done = measurer.measure(
    [request("a"), request("b"), request("c")],
    (id) => seen.push(id),
  );
  expect(measurer.requests().map((item) => item.id)).toEqual(["a", "b"]);
  expect(measurer.version()).toBe(1);
  measurer.report(measurer.version(), "a", result());
  measurer.report(measurer.version(), "b", result());
  expect(seen).toEqual(["a", "b"]);
  expect(measurer.requests().map((item) => item.id)).toEqual(["c"]);
  measurer.report(measurer.version(), "c", result());
  const results = await done;
  expect(Array.from(results?.keys() ?? [])).toEqual(["a", "b", "c"]);
  expect(measurer.requests().length).toBe(0);
});

test("flow measurer ignores stale reports and cancels queued jobs", async () => {
  const measurer = createFlowMeasurer(1);
  const first = measurer.measure([request("a")]);
  const second = measurer.measure([request("b")]);
  const oldVersion = measurer.version();
  measurer.report(oldVersion + 99, "a", result());
  expect(measurer.requests().map((item) => item.id)).toEqual(["a"]);
  measurer.cancel();
  expect(await first).toBeNull();
  expect(await second).toBeNull();
  expect(measurer.requests().length).toBe(0);

  // A new job after cancellation starts with a fresh version.
  const third = measurer.measure([request("c")]);
  expect(measurer.version()).not.toBe(oldVersion);
  measurer.report(measurer.version(), "c", result());
  expect((await third)?.has("c")).toBe(true);
});

test("a throwing measurement listener does not stall later batches", async () => {
  const measurer = createFlowMeasurer(1);
  const done = measurer.measure([request("a"), request("b")], () => {
    throw new Error("listener failed");
  });
  expect(() => measurer.report(measurer.version(), "a", result())).toThrow("listener failed");
  expect(measurer.requests().map((item) => item.id)).toEqual(["b"]);
  expect(() => measurer.report(measurer.version(), "b", result())).toThrow("listener failed");
  expect(Array.from((await done)?.keys() ?? [])).toEqual(["a", "b"]);
});
