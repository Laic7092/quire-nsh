import { QuireEpub } from "quire-epub";
import { stripChapterHead } from "./chapterPipeline";
import { imageKey } from "./imageSize";
import {
  buildToc,
  chapterHasContent,
  chapterImageSources,
  chapterTitleOf,
  collectChapterSheets,
  coverItem,
  fontKey,
  mimeOf,
  readEpubPackage,
  tocTitlesByPath,
  type EpubArchive,
} from "./epub";
import type { BookFormat, TocEntry } from "./types";

export interface NativeEpubImage {
  key: string;
  mime: string;
  width?: number;
  height?: number;
  path: string;
}

export interface NativeEpubFont {
  key: string;
  mime: string;
  family: string;
  weight: string;
  style: string;
}

export interface NativeEpubResult {
  title: string;
  author: string;
  format: BookFormat;
  chapters: { title: string; src?: string }[];
  toc: TocEntry[];
  images: NativeEpubImage[];
  fonts: NativeEpubFont[];
  cover?: { key: string; mime: string };
  sourceHash: string;
}

export function nativeEpubAvailable(): boolean {
  try {
    return QuireEpub.available();
  } catch {
    return false;
  }
}

class NativeArchive implements EpubArchive {
  private readonly all: string[];
  private readonly exact = new Map<string, string>();
  private readonly lower = new Map<string, string>();

  constructor(
    private readonly handle: number,
    names: string[],
  ) {
    this.all = names;
    for (const raw of names) {
      const name = raw.replace(/^\.?\//, "");
      this.exact.set(name, raw);
      this.lower.set(name.toLowerCase(), raw);
    }
  }

  names(): string[] {
    return this.all;
  }

  findName(name: string): string | null {
    const clean = name.replace(/^\.?\//, "");
    const exact = this.exact.get(clean) ?? this.exact.get(name);
    if (exact) return exact;
    let decoded = clean;
    try {
      decoded = decodeURIComponent(clean);
    } catch {
    }
    const byDecoded = this.exact.get(decoded);
    if (byDecoded) return byDecoded;
    return this.lower.get(decoded.toLowerCase()) ?? null;
  }

  has(name: string): boolean {
    return this.findName(name) !== null;
  }

  async readText(name: string): Promise<string | null> {
    const entry = this.findName(name);
    if (!entry) return null;
    return QuireEpub.readText(this.handle, entry);
  }

  async read(_name: string): Promise<Uint8Array | null> {
    return null;
  }
}

function imageDimsOf(json: string): { width?: number; height?: number } {
  try {
    const parsed = JSON.parse(json) as { width?: number; height?: number } | null;
    if (!parsed) return {};
    return {
      ...(typeof parsed.width === "number" && parsed.width > 0 ? { width: parsed.width } : {}),
      ...(typeof parsed.height === "number" && parsed.height > 0 ? { height: parsed.height } : {}),
    };
  } catch {
    return {};
  }
}

export async function importEpubFiles(
  sourcePath: string,
  bookDir: string,
  fallbackTitle: string,
): Promise<NativeEpubResult> {
  if (!nativeEpubAvailable()) throw new Error("当前平台不支持流式 EPUB 导入");
  const sourceHash = QuireEpub.sha256File(sourcePath);
  QuireEpub.copyFile(sourcePath, `${bookDir}/source.epub`);
  const handle = QuireEpub.openArchive(`${bookDir}/source.epub`);
  try {
    const names = JSON.parse(QuireEpub.archiveNames(handle) || "[]") as string[];
    const archive = new NativeArchive(handle, names);
    const { opf, title, author, manifest, spine, rawToc } = await readEpubPackage(
      archive,
      fallbackTitle,
    );
    const titlesByPath = tocTitlesByPath(rawToc);

    const chapters: NativeEpubResult["chapters"] = [];
    const indexByPath = new Map<string, number>();
    const imagePaths = new Map<string, string>();
    const imageByKey = new Map<string, NativeEpubImage>();
    const fonts: NativeEpubFont[] = [];
    const fontPaths = new Set<string>();
    let cover: NativeEpubResult["cover"];

    const selectedCover = coverItem(opf, manifest);
    if (selectedCover) {
      const mime = mimeOf(selectedCover.path) ?? selectedCover.mediaType;
      const entry = archive.findName(selectedCover.path);
      if (entry && mime.startsWith("image/")) {
        const key = imageKey(selectedCover.path);
        try {
          QuireEpub.extractEntry(handle, entry, `${bookDir}/img/${key}`);
          const dims = imageDimsOf(QuireEpub.imageSize(handle, entry, mime));
          imageByKey.set(key, { key, mime, path: entry, ...dims });
          imagePaths.set(selectedCover.path, key);
          cover = { key, mime };
        } catch {
        }
      }
    }

    const cssCache = new Map<string, string | null>();
    for (const item of spine) {
      const raw = await archive.readText(item.path);
      if (raw === null) continue;
      const sheets = await collectChapterSheets(
        raw,
        item.path,
        archive,
        cssCache,
        fontPaths,
        (path, mime, face) => {
          const entry = archive.findName(path);
          if (!entry) return false;
          const key = fontKey(path);
          try {
            QuireEpub.extractEntry(handle, entry, `${bookDir}/font/${key}`);
          } catch {
            return false;
          }
          fonts.push({
            key,
            mime,
            family: face.family,
            weight: face.weight,
            style: face.style,
          });
          return true;
        },
      );
      const cleaned = stripChapterHead(raw);
      if (!chapterHasContent(cleaned)) continue;

      for (const source of chapterImageSources(raw, item.path)) {
        if (imagePaths.has(source.path)) continue;
        const entry = source.mime ? archive.findName(source.path) : null;
        if (!source.mime || !entry) {
          imagePaths.set(source.path, "");
          continue;
        }
        const key = imageKey(source.path);
        imagePaths.set(source.path, key);
        if (!imageByKey.has(key)) {
          const dims = imageDimsOf(QuireEpub.imageSize(handle, entry, source.mime));
          imageByKey.set(key, { key, mime: source.mime, path: entry, ...dims });
        }
      }

      const index = chapters.length;
      const chapterTitle = chapterTitleOf(titlesByPath, item.path, cleaned, index);
      QuireEpub.writeText(`${bookDir}/${index}.html`, raw);
      if (sheets.length > 0) {
        QuireEpub.writeText(`${bookDir}/${index}.css`, sheets.join("\n"));
      }
      indexByPath.set(item.path, index);
      chapters.push({ title: chapterTitle, src: item.path });
    }
    if (chapters.length === 0) throw new Error("EPUB 里没有可读的章节");

    const toc = buildToc(rawToc, indexByPath, chapters);

    return {
      title,
      author,
      format: "epub",
      chapters,
      toc,
      images: Array.from(imageByKey.values()),
      fonts,
      ...(cover ? { cover } : {}),
      sourceHash,
    };
  } finally {
    QuireEpub.closeArchive(handle);
  }
}

export async function extractEpubImages(
  sourcePath: string,
  imageDir: string,
  items: { key: string; path: string }[],
): Promise<void> {
  if (items.length === 0 || !nativeEpubAvailable()) return;
  const handle = QuireEpub.openArchive(sourcePath);
  try {
    for (const item of items) {
      QuireEpub.extractEntry(handle, item.path, `${imageDir}/${item.key}`);
    }
  } finally {
    QuireEpub.closeArchive(handle);
  }
}
