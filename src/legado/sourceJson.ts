export function parseSourceJson(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
  }
  return {};
}

export function loginUrlOf(
  record: Record<string, unknown>,
  sourceUrl: string,
): string | null {
  const raw = typeof record.loginUrl === "string" ? record.loginUrl.trim() : "";
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith("//")) return `https:${raw}`;
  if (/^https?:\/\//i.test(sourceUrl)) {
    try {
      return new URL(raw, sourceUrl).toString();
    } catch {
      return sourceUrl;
    }
  }
  return sourceUrl || null;
}
