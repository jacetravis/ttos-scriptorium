import type { Raster } from "./types.ts";

/** Baseline JPEG, 4:4:4, no EXIF rotation. Encoder setting is not a visual-quality percentage. */

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

const QY = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const QC = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99];

const DC_L_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_C_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_L_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125];
const AC_C_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119];
const AC_L_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a,
  0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92,
  0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8,
  0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];
const AC_C_VALS = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6,
  0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

type Huff = { code: number; len: number };
type Tree = { symbol?: number; zero?: Tree; one?: Tree };

const COS = Array.from({ length: 8 }, (_, u) => Array.from({ length: 8 }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / 16)));

function scaleQuant(base: number[], quality: number): number[] {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  return base.map((value) => Math.min(255, Math.max(1, Math.floor((value * scale + 50) / 100))));
}

function huffMap(counts: number[], values: number[]): Map<number, Huff> {
  const map = new Map<number, Huff>();
  let code = 0;
  let index = 0;
  for (let len = 1; len <= 16; len++) {
    for (let n = 0; n < counts[len - 1]; n++) {
      map.set(values[index], { code, len });
      code += 1;
      index += 1;
    }
    code <<= 1;
  }
  return map;
}

function huffTree(counts: number[], values: number[]): Tree {
  const root: Tree = {};
  let code = 0;
  let index = 0;
  for (let len = 1; len <= 16; len++) {
    for (let n = 0; n < counts[len - 1]; n++) {
      let node = root;
      for (let bit = len - 1; bit >= 0; bit--) {
        const one = (code >> bit) & 1;
        const key = one ? "one" : "zero";
        node[key] ??= {};
        node = node[key]!;
      }
      node.symbol = values[index];
      code += 1;
      index += 1;
    }
    code <<= 1;
  }
  return root;
}

const DC_L = huffMap(DC_L_BITS, DC_VALS);
const DC_C = huffMap(DC_C_BITS, DC_VALS);
const AC_L = huffMap(AC_L_BITS, AC_L_VALS);
const AC_C = huffMap(AC_C_BITS, AC_C_VALS);
const DC_L_TREE = huffTree(DC_L_BITS, DC_VALS);
const DC_C_TREE = huffTree(DC_C_BITS, DC_VALS);
const AC_L_TREE = huffTree(AC_L_BITS, AC_L_VALS);
const AC_C_TREE = huffTree(AC_C_BITS, AC_C_VALS);

function category(value: number): number {
  let mag = Math.abs(value);
  let bits = 0;
  while (mag) {
    bits += 1;
    mag >>= 1;
  }
  return bits;
}

function amplitude(value: number, length: number): number {
  return value < 0 ? value + (1 << length) - 1 : value;
}

class Bits {
  private acc = 0;
  private n = 0;
  private buf = new Uint8Array(4096);
  private len = 0;
  private pushByte(byte: number) {
    if (this.len === this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.len++] = byte;
  }
  put(code: number, len: number) {
    if (!len) return;
    this.acc = this.acc * 2 ** len + (code & (2 ** len - 1));
    this.n += len;
    while (this.n >= 8) {
      this.n -= 8;
      const byte = Math.floor(this.acc / 2 ** this.n) & 255;
      this.acc %= 2 ** this.n;
      this.pushByte(byte);
      if (byte === 0xff) this.pushByte(0);
    }
  }
  flush() {
    if (!this.n) return;
    const pad = 2 ** (8 - this.n) - 1;
    const byte = (this.acc * 2 ** (8 - this.n) + pad) & 255;
    this.pushByte(byte);
    if (byte === 0xff) this.pushByte(0);
    this.n = 0;
    this.acc = 0;
  }
  /** Filled scan bytes only. Not a growing number list. */
  scan(): Uint8Array {
    return this.buf.subarray(0, this.len);
  }
}

function dctInto(spatial: Float64Array, out: Float64Array, tmp: Float64Array): void {
  for (let y = 0; y < 8; y++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let x = 0; x < 8; x++) sum += spatial[y * 8 + x] * COS[u][x];
      tmp[y * 8 + u] = sum;
    }
  }
  for (let v = 0; v < 8; v++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let y = 0; y < 8; y++) sum += tmp[y * 8 + u] * COS[v][y];
      const cu = u ? 1 : Math.SQRT1_2;
      const cv = v ? 1 : Math.SQRT1_2;
      out[v * 8 + u] = 0.25 * cu * cv * sum;
    }
  }
}

