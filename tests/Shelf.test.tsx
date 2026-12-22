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

function expectBefore(app: Awaited<ReturnType<typeof open>>, first: string, second: string) {
  const a = app.layout(`id:book-${first}`);
  const b = app.layout(`id:book-${second}`);
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  if (Math.abs(a!.y - b!.y) < 2) expect(a!.x).toBeLessThan(b!.x);
  else expect(a!.y).toBeLessThan(b!.y);
}

test("switches shelf layout, sorts books and remembers the choice", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: shelfStorage() });
  await app.waitFor("id:library-grid");

  expectBefore(app, "a", "c");
  expectBefore(app, "c", "b");

  expect(app.texts()).not.toContain("Amy");
  expect(app.accessibility("id:book-state-a")?.label).toBe("仅本机");

  await app.press("id:shelf-display");
  await app.press("id:shelf-sort-title");
  expectBefore(app, "a", "b");
  expectBefore(app, "b", "c");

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
  const app = await open("../App.tsx", { platform: "linux", storage });
  await app.waitFor("id:library-list");
  expect(yOf(app, "a")).toBeLessThan(yOf(app, "c"));
  expect(yOf(app, "c")).toBeLessThan(yOf(app, "b"));
});

test("switches between grid and list more than once", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: shelfStorage() });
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
  const app = await open("../App.tsx", { platform: "linux", storage });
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

test("adds list separators and batch deletes selected books", async () => {
  const storage = {
    ...shelfStorage(),
    "quire.shelf.view": JSON.stringify({ layout: "list", sort: "manual" }),
  };
  const app = await open("../App.tsx", { platform: "linux", storage });
  await app.waitFor("id:library-list");
  expect(app.count("id:shelf-separator")).toBe(2);

  expect(app.shows("id:sync-open")).toBe(false);
  expect(app.shows("id:shelf-select")).toBe(false);
  await app.press("id:shelf-display");
  await app.press("id:shelf-select");
  await app.waitFor("id:shelf-batch-bar");
  const checkBox = app.layout("id:book-select-a");
  const rowBox = app.layout("id:book-a");
  expect(checkBox).not.toBeNull();
  expect(rowBox).not.toBeNull();
  expect(checkBox!.x - rowBox!.x).toBeLessThan(25);
  expect(Math.abs(checkBox!.y + checkBox!.height / 2 - (rowBox!.y + rowBox!.height / 2))).toBeLessThan(3);
  const before = app.viewStyle("id:book-select-a")?.backgroundColor;
  await app.press("id:book-a");
  await app.press("id:book-c");
  await app.waitFor("text:已选 2 本");
  expect(app.accessibility("id:book-a")?.checked).toBeTruthy();
  expect(app.viewStyle("id:book-select-a")?.backgroundColor).not.toBe(before);

  app.onDialog((dialog) => (dialog.buttons.includes("删除") ? "删除" : null));
  await app.press("id:shelf-batch-delete");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.index"] ?? "[]") as { id: string }[];
    return rows.length === 1 && rows[0].id === "b";
  });
  expect(app.layout("id:shelf-batch-bar")).toBeNull();
  const sync = JSON.parse(app.storage()["quire.sync"] ?? "{}") as {
    removed?: Record<string, number>;
  };
  expect(sync.removed?.a).toBeGreaterThan(0);
  expect(sync.removed?.c).toBeGreaterThan(0);
});

test("selects and selects all books in grid layout", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: shelfStorage() });
  await app.waitFor("id:library-grid");
  await app.press("id:shelf-display");
  await app.press("id:shelf-select");
  await app.waitFor("id:shelf-batch-bar");
  const checkBox = app.layout("id:book-select-a");
  const bookBox = app.layout("id:book-a");
  expect(checkBox).not.toBeNull();
  expect(bookBox).not.toBeNull();
  expect(checkBox!.x + checkBox!.width / 2).toBeGreaterThan(bookBox!.x + bookBox!.width / 2);
  expect(checkBox!.y + checkBox!.height / 2).toBeGreaterThan(bookBox!.y + bookBox!.height / 2);
  await app.press("id:book-a");
  await app.waitFor("text:已选 1 本");
  expect(app.viewStyle("id:book-select-a")?.backgroundColor).not.toBe(
    app.viewStyle("id:book-select-c")?.backgroundColor,
  );
  await app.press("id:shelf-select-all");
  await app.waitFor("text:已选 3 本");
  await app.press("id:shelf-select-done");
  await app.waitUntil(() => app.layout("id:shelf-batch-bar") === null);
});

test("shares a book from its context menu", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: shelfStorage() });
  await app.waitFor("id:library-grid");
  await app.fake("nsh-extra/share", "answer", [{ action: "shared", target: "mail" }]);
  await app.rightClick("id:book-a");
  await app.press("text:分享书籍");
  const shares = (await app.fake("nsh-extra/share", "shares")) as {
    title?: string | null;
    text?: string | null;
  }[];
  expect(shares).toHaveLength(1);
  expect(shares[0].title).toBe("Alpha");
  expect(shares[0].text).toContain("Alpha");
});

test("shelf grid columns follow the window width", async () => {
  const books = Array.from({ length: 6 }, (_, index) => ({
    id: `book-${index}`,
    title: `书 ${index}`,
    author: "作者",
    format: "txt",
    chapters: 1,
    addedAt: 10,
    openedAt: index,
    percent: 0,
  }));
  const app = await open("../App.tsx", {
    platform: "linux",
    width: 700,
    height: 500,
    storage: { "quire.index": JSON.stringify(books) },
  });
  await app.waitFor("id:library-grid");
  expect(yOf(app, "book-5")).toBe(yOf(app, "book-2"));
  expect(yOf(app, "book-1")).toBeGreaterThan(yOf(app, "book-5"));
  await app.setViewport(390, 500);
  await app.waitUntil(() => yOf(app, "book-3") > yOf(app, "book-5"));
  await app.setViewport(260, 500);
  await app.waitUntil(() => yOf(app, "book-4") > yOf(app, "book-5"));
});

test("shelf title and actions share a row that scrolls away", async () => {
  const books = Array.from({ length: 40 }, (_, index) => ({
    id: `book-${index}`,
    title: `书 ${index}`,
    author: "作者",
    format: "txt",
    chapters: 1,
    addedAt: 10,
    openedAt: index,
    percent: 0,
  }));
  const app = await open("../App.tsx", {
    platform: "linux",
    height: 420,
    storage: { "quire.index": JSON.stringify(books) },
  });
  await app.waitFor("id:library-grid");
  const title = app.layout("id:library-title");
  const display = app.layout("id:shelf-display");
  const header = app.layout("id:library-header");
  expect(title).not.toBeNull();
  expect(display).not.toBeNull();
  expect(header).not.toBeNull();
  expect(title!.height).toBeGreaterThanOrEqual(34);
  expect(Math.abs(title!.y - display!.y)).toBeLessThan(2);
  expect(display!.x).toBeGreaterThan(title!.x + 100);

  await app.scroll("id:library-grid", 160);
  await app.wait(100);
  const keptHeader = app.layout("id:library-header");
  expect(keptHeader).not.toBeNull();
  expect(keptHeader!.y).toBe(header!.y);
  expect(keptHeader!.clipped).toBe(false);
  const keptButtons = app.layout("id:shelf-display");
  expect(keptButtons).not.toBeNull();
  expect(keptButtons!.y).toBe(display!.y);
  expect(keptButtons!.clipped).toBe(false);
  await app.scroll("id:library-grid", -200);
  await app.wait(100);
});
