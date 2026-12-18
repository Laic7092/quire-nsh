// Shared platform checks and the single source of truth for glass surfaces.

import { platform, type ColorValue, type ViewStyle } from "nsh";
import type { Palette } from "../theme";

export function isIOS(): boolean {
  return platform.os === "ios";
}

export function isAndroid(): boolean {
  return platform.os === "android";
}

export function isMobile(): boolean {
  return platform.os === "ios" || platform.os === "android";
}

export function isApple(): boolean {
  return platform.os === "ios" || platform.os === "macos";
}

/**
 * Apple platforms use the system Liquid Glass material (`glassEffect`), with
 * `backdropFilter` as the native blur fallback on systems before iOS 26.
 * Other platforms get the app's own translucent blur. Note: nsh 0.9 only
 * forwards `interactive` glass on macOS 27+, so iOS press scale/bounce is
 * provided by the controls' `active:scale-*` + spring transition classes.
 */
export function glassTintSurface(
  tint: ColorValue,
  interactive = true,
  palette?: Palette,
): ViewStyle {
  const base = glassSurface(interactive, palette);
  if (isApple()) return { ...base, glassTintColor: tint };
  return { ...base, backgroundColor: tint, borderColor: tint };
}

export function glassSurface(interactive = false, palette?: Palette): ViewStyle {
  if (isIOS() || platform.os === "macos") {
    return {
      borderWidth: 0,
      backdropFilter: "blur(18px)",
      glassEffect: interactive ? "regular interactive" : "regular",
    };
  }
  const dark = palette?.background === "#131316";
  return {
    borderWidth: 1,
    borderColor: palette
      ? dark
        ? "rgba(255, 255, 255, 0.14)"
        : palette.border
      : "rgba(127, 127, 127, 0.24)",
    backgroundColor: palette
      ? dark
        ? "rgba(26, 26, 30, 0.82)"
        : "rgba(255, 255, 255, 0.80)"
      : "rgba(127, 127, 127, 0.10)",
    backdropFilter: "blur(18px)",
    boxShadow: [
      {
        x: 0,
        y: 2,
        blur: 12,
        color: dark ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.12)",
      },
    ],
  };
}
