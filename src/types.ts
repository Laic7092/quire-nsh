// The shapes shared by the importers, the store and the screens.

export type BookFormat = "epub" | "txt";

/** One chapter of a book as stored raw source markup and extracted CSS. */
export interface Chapter extends ChapterInfo {
  html: string;
  /** Resolved stylesheet source kept beside the raw chapter markup. */
  css?: string;
}

/** A chapter without its text: the store loads the text when it is needed. */
export interface ChapterInfo {
  title: string;
  /** Where it came from in an EPUB (for the links between chapters). */
  src?: string;
}

/** An image kept beside the chapters, once per path, not once per chapter. */
export interface BookImage {
  key: string;
  mime: string;
  /** Intrinsic pixel dimensions, measured once at import. */
  width?: number;
  height?: number;
  data: Uint8Array;
}

/** Extracted image metadata available to the chapter pipeline. */
export interface BookImageInfo {
  mime: string;
  width?: number;
  height?: number;
  /** Entry path in the original EPUB, for lazy native extraction. */
  path?: string;
}

/** An embedded font declared by the book's CSS @font-face. */
export interface BookFont {
  key: string;
  mime: string;
  /** The CSS family name from @font-face. */
  family: string;
  weight: string;
  style: string;
  data: Uint8Array;
}

/** A parsed table of contents entry, pointing at a chapter. */
export interface TocEntry {
  title: string;
  chapter: number;
  /** Optional fragment inside the chapter (#id). */
  anchor?: string;
}

/** Where a book's cover is kept. */
export interface BookCover {
  key: string;
  mime: string;
}

/** A parsed book, with raw chapter source, before the store splits it. */
export interface BookContent {
  title: string;
  author: string;
  format: BookFormat;
  chapters: Chapter[];
  toc: TocEntry[];
  /** Extracted images with their intrinsic dimensions. */
  images?: BookImage[];
  /** The cover, also one of `images`. */
  cover?: BookImage;
  /** Embedded fonts referenced by the chapters' CSS. */
  fonts?: BookFont[];
}

/** Where an online book comes from: a Legado source and the book's URL. */
export interface OnlineBookRef {
  sourceId: string;
  bookUrl: string;
  tocUrl?: string;
  coverUrl?: string;
  intro?: string;
}

/** A book open for reading: chapter text comes from the store on demand. */
export interface BookText {
  title: string;
  author: string;
  format: BookFormat;
  chapters: ChapterInfo[];
  toc: TocEntry[];
  /** Extracted image metadata by key, for pipeline and data URLs. */
  images: Record<string, BookImageInfo>;
  /** Embedded fonts the reader registers before laying out a chapter. */
  fonts?: BookFont[];
  /** The cover, when the book has one. */
  cover?: BookCover;
  /** Set when the book is read from a Legado book source. */
  online?: OnlineBookRef;
}

/** A book on the shelf, as the store keeps it. */
export interface BookMeta {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  chapters: number;
  /** Milliseconds since the Unix epoch. */
  addedAt: number;
  /** The last time it was opened, 0 when it never was. */
  openedAt: number;
  /** How much of it was read, 0 to 100. */
  percent: number;
  /** The cover on the shelf, when the book has one. */
  cover?: BookCover;
  /** SHA-256 of the synced content pack; absent until the book is synced. */
  hash?: string;
  /** SHA-256 of this book's packed content, set at import for duplicate checks. */
  contentHash?: string;
  /** SHA-256 of the original imported file bytes. */
  sourceHash?: string;
  /** Size of the content pack in bytes. */
  bytes?: number;
  /** Whether the content files are on this device; absent on old rows means yes. */
  local?: boolean;
  /** Whether the content pack is on the WebDAV server. */
  cloud?: boolean;
  /** Set when the book is read from a Legado book source. */
  online?: OnlineBookRef;
}

export interface ReadingProgress {
  chapter: number;
  /** How far into the chapter, 0 to 1 (of its scrollable height). */
  fraction: number;
  /** How much of the whole book was read, 0 to 100. */
  percent: number;
  updatedAt: number;
}

export type ReaderTheme = "light" | "sepia" | "dark";

/** How the shelf lays its books out. */
export type ShelfLayout = "grid" | "list";

/** What order the shelf shows its books in. */
export type ShelfSort = "recent" | "title" | "author" | "manual";

export interface ShelfView {
  layout: ShelfLayout;
  sort: ShelfSort;
}

export const DEFAULT_SHELF_VIEW: ShelfView = {
  layout: "grid",
  sort: "recent",
};

/** Seamless scrolling from chapter to chapter, or one page at a time. */
export type ReaderMode = "scroll" | "paged";

/** How paged mode turns from one page to the next. */
export type PageAnimation = "slide" | "fade";

/** Which font family overrides the book's body text. */
export type ReaderFont = "book" | "serif" | "sans-serif";

export interface ReaderSettings {
  fontSize: number;
  lineHeight: number;
  /** Left and right room beside the text, in points. */
  pageMargin: number;
  /** Room below each paragraph, in lines. */
  paragraphSpacing: number;
  theme: ReaderTheme;
  mode: ReaderMode;
  /** The stacked slide or the cross-fade used while turning pages. */
  pageAnimation: PageAnimation;
  /** User font override; absent means the book's own font stack. */
  fontFamily?: ReaderFont;
}

export const DEFAULT_SETTINGS: ReaderSettings = {
  fontSize: 17,
  lineHeight: 1.75,
  pageMargin: 22,
  paragraphSpacing: 0,
  theme: "light",
  mode: "scroll",
  pageAnimation: "slide",
  fontFamily: "book",
};
