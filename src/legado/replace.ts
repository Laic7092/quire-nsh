import { signal, Storage } from "nsh";

const REPLACE_RULES_KEY = "quire.replaceRules";

export const replaceRulesRevision = signal(0);

export interface ReplaceRule {
  id: number;
  name: string;
  group?: string;
  pattern: string;
  replacement: string;
  scope?: string;
  excludeScope?: string;
  scopeTitle: boolean;
  scopeContent: boolean;
  isEnabled: boolean;
  isRegex: boolean;
  timeoutMillisecond: number;
  order: number;
}

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseRule(value: unknown, fallbackId: number): ReplaceRule | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.pattern !== "string" && typeof row.replacement !== "string") return null;
  const idValue = Number(row.id);
  const timeoutValue = Number(row.timeoutMillisecond);
  const orderValue = Number(row.order);
  return {
    id: Number.isFinite(idValue) && idValue > 0 ? Math.floor(idValue) : fallbackId,
    name: typeof row.name === "string" ? row.name : "",
    ...(nonEmpty(row.group) ? { group: nonEmpty(row.group) } : {}),
    pattern: typeof row.pattern === "string" ? row.pattern : "",
    replacement: typeof row.replacement === "string" ? row.replacement : "",
    ...(nonEmpty(row.scope) ? { scope: nonEmpty(row.scope) } : {}),
    ...(nonEmpty(row.excludeScope) ? { excludeScope: nonEmpty(row.excludeScope) } : {}),
    scopeTitle: row.scopeTitle === true,
    scopeContent: row.scopeContent !== false,
    isEnabled: row.isEnabled !== false,
    isRegex: row.isRegex === true,
    timeoutMillisecond:
      Number.isFinite(timeoutValue) && timeoutValue > 0 ? Math.floor(timeoutValue) : 3000,
    order: Number.isFinite(orderValue) ? Math.floor(orderValue) : 0,
  };
}

export function parseReplaceRules(value: unknown): ReplaceRule[] {
  if (!Array.isArray(value)) return [];
  const out: ReplaceRule[] = [];
  const used = new Set<number>();
  let nextId = 1;
  for (const item of value) {
    let candidateId = nextId;
    if (item && typeof item === "object") {
      const rawId = Number((item as Record<string, unknown>).id);
      if (Number.isFinite(rawId) && rawId > 0) candidateId = Math.floor(rawId);
    }
    const rule = parseRule(item, candidateId);
    if (!rule) continue;
    while (used.has(rule.id)) {
      rule.id = nextId;
      nextId += 1;
    }
    used.add(rule.id);
    if (rule.id >= nextId) nextId = rule.id + 1;
    out.push(rule);
  }
  return out.sort((a, b) => a.order - b.order || a.id - b.id);
}

export function normalizeReplaceRule(value: unknown, fallbackId: number): ReplaceRule | null {
  return parseRule(value, fallbackId);
}

export function nextReplaceRuleId(list: ReplaceRule[]): number {
  return list.reduce((max, rule) => Math.max(max, rule.id), 0) + 1;
}

export async function loadReplaceRules(): Promise<ReplaceRule[]> {
  const raw = await Storage.getItem(REPLACE_RULES_KEY);
  if (!raw) return [];
  try {
    return parseReplaceRules(JSON.parse(raw));
  } catch {
    return [];
  }
}

export async function saveReplaceRules(list: ReplaceRule[]): Promise<void> {
  await Storage.setItem(REPLACE_RULES_KEY, JSON.stringify(list));
  replaceRulesRevision.set(replaceRulesRevision() + 1);
}

export async function upsertReplaceRule(rule: ReplaceRule): Promise<ReplaceRule[]> {
  const list = await loadReplaceRules();
  const existing = list.find((item) => item.id === rule.id);
  const nextRule = existing
    ? rule
    : {
        ...rule,
        id: rule.id > 0 && !list.some((item) => item.id === rule.id) ? rule.id : nextReplaceRuleId(list),
      };
  const next = [nextRule, ...list.filter((item) => item.id !== nextRule.id)].sort(
    (a, b) => a.order - b.order || a.id - b.id,
  );
  await saveReplaceRules(next);
  return next;
}

export async function setReplaceRulesEnabled(ids: string[], enabled: boolean): Promise<ReplaceRule[]> {
  const wanted = new Set(ids.map((id) => Number(id)));
  const next = (await loadReplaceRules()).map((rule) =>
    wanted.has(rule.id) ? { ...rule, isEnabled: enabled } : rule,
  );
  await saveReplaceRules(next);
  return next;
}

export async function removeReplaceRules(ids: string[]): Promise<ReplaceRule[]> {
  const wanted = new Set(ids.map((id) => Number(id)));
  const next = (await loadReplaceRules()).filter((rule) => !wanted.has(rule.id));
  await saveReplaceRules(next);
  return next;
}

export function replaceRuleTitle(rule: ReplaceRule): string {
  return rule.name.trim() || rule.pattern.trim() || "未命名规则";
}
