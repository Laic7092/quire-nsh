import { Storage } from "nsh";
import { QuireContent } from "quire-content";

export interface BookStorage {
  dir: string | null;
  readMeta(): Promise<string | null>;
  writeMeta(json: string): Promise<void>;
  removeContent(): Promise<void>;
}

function contentAvailable(): boolean {
  try {
    return QuireContent.available();
  } catch {
    return false;
  }
}

const ROOT_KEY = "quire.content.root";
let rootOverride: string | null = null;

export function setStorageRootOverride(root: string | null): void {
  rootOverride = root;
}

export async function initContentRoot(): Promise<void> {
  if (process.dataDir || rootOverride) return;
  try {
    const value = await Storage.getItem(ROOT_KEY);
    if (value) rootOverride = value;
  } catch {
  }
}

export function storageRoot(): string | null {
  if (process.dataDir) return process.dataDir;
  if (!contentAvailable()) return null;
  return rootOverride ?? ".quire-data";
}

export function bookDir(id: string): string | null {
  const root = storageRoot();
  return root ? `${root}/books/${id}` : null;
}

export function coverCacheBase(id: string): string | null {
  const root = storageRoot();
  return root ? `${root}/covers/${id}` : null;
}

export function coverThumbExtension(mime: string): string {
  const value = mime.toLowerCase();
  if (value === "image/png") return "png";
  if (value === "image/svg+xml") return "svg";
  if (value === "image/gif") return "gif";
  if (value === "image/webp") return "webp";
  if (value === "image/bmp") return "bmp";
  if (value === "image/avif") return "avif";
  return "jpg";
}

export function coverThumbPath(id: string, mime: string): string | null {
  const base = coverCacheBase(id);
  return base ? `${base}.${coverThumbExtension(mime)}` : null;
}

export function sourcePath(id: string, format: string): string | null {
  const dir = bookDir(id);
  if (!dir) return null;
  return `${dir}/${format === "epub" ? "source.epub" : "source.txt"}`;
}

export function bookStorage(id: string): BookStorage {
  const dir = bookDir(id);
  return {
    dir,
    async readMeta() {
      if (!dir) return null;
      try {
        return QuireContent.readTextFile(`${dir}/meta.json`);
      } catch {
        return null;
      }
    },
    async writeMeta(json) {
      if (!dir) return;
      QuireContent.writeText(`${dir}/meta.json`, json);
    },
    async removeContent() {
      if (dir) {
        QuireContent.clearBookCache(dir);
        QuireContent.removeDir(dir);
      }
    },
  };
}

export function readCoverThumb(id: string, mime: string): Uint8Array | null {
  const path = coverThumbPath(id, mime);
  if (!path) return null;
  try {
    return QuireContent.readBytesFile(path);
  } catch {
    return null;
  }
}

export function writeCoverThumb(id: string, mime: string, bytes: Uint8Array): void {
  const path = coverThumbPath(id, mime);
  if (!path) return;
  QuireContent.writeBytes(path, bytes);
}

export function removeCoverThumb(id: string, mime?: string): void {
  const mimes = mime
    ? [mime]
    : [
        "image/png",
        "image/jpeg",
        "image/svg+xml",
        "image/gif",
        "image/webp",
        "image/bmp",
        "image/avif",
      ];
  for (const value of mimes) {
    const path = coverThumbPath(id, value);
    if (path) QuireContent.removeFile(path);
  }
}
