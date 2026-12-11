import exifr from "exifr";
import { applyOrientation, decideOrientation, storedRasterSize } from "./io.ts";
import type { Raster } from "./types.ts";

const MAX_BYTES = 40 * 1024 * 1024;
const MAX_PIXELS = 18_000_000;

async function readBitmap(blob: Blob, imageOrientation: "none" | "from-image"): Promise<Raster | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation });
  } catch {
    return null;
  }
  try {
    if (bitmap.width * bitmap.height > MAX_PIXELS) throw new Error("That image is over 18 megapixels.");
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    const image = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: image.width, height: image.height, data: image.data };
  } finally {
    bitmap.close();
  }
}

function pixelsDiffer(a: Raster, b: Raster): boolean {
  if (a.width !== b.width || a.height !== b.height) return true;
  const spots = [0, Math.floor((a.width * a.height) / 2), a.width * a.height - 1];
  for (const index of spots) {
    const o = index * 4;
    if (a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1] || a.data[o + 2] !== b.data[o + 2]) return true;
  }
  return false;
}

export async function decodeOriginal(bytes: ArrayBuffer): Promise<{
  raster: Raster;
  exifOrientation: number;
  orientationMapping: string;
}> {
  if (bytes.byteLength > MAX_BYTES) throw new Error("That file is over 40 MB.");
  let orientation = 1;
  try {
    const value = await exifr.orientation(bytes);
    if (typeof value === "number" && value >= 1 && value <= 8) orientation = value;
  } catch {
    orientation = 1;
  }
  const blob = new Blob([bytes]);
  const stored = storedRasterSize(bytes);
  const none = await readBitmap(blob, "none");
  const needsAuto = orientation !== 1 && (!none || !stored || (orientation >= 2 && orientation <= 4));
  const auto = needsAuto || !none ? await readBitmap(blob, "from-image") : null;
  if (!none && !auto) throw new Error("Could not read pixels.");
  const decision = decideOrientation({
    orientation,
    stored,
    none: none ? { width: none.width, height: none.height } : null,
    auto: auto ? { width: auto.width, height: auto.height } : null,
    pixelsDiffer: none && auto ? pixelsDiffer(none, auto) : null,
  });
  const chosen = decision.source === "none" ? none : auto;
  if (!chosen) throw new Error("Could not read pixels.");
  if (chosen.width * chosen.height > MAX_PIXELS) throw new Error("That image is over 18 megapixels.");
  if (!decision.apply) {
    return { raster: chosen, exifOrientation: orientation, orientationMapping: decision.mapping };
  }
  const oriented = applyOrientation(chosen, orientation);
  return {
    raster: oriented.raster,
    exifOrientation: orientation,
    orientationMapping: oriented.mapping,
  };
}

export async function thumbnailJpeg(raster: Raster, maxSide = 512): Promise<string> {
  const scale = Math.min(1, maxSide / Math.max(raster.width, raster.height));
  const width = Math.max(8, Math.round(raster.width * scale));
  const height = Math.max(8, Math.round(raster.height * scale));
  const source = document.createElement("canvas");
  source.width = raster.width;
  source.height = raster.height;
  source.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height), 0, 0);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not prepare the vision thumbnail.");
  ctx.drawImage(source, 0, 0, width, height);
  const url = canvas.toDataURL("image/jpeg", 0.72);
  return url.slice(url.indexOf(",") + 1);
}

export async function rasterToPng(raster: Raster): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = raster.width;
  canvas.height = raster.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not encode PNG.");
  ctx.putImageData(new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height), 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("PNG encoding failed."))), "image/png");
  });
  return new Uint8Array(await blob.arrayBuffer());
}

export async function verifyPng(bytes: Uint8Array, raster: Raster): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
    if (bitmap.width !== raster.width || bitmap.height !== raster.height) {
      bitmap.close();
      return `PNG readback is ${bitmap.width}×${bitmap.height}, expected ${raster.width}×${raster.height}.`;
    }
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return "Could not read the PNG back.";
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const back = ctx.getImageData(0, 0, raster.width, raster.height).data;
    const spots = [0, Math.floor(back.length / 2), back.length - 4];
    for (const offset of spots) {
      for (let c = 0; c < 4; c++) {
        if (Math.abs(back[offset + c] - raster.data[offset + c]) > 1) {
          return "PNG readback does not match the single resampled buffer.";
        }
      }
    }
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "PNG verification failed.";
  }
}
