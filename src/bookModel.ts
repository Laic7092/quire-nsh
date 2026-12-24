import type {
  BookCover,
  BookFont,
  BookFormat,
  BookImageInfo,
  BookMeta,
  BookText,
  OnlineBookRef,
  ReadingProgress,
  TocEntry,
} from "./types";

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export interface StoredImage {
  key: string;
  mime: string;
  width?: number;
  height?: number;
  path?: string;
}

export interface StoredFont {
  key: string;
  mime: string;
  family: string;
  weight: string;
  style: string;
}

export interface StoredMeta {
  title: string;
  author: string;
  format: BookFormat;
  toc: TocEntry[];
  chapters: { title: string; src?: string; start?: number; end?: number }[];
  images?: StoredImage[];
  fonts?: StoredFont[];
  cover?: StoredImage;
  encoding?: string;
  sourceHash?: string;
  contentHash?: string;
  online?: OnlineBookRef;
}

export interface BookMetaSource {
  title: string;
  author: string;
  format: BookFormat;
  toc: TocEntry[];
  chapters: readonly { title: string; src?: string; start?: number; end?: number }[];
  images: readonly StoredImage[];
  fonts?: readonly StoredFont[];
  cover?: BookCover;
  encoding?: string;
  sourceHash?: string;
  contentHash?: string;
  online?: OnlineBookRef;
}

function imageRecord(image: StoredImage): StoredImage {
  return {
    key: image.key,
    mime: image.mime,
    ...(image.width ? { width: image.width } : {}),
    ...(image.height ? { height: image.height } : {}),
    ...(image.path ? { path: image.path } : {}),
  };
}

export function storedMetaOf(source: BookMetaSource): StoredMeta {
  const images = source.images.filter((image) => !!image?.key).map(imageRecord);
  const fonts = (source.fonts ?? [])
    .filter((font) => !!font?.key && !!font.family)
    .map((font) => ({
      key: font.key,
      mime: font.mime,
      family: font.family,
      weight: font.weight,
      style: font.style,
    }));
  return {
    title: source.title,
    author: source.author,
    format: source.format,
    toc: source.toc,
    chapters: source.chapters.map((chapter) => ({
      title: chapter.title,
      ...(chapter.src ? { src: chapter.src } : {}),
      ...(chapter.start !== undefined ? { start: chapter.start } : {}),
      ...(chapter.end !== undefined ? { end: chapter.end } : {}),
    })),
    ...(images.length > 0 ? { images } : {}),
    ...(fonts.length > 0 ? { fonts } : {}),
    ...(source.cover ? { cover: { key: source.cover.key, mime: source.cover.mime } } : {}),
    ...(source.encoding ? { encoding: source.encoding } : {}),
    ...(source.sourceHash ? { sourceHash: source.sourceHash } : {}),
    ...(source.contentHash ? { contentHash: source.contentHash } : {}),
    ...(source.online ? { online: source.online } : {}),
  };
}

export function encodeStoredMeta(source: BookMetaSource): string {
  return JSON.stringify(storedMetaOf(source));
}

export function storedMetaOfBook(book: BookText): StoredMeta {
  return storedMetaOf({
    title: book.title,
    author: book.author,
    format: book.format,
    toc: book.toc,
    chapters: book.chapters,
    images: Object.entries(book.images).map(([key, info]) => ({
      key,
      mime: info.mime,
      ...(info.width ? { width: info.width } : {}),
      ...(info.height ? { height: info.height } : {}),
      ...(info.path ? { path: info.path } : {}),
    })),
    ...(book.fonts ? { fonts: book.fonts } : {}),
    ...(book.cover ? { cover: book.cover } : {}),
    ...(book.encoding ? { encoding: book.encoding } : {}),
    ...(book.sourceHash ? { sourceHash: book.sourceHash } : {}),
    ...(book.contentHash ? { contentHash: book.contentHash } : {}),
    ...(book.online ? { online: book.online } : {}),
  });
}

function parseImage(value: unknown): StoredImage | null {
  if (!value || typeof value !== "object") return null;
  const image = value as Partial<StoredImage>;
  if (typeof image.key !== "string" || image.key.length === 0) return null;
  return {
    key: image.key,
    mime: typeof image.mime === "string" && image.mime ? image.mime : "image/jpeg",
    ...(typeof image.width === "number" && image.width > 0 ? { width: image.width } : {}),
    ...(typeof image.height === "number" && image.height > 0 ? { height: image.height } : {}),
    ...(typeof image.path === "string" && image.path ? { path: image.path } : {}),
  };
}

function parseFont(value: unknown): BookFont | null {
  if (!value || typeof value !== "object") return null;
  const font = value as Partial<StoredFont>;
  if (typeof font.key !== "string" || typeof font.family !== "string") return null;
  return {
    key: font.key,
    mime: typeof font.mime === "string" && font.mime ? font.mime : "font/ttf",
    family: font.family,
    weight: typeof font.weight === "string" ? font.weight : "normal",
    style: typeof font.style === "string" ? font.style : "normal",
    data: new Uint8Array(0),
  };
}

