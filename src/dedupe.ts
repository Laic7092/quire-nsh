// Book-level duplicate checks: content SHA-256, source URL, and title/author.

import type { BookMeta } from "./types";

export interface DuplicateCandidate {
  title: string;
  author: string;
  contentHash?: string;
  sourceHash?: string;
  online?: { sourceId: string; bookUrl: string };
}

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, "");
}

export function normalizeAuthor(author: string): string {
  return author
    .trim()
    .replace(/^作者\s*[:：]\s*/u, "")
    .toLowerCase()
    .replace(/\s+/g, "");
}

function sameTitleAuthor(a: Pick<BookMeta, "title" | "author">, candidate: DuplicateCandidate): boolean {
  const title = normalizeTitle(a.title);
  if (!title || title !== normalizeTitle(candidate.title)) return false;
  return normalizeAuthor(a.author) === normalizeAuthor(candidate.author);
}

function sameOnline(a: BookMeta, candidate: DuplicateCandidate): boolean {
  if (!a.online || !candidate.online) return false;
  return (
    a.online.sourceId === candidate.online.sourceId &&
    a.online.bookUrl.trim() === candidate.online.bookUrl.trim()
  );
}

export function findDuplicateBook(
  books: readonly BookMeta[],
  candidate: DuplicateCandidate,
): BookMeta | undefined {
  for (const book of books) {
    if (
      candidate.contentHash &&
      (book.contentHash === candidate.contentHash || book.hash === candidate.contentHash)
    ) {
      return book;
    }
    if (candidate.sourceHash && book.sourceHash === candidate.sourceHash) return book;
    if (sameOnline(book, candidate)) return book;
    if (sameTitleAuthor(book, candidate)) return book;
  }
  return undefined;
}
