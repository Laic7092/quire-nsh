import { platform } from "nsh";

export const RADIUS = {
  control: "rounded-lg",
  panel: "rounded-xl",
  card: "rounded-2xl",
  pill: "rounded-full",
} as const;

export const TYPE = {
  caption: "text-xs",
  body: "text-sm",
  title: "text-base",
  largeTitle: "text-[34px] leading-[44px] font-bold",
} as const;

export const SURFACE = {
  card: "border border-border bg-card",
  control: "border border-border bg-background",
} as const;

export const RADIUS_PX = {
  xs: 6,
  sm: 8,
  md: 10,
  lg: 12,
  xl: 16,
} as const;

export const ICON_SIZE = {
  sm: 16,
  md: 20,
  lg: 22,
} as const;

export const CONTROL_SIZE = {
  icon: 44,
  textButton: 32,
  checkbox: 22,
} as const;

export const OVERLAY = {
  sheet: "rgba(0, 0, 0, 0.35)",
  dialog: "rgba(0, 0, 0, 0.30)",
} as const;

export const KEYBOARD_INSET = "env(keyboard-inset-height)" as const;
export const SAFE_BOTTOM_INSET = "env(safe-area-inset-bottom)" as const;

export function touchTargetSize(): number {
  return platform.os === "android" ? 48 : 44;
}

export function touchHitSlop(size: number, base = 0): number {
  return Math.max(base, Math.ceil((touchTargetSize() - size) / 2));
}

export function touchTargetClass(): string {
  return platform.os === "android" ? "min-h-12 min-w-12" : "min-h-11 min-w-11";
}

export function touchRowClass(): string {
  return platform.os === "android" ? "min-h-12" : "min-h-11";
}