function dct(spatial: Float64Array): Float64Array {
  const out = new Float64Array(64);
  dctInto(spatial, out, new Float64Array(64));
  return out;
}

function idct(freq: Float64Array, tmp: Float64Array, out: Float64Array): Float64Array {
  for (let v = 0; v < 8; v++) {
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      for (let u = 0; u < 8; u++) sum += (u ? 1 : Math.SQRT1_2) * freq[v * 8 + u] * COS[u][x];
      tmp[v * 8 + x] = sum;
    }
  }
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      for (let v = 0; v < 8; v++) sum += (v ? 1 : Math.SQRT1_2) * tmp[v * 8 + x] * COS[v][y];
      out[y * 8 + x] = 0.25 * sum;
    }
  }
  return out;
}

function codeBlock(bits: Bits, freq: Float64Array, quant: number[], dc: Map<number, Huff>, ac: Map<number, Huff>, prev: number): number {
  const zz = new Array<number>(64);
  for (let i = 0; i < 64; i++) zz[i] = Math.round(freq[ZIGZAG[i]] / quant[ZIGZAG[i]]);
  const diff = zz[0] - prev;
  const dcCat = category(diff);
  const dcH = dc.get(dcCat);
  if (!dcH) throw new Error("JPEG DC category is outside the baseline table.");
  bits.put(dcH.code, dcH.len);
  if (dcCat) bits.put(amplitude(diff, dcCat), dcCat);
  let run = 0;
  for (let i = 1; i < 64; i++) {
    if (zz[i] === 0) {
      run += 1;
      continue;
    }
    while (run > 15) {
      const zrl = ac.get(0xf0);
      if (!zrl) throw new Error("JPEG ZRL code is missing.");
      bits.put(zrl.code, zrl.len);
      run -= 16;
    }
    const cat = category(zz[i]);
    const symbol = ac.get((run << 4) | cat);
    if (!symbol) throw new Error("JPEG AC code is missing.");
    bits.put(symbol.code, symbol.len);
    bits.put(amplitude(zz[i], cat), cat);
    run = 0;
  }
  if (run) {
    const eob = ac.get(0);
    if (!eob) throw new Error("JPEG end-of-block code is missing.");
    bits.put(eob.code, eob.len);
  }
  return zz[0];
}

function writeBlock(bits: Bits, spatial: Float64Array, quant: number[], dc: Map<number, Huff>, ac: Map<number, Huff>, prev: number): number {
  return codeBlock(bits, dct(spatial), quant, dc, ac, prev);
}

function marker(bytes: number[], type: number, data: number[]) {
  bytes.push(0xff, type, (data.length + 2) >> 8, (data.length + 2) & 255);
  for (let index = 0; index < data.length; index++) bytes.push(data[index]);
}

/** Header plus scan plus EOI. Large scans are copied. They are never spread into call arguments. */
export function concatJpeg(header: Uint8Array, scan: Uint8Array): Uint8Array {
  const result = new Uint8Array(header.length + scan.length + 2);
  result.set(header, 0);
  result.set(scan, header.length);
  result[result.length - 2] = 0xff;
  result[result.length - 1] = 0xd9;
  return result;
}

function quantBytes(table: number[], id: number): number[] {
  const out = [id];
  for (let i = 0; i < 64; i++) out.push(table[ZIGZAG[i]]);
  return out;
}

function dhtBytes(counts: number[], values: number[], klass: number): number[] {
  return [klass, ...counts, ...values];
}

export function jpegSignature(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** Reads SOF0 only. This does not trust the encoder's returned metadata. */
export function jpegFrameSize(bytes: Uint8Array): { width: number; height: number; components: number } {
  if (!jpegSignature(bytes)) throw new Error("Not a JPEG.");
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const type = bytes[offset + 1];
    if (type === 0xd8 || type === 0xd9 || type === 0x00) {
      offset += 2;
      continue;
    }
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (type === 0xc0) {
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
      return { width, height, components: bytes[offset + 9] };
    }
    if (type === 0xda) break;
    offset += 2 + length;
  }
  throw new Error("JPEG frame size was not found.");
}

