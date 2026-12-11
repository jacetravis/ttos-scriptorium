import { applyH, pointInPoly } from "./geometry.ts";
import type { CanvasSpec, Point, Raster } from "./types.ts";

/** Color resampling counters. Analysis must never touch these. */
export const telemetry = {
  finalResamples: 0,
  previewResamples: 0,
};

export function resetTelemetry(): void {
  telemetry.finalResamples = 0;
  telemetry.previewResamples = 0;
}

export type ContentRect = { x: number; y: number; width: number; height: number };

export type ResampleRequest = {
  source: Raster;
  inverseHomography: number[];
  canvas: CanvasSpec;
  mode: "final" | "preview";
  /** Source-space contour. Outside it, alpha is 0. Null keeps the rectangular crop. */
  contour: Point[] | null;
  /** Canvas pixels whose centers fall outside stay transparent. Null samples the whole canvas. */
  content?: ContentRect | null;
  /** Area kernel for a requested substantial downsample. Omitted keeps the bilinear sampler. */
  kernel?: "bilinear" | "area";
};

function outsideContent(u: number, v: number, content: ContentRect | null | undefined): boolean {
  if (!content) return false;
  const x = u + 0.5;
  const y = v + 0.5;
  return x < content.x || y < content.y || x >= content.x + content.width || y >= content.y + content.height;
}

/**
 * One inverse mapping from the original into the master canvas.
 * Out-of-frame samples stay transparent. RGB is cleared wherever alpha is 0.
 * Does not write a file and does not alter the source buffer.
 */
export function resampleMaster(req: ResampleRequest): Raster {
  if (req.mode === "final") telemetry.finalResamples += 1;
  else telemetry.previewResamples += 1;
  const { source, canvas, inverseHomography, contour } = req;
  const width = canvas.width;
  const height = canvas.height;
  if (width < 1 || height < 1 || width > 8000 || height > 8000) {
    throw new Error("Output canvas is outside the supported size.");
  }
  const span = Math.max(
    Math.hypot(inverseHomography[0] ?? 0, inverseHomography[3] ?? 0),
    Math.hypot(inverseHomography[1] ?? 0, inverseHomography[4] ?? 0),
  );
  const radius = req.kernel === "area" ? Math.min(3, Math.max(1, Math.round(Math.max(span, 1.75) / 2))) : 0;
  const out = new Uint8ClampedArray(width * height * 4);
  const sw = source.width;
  const sh = source.height;
  const sd = source.data;
  for (let v = 0; v < height; v++) {
    const ry = canvas.y0 + v + 0.5;
    for (let u = 0; u < width; u++) {
      if (outsideContent(u, v, req.content)) continue;
      const rx = canvas.x0 + u + 0.5;
      const p = applyH(inverseHomography, { x: rx, y: ry });
      const o = (v * width + u) * 4;
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (contour && contour.length >= 3 && !pointInPoly(p.x, p.y, contour)) continue;
      if (radius === 0) {
        if (p.x < 0 || p.y < 0 || p.x > sw - 1 || p.y > sh - 1) continue;
        const x0 = Math.floor(p.x);
        const y0 = Math.floor(p.y);
        const x1 = Math.min(x0 + 1, sw - 1);
        const y1 = Math.min(y0 + 1, sh - 1);
        const tx = p.x - x0;
        const ty = p.y - y0;
        const i00 = (y0 * sw + x0) * 4;
        const i10 = (y0 * sw + x1) * 4;
        const i01 = (y1 * sw + x0) * 4;
        const i11 = (y1 * sw + x1) * 4;
        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;
        for (let c = 0; c < 4; c++) {
          out[o + c] = sd[i00 + c] * w00 + sd[i10 + c] * w10 + sd[i01 + c] * w01 + sd[i11 + c] * w11;
        }
        if (out[o + 3] === 0) {
          out[o] = 0;
          out[o + 1] = 0;
          out[o + 2] = 0;
        }
        continue;
      }
      const step = Math.max(span, 1.75) / (radius * 2);
      const acc = [0, 0, 0, 0];
      let count = 0;
      for (let iy = -radius; iy <= radius; iy++) {
        for (let ix = -radius; ix <= radius; ix++) {
          count += 1;
          const sx = p.x + ix * step;
          const sy = p.y + iy * step;
          if (sx < 0 || sy < 0 || sx > sw - 1 || sy > sh - 1) continue;
          const x0 = Math.floor(sx);
          const y0 = Math.floor(sy);
          const x1 = Math.min(x0 + 1, sw - 1);
          const y1 = Math.min(y0 + 1, sh - 1);
          const tx = sx - x0;
          const ty = sy - y0;
          const i00 = (y0 * sw + x0) * 4;
          const i10 = (y0 * sw + x1) * 4;
          const i01 = (y1 * sw + x0) * 4;
          const i11 = (y1 * sw + x1) * 4;
          const w00 = (1 - tx) * (1 - ty);
          const w10 = tx * (1 - ty);
          const w01 = (1 - tx) * ty;
          const w11 = tx * ty;
          for (let c = 0; c < 4; c++) acc[c] += sd[i00 + c] * w00 + sd[i10 + c] * w10 + sd[i01 + c] * w01 + sd[i11 + c] * w11;
        }
      }
      if (!count) continue;
      for (let c = 0; c < 4; c++) out[o + c] = acc[c] / count;
      if (out[o + 3] === 0) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
      }
    }
  }
  return { width, height, data: out };
}
