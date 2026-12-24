import { QuireContent } from "quire-content";
import { setStorageRootOverride } from "../src/bookStorage";

const ROOT =
  process.dataDir ??
  `.quire-data/test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

setStorageRootOverride(ROOT);

export function testRoot(): string {
  return ROOT;
}

export function testBookDir(id: string): string {
  return `${ROOT}/books/${id}`;
}

export interface SeedChapter {
  title: string;
  html: string;
  src?: string;
  css?: string;
}

export interface SeedBook {
  title: string;
  author?: string;
  format?: string;
  chapters: SeedChapter[];
  toc?: { title: string; chapter: number; anchor?: string }[];
  images?: { key: string; mime: string; width?: number; height?: number }[];
  cover?: { key: string; mime: string };
}

const encoder = new TextEncoder();
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStored(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (value: number) => [value & 0xff, (value >>> 8) & 0xff];
  const u32 = (value: number) => [
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ];
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const local = new Uint8Array([
      ...u32(0x04034b50),
      ...u16(20),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u32(crc),
      ...u32(entry.data.length),
      ...u32(entry.data.length),
      ...u16(name.length),
      ...u16(0),
      ...name,
    ]);
    chunks.push(local, entry.data);
    central.push(
      new Uint8Array([
        ...u32(0x02014b50),
        ...u16(20),
        ...u16(20),
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u32(crc),
        ...u32(entry.data.length),
        ...u32(entry.data.length),
        ...u16(name.length),
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u32(0),
        ...u32(offset),
        ...name,
      ]),
    );
    offset += local.length + entry.data.length;
  }
  const centralSize = central.reduce((sum, item) => sum + item.length, 0);
  const end = new Uint8Array([
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(entries.length),
    ...u16(entries.length),
    ...u32(centralSize),
    ...u32(offset),
    ...u16(0),
  ]);
  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of [...chunks, ...central, end]) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildEpub(book: SeedBook): Uint8Array {
  const chapterPaths = book.chapters.map((chapter, index) =>
    (chapter.src ?? `ch${index}.xhtml`).replace(/^\/+/, ""),
  );
  const toc: { title: string; chapter: number; anchor?: string }[] =
    book.toc ?? book.chapters.map((chapter, index) => ({ title: chapter.title, chapter: index }));
  const title = book.title || "未命名";
  const author = book.author ?? "";
  const manifest = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    ...chapterPaths.map(
      (path, index) => `<item id="c${index}" href="${escapeXml(path)}" media-type="application/xhtml+xml"/>`,
    ),
  ].join("");
  const spine = chapterPaths.map((_, index) => `<itemref idref="c${index}"/>`).join("");
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title><dc:creator>${escapeXml(author)}</dc:creator></metadata>
<manifest>${manifest}</manifest>
<spine>${spine}</spine>
</package>`;
  const links = toc
    .map((entry) => {
      const path = chapterPaths[entry.chapter] ?? chapterPaths[0] ?? "";
      const href = entry.anchor ? `${path}#${entry.anchor}` : path;
      return `<li><a href="${escapeXml(href)}">${escapeXml(entry.title)}</a></li>`;
    })
    .join("");
  const nav = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>目录</title></head>
<body><nav epub:type="toc"><ol>${links}</ol></nav></body>
</html>`;
  const entries: { name: string; data: Uint8Array }[] = [
    { name: "mimetype", data: encoder.encode("application/epub+zip") },
    {
      name: "META-INF/container.xml",
      data: encoder.encode(
        `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      ),
    },
    { name: "content.opf", data: encoder.encode(opf) },
    { name: "nav.xhtml", data: encoder.encode(nav) },
  ];
  book.chapters.forEach((chapter, index) => {
    const style = chapter.css ? `<style>${chapter.css}</style>` : "";
    const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(chapter.title)}</title>${style}</head><body>${chapter.html}</body></html>`;
    entries.push({ name: chapterPaths[index], data: encoder.encode(html) });
  });
  return zipStored(entries);
}

export function bookStorage(id: string, book: SeedBook): Record<string, string> {
  const dir = `${ROOT}/books/${id}`;
  const base = `${ROOT}/covers/${id}`;
  const temp = `${ROOT}/.seed-${id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.epub`;
  try {
    QuireContent.writeBytes(temp, buildEpub(book));
    QuireContent.removeDir(dir);
    const metaJson = QuireContent.importBook(
      dir,
      temp,
      "epub",
      book.title,
      JSON.stringify({ title: book.title, author: book.author ?? "" }),
      base,
    );
    const meta = JSON.parse(metaJson) as Record<string, unknown>;
    meta.format = book.format === "epub" ? "epub" : "txt";
    QuireContent.writeText(`${dir}/meta.json`, JSON.stringify(meta));
  } finally {
    QuireContent.removeFile(temp);
  }
  return { "quire.content.root": ROOT };
}
