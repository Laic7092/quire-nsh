import { expect, open, test } from "nsh/test";
import type { TextViewDocument } from "nsh/base";
import { decorateDocument, type BookAnnotation } from "./src/annotations";

function seedStorage(extra: Record<string, string> = {}): Record<string, string> {
  const chapters = [
    { title: "第一章 起风", html: "<p>风从海上来。</p><p>他合上书。</p>" },
    { title: "第二章 落雨", html: "<p>雨落在窗上。</p>" },
    { title: "第三章 归航", html: "<p>船回来了。</p><p>海风一直吹着。</p>" },
  ];
  return {
    "quire.index": JSON.stringify([
      {
        id: "seed1",
        title: "风之书",
        author: "某人",
        format: "txt",
        chapters: chapters.length,
        addedAt: 1,
        openedAt: 2,
        percent: 0,
      },
    ]),
    "quire.book.seed1": JSON.stringify({
      title: "风之书",
      author: "某人",
      format: "txt",
      chapters,
      toc: chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
    }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.75,
      theme: "light",
      mode: "scroll",
    }),
    ...extra,
  };
}

async function openReader(storage: Record<string, string>) {
  const app = await open("./App.tsx", { platform: "linux", storage });
  await app.waitFor("id:library");
  await app.press("text:风之书");
  await app.waitFor("id:reader");
  await app.wait(200);
  return app;
}

test("adds, lists, jumps to and removes bookmarks", async () => {
  const app = await openReader(seedStorage());
  await app.press("id:reader-notes");
  await app.waitFor("id:notes-sheet");
  expect(app.texts().join("\n")).toContain("还没有书签或笔记");
  await app.press("id:bookmark-add");
  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage()["quire.annotations.seed1"] ?? "[]") as BookAnnotation[];
    return saved.some((item) => item.kind === "bookmark" && item.chapter === 0);
  });
  expect(app.texts().join("\n")).toContain("第一章 起风");

  // Jump into another chapter, then a bookmark jumps back to the first.
  await app.press("id:notes-close");
  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  await app.press("id:toc-item-1");
  await app.waitFor("id:reader");
  await app.wait(200);
  expect(app.texts().join("\n")).toContain("雨落在窗上");

  await app.press("id:reader-notes");
  await app.waitFor("id:notes-sheet");
  const bookmark = (JSON.parse(app.storage()["quire.annotations.seed1"] ?? "[]") as BookAnnotation[])
    .find((item) => item.kind === "bookmark")!;
  await app.press(`id:annotation-${bookmark.id}`);
  await app.waitFor("id:reader");
  await app.wait(250);
  expect(app.texts().join("\n")).toContain("风从海上来");

  await app.press("id:reader-notes");
  await app.waitFor("id:notes-sheet");
  await app.press(`id:annotation-delete-${bookmark.id}`);
  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage()["quire.annotations.seed1"] ?? "[]") as BookAnnotation[];
    return saved.length === 0;
  });
});

test("searches the whole book and jumps to a hit", async () => {
  const app = await openReader(seedStorage());
  await app.press("id:reader-search");
  await app.waitFor("id:search-sheet");
  await app.type("id:search-input", "船回来");
  await app.press("id:search-submit");
  await app.waitFor("id:search-result-0");
  const text = app.texts().join("\n");
  expect(text).toContain("1 处结果");
  expect(text).toContain("船回来了");
  await app.press("id:search-result-0");
  await app.waitFor("id:reader");
  await app.wait(300);
  expect(app.texts().join("\n")).toContain("船回来了");
  await app.waitUntil(() => {
    const progress = JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as {
      chapter?: number;
    };
    return progress.chapter === 2;
  });
});

