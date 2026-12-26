export interface SourceVariableDescription {
  name: string;
  label?: string;
  description?: string;
  required?: boolean;
  secret?: boolean;
  defaultValue?: string | null;
}

export interface SourceEntryMeta {
  kind: "native";
  name: string;
  url: string;
  group: string;
  sourceType: number;
  loginUrl?: string | null;
  exploreUrl?: unknown;
  comment?: string | null;
  variableComment?: string | null;
  variable?: string;
  variables?: SourceVariableDescription[];
  functions?: string[];
}

export interface SourceEntry {
  id: string;
  name: string;
  url: string;
  group: string;
  enabled: boolean;
  json: string;
  addedAt: number;
  updatedAt?: number;
  meta?: SourceEntryMeta;
}

export type BookSourceEntry = SourceEntry;
export type RssSourceEntry = SourceEntry;

export interface ExploreCategory {
  title: string;
  url: string;
}

export interface RssArticle {
  origin?: string;
  sort?: string;
  title: string;
  order?: number;
  link: string;
  pubDate?: string | null;
  description?: string | null;
  content?: string | null;
  image?: string | null;
  fallback?: boolean;
}

export interface RssPage {
  articles: RssArticle[];
  nextUrl: string;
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
  sourceType?: number;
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
  sourceType?: number;
  downloadUrls?: string | null;
  [key: string]: unknown;
}

export interface MediaResource {
  url: string;
  kind?: string;
  title?: string | null;
  mimeType?: string | null;
  headers?: Record<string, string>;
  referer?: string | null;
}

export interface MediaContent {
  text?: string;
  subContent?: string | null;
  title?: string | null;
  nextUrl?: string;
  truncated?: boolean;
  warnings?: string[];
  media?: MediaResource[];
  imageStyle?: string | null;
  imageDecodeJs?: string | null;
  payAction?: string | null;
}

export interface EngineChapter {
  title: string;
  url: string;
  index?: number;
  isVip?: boolean;
  isPay?: boolean;
}

export interface SourceDownloadOption {
  name: string;
  url: string;
}

export interface SourceDownloadResult {
  path: string;
  size: number;
  contentType?: string | null;
  charset: string;
  url: string;
}

export interface SourceCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
}

export interface SourceBrowserRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | null;
  title?: string | null;
  html?: string | null;
  preloadJs?: string | null;
  webJs?: string | null;
  delayMs?: number;
  awaitResult?: boolean;
  reason?: string;
  bookSourceUrl?: string | null;
}

export interface SourceBrowserTaskRequest extends SourceBrowserRequest {
  sourceJson: string;
  sourceName: string;
}

export interface WebViewCapture {
  url: string;
  title: string;
  html: string;
  cookie: string;
}

export interface SourceDetail {
  book: EngineBook;
  chapters: EngineChapter[];
  sourceType: number;
  downloads: SourceDownloadOption[];
}
