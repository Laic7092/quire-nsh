import { bookStorage } from "./testStorage";
import { expect, open, test } from "nsh/test";
import { SAMPLE_EPUB_BASE64 } from "../src/fixtures/sample-epub";

const TXT = [
  "第一章 起风",
  "风从海上来。",
  "他合上书。",
  "",
  "第二章 落雨",
  "雨落在窗上。",
  "",
  "第三章 归航",
  "船回来了。",
].join("\n");

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function screen(app: { texts(): string[] }): string {
  return app.texts().join("\n");
}

function bookInside(
  inner: { x: number; y: number; width: number; height: number },
  outer: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1
  );
}

test("imports a TXT, reads it and deletes it", async () => {
  const app = await open("../App.tsx", { platform: "linux" });
  await app.waitFor("id:library");
  expect(screen(app)).toContain("书架还是空的");

  app.onPick(() => [{ name: "海上的书.txt", data: new TextEncoder().encode(TXT) }]);
  await app.press("id:import");
  await app.waitFor("text:海上的书");

  await app.press("text:海上的书");
  await app.waitFor("id:reader");
  expect(screen(app)).toContain("风从海上来");
  expect(screen(app)).toContain("第一章 起风");

  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  expect(screen(app)).toContain("第三章 归航");
  const toc = app.layout("id:toc-list");
  expect(toc).not.toBeNull();
  expect(toc!.height).toBeGreaterThan(150);
  expect(toc!.width).toBeGreaterThan(200);
  await app.press("id:toc-item-1");
  await app.waitFor("id:reader");
  expect(screen(app)).toContain("雨落在窗上");

  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  await app.press("id:toc-item-2");
  await app.waitFor("id:reader");
  expect(screen(app)).toContain("船回来了");

  await app.back();
  await app.waitFor("id:library");
  app.onDialog((dialog) => (dialog.buttons.includes("删除") ? "删除" : null));
  const index = JSON.parse(app.storage()["quire.index"] ?? "[]") as { id: string }[];
  await app.rightClick(`id:book-${index[0].id}`);
  await app.press("text:删除");
  await app.waitFor("id:import-empty");
  expect(screen(app)).toContain("书架还是空的");
});

test("imports an EPUB and reads its chapters", async () => {
  const app = await open("../App.tsx", { platform: "linux" });
  await app.waitFor("id:library");
  app.onPick(() => [{ name: "星海拾遗.epub", data: bytesOf(SAMPLE_EPUB_BASE64) }]);
  await app.press("id:import");
  const index = JSON.parse(app.storage()["quire.index"] ?? "[]") as { id: string }[];
  await app.waitFor(`id:book-${index[0].id}`);
  await app.waitFor(`id:cover-${index[0].id}`);
  const cover = app.layout(`id:cover-${index[0].id}`);
  const cell = app.layout(`id:book-${index[0].id}`);
  expect(cover?.width).toBeGreaterThan(10);
  expect(cover?.height).toBeGreaterThan(10);
  expect(bookInside(cover!, cell!)).toBe(true);

  await app.press("id:shelf-display");
  await app.press("id:shelf-layout-list");
  await app.waitFor("id:library-list");
  expect(screen(app)).toContain("林晚");
  await app.press(`id:book-${index[0].id}`);
  await app.waitFor("id:reader");
  const text = screen(app);
  expect(text).toContain("他推开门");

  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  expect(screen(app)).toContain("第二章 归来");

  await app.press("id:toc-item-1");
  await app.waitFor("id:reader");
  expect(screen(app)).toContain("雨停了");

  await app.back();
  await app.waitFor("id:library");
});

async function seededStorage(): Promise<Record<string, string>> {
  const chapters = Array.from({ length: 5 }, (_, index) => ({
    title: `第 ${index + 1} 章`,
    html: `<p>这是第 ${index + 1} 章的开头。</p>` + "<p>海风一直吹着，船一直往前。</p>".repeat(80),
  }));
  const content = {
    title: "旧书",
    author: "某人",
    format: "txt",
    chapters,
    toc: chapters.map((chapter, chapter_) => ({ title: chapter.title, chapter: chapter_ })),
  };
  const meta = {
    id: "seed1",
    title: "旧书",
    author: "某人",
    format: "txt",
    chapters: chapters.length,
    addedAt: 1000,
    openedAt: 2000,
    percent: 44,
  };
  const progress = { chapter: 2, fraction: 0.5, percent: 50, updatedAt: 3000 };
  return {
    "quire.index": JSON.stringify([meta]),
    ...(await bookStorage("seed1", content)),
    "quire.progress.seed1": JSON.stringify(progress),
    "quire.settings": JSON.stringify({ fontSize: 19, lineHeight: 1.75, theme: "sepia" }),
  };
}