test("shows saved highlights and notes and decorates the chapter", async () => {
  const annotations: BookAnnotation[] = [
    {
      id: "h1",
      kind: "highlight",
      chapter: 0,
      fraction: 0.1,
      text: "风从海上来",
      createdAt: 10,
    },
    {
      id: "n1",
      kind: "note",
      chapter: 1,
      fraction: 0.2,
      text: "雨落在窗上",
      note: "这一句记一下",
      createdAt: 20,
    },
  ];
  const app = await openReader(
    seedStorage({ "quire.annotations.seed1": JSON.stringify(annotations) }),
  );
  await app.press("id:reader-notes");
  await app.waitFor("id:notes-sheet");
  const text = app.texts().join("\n");
  expect(text).toContain("高亮");
  expect(text).toContain("风从海上来");
  expect(text).toContain("这一句记一下");
  await app.press("id:notes-close");
  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  await app.press("id:toc-item-1");
  await app.waitFor("id:reader");
  await app.wait(300);
  const wrapped = app.spanStyle("id:chapter-row-1 >> text:雨落在窗上");
  expect(wrapped.backgroundColor).toBeTruthy();
});

test("decorates a document with highlight nodes at matching text", () => {
  const document: TextViewDocument = {
    blocks: [
      { type: "paragraph", content: [{ type: "text", text: "风从海上来，船回来了。" }] },
    ],
  };
  const decorated = decorateDocument(
    document,
    [
      {
        id: "a",
        kind: "highlight",
        chapter: 0,
        fraction: 0,
        text: "海上来",
        createdAt: 1,
      },
    ],
    0,
  );
  const block = decorated.blocks[0];
  expect(block.type).toBe("paragraph");
  if (block.type === "paragraph") {
    const marked = block.content.some((node) => node.type === "highlight");
    expect(marked).toBe(true);
  }
});

test("virtualizes long scrolling chapters while keeping visible text mounted", async () => {
  const html = Array.from({ length: 120 }, (_, index) => `<p>长段落${index} 内容测试。</p>`).join("");
  const chapters = [{ title: "长章", html }];
  const storage = {
    "quire.index": JSON.stringify([
      {
        id: "long1",
        title: "长书",
        author: "某人",
        format: "txt",
        chapters: 1,
        addedAt: 1,
        openedAt: 2,
        percent: 0,
      },
    ]),
    "quire.book.long1": JSON.stringify({
      title: "长书",
      author: "某人",
      format: "txt",
      chapters,
      toc: [{ title: "长章", chapter: 0 }],
    }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.7,
      pageMargin: 20,
      paragraphSpacing: 0,
      theme: "light",
      mode: "scroll",
    }),
  };
  const app = await open("./App.tsx", { platform: "linux", storage });
  await app.waitFor("id:library");
  await app.press("text:长书");
  await app.waitFor("id:reader");
  await app.wait(350);
  const before = app.texts().join("\n");
  expect(before).toContain("长段落0");
  expect(before).not.toContain("长段落119");

  await app.scroll("id:reader-scroll", 2600);
  await app.wait(350);
  const after = app.texts().join("\n");
  expect(after).not.toContain("长段落0");
  expect(after).toMatch(/长段落(?:[4-9]\d|1\d\d)/);
});

test("keeps scrolling images in ratio when intrinsic lookup is unavailable", async () => {
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAADwAAAB4CAIAAAAhVwZfAAAAgklEQVR4nO3OAQkAIBAAMSMZyUhGNob3MFiArX3uOOv7QDpMWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpa";
  const chapters = [
    {
      title: "图",
      html: `<p>前</p><p><img src="data:image/png;base64,${png}" width="60" height="120" alt="长图"></p>`,
    },
  ];
  const storage = {
    "quire.index": JSON.stringify([
      {
        id: "img1",
        title: "图书",
        author: "某人",
        format: "txt",
        chapters: 1,
        addedAt: 1,
        openedAt: 2,
        percent: 0,
      },
    ]),
    "quire.book.img1": JSON.stringify({
      title: "图书",
      author: "某人",
      format: "txt",
      chapters,
      toc: [{ title: "图", chapter: 0 }],
    }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.7,
      pageMargin: 20,
      paragraphSpacing: 0,
      theme: "light",
      mode: "scroll",
    }),
  };
  const app = await open("./App.tsx", { platform: "linux", storage });
  await app.waitFor("id:library");
  await app.press("text:图书");
  await app.waitFor("id:reader");
  await app.wait(400);
  const layout = app.layout("label:长图");
  expect(layout).toBeTruthy();
  expect(layout!.height / layout!.width).toBeGreaterThan(1.9);
  const row = app.layout("id:chapter-row-0");
  expect(row).toBeTruthy();
  expect(row!.height).toBeGreaterThanOrEqual(layout!.height + 64);
});
