// Chapters are stored as their original XHTML markup plus their resolved
// stylesheets, so the reader's layout engine can apply the full CSS box model
// without re-reading linked files. The stylesheet bundle rides in a base64
// comment (invisible to old parsers and harmless to search/plain text).

import { fromBase64, toBase64 } from "./text";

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

export function unpackChapterCss(html: string): { html: string; sheets: string[] } {
  if (!html.includes(MARK)) return { html, sheets: [] };
  const sheets: string[] = [];
  const cleaned = html.replace(/<!--\s*quire-css:([A-Za-z0-9+/=]+)\s*-->/g, (_match, data: string) => {
    try {
      const bytes = fromBase64(data);
      const text = new TextDecoder().decode(bytes);
      if (text) sheets.push(text);
    } catch {
      // Ignore a damaged bundle; the chapter still lays out with UA styles.
    }
    return "";
  });
  return { html: cleaned, sheets };
}
