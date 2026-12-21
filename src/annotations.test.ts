import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import {
  annotationKey,
  loadAnnotationRemovals,
  loadAnnotations,
  sameHighlightRegion,
  saveAnnotations,
  selectionAnchorOf,
  selectionOfAnnotation,
  type BookAnnotation,
} from "./annotations";

function annotation(patch: Partial<BookAnnotation> = {}): BookAnnotation {
  return {
    id: "h1",
    kind: "highlight",
    chapter: 0,
    fraction: 0.1,
    text: "海风",
    createdAt: 1,
    ...patch,
  };
}

test("matches highlights by precise anchor or fallback text position", () => {
  const anchored = annotation({ blockId: "b2", blockOffset: 4 });
  expect(
    sameHighlightRegion(anchored, {
      chapter: 0,
      text: " 海风 ",
      start: 20,
      blockId: "b2",
      blockOffset: 4,
    }),
  ).toBe(true);
  expect(
    sameHighlightRegion(anchored, {
      chapter: 0,
      text: "海风",
      start: 2,
      blockId: "b2",
      blockOffset: 0,
    }),
  ).toBe(false);
  expect(
    sameHighlightRegion(anchored, {
      chapter: 0,
      text: "海风",
      start: 2,
    }),
  ).toBe(false);

  const legacy = annotation({ start: 12 });
  expect(sameHighlightRegion(legacy, { chapter: 0, text: "海风", start: 12 })).toBe(true);
  expect(sameHighlightRegion(legacy, { chapter: 0, text: "海风", start: 13 })).toBe(false);
  expect(sameHighlightRegion(legacy, { chapter: 0, text: "海风", start: null })).toBe(false);
  expect(sameHighlightRegion(annotation(), { chapter: 0, text: "海风", start: null })).toBe(true);
  expect(sameHighlightRegion(legacy, { chapter: 1, text: "海风", start: 12 })).toBe(false);
});

test("loads annotation anchors defensively", async () => {
  const items = [
    {
      id: "h1",
      kind: "highlight",
      chapter: 0.9,
      fraction: 0.5,
      text: "海风",
      start: 3,
      blockId: "b2",
      blockOffset: 4.8,
      createdAt: 5,
    },
    {
      id: "h2",
      kind: "note",
      chapter: 0,
      fraction: -1,
      text: "雨",
      blockId: "b1",
      blockOffset: -2,
      createdAt: 6,
    },
    {
      id: "h3",
      kind: "highlight",
      chapter: 0,
      fraction: 2,
      text: "风",
      blockId: "",
      blockOffset: 1,
      createdAt: 7,
    },
  ];
  await Storage.setItem(annotationKey("annnorm1"), JSON.stringify(items));
  const loaded = await loadAnnotations("annnorm1");
  expect(loaded[0].chapter).toBe(0);
  expect(loaded[0].blockId).toBe("b2");
  expect(loaded[0].blockOffset).toBe(4);
  expect(loaded[1].fraction).toBe(0);
  expect(loaded[1].blockId).toBeUndefined();
  expect(loaded[1].blockOffset).toBeUndefined();
  expect(loaded[2].fraction).toBe(1);
  expect(loaded[2].blockId).toBeUndefined();
  expect(loaded[2].blockOffset).toBeUndefined();
});

test("matches cross-block highlight regions by start and end anchors", () => {
  const range = annotation({
    text: "风起\n中间\n海风",
    blockId: "b1",
    blockOffset: 1,
    endBlockId: "b3",
    endBlockOffset: 2,
  });
  expect(
    sameHighlightRegion(range, {
      chapter: 0,
      text: "风起\n中间\n海风",
      start: 3,
      blockId: "b1",
      blockOffset: 1,
      endBlockId: "b3",
      endBlockOffset: 2,
    }),
  ).toBe(true);
  expect(
    sameHighlightRegion(range, {
      chapter: 0,
      text: "风起\n中间\n海风",
      start: 3,
      blockId: "b1",
      blockOffset: 1,
      endBlockId: "b3",
      endBlockOffset: 3,
    }),
  ).toBe(false);
  expect(
    sameHighlightRegion(range, {
      chapter: 0,
      text: "风起\n中间\n海风",
      start: 3,
      blockId: "b1",
      blockOffset: 1,
    }),
  ).toBe(true);
});

test("drops invalid ends when loading annotation anchors", async () => {
  const items = [
    {
      id: "h1",
      kind: "highlight",
      chapter: 0,
      fraction: 0.5,
      text: "风起",
      blockId: "b1",
      blockOffset: 1,
      endBlockId: "b3",
      endBlockOffset: -1,
      createdAt: 5,
    },
    {
      id: "h2",
      kind: "highlight",
      chapter: 0,
      fraction: 0.5,
      text: "海风",
      blockId: "b1",
      blockOffset: 1,
      endBlockId: "b3",
      endBlockOffset: 2,
      createdAt: 6,
    },
  ];
  await Storage.setItem(annotationKey("annrange1"), JSON.stringify(items));
  const loaded = await loadAnnotations("annrange1");
  expect(loaded[0].endBlockId).toBeUndefined();
  expect(loaded[0].endBlockOffset).toBeUndefined();
  expect(loaded[1].endBlockId).toBe("b3");
  expect(loaded[1].endBlockOffset).toBe(2);
});

test("derives selection anchors and annotation selections without losing ends", () => {
  const anchor = selectionAnchorOf({
    chapter: 0,
    text: "跨块",
    start: null,
    blockId: "b2",
    blockOffset: 2,
    endBlockId: "b3",
    endBlockOffset: 3,
  });
  expect(anchor).toEqual({
    blockId: "b2",
    blockOffset: 2,
    endBlockId: "b3",
    endBlockOffset: 3,
  });
  expect(selectionAnchorOf({ chapter: 0, text: "单块", start: null, blockId: "b1", blockOffset: 1 })).toEqual({
    blockId: "b1",
    blockOffset: 1,
  });
  const selection = selectionOfAnnotation(
    annotation({ blockId: "b2", blockOffset: 2, endBlockId: "b3", endBlockOffset: 3 }),
  );
  expect(selection.blockId).toBe("b2");
  expect(selection.endBlockId).toBe("b3");
  expect(selection.endBlockOffset).toBe(3);
});

test("stamps annotation updates and records removal tombstones", async () => {
  const first = annotation({ id: "h1", createdAt: 100 });
  await saveAnnotations("annsync1", [first]);
  const loaded = await loadAnnotations("annsync1");
  expect(loaded[0].updatedAt).toBeGreaterThan(0);
  const stamp = loaded[0].updatedAt!;
  await saveAnnotations("annsync1", [{ ...loaded[0], note: "补充" }]);
  const edited = await loadAnnotations("annsync1");
  expect(edited[0].note).toBe("补充");
  expect(edited[0].updatedAt!).toBeGreaterThanOrEqual(stamp);
  await saveAnnotations("annsync1", []);
  expect(await loadAnnotations("annsync1")).toEqual([]);
  const removed = await loadAnnotationRemovals();
  expect(removed.annsync1.h1).toBeGreaterThan(0);
});
