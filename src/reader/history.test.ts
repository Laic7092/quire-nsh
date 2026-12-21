import { expect, test } from "nsh/test";
import {
  createHistory,
  currentHistoryEntry,
  moveHistory,
  recordHistory,
  updateHistoryPosition,
} from "./history";

test("tracks position, branches after recording, and navigates history", () => {
  let state = createHistory(0, 0);
  state = updateHistoryPosition(state, { chapter: 1, fraction: 0.25 });
  expect(currentHistoryEntry(state)).toEqual({ chapter: 1, fraction: 0.25 });

  state = recordHistory(state, { chapter: 1, fraction: 0.25 }, { chapter: 2, fraction: 0.5 });
  expect(state.index).toBe(1);
  expect(state.entries.map((entry) => entry.chapter)).toEqual([1, 2]);

  state = updateHistoryPosition(state, { chapter: 3, fraction: 0.75 });
  state = recordHistory(state, { chapter: 3, fraction: 0.75 }, { chapter: 4, fraction: 1 });
  expect(state.entries.map((entry) => entry.chapter)).toEqual([1, 3, 4]);
  expect(state.index).toBe(2);

  const back = moveHistory(state, -1, { chapter: 4, fraction: 1 });
  expect(back?.entry).toEqual({ chapter: 3, fraction: 0.75 });
  expect(back?.state.index).toBe(1);
  expect(back?.state.entries[2]).toEqual({ chapter: 4, fraction: 1 });

  const backAgain = moveHistory(back!.state, -1, { chapter: 3, fraction: 0.75 });
  expect(backAgain?.entry).toEqual({ chapter: 1, fraction: 0.25 });
  expect(moveHistory(backAgain!.state, -1, { chapter: 1, fraction: 0.25 })).toBeNull();

  const forward = moveHistory(backAgain!.state, 1, { chapter: 1, fraction: 0.25 });
  expect(forward?.entry).toEqual({ chapter: 3, fraction: 0.75 });
  expect(forward?.state.index).toBe(1);
});

test("preserves search target metadata on history entries", () => {
  const target = {
    blockId: "b2",
    blockOffset: 1,
    offset: 8,
    length: 2,
    text: "海风",
  };
  const mark = {
    id: "h1",
    kind: "highlight" as const,
    chapter: 2,
    fraction: 0.4,
    text: "海风",
    createdAt: 1,
  };
  const state = recordHistory(createHistory(0, 0), { chapter: 0, fraction: 0 }, {
    chapter: 2,
    fraction: 0.4,
    target,
    mark,
    searchHitIndex: 3,
  });
  expect(currentHistoryEntry(state)).toEqual({
    chapter: 2,
    fraction: 0.4,
    target,
    mark,
    searchHitIndex: 3,
  });
});
