// A raw DEFLATE (RFC 1951) decompressor, enough for the entries of an EPUB's
// ZIP container. No WebAssembly, no platform APIs: the bytes go in, the bytes
// come out.

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67,
  83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5,
  5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769,
  1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11,
  11, 12, 12, 13, 13,
];

interface Huffman {
  count: Int32Array;
  symbol: Uint16Array;
}

function buildHuffman(lengths: ArrayLike<number>, n: number): Huffman {
  const count = new Int32Array(16);
  for (let i = 0; i < n; i++) count[lengths[i]]++;
  count[0] = 0;
  const offs = new Int32Array(16);
  for (let len = 1; len < 15; len++) offs[len + 1] = offs[len] + count[len];
  const symbol = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const len = lengths[i];
    if (len !== 0) symbol[offs[len]++] = i;
  }
  return { count, symbol };
}

const FIXED_LIT_LENGTHS = new Uint8Array(288);
for (let i = 0; i < 144; i++) FIXED_LIT_LENGTHS[i] = 8;
for (let i = 144; i < 256; i++) FIXED_LIT_LENGTHS[i] = 9;
for (let i = 256; i < 280; i++) FIXED_LIT_LENGTHS[i] = 7;
for (let i = 280; i < 288; i++) FIXED_LIT_LENGTHS[i] = 8;
const FIXED_LIT = buildHuffman(FIXED_LIT_LENGTHS, 288);
const FIXED_DIST = buildHuffman(new Uint8Array(30).fill(5), 30);

const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Decompresses a raw DEFLATE stream (`deflate` without its zlib wrapper). */
export function inflateRaw(data: Uint8Array): Uint8Array {
  let pos = 0;
  let bitBuf = 0;
  let bitCnt = 0;

  let out = new Uint8Array(Math.max(1024, Math.min(data.length * 5, 1 << 20)));
  let outLen = 0;

  function ensure(extra: number): void {
    const need = outLen + extra;
    if (need <= out.length) return;
    let cap = out.length || 1024;
    while (cap < need) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(out.subarray(0, outLen));
    out = next;
  }

  function readBits(n: number): number {
    while (bitCnt < n) {
      if (pos >= data.length) throw new Error("inflate: unexpected end of data");
      bitBuf |= data[pos++] << bitCnt;
      bitCnt += 8;
    }
    const value = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return value;
  }

  function decode(h: Huffman): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 15; len++) {
      code |= readBits(1);
      const count = h.count[len];
      if (code - first < count) return h.symbol[index + (code - first)];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error("inflate: invalid Huffman code");
  }

  function inflateBlock(lit: Huffman, dist: Huffman): void {
    for (;;) {
      const sym = decode(lit);
      if (sym < 256) {
        ensure(1);
        out[outLen++] = sym;
      } else if (sym === 256) {
        return;
      } else {
        const li = sym - 257;
        if (li >= LEN_BASE.length) throw new Error("inflate: invalid length code");
        const len = LEN_BASE[li] + readBits(LEN_EXTRA[li]);
        const di = decode(dist);
        if (di >= DIST_BASE.length) throw new Error("inflate: invalid distance code");
        const distance = DIST_BASE[di] + readBits(DIST_EXTRA[di]);
        if (distance > outLen) throw new Error("inflate: distance beyond output");
        ensure(len);
        let from = outLen - distance;
        for (let i = 0; i < len; i++) out[outLen++] = out[from++];
      }
    }
  }

  let final = 0;
  while (!final) {
    final = readBits(1);
    const type = readBits(2);
    if (type === 0) {
      // Stored: drop to a byte boundary and copy the literal bytes.
      bitBuf = 0;
      bitCnt = 0;
      if (pos + 4 > data.length) throw new Error("inflate: truncated stored block");
      const len = data[pos] | (data[pos + 1] << 8);
      const nlen = data[pos + 2] | (data[pos + 3] << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen) throw new Error("inflate: stored block length mismatch");
      if (pos + len > data.length) throw new Error("inflate: truncated stored block");
      ensure(len);
      out.set(data.subarray(pos, pos + len), outLen);
      outLen += len;
      pos += len;
    } else if (type === 1) {
      inflateBlock(FIXED_LIT, FIXED_DIST);
    } else if (type === 2) {
      const hlit = readBits(5) + 257;
      const hdist = readBits(5) + 1;
      const hclen = readBits(4) + 4;
      const clenLengths = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) clenLengths[CLEN_ORDER[i]] = readBits(3);
      const clen = buildHuffman(clenLengths, 19);
      const lengths = new Uint8Array(hlit + hdist);
      let i = 0;
      while (i < hlit + hdist) {
        const sym = decode(clen);
        if (sym < 16) {
          lengths[i++] = sym;
        } else if (sym === 16) {
          if (i === 0) throw new Error("inflate: repeat with no previous length");
          const prev = lengths[i - 1];
          const repeat = 3 + readBits(2);
          for (let j = 0; j < repeat && i < lengths.length; j++) lengths[i++] = prev;
        } else if (sym === 17) {
          const repeat = 3 + readBits(3);
          i += repeat;
        } else if (sym === 18) {
          const repeat = 11 + readBits(7);
          i += repeat;
        } else {
          throw new Error("inflate: invalid code length code");
        }
      }
      if (i > lengths.length) throw new Error("inflate: code lengths overflow");
      const lit = buildHuffman(lengths, hlit);
      const distLengths = lengths.subarray(hlit);
      const dist = buildHuffman(distLengths, hdist);
      inflateBlock(lit, dist);
    } else {
      throw new Error("inflate: invalid block type");
    }
  }

  return out.subarray(0, outLen);
}
