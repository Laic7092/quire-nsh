import { expect, test } from "nsh/test";
import { normalizeSettings, patchSettings, READER_LIMITS } from "./settings";
import { DEFAULT_SETTINGS } from "./types";

test("normalizes reader settings with one shared range", () => {
  const settings = normalizeSettings({
    fontSize: 99,
    lineHeight: 99,
    pageMargin: 2,
    paragraphSpacing: 9,
    theme: "sepia",
    mode: "weird",
    pageAnimation: "fade",
    fontFamily: "serif",
  });
  expect(settings.fontSize).toBe(READER_LIMITS.fontSize.max);
  expect(settings.lineHeight).toBe(READER_LIMITS.lineHeight.max);
  expect(settings.pageMargin).toBe(READER_LIMITS.pageMargin.min);
  expect(settings.paragraphSpacing).toBe(READER_LIMITS.paragraphSpacing.max);
  expect(settings.theme).toBe("sepia");
  expect(settings.mode).toBe(DEFAULT_SETTINGS.mode);
  expect(settings.pageAnimation).toBe("fade");
  expect(settings.fontFamily).toBe("serif");
});

test("normalizes missing settings to defaults and clamps patches", () => {
  expect(normalizeSettings(null)).toEqual({
    ...DEFAULT_SETTINGS,
    fontFamily: DEFAULT_SETTINGS.fontFamily ?? "book",
  });
  const patched = patchSettings({ ...DEFAULT_SETTINGS }, { fontSize: 2, theme: "dark" });
  expect(patched.fontSize).toBe(READER_LIMITS.fontSize.min);
  expect(patched.theme).toBe("dark");
});