test("opens where it was left, saves progress and settings", async () => {
  const app = await open("../App.tsx", { storage: await seededStorage() });
  await app.waitFor("id:library");
  await app.waitFor("id:book-seed1");
  expect(app.accessibility("id:book-seed1")?.label).toBe("打开《旧书》");

  await app.press("id:book-seed1");
  await app.waitFor("id:reader");
  expect(screen(app)).toContain("第 3 章");

  const before = app.storage()["quire.progress.seed1"];
  expect(before).toBeDefined();

  await app.scroll("id:reader-scroll", 500);
  await app.wait(500);
  const after = JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as {
    chapter?: number;
    fraction?: number;
  };
  expect(after.chapter).toBe(2);
  expect(after.fraction).toBeGreaterThan(0);

  await app.scroll("id:reader-scroll", 3000);
  await app.wait(700);
  expect(screen(app)).toContain("第 4 章");
  const crossed = JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as {
    chapter?: number;
  };
  expect(crossed.chapter).toBeGreaterThan(2);

  await app.press("id:reader-settings");
  await app.press("id:font-larger");
  await app.press("id:settings-close");
  await app.wait(50);
  const settings = JSON.parse(app.storage()["quire.settings"] ?? "{}") as { fontSize?: number };
  expect(settings.fontSize).toBe(20);

  await app.back();
  await app.waitFor("id:library");
  const index = JSON.parse(app.storage()["quire.index"] ?? "[]") as { percent?: number }[];
  expect(index[0].percent).toBeGreaterThan(0);
});

function longChapters(
  count: number,
  repeat = 60,
): {
  chapters: { title: string; html: string }[];
  toc: { title: string; chapter: number }[];
} {
  const chapters = Array.from({ length: count }, (_, index) => ({
    title: `第 ${index + 1} 章`,
    html:
      `<p>这是第 ${index + 1} 章的开头。</p>` +
      "<p>海风一直吹着，船一直往前。船上的灯亮了一夜，天亮时才慢慢暗下去。</p>".repeat(repeat),
  }));
  return {
    chapters,
    toc: chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
  };
}

async function seedBook(options: {
  title: string;
  chapters: number;
  chapter?: number;
  fraction?: number;
  mode?: "scroll" | "paged";
  repeat?: number;
}): Promise<Record<string, string>> {
  const content = longChapters(options.chapters, options.repeat);
  const chapter = options.chapter ?? 0;
  const fraction = options.fraction ?? 0;
  return {
    "quire.index": JSON.stringify([
      {
        id: "seed1",
        title: options.title,
        author: "",
        format: "txt",
        chapters: options.chapters,
        addedAt: 1,
        openedAt: 2,
        percent: 10,
      },
    ]),
    ...(await bookStorage("seed1", {
      title: options.title,
      author: "",
      format: "txt",
      chapters: content.chapters,
      toc: content.toc,
    })),
    "quire.progress.seed1": JSON.stringify({
      chapter,
      fraction,
      percent: 10,
      updatedAt: 3,
    }),
    "quire.settings": JSON.stringify({
      fontSize: 18,
      lineHeight: 1.75,
      theme: "light",
      mode: options.mode ?? "scroll",
    }),
  };
}

function pageLabel(app: { texts(): string[] }): string | null {
  return app.texts().find((text) => /^\d+ \/ \d+$/.test(text)) ?? null;
}

async function waitForPage(
  app: { texts(): string[]; wait(ms: number): Promise<void> },
  predicate: (label: string | null) => boolean,
  timeout = 3000,
): Promise<string | null> {
  const start = Date.now();
  let label = pageLabel(app);
  while (!predicate(label) && Date.now() - start < timeout) {
    await app.wait(80);
    label = pageLabel(app);
  }
  return label;
}

