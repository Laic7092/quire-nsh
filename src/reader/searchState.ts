import type { BookAnnotation } from "../annotations";
import type { SearchHit, SearchSnapshot } from "../search";

export interface ReaderSearchProgress {
  searched: number;
  total: number;
}

export interface ReaderSearchState {
  open: boolean;
  query: string;
  results: SearchHit[];
  searching: boolean;
  progress: ReaderSearchProgress | null;
  total: number;
  truncated: boolean;
  unavailable: number;
  failed: number;
  stopped: boolean;
  error: string;
  ran: boolean;
  displayLimit: number;
  mark: BookAnnotation | null;
  hitIndex: number;
}

export const INITIAL_SEARCH_STATE: ReaderSearchState = {
  open: false,
  query: "",
  results: [],
  searching: false,
  progress: null,
  total: 0,
  truncated: false,
  unavailable: 0,
  failed: 0,
  stopped: false,
  error: "",
  ran: false,
  displayLimit: 80,
  mark: null,
  hitIndex: -1,
};

export function clearSearchResults(state: ReaderSearchState): ReaderSearchState {
  return {
    ...INITIAL_SEARCH_STATE,
    open: state.open,
    query: state.query,
  };
}

export function prepareSearch(state: ReaderSearchState, query: string): ReaderSearchState {
  return {
    ...state,
    query,
    searching: false,
    progress: null,
    stopped: false,
    error: "",
    ran: false,
    displayLimit: 80,
    mark: null,
    hitIndex: -1,
  };
}

export function startSearch(state: ReaderSearchState, totalChapters: number): ReaderSearchState {
  return {
    ...clearSearchResults(state),
    searching: true,
    ran: true,
    progress: { searched: 0, total: totalChapters },
  };
}

export function withSearchSnapshot(
  state: ReaderSearchState,
  snapshot: SearchSnapshot,
): ReaderSearchState {
  return {
    ...state,
    results: snapshot.hits,
    total: snapshot.totalHits,
    truncated: snapshot.truncated,
    unavailable: snapshot.unavailableChapters,
    failed: snapshot.failedChapters,
    progress: {
      searched: snapshot.searchedChapters,
      total: snapshot.totalChapters,
    },
  };
}

export function finishSearch(state: ReaderSearchState): ReaderSearchState {
  return { ...state, searching: false, progress: null };
}

export function failSearch(state: ReaderSearchState): ReaderSearchState {
  return { ...state, searching: false, progress: null, error: "搜索失败", ran: true };
}

export function haltSearch(state: ReaderSearchState): ReaderSearchState {
  return state.searching || state.progress
    ? { ...state, searching: false, progress: null }
    : state;
}

export function showMoreSearchResults(state: ReaderSearchState): ReaderSearchState {
  return { ...state, displayLimit: state.displayLimit + 80 };
}

export function visibleSearchResults(state: ReaderSearchState): SearchHit[] {
  return state.results.slice(0, state.displayLimit);
}

export function searchSummaryText(state: ReaderSearchState): string {
  const query = state.query.trim();
  if (!query) return "";
  if (state.searching) {
    let text = state.progress
      ? `正在搜索 ${state.progress.searched}/${state.progress.total} 章…`
      : "正在搜索…";
    if (state.total > 0) text += ` · 已找到 ${state.total} 处`;
    return text;
  }
  if (!state.ran) return "";
  if (state.error) return state.error;
  if (state.stopped) {
    return state.total > 0 ? `已停止，找到 ${state.total} 处结果` : "已停止搜索";
  }
  let text = state.total > 0 ? `${state.total} 处结果` : "没有找到";
  if (state.truncated) text += `（仅保留前 ${state.results.length} 条）`;
  if (state.unavailable > 0) text += ` · ${state.unavailable} 章未收录`;
  if (state.failed > 0) text += ` · ${state.failed} 章读取失败`;
  return text;
}
