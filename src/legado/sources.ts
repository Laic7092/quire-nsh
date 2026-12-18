// Book source list: persistence, import, enable/delete and the WebView URL.

import { Storage } from "nsh";
import { fromBase64 } from "../text";
import { engineAvailable, importSourceText } from "./engine";
import type { BookSourceEntry } from "./types";

const SOURCES_KEY = "quire.sources";

export async function loadSources(): Promise<BookSourceEntry[]> {
  const raw = await Storage.getItem(SOURCES_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is BookSourceEntry =>
        !!item &&
        typeof (item as BookSourceEntry).id === "string" &&
        typeof (item as BookSourceEntry).json === "string",
    );
  } catch {
    return [];
  }
}

export async function saveSources(list: BookSourceEntry[]): Promise<void> {
  await Storage.setItem(SOURCES_KEY, JSON.stringify(list));
}

function decodePayload(raw: string): string {
  let text = raw.trim();
  const match = text.match(/[?&]src=([^&#]+)/);
  if (match) {
    try {
      text = decodeURIComponent(match[1]);
    } catch {
      // keep original
    }
  }
  if (text.startsWith("{") || text.startsWith("[")) return text;
  try {
    const bytes = fromBase64(text.replace(/\s+/g, ""));
    const decoded = new TextDecoder("utf-8").decode(bytes).trim();
    if (decoded.startsWith("{") || decoded.startsWith("[")) return decoded;
  } catch {
    // not base64
  }
  return raw;
}

function sourceObjects(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is Record<string, unknown> => !!item && typeof item === "object",
    );
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.bookSourceUrl === "string") return [record];
    for (const key of ["bookSources", "sources", "bookSource"]) {
      const nested = sourceObjects(record[key]);
      if (nested.length > 0) return nested;
    }
  }
  return [];
}

async function parseImport(raw: string): Promise<{ objects: Record<string, unknown>[]; unknown: number }> {
  if (engineAvailable()) {
    const result = await importSourceText(raw);
    return { objects: result.bookSources, unknown: result.unknown };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodePayload(raw));
  } catch {
    throw new Error("书源格式不对：需要 JSON 或分享文本");
  }
  const objects = sourceObjects(parsed);
  return { objects, unknown: objects.length === 0 ? 1 : 0 };
}

export async function importBookSources(
  text: string,
): Promise<{ added: number; skipped: number; unknown: number }> {
  const { objects, unknown } = await parseImport(text);
  const existing = await loadSources();
  const ids = new Set(existing.map((source) => source.id));
  const entries: BookSourceEntry[] = [];
  let skipped = 0;
  for (const source of objects) {
    const url = String(source.bookSourceUrl ?? "").trim();
    if (!url) continue;
    if (ids.has(url)) {
      skipped += 1;
      continue;
    }
    ids.add(url);
    entries.push({
      id: url,
      name: String(source.bookSourceName ?? "").trim() || url,
      url,
      group: String(source.bookSourceGroup ?? "").trim(),
      enabled: true,
      json: JSON.stringify(source),
      addedAt: Date.now(),
    });
  }
  if (entries.length > 0) await saveSources([...existing, ...entries]);
  return { added: entries.length, skipped, unknown };
}

export async function removeSource(id: string): Promise<BookSourceEntry[]> {
  const next = (await loadSources()).filter((source) => source.id !== id);
  await saveSources(next);
  return next;
}

export async function setSourceEnabled(id: string, enabled: boolean): Promise<BookSourceEntry[]> {
  const next = (await loadSources()).map((source) =>
    source.id === id ? { ...source, enabled } : source,
  );
  await saveSources(next);
  return next;
}

/** The source's own search page, with the query filled into its searchUrl. */
export function searchUrlFor(source: BookSourceEntry, query: string): string {
  let template = "";
  try {
    const parsed = JSON.parse(source.json) as { searchUrl?: unknown };
    if (typeof parsed.searchUrl === "string") template = parsed.searchUrl.trim();
  } catch {
    // fall back to the source's home URL
  }
  const key = encodeURIComponent(query.trim());
  if (!template) return source.url;
  const filled = template
    .replace(/\{\{\s*key\s*\}\}/g, key)
    .replace(/\{\{\s*page\s*\}\}/g, "1")
    .replace(/\{key\}/g, key)
    .replace(/\{page\}/g, "1");
  if (/^https?:\/\//i.test(filled)) return filled;
  if (filled.startsWith("/")) {
    try {
      const base = new URL(source.url);
      const [path, search] = filled.split("?", 2);
      return `${base.origin}${path}${search ? `?${search}` : ""}`;
    } catch {
      return filled;
    }
  }
  return /^[a-z][a-z0-9+.-]*:/i.test(filled) ? filled : source.url;
}