test("renders only the chapters around the viewport", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "多章之书", chapters: 60, chapter: 30 }),
  });
  await app.waitFor("id:library");
  await app.press("text:多章之书");
  await app.waitFor("id:reader");
  await app.wait(300);

  expect(app.layout("id:chapter-row-30")).not.toBeNull();
  expect(app.layout("id:chapter-row-0")).toBeNull();
  expect(app.layout("id:chapter-row-59")).toBeNull();
});

test("pages through a chapter and keeps the mode", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "分页之书", chapters: 6, chapter: 2, fraction: 0.45, mode: "paged" }),
  });
  await app.waitFor("id:library");
  await app.press("text:分页之书");
  await app.waitFor("id:reader");
  await app.wait(400);

  const first = pageLabel(app);
  expect(first).not.toBeNull();
  const [page, pages] = first!.split(" / ").map(Number);
  expect(pages).toBeGreaterThan(1);
  expect(page).toBeGreaterThan(1);

  if (page < pages) {
    await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
    await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
    const second = await waitForPage(app, (label) => label === `${page + 1} / ${pages}`);
    expect(second).toBe(`${page + 1} / ${pages}`);

    await app.drag("id:reader-scroll", { x: -260, y: 0 });
    await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
    const afterSwipe = await waitForPage(app, (label) => label !== second);
    expect(afterSwipe).not.toBe(second);
  }

  await app.press("id:reader-settings");
  await app.press("id:mode-scroll");
  await app.press("id:settings-close");
  await app.wait(100);
  const settings = JSON.parse(app.storage()["quire.settings"] ?? "{}") as { mode?: string };
  expect(settings.mode).toBe("scroll");
  expect(app.shows("id:reader-page")).toBe(false);
});

test("crosses chapter edges in paged mode", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "边际之书", chapters: 5, chapter: 2, mode: "paged" }),
  });
  await app.waitFor("id:library");
  await app.press("text:边际之书");
  await app.waitFor("id:reader");
  await app.wait(400);

  expect(pageLabel(app)?.startsWith("1 / ")).toBe(true);
  expect(screen(app)).toContain("这是第 3 章的开头。");

  await app.press("id:reader-surface", { position: { x: 20, y: 400 } });
  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  const lastLabel = await waitForPage(app, (label) => {
    const parts = label?.split(" / ").map(Number);
    return !!parts && parts.length === 2 && parts[0] === parts[1] && parts[0] > 1;
  });
  const last = lastLabel?.split(" / ").map(Number) ?? [0, 0];
  expect(last[0]).toBe(last[1]);
  expect(screen(app)).toContain("40%");

  await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  expect((await waitForPage(app, (label) => label?.startsWith("1 / ") ?? false))?.startsWith("1 / ")).toBe(true);
  expect(screen(app)).toContain("第 3 章");

  await app.press("id:reader-toc");
  await app.waitFor("id:toc-list");
  await app.press("id:toc-item-0");
  await waitForPage(app, (label) => label?.startsWith("1 / ") ?? false);
  expect(screen(app)).toContain("第 1 章");
});

test("pages fit the screen and start at a block", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "对齐之书", chapters: 2, chapter: 0, mode: "paged" }),
  });
  await app.waitFor("id:library");
  await app.press("text:对齐之书");
  await app.waitFor("id:reader");
  await app.wait(400);

  const text = app.layout("id:page-text");
  const surface = app.layout("id:reader-surface");
  expect(text?.height ?? 0).toBeGreaterThan(0);
  expect(text!.height).toBeLessThanOrEqual(surface!.height);
  expect(pageLabel(app)).not.toBeNull();
});

test("opens the settings sheet", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "居中之书", chapters: 3, chapter: 1 }),
  });
  await app.waitFor("id:library");
  await app.press("text:居中之书");
  await app.waitFor("id:reader");
  await app.press("id:reader-settings");
  await app.waitFor("id:settings-sheet");
  const sheet = app.layout("id:settings-sheet");
  expect(sheet).not.toBeNull();
  expect(sheet!.width).toBeGreaterThan(300);
  expect(sheet!.height).toBeGreaterThan(100);
  expect(app.layout("id:settings-close")?.height).toBeGreaterThanOrEqual(44);
  await app.press("id:settings-close");
});

