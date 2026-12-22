import { expect, open, test } from "nsh/test";
import type { BookAnnotation } from "../src/annotations";
import { bookStorage } from "./testStorage";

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
    ...bookStorage("seed1", {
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

async function openReader(storage: Record<string, string>, title = "风之书") {
  const app = await open("../App.tsx", { platform: "linux", storage });
  await app.waitFor("id:library");
  await app.press(`text:${title}`);
  await app.waitFor("id:reader");
  await app.wait(200);
  return app;
}

test("adds, lists, jumps to and removes bookmarks", async () => {
  const app = await openReader(seedStorage());
  await app.press("id:reader-notes");
  await app.waitFor("id:notes-sheet");
  expect(app.texts().join("\n")).toContain("还没有书签");
  await app.press("id:bookmark-add");
  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage()["quire.annotations.seed1"] ?? "[]") as BookAnnotation[];
    return saved.some((item) => item.kind === "bookmark" && item.chapter === 0);
  });
  expect(app.texts().join("\n")).toContain("第一章 起风");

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
    ...bookStorage("long1", {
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
  const app = await open("../App.tsx", { platform: "linux", storage });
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

test("paged mode keeps chapter page numbers stable in a long chapter", async () => {
  const html = Array.from(
    { length: 900 },
    (_, index) =>
      `<p>第${index}段 海风一直吹着，船一直往前。船上的灯亮了一夜，天亮时才慢慢暗下去。</p>`,
  ).join("");
  const chapters = [{ title: "长章", html }];
  const storage = {
    "quire.index": JSON.stringify([
      {
        id: "split1",
        title: "分页长书",
        author: "",
        format: "txt",
        chapters: 1,
        addedAt: 1,
        openedAt: 2,
        percent: 50,
      },
    ]),
    ...bookStorage("split1", {
      title: "分页长书",
      author: "",
      format: "txt",
      chapters,
      toc: [{ title: "长章", chapter: 0 }],
    }),
    "quire.progress.split1": JSON.stringify({
      chapter: 0,
      fraction: 0.5,
      percent: 50,
      updatedAt: 3,
    }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.75,
      theme: "light",
      mode: "paged",
    }),
  };
  const app = await open("../App.tsx", { platform: "linux", width: 390, height: 844, storage });
  await app.waitFor("id:library");
  await app.press("text:分页长书");
  await app.waitFor("id:reader");
  await app.wait(350);
  const label = app.texts().find((text) => /^\d+ \/ \d+$/.test(text)) ?? "";
  const [page, total] = label.split(" / ").map(Number);
  expect(total).toBeGreaterThan(40);
  expect(page).toBeGreaterThan(20);
  expect(page).toBeLessThan(total);
  await app.wait(300);
  expect(app.texts().find((text) => /^\d+ \/ \d+$/.test(text))).toBe(label);

  await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
  await app.wait(350);
  expect(app.texts().find((text) => /^\d+ \/ \d+$/.test(text))).toBe(
    `${page + 1} / ${total}`,
  );
});

test("changing type settings keeps the visible place in a split scroll chapter", async () => {
  const html = Array.from(
    { length: 400 },
    (_, index) => `<p>定位段落${index} 海风一直吹着，船一直往前。</p>`,
  ).join("");
  const chapters = [{ title: "长章", html }];
  const storage = {
    "quire.index": JSON.stringify([
      {
        id: "scroll1",
        title: "滚动长书",
        author: "",
        format: "txt",
        chapters: 1,
        addedAt: 1,
        openedAt: 2,
        percent: 50,
      },
    ]),
    ...bookStorage("scroll1", {
      title: "滚动长书",
      author: "",
      format: "txt",
      chapters,
      toc: [{ title: "长章", chapter: 0 }],
    }),
    "quire.progress.scroll1": JSON.stringify({
      chapter: 0,
      fraction: 0.5,
      percent: 50,
      updatedAt: 3,
    }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.7,
      theme: "light",
      mode: "scroll",
    }),
  };
  const app = await open("../App.tsx", { platform: "linux", width: 390, height: 844, storage });
  await app.waitFor("id:library");
  await app.press("text:滚动长书");
  await app.waitFor("id:reader");
  await app.wait(350);
  const before = app.texts().join("\n").match(/定位段落(\d+)/)?.[1];
  expect(before).toBeTruthy();

  await app.press("id:reader-settings");
  await app.press("id:font-larger");
  await app.press("id:settings-close");
  await app.wait(500);
  const after = app.texts().join("\n").match(/定位段落(\d+)/)?.[1];
  expect(after).toBeTruthy();
  expect(Math.abs(Number(after) - Number(before))).toBeLessThan(40);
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
    ...bookStorage("img1", {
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
  const app = await open("../App.tsx", { platform: "linux", storage });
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

function linkStorage(mode: "scroll" | "paged"): Record<string, string> {
  const chapters = [
    {
      title: "第一章 起风",
      src: "text/one.xhtml",
      html:
        '<p><a href="https://example.com/doc">外部链接</a></p>' +
        '<p><a href="two.xhtml#note1">跨章链接</a></p>',
    },
    {
      title: "第二章 落雨",
      src: "text/two.xhtml",
      html: '<p>雨落在窗上。</p><p id="note1">脚注内容在这里。</p>',
    },
  ];
  return {
    "quire.index": JSON.stringify([
      {
        id: "seed1",
        title: "链接之书",
        author: "",
        format: "epub",
        chapters: chapters.length,
        addedAt: 1,
        openedAt: 2,
        percent: 0,
      },
    ]),
    ...bookStorage("seed1", {
      title: "链接之书",
      author: "",
      format: "epub",
      chapters,
      toc: chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
    }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.75,
      theme: "light",
      mode,
    }),
  };
}

test("long pressing a link opens system link actions", async () => {
  const app = await openReader(linkStorage("scroll"), "链接之书");
  await app.press("id:reader-surface");
  expect(app.shows("id:reader-chrome-top")).toBe(false);

  await app.press("text:外部链接");
  await app.waitUntil(() => app.openedUrls().includes("https://example.com/doc"));

  await app.longPress("text:外部链接");
  await app.press("text:复制链接");
  await app.waitUntil(() => app.clipboard() === "https://example.com/doc");

  await app.longPress("text:外部链接");
  await app.press("text:打开链接");
  await app.waitUntil(() => app.openedUrls().includes("https://example.com/doc"));

  await app.longPress("text:跨章链接");
  await app.press("text:跳转到此处");
  await app.waitUntil(() => app.texts().join("\n").includes("脚注内容在这里"));
  await app.waitUntil(() => {
    const progress = JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as {
      chapter?: number;
    };
    return progress.chapter === 1;
  });
});

test("long pressing a link works in paged mode too", async () => {
  const app = await openReader(linkStorage("paged"), "链接之书");
  const pageBefore = app.texts().find((text) => /^\d+ \/ \d+$/.test(text));
  await app.longPress("text:跨章链接");
  await app.press("text:复制链接");
  await app.waitUntil(() => app.clipboard() === "two.xhtml#note1");
  const pageAfter = app.texts().find((text) => /^\d+ \/ \d+$/.test(text));
  expect(pageAfter).toBe(pageBefore);
});

function customStorage(
  chapters: { title: string; html: string; css?: string }[],
  mode: "scroll" | "paged" = "scroll",
) {
  const toc = chapters.map((chapter, index) => ({ title: chapter.title, chapter: index }));
  return {
    "quire.index": JSON.stringify([
      {
        id: "seed1",
        title: "链接之书",
        author: "",
        format: "epub",
        chapters: chapters.length,
        addedAt: 1,
        openedAt: 2,
        percent: 0,
      },
    ]),
    ...bookStorage("seed1", {
      title: "链接之书",
      author: "",
      format: "epub",
      chapters: chapters.map((chapter, index) => ({ ...chapter, src: `text/${index}.xhtml` })),
      toc,
    }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.75,
      theme: "light",
      mode,
    }),
  };
}

test("image-only footnote links tap and long-press in paged mode", async () => {
  const tiny =
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
  const html =
    `<p>前面。<a class="duokan-footnote" href="#note1"><sup><img alt="note" class="footnote" width="500" height="500" src="${tiny}"/></sup></a>后面。</p>` +
    `<p>${"中间内容。".repeat(300)}</p>` +
    `<aside id="note1"><ol class="duokan-footnote-content"><li class="duokan-footnote-item">注：纸张飘落的声音</li></ol></aside>`;
  const css = ".footnote{height:1.2em!important;width:auto;border:0}";
  const app = await openReader(
    customStorage([{ title: "第一章", html, css }], "paged"),
    "链接之书",
  );
  const pageBefore = app.texts().find((text) => /^\d+ \/ \d+$/.test(text));
  expect(app.count("label:note")).toBe(1);

  await app.longPress("label:note");
  await app.press("text:复制链接");
  await app.waitUntil(() => app.clipboard() === "#note1");

  await app.press("label:note");
  await app.waitUntil(() => {
    const page = app.texts().find((text) => /^\d+ \/ \d+$/.test(text));
    return page !== undefined && page !== pageBefore;
  });
});

test("a block link inside a padded background box keeps its link actions", async () => {
  const html =
    `<style>.cbox1{background-color:#fff;padding:0.5em;width:7em}</style>` +
    `<a href="1.xhtml"><div class="cbox1"><span>甲</span><br/>乙<br/>丙</div></a>`;
  const app = await openReader(
    customStorage(
      [
        { title: "第一章", html },
        { title: "第二章", html: "<p>目标章。</p>" },
      ],
      "scroll",
    ),
    "链接之书",
  );
  const target = "甲\n乙\n丙";
  await app.longPress(`text:${target}`);
  await app.press("text:跳转到此处");
  await app.waitUntil(() =>
    app.texts().join("\n").includes("目标章。"),
  );
});

test("a web address written without a scheme still opens externally", async () => {
  const html = `<p><a href="www.tsdm.net">www.tsdm.net</a></p>`;
  const app = await openReader(customStorage([{ title: "第一章", html }]), "链接之书");
  await app.longPress("text:www.tsdm.net");
  await app.press("text:打开链接");
  await app.waitUntil(() => app.openedUrls().includes("https://www.tsdm.net"));
});

test("renders cross-block highlights and opens annotation actions", async () => {
  const annotations: BookAnnotation[] = [
    {
      id: "h2",
      kind: "highlight",
      chapter: 0,
      fraction: 0.05,
      text: "海上来。\n他合",
      blockId: "b2",
      blockOffset: 2,
      endBlockId: "b3",
      endBlockOffset: 2,
      createdAt: 30,
    },
  ];
  const app = await openReader(
    seedStorage({ "quire.annotations.seed1": JSON.stringify(annotations) }),
  );
  await app.waitUntil(
    () => !!app.spanStyle("id:chapter-row-0 >> text:海上来。").backgroundColor,
  );
  expect(app.spanStyle("id:chapter-row-0 >> text:他合").backgroundColor).toBeTruthy();
  expect(app.spanStyle("id:chapter-row-0 >> text:风从").backgroundColor).toBeFalsy();

  await app.longPress("text:风从海上来。");
  await app.waitFor("id:annotation-menu-note");
  await app.press("id:annotation-menu-note");
  await app.waitFor("id:note-sheet");
  await app.type("id:note-input", "记住这句");
  await app.press("id:note-save");
  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage()["quire.annotations.seed1"] ?? "[]") as BookAnnotation[];
    return saved.some(
      (item) => item.id === "h2" && item.kind === "note" && item.note === "记住这句",
    );
  });

  await app.longPress("text:风从海上来。");
  await app.waitFor("id:annotation-menu-copy");
  await app.press("id:annotation-menu-copy");
  await app.waitUntil(() => app.clipboard() === "海上来。\n他合");

  await app.longPress("text:风从海上来。");
  await app.waitFor("id:annotation-menu-delete");
  await app.press("id:annotation-menu-delete");
  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage()["quire.annotations.seed1"] ?? "[]") as BookAnnotation[];
    return saved.length === 0;
  });
  expect(app.spanStyle("id:chapter-row-0 >> text:海上来。").backgroundColor).toBeFalsy();
});

