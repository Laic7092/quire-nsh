// Intrinsic image metadata read once at import and stable resource keys used
// by chapters to refer to extracted images.

/** A stable name for an image path, so the same picture is kept once. */
export function imageKey(path: string): string {
  let hash = 2166136261;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 16777619);
  const extension = (path.split(".").pop() ?? "img").toLowerCase();
  return `${(hash >>> 0).toString(36)}-${path.length}.${extension}`;
}

export function svgDimensions(svg: string): { width: number; height: number } | null {
  const open = svg.match(/<svg\b[^>]*>/i);
  if (!open) return null;
  const attr = (text: string, name: string): string | null => {
    const match = text.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    return match ? (match[2] ?? match[3] ?? match[4] ?? "") : null;
  };
  const widthAttr = attr(open[0], "width");
  const heightAttr = attr(open[0], "height");
  const viewBox = attr(open[0], "viewBox");
  const num = (value: string | null) => {
    if (!value) return null;
    const match = value.match(/^\s*([+-]?\d*\.?\d+)(px|pt)?\s*$/i);
    if (!match) return null;
    const n = Number(match[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  let width = num(widthAttr);
  let height = num(heightAttr);
  if ((!width || !height) && viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      if (!width && !height) {
        width = parts[2];
        height = parts[3];
      } else if (!width && height) width = height * (parts[2] / parts[3]);
      else if (width && !height) height = width * (parts[3] / parts[2]);
    }
  }
  return width && height ? { width: Math.round(width), height: Math.round(height) } : null;
}

export function imageDimensions(bytes: Uint8Array, mime: string): { width: number; height: number } | null {
  const m = mime.toLowerCase();
  if (m === "image/png" && bytes.length >= 24) {
    const width = readU32(bytes, 16);
    const height = readU32(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (m === "image/gif" && bytes.length >= 10) {
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (m === "image/jpeg") {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const length = (bytes[i + 2] << 8) | bytes[i + 3];
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (i + 8 < bytes.length) {
          const height = (bytes[i + 5] << 8) | bytes[i + 6];
          const width = (bytes[i + 7] << 8) | bytes[i + 8];
          return width > 0 && height > 0 ? { width, height } : null;
        }
      }
      if (length < 2) break;
      i += 2 + length;
    }
    return null;
  }
  if (m === "image/webp" && bytes.length >= 30) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (chunk === "VP8 ") {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }
  if (m === "image/svg+xml") {
    try {
      return svgDimensions(new TextDecoder().decode(bytes));
    } catch {
      return null;
    }
  }
  if (m === "image/bmp" && bytes.length >= 26) {
    const width = bytes[18] | (bytes[19] << 8) | (bytes[20] << 16) | (bytes[21] << 24);
    const heightRaw = bytes[22] | (bytes[23] << 8) | (bytes[24] << 16) | (bytes[25] << 24);
    const height = Math.abs(heightRaw);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

function readU32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}
