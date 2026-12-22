import type { Raster } from "./types.ts";

/** Bounds for a diagnostic preview. They do not authorize a change to the packaged raster. */
export const SHADOW_SETTINGS = {
  maxStep: 6,
  neutralChroma: 10,
  minNeutral: 24,
  glareLuma: 242,
  goldGap: 28,
  clip: 250,
} as const;

export type ShadowReport = {
  packaged: "original";
  previewEligible: boolean;
  reason: string | null;
  mean: number | null;
  peak: number | null;
  glare: boolean;
  cancelled: boolean;
  settings: typeof SHADOW_SETTINGS;
};

type Image = { width: number; height: number; data: Uint8Array | Uint8ClampedArray };

/** Acceptance guard for a separate preview. A passing check still keeps the original bytes in the archive. */
export function assessShadow(before: Image, after: Image, mask: Uint8Array | Uint8ClampedArray): { keepOriginal: true; previewEligible?: boolean; reason?: string; mean?: number; peak?: number } {
  const reject = (reason: string) => ({ keepOriginal: true as const, reason });
  if (!before || !after || before.width !== after.width || before.height !== after.height || !Number.isSafeInteger(before.width) || !Number.isSafeInteger(before.height) || before.width <= 0 || before.height <= 0) return reject("geometry");
  const left = before.data;
  const right = after.data;
  const countPixels = before.width * before.height;
  const bytes = (value: unknown) => value instanceof Uint8Array || value instanceof Uint8ClampedArray;
  if (!bytes(left) || !bytes(right) || !bytes(mask) || left.buffer === right.buffer || left.length !== 4 * countPixels || left.length !== right.length || mask.length !== countPixels) return reject("input");
  let total = 0;
  let counted = 0;
  let peak = 0;
  for (let index = 0; index < countPixels; index++) {
    const offset = index * 4;
    if (left[offset + 3] !== right[offset + 3]) return reject("alpha");
    const protect = mask[index] !== 1 || left[offset + 3] !== 255;
    let lo = 256;
    let hi = -256;
    for (let channel = offset; channel < offset + 3; channel++) {
      const diff = right[channel] - left[channel];
      const magnitude = Math.abs(diff);
      if (protect && magnitude) return reject("protected");
      if (!protect) {
        if ((right[channel] === 0 || right[channel] === 255) && magnitude) return reject("clipping");
        peak = Math.max(peak, magnitude);
        total += magnitude;
        counted += 1;
        lo = Math.min(lo, diff);
        hi = Math.max(hi, diff);
      }
    }
    if (!protect && hi - lo > 4) return reject("color-shift");
  }
  if (!counted || peak > 12 || total / counted > 4) return reject("change-budget");
  return { keepOriginal: true, previewEligible: true, mean: total / counted, peak };
}

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * A gentle illumination preview on a copy of the already sampled card.
 * Glare, clipped highlights, gold, saturated calibration color, and transparency are not edited.
 * The caller must keep packaging the untouched raster.
 */
export function photographicShadow(raster: Raster, signal?: AbortSignal): ShadowReport {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("Photographic preview cancelled.", "AbortError");
  const settings = SHADOW_SETTINGS;
  const base: ShadowReport = { packaged: "original", previewEligible: false, reason: null, mean: null, peak: null, glare: false, cancelled: false, settings };
  const count = raster.width * raster.height;
  if (!count) return { ...base, reason: "empty-frame" };
  const mask = new Uint8Array(count);
  const neutral: number[] = [];
  let opaque = 0;
  let glare = 0;
  for (let index = 0; index < count; index++) {
    if ((index & 4095) === 0 && signal?.aborted) throw new DOMException("Photographic preview cancelled.", "AbortError");
    const offset = index * 4;
    const r = raster.data[offset];
    const g = raster.data[offset + 1];
    const b = raster.data[offset + 2];
    const a = raster.data[offset + 3];
    if (a !== 255) continue;
    opaque += 1;
    const y = luma(r, g, b);
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (y >= settings.glareLuma || r >= settings.clip || g >= settings.clip || b >= settings.clip || r <= 4 || g <= 4 || b <= 4) {
      if (y >= settings.glareLuma) glare += 1;
      continue;
    }
    if (r > g && g > b && r - b >= settings.goldGap && r > 80) continue;
    if (chroma > 36) continue;
    if (chroma <= settings.neutralChroma) neutral.push(y);
    mask[index] = 1;
  }
  if (!opaque) return { ...base, reason: "empty-frame", glare: glare > 0 };
  if (neutral.length < settings.minNeutral) return { ...base, reason: "ambiguous-neutral", glare: glare > 0 };
  const sorted = neutral.slice().sort((a, b) => a - b);
  const target = sorted[Math.floor(sorted.length / 2)];
  const previewData = new Uint8ClampedArray(raster.data);
  for (let index = 0; index < count; index++) {
    if (mask[index] !== 1) continue;
    const offset = index * 4;
    const r = previewData[offset];
    const g = previewData[offset + 1];
    const b = previewData[offset + 2];
    const delta = Math.max(-settings.maxStep, Math.min(settings.maxStep, Math.round((target - luma(r, g, b)) * 0.2)));
    if (!delta) continue;
    const nr = r + delta;
    const ng = g + delta;
    const nb = b + delta;
    if (nr <= 0 || ng <= 0 || nb <= 0 || nr >= 255 || ng >= 255 || nb >= 255) {
      mask[index] = 0;
      continue;
    }
    previewData[offset] = nr;
    previewData[offset + 1] = ng;
    previewData[offset + 2] = nb;
  }
  const verdict = assessShadow(raster, { width: raster.width, height: raster.height, data: previewData }, mask);
  if (!verdict.previewEligible) {
    return { ...base, reason: verdict.reason ?? "rejected", glare: glare > 0 };
  }
  return { ...base, previewEligible: true, mean: verdict.mean ?? 0, peak: verdict.peak ?? 0, glare: glare > 0 };
}
