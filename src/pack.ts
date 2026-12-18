// One book's chapters, images and cover as a stable byte pack, used by cloud
// sync and by the content fingerprint that catches duplicate imports.

import { fromBase64, toBase64 } from "./text";
import type { BookContent, BookFormat, BookImage, BookText } from "./types";

interface PackedBook {
  version: number;
  title: string;
  author: string;
  format: BookFormat;
  toc: BookText["toc"];
  chapters: { title: string; src?: string; html: string }[];
  images: { key: string; mime: string; data: string }[];
  cover?: { key: string; mime: string };
}

/** One book as bytes ready to upload: chapters, images and cover together. */
export function packBook(content: BookContent): Uint8Array {
  const images = (content.images ?? []).map((image) => ({
    key: image.key,
    mime: image.mime,
    data: toBase64(image.data),
  }));
  // An old single-JSON book may carry its cover outside `images`; keep it in
  // the pack so the cover survives a round trip.
  if (content.cover && !images.some((image) => image.key === content.cover!.key)) {
    images.push({
      key: content.cover.key,
      mime: content.cover.mime,
      data: toBase64(content.cover.data),
    });
  }
  const packed: PackedBook = {
    version: 1,
    title: content.title,
    author: content.author,
    format: content.format,
    toc: content.toc,
    chapters: content.chapters.map((chapter) => ({
      title: chapter.title,
      ...(chapter.src ? { src: chapter.src } : {}),
      html: chapter.html,
    })),
    images,
    ...(content.cover ? { cover: { key: content.cover.key, mime: content.cover.mime } } : {}),
  };
  return new TextEncoder().encode(JSON.stringify(packed));
}

export function unpackBook(bytes: Uint8Array): BookContent | null {
  try {
    const packed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<PackedBook>;
    if (!packed || !Array.isArray(packed.chapters) || packed.chapters.length === 0) return null;
    const images: BookImage[] = (packed.images ?? []).map((image) => ({
      key: String(image.key),
      mime: String(image.mime ?? "image/jpeg"),
      data: fromBase64(String(image.data ?? "")),
    }));
    let cover: BookImage | undefined;
    if (packed.cover && typeof packed.cover.key === "string") {
      const found = images.find((image) => image.key === packed.cover!.key);
      const mime = typeof packed.cover.mime === "string" ? packed.cover.mime : found?.mime ?? "image/jpeg";
      if (found) cover = { key: found.key, mime, data: found.data };
    }
    return {
      title: String(packed.title ?? ""),
      author: String(packed.author ?? ""),
      format: packed.format === "epub" ? "epub" : "txt",
      chapters: packed.chapters.map((chapter) => ({
        title: String(chapter.title ?? ""),
        ...(chapter.src ? { src: String(chapter.src) } : {}),
        html: String(chapter.html ?? ""),
      })),
      toc: Array.isArray(packed.toc) ? packed.toc : [],
      images,
      ...(cover ? { cover } : {}),
    };
  } catch {
    return null;
  }
}
