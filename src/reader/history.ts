import type { BookAnnotation } from "../annotations";
import type { SearchTarget } from "../reading";

export interface HistoryEntry {
  chapter: number;
  fraction: number;
  target?: SearchTarget;
  mark?: BookAnnotation;
  searchHitIndex?: number;
}

export interface HistoryState {
  entries: HistoryEntry[];
  index: number;
}

export interface HistoryPosition {
  chapter: number;
  fraction: number;
}

export function createHistory(chapter: number, fraction: number): HistoryState {
  return { entries: [{ chapter, fraction }], index: 0 };
}

export function currentHistoryEntry(state: HistoryState): HistoryEntry | undefined {
  return state.entries[state.index];
}

export function updateHistoryPosition(
  state: HistoryState,
  position: HistoryPosition,
): HistoryState {
  const current = state.entries[state.index];
  if (!current) return state;
  if (current.chapter === position.chapter && current.fraction === position.fraction) {
    return state;
  }
  const entries = state.entries.slice();
  entries[state.index] = {
    ...current,
    chapter: position.chapter,
    fraction: position.fraction,
  };
  return { entries, index: state.index };
}

export function recordHistory(
  state: HistoryState,
  position: HistoryPosition,
  entry: HistoryEntry,
): HistoryState {
  const entries = state.entries.slice(0, state.index + 1);
  const current = entries[state.index];
  if (current) {
    entries[state.index] = {
      ...current,
      chapter: position.chapter,
      fraction: position.fraction,
    };
  }
  entries.push({ ...entry });
  return { entries, index: entries.length - 1 };
}

export function moveHistory(
  state: HistoryState,
  delta: number,
  position: HistoryPosition,
): { state: HistoryState; entry: HistoryEntry } | null {
  const nextIndex = state.index + delta;
  if (nextIndex < 0 || nextIndex >= state.entries.length) return null;
  const entries = state.entries.slice();
  const current = entries[state.index];
  if (current) {
    entries[state.index] = {
      ...current,
      chapter: position.chapter,
      fraction: position.fraction,
    };
  }
  const entry = entries[nextIndex];
  return { state: { entries, index: nextIndex }, entry };
}