export function encodeBaselineJpeg(raster: Raster, quality: number): Uint8Array {
  if (raster.width < 1 || raster.height < 1) throw new Error("Cannot encode an empty raster.");
  for (let i = 3; i < raster.data.length; i += 4) {
    if (raster.data[i] !== 255) throw new Error("JPEG cannot carry transparency. Nothing was encoded.");
  }
  const qy = scaleQuant(QY, quality);
  const qc = scaleQuant(QC, quality);
  const bits = new Bits();
  const mw = Math.ceil(raster.width / 8);
  const mh = Math.ceil(raster.height / 8);
  let yDc = 0;
  let cbDc = 0;
  let crDc = 0;
  const sample = (x: number, y: number, channel: number) => {
    const xx = Math.min(raster.width - 1, Math.max(0, x));
    const yy = Math.min(raster.height - 1, Math.max(0, y));
    return raster.data[(yy * raster.width + xx) * 4 + channel];
  };
  for (let by = 0; by < mh; by++) {
    for (let bx = 0; bx < mw; bx++) {
      const yb = new Float64Array(64);
      const cb = new Float64Array(64);
      const cr = new Float64Array(64);
      for (let py = 0; py < 8; py++) {
        for (let px = 0; px < 8; px++) {
          const r = sample(bx * 8 + px, by * 8 + py, 0);
          const g = sample(bx * 8 + px, by * 8 + py, 1);
          const b = sample(bx * 8 + px, by * 8 + py, 2);
          const index = py * 8 + px;
          yb[index] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          cb[index] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b - 128;
          cr[index] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b - 128;
        }
      }
      yDc = writeBlock(bits, yb, qy, DC_L, AC_L, yDc);
      cbDc = writeBlock(bits, cb, qc, DC_C, AC_C, cbDc);
      crDc = writeBlock(bits, cr, qc, DC_C, AC_C, crDc);
    }
  }
  bits.flush();
  const out: number[] = [0xff, 0xd8];
  marker(out, 0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 0, 0, 1, 0, 1, 0, 0]);
  marker(out, 0xdb, [...quantBytes(qy, 0), ...quantBytes(qc, 1)]);
  marker(out, 0xc0, [8, raster.height >> 8, raster.height & 255, raster.width >> 8, raster.width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  marker(out, 0xc4, [
    ...dhtBytes(DC_L_BITS, DC_VALS, 0x00),
    ...dhtBytes(AC_L_BITS, AC_L_VALS, 0x10),
    ...dhtBytes(DC_C_BITS, DC_VALS, 0x01),
    ...dhtBytes(AC_C_BITS, AC_C_VALS, 0x11),
  ]);
  marker(out, 0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
  const header = new Uint8Array(out.length);
  for (let index = 0; index < out.length; index++) header[index] = out[index];
  return concatJpeg(header, bits.scan());
}

class Reader {
  bit = 0;
  count = 0;
  bytes: Uint8Array;
  pos: number;
  constructor(bytes: Uint8Array, pos: number) {
    this.bytes = bytes;
    this.pos = pos;
  }
  next(): number {
    if (!this.count) {
      if (this.pos >= this.bytes.length) throw new Error("JPEG scan ended early.");
      let value = this.bytes[this.pos++];
      if (value === 0xff) {
        const marker = this.bytes[this.pos++];
        if (marker !== 0) throw new Error("JPEG scan marker interrupted the image.");
      }
      this.bit = value;
      this.count = 8;
    }
    this.count -= 1;
    return (this.bit >> this.count) & 1;
  }
  symbol(tree: Tree): number {
    let node = tree;
    for (let guard = 0; guard < 16; guard++) {
      node = this.next() ? node.one! : node.zero!;
      if (!node) throw new Error("JPEG Huffman code was not in the table.");
      if (node.symbol != null) return node.symbol;
    }
    throw new Error("JPEG Huffman code was too long.");
  }
  bits(length: number): number {
    let value = 0;
    for (let i = 0; i < length; i++) value = value * 2 + this.next();
    return value;
  }
}

function receive(magnitude: number, length: number): number {
  if (!length) return 0;
  const threshold = 1 << (length - 1);
  return magnitude < threshold ? magnitude - (1 << length) + 1 : magnitude;
}

export type DecodeProgress = { blocksDone: number; blocks: number };

export function decodeBaselineJpeg(bytes: Uint8Array, onProgress?: (progress: DecodeProgress) => void): Raster {
  const frame = jpegFrameSize(bytes);
  if (frame.components !== 3) throw new Error("Only 3-component baseline JPEG is decoded here.");
  let offset = 2;
  let scan = 0;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error("JPEG marker was not aligned.");
    while (bytes[offset + 1] === 0xff) offset += 1;
    const type = bytes[offset + 1];
    if (type === 0xd8) {
      offset += 2;
      continue;
    }
    if (type === 0xd9) break;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (type === 0xda) {
      scan = offset + 2 + length;
      break;
    }
    offset += 2 + length;
  }
  if (!scan) throw new Error("JPEG scan was missing.");
  const reader = new Reader(bytes, scan);
  const quant = readQuant(bytes);
  const work = new Float64Array(64);
  const lum = new Float64Array(64);
  const blue = new Float64Array(64);
  const red = new Float64Array(64);
  const width = frame.width;
  const height = frame.height;
  const data = new Uint8ClampedArray(width * height * 4);
  const mw = Math.ceil(width / 8);
  const mh = Math.ceil(height / 8);
  let yDc = 0;
  let cbDc = 0;
  let crDc = 0;
  for (let by = 0; by < mh; by++) {
    for (let bx = 0; bx < mw; bx++) {
      const planes = [
        readBlock(reader, DC_L_TREE, AC_L_TREE, quant[0], yDc),
        readBlock(reader, DC_C_TREE, AC_C_TREE, quant[1], cbDc),
        readBlock(reader, DC_C_TREE, AC_C_TREE, quant[1], crDc),
      ] as const;
      yDc = planes[0].dc;
      cbDc = planes[1].dc;
      crDc = planes[2].dc;
      const yPix = idct(planes[0].spatial, work, lum);
      const cbPix = idct(planes[1].spatial, work, blue);
      const crPix = idct(planes[2].spatial, work, red);
      for (let py = 0; py < 8; py++) {
        for (let px = 0; px < 8; px++) {
          const x = bx * 8 + px;
          const y = by * 8 + py;
          if (x >= width || y >= height) continue;
          const i = py * 8 + px;
          const Y = yPix[i] + 128;
          const Cb = cbPix[i] + 128;
          const Cr = crPix[i] + 128;
          const r = Y + 1.402 * (Cr - 128);
          const g = Y - 0.344136 * (Cb - 128) - 0.714136 * (Cr - 128);
          const b = Y + 1.772 * (Cb - 128);
          const o = (y * width + x) * 4;
          data[o] = clamp(r);
          data[o + 1] = clamp(g);
          data[o + 2] = clamp(b);
          data[o + 3] = 255;
        }
      }
      const done = by * mw + bx + 1;
      if (onProgress && (done === mw * mh || done % 256 === 0)) onProgress({ blocksDone: done, blocks: mw * mh });
    }
  }
  return { width, height, data };
}

function readQuant(bytes: Uint8Array): [number[], number[]] {
  const tables: number[][] = [[], []];
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    while (bytes[offset + 1] === 0xff) offset += 1;
    const type = bytes[offset + 1];
    if (type === 0xda || type === 0xd9) break;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (type === 0xdb) {
      let cursor = offset + 4;
      const end = offset + 2 + length;
      while (cursor < end) {
        const id = bytes[cursor] & 15;
        const precision = bytes[cursor] >> 4;
        if (precision !== 0) throw new Error("16-bit JPEG quant tables are not used.");
        cursor += 1;
        const natural = new Array<number>(64);
        for (let i = 0; i < 64; i++) natural[ZIGZAG[i]] = bytes[cursor++];
        tables[id] = natural;
      }
    }
    offset += 2 + length;
  }
  if (tables[0].length !== 64 || tables[1].length !== 64) throw new Error("JPEG quant tables were incomplete.");
  return [tables[0], tables[1]];
}

