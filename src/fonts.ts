// Runtime registration of a book's embedded @font-face fonts. nsh's
// `registerFont` registers under the font file's own family name; CSS lets a
// book alias that family, so we keep an alias map from the CSS name to the
// registered name and rewrite computed font-family lists through it.

import { registerFont, signal } from "nsh";
import type { BookFont } from "./types";

const aliases = new Map<string, string>();
const registered = new Map<string, string>();
/** Bumps when a font is registered, so layouts re-run with the new family. */
export const fontRevision = signal(0);

export function fontAlias(family: string): string {
  return aliases.get(family.trim().toLowerCase()) ?? family;
}

/** Rewrites a CSS family list through the book's @font-face aliases. */
export function resolveFontList(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const unquoted = part.replace(/^["']|["']$/g, "").trim();
      const resolved = fontAlias(unquoted);
      return /[\s,]/.test(resolved) ? `'${resolved.replace(/'/g, "")}'` : resolved;
    });
  return parts.length > 0 ? parts.join(", ") : undefined;
}

/** Registers all of a book's embedded fonts once. */
export async function registerBookFonts(
  fonts: readonly BookFont[] | undefined,
  load?: (key: string) => Promise<Uint8Array | null>,
): Promise<void> {
  if (!fonts || fonts.length === 0) return;
  let changed = false;
  for (const font of fonts) {
    const cacheKey = `${font.key}:${font.family}:${font.weight}:${font.style}`;
    const existing = registered.get(cacheKey);
    if (existing !== undefined) {
      if (aliases.get(font.family.toLowerCase()) !== existing) {
        aliases.set(font.family.toLowerCase(), existing);
        changed = true;
      }
      continue;
    }
    const data = font.data ?? (load ? await load(font.key) : null);
    if (!data || data.length === 0) continue;
    try {
      const result = await registerFont(data);
      registered.set(cacheKey, result.family);
      if (aliases.get(font.family.toLowerCase()) !== result.family) {
        aliases.set(font.family.toLowerCase(), result.family);
        changed = true;
      }
    } catch {
      // A broken font file falls back to the next family in the list.
    }
  }
  if (changed) fontRevision.set(fontRevision() + 1);
}
