// The reading palette of each theme, and the colors the shelf gives a cover.

import type { ReaderTheme } from "./types";

export interface Palette {
  background: string;
  foreground: string;
  muted: string;
  bar: string;
  border: string;
  card: string;
  accent: string;
  accentForeground: string;
  overlay: string;
}

export const PALETTES: Record<ReaderTheme, Palette> = {
  light: {
    background: "#ffffff",
    foreground: "#1b1b1f",
    muted: "#71717a",
    bar: "#ffffff",
    border: "#e6e6e9",
    card: "#f6f6f7",
    accent: "#2563eb",
    accentForeground: "#ffffff",
    overlay: "rgba(0, 0, 0, 0.35)",
  },
  sepia: {
    background: "#f4ecd8",
    foreground: "#3a3020",
    muted: "#8b7c60",
    bar: "#efe4cb",
    border: "#ddcfaf",
    card: "#e9dcc0",
    accent: "#9a6b32",
    accentForeground: "#fffaf0",
    overlay: "rgba(40, 30, 10, 0.35)",
  },
  dark: {
    background: "#131316",
    foreground: "#d7d3cc",
    muted: "#8b877f",
    bar: "#1a1a1e",
    border: "#2b2b31",
    card: "#202026",
    accent: "#7aa2f7",
    accentForeground: "#0b1220",
    overlay: "rgba(0, 0, 0, 0.55)",
  },
};

export const THEME_LABELS: { theme: ReaderTheme; label: string }[] = [
  { theme: "light", label: "纸白" },
  { theme: "sepia", label: "米黄" },
  { theme: "dark", label: "夜间" },
];

const COVER_COLORS = [
  "#4f6d7a",
  "#6b4f7a",
  "#7a4f52",
  "#4f7a5c",
  "#7a6a4f",
  "#4f5c7a",
  "#5c4f7a",
  "#527a72",
  "#7a524f",
  "#3f5f42",
  "#5a4f7a",
  "#7a5c4f",
];

/** A stable color for a book without a cover of its own. */
export function coverColor(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) | 0;
  return COVER_COLORS[Math.abs(hash) % COVER_COLORS.length];
}

/** Neutral fill behind small controls on reading surfaces. */
export const SOFT_CONTROL_SURFACE = "rgba(127, 127, 127, 0.12)";

/** Paper-style title on a generated cover and its lift off the shelf. */
export const COVER_TITLE_COLOR = "#f4efe6";
/** The shelf's covers lift off the page: a tight contact shadow plus a softer cast shadow. */
export const COVER_SHADOW = [
  { x: 0, y: 1, blur: 2, color: "#00000024" },
  { x: 0, y: 4, blur: 10, color: "#00000030" },
];

export function formatPercent(percent: number): string {
  if (percent <= 0) return "未读";
  if (percent >= 99.95) return "已读完";
  return `${percent.toFixed(percent < 1 ? 1 : 0)}%`;
}

export function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string") return error;
  const code = (error as { code?: string } | null)?.code;
  if (code === "ERR_NSH_QUOTA_EXCEEDED") return "存储空间不足，换一本小一点的书试试";
  if (code === "ERR_ACCESS_DENIED") return "没有访问文件的权限";
  return "出了点问题，请再试一次";
}
