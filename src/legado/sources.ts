// Book source list: persistence, import, enable/delete and the WebView URL.

import { Storage } from "nsh";
import { fromBase64 } from "../text";
import {
  engineAvailable,
  evalSource,
  importSourceText,
  setCookieHeader,
} from "./engine";
import type {
  BookSourceEntry,
  ExploreCategory,
  RssSourceEntry,
  SourceDownloadOption,
} from "./types";

const SOURCES_KEY = "quire.sources";
const RSS_SOURCES_KEY = "quire.rssSources";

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

export async function loadRssSources(): Promise<RssSourceEntry[]> {
  const raw = await Storage.getItem(RSS_SOURCES_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RssSourceEntry =>
        !!item &&
        typeof (item as RssSourceEntry).id === "string" &&
        typeof (item as RssSourceEntry).json === "string",
    );
  } catch {
    return [];
  }
}

export async function saveRssSources(list: RssSourceEntry[]): Promise<void> {
  await Storage.setItem(RSS_SOURCES_KEY, JSON.stringify(list));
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

function rssSourceObjects(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is Record<string, unknown> =>
        !!item &&
        typeof item === "object" &&
        typeof (item as Record<string, unknown>).sourceUrl === "string" &&
        typeof (item as Record<string, unknown>).bookSourceUrl !== "string",
    );
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.sourceUrl === "string") return [record];
    for (const key of ["rssSources", "sources"]) {
      const nested = rssSourceObjects(record[key]);
      if (nested.length > 0) return nested;
    }
  }
  return [];
}

async function parseImport(raw: string): Promise<{
  objects: Record<string, unknown>[];
  rssObjects: Record<string, unknown>[];
  unknown: number;
}> {
  if (engineAvailable()) {
    const result = await importSourceText(raw);
    return {
      objects: result.bookSources,
      rssObjects: result.rssSources,
      unknown: result.unknown,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodePayload(raw));
  } catch {
    throw new Error("书源格式不对：需要 JSON 或分享文本");
  }
  const objects = sourceObjects(parsed);
  const rssObjects = rssSourceObjects(parsed);
  return {
    objects,
    rssObjects,
    unknown: objects.length === 0 && rssObjects.length === 0 ? 1 : 0,
  };
}

export async function importBookSources(
  text: string,
): Promise<{
  added: number;
  skipped: number;
  rssAdded: number;
  rssSkipped: number;
  unknown: number;
}> {
  const { objects, rssObjects, unknown } = await parseImport(text);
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
    const name = String(source.bookSourceName ?? "").trim() || url;
    const entry: BookSourceEntry = {
      id: url,
      name,
      url,
      group: String(source.bookSourceGroup ?? "").trim(),
      enabled: true,
      json: JSON.stringify(source),
      addedAt: Date.now(),
    };
    entries.push(entry);
    void seedSourceVariable(entry);
  }
  if (entries.length > 0) await saveSources([...existing, ...entries]);

  const existingRss = await loadRssSources();
  const rssIds = new Set(existingRss.map((source) => source.id));
  const rssEntries: RssSourceEntry[] = [];
  let rssSkipped = 0;
  for (const source of rssObjects) {
    const url = String(source.sourceUrl ?? "").trim();
    if (!url) continue;
    if (rssIds.has(url)) {
      rssSkipped += 1;
      continue;
    }
    rssIds.add(url);
    rssEntries.push({
      id: url,
      name: String(source.sourceName ?? "").trim() || url,
      url,
      group: String(source.sourceGroup ?? "").trim(),
      enabled: true,
      json: JSON.stringify(source),
      addedAt: Date.now(),
    });
  }
  if (rssEntries.length > 0) await saveRssSources([...existingRss, ...rssEntries]);
  return {
    added: entries.length,
    skipped,
    rssAdded: rssEntries.length,
    rssSkipped,
    unknown,
  };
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

