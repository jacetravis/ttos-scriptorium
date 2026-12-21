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

export function crc32(data: Uint8Array): number {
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

/** Store-only ZIP. Pass finalized: true only after every path was claimed. A finalized name that is unsafe or duplicated is rejected instead of renamed. */
export function zipStore(files: Array<{ name: string; data: Uint8Array }>, options?: { finalized?: boolean }): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const used = new Set<string>();
  for (const file of files) {
    let name: string;
    if (options?.finalized) {
      if (sanitizeZipName(file.name) !== file.name) throw new Error(`Unsafe archive path: ${file.name}`);
      const key = file.name.toLowerCase();
      if (used.has(key)) throw new Error(`Duplicate archive path: ${file.name}`);
      used.add(key);
      name = file.name;
    } else {
      name = claimArchivePath(used, file.name);
    }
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

const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

function cleanPathSegment(part: string): string {
  const clean = part.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").replace(/^\.+$/, "") || "file";
  return (RESERVED_NAME.test(clean) ? `_${clean}` : clean).slice(0, 80);
}

/** One optional role directory, then a file name. Traversal, reserved names, and empty segments are removed. */
export function sanitizeZipName(name: string): string {
  const raw = name.split(/[/\\]/).filter(Boolean);
  const traversed = raw.some((part) => part === "." || part === "..");
  const safe = raw.filter((part) => part !== "." && part !== "..");
  const kept = traversed || safe.length < 2 ? safe.slice(-1) : safe.slice(-2);
  const clean = (kept.length ? kept : ["file"]).map(cleanPathSegment);
  return clean.join("/").slice(0, 160);
}

/** Case-insensitive unique path. Sanitizes first. */
export function claimArchivePath(used: Set<string>, name: string): string {
  const safe = sanitizeZipName(name);
  const key = (value: string) => value.toLowerCase();
  if (!used.has(key(safe))) {
    used.add(key(safe));
    return safe;
  }
  const slash = safe.lastIndexOf("/");
  const dir = slash >= 0 ? safe.slice(0, slash + 1) : "";
  const file = slash >= 0 ? safe.slice(slash + 1) : safe;
  const dot = file.lastIndexOf(".");
  const stem = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : "";
  let index = 2;
  let next = `${dir}${stem}-${index}${ext}`;
  while (used.has(key(next))) {
    index += 1;
    next = `${dir}${stem}-${index}${ext}`;
  }
  used.add(key(next));
  return next;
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

export const ORIENTATION_PIPELINE = "scriptorium-orient-2";

/** Quarter-turns clockwise. 1 → EXIF 6, 2 → EXIF 3, 3 → EXIF 8. */
export function exifForViewTurns(turns: 0 | 1 | 2 | 3): number {
  return [1, 6, 3, 8][turns] ?? 1;
}

export function exifSwapsAxes(orientation: number): boolean {
  return orientation >= 5 && orientation <= 8;
}

/** JPEG SOF or PNG IHDR size. This is the stored raster, before EXIF orientation. */
export function storedRasterSize(bytes: ArrayBuffer | Uint8Array): { width: number; height: number } | null {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u.length >= 24 && u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) {
    const width = (u[16] << 24) | (u[17] << 16) | (u[18] << 8) | u[19];
    const height = (u[20] << 24) | (u[21] << 16) | (u[22] << 8) | u[23];
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (u.length < 4 || u[0] !== 0xff || u[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < u.length) {
    if (u[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = u[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }
    const length = (u[i + 2] << 8) | u[i + 3];
    if (length < 2 || i + 2 + length > u.length) return null;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = (u[i + 5] << 8) | u[i + 6];
      const width = (u[i + 7] << 8) | u[i + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + length;
  }
  return null;
}

/** Above this, the photograph is refused before a bitmap is created. Creating it can close the page. */
export const MAX_RASTER_PIXELS = 18_000_000;

export function oversizedRasterMessage(width: number, height: number): string | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  if (width * height <= MAX_RASTER_PIXELS) return null;
  return `This photograph is ${Math.round(width)}×${Math.round(height)}, over 18 megapixels. It was not opened. The workspace was left in place.`;
}

export type OrientationDecision = {
  /** Apply our EXIF remap to the chosen pixels. False when the decoder already did. */
  apply: boolean;
  source: "none" | "auto";
  /** Empty when applyOrientation supplies the mapping string. */
  mapping: string;
};

/**
 * One orientation, never two.
 * `none` is a decode that ignored EXIF. `auto` is the browser default,
 * which Android Chrome already rotates. The old fallback rotated that bitmap again.
 */
export function decideOrientation(input: {
  orientation: number;
  stored: { width: number; height: number } | null;
  none: { width: number; height: number } | null;
  auto: { width: number; height: number } | null;
  pixelsDiffer: boolean | null;
}): OrientationDecision {
  const orientation = input.orientation >= 1 && input.orientation <= 8 ? input.orientation : 1;
  if (orientation === 1) {
    return {
      apply: false,
      source: input.none ? "none" : "auto",
      mapping: "exif-1: already canonical, x right, y down",
    };
  }
  const swaps = exifSwapsAxes(orientation);
  const { stored, none, auto } = input;
  const same = (a: { width: number; height: number } | null, w: number, h: number) => !!a && a.width === w && a.height === h;
  const noneStored = !!stored && same(none, stored.width, stored.height);
  const noneSwapped = !!stored && swaps && same(none, stored.height, stored.width);
  const autoSwapped = !!stored && swaps && same(auto, stored.height, stored.width);
  const autoStored = !!stored && same(auto, stored.width, stored.height);

  if (none && noneStored && !noneSwapped) {
    return { apply: true, source: "none", mapping: "" };
  }
  if (none && noneSwapped) {
    return {
      apply: false,
      source: "none",
      mapping: `exif-${orientation}: browser ignored imageOrientation none and already rotated; not applied again`,
    };
  }
  if (none && auto && !swaps && input.pixelsDiffer === true) {
    return { apply: true, source: "none", mapping: "" };
  }
  if (none && auto && input.pixelsDiffer === false) {
    return {
      apply: false,
      source: "auto",
      mapping: `exif-${orientation}: both decodes match, so the browser already applied orientation; not applied again`,
    };
  }
  if (!none && auto && swaps && autoSwapped) {
    return {
      apply: false,
      source: "auto",
      mapping: `exif-${orientation}: fallback decode was already oriented; not applied again`,
    };
  }
  if (!none && auto && swaps && autoStored) {
    return { apply: true, source: "auto", mapping: "" };
  }
  if (!none && auto && !swaps) {
    return {
      apply: false,
      source: "auto",
      mapping: `exif-${orientation}: only an auto decode was available; not applied a second time`,
    };
  }
  if (none) return { apply: true, source: "none", mapping: "" };
  return {
    apply: false,
    source: "auto",
    mapping: `exif-${orientation}: orientation left unchanged`,
  };
}

/** Drop saved corners when a restored decode no longer matches the ledger frame. */
export function restoredGeometryIsStale(
  source: { width: number; height: number; orientationPipeline?: string; exifOrientation?: number },
  decoded: { width: number; height: number },
): boolean {
  if (source.width !== decoded.width || source.height !== decoded.height) return true;
  if (source.orientationPipeline === ORIENTATION_PIPELINE) return false;
  return (source.exifOrientation ?? 1) !== 1;
}