test("chooses and keeps the page turn animation", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "动画之书", chapters: 4, chapter: 1, mode: "paged" }),
  });
  await app.waitFor("id:library");
  await app.press("text:动画之书");
  await app.waitFor("id:reader");
  await app.wait(400);

  await app.press("id:reader-settings");
  await app.waitFor("id:settings-sheet");
  expect(app.shows("id:page-animation-slide")).toBe(true);
  expect(app.shows("id:page-animation-fade")).toBe(true);
  await app.press("id:page-animation-fade");
  await app.press("id:settings-close");
  await app.wait(100);
  const settings = JSON.parse(app.storage()["quire.settings"] ?? "{}") as {
    pageAnimation?: string;
  };
  expect(settings.pageAnimation).toBe("fade");

  const first = pageLabel(app);
  await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
  const turned = await waitForPage(app, (label) => label !== null && label !== first);
  expect(turned).not.toBeNull();

  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  await app.waitFor("id:reader-settings");
  await app.press("id:reader-settings");
  await app.waitFor("id:settings-sheet");
  await app.press("id:mode-scroll");
  expect(app.shows("id:page-animation-slide")).toBe(false);
});

test("changes the page margin and paragraph spacing", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "边距之书", chapters: 4, chapter: 1, mode: "paged" }),
  });
  await app.waitFor("id:library");
  await app.press("text:边距之书");
  await app.waitFor("id:reader");
  await app.wait(400);

  const before = app.layout("id:page-text")?.width ?? 0;
  expect(before).toBeGreaterThan(0);
  expect(app.layout("id:page-text")?.height ?? 0).toBeGreaterThan(0);

  await app.press("id:reader-settings");
  await app.waitFor("id:settings-sheet");
  await app.press("id:margin-larger");
  await app.press("id:spacing-larger");
  await app.press("id:settings-close");
  await app.wait(500);

  expect((app.layout("id:page-text")?.width ?? 0)).toBe(before - 4);
  const settings = JSON.parse(app.storage()["quire.settings"] ?? "{}") as {
    pageMargin?: number;
    paragraphSpacing?: number;
  };
  expect(settings.pageMargin).toBe(24);
  expect(settings.paragraphSpacing).toBe(0.25);
});

test("taps and swipes turn pages on a phone", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "手势之书", chapters: 6, chapter: 2, mode: "paged" }),
  });
  await app.waitFor("id:library");
  await app.press("text:手势之书");
  await app.waitFor("id:reader");
  await app.wait(400);

  const first = pageLabel(app);
  expect(first).not.toBeNull();

  await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
  expect(app.shows("id:reader-chrome-top")).toBe(false);

  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  const turned = await waitForPage(app, (label) => label !== null && label !== first);
  expect(turned).not.toBeNull();

  const beforeSwipe = pageLabel(app);
  await app.drag("id:reader-scroll", { x: -260, y: 0 });
  expect(app.shows("id:reader-chrome-top")).toBe(false);
  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  const afterSwipe = await waitForPage(app, (label) => label !== null && label !== beforeSwipe);
  expect(afterSwipe).not.toBeNull();
});

test("hiding the chrome does not relayout the page", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "不重排之书", chapters: 4, chapter: 1, mode: "paged" }),
  });
  await app.waitFor("id:library");
  await app.press("text:不重排之书");
  await app.waitFor("id:reader");
  await app.wait(400);

  const surface = app.layout("id:reader-surface");
  const text = app.layout("id:page-text");
  const label = pageLabel(app);
  expect(surface).not.toBeNull();
  expect(text).not.toBeNull();

  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  expect(app.shows("id:reader-chrome-top")).toBe(false);
  await app.wait(80);

  const hidden = app.layout("id:reader-surface");
  expect(hidden?.width).toBe(surface!.width);
  expect(hidden?.height).toBe(surface!.height);
  expect(app.layout("id:page-text")?.height).toBe(text!.height);

  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  expect(app.shows("id:reader-chrome-top")).toBe(true);
  const shown = app.layout("id:reader-surface");
  expect(shown?.width).toBe(surface!.width);
  expect(shown?.height).toBe(surface!.height);
  expect(app.layout("id:page-text")?.height).toBe(text!.height);
  expect(pageLabel(app)).toBe(label);
});

