// Shared shapes of book sources and online books.

export interface BookSourceEntry {
  id: string;
  name: string;
  url: string;
  group: string;
  enabled: boolean;
  json: string;
  addedAt: number;
}

export interface SourceBook {
  name: string;
  author: string;
  bookUrl: string;
  origin?: string;
  coverUrl?: string | null;
  intro?: string | null;
  kind?: string | null;
  lastChapter?: string | null;
  wordCount?: string | null;
}

export interface SourceSearchHit extends SourceBook {
  sourceId: string;
  sourceName: string;
}

export interface EngineBook {
  name: string;
  author: string;
  bookUrl: string;
  tocUrl?: string;
  coverUrl?: string | null;
  intro?: string | null;
  kind?: string | null;
  origin?: string;
  [key: string]: unknown;
}

export interface EngineChapter {
  title: string;
  url: string;
  index?: number;
  isVip?: boolean;
  isPay?: boolean;
}

export interface SourceDetail {
  book: EngineBook;
  chapters: EngineChapter[];
}

export interface ImportedSources {
  objects: { bookSourceName?: unknown; bookSourceUrl?: unknown; bookSourceGroup?: unknown }[];
  unknown: number;
}
