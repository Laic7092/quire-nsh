// Test-only helper that lays out a book fixture in the store's on-disk format.

export interface SeedChapter {
  title: string;
  html: string;
  src?: string;
  css?: string;
}

export interface SeedBook {
  title: string;
  author?: string;
  format?: string;
  chapters: SeedChapter[];
  toc?: { title: string; chapter: number; anchor?: string }[];
  images?: { key: string; mime: string; width?: number; height?: number }[];
  cover?: { key: string; mime: string };
}

export function bookStorage(id: string, book: SeedBook): Record<string, string> {
  const toc = book.toc ?? book.chapters.map((chapter, index) => ({ title: chapter.title, chapter: index }));
  const out: Record<string, string> = {
    [`quire.book.${id}.meta`]: JSON.stringify({
      title: book.title,
      author: book.author ?? "",
      format: book.format === "epub" ? "epub" : "txt",
      toc,
      chapters: book.chapters.map((chapter) => ({
        title: chapter.title,
        ...(chapter.src ? { src: chapter.src } : {}),
      })),
      ...(book.images ? { images: book.images } : {}),
      ...(book.cover ? { cover: book.cover } : {}),
    }),
  };
  book.chapters.forEach((chapter, index) => {
    out[`quire.book.${id}.ch.${index}`] = chapter.html;
    if (chapter.css) out[`quire.book.${id}.css.${index}`] = chapter.css;
  });
  return out;
}
