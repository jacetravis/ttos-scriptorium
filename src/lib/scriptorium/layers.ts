import { applyH, pointInPoly } from "./geometry.ts";
import type { LayerDef, Point, Quad, Raster } from "./types.ts";

/**
 * Pixel-center ownership. Regions are listed outer to inner.
 * The last region containing (x+0.5, y+0.5) owns that pixel.
 * A pixel in no region is unowned. This is a mask, not a resampling.
 */
export function ownPixels(width: number, height: number, regions: Point[][]): Int16Array {
  const owners = new Int16Array(width * height);
  owners.fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let owner = -1;
      for (let index = 0; index < regions.length; index++) {
        const region = regions[index];
        if (region.length >= 3 && pointInPoly(px, py, region)) owner = index;
      }
      owners[y * width + x] = owner;
    }
  }
  return owners;
}

/** Copy owned RGBA exactly. Every other pixel is canonical transparent black. No new samples. */
export function carveLayers(master: Raster, regions: Point[][]): Raster[] {
  const owners = ownPixels(master.width, master.height, regions);
  return regions.map((_, region) => {
    const data = new Uint8ClampedArray(master.data.length);
    for (let index = 0; index < owners.length; index++) {
      if (owners[index] !== region) continue;
      const offset = index * 4;
      data[offset] = master.data[offset];
      data[offset + 1] = master.data[offset + 1];
      data[offset + 2] = master.data[offset + 2];
      data[offset + 3] = master.data[offset + 3];
    }
    return { width: master.width, height: master.height, data };
  });
}

/** Exact copy of the one owning layer. Not source-over: unassociated partial alpha must not be multiplied again. */
export function compositePartition(layers: Raster[]): Raster {
  if (!layers.length) throw new Error("No layers to compose.");
  const { width, height } = layers[0];
  const data = new Uint8ClampedArray(width * height * 4);
  for (const layer of layers) {
    if (layer.width !== width || layer.height !== height) throw new Error("Layer canvas does not match the master.");
    for (let index = 0; index < data.length; index += 4) {
      if (layer.data[index + 3] === 0) continue;
      data[index] = layer.data[index];
      data[index + 1] = layer.data[index + 1];
      data[index + 2] = layer.data[index + 2];
      data[index + 3] = layer.data[index + 3];
    }
  }
  return { width, height, data };
}

/** Include, optionally with a hole. Unowned and subtracted pixels are canonical transparent black. */
export function carveMask(master: Raster, include: Point[], subtract: Point[] | null): Raster {
  const data = new Uint8ClampedArray(master.data.length);
  const hole = subtract && subtract.length >= 3 ? subtract : null;
  for (let y = 0; y < master.height; y++) {
    for (let x = 0; x < master.width; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      if (include.length < 3 || !pointInPoly(px, py, include)) continue;
      if (hole && pointInPoly(px, py, hole)) continue;
      const offset = (y * master.width + x) * 4;
      data[offset] = master.data[offset];
      data[offset + 1] = master.data[offset + 1];
      data[offset + 2] = master.data[offset + 2];
      data[offset + 3] = master.data[offset + 3];
    }
  }
  return { width: master.width, height: master.height, data };
}

/** Bounding box of visible pixels. The origin is where this crop sits on the shared canvas. */
export function tightCrop(raster: Raster): { raster: Raster; originX: number; originY: number } {
  let minX = raster.width;
  let minY = raster.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < raster.height; y++) {
    for (let x = 0; x < raster.width; x++) {
      if (raster.data[(y * raster.width + x) * 4 + 3] === 0) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return { raster: { width: 1, height: 1, data: new Uint8ClampedArray(4) }, originX: 0, originY: 0 };
  const width = maxX - minX + 1;
  const height = maxY - minY + 1;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const from = ((minY + y) * raster.width + minX) * 4;
    data.set(raster.data.subarray(from, from + width * 4), y * width * 4);
  }
  return { raster: { width, height, data }, originX: minX, originY: minY };
}

function mapQuad(quad: Quad, homography: number[], canvas: { x0: number; y0: number }): Point[] {
  return quad.map((point) => {
    const mapped = applyH(homography, point);
    return { x: mapped.x - canvas.x0, y: mapped.y - canvas.y0 };
  });
}

/**
 * Layer polygons for one photograph. Corners come from that photograph's observations.
 * Reference corners are not substituted when this photograph has no measurement.
 */
