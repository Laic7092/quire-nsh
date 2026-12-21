import { expect, test } from "nsh/test";
import {
  mergeCatalogs,
  packBook,
  parseCatalog,
  planSyncOperations,
  sha256Hex,
  unpackBook,
  type SyncCatalog,
} from "./sync";
import { emptyStats } from "./stats";
import { DEFAULT_SETTINGS, type BookContent, type BookMeta } from "./types";

const BOOK: BookContent = {
  title: "拆开的书",
  author: "某人",
  format: "epub",
  chapters: [
    { title: "一", html: '<p>一</p><img src="quire-img:k1">', src: "a.xhtml" },
    { title: "二", html: "<p>二</p>" },
  ],
  toc: [{ title: "一", chapter: 0 }],
  images: [{ key: "k1", mime: "image/png", data: new Uint8Array([1, 2, 3, 4]) }],
  cover: { key: "k1", mime: "image/png", data: new Uint8Array([1, 2, 3, 4]) },
};

function book(id: string, addedAt: number, extra: Partial<BookMeta> = {}): BookMeta {
  return {
    id,
    title: `书 ${id}`,
    author: "",
    format: "txt",
    chapters: 2,
    addedAt,
    openedAt: 0,
    percent: 0,
    ...extra,
  };
}

function catalog(patch: Partial<SyncCatalog> = {}): SyncCatalog {
  return {
    version: 1,
    updated: 0,
    shelf: [],
    progress: [],
    removed: {},
    settings: { ...DEFAULT_SETTINGS },
    settingsUpdatedAt: 0,
    annotations: {},
    annotationRemoved: {},
    sources: [],
    rssSources: [],
    sourcesRemoved: {},
    rssSourcesRemoved: {},
    stats: emptyStats(),
    ...patch,
  };
}

test("packs and unpacks a book, hash stable", async () => {
  const bytes = packBook(BOOK);
  const hash = await sha256Hex(bytes);
  expect(await sha256Hex(packBook(BOOK))).toBe(hash);
  const back = unpackBook(bytes);
  expect(back?.title).toBe("拆开的书");
  expect(back?.chapters[0].html).toContain("quire-img:k1");
  expect(back?.chapters[1].html).toBe("<p>二</p>");
  expect(Array.from(back?.images?.[0].data ?? [])).toEqual([1, 2, 3, 4]);
  expect(Array.from(back?.cover?.data ?? [])).toEqual([1, 2, 3, 4]);
});

