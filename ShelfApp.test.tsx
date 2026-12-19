import { expect, open, test } from "nsh/test";

function shelfStorage(): Record<string, string> {
  const row = (id: string, title: string, author: string, openedAt: number, percent: number) => ({
    id,
    title,
    author,
    format: "txt",
    chapters: 1,
    addedAt: 10,
    openedAt,
    percent,
  });
  return {
    "quire.index": JSON.stringify([
      row("c", "Charlie", "Zed", 1000, 0),
      row("a", "Alpha", "Amy", 2000, 50),
      row("b", "Bravo", "", 0, 0),
    ]),
  };
}

function xOf(app: Awaited<ReturnType<typeof open>>, id: string): number {
  const box = app.layout(`id:book-${id}`);
  expect(box).not.toBeNull();
  return box!.x;
}

function yOf(app: Awaited<ReturnType<typeof open>>, id: string): number {
  const box = app.layout(`id:book-${id}`);
  expect(box).not.toBeNull();
  return box!.y;
}

test("switches shelf layout, sorts books and remembers the choice", async () => {
  const app = await open("./App.tsx", { platform: "linux", storage: shelfStorage() });
  await app.waitFor("id:library-grid");

  // Recent: Alpha (opened 2000), Charlie (1000), Bravo (0).
  expect(xOf(app, "a")).toBeLessThan(xOf(app, "c"));
  expect(xOf(app, "c")).toBeLessThan(xOf(app, "b"));

  // The grid has no author line; the cloud state is an icon with its label.
  expect(app.texts()).not.toContain("Amy");
  expect(app.accessibility("id:book-state-a")?.label).toBe("仅本机");

  await app.press("id:shelf-display");
  await app.press("id:shelf-sort-title");
  expect(xOf(app, "a")).toBeLessThan(xOf(app, "b"));
  expect(xOf(app, "b")).toBeLessThan(xOf(app, "c"));

  await app.press("id:shelf-display");
  await app.press("id:shelf-layout-list");
  await app.waitFor("id:library-list");
  expect(app.texts()).toContain("Amy");
  expect(app.texts()).toContain("Zed");
  expect(yOf(app, "a")).toBeLessThan(yOf(app, "b"));
  expect(yOf(app, "b")).toBeLessThan(yOf(app, "c"));

  await app.press("id:shelf-display");
  await app.press("id:shelf-sort-author");
  expect(yOf(app, "a")).toBeLessThan(yOf(app, "c"));
  expect(yOf(app, "c")).toBeLessThan(yOf(app, "b"));

  await app.press("id:shelf-display");
  await app.press("id:shelf-sort-manual");
  expect(yOf(app, "c")).toBeLessThan(yOf(app, "a"));
  expect(yOf(app, "a")).toBeLessThan(yOf(app, "b"));

  expect(JSON.parse(app.storage()["quire.shelf.view"] ?? "{}")).toEqual({
    layout: "list",
    sort: "manual",
  });
});

test("opens with the saved list and sort", async () => {
  const storage = {
    ...shelfStorage(),
    "quire.shelf.view": JSON.stringify({ layout: "list", sort: "author" }),
  };
  const app = await open("./App.tsx", { platform: "linux", storage });
  await app.waitFor("id:library-list");
  expect(yOf(app, "a")).toBeLessThan(yOf(app, "c"));
  expect(yOf(app, "c")).toBeLessThan(yOf(app, "b"));
});

test("switches between grid and list more than once", async () => {
  const app = await open("./App.tsx", { platform: "linux", storage: shelfStorage() });
  await app.waitFor("id:library-grid");

  await app.press("id:shelf-display");
  await app.press("id:shelf-layout-list");
  await app.waitFor("id:library-list");
  expect(yOf(app, "a")).toBeLessThan(yOf(app, "b"));

  await app.press("id:shelf-display");
  await app.press("id:shelf-layout-grid");
  await app.waitFor("id:library-grid");
  expect(xOf(app, "a")).toBeLessThan(xOf(app, "b"));

  await app.press("id:shelf-display");
  await app.press("id:shelf-layout-list");
  await app.waitFor("id:library-list");
  expect(yOf(app, "a")).toBeLessThan(yOf(app, "b"));
});

test("edits a book's title, author and cover", async () => {
  const storage = {
    ...shelfStorage(),
    "quire.book.a.meta": JSON.stringify({
      title: "Alpha",
      author: "Amy",
      format: "txt",
      chapters: [{ title: "第一章" }],
      toc: [{ title: "第一章", chapter: 0 }],
    }),
    "quire.book.a.ch.0": "<p>正文</p>",
  };
  const app = await open("./App.tsx", { platform: "linux", storage });
  await app.waitFor("id:library-grid");

  await app.rightClick("id:book-a");
  await app.press("text:编辑图书信息");
  await app.waitFor("id:book-edit-sheet");
  expect(app.value("id:book-edit-title")).toBe("Alpha");
  expect(app.value("id:book-edit-author")).toBe("Amy");

  await app.clear("id:book-edit-title");
  await app.type("id:book-edit-title", "新书名");
  await app.clear("id:book-edit-author");
  await app.type("id:book-edit-author", "新作者");

  const png = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
    (c) => c.charCodeAt(0),
  );
  app.onPick(() => [{ name: "cover.png", type: "image/png", data: png }]);
  await app.press("id:book-edit-cover-pick");
  await app.waitFor("id:book-edit-cover-preview");
  await app.press("id:book-edit-save");
  await app.waitFor("id:library-grid");

  const stored = JSON.parse(app.storage()["quire.index"] ?? "[]") as {
    id: string;
    title: string;
    author: string;
    cover?: { key: string; mime: string };
  }[];
  const row = stored.find((book) => book.id === "a");
  expect(row?.title).toBe("新书名");
  expect(row?.author).toBe("新作者");
  expect(row?.cover?.mime).toBe("image/png");
  const meta = JSON.parse(app.storage()["quire.book.a.meta"] ?? "{}") as {
    title: string;
    author: string;
    cover?: { key: string; mime: string };
  };
  expect(meta.title).toBe("新书名");
  expect(meta.author).toBe("新作者");
  expect(meta.cover?.key).toBe(row?.cover?.key);

  // Reopen: the fields show the saved values, and removing the cover works.
  await app.rightClick("id:book-a");
  await app.press("text:编辑图书信息");
  await app.waitFor("id:book-edit-sheet");
  expect(app.value("id:book-edit-title")).toBe("新书名");
  expect(app.value("id:book-edit-author")).toBe("新作者");
  await app.press("id:book-edit-cover-remove");
  await app.press("id:book-edit-save");
  await app.waitFor("id:library-grid");
  const removed = JSON.parse(app.storage()["quire.index"] ?? "[]") as {
    id: string;
    cover?: unknown;
  }[];
  expect(removed.find((book) => book.id === "a")?.cover).toBeUndefined();
});