test("turning pages rapidly advances one page per tap", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({
      title: "连点之书",
      chapters: 2,
      chapter: 0,
      mode: "paged",
      repeat: 240,
    }),
  });
  await app.waitFor("id:library");
  await app.press("text:连点之书");
  await app.waitFor("id:reader");
  await app.wait(400);

  const first = pageLabel(app);
  expect(first).not.toBeNull();
  const start = Number(first!.split(" / ")[0]);
  expect(Number(first!.split(" / ")[1])).toBeGreaterThan(start + 3);

  await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
  expect(app.shows("id:reader-chrome-top")).toBe(false);
  expect(app.shows("id:reader-page-header")).toBe(true);
  expect(app.shows("id:reader-page-footer")).toBe(true);
  expect(app.texts()).toContain("连点之书");

  await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
  await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
  await app.press("id:reader-surface", { position: { x: 360, y: 400 } });
  const last = await waitForPage(app, (label) => {
    const parts = label?.split(" / ").map(Number) ?? [];
    return parts.length === 2 && parts[0] >= start + 4;
  });
  expect(Number(last?.split(" / ")[0])).toBeGreaterThanOrEqual(start + 4);
});

test("reading buttons are finger-sized glass targets", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "按钮之书", chapters: 3, chapter: 1, mode: "paged" }),
    platform: "ios",
    width: 390,
    height: 844,
    safeArea: { top: 47, bottom: 34, left: 0, right: 0 },
  });
  await app.waitFor("id:library");
  await app.press("text:按钮之书");
  await app.waitFor("id:reader");
  await app.wait(400);
  for (const id of ["reader-toc", "reader-settings"]) {
    const button = app.layout(`id:${id}`);
    expect(button).not.toBeNull();
    expect(button!.width).toBeGreaterThanOrEqual(44);
    expect(button!.height).toBeGreaterThanOrEqual(44);
    expect(button!.y).toBeGreaterThanOrEqual(47 + 8);
    expect(button!.x).toBeGreaterThanOrEqual(16);
    expect(button!.x + button!.width).toBeLessThanOrEqual(390 - 16);
  }
  expect(app.layout("id:reader-back")).toBeNull();
  await app.back();
  await app.waitFor("id:library");
});

test("scroll mode keeps enough chapters loaded to scroll from the first screen", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "短章之书", chapters: 4, repeat: 8 }),
  });
  await app.waitFor("id:library");
  await app.press("text:短章之书");
  await app.waitFor("id:reader");
  await app.wait(400);
  expect(app.layout("id:chapter-row-0")).not.toBeNull();
  expect(app.layout("id:chapter-row-2")).not.toBeNull();
  await app.scroll("id:reader-scroll", 900);
  await app.wait(500);
  const progress = JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as {
    chapter?: number;
  };
  expect(progress.chapter).toBeGreaterThanOrEqual(1);
});

test("scroll mode can scroll back into the previous chapter from its start", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "回看之书", chapters: 3, chapter: 2, repeat: 60 }),
  });
  await app.waitFor("id:library");
  await app.press("text:回看之书");
  await app.waitFor("id:reader");
  await app.wait(400);
  expect(app.layout("id:chapter-row-1")).not.toBeNull();
  await app.scroll("id:reader-scroll", -700);
  await app.wait(500);
  const progress = JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as {
    chapter?: number;
  };
  expect(progress.chapter).toBeLessThan(2);
});

test("scroll mode fills the screen behind system insets", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "满屏之书", chapters: 3, chapter: 1, mode: "scroll" }),
    platform: "ios",
    width: 390,
    height: 844,
    safeArea: { top: 47, bottom: 34, left: 0, right: 0 },
  });
  await app.waitFor("id:library");
  await app.press("text:满屏之书");
  await app.waitFor("id:reader");
  await app.wait(300);
  expect(app.layout("id:reader-surface")?.height).toBe(844);
  expect(app.layout("id:reader")?.height).toBe(844);
});

