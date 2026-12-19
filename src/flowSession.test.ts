import { expect, test } from "nsh/test";
import { DEFAULT_SETTINGS } from "./types";
import { LayoutCache, flowCacheKey, flowSettingsSignature } from "./flowSession";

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
