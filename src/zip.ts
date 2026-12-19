// A ZIP reader for the entries of an EPUB: the central directory, local
// headers and stored or deflated entries. ZIP64 and encrypted archives are
// not supported (EPUB does not use them).

import { inflateRaw } from "./inflate";

/** Decompresses a raw DEFLATE stream. */
export type Inflate = (data: Uint8Array) => Promise<Uint8Array>;

let platform: Inflate | null = null;

/**
 * The platform's DEFLATE: native `zlib` on the native hosts, the browser's
 * `DecompressionStream` on the web, and the TypeScript decoder as the last
 * resort. Both platform paths are one to two orders of magnitude faster.
 */
export async function loadInflate(): Promise<Inflate> {
  if (platform) return platform;
  try {
    // a variable, so bundlers leave the import to the platform
    const specifier = "zlib";
    const zlib: any = await import(specifier);
    if (typeof zlib.inflateRawSync === "function") {
      const sync = (data: Uint8Array) => zlib.inflateRawSync(data);
      platform = async (data) => sync(data);
      return platform;
    }
  } catch {
    // no zlib here: the web may have DecompressionStream
  }

  const Stream = (globalThis as { DecompressionStream?: new (format: string) => unknown })
    .DecompressionStream;
  if (typeof Stream === "function") {
    platform = async (data) => {
      const BlobCtor = (globalThis as any).Blob;
      const ResponseCtor = (globalThis as any).Response;
      const compressed = new BlobCtor([data]);
      const stream = compressed.stream().pipeThrough(new Stream("deflate-raw"));
      return new Uint8Array(await new ResponseCtor(stream).arrayBuffer());
    };
    return platform;
  }

  platform = async (data) => inflateRaw(data);
  return platform;
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

const utf8 = new TextDecoder("utf-8");

export class ZipFile {
  private readonly data: Uint8Array;
  private readonly entries = new Map<string, ZipEntry>();
  private readonly lower = new Map<string, ZipEntry>();
  private readonly cache = new Map<string, Uint8Array>();

  constructor(
    data: Uint8Array,
    private readonly inflate: Inflate = async (raw) => inflateRaw(raw),
  ) {
    this.data = data;
    this.parse();
  }

  names(): string[] {
    return Array.from(this.entries.keys());
  }

  has(name: string): boolean {
    return this.find(name) !== null;
  }

  async read(name: string): Promise<Uint8Array | null> {
    const entry = this.find(name);
    if (!entry) return null;
    const cached = this.cache.get(entry.name);
    if (cached) return cached;

    const d = this.data;
    if (entry.offset + 30 > d.length) return null;
    if (u32(d, entry.offset) !== LOCAL_SIG) return null;
    const nameLen = u16(d, entry.offset + 26);
    const extraLen = u16(d, entry.offset + 28);
    const start = entry.offset + 30 + nameLen + extraLen;
    if (start > d.length) return null;
    const raw = d.subarray(start, Math.min(d.length, start + entry.compressedSize));

    let bytes: Uint8Array;
    if (entry.method === 0) {
      bytes = raw;
    } else if (entry.method === 8) {
      bytes = await this.inflate(raw);
    } else {
      throw new Error(`不支持的压缩方式：${entry.method}`);
    }
    this.cache.set(entry.name, bytes);
    return bytes;
  }

  async readText(name: string): Promise<string | null> {
    const bytes = await this.read(name);
    return bytes ? utf8.decode(bytes) : null;
  }

  /** The entry for `name`, exact first, then by decoded path and case-insensitive name. */
  find(name: string): ZipEntry | null {
    const clean = name.replace(/^\.?\//, "");
    const exact = this.entries.get(clean) ?? this.entries.get(name);
    if (exact) return exact;

    let decoded = clean;
    try {
      decoded = decodeURIComponent(clean);
    } catch {
      // keep it as it is
    }
    const byDecoded = this.entries.get(decoded);
    if (byDecoded) return byDecoded;
    return this.lower.get(decoded.toLowerCase()) ?? null;
  }

  private parse(): void {
    const d = this.data;
    if (d.length < 22) throw new Error("不是有效的 EPUB（文件太小）");

    let eocd = -1;
    const lowest = Math.max(0, d.length - 22 - 0xffff);
    for (let i = d.length - 22; i >= lowest; i--) {
      if (u32(d, i) === EOCD_SIG) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("不是有效的 EPUB（缺少 ZIP 目录）");

    const total = u16(d, eocd + 10);
    const cdSize = u32(d, eocd + 12);
    const cdOffset = u32(d, eocd + 16);
    if (cdOffset === 0xffffffff || total === 0xffff) {
      throw new Error("暂不支持 ZIP64 格式的 EPUB");
    }

    // Some files were saved with bytes prepended (a multipart form wrapper,
    // for instance): the central directory and local headers have no prefix
    // in their offsets, so shift every offset by where the directory really is.
    let p = cdOffset;
    let delta = 0;
    const expected = eocd - cdSize;
    if (expected >= 0 && u32(d, expected) === CENTRAL_SIG && expected !== cdOffset) {
      p = expected;
      delta = expected - cdOffset;
    }
    for (let i = 0; i < total; i++) {
      if (p + 46 > d.length || u32(d, p) !== CENTRAL_SIG) break;
      const method = u16(d, p + 10);
      const compressedSize = u32(d, p + 20);
      const size = u32(d, p + 24);
      const nameLen = u16(d, p + 28);
      const extraLen = u16(d, p + 30);
      const commentLen = u16(d, p + 32);
      const offset = u32(d, p + 42) + delta;
      const nameStart = p + 46;
      const name = utf8.decode(d.subarray(nameStart, nameStart + nameLen)).replace(/^\.?\//, "");
      const entry: ZipEntry = { name, method, compressedSize, size, offset };
      this.entries.set(name, entry);
      this.lower.set(name.toLowerCase(), entry);
      p = nameStart + nameLen + extraLen + commentLen;
    }

    if (this.entries.size === 0) throw new Error("不是有效的 EPUB（没有内容）");
  }
}

function u16(d: Uint8Array, at: number): number {
  return d[at] | (d[at + 1] << 8);
}

function u32(d: Uint8Array, at: number): number {
  return (d[at] | (d[at + 1] << 8) | (d[at + 2] << 16) | (d[at + 3] << 24)) >>> 0;
}
