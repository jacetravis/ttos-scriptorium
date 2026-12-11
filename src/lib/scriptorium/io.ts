import type { Quad } from "./types.ts";

export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new ArrayBuffer(view.byteLength);
  new Uint8Array(copy).set(view);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function sourceId(sha256: string, importOrder: number): string {
  return `src_${sha256.slice(0, 12)}_${importOrder}`;
}

export function sanitizeStem(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? "image";
  const stem = base.replace(/\.[^.]+$/, "");
  const clean = stem.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "image";
  return clean.slice(0, 60);
}

export function outputFilename(filename: string, id: string, role: string): string {
  const safeRole = role.replace(/[^A-Za-z0-9._-]+/g, "_");
  const safeId = id.replace(/[^A-Za-z0-9._-]+/g, "").slice(0, 48);
  return `${sanitizeStem(filename)}__${safeId}__${safeRole}.png`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function u16(n: number): Uint8Array {
  return new Uint8Array([n & 255, (n >>> 8) & 255]);
}
function u32(n: number): Uint8Array {
  return new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
}

/** Store-only ZIP. Paths are sanitized to a single relative segment. */
export function zipStore(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = sanitizeZipName(file.name);
    const nameBytes = new TextEncoder().encode(name);
    const crc = crc32(file.data);
    const local = concat([
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(file.data.length),
      u32(file.data.length),
      u16(nameBytes.length),
      u16(0),
      nameBytes,
      file.data,
    ]);
    parts.push(local);
    central.push(
      concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(crc),
        u32(file.data.length),
        u32(file.data.length),
        u16(nameBytes.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        nameBytes,
      ]),
    );
    offset += local.length;
  }
  const centralBlob = concat(central);
  const end = concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(files.length),
    u16(files.length),
    u32(centralBlob.length),
    u32(offset),
    u16(0),
  ]);
  return concat([...parts, centralBlob, end]);
}

export function sanitizeZipName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "file";
  const clean = base.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "") || "file";
  return clean.slice(0, 120);
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const len = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function applyOrientation(raster: { width: number; height: number; data: Uint8ClampedArray }, orientation: number): {
  raster: { width: number; height: number; data: Uint8ClampedArray };
  mapping: string;
} {
  const op = orientationOps[orientation] ?? orientationOps[1];
  if (orientation === 1 || !op.remap) {
    return { raster, mapping: "exif-1: already canonical, x right, y down" };
  }
  const { width, height, data } = raster;
  const nw = op.swap ? height : width;
  const nh = op.swap ? width : height;
  const next = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [dx, dy] = op.remap(x, y, width, height);
      const s = (y * width + x) * 4;
      const d = (dy * nw + dx) * 4;
      next[d] = data[s];
      next[d + 1] = data[s + 1];
      next[d + 2] = data[s + 2];
      next[d + 3] = data[s + 3];
    }
  }
  return {
    raster: { width: nw, height: nh, data: next },
    mapping: op.label,
  };
}

const orientationOps: Record<
  number,
  { swap: boolean; label: string; remap: ((x: number, y: number, w: number, h: number) => [number, number]) | null }
> = {
  1: { swap: false, label: "exif-1: identity", remap: null },
  2: {
    swap: false,
    label: "exif-2: mirror horizontal into canonical view",
    remap: (x, _y, w) => [w - 1 - x, _y],
  },
  3: {
    swap: false,
    label: "exif-3: rotate 180 into canonical view",
    remap: (x, y, w, h) => [w - 1 - x, h - 1 - y],
  },
  4: {
    swap: false,
    label: "exif-4: mirror vertical into canonical view",
    remap: (x, y, _w, h) => [x, h - 1 - y],
  },
  5: {
    swap: true,
    label: "exif-5: mirror horizontal then rotate 270 CW into canonical view",
    remap: (x, y, _w, h) => [y, x],
  },
  6: {
    swap: true,
    label: "exif-6: rotate 90 CW into canonical view",
    remap: (x, y, _w, h) => [h - 1 - y, x],
  },
  7: {
    swap: true,
    label: "exif-7: mirror horizontal then rotate 90 CW into canonical view",
    remap: (x, y, w, h) => [h - 1 - y, w - 1 - x],
  },
  8: {
    swap: true,
    label: "exif-8: rotate 270 CW into canonical view",
    remap: (x, y, w) => [y, w - 1 - x],
  },
};

export function quadMeanError(found: Quad, truth: Quad): { median: number; max: number; errors: number[] } {
  const errors = found.map((p, i) => Math.hypot(p.x - truth[i].x, p.y - truth[i].y));
  const sorted = errors.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { median, max: sorted[sorted.length - 1], errors };
}
