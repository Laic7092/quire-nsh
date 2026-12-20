// Turning the three import sources (picker, system open, drag and drop) into
// the same list of file entries and failure messages.

import { Picker } from "nsh";
import { messageOf } from "./theme";

export interface ImportEntry {
  name: string;
  bytes?: Uint8Array;
  path?: string;
  file?: File;
}

export interface ImportBatch {
  entries: ImportEntry[];
  failures: string[];
}

export interface DroppedItem {
  name: string;
  file?: File;
  uri?: string;
}

/** A dropped local file comes as a `file:` URL. */
export function pathOfFileUri(uri: string): string | null {
  if (!uri.startsWith("file:")) return null;
  try {
    let path = decodeURIComponent(new URL(uri).pathname);
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    return path;
  } catch {
    return null;
  }
}

export async function pickImportBatch(): Promise<ImportBatch> {
  let picked;
  try {
    picked = await Picker.pickFiles({
      multiple: true,
      filters: [{ name: "电子书", extensions: ["epub", "txt"] }],
      maxSize: 512 * 1024 * 1024,
    });
  } catch (error) {
    return { entries: [], failures: [messageOf(error)] };
  }
  const entries: ImportEntry[] = [];
  const failures: string[] = [];
  for (const file of picked) {
    if (file.status !== "read" || !file.file) {
      failures.push(`${file.name}：文件太大，读不进来`);
      continue;
    }
    entries.push({ name: file.name, file: file.file });
  }
  return { entries, failures };
}

/** Files the system opened with the app (Files, Safari, AirDrop, a desktop double click). */
export async function readOpenedPaths(paths: string[]): Promise<ImportBatch> {
  const entries: ImportEntry[] = [];
  const failures: string[] = [];
  for (const path of paths) {
    const name = path.split("/").pop() || path;
    entries.push({ name, path });
  }
  return { entries, failures };
}

/** Files dragged onto the shelf (an iPad drag from Files, a desktop drop). */
export async function readDroppedItems(items: DroppedItem[]): Promise<ImportBatch> {
  const entries: ImportEntry[] = [];
  const failures: string[] = [];
  for (const item of items) {
    try {
      const path = item.uri ? pathOfFileUri(item.uri) : null;
      if (path) {
        entries.push({ name: item.name, path });
      } else if (item.file) {
        entries.push({ name: item.name, file: item.file });
      } else if (item.uri) {
        throw new Error("只支持本地文件");
      }
    } catch (error) {
      failures.push(`${item.name}：${messageOf(error)}`);
    }
  }
  return { entries, failures };
}
