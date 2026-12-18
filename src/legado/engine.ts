// Thin FFI adapter over the prebuilt legado-engine native module.
// Only JSON strings cross this boundary; no UI or storage here.

import { Legado } from "quire-legado";
import type { EngineBook, EngineChapter } from "./types";

let opened = false;

export function engineAvailable(): boolean {
  try {
    return Legado.available();
  } catch {
    return false;
  }
}

export async function openEngine(): Promise<void> {
  if (!engineAvailable()) throw new Error("当前平台暂不支持书源引擎");
  if (opened) return;
  try {
    Legado.open(process.dataDir ?? "");
  } catch {
    // An already-open engine is still usable.
  }
  opened = true;
}

export function cancelEngine(): void {
  try {
    Legado.cancel();
  } catch {
    // nothing to cancel
  }
}

export async function importSourceText(
  text: string,
): Promise<{ bookSources: Record<string, unknown>[]; unknown: number }> {
  await openEngine();
  const parsed = JSON.parse(await Legado.import(text)) as {
    bookSources?: Record<string, unknown>[];
    unknown?: number;
  };
  return { bookSources: parsed.bookSources ?? [], unknown: parsed.unknown ?? 0 };
}

export async function searchSource(
  sourceJson: string,
  key: string,
  page: number,
): Promise<Record<string, unknown>[]> {
  await openEngine();
  const parsed = JSON.parse(await Legado.search(sourceJson, key, page)) as unknown;
  return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
}

export async function fetchInfo(sourceJson: string, bookUrl: string): Promise<EngineBook> {
  await openEngine();
  return JSON.parse(await Legado.info(sourceJson, bookUrl)) as EngineBook;
}

export async function fetchToc(sourceJson: string, book: EngineBook): Promise<EngineChapter[]> {
  await openEngine();
  const parsed = JSON.parse(await Legado.toc(sourceJson, JSON.stringify(book))) as unknown;
  return Array.isArray(parsed) ? (parsed as EngineChapter[]) : [];
}

export async function fetchChapterText(
  sourceJson: string,
  book: EngineBook,
  chapter: EngineChapter,
): Promise<string> {
  await openEngine();
  return Legado.content(sourceJson, JSON.stringify(book), JSON.stringify(chapter));
}
