import { expect, test } from "nsh/test";
import type { SearchHit, SearchSnapshot } from "../search";
import {
  INITIAL_SEARCH_STATE,
  clearSearchResults,
  failSearch,
  finishSearch,
  haltSearch,
  prepareSearch,
  searchSummaryText,
  showMoreSearchResults,
  startSearch,
  visibleSearchResults,
  withSearchSnapshot,
} from "./searchState";

function hit(offset: number): SearchHit {
  return {
    chapter: 0,
    title: "一",
    offset,
    length: 1,
    matchText: "字",
    snippet: "字",
    ranges: [{ start: 0, end: 1 }],
    fraction: 0,
    blockId: "b1",
    blockOffset: offset,
  };
}

function snapshot(hits: SearchHit[], extra: Partial<SearchSnapshot> = {}): SearchSnapshot {
  return {
    hits,
    totalHits: hits.length,
    searchedChapters: 1,
    totalChapters: 2,
    unavailableChapters: 0,
    failedChapters: 0,
    truncated: false,
    done: false,
    cancelled: false,
    ...extra,
  };
}

test("drives search progress, snapshots and summaries from one state", () => {
  let state = prepareSearch(INITIAL_SEARCH_STATE, "字");
  expect(state.mark).toBeNull();
  state = startSearch(state, 4);
  expect(state.searching).toBe(true);
  expect(searchSummaryText(state)).toBe("正在搜索 0/4 章…");
  state = withSearchSnapshot(state, snapshot([hit(0), hit(1)], { totalChapters: 4 }));
  expect(searchSummaryText(state)).toBe("正在搜索 1/4 章… · 已找到 2 处");
  state = finishSearch(state);
  expect(searchSummaryText(state)).toBe("2 处结果");
  state = withSearchSnapshot(state, snapshot([hit(0)], { unavailableChapters: 1, failedChapters: 2 }));
  expect(searchSummaryText(state)).toBe("1 处结果 · 1 章未收录 · 2 章读取失败");
});

test("clears, halts, fails and paginates without stale fields", () => {
  let state = startSearch(prepareSearch(INITIAL_SEARCH_STATE, "字"), 1);
  state = withSearchSnapshot(state, snapshot([hit(0)], { truncated: true }));
  state = haltSearch(state);
  expect(state.searching).toBe(false);
  expect(state.progress).toBeNull();
  state = { ...state, stopped: true };
  expect(searchSummaryText(state)).toBe("已停止，找到 1 处结果");
  state = failSearch(state);
  expect(searchSummaryText(state)).toBe("搜索失败");
  const many = Array.from({ length: 90 }, (_, index) => hit(index));
  const loaded = withSearchSnapshot(startSearch(INITIAL_SEARCH_STATE, 1), snapshot(many));
  expect(visibleSearchResults(loaded).length).toBe(80);
  expect(visibleSearchResults(showMoreSearchResults(loaded)).length).toBe(90);
  const cleared = clearSearchResults(loaded);
  expect(cleared.results).toEqual([]);
  expect(cleared.displayLimit).toBe(80);
  expect(cleared.mark).toBeNull();
});