export async function removeRssSource(id: string): Promise<RssSourceEntry[]> {
  const next = (await loadRssSources()).filter((source) => source.id !== id);
  await saveRssSources(next);
  return next;
}

export async function setRssSourceEnabled(
  id: string,
  enabled: boolean,
): Promise<RssSourceEntry[]> {
  const next = (await loadRssSources()).map((source) =>
    source.id === id ? { ...source, enabled } : source,
  );
  await saveRssSources(next);
  return next;
}

function parseCategories(raw: unknown): ExploreCategory[] {
  let value = raw;
  if (typeof value === "string") {
    const text = value.trim().replace(/^\uFEFF/, "");
    if (!text) return [];
    if (text.startsWith("[") || text.startsWith("{")) {
      try {
        value = JSON.parse(text);
      } catch {
        try {
          // Legado sources often leave a trailing comma before `]`.
          value = JSON.parse(text.replace(/,\s*([\]}])/g, "$1"));
        } catch {
          value = text;
        }
      }
    } else {
      value = text;
    }
  }
  if (typeof value === "string") {
    // Legado text form: one line per category, `title::url` (URL options may follow).
    const entries: ExploreCategory[] = [];
    for (const rawLine of value.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("//")) continue;
      const sep = line.indexOf("::");
      if (sep > 0) {
        const title = line.slice(0, sep).trim();
        const url = line.slice(sep + 2).trim();
        if (url) entries.push({ title: title || url, url });
      } else if (/^https?:\/\//i.test(line) || line.startsWith("/")) {
        entries.push({ title: "全部", url: line });
      }
    }
    return entries;
  }
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === "string") {
        const url = entry.trim();
        return url ? { title: url, url } : null;
      }
      if (!entry || typeof entry !== "object") return null;
      const record = entry as Record<string, unknown>;
      const title = String(record.title ?? record.name ?? "").trim();
      const url = String(record.url ?? "").trim();
      if (!url) return null;
      return { title: title || url, url };
    })
    .filter((entry): entry is ExploreCategory => entry !== null);
}

export function sourceExploreCategories(source: BookSourceEntry): ExploreCategory[] {
  try {
    const parsed = JSON.parse(source.json) as Record<string, unknown>;
    return parseCategories(parsed.exploreUrl);
  } catch {
    return [];
  }
}

export function rssSortCategories(source: RssSourceEntry): ExploreCategory[] {
  try {
    const parsed = JSON.parse(source.json) as Record<string, unknown>;
    return parseCategories(parsed.sortUrl);
  } catch {
    return [];
  }
}

export function sourceVariableOf(source: BookSourceEntry): string {
  try {
    const parsed = JSON.parse(source.json) as Record<string, unknown>;
    const value = parsed.variable;
    if (typeof value === "string") return value;
    if (value && typeof value === "object") return JSON.stringify(value);
  } catch {
    // ignore malformed JSON
  }
  return "";
}

export interface SourceSessionSupport {
  variable: boolean;
  cookie: boolean;
}

