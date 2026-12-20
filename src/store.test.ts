import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import {
  deleteContent,
  DuplicateBookError,
  importBook,
  loadBook,
  loadChapter,
  loadCover,
  readRawChapter,
  saveBook,
} from "./store";
import { imageKey } from "./imageSize";
import type { BookContent } from "./types";

const IMAGE_PATH = "OEBPS/images/a.png";
const IMAGE_KEY = imageKey(IMAGE_PATH);

const BOOK: BookContent = {
  title: "拆开的书",
  author: "",
  format: "epub",
  chapters: [
    {
      title: "一",
      html: '<html><head><style>p{color:red}</style><script>bad()</script></head><body><p>一</p><img src="../images/a.png"></body></html>',
      css: "p{color:red}",
      src: "OEBPS/text/a.xhtml",
    },
    { title: "二", html: '<p>二</p><img src="../images/a.png">', src: "OEBPS/text/b.xhtml" },
  ],
  toc: [{ title: "一", chapter: 0 }],
  images: [
    {
      key: IMAGE_KEY,
      mime: "image/png",
      width: 60,
      height: 120,
      data: new Uint8Array([1, 2, 3, 4]),
    },
  ],
  cover: { key: IMAGE_KEY, mime: "image/png", data: new Uint8Array([1, 2, 3, 4]) },
};

test("stores raw source and applies the chapter pipeline on load", async () => {
  await saveBook("split1", BOOK);

  const book = await loadBook("split1");
  expect(book?.chapters.map((chapter) => chapter.title)).toEqual(["一", "二"]);
  expect(book?.chapters[0].src).toBe("OEBPS/text/a.xhtml");
  expect(book?.images[IMAGE_KEY]).toEqual({ mime: "image/png", width: 60, height: 120 });

  // The stored source stays untouched: scripts, styles and original links remain.
  const raw = await readRawChapter("split1", 0);
  expect(raw).toContain("<script>");
  expect(raw).toContain("<style>");
  expect(raw).toContain('src="../images/a.png"');
  expect(await Storage.getItem("quire.book.split1.ch.0")).toBe(raw);

  // Loading applies the presentation policy from raw source plus metadata.
  const first = await loadChapter("split1", 0);
  expect(first).toContain("<p>一</p>");
  expect(first).toContain("data:image/png;base64,");
  expect(first).not.toContain("quire-img:");
  expect(first).not.toContain("<script");
  expect(first).not.toContain("<style");
  expect(first).toContain("quire-css:");
  const img = first.match(/<img\b[^>]*>/)?.[0] ?? "";
  expect(img).toContain('width="60"');
  expect(img).toContain('height="120"');
  expect(img).toContain('alt=""');

  // The image is written once, shared by both chapters.
  const image = await Storage.getItem(`quire.book.split1.img.${IMAGE_KEY}`);
  expect(image?.startsWith("data:image/png;base64,")).toBe(true);
  expect(await loadCover("split1")).toBe("data:image/png;base64,AQIDBA==");

  // Opening needs only the meta: removing a chapter keeps the book openable.
  await Storage.removeItem("quire.book.split1.ch.1");
  expect((await loadBook("split1"))?.chapters.length).toBe(2);
  expect(await loadChapter("split1", 1)).toBe("");

  await deleteContent("split1");
  expect(await Storage.getItem("quire.book.split1.meta")).toBeNull();
  expect(await Storage.getItem("quire.book.split1.ch.0")).toBeNull();
  expect(await Storage.getItem(`quire.book.split1.img.${IMAGE_KEY}`)).toBeNull();
});

test("refuses a duplicate import before writing another copy", async () => {
  const bytes = new TextEncoder().encode("第一章 开始\n风从海上来。\n\n第二章 继续\n船往前开。");
  const first = await importBook("第一份.txt", bytes, []);
  expect(typeof first.contentHash).toBe("string");

  let duplicate: unknown = null;
  try {
    await importBook("改名再导入.txt", bytes, [first]);
  } catch (error) {
    duplicate = error;
  }
  expect(duplicate instanceof DuplicateBookError).toBe(true);
  expect((duplicate as DuplicateBookError).book.id).toBe(first.id);

  await deleteContent(first.id);
});

test("importBook accepts metadata for a downloaded source book", async () => {
  const bytes = new TextEncoder().encode("第一章 起风\n风从海上来。\n\n第二章 落雨\n雨落在窗上。");
  const book = await importBook("下载.txt", bytes, [], {
    title: "带着书名下载",
    author: "某作者",
  });
  expect(book.title).toBe("带着书名下载");
  expect(book.author).toBe("某作者");
  const content = await loadBook(book.id);
  expect(content?.title).toBe("带着书名下载");
  await deleteContent(book.id);
});
