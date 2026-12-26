import { signal, Storage } from "nsh";
import { fromBase64 } from "../text";
import { loginUrlOf, parseSourceJson } from "./sourceJson";
import {
  clearSourceCookies,
  engineAvailable,
  getSourceVariable,
  importSourceText,
  type NativeSourceImport,
  setCookieHeader,
  setSourceVariable,
} from "./engine";
import {
  loadReplaceRules,
  nextReplaceRuleId,
  normalizeReplaceRule,
  saveReplaceRules,
  type ReplaceRule,
} from "./replace";
import type {
  BookSourceEntry,
  ExploreCategory,
  RssSourceEntry,
  SourceDownloadOption,
  SourceEntry,
  SourceEntryMeta,
  SourceVariableDescription,
} from "./types";

const SOURCES_KEY = "quire.sources";
const RSS_SOURCES_KEY = "quire.rssSources";
const SOURCES_REMOVED_KEY = "quire.sources.removed";
const RSS_SOURCES_REMOVED_KEY = "quire.rssSources.removed";
const SOURCE_GROUPS_KEY = "quire.sourceGroups";
const RSS_SOURCE_GROUPS_KEY = "quire.rssSourceGroups";

export const sourcesRevision = signal(0);

function bumpSourcesRevision(): void {
  sourcesRevision.set(sourcesRevision() + 1);
}

export function parseSourceEntries(value: unknown): SourceEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is SourceEntry =>
        !!item &&
        typeof (item as SourceEntry).id === "string" &&
        typeof (item as SourceEntry).json === "string",
    )
    .map((item) => {
      const addedAt = Math.max(0, Number(item.addedAt) || 0);
      return {
        ...item,
        name: typeof item.name === "string" ? item.name : item.id,
        url: typeof item.url === "string" ? item.url : item.id,
        group: typeof item.group === "string" ? item.group : "",
        enabled: item.enabled !== false,
        addedAt,
        updatedAt: Math.max(0, Number(item.updatedAt) || addedAt),
      };
    });
}

export function parseSourceRemovals(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [id, at] of Object.entries(value as Record<string, unknown>)) {
    if (typeof id === "string" && typeof at === "number" && Number.isFinite(at)) out[id] = at;
  }
  return out;
}

function sourceSignature(source: SourceEntry): string {
  return JSON.stringify([
    source.name,
    source.url,
    source.group,
    source.enabled,
    source.json,
    source.meta ?? null,
    source.addedAt ?? 0,
  ]);
}