/** Whether this source actually has a variable or cookie jar worth editing. */
export function sourceSessionSupport(source: BookSourceEntry): SourceSessionSupport {
  let parsed: Record<string, unknown> = {};
  try {
    const value = JSON.parse(source.json) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    // fall back to scanning the raw JSON
  }
  const raw = source.json;
  const variableValue = parsed.variable;
  const variableComment = parsed.variableComment;
  const variable =
    (typeof variableValue === "string" && variableValue.trim().length > 0) ||
    (!!variableValue && typeof variableValue === "object") ||
    (typeof variableComment === "string" && variableComment.trim().length > 0) ||
    /source\.(getVariable|setVariable)\s*\(/.test(raw);
  const loginUrl = typeof parsed.loginUrl === "string" ? parsed.loginUrl.trim() : "";
  const loginUi = typeof parsed.loginUi === "string" ? parsed.loginUi.trim() : "";
  const cookie =
    parsed.enabledCookieJar === true ||
    loginUrl.length > 0 ||
    loginUi.length > 0 ||
    /\b(?:cookie|source)\.(?:getCookie|setCookie|removeCookie)\s*\(/.test(raw) ||
    /\b(?:getCookie|setCookie)\s*\(/.test(raw);
  return { variable, cookie };
}

export function sourceNeedsSession(source: BookSourceEntry): boolean {
  const support = sourceSessionSupport(source);
  return support.variable || support.cookie;
}

export function sourceVariableHint(source: BookSourceEntry): string {
  try {
    const parsed = JSON.parse(source.json) as Record<string, unknown>;
    if (typeof parsed.variableComment === "string") return parsed.variableComment.trim();
  } catch {
    // ignore
  }
  return "";
}

/** Writes the source `variable` field and seeds the engine's stored variable. */
export async function seedSourceVariable(source: BookSourceEntry): Promise<void> {
  const value = sourceVariableOf(source);
  if (!engineAvailable() || value === "") return;
  try {
    const current = await evalSource(source.json, "source.getVariable()", "", source.url);
    if (current !== "") return;
    await evalSource(
      source.json,
      `source.setVariable(${JSON.stringify(value)})`,
      "",
      source.url,
    );
  } catch {
    // The source still works without its initial variable; it will be retried on edit.
  }
}

export async function saveSourceSession(
  source: BookSourceEntry,
  variable: string | null,
  cookie: string | null,
): Promise<BookSourceEntry[]> {
  const list = await loadSources();
  let updatedJson = source.json;
  let updated: BookSourceEntry = source;
  if (variable !== null) {
    try {
      const parsed = JSON.parse(source.json) as Record<string, unknown>;
      const trimmed = variable.trim();
      if (trimmed === "") delete parsed.variable;
      else parsed.variable = trimmed;
      updatedJson = JSON.stringify(parsed);
      updated = { ...source, json: updatedJson };
    } catch {
      // keep the original JSON when it cannot be parsed
    }
  }
  if (engineAvailable()) {
    if (variable !== null) {
      try {
        await evalSource(
          updatedJson,
          `source.setVariable(${JSON.stringify(variable.trim())})`,
          "",
          updated.url,
        );
      } catch {
        // saving the field still lets a later call try again
      }
    }
    if (cookie !== null) {
      const value = cookie.trim();
      if (value === "") {
        await evalSource(
          updatedJson,
          `java.clearCookie(${JSON.stringify(updated.url)})`,
          "",
          updated.url,
        );
      } else {
        await setCookieHeader(updatedJson, updated.url, value);
      }
    }
  }
  const next = list.map((item) => (item.id === source.id ? updated : item));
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

/** `bookSourceType`: 0 text, 2 comic, 3 file/download-only. */
export function sourceTypeOf(source: BookSourceEntry): number {
  try {
    const parsed = JSON.parse(source.json) as { bookSourceType?: unknown };
    const value = Number(parsed.bookSourceType);
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** A browser URL for the source's login flow, or null when it has none. */
export function sourceLoginUrl(source: BookSourceEntry): string | null {
  try {
    const parsed = JSON.parse(source.json) as Record<string, unknown>;
    const raw = typeof parsed.loginUrl === "string" ? parsed.loginUrl.trim() : "";
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.startsWith("//")) return `https:${raw}`;
    if (/^https?:\/\//i.test(source.url)) {
      try {
        return new URL(raw, source.url).toString();
      } catch {
        return source.url;
      }
    }
    return source.url;
  } catch {
    return null;
  }
}

/** Legado `downloadUrls`: one `名称::URL` pair per line. */
export function parseDownloadOptions(raw: unknown): SourceDownloadOption[] {
  if (typeof raw !== "string") return [];
  const options: SourceDownloadOption[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const separator = line.indexOf("::");
    const name = separator >= 0 ? line.slice(0, separator).trim() : "";
    const url = separator >= 0 ? line.slice(separator + 2).trim() : line;
    if (!url) continue;
    options.push({ name: name || "下载", url });
  }
  return options;
}
