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

export const STATS = {
  pageMaxWidth: 880,
  headerGap: 4,
  chart: {
    activityHeight: 168,
    trendHeight: 138,
    formatSize: 122,
    hourHeight: 118,
    goalSize: 104,
    emptyHeight: 150,
    lineWidth: 2.4,
    dotSize: 6,
    dotRadius: 3,
  },
  radius: {
    dot: 2,
    tiny: 3,
    small: 4,
    cover: 9,
    badge: 10,
    option: 14,
    icon: 15,
    circle: 19,
  },
  text: {
    micro: 10,
    caption: 11,
    captionSpacing: 1.1,
    small: 12,
    heading: 18,
    metric: 21,
    metricLine: 26,
    percent: 22,
    hero: 26,
    heroLine: 32,
  },
  size: {
    rangeHeight: 26,
    iconBadge: 42,
    reportBadge: 46,
    goalOptionHeight: 28,
    statIcon: 30,
    heatDot: 9,
    achievementIcon: 38,
    achievementGlyph: 19,
    rankCoverWidth: 38,
    rankCoverHeight: 52,
    progress: 4,
    icon: 24,
    glyph: 19,
  },
  space: {
    hairline: 1,
    xxs: 2,
    xs: 3,
    sm: 4,
    sm2: 5,
    md: 6,
    md2: 7,
    lg2: 9,
    xl: 10,
    xl2: 12,
    xxl: 16,
    huge: 20,
    footer: 40,
  },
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