test("paged pages fill the screen and carry their own head and tail", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "整页之书", chapters: 3, chapter: 1, mode: "paged" }),
    platform: "ios",
    width: 390,
    height: 844,
    safeArea: { top: 47, bottom: 34, left: 0, right: 0 },
  });
  await app.waitFor("id:library");
  await app.press("text:整页之书");
  await app.waitFor("id:reader");
  await app.wait(400);

  expect(app.layout("id:reader-surface")?.height).toBe(844);
  expect(app.layout("id:reader-scroll")?.height).toBe(844);
  expect(app.layout("id:page-layer")?.height).toBe(844);
  const header = app.layout("id:reader-page-header");
  const footer = app.layout("id:reader-page-footer");
  const text = app.layout("id:page-text");
  expect(header).not.toBeNull();
  expect(footer).not.toBeNull();
  expect(text).not.toBeNull();
  expect(header!.y).toBe(0);
  expect(header!.height).toBeGreaterThanOrEqual(47 + 44);
  expect(Math.round(footer!.y + footer!.height)).toBe(844);
  expect(footer!.y).toBeLessThanOrEqual(844 - (34 + 30));
  expect(text!.y).toBeGreaterThanOrEqual(header!.height);
  expect(text!.height).toBeGreaterThanOrEqual(672);
  expect(text!.y + text!.height).toBeLessThanOrEqual(footer!.y);
});

test("tapping the text hides the chrome in scroll mode", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "沉浸之书", chapters: 3, chapter: 1, mode: "scroll" }),
  });
  await app.waitFor("id:library");
  await app.press("text:沉浸之书");
  await app.waitFor("id:reader");
  await app.wait(300);

  expect(app.shows("id:reader-chrome-top")).toBe(true);
  await app.press("id:reader-surface");
  expect(app.shows("id:reader-chrome-top")).toBe(false);
  expect(app.shows("id:reader-chrome-bottom")).toBe(false);
  await app.press("id:reader-surface");
  expect(app.shows("id:reader-chrome-top")).toBe(true);
});

test("swipes across a paged chapter edge without waiting", async () => {
  const chapters = [
    { title: "第 1 章", html: "<p>这是第一章的唯一一页。</p>" },
    {
      title: "第 2 章",
      html:
        "<p>这是第二章的第一页。</p>" +
        "<p>海风一直吹着，船一直往前。船上的灯亮了一夜，天亮时才慢慢暗下去。</p>".repeat(80),
    },
  ];
  const app = await open("../App.tsx", {
    storage: {
      "quire.index": JSON.stringify([
        {
          id: "seed1",
          title: "连续之书",
          author: "",
          format: "txt",
          chapters: 2,
          addedAt: 1,
          openedAt: 2,
          percent: 0,
        },
      ]),
      ...(await bookStorage("seed1", {
        title: "连续之书",
        author: "",
        format: "txt",
        chapters,
        toc: chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
      })),
      "quire.progress.seed1": JSON.stringify({
        chapter: 0,
        fraction: 0,
        percent: 0,
        updatedAt: 3,
      }),
      "quire.settings": JSON.stringify({
        fontSize: 18,
        lineHeight: 1.75,
        theme: "light",
        mode: "paged",
      }),
    },
  });
  await app.waitFor("id:library");
  await app.press("text:连续之书");
  await app.waitFor("id:reader");
  await app.wait(400);
  expect(pageLabel(app)).toBe("1 / 1");

  await app.drag("id:reader-scroll", { x: -260, y: 0 });
  await app.wait(300);
  expect(screen(app)).not.toContain("正在排版");
  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  const second = await waitForPage(app, (label) => label?.startsWith("1 / ") ?? false);
  expect(second).not.toBe("1 / 1");
  expect(second).toMatch(/^1 \/ \d+$/);

  await app.drag("id:reader-scroll", { x: 260, y: 0 });
  await app.wait(300);
  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  expect(await waitForPage(app, (label) => label === "1 / 1")).toBe("1 / 1");
});

