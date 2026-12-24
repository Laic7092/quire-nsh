import { colorScheme, platform, token, type ViewStyle } from "nsh";
import { PALETTES, type Palette } from "../theme";

export function isIOS(): boolean {
  return platform.os === "ios";
}

export function isMobile(): boolean {
  return platform.os === "ios" || platform.os === "android";
}

export function isApple(): boolean {
  return platform.os === "ios" || platform.os === "macos";
}

export function glassSurface(interactive = false, palette?: Palette): ViewStyle {
  if (isApple()) {
    return {
      borderWidth: 0,
      backdropFilter: "blur(18px)",
      glassEffect: interactive ? "regular interactive" : "regular",
    };
  }
  const dark = palette ? palette === PALETTES.dark : colorScheme() === "dark";
  return {
    borderWidth: 1,
    borderColor: palette ? palette.border : token("border"),
    backgroundColor: palette ? palette.card : token("card"),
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