export function sourceLayerPolygons(input: {
  layers: LayerDef[];
  observations: Array<{ boundaryId: string; corners: Quad | null }>;
  homography: number[] | null;
  canvas: { x0: number; y0: number } | null;
}): { masks: Array<{ role: string; polygon: Point[]; subtract: Point[] | null; tight: boolean; mode: LayerDef["mode"] }>; missing: string[] } {
  const missing: string[] = [];
  const masks: Array<{ role: string; polygon: Point[]; subtract: Point[] | null; tight: boolean; mode: LayerDef["mode"] }> = [];
  const homography = input.homography;
  const canvas = input.canvas;
  for (const layer of input.layers) {
    if (!layer.enabled) continue;
    if (!homography || !canvas) {
      missing.push(`${layer.role} has no mapping on this photograph and was not exported.`);
      continue;
    }
    const include = input.observations.find((item) => item.boundaryId === layer.boundaryId)?.corners ?? null;
    if (!include) {
      missing.push(`${layer.role} has no measured boundary on this photograph and was not exported.`);
      continue;
    }
    let subtract: Point[] | null = null;
    if (layer.subtractBoundaryId) {
      const hole = input.observations.find((item) => item.boundaryId === layer.subtractBoundaryId)?.corners ?? null;
      if (!hole) {
        missing.push(`${layer.role} is missing the boundary it subtracts on this photograph.`);
        continue;
      }
      subtract = mapQuad(hole, homography, canvas);
    }
    masks.push({
      role: layer.role,
      polygon: mapQuad(include, homography, canvas),
      subtract,
      tight: !!layer.tight,
      mode: layer.mode ?? (layer.tight ? "tight" : "independent"),
    });
  }
  return { masks, missing };
}

/** Straight (unassociated) source-over. RGB is not premultiplied in storage. */
export function compositeOver(layers: Raster[]): Raster {
  if (!layers.length) throw new Error("No layers to compose.");
  const { width, height } = layers[0];
  const data = new Uint8ClampedArray(width * height * 4);
  for (const layer of layers) {
    if (layer.width !== width || layer.height !== height) throw new Error("Layer canvas does not match the master.");
    for (let index = 0; index < data.length; index += 4) {
      const srcA = layer.data[index + 3] / 255;
      if (srcA <= 0) continue;
      const dstA = data[index + 3] / 255;
      const outA = srcA + dstA * (1 - srcA);
      if (outA <= 0) continue;
      data[index] = Math.round((layer.data[index] * srcA + data[index] * dstA * (1 - srcA)) / outA);
      data[index + 1] = Math.round((layer.data[index + 1] * srcA + data[index + 1] * dstA * (1 - srcA)) / outA);
      data[index + 2] = Math.round((layer.data[index + 2] * srcA + data[index + 2] * dstA * (1 - srcA)) / outA);
      data[index + 3] = Math.round(outA * 255);
    }
  }
  return { width, height, data };
}

export function rgbaEqual(a: Raster, b: Raster): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false;
  for (let index = 0; index < a.data.length; index++) if (a.data[index] !== b.data[index]) return false;
  return true;
}

/** Sample the outer quad. Complementary means every sample is in exactly one mask. */
export function complementaryCoverage(
  outer: Point[],
  parts: Array<{ include: Point[]; subtract: Point[] | null }>,
): { covered: number; overlap: number; uncovered: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of outer) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const steps = 24;
  let covered = 0;
  let overlap = 0;
  let uncovered = 0;
  for (let y = 0; y < steps; y++) {
    for (let x = 0; x < steps; x++) {
      const px = minX + ((x + 0.5) / steps) * (maxX - minX);
      const py = minY + ((y + 0.5) / steps) * (maxY - minY);
      if (outer.length < 3 || !pointInPoly(px, py, outer)) continue;
      let owners = 0;
      for (const part of parts) {
        if (part.include.length < 3 || !pointInPoly(px, py, part.include)) continue;
        if (part.subtract && part.subtract.length >= 3 && pointInPoly(px, py, part.subtract)) continue;
        owners += 1;
      }
      if (owners === 1) covered += 1;
      else if (owners > 1) overlap += 1;
      else uncovered += 1;
    }
  }
  return { covered, overlap, uncovered };
}

/** Every visible master pixel belongs to exactly one layer. Samples are not enough. */
export function exactPartition(master: Raster, layers: Raster[]): { exact: boolean; overlap: number; missing: number; outside: number } {
  let overlap = 0;
  let missing = 0;
  let outside = 0;
  const count = master.width * master.height;
  for (let index = 0; index < count; index++) {
    const visible = master.data[index * 4 + 3] > 0;
    let owners = 0;
    for (const layer of layers) {
      if (layer.width !== master.width || layer.height !== master.height) return { exact: false, overlap, missing, outside: outside + 1 };
      if (layer.data[index * 4 + 3] > 0) owners += 1;
    }
    if (visible && owners === 0) missing += 1;
    if (visible && owners > 1) overlap += 1;
    if (!visible && owners > 0) outside += 1;
  }
  return { exact: overlap === 0 && missing === 0 && outside === 0, overlap, missing, outside };
}