test("hashes bytes as SHA-256", async () => {
  const hash = await sha256Hex(new TextEncoder().encode("abc"));
  expect(hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("merges the shelf, progress, settings and tombstones", () => {
  const local = catalog({
    shelf: [
      book("a", 100),
      book("b", 200, { percent: 10 }),
    ],
    progress: [
      { id: "a", chapter: 1, fraction: 0.2, percent: 20, updatedAt: 500 },
      { id: "b", chapter: 0, fraction: 0.5, percent: 10, updatedAt: 600 },
    ],
    removed: { gone1: 900 },
    settings: { ...DEFAULT_SETTINGS, fontSize: 20 },
    settingsUpdatedAt: 1000,
  });
  const remote = catalog({
    shelf: [
      book("a", 100, { hash: "ha", bytes: 111 }),
      book("c", 300, { hash: "hc", bytes: 222 }),
      book("gone1", 100),
    ],
    progress: [
      { id: "a", chapter: 2, fraction: 0.4, percent: 40, updatedAt: 700 },
      { id: "b", chapter: 0, fraction: 0.1, percent: 5, updatedAt: 400 },
      { id: "c", chapter: 1, fraction: 0.5, percent: 50, updatedAt: 800 },
    ],
    removed: { gone2: 950 },
    settings: { ...DEFAULT_SETTINGS, fontSize: 24 },
    settingsUpdatedAt: 1200,
  });

  const merged = mergeCatalogs(local, remote);
  expect(merged.books.map((row) => row.id)).toEqual(["a", "b", "c"]);
  expect(merged.added).toBe(1);
  expect(merged.books[0].hash).toBe("ha");
  expect(merged.books[0].bytes).toBe(111);
  expect(merged.books[0].percent).toBe(40);
  expect(merged.books[1].percent).toBe(10);
  expect(merged.books[2].percent).toBe(50);
  expect(merged.removed).toEqual({ gone1: 900, gone2: 950 });
  expect(merged.progress.a.updatedAt).toBe(700);
  expect(merged.progress.b.updatedAt).toBe(600);
  expect(merged.places).toBe(2);
  expect(merged.settings.fontSize).toBe(24);
  expect(merged.settingsUpdatedAt).toBe(1200);
});

test("a removal newer than the book keeps it off the shelf", () => {
  const local = catalog({
    shelf: [book("a", 100)],
    removed: { b: 500 },
  });
  const remote = catalog({
    shelf: [book("b", 300), book("c", 400)],
    removed: { a: 600 },
  });
  const merged = mergeCatalogs(local, remote);
  expect(merged.books.map((row) => row.id)).toEqual(["c"]);
});

test("a book put back after its removal stays", () => {
  const local = catalog({
    shelf: [book("a", 800)],
    removed: { a: 500 },
  });
  const merged = mergeCatalogs(local, null);
  expect(merged.books.map((row) => row.id)).toEqual(["a"]);
  expect(merged.removed).toEqual({});
});

test("parses a catalog and rejects malformed JSON", () => {
  expect(parseCatalog("not json")).toBeNull();
  expect(parseCatalog(null)).toBeNull();
  const parsed = parseCatalog(
    JSON.stringify({
      version: 1,
      updated: 10,
      shelf: [book("a", 1, { cover: { key: "k", mime: "image/png" } })],
      progress: [{ id: "a", chapter: 0, fraction: 0.5, percent: 50, updatedAt: 3 }],
      removed: {},
      settings: { fontSize: 99, mode: "weird" },
      settingsUpdatedAt: 7,
    }),
  );
  expect(parsed?.shelf[0].id).toBe("a");
  expect(parsed?.settings.fontSize).toBe(28);
  expect(parsed?.settings.mode).toBe(DEFAULT_SETTINGS.mode);
  expect(parsed?.settingsUpdatedAt).toBe(7);
});

test("plans local drops, cover moves and remote cleanup", () => {
  const local = catalog({
    shelf: [
      book("local", 100, { cover: { key: "c", mime: "image/png" } }),
      book("drop", 100, { hash: "h1", cloud: true }),
    ],
    removed: { drop: 200, gone: 200 },
  });
  const remote = catalog({
    shelf: [
      book("cloud", 100, { cover: { key: "c", mime: "image/png" }, hash: "hc", cloud: true }),
      book("gone", 100, { cover: { key: "c", mime: "image/png" }, hash: "hg", cloud: true }),
      book("shared", 100, { hash: "h1", cloud: true }),
    ],
  });
  const merged = mergeCatalogs(local, remote);
  const plan = planSyncOperations(local, remote, merged);
  expect(plan.droppedLocal).toEqual(["drop"]);
  expect(plan.uploadCandidates.map((row) => row.id)).toEqual(["local"]);
  expect(plan.downloadCandidates.map((row) => row.id)).toEqual(["cloud"]);
  expect(plan.removals.map((row) => row.path)).toEqual(["blob-hg", "cover-gone"]);
});

test("merges annotations and sources by timestamp with tombstones", () => {
  const local = catalog({
    shelf: [book("a", 100), book("b", 100)],
    annotations: {
      a: [
        {
          id: "h1",
          kind: "highlight",
          chapter: 0,
          fraction: 0.1,
          text: "旧",
          createdAt: 10,
          updatedAt: 20,
        },
        {
          id: "h2",
          kind: "note",
          chapter: 0,
          fraction: 0.2,
          text: "保留",
          note: "本地",
          createdAt: 10,
          updatedAt: 30,
        },
      ],
      gone: [
        {
          id: "h9",
          kind: "bookmark",
          chapter: 0,
          fraction: 0,
          text: "",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    },
    annotationRemoved: { a: { h3: 50 } },
    sources: [
      {
        id: "s1",
        name: "source",
        url: "s1",
        group: "",
        enabled: true,
        json: "{\"v\":1}",
        addedAt: 1,
        updatedAt: 10,
      },
    ],
    sourcesRemoved: { s2: 40 },
  });
  const remote = catalog({
    shelf: [book("a", 100), book("b", 100)],
    annotations: {
      a: [
        {
          id: "h1",
          kind: "highlight",
          chapter: 0,
          fraction: 0.1,
          text: "新",
          createdAt: 10,
          updatedAt: 40,
        },
        {
          id: "h2",
          kind: "note",
          chapter: 0,
          fraction: 0.2,
          text: "保留",
          note: "远端旧",
          createdAt: 10,
          updatedAt: 25,
        },
        {
          id: "h3",
          kind: "highlight",
          chapter: 1,
          fraction: 0.5,
          text: "已删",
          createdAt: 5,
          updatedAt: 30,
        },
      ],
    },
    sources: [
      {
        id: "s1",
        name: "source",
        url: "s1",
        group: "",
        enabled: true,
        json: "{\"v\":2}",
        addedAt: 1,
        updatedAt: 20,
      },
      {
        id: "s2",
        name: "deleted",
        url: "s2",
        group: "",
        enabled: true,
        json: "{}",
        addedAt: 1,
        updatedAt: 20,
      },
    ],
  });
  const merged = mergeCatalogs(local, remote);
  expect(merged.annotations.a.map((item) => item.id)).toEqual(["h1", "h2"]);
  expect(merged.annotations.a[0].text).toBe("新");
  expect(merged.annotations.a[1].note).toBe("本地");
  expect(merged.annotations.gone).toBeUndefined();
  expect(merged.annotationRemoved.a).toEqual({ h3: 50 });
  expect(merged.sources.map((item) => item.json)).toEqual(["{\"v\":2}"]);
  expect(merged.sourcesRemoved).toEqual({ s2: 40 });
});

test("merges reading stats per device without double counting", () => {
  const local = catalog({
    stats: {
      version: 1,
      goalMinutes: 30,
      days: { "2026-01-01": { seconds: 100, pages: 1, chapters: 0 } },
      books: {},
      hours: Array.from({ length: 24 }, () => 0),
      updatedAt: 100,
      goalUpdatedAt: 100,
      resetAt: 0,
      devices: {
        devA: {
          updatedAt: 100,
          days: { "2026-01-01": { seconds: 100, pages: 1, chapters: 0 } },
          books: {},
          hours: Array.from({ length: 24 }, () => 0),
        },
      },
    },
  });
  const remote = catalog({
    stats: {
      version: 1,
      goalMinutes: 45,
      days: { "2026-01-01": { seconds: 60, pages: 2, chapters: 1 } },
      books: {},
      hours: Array.from({ length: 24 }, () => 0),
      updatedAt: 200,
      goalUpdatedAt: 200,
      resetAt: 0,
      devices: {
        devA: {
          updatedAt: 100,
          days: { "2026-01-01": { seconds: 100, pages: 1, chapters: 0 } },
          books: {},
          hours: Array.from({ length: 24 }, () => 0),
        },
        devB: {
          updatedAt: 200,
          days: { "2026-01-01": { seconds: 60, pages: 2, chapters: 1 } },
          books: {},
          hours: Array.from({ length: 24 }, () => 0),
        },
      },
    },
  });
  const merged = mergeCatalogs(local, remote);
  expect(merged.stats.days["2026-01-01"].seconds).toBe(160);
  expect(merged.stats.goalMinutes).toBe(45);
  const again = mergeCatalogs(catalog({ stats: merged.stats }), catalog({ stats: merged.stats }));
  expect(again.stats.days["2026-01-01"].seconds).toBe(160);
  expect(again.data).toBe(0);

  const reset = catalog({
    stats: {
      version: 1,
      goalMinutes: 30,
      days: {},
      books: {},
      hours: Array.from({ length: 24 }, () => 0),
      updatedAt: 500,
      goalUpdatedAt: 100,
      resetAt: 500,
      devices: {},
    },
  });
  const cleared = mergeCatalogs(catalog({ stats: merged.stats }), reset);
  expect(cleared.stats.days).toEqual({});
  expect(cleared.stats.resetAt).toBe(500);
});