function readBlock(reader: Reader, dcTree: Tree, acTree: Tree, quant: number[], prev: number): { spatial: Float64Array; dc: number } {
  const zz = new Array<number>(64).fill(0);
  const dcCat = reader.symbol(dcTree);
  const dc = prev + receive(dcCat ? reader.bits(dcCat) : 0, dcCat);
  zz[0] = dc;
  let index = 1;
  while (index < 64) {
    const symbol = reader.symbol(acTree);
    if (symbol === 0) break;
    if (symbol === 0xf0) {
      index += 16;
      continue;
    }
    index += symbol >> 4;
    const cat = symbol & 15;
    if (index < 64) zz[index] = receive(reader.bits(cat), cat);
    index += 1;
  }
  const freq = new Float64Array(64);
  for (let i = 0; i < 64; i++) freq[ZIGZAG[i]] = zz[i] * quant[ZIGZAG[i]];
  return { spatial: freq, dc };
}

function clamp(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function meanAbsRgb(source: Raster, decoded: Raster): number {
  if (source.width !== decoded.width || source.height !== decoded.height) throw new Error("Fidelity rasters differ in size.");
  let sum = 0;
  const pixels = source.width * source.height;
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    sum += Math.abs(source.data[o] - decoded.data[o]) + Math.abs(source.data[o + 1] - decoded.data[o + 1]) + Math.abs(source.data[o + 2] - decoded.data[o + 2]);
  }
  return sum / (pixels * 3);
}

