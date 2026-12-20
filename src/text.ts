import { GBK_TABLE } from "./gbk-table";

export interface DecodedText {
  text: string;
  encoding: string;
}

export function decodeBytes(bytes: Uint8Array): DecodedText {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const body = bytes.subarray(2);
    try {
      return { text: new TextDecoder("utf-16be").decode(body), encoding: "utf-16be" };
    } catch {
      const swapped = new Uint8Array(body.length);
      for (let i = 0; i + 1 < body.length; i += 2) {
        swapped[i] = body[i + 1];
        swapped[i + 1] = body[i];
      }
      return { text: new TextDecoder("utf-16le").decode(swapped), encoding: "utf-16be" };
    }
  }

  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
  }

  try {
    return { text: new TextDecoder("gb18030").decode(bytes), encoding: "gb18030" };
  } catch {
  }

  return { text: decodeGbk(bytes), encoding: "gbk" };
}

export function decodeGbk(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const lead = bytes[i];
    if (lead < 0x80) {
      out += String.fromCharCode(lead);
      i++;
      continue;
    }
    if (lead === 0x80) {
      out += "\u20ac";
      i++;
      continue;
    }
    const trail = i + 1 < bytes.length ? bytes[i + 1] : 0;
    if (trail >= 0x40 && trail !== 0x7f && trail <= 0xfe) {
      const index = (lead - 0x81) * 190 + (trail < 0x7f ? trail - 0x40 : trail - 0x41);
      const ch = GBK_TABLE.charCodeAt(index);
      out += Number.isNaN(ch) ? "\ufffd" : String.fromCharCode(ch);
      i += 2;
      continue;
    }
    out += "\ufffd";
    i++;
  }
  return out;
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ldquo: "\u201c",
  rdquo: "\u201d",
  lsquo: "\u2018",
  rsquo: "\u2019",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  middot: "\u00b7",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[name] ?? whole;
  });
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

export function htmlSummary(html: string): string {
  let text = htmlToText(html);
  if (/<\/?[a-z][^>]*>/i.test(text)) text = htmlToText(text);
  return text.replace(/\s+/g, " ").trim();
}

export function toBase64(bytes: Uint8Array): string {
  const BufferCtor = (globalThis as {
    Buffer?: { from(bytes: Uint8Array): { toString(encoding: string): string } };
  }).Buffer;
  if (BufferCtor) return BufferCtor.from(bytes).toString("base64");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x2000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  }
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const BufferCtor = (globalThis as {
    Buffer?: {
      from(value: string, encoding: string): Uint8Array;
    };
  }).Buffer;
  if (BufferCtor) return new Uint8Array(BufferCtor.from(text, "base64"));
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function attr(tag: string, name: string): string | null {
  const match = tag.match(
    new RegExp(`(?:^|[\\s/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"),
  );
  if (!match) return null;
  return decodeEntities(match[1] ?? match[2] ?? "");
}

export function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function resolveHref(baseFile: string, href: string): string {
  const hash = href.indexOf("#");
  const before = hash >= 0 ? href.slice(0, hash) : href;
  const fragment = hash >= 0 ? href.slice(hash) : "";
  const clean = before.split("?")[0];
  const path = clean === "" ? baseFile : resolvePath(baseFile, clean);
  return path + fragment;
}

export function resolvePath(baseFile: string, href: string): string {
  const clean = href.split("#")[0].split("?")[0];
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded) || decoded.startsWith("//")) return decoded;

  const parts = baseFile.split("/");
  parts.pop();
  for (const part of decoded.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.filter((part) => part.length > 0).join("/");
}
