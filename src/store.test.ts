import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { deleteContent, DuplicateBookError, importBook, loadBook, loadChapter, loadCover, saveBook } from "./store";
import type { BookContent } from "./types";

const BOOK: BookContent = {
  title: "拆开的书",
  author: "",
  format: "epub",
  chapters: [
    { title: "一", html: '<p>一</p><img src="quire-img:k1">', src: "a.xhtml" },
    { title: "二", html: '<p>二</p><img src="quire-img:k1">', src: "b.xhtml" },
  ],
  toc: [{ title: "一", chapter: 0 }],
  images: [{ key: "k1", mime: "image/png", data: new Uint8Array([1, 2, 3, 4]) }],
  cover: { key: "k1", mime: "image/png", data: new Uint8Array([1, 2, 3, 4]) },
};

test("splits a book into meta, chapters and one copy of each image", async () => {
  await saveBook("split1", BOOK);

  const text = await loadBook("split1");
  expect(text?.chapters.map((chapter) => chapter.title)).toEqual(["一", "二"]);
  expect(text?.chapters[0].src).toBe("a.xhtml");

  const first = await loadChapter("split1", 0);
  expect(first).toContain("<p>一</p>");
  expect(first).toContain("data:image/png;base64,");
  expect(first).not.toContain("quire-img:");

  // The image is written once, shared by both chapters.
  const image = await Storage.getItem("quire.book.split1.img.k1");
  expect(image?.startsWith("data:image/png;base64,")).toBe(true);
  expect(await loadCover("split1")).toBe("data:image/png;base64,AQIDBA==");

  // Opening needs only the meta: removing a chapter keeps the book openable.
  await Storage.removeItem("quire.book.split1.ch.1");
  expect((await loadBook("split1"))?.chapters.length).toBe(2);
  expect(await loadChapter("split1", 1)).toBe("");

  await deleteContent("split1");
  expect(await Storage.getItem("quire.book.split1.meta")).toBeNull();
  expect(await Storage.getItem("quire.book.split1.ch.0")).toBeNull();
  expect(await Storage.getItem("quire.book.split1.img.k1")).toBeNull();
});

test("reads a book stored as one JSON by an older version", async () => {
  await Storage.setItem("quire.book.old1", JSON.stringify(BOOK));
  const text = await loadBook("old1");
  expect(text?.chapters.length).toBe(2);
  expect(await loadChapter("old1", 0)).toContain("<p>一</p>");
  await deleteContent("old1");
  expect(await Storage.getItem("quire.book.old1")).toBeNull();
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
