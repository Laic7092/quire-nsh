import { Storage } from "nsh";
import { mkdir, readFile, readdir, rmdir, unlink, writeFile } from "fs/promises";
import { fromBase64, toBase64 } from "./text";
import type { BookText } from "./types";

export type AssetKind = "img" | "font";

export interface BookStorage {
  dir: string | null;
  readMeta(): Promise<string | null>;
  writeMeta(json: string): Promise<void>;
  readChapter(index: number): Promise<string | null>;
  writeChapter(index: number, html: string): Promise<void>;
  readCss(index: number): Promise<string | null>;
  writeCss(index: number, css: string): Promise<void>;
  readBytes(kind: AssetKind, key: string, mime: string): Promise<Uint8Array | null>;
  writeBytes(kind: AssetKind, key: string, bytes: Uint8Array, mime: string): Promise<void>;
  readSearch(index: number): Promise<string | null>;
  writeSearch(index: number, json: string): Promise<void>;
  removeContent(book: BookText | undefined): Promise<void>;
}

function bookDir(id: string): string | null {
  const root = process.dataDir;
  return root ? `${root}/books/${id}` : null;
}

function contentKey(id: string, part: string): string {
  return `quire.book.${id}.${part}`;
}

export function bytesFromDataUrl(stored: string | null): Uint8Array | null {
  if (!stored || !stored.startsWith("data:")) return null;
  const comma = stored.indexOf(",");
  if (comma < 0) return null;
  try {
    return fromBase64(stored.slice(comma + 1));
  } catch {
    return null;
  }
}

export function dataUrlOf(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${toBase64(bytes)}`;
}

async function tryReadText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function removeDir(path: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(path);
  } catch {
    return;
  }
  for (const name of names) {
    const full = `${path}/${name}`;
    try {
      await readdir(full);
      await removeDir(full);
    } catch {
      await unlink(full).catch(() => {});
    }
  }
  await rmdir(path).catch(() => {});
}

export function bookStorage(id: string): BookStorage {
  const dir = bookDir(id);
  const textPath = (name: string): string => `${dir}/${name}`;

  async function writeText(name: string, text: string): Promise<void> {
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await writeFile(textPath(name), text);
  }

  async function writeAsset(
    kind: AssetKind,
    key: string,
    bytes: Uint8Array,
    mime: string,
  ): Promise<void> {
    if (dir) {
      await mkdir(`${dir}/${kind}`, { recursive: true });
      await writeFile(`${dir}/${kind}/${key}`, bytes);
      return;
    }
    await Storage.setItem(contentKey(id, `${kind}.${key}`), dataUrlOf(mime, bytes));
  }

  return {
    dir,
    async readMeta() {
      const fromDir = dir ? await tryReadText(textPath("meta.json")) : null;
      if (fromDir !== null) return fromDir;
      return Storage.getItem(contentKey(id, "meta"));
    },
    async writeMeta(json) {
      if (dir) {
        await writeText("meta.json", json);
        return;
      }
      await Storage.setItem(contentKey(id, "meta"), json);
    },
    async readChapter(index) {
      const fromDir = dir ? await tryReadText(textPath(`${index}.html`)) : null;
      if (fromDir !== null) return fromDir;
      return Storage.getItem(contentKey(id, `ch.${index}`));
    },
    async writeChapter(index, html) {
      if (dir) {
        await writeText(`${index}.html`, html);
        return;
      }
      await Storage.setItem(contentKey(id, `ch.${index}`), html);
    },
    async readCss(index) {
      const fromDir = dir ? await tryReadText(textPath(`${index}.css`)) : null;
      if (fromDir !== null) return fromDir;
      return Storage.getItem(contentKey(id, `css.${index}`));
    },
    async writeCss(index, css) {
      if (dir) {
        await writeText(`${index}.css`, css);
        return;
      }
      await Storage.setItem(contentKey(id, `css.${index}`), css);
    },
    async readBytes(kind, key, _mime) {
      if (dir) {
        try {
          return await readFile(`${dir}/${kind}/${key}`);
        } catch {
          return null;
        }
      }
      return bytesFromDataUrl(await Storage.getItem(contentKey(id, `${kind}.${key}`)));
    },
    writeBytes: writeAsset,
    async readSearch(index) {
      if (!dir) return null;
      return tryReadText(textPath(`search/${index}.json`));
    },
    async writeSearch(index, json) {
      if (!dir) return;
      try {
        await mkdir(`${dir}/search`, { recursive: true });
        await writeFile(textPath(`search/${index}.json`), json);
      } catch {
      }
    },
    async removeContent(book) {
      if (dir) await removeDir(dir);
      for (let index = 0; index < (book?.chapters.length ?? 0); index += 1) {
        await Storage.removeItem(contentKey(id, `ch.${index}`));
        await Storage.removeItem(contentKey(id, `css.${index}`));
      }
      for (const key of Object.keys(book?.images ?? {})) {
        await Storage.removeItem(contentKey(id, `img.${key}`));
      }
      for (const font of book?.fonts ?? []) {
        await Storage.removeItem(contentKey(id, `font.${font.key}`));
      }
      await Storage.removeItem(contentKey(id, "meta"));
    },
  };
}