test("swipes through a whole chapter into the next one", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "长章之书", chapters: 4, chapter: 1, mode: "paged" }),
  });
  await app.waitFor("id:library");
  await app.press("text:长章之书");
  await app.waitFor("id:reader");
  await app.wait(500);

  const label = pageLabel(app);
  expect(label).not.toBeNull();
  const pages = Number(label!.split(" / ")[1]);
  expect(pages).toBeGreaterThan(1);

  for (let turn = 0; turn < pages; turn += 1) {
    await app.drag("id:reader-scroll", { x: -260, y: 0 });
    await app.wait(120);
  }
  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  const crossed = await waitForPage(
    app,
    (value) => value !== null && value.startsWith("1 / "),
  );
  expect(crossed).not.toBeNull();
  expect(screen(app)).toContain("第 3 章");

  await app.wait(500);
  const progress = JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as {
    chapter?: number;
  };
  expect(progress.chapter).toBe(2);
});

test("swipes through many one-page chapters without looping", async () => {
  const chapters = Array.from({ length: 10 }, (_, index) => ({
    title: `第 ${index + 1} 章`,
    html: `<p>这是第 ${index + 1} 章的唯一一页。</p>`,
  }));
  const app = await open("../App.tsx", {
    storage: {
      "quire.index": JSON.stringify([
        {
          id: "seed1",
          title: "短章之书",
          author: "",
          format: "txt",
          chapters: chapters.length,
          addedAt: 1,
          openedAt: 2,
          percent: 0,
        },
      ]),
      ...(await bookStorage("seed1", {
        title: "短章之书",
        author: "",
        format: "txt",
        chapters,
        toc: chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
      })),
      "quire.progress.seed1": JSON.stringify({
        chapter: 0,
        fraction: 0,
        percent: 0,
        updatedAt: 3,
      }),
      "quire.settings": JSON.stringify({
        fontSize: 18,
        lineHeight: 1.75,
        theme: "light",
        mode: "paged",
      }),
    },
  });
  await app.waitFor("id:library");
  await app.press("text:短章之书");
  await app.waitFor("id:reader");
  await app.wait(500);

  for (let index = 1; index < chapters.length; index += 1) {
    await app.drag("id:reader-scroll", { x: -260, y: 0 });
    await app.wait(150);
  }
  await app.wait(500);
  const progress = JSON.parse(app.storage()["quire.progress.seed1"] ?? "{}") as {
    chapter?: number;
  };
  expect(progress.chapter).toBe(9);
  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  await app.press("id:reader-surface", { position: { x: 195, y: 400 } });
  expect(screen(app)).toContain("第 10 章");
});

test("pages fill the screen behind the bottom safe area", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "安全区之书", chapters: 2, chapter: 0, mode: "scroll" }),
    platform: "ios",
    width: 390,
    height: 844,
    safeArea: { top: 47, bottom: 34, left: 0, right: 0 },
  });
  await app.waitFor("id:library");
  expect(app.layout("id:library")?.height).toBe(844);
  expect(app.layout("id:library-grid")?.height).toBe(844);
});

test("landscape safe areas keep pages and sheets inside the screen", async () => {
  const app = await open("../App.tsx", {
    storage: await seedBook({ title: "横屏之书", chapters: 2, chapter: 0, mode: "scroll" }),
    platform: "ios",
    width: 844,
    height: 390,
    safeArea: { top: 0, bottom: 21, left: 47, right: 47 },
  });
  await app.waitFor("id:library");
  const library = app.layout("id:library");
  expect(library?.x).toBe(47);
  expect((library?.x ?? 0) + (library?.width ?? 0)).toBe(844 - 47);
  await app.press("text:横屏之书");
  await app.waitFor("id:reader");
  await app.press("id:reader-settings");
  await app.waitFor("id:settings-sheet");
  await app.wait(350);
  const sheet = app.layout("id:settings-sheet");
  const close = app.layout("id:settings-close");
  expect(sheet?.x).toBeGreaterThanOrEqual(47);
  expect((sheet?.x ?? 0) + (sheet?.width ?? 0)).toBeLessThanOrEqual(844 - 47);
  expect(close?.x).toBeGreaterThanOrEqual(47);
  expect((close?.x ?? 0) + (close?.width ?? 0)).toBeLessThanOrEqual(844 - 47);
});
