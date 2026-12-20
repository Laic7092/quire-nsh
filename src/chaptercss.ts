import { toBase64 } from "./text";

const MARK = "quire-css:";

export function packChapterCss(html: string, sheets: readonly string[]): string {
  if (sheets.length === 0) return html;
  const css = sheets.join("\n");
  try {
    const bytes = new TextEncoder().encode(css);
    return `${html}\n<!--${MARK}${toBase64(bytes)}-->`;
  } catch {
    return html;
  }
}