export function parseGroupNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const name = item.trim();
    if (!name || name === "未分组" || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function createSourceStore(key: string, removedKey: string, groupsKey: string) {
  async function load(): Promise<SourceEntry[]> {
    const raw = await Storage.getItem(key);
    if (!raw) return [];
    try {
      return parseSourceEntries(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  async function writeRaw(list: SourceEntry[]): Promise<void> {
    await Storage.setItem(key, JSON.stringify(list));
    bumpSourcesRevision();
  }

  async function loadRemovals(): Promise<Record<string, number>> {
    const raw = await Storage.getItem(removedKey);
    if (!raw) return {};
    try {
      return parseSourceRemovals(JSON.parse(raw));
    } catch {
      return {};
    }
  }

  async function saveRemovals(removed: Record<string, number>): Promise<void> {
    if (Object.keys(removed).length === 0) {
      await Storage.removeItem(removedKey);
      return;
    }
    await Storage.setItem(removedKey, JSON.stringify(removed));
  }

  async function save(list: SourceEntry[]): Promise<void> {
    const previous = await load();
    const previousById = new Map(previous.map((item) => [item.id, item]));
    const now = Date.now();
    const stamped = list.map((source) => {
      const old = previousById.get(source.id);
      if (old && sourceSignature(old) === sourceSignature(source)) {
        return {
          ...source,
          updatedAt: old.updatedAt ?? old.addedAt ?? now,
        };
      }
      return { ...source, updatedAt: now };
    });
    await writeRaw(stamped);
    const removed = await loadRemovals();
    let changed = false;
    for (const source of stamped) {
      if (removed[source.id] !== undefined && (source.updatedAt ?? 0) >= removed[source.id]) {
        delete removed[source.id];
        changed = true;
      }
    }
    if (changed) await saveRemovals(removed);
  }

  async function remove(id: string): Promise<SourceEntry[]> {
    return await removeMany([id]);
  }

  async function removeMany(ids: string[]): Promise<SourceEntry[]> {
    const wanted = new Set(ids);
    const current = await load();
    const next = current.filter((source) => !wanted.has(source.id));
    if (next.length !== current.length) {
      await writeRaw(next);
      const removed = await loadRemovals();
      const now = Date.now();
      for (const source of current) {
        if (wanted.has(source.id)) removed[source.id] = now;
      }
      await saveRemovals(removed);
    }
    return next;
  }

  async function setEnabled(id: string, enabled: boolean): Promise<SourceEntry[]> {
    return await setEnabledMany([id], enabled);
  }

  async function setEnabledMany(ids: string[], enabled: boolean): Promise<SourceEntry[]> {
    const wanted = new Set(ids);
    const next = (await load()).map((source) =>
      wanted.has(source.id) ? { ...source, enabled } : source,
    );
    await save(next);
    return next;
  }

  async function setGroupMany(ids: string[], group: string): Promise<SourceEntry[]> {
    const wanted = new Set(ids);
    const value = group.trim();
    const next = (await load()).map((source) =>
      wanted.has(source.id) ? { ...source, group: value } : source,
    );
    await save(next);
    return next;
  }

  async function loadGroups(): Promise<string[]> {
    const raw = await Storage.getItem(groupsKey);
    if (!raw) return [];
    try {
      return parseGroupNames(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  async function saveGroups(names: string[]): Promise<void> {
    const normalized = parseGroupNames(names);
    if (normalized.length === 0) {
      await Storage.removeItem(groupsKey);
      return;
    }
    await Storage.setItem(groupsKey, JSON.stringify(normalized));
  }

  async function applySynced(
    list: SourceEntry[],
    removed: Record<string, number>,
  ): Promise<void> {
    await writeRaw(parseSourceEntries(list));
    await saveRemovals(parseSourceRemovals(removed));
  }

  return {
    load,
    save,
    remove,
    removeMany,
    setEnabled,
    setEnabledMany,
    setGroupMany,
    loadGroups,
    saveGroups,
    loadRemovals,
    saveRemovals,
    applySynced,
  };
}

const bookStore = createSourceStore(SOURCES_KEY, SOURCES_REMOVED_KEY, SOURCE_GROUPS_KEY);
const rssStore = createSourceStore(RSS_SOURCES_KEY, RSS_SOURCES_REMOVED_KEY, RSS_SOURCE_GROUPS_KEY);

export const loadSources = bookStore.load;
export const saveSources = bookStore.save;
export const removeSource = bookStore.remove;
export const removeSources = bookStore.removeMany;
export const setSourceEnabled = bookStore.setEnabled;
export const setSourcesEnabled = bookStore.setEnabledMany;
export const setSourcesGroup = bookStore.setGroupMany;
export const loadSourceGroupNames = bookStore.loadGroups;
export const saveSourceGroupNames = bookStore.saveGroups;
export const loadSourceRemovals = bookStore.loadRemovals;
export const applySyncedSources = bookStore.applySynced;
export const loadRssSources = rssStore.load;
export const saveRssSources = rssStore.save;
export const removeRssSource = rssStore.remove;
export const removeRssSources = rssStore.removeMany;
export const setRssSourceEnabled = rssStore.setEnabled;
export const setRssSourcesEnabled = rssStore.setEnabledMany;
export const setRssSourcesGroup = rssStore.setGroupMany;
export const loadRssSourceGroupNames = rssStore.loadGroups;
export const saveRssSourceGroupNames = rssStore.saveGroups;
export const loadRssSourceRemovals = rssStore.loadRemovals;
export const applySyncedRssSources = rssStore.applySynced;

function decodePayload(raw: string): string {
  let text = raw.trim();
  const match = text.match(/[?&]src=([^&#]+)/);
  if (match) {
    try {
      text = decodeURIComponent(match[1]);
    } catch {
    }
  }
  if (text.startsWith("{") || text.startsWith("[")) return text;
  try {
    const bytes = fromBase64(text.replace(/\s+/g, ""));
    const decoded = new TextDecoder("utf-8").decode(bytes).trim();
    if (decoded.startsWith("{") || decoded.startsWith("[")) return decoded;
  } catch {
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
  nativeSources: NativeSourceImport[];
  rssObjects: Record<string, unknown>[];
  replaceObjects: Record<string, unknown>[];
  unknown: number;
}> {
  if (engineAvailable()) {
    const result = await importSourceText(raw);
    return {
      objects: result.bookSources,
      nativeSources: result.nativeSources,
      rssObjects: result.rssSources,
      replaceObjects: result.replaceRules,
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
  const replaceObjects = replaceRuleObjects(parsed);
  return {
    objects,
    nativeSources: [],
    rssObjects,
    replaceObjects,
    unknown:
      objects.length === 0 && rssObjects.length === 0 && replaceObjects.length === 0 ? 1 : 0,
  };
}

function isReplaceRuleObject(item: Record<string, unknown>): boolean {
  return (
    typeof item.pattern === "string" &&
    (typeof item.replacement === "string" || typeof item.isRegex === "boolean")
  );
}

function replaceRuleObjects(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is Record<string, unknown> =>
        !!item && typeof item === "object" && isReplaceRuleObject(item as Record<string, unknown>),
    );
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (isReplaceRuleObject(record)) return [record];
    for (const key of ["replaceRules", "replaceRule", "purificationRules"]) {
      const nested = replaceRuleObjects(record[key]);
      if (nested.length > 0) return nested;
    }
  }
  return [];
}

export async function importBookSources(
  text: string,
): Promise<{
  added: number;
  skipped: number;
  rssAdded: number;
  rssSkipped: number;
  replaceAdded: number;
  replaceSkipped: number;
  unknown: number;
}> {
  const { objects, nativeSources, rssObjects, replaceObjects, unknown } =
    await parseImport(text);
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
  for (const item of nativeSources) {
    const meta = item.meta as Partial<SourceEntryMeta>;
    const url = String(meta.url ?? "").trim();
    if (!url) continue;
    if (ids.has(url)) {
      skipped += 1;
      continue;
    }
    ids.add(url);
    const name = String(meta.name ?? "").trim() || url;
    const group = String(meta.group ?? "").trim();
    const sourceType = Number(meta.sourceType);
    const entry: BookSourceEntry = {
      id: url,
      name,
      url,
      group,
      enabled: true,
      json: item.script,
      addedAt: Date.now(),
      meta: {
        kind: "native",
        name,
        url,
        group,
        sourceType: Number.isFinite(sourceType) ? sourceType : 0,
        ...(typeof meta.loginUrl === "string" && meta.loginUrl.trim()
          ? { loginUrl: meta.loginUrl.trim() }
          : {}),
        ...(meta.exploreUrl !== undefined && meta.exploreUrl !== null
          ? { exploreUrl: meta.exploreUrl }
          : {}),
        ...(typeof meta.comment === "string" && meta.comment.trim()
          ? { comment: meta.comment.trim() }
          : {}),
        ...(typeof meta.variableComment === "string" && meta.variableComment.trim()
          ? { variableComment: meta.variableComment.trim() }
          : {}),
        ...(Array.isArray(meta.variables)
          ? { variables: meta.variables as SourceVariableDescription[] }
          : {}),
        ...(Array.isArray(meta.functions)
          ? { functions: meta.functions.filter((value): value is string => typeof value === "string") }
          : {}),
      },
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

  const existingRules = await loadReplaceRules();
  const usedIds = new Set(existingRules.map((rule) => rule.id));
  const existingKeys = new Set(
    existingRules.map((rule) =>
      JSON.stringify([
        rule.pattern,
        rule.replacement,
        rule.scope ?? "",
        rule.excludeScope ?? "",
        rule.scopeTitle,
        rule.scopeContent,
        rule.isRegex,
      ]),
    ),
  );
  let nextId = nextReplaceRuleId(existingRules);
  const newRules: ReplaceRule[] = [];
  let replaceSkipped = 0;
  for (const raw of replaceObjects) {
    const row = { ...raw };
    const rawId = Number(row.id);
    const candidateId =
      Number.isFinite(rawId) && rawId > 0 && !usedIds.has(Math.floor(rawId))
        ? Math.floor(rawId)
        : nextId;
    if (candidateId === nextId) {
      delete row.id;
      nextId += 1;
    }
    const rule = normalizeReplaceRule(row, candidateId);
    if (!rule) continue;
    const key = JSON.stringify([
      rule.pattern,
      rule.replacement,
      rule.scope ?? "",
      rule.excludeScope ?? "",
      rule.scopeTitle,
      rule.scopeContent,
      rule.isRegex,
    ]);
    if (existingKeys.has(key) || usedIds.has(rule.id)) {
      replaceSkipped += 1;
      continue;
    }
    existingKeys.add(key);
    usedIds.add(rule.id);
    if (rule.id >= nextId) nextId = rule.id + 1;
    newRules.push(rule);
  }
  if (newRules.length > 0) await saveReplaceRules([...existingRules, ...newRules]);
  return {
    added: entries.length,
    skipped,
    rssAdded: rssEntries.length,
    rssSkipped,
    replaceAdded: newRules.length,
    replaceSkipped,
    unknown,
  };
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
  if (source.meta?.kind === "native") return parseCategories(source.meta.exploreUrl);
  return parseCategories(parseSourceJson(source.json).exploreUrl);
}

export function rssSortCategories(source: RssSourceEntry): ExploreCategory[] {
  return parseCategories(parseSourceJson(source.json).sortUrl);
}

function nativeVariableDefaults(source: BookSourceEntry): string {
  const meta = source.meta;
  if (meta?.kind !== "native") return "";
  if (typeof meta.variable === "string") return meta.variable;
  const value: Record<string, string> = {};
  for (const variable of meta.variables ?? []) {
    const name = variable.name.trim();
    if (!name) continue;
    value[name] = variable.defaultValue ?? "";
  }
  return Object.keys(value).length > 0 ? JSON.stringify(value) : "";
}

export function sourceVariableOf(source: BookSourceEntry): string {
  if (source.meta?.kind === "native") return nativeVariableDefaults(source);
  const value = parseSourceJson(source.json).variable;
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return JSON.stringify(value);
  return "";
}

function variableCommentHints(source: BookSourceEntry): Map<string, string> {
  const hints = new Map<string, string>();
  if (source.meta?.kind === "native") {
    for (const variable of source.meta.variables ?? []) {
      const name = variable.name.trim();
      if (!name) continue;
      const label = (variable.label ?? variable.description ?? "").trim();
      if (label) hints.set(name, label);
    }
    return hints;
  }
  const comment = parseSourceJson(source.json).variableComment;
  if (typeof comment !== "string") return hints;
  for (const block of comment.matchAll(/\{([^{}]*)\}/g)) {
    for (const item of block[1].split(",")) {
      const separator = item.indexOf(":");
      if (separator < 0) continue;
      const key = item
        .slice(0, separator)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (!/^[A-Za-z_][\w.-]*$/.test(key)) continue;
      const placeholder = item
        .slice(separator + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      hints.set(key, placeholder);
    }
  }
  return hints;
}

export function sourceVariableFields(
  source: BookSourceEntry,
): { key: string; value: string; placeholder?: string }[] {
  const hints = variableCommentHints(source);
  const raw = sourceVariableOf(source).trim();
  if (raw) {
    try {
      const value = JSON.parse(raw) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const entries = Object.entries(value as Record<string, unknown>);
        if (entries.length > 0) {
          return entries.map(([key, item]) => ({
            key,
            value: typeof item === "string" ? item : JSON.stringify(item),
            ...(hints.has(key) ? { placeholder: hints.get(key) } : {}),
          }));
        }
      }
    } catch {
    }
  }
  return [...hints].map(([key, placeholder]) => ({ key, value: "", placeholder }));
}

export function sourceRequirementLabels(source: BookSourceEntry): string[] {
  const support = sourceSessionSupport(source);
  const labels: string[] = [];
  if (support.variable) labels.push("变量");
  if (sourceLoginUrl(source)) labels.push("网页登录");
  else if (support.cookie) labels.push("Cookie");
  return labels;
}

export interface SourceSessionSupport {
  variable: boolean;
  cookie: boolean;
}

export function sourceSessionSupport(source: BookSourceEntry): SourceSessionSupport {
  const meta = source.meta?.kind === "native" ? source.meta : null;
  const parsed = meta ? parseSourceJson("{}") : parseSourceJson(source.json);
  const raw = source.json;
  const variableValue = parsed.variable;
  const variableComment = parsed.variableComment;
  const variable =
    (meta?.variables?.length ?? 0) > 0 ||
    (typeof variableValue === "string" && variableValue.trim().length > 0) ||
    (!!variableValue && typeof variableValue === "object") ||
    (typeof variableComment === "string" && variableComment.trim().length > 0) ||
    (typeof meta?.variableComment === "string" && meta.variableComment.trim().length > 0) ||
    /source\.(getVariable|setVariable)\s*\(/.test(raw);
  const loginUrl =
    (meta ? typeof meta.loginUrl === "string" && meta.loginUrl.trim().length > 0 : false) ||
    (typeof parsed.loginUrl === "string" && parsed.loginUrl.trim().length > 0);
  const loginUi = typeof parsed.loginUi === "string" ? parsed.loginUi.trim() : "";
  const cookie =
    parsed.enabledCookieJar === true ||
    loginUrl ||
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
  const comment =
    source.meta?.kind === "native"
      ? source.meta.variableComment
      : parseSourceJson(source.json).variableComment;
  return typeof comment === "string" ? comment.trim() : "";
}

export async function seedSourceVariable(source: BookSourceEntry): Promise<void> {
  const value = sourceVariableOf(source);
  if (!engineAvailable() || value === "") return;
  try {
    const current = await getSourceVariable(source.url);
    if (current !== "") return;
    await setSourceVariable(source.url, value);
  } catch {
  }
}

export async function saveSourceSession(
  source: BookSourceEntry,
  variable: string | null,
  cookie: string | null,
): Promise<BookSourceEntry[]> {
  const list = await loadSources();
  let updated: BookSourceEntry = source;
  if (variable !== null) {
    const trimmed = variable.trim();
    if (source.meta?.kind === "native") {
      const meta: SourceEntryMeta = { ...source.meta };
      if (trimmed === "") delete meta.variable;
      else meta.variable = trimmed;
      updated = { ...source, meta };
    } else {
      const parsed = parseSourceJson(source.json);
      if (trimmed === "") delete parsed.variable;
      else parsed.variable = trimmed;
      updated = { ...source, json: JSON.stringify(parsed) };
    }
  }
  if (engineAvailable()) {
    if (variable !== null) {
      try {
        await setSourceVariable(updated.url, variable.trim());
      } catch {
      }
    }
    if (cookie !== null) {
      const value = cookie.trim();
      if (value === "") {
        await clearSourceCookies(updated.url);
      } else {
        await setCookieHeader(updated.url, updated.url, value);
      }
    }
  }
  const next = list.map((item) => (item.id === source.id ? updated : item));
  await saveSources(next);
  return next;
}

export function sourceTypeOf(source: BookSourceEntry): number {
  const value = Number(
    source.meta?.kind === "native"
      ? source.meta.sourceType
      : parseSourceJson(source.json).bookSourceType,
  );
  return Number.isFinite(value) ? value : 0;
}

export type SourceKind = "text" | "comic" | "audio" | "video" | "unsupported";

export function sourceKindOfType(type: number): SourceKind {
  if (type === 1) return "audio";
  if (type === 2) return "comic";
  if (type === 4) return "video";
  return "text";
}

export function sourceKindOf(source: BookSourceEntry): SourceKind {
  return sourceKindOfType(sourceTypeOf(source));
}

export function sourceKindLabel(kind: SourceKind): string {
  if (kind === "audio") return "音频";
  if (kind === "comic") return "漫画";
  if (kind === "video") return "视频";
  if (kind === "unsupported") return "暂不支持";
  return "书籍";
}

export function sourceTypeLabel(type: number | undefined): string {
  return sourceKindLabel(sourceKindOfType(typeof type === "number" ? type : 0));
}

export function sourceLoginUrl(source: BookSourceEntry): string | null {
  if (source.meta?.kind === "native") {
    return loginUrlOf({ loginUrl: source.meta.loginUrl ?? "" }, source.url);
  }
  return loginUrlOf(parseSourceJson(source.json), source.url);
}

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

export interface SourceGroup<T extends SourceEntry = SourceEntry> {
  name: string;
  items: { source: T; index: number }[];
}

export function groupSources<T extends SourceEntry>(list: T[]): SourceGroup<T>[] {
  const groups: SourceGroup<T>[] = [];
  const byName = new Map<string, SourceGroup<T>>();
  for (const [index, source] of list.entries()) {
    const name = source.group.trim() || "未分组";
    let group = byName.get(name);
    if (!group) {
      group = { name, items: [] };
      byName.set(name, group);
      groups.push(group);
    }
    group.items.push({ source, index });
  }
  return groups;
}