export function contrastEnergy(raster: Raster): number {
  let sum = 0;
  let count = 0;
  for (let y = 0; y < raster.height; y++) {
    for (let x = 0; x < raster.width - 1; x++) {
      const a = (y * raster.width + x) * 4;
      const b = a + 4;
      sum += Math.abs(raster.data[a] - raster.data[b]) + Math.abs(raster.data[a + 1] - raster.data[b + 1]) + Math.abs(raster.data[a + 2] - raster.data[b + 2]);
      count += 1;
    }
  }
  return count ? sum / count : 0;
}

export type JpegAttempt = {
  setting: number;
  encodeMs: number;
  decodeMs: number;
  bytes: number;
  meanAbs: number;
  held: boolean;
  accepted: boolean;
};

export type JpegEncoding = {
  bytes: Uint8Array;
  setting: number;
  chroma: "4:4:4";
  withinPreferredBudget: boolean;
  meanAbs: number;
  note: string;
  /** Forward color conversion and DCT, done once for the whole ladder. */
  forwardMs: number;
  attempts: JpegAttempt[];
  worker?: import("./stall-trace.ts").WorkerObservation;
};

const LADDER = [92, 86, 80, 74, 68];

function forwardPlanes(raster: Raster): Float64Array {
  const mw = Math.ceil(raster.width / 8);
  const mh = Math.ceil(raster.height / 8);
  const planes = new Float64Array(mw * mh * 192);
  const yb = new Float64Array(64);
  const cb = new Float64Array(64);
  const cr = new Float64Array(64);
  const tmp = new Float64Array(64);
  const freq = new Float64Array(64);
  const sample = (x: number, y: number, channel: number) => {
    const xx = Math.min(raster.width - 1, Math.max(0, x));
    const yy = Math.min(raster.height - 1, Math.max(0, y));
    return raster.data[(yy * raster.width + xx) * 4 + channel];
  };
  let offset = 0;
  for (let by = 0; by < mh; by++) {
    for (let bx = 0; bx < mw; bx++) {
      for (let py = 0; py < 8; py++) {
        for (let px = 0; px < 8; px++) {
          const r = sample(bx * 8 + px, by * 8 + py, 0);
          const g = sample(bx * 8 + px, by * 8 + py, 1);
          const b = sample(bx * 8 + px, by * 8 + py, 2);
          const index = py * 8 + px;
          yb[index] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          cb[index] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b - 128;
          cr[index] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b - 128;
        }
      }
      dctInto(yb, freq, tmp);
      planes.set(freq, offset);
      offset += 64;
      dctInto(cb, freq, tmp);
      planes.set(freq, offset);
      offset += 64;
      dctInto(cr, freq, tmp);
      planes.set(freq, offset);
      offset += 64;
    }
  }
  return planes;
}

