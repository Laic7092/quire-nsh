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
