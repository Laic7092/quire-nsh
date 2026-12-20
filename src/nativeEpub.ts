// Native streaming EPUB import: metadata first, chapters/CSS/fonts written one
// at a time, image dimensions measured from their ZIP streams, and image bytes
// extracted lazily when a chapter first needs them.

import { QuireEpub } from "quire-epub";
import { attr, htmlToText, resolvePath } from "./text";
import { stripChapterHead } from "./chapterPipeline";
import { imageKey } from "./imageSize";
import {
  chapterStyleSources,
  coverItem,
  cssImports,
  firstHeading,
  fontKey,
  fontMimeOf,
  mediaMatchesDefault,
  mimeOf,
  parseFontFaces,
  readCss,
  readEpubPackage,
  stripFragment,
  type EpubArchive,
  type TocPair,
} from "./epub";
import type { BookFormat, TocEntry } from "./types";

export interface NativeEpubImage {
  key: string;
  mime: string;
  width?: number;
  height?: number;
  /** Entry path inside the original EPUB, for lazy extraction. */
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
      // keep as is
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

async function collectCss(
  css: string,
  base: string,
  archive: NativeArchive,
  handle: number,
  bookDir: string,
  sheets: string[],
  seen: Set<string>,
  depth: number,
  cssCache: Map<string, string | null>,
  fonts: NativeEpubFont[],
  fontKeys: Set<string>,
): Promise<void> {
  if (depth > 8) return;
  for (const href of cssImports(css)) {
    const path = resolvePath(base, href);
    if (seen.has(path)) continue;
    seen.add(path);
    const imported = await readCss(path, archive, cssCache);
    if (imported !== null) {
      await collectCss(
        imported,
        path,
        archive,
        handle,
        bookDir,
        sheets,
        seen,
        depth + 1,
        cssCache,
        fonts,
        fontKeys,
      );
    }
  }
  for (const face of parseFontFaces(css)) {
    for (const source of face.srcs) {
      const path = resolvePath(base, source.url);
      if (fontKeys.has(path)) break;
      const mime = fontMimeOf(path, source.format);
      if (!mime) continue;
      const entry = archive.findName(path);
      if (!entry) continue;
      const key = fontKey(path);
      try {
        QuireEpub.extractEntry(handle, entry, `${bookDir}/font/${key}`);
      } catch {
        continue;
      }
      fontKeys.add(path);
      fonts.push({
        key,
        mime,
        family: face.family,
        weight: face.weight,
        style: face.style,
      });
      break;
    }
  }
  sheets.push(css);
}

/** Imports an EPUB at `sourcePath` into `bookDir` without loading all assets. */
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
    const titlesByPath = new Map<string, string>();
    for (const pair of rawToc) {
      const key = stripFragment(pair.href);
      if (!titlesByPath.has(key)) titlesByPath.set(key, pair.title);
    }

    const chapters: NativeEpubResult["chapters"] = [];
    const indexByPath = new Map<string, number>();
    const imagePaths = new Map<string, string>();
    const imageByKey = new Map<string, NativeEpubImage>();
    const fonts: NativeEpubFont[] = [];
    const fontKeys = new Set<string>();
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
          const image: NativeEpubImage = { key, mime, path: entry, ...dims };
          imageByKey.set(key, image);
          imagePaths.set(selectedCover.path, key);
          cover = { key, mime };
        } catch {
          // Missing cover bytes should not prevent importing the book.
        }
      }
    }

    const cssCache = new Map<string, string | null>();
    for (const item of spine) {
      const raw = await archive.readText(item.path);
      if (raw === null) continue;
      const sheets: string[] = [];
      const seen = new Set<string>();
      for (const source of chapterStyleSources(raw)) {
        if (source.kind === "inline") {
          if (!source.text) continue;
          await collectCss(
            source.text,
            item.path,
            archive,
            handle,
            bookDir,
            sheets,
            seen,
            0,
            cssCache,
            fonts,
            fontKeys,
          );
        } else {
          if (!source.href) continue;
          const path = resolvePath(item.path, source.href);
          if (seen.has(path)) continue;
          seen.add(path);
          const css = await readCss(path, archive, cssCache);
          if (css !== null) {
            await collectCss(
              css,
              path,
              archive,
              handle,
              bookDir,
              sheets,
              seen,
              0,
              cssCache,
              fonts,
              fontKeys,
            );
          }
        }
      }
      const cleaned = stripChapterHead(raw);
      const plain = htmlToText(cleaned).replace(/\s+/g, "");
      const hasImage = /<img\b/i.test(cleaned);
      if (plain.length === 0 && !hasImage) continue;

      for (const match of raw.matchAll(/<img\b[^>]*>/gi)) {
        const src = attr(match[0], "src");
        if (!src || src.startsWith("data:")) continue;
        const resolved = resolvePath(item.path, src);
        if (imagePaths.has(resolved)) continue;
        const mime = mimeOf(resolved);
        const entry = mime ? archive.findName(resolved) : null;
        if (!mime || !entry) {
          imagePaths.set(resolved, "");
          continue;
        }
        const key = imageKey(resolved);
        imagePaths.set(resolved, key);
        if (!imageByKey.has(key)) {
          const dims = imageDimsOf(QuireEpub.imageSize(handle, entry, mime));
          imageByKey.set(key, { key, mime, path: entry, ...dims });
        }
      }

      const index = chapters.length;
      const chapterTitle =
        titlesByPath.get(item.path) ||
        firstHeading(cleaned) ||
        `第 ${index + 1} 章`;
      QuireEpub.writeText(`${bookDir}/${index}.html`, raw);
      if (sheets.length > 0) {
        QuireEpub.writeText(`${bookDir}/${index}.css`, sheets.join("\n"));
      }
      indexByPath.set(item.path, index);
      chapters.push({ title: chapterTitle, src: item.path });
    }
    if (chapters.length === 0) throw new Error("EPUB 里没有可读的章节");

    const toc: TocEntry[] = [];
    for (const pair of rawToc) {
      const index = indexByPath.get(stripFragment(pair.href));
      if (index === undefined) continue;
      const hash = pair.href.indexOf("#");
      const anchor = hash >= 0 ? decodeURIComponent(pair.href.slice(hash + 1)) : "";
      const last = toc[toc.length - 1];
      if (last && last.chapter === index && !anchor) continue;
      toc.push({ title: pair.title, chapter: index, ...(anchor ? { anchor } : {}) });
    }
    if (toc.length === 0) {
      chapters.forEach((chapter, index) => toc.push({ title: chapter.title, chapter: index }));
    }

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

/** Extracts only the requested image entries from the stored source EPUB. */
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
