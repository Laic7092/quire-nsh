import { expect, test } from "nsh/test";
import { QuireContent } from "quire-content";
import {
  deleteContent,
  DuplicateBookError,
  importBook,
  loadBook,
  loadChapter,
  loadCover,
  saveProgress,
} from "./store";
import { bookDir, bookStorage, coverCacheBase, coverThumbPath, sourcePath } from "./bookStorage";
import { fromBase64 } from "./text";
import { SAMPLE_EPUB_BASE64 } from "./fixtures/sample-epub";
import { loadProgress } from "./store";

const TXT = "第一章 起风\n风从海上来。\n\n第二章 落雨\n雨落在窗上。";

test("imports TXT into source and meta and reads chapters on demand", async () => {
  const book = await importBook("海风.txt", new TextEncoder().encode(TXT), []);
  expect(book.title).toBe("海风");
  expect(book.chapters).toBe(2);
  const content = await loadBook(book.id);
  expect(content?.format).toBe("txt");
  expect(content?.chapters[0].title).toBe("第一章 起风");
  expect(typeof content?.chapters[0].start).toBe("number");
  const source = sourcePath(book.id, "txt")!;
  expect(QuireContent.sha256File(source)).toBe(book.sourceHash);
  const first = await loadChapter(book.id, 0);
  expect(first.html).toContain("<p>风从海上来。</p>");
  expect(first.html).not.toContain("第一章");
  const second = await loadChapter(book.id, 1);
  expect(second.html).toContain("雨落在窗上。");
  await deleteContent(book.id);
  expect(await bookStorage(book.id).readMeta()).toBeNull();
});

test("imports EPUB into source and meta and reads normalized chapters with cover thumb", async () => {
  const book = await importBook("星海遗拾.epub", fromBase64(SAMPLE_EPUB_BASE64), []);
  expect(book.title).toBe("星海拾遗");
  expect(book.author).toBe("林晚");
  expect(book.chapters).toBe(2);
  const content = await loadBook(book.id);
  expect(content?.chapters[0].src).toBe("OEBPS/text/ch1.xhtml");
  expect(content?.cover?.mime).toBe("image/png");
  const first = await loadChapter(book.id, 0);
  expect(first.html).toContain("他推开门");
  expect(first.html).not.toContain("<script");
  expect(first.html).not.toContain("<style");
  expect(first.css).toContain("color:red");
  const second = await loadChapter(book.id, 1);
  expect(second.html).toContain("雨停了");
  const cover = await loadCover(book.id);
  expect(cover).toContain("data:image/png;base64,");
  const thumb = coverThumbPath(book.id, "image/png")!;
  expect(QuireContent.readBytesFile(thumb).length).toBeGreaterThan(0);
  await saveProgress(book.id, { chapter: 1, fraction: 0.5, percent: 50, updatedAt: 1 });
  expect((await loadProgress(book.id))?.chapter).toBe(1);
  await deleteContent(book.id);
  expect(await bookStorage(book.id).readMeta()).toBeNull();
  expect(await loadBook(book.id)).toBeNull();
  expect(await loadCover(book.id)).toBeNull();
  expect(coverCacheBase(book.id)).toBeTruthy();
});

test("refuses a duplicate import before writing another copy", async () => {
  const bytes = new TextEncoder().encode(TXT);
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

test("importBook accepts metadata and leaves only source and meta", async () => {
  const bytes = new TextEncoder().encode("第一章 起风\n风从海上来。");
  const book = await importBook("下载.txt", bytes, [], {
    title: "带着书名下载",
    author: "某作者",
  });
  expect(book.title).toBe("带着书名下载");
  expect(book.author).toBe("某作者");
  const content = await loadBook(book.id);
  expect(content?.title).toBe("带着书名下载");
  const dir = bookDir(book.id)!;
  expect(QuireContent.readTextFile(`${dir}/meta.json`)).toContain("带着书名下载");
  expect(QuireContent.readTextFile(`${dir}/source.txt`)).toContain("风从海上来");
  await deleteContent(book.id);
});