test("scroll mode scrolls with the keyboard", async () => {
  const html = Array.from({ length: 80 }, (_, index) => `<p>段落${index} 内容测试。</p>`).join("");
  const chapters = [{ title: "长章", html }];
  const storage = {
    "quire.index": JSON.stringify([
      {
        id: "scroll1",
        title: "滚动之书",
        author: "某人",
        format: "txt",
        chapters: 1,
        addedAt: 1,
        openedAt: 2,
        percent: 0,
      },
    ]),
    ...bookStorage("scroll1", {
      title: "滚动之书",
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
  const app = await openReader(storage, "滚动之书");
  const before = app.layout("id:chapter-row-0")!.y;
  await app.keyboard.press("pagedown");
  await app.wait(250);
  const after = app.layout("id:chapter-row-0")!.y;
  expect(after).toBeLessThan(before);
  await app.keyboard.press("pageup");
  await app.wait(250);
  expect(app.layout("id:chapter-row-0")!.y).toBeGreaterThan(after);
});

test("shares annotation text through the system share sheet", async () => {
  const annotations: BookAnnotation[] = [
    {
      id: "h3",
      kind: "highlight",
      chapter: 0,
      fraction: 0.1,
      text: "风从海上来",
      createdAt: 10,
    },
  ];
  const app = await openReader(
    seedStorage({ "quire.annotations.seed1": JSON.stringify(annotations) }),
  );
  await app.fake("nsh-extra/share", "answer", [{ action: "shared", target: "mail" }]);
  await app.waitUntil(
    () => !!app.spanStyle("id:chapter-row-0 >> text:风从海上来").backgroundColor,
  );
  await app.longPress("text:风从海上来。");
  await app.waitFor("id:annotation-menu-share");
  await app.press("id:annotation-menu-share");
  const shares = (await app.fake("nsh-extra/share", "shares")) as {
    title?: string | null;
    text?: string | null;
  }[];
  expect(shares).toHaveLength(1);
  expect(shares[0].title).toBe("风之书");
  expect(shares[0].text).toContain("风从海上来");
});

test("defaults to auto theme and follows the system color scheme", async () => {
  const storage = seedStorage();
  delete storage["quire.settings"];
  const app = await open("../App.tsx", {
    platform: "linux",
    storage,
    colorScheme: "dark",
  });
  await app.waitFor("id:library");
  await app.press("text:风之书");
  await app.waitFor("id:reader");
  await app.wait(200);
  expect(app.viewStyle("id:reader")?.backgroundColor?.startsWith("#131316")).toBe(true);

  await app.setColorScheme("light");
  await app.waitUntil(() => !!app.viewStyle("id:reader")?.backgroundColor?.startsWith("#ffffff"));

  await app.press("id:reader-settings");
  await app.waitFor("id:settings-sheet");
  await app.press("id:theme-dark");
  await app.setColorScheme("light");
  await app.wait(100);
  expect(app.viewStyle("id:reader")?.backgroundColor?.startsWith("#131316")).toBe(true);

  await app.setColorScheme("dark");
  await app.press("id:theme-auto");
  await app.waitUntil(() => !!app.viewStyle("id:reader")?.backgroundColor?.startsWith("#131316"));
  await app.setColorScheme("light");
  await app.waitUntil(() => !!app.viewStyle("id:reader")?.backgroundColor?.startsWith("#ffffff"));
  const saved = JSON.parse(app.storage()["quire.settings"] ?? "{}") as { theme?: string };
  expect(saved.theme).toBe("auto");
});

test("records reader jumps and supports history back and forward", async () => {
  const app = await openReader(
    customStorage(
      [
        { title: "第一章", html: "<p>第一章内容。</p>" },
        { title: "第二章", html: "<p>第二章内容。</p>" },
        { title: "第三章", html: "<p>第三章内容。</p>" },
      ],
      "paged",
    ),
    "链接之书",
  );
  const progress = () =>
    JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as { chapter?: number };
  expect(app.shows("id:reader-history-back")).toBe(false);
  expect(app.shows("id:reader-history-forward")).toBe(false);

  await app.press("id:reader-notes");
  await app.waitFor("id:notes-sheet");
  await app.press("id:bookmark-add");
  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage()["quire.annotations.seed1"] ?? "[]") as BookAnnotation[];
    return saved.some((item) => item.kind === "bookmark" && item.chapter === 0);
  });
  const bookmark = (JSON.parse(app.storage()["quire.annotations.seed1"] ?? "[]") as BookAnnotation[])
    .find((item) => item.kind === "bookmark")!;
  await app.press("id:notes-close");

  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  await app.press("id:toc-item-1");
  await app.waitUntil(() => progress().chapter === 1);
  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  await app.press("id:toc-item-2");
  await app.waitUntil(() => progress().chapter === 2);
  expect(app.accessibility("id:reader-history-back")?.disabled).toBe(false);

  await app.press("id:reader-notes");
  await app.waitFor("id:notes-sheet");
  await app.press(`id:annotation-${bookmark.id}`);
  await app.waitUntil(() => progress().chapter === 0);

  await app.press("id:reader-history-back");
  await app.waitUntil(() => progress().chapter === 2);
  await app.press("id:reader-history-back");
  await app.waitUntil(() => progress().chapter === 1);
  await app.press("id:reader-history-back");
  await app.waitUntil(() => progress().chapter === 0);
  expect(app.accessibility("id:reader-history-back")?.disabled).toBe(true);
  expect(app.accessibility("id:reader-history-forward")?.disabled).toBe(false);

  await app.press("id:reader-history-forward");
  await app.waitUntil(() => progress().chapter === 1);
  await app.press("id:reader-history-forward");
  await app.waitUntil(() => progress().chapter === 2);
});

