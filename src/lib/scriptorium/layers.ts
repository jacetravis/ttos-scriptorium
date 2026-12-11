import { pointInPoly } from "./geometry.ts";
import type { Point, Raster } from "./types.ts";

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

/** Unassociated source-over. Disjoint owners reproduce the master because only one layer has alpha. */
export function compositeOver(layers: Raster[]): Raster {
  if (!layers.length) throw new Error("No layers to compose.");
  const { width, height } = layers[0];
  const data = new Uint8ClampedArray(width * height * 4);
  for (const layer of layers) {
    if (layer.width !== width || layer.height !== height) throw new Error("Layer canvas does not match the master.");
    for (let index = 0; index < data.length; index += 4) {
      const alpha = layer.data[index + 3] / 255;
      if (alpha <= 0) continue;
      const keep = 1 - alpha;
      data[index] = Math.round(layer.data[index] * alpha + data[index] * keep);
      data[index + 1] = Math.round(layer.data[index + 1] * alpha + data[index + 1] * keep);
      data[index + 2] = Math.round(layer.data[index + 2] * alpha + data[index + 2] * keep);
      data[index + 3] = Math.round(layer.data[index + 3] + data[index + 3] * keep);
    }
  }
  return { width, height, data };
}

export function rgbaEqual(a: Raster, b: Raster): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false;
  for (let index = 0; index < a.data.length; index++) if (a.data[index] !== b.data[index]) return false;
  return true;
}
