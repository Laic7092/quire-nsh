export type BookFormat = "epub" | "txt";

export interface Chapter extends ChapterInfo {
  html: string;
  css?: string;
}

export interface ChapterInfo {
  title: string;
  src?: string;
  start?: number;
  end?: number;
}

export interface ChapterPayload {
  html: string;
  css?: string;
}

export interface BookImage {
  key: string;
  mime: string;
  width?: number;
  height?: number;
  data: Uint8Array;
}

export interface BookImageInfo {
  mime: string;
  width?: number;
  height?: number;
  path?: string;
}

export interface BookFont {
  key: string;
  mime: string;
  family: string;
  weight: string;
  style: string;
  data: Uint8Array;
}

export interface TocEntry {
  title: string;
  chapter: number;
  anchor?: string;
}

export interface BookCover {
  key: string;
  mime: string;
}

export interface BookContent {
  title: string;
  author: string;
  format: BookFormat;
  chapters: Chapter[];
  toc: TocEntry[];
  images?: BookImage[];
  cover?: BookImage;
  fonts?: BookFont[];
}

export interface OnlineBookRef {
  sourceId: string;
  bookUrl: string;
  tocUrl?: string;
  coverUrl?: string;
  intro?: string;
  chapters?: { title: string; url: string }[];
}

export interface BookText {
  title: string;
  author: string;
  format: BookFormat;
  chapters: ChapterInfo[];
  toc: TocEntry[];
  images: Record<string, BookImageInfo>;
  fonts?: BookFont[];
  cover?: BookCover;
  encoding?: string;
  sourceHash?: string;
  contentHash?: string;
  online?: OnlineBookRef;
}

export interface BookMeta {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  chapters: number;
  addedAt: number;
  openedAt: number;
  percent: number;
  cover?: BookCover;
  hash?: string;
  contentHash?: string;
  sourceHash?: string;
  bytes?: number;
  local?: boolean;
  cloud?: boolean;
  online?: OnlineBookRef;
}

export interface ReadingProgress {
  chapter: number;
  fraction: number;
  percent: number;
  updatedAt: number;
}

export type ReaderTheme = "auto" | "light" | "sepia" | "dark";

export type ShelfLayout = "grid" | "list";

export type ShelfSort = "recent" | "title" | "author" | "manual";

export interface ShelfView {
  layout: ShelfLayout;
  sort: ShelfSort;
}

export const DEFAULT_SHELF_VIEW: ShelfView = {
  layout: "grid",
  sort: "recent",
};

export type ReaderMode = "scroll" | "paged";

export type PageAnimation = "slide" | "fade";

export type ReaderFont = "book" | "serif" | "sans-serif";

export interface ReaderSettings {
  fontSize: number;
  lineHeight: number;
  pageMargin: number;
  paragraphSpacing: number;
  theme: ReaderTheme;
  mode: ReaderMode;
  pageAnimation: PageAnimation;
  fontFamily?: ReaderFont;
}

export const DEFAULT_SETTINGS: ReaderSettings = {
  fontSize: 17,
  lineHeight: 1.75,
  pageMargin: 22,
  paragraphSpacing: 0,
  theme: "auto",
  mode: "scroll",
  pageAnimation: "slide",
  fontFamily: "book",
};