test("steps through search hits and clears the highlight when the query is cleared", async () => {
  const app = await openReader(
    customStorage(
      [
        { title: "第一章", html: "<p>目标词 第一次。</p>" },
        { title: "第二章", html: "<p>目标词 第二次。</p>" },
      ],
      "scroll",
    ),
    "链接之书",
  );
  const progress = () =>
    JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as { chapter?: number };
  await app.press("id:reader-search");
  await app.waitFor("id:search-sheet");
  await app.type("id:search-input", "目标词");
  await app.press("id:search-submit");
  await app.waitUntil(() => app.texts().join("\n").includes("2 处结果"));
  await app.press("id:search-next");
  await app.waitUntil(() => progress().chapter === 0);
  await app.waitUntil(
    () => !!app.spanStyle("id:chapter-row-0 >> text:目标词").backgroundColor,
  );
  expect(app.texts().join("\n")).toContain("1 / 2");

  await app.press("id:search-nav-next");
  await app.waitUntil(() => progress().chapter === 1);
  await app.waitUntil(
    () => !!app.spanStyle("id:chapter-row-1 >> text:目标词").backgroundColor,
  );
  expect(app.texts().join("\n")).toContain("2 / 2");

  await app.press("id:search-nav-prev");
  await app.waitUntil(() => progress().chapter === 0);
  expect(app.texts().join("\n")).toContain("1 / 2");

  await app.press("id:reader-search");
  await app.waitFor("id:search-sheet");
  await app.clear("id:search-input");
  await app.wait(400);
  await app.press("id:search-close");
  await app.waitUntil(
    () => !app.spanStyle("id:chapter-row-0 >> text:目标词").backgroundColor,
  );
});