function jpegHeader(width: number, height: number, qy: number[], qc: number[]): Uint8Array {
  const out: number[] = [0xff, 0xd8];
  marker(out, 0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 0, 0, 1, 0, 1, 0, 0]);
  marker(out, 0xdb, [...quantBytes(qy, 0), ...quantBytes(qc, 1)]);
  marker(out, 0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  marker(out, 0xc4, [
    ...dhtBytes(DC_L_BITS, DC_VALS, 0x00),
    ...dhtBytes(AC_L_BITS, AC_L_VALS, 0x10),
    ...dhtBytes(DC_C_BITS, DC_VALS, 0x01),
    ...dhtBytes(AC_C_BITS, AC_C_VALS, 0x11),
  ]);
  marker(out, 0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
  const header = new Uint8Array(out.length);
  for (let index = 0; index < out.length; index++) header[index] = out[index];
  return header;
}

function encodeFromPlanes(width: number, height: number, planes: Float64Array, quality: number): Uint8Array {
  const qy = scaleQuant(QY, quality);
  const qc = scaleQuant(QC, quality);
  const bits = new Bits();
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
  let yDc = 0;
  let cbDc = 0;
  let crDc = 0;
  for (let block = 0; block < blocks; block++) {
    const origin = block * 192;
    yDc = codeBlock(bits, planes.subarray(origin, origin + 64), qy, DC_L, AC_L, yDc);
    cbDc = codeBlock(bits, planes.subarray(origin + 64, origin + 128), qc, DC_C, AC_C, cbDc);
    crDc = codeBlock(bits, planes.subarray(origin + 128, origin + 192), qc, DC_C, AC_C, crDc);
  }
  bits.flush();
  return concatJpeg(jpegHeader(width, height, qy, qc), bits.scan());
}

/**
 * Starts at a high encoder setting and steps down only while the preferred byte ceiling is missed
 * and the decoded raster still keeps color and contrast. Dimensions are never changed here.
 * The forward transform is computed once and reused for every setting.
 */
export function encodeJpegForBudget(
  raster: Raster,
  budget: { min: number; max: number } | null,
  onDecodeProgress?: (setting: number, progress: DecodeProgress) => void,
): JpegEncoding {
  if (raster.width < 1 || raster.height < 1) throw new Error("Cannot encode an empty raster.");
  for (let i = 3; i < raster.data.length; i += 4) {
    if (raster.data[i] !== 255) throw new Error("JPEG cannot carry transparency. Nothing was encoded.");
  }
  const sourceEnergy = contrastEnergy(raster);
  const forwardStarted = performance.now();
  const planes = forwardPlanes(raster);
  const forwardMs = performance.now() - forwardStarted;
  let chosen: JpegEncoding | null = null;
  const attempts: JpegAttempt[] = [];
  for (const setting of LADDER) {
    const encodeStarted = performance.now();
    const bytes = encodeFromPlanes(raster.width, raster.height, planes, setting);
    const encodeMs = performance.now() - encodeStarted;
    const decodeStarted = performance.now();
    const decoded = decodeBaselineJpeg(bytes, onDecodeProgress ? (progress) => onDecodeProgress(setting, progress) : undefined);
    const decodeMs = performance.now() - decodeStarted;
    const meanAbs = meanAbsRgb(raster, decoded);
    const energy = contrastEnergy(decoded);
    const contrastHeld = sourceEnergy < 24 || energy >= sourceEnergy * 0.7;
    const held = meanAbs <= 8 && contrastHeld;
    const over = !!budget && bytes.length > budget.max;
    const accepted = held && !over;
    attempts.push({ setting, encodeMs, decodeMs, bytes: bytes.length, meanAbs, held, accepted });
    const note = !budget
      ? `Encoder setting ${setting}, 4:4:4. This is not a visual-quality percentage.`
      : bytes.length < budget.min
        ? `Encoded under the preferred range at setting ${setting} without discarding detail to fill it.`
        : over
          ? `Preferred byte range was exceeded at setting ${setting} so detail would not be crushed. 4:4:4. Not a visual-quality percentage.`
          : `Encoder setting ${setting}, 4:4:4, inside the preferred byte range. Not a visual-quality percentage.`;
    if (!held) break;
    chosen = { bytes, setting, chroma: "4:4:4", withinPreferredBudget: !budget || bytes.length <= budget.max, meanAbs, note, forwardMs, attempts };
    if (!over) break;
  }
  if (!chosen) throw new Error("JPEG encoding did not preserve the corrected raster. Nothing was substituted.");
  if (budget && chosen.bytes.length > budget.max) chosen.withinPreferredBudget = false;
  chosen.attempts = attempts;
  chosen.forwardMs = forwardMs;
  return chosen;
}