export function parseOnlineRef(value: unknown): OnlineBookRef | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<OnlineBookRef>;
  if (typeof row.sourceId !== "string" || typeof row.bookUrl !== "string") return null;
  const chapters = Array.isArray(row.chapters)
    ? row.chapters
        .filter(
          (chapter): chapter is { title: string; url: string } =>
            !!chapter && typeof chapter.title === "string" && typeof chapter.url === "string",
        )
        .map((chapter) => ({ title: chapter.title, url: chapter.url }))
    : [];
  return {
    sourceId: row.sourceId,
    bookUrl: row.bookUrl,
    ...(typeof row.tocUrl === "string" && row.tocUrl ? { tocUrl: row.tocUrl } : {}),
    ...(typeof row.coverUrl === "string" && row.coverUrl ? { coverUrl: row.coverUrl } : {}),
    ...(typeof row.intro === "string" && row.intro ? { intro: row.intro } : {}),
    ...(chapters.length > 0 ? { chapters } : {}),
  };
}

function parseCover(value: unknown): BookCover | null {
  const image = parseImage(value);
  return image ? { key: image.key, mime: image.mime } : null;
}

export function parseStoredMeta(raw: string): BookText | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredMeta>;
    if (!parsed || !Array.isArray(parsed.chapters) || parsed.chapters.length === 0) return null;
    const images: Record<string, BookImageInfo> = {};
    for (const rawImage of parsed.images ?? []) {
      const image = parseImage(rawImage);
      if (!image) continue;
      images[image.key] = {
        mime: image.mime,
        ...(image.width ? { width: image.width } : {}),
        ...(image.height ? { height: image.height } : {}),
        ...(image.path ? { path: image.path } : {}),
      };
    }
    const fonts = (parsed.fonts ?? [])
      .map(parseFont)
      .filter((font): font is BookFont => font !== null);
    const cover = parseCover(parsed.cover);
    const online = parseOnlineRef(parsed.online) ?? undefined;
    return {
      title: String(parsed.title ?? ""),
      author: String(parsed.author ?? ""),
      format: parsed.format === "epub" ? "epub" : "txt",
      chapters: parsed.chapters.map((chapter) => ({
        title: String(chapter?.title ?? ""),
        ...(chapter?.src ? { src: String(chapter.src) } : {}),
        ...(typeof chapter?.start === "number" && Number.isFinite(chapter.start)
          ? { start: chapter.start }
          : {}),
        ...(typeof chapter?.end === "number" && Number.isFinite(chapter.end)
          ? { end: chapter.end }
          : {}),
      })),
      toc: Array.isArray(parsed.toc) ? parsed.toc : [],
      images,
      ...(fonts.length > 0 ? { fonts } : {}),
      ...(cover ? { cover } : {}),
      ...(typeof parsed.encoding === "string" && parsed.encoding
        ? { encoding: parsed.encoding }
        : {}),
      ...(typeof parsed.sourceHash === "string" && parsed.sourceHash
        ? { sourceHash: parsed.sourceHash }
        : {}),
      ...(typeof parsed.contentHash === "string" && parsed.contentHash
        ? { contentHash: parsed.contentHash }
        : {}),
      ...(online ? { online } : {}),
    };
  } catch {
    return null;
  }
}

export function parseBookMeta(value: unknown): BookMeta | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<BookMeta>;
  if (typeof row.id !== "string" || typeof row.title !== "string") return null;
  const format: BookFormat = row.format === "epub" ? "epub" : "txt";
  const cover =
    row.cover && typeof row.cover.key === "string" && typeof row.cover.mime === "string"
      ? { key: row.cover.key, mime: row.cover.mime }
      : undefined;
  const hash = typeof row.hash === "string" && row.hash ? row.hash : undefined;
  const contentHash =
    typeof row.contentHash === "string" && row.contentHash ? row.contentHash : undefined;
  const sourceHash =
    typeof row.sourceHash === "string" && row.sourceHash ? row.sourceHash : undefined;
  const cloud = row.cloud === true || (row.cloud === undefined && !!hash);
  return {
    id: row.id,
    title: row.title,
    author: typeof row.author === "string" ? row.author : "",
    format,
    chapters: numberOr(row.chapters, 0),
    addedAt: numberOr(row.addedAt, 0),
    openedAt: numberOr(row.openedAt, 0),
    percent: Math.min(100, Math.max(0, numberOr(row.percent, 0))),
    ...(cover ? { cover } : {}),
    ...(hash ? { hash } : {}),
    ...(contentHash ? { contentHash } : {}),
    ...(sourceHash ? { sourceHash } : {}),
    ...(typeof row.bytes === "number" && Number.isFinite(row.bytes) ? { bytes: row.bytes } : {}),
    ...(row.local === false ? { local: false } : {}),
    ...(parseOnlineRef(row.online) ? { online: parseOnlineRef(row.online)! } : {}),
    cloud,
  };
}

export function parseReadingProgress(value: unknown): ReadingProgress | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<ReadingProgress>;
  if (typeof row.chapter !== "number") return null;
  return {
    chapter: Math.max(0, Math.floor(row.chapter)),
    fraction: Math.min(1, Math.max(0, numberOr(row.fraction, 0))),
    percent: Math.min(100, Math.max(0, numberOr(row.percent, 0))),
    updatedAt: numberOr(row.updatedAt, 0),
  };
}
