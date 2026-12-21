import {
  DEFAULT_SETTINGS,
  type PageAnimation,
  type ReaderFont,
  type ReaderMode,
  type ReaderSettings,
  type ReaderTheme,
} from "./types";

export const READER_LIMITS = {
  fontSize: { min: 13, max: 28 },
  lineHeight: { min: 1.2, max: 2.4 },
  pageMargin: { min: 8, max: 48 },
  paragraphSpacing: { min: 0, max: 2 },
} as const;

export function clampSetting(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function pickTheme(value: unknown): ReaderTheme {
  return value === "auto" || value === "light" || value === "sepia" || value === "dark"
    ? value
    : DEFAULT_SETTINGS.theme;
}

function pickMode(value: unknown): ReaderMode {
  return value === "scroll" || value === "paged" ? value : DEFAULT_SETTINGS.mode;
}

function pickAnimation(value: unknown): PageAnimation {
  return value === "slide" || value === "fade" ? value : DEFAULT_SETTINGS.pageAnimation;
}

function pickFont(value: unknown): ReaderFont {
  return value === "book" || value === "serif" || value === "sans-serif"
    ? value
    : DEFAULT_SETTINGS.fontFamily ?? "book";
}

function numberIn(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? clampSetting(value, min, max)
    : fallback;
}

export function normalizeSettings(value: unknown): ReaderSettings {
  const parsed = (value ?? {}) as Partial<ReaderSettings>;
  return {
    fontSize: Math.round(
      numberIn(
        parsed.fontSize,
        DEFAULT_SETTINGS.fontSize,
        READER_LIMITS.fontSize.min,
        READER_LIMITS.fontSize.max,
      ),
    ),
    lineHeight: numberIn(
      parsed.lineHeight,
      DEFAULT_SETTINGS.lineHeight,
      READER_LIMITS.lineHeight.min,
      READER_LIMITS.lineHeight.max,
    ),
    pageMargin: Math.round(
      numberIn(
        parsed.pageMargin,
        DEFAULT_SETTINGS.pageMargin,
        READER_LIMITS.pageMargin.min,
        READER_LIMITS.pageMargin.max,
      ),
    ),
    paragraphSpacing: numberIn(
      parsed.paragraphSpacing,
      DEFAULT_SETTINGS.paragraphSpacing,
      READER_LIMITS.paragraphSpacing.min,
      READER_LIMITS.paragraphSpacing.max,
    ),
    theme: pickTheme(parsed.theme),
    mode: pickMode(parsed.mode),
    pageAnimation: pickAnimation(parsed.pageAnimation),
    fontFamily: pickFont(parsed.fontFamily),
  };
}

export function patchSettings(settings: ReaderSettings, patch: Partial<ReaderSettings>): ReaderSettings {
  return normalizeSettings({ ...settings, ...patch });
}
