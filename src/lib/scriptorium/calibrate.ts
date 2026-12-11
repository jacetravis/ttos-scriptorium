import { detectOuterBoundary, measureEdges, snapQuadToRidges, type Detection } from "./detect.ts";
import { quadIssues } from "./geometry.ts";
import type { BoundaryDef, Quad, Raster, Sample } from "./types.ts";

export type AutoTrial = {
  sensitivity: number;
  colorTolerance: number;
  searchRadius: number;
  quality: number;
  minSupport: number;
  residual: number;
  confident: boolean;
  scale: "coarse" | "full";
};

export type AutoCalibration = {
  sensitivity: number;
  colorTolerance: number;
  searchRadius: number;
  detection: Detection;
  inside: Sample[];
  outside: Sample[];
  trials: AutoTrial[];
  baselineQuality: number;
  chosenQuality: number;
  keptBaseline: boolean;
  searched: boolean;
  elapsedMs: number;
  cancelled: boolean;
  warnings: string[];
};

type Settings = { sensitivity: number; colorTolerance: number; searchRadius: number };

function qualityOf(detection: Detection): number {
  if (!detection.support || !detection.residualPx || !detection.corners) return -1;
  const minSupport = Math.min(...detection.support);
  const meanSupport = detection.support.reduce((sum, value) => sum + value, 0) / 4;
  const meanResidual = detection.residualPx.reduce((sum, value) => sum + value, 0) / 4;
  return minSupport * 0.55 + meanSupport * 0.35 - Math.min(0.45, meanResidual / 18) - (detection.confident ? 0 : 0.04);
}

function trialFrom(settings: Settings, detection: Detection, scale: AutoTrial["scale"]): AutoTrial {
  const support = detection.support;
  const residual = detection.residualPx;
  return {
    ...settings,
    quality: qualityOf(detection),
    minSupport: support ? Math.min(...support) : 0,
    residual: residual ? residual.reduce((sum, value) => sum + value, 0) / 4 : 0,
    confident: detection.confident,
    scale,
  };
}

function downscale(raster: Raster, maxSide: number): Raster {
  const scale = Math.min(1, maxSide / Math.max(raster.width, raster.height));
  if (scale > 0.999) return raster;
  const width = Math.max(16, Math.round(raster.width * scale));
  const height = Math.max(16, Math.round(raster.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(raster.height - 1, Math.round((y * raster.height) / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(raster.width - 1, Math.round((x * raster.width) / width));
      const from = (sy * raster.width + sx) * 4;
      const to = (y * width + x) * 4;
      data[to] = raster.data[from];
      data[to + 1] = raster.data[from + 1];
      data[to + 2] = raster.data[from + 2];
      data[to + 3] = raster.data[from + 3];
    }
  }
  return { width, height, data };
}

function scaleQuad(quad: Quad, from: Raster, to: Raster): Quad {
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  return quad.map((point) => ({ x: point.x * sx, y: point.y * sy })) as Quad;
}

function same(a: Settings, b: Settings): boolean {
  return a.sensitivity === b.sensitivity && a.colorTolerance === b.colorTolerance && a.searchRadius === b.searchRadius;
}

function grid(current: Settings, locks: BoundaryDef["locks"]): Settings[] {
  const sensitivity = locks.sensitivity ? [current.sensitivity] : [10, 28, 46, 64];
  const tolerance = locks.colorTolerance ? [current.colorTolerance] : [16, 32, 56];
  const radius = locks.searchRadius ? [current.searchRadius] : [6, 12];
  const list: Settings[] = [current];
  for (const s of sensitivity) {
    for (const colorTolerance of tolerance) {
      for (const searchRadius of radius) {
        const next = { sensitivity: s, colorTolerance, searchRadius };
        if (!list.some((item) => same(item, next))) list.push(next);
      }
    }
  }
  return list.slice(0, 25);
}

function run(raster: Raster, settings: Settings, samples: { inside: Sample[]; outside: Sample[] }, turns: 0 | 1 | 2 | 3, proposal: Quad | null): Detection {
  return detectOuterBoundary(raster, {
    sensitivity: settings.sensitivity,
    colorTolerance: settings.colorTolerance,
    searchRadius: settings.searchRadius,
    insideSamples: samples.inside,
    outsideSamples: samples.outside,
    orientationTurns: turns,
    proposal,
  });
}

export function sampleAcrossEdges(raster: Raster, quad: Quad): { inside: Sample[]; outside: Sample[] } {
  if (quadIssues(quad).length) return { inside: [], outside: [] };
  let cx = 0;
  let cy = 0;
  for (const point of quad) {
    cx += point.x;
    cy += point.y;
  }
  cx /= 4;
  cy /= 4;
  const inside: Sample[] = [];
  const outside: Sample[] = [];
  for (let edge = 0; edge < 4; edge++) {
    const a = quad[edge];
    const b = quad[(edge + 1) % 4];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / length;
    const ny = (b.x - a.x) / length;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const outward = (mid.x - cx) * nx + (mid.y - cy) * ny >= 0 ? 1 : -1;
    for (const t of [0.32, 0.5, 0.68]) {
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      const inn = patchAt(raster, x - nx * outward * 7, y - ny * outward * 7, 2);
      const out = patchAt(raster, x + nx * outward * 7, y + ny * outward * 7, 2);
      if (inn && inside.length < 4) inside.push({ ...inn, id: `auto_in_${edge}_${t}` });
      if (out && outside.length < 4) outside.push({ ...out, id: `auto_out_${edge}_${t}` });
    }
  }
  return { inside: dedupeColors(inside), outside: dedupeColors(outside) };
}

function patchAt(raster: Raster, x: number, y: number, radius: number): Omit<Sample, "id"> | null {
  const values: number[] = [];
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let yy = Math.round(y) - radius; yy <= Math.round(y) + radius; yy++) {
    if (yy < 0 || yy >= raster.height) return null;
    for (let xx = Math.round(x) - radius; xx <= Math.round(x) + radius; xx++) {
      if (xx < 0 || xx >= raster.width) return null;
      const o = (yy * raster.width + xx) * 4;
      r += raster.data[o];
      g += raster.data[o + 1];
      b += raster.data[o + 2];
      values.push(0.299 * raster.data[o] + 0.587 * raster.data[o + 1] + 0.114 * raster.data[o + 2]);
      n++;
    }
  }
  if (!n) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / n;
  const dispersion = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n);
  if (dispersion > 26) return null;
  return { x, y, r: r / n, g: g / n, b: b / n, patch: radius, dispersion, provenance: "auto" };
}

function dedupeColors(samples: Sample[]): Sample[] {
  const kept: Sample[] = [];
  for (const sample of samples) {
    if (kept.some((item) => Math.hypot(item.r - sample.r, item.g - sample.g, item.b - sample.b) < 12)) continue;
    kept.push(sample);
  }
  return kept.slice(0, 4);
}

export function applyUnlocked(boundary: BoundaryDef, result: Pick<AutoCalibration, "sensitivity" | "colorTolerance" | "searchRadius" | "inside" | "outside">): BoundaryDef {
  return {
    ...boundary,
    sensitivity: boundary.locks.sensitivity ? boundary.sensitivity : result.sensitivity,
    colorTolerance: boundary.locks.colorTolerance ? boundary.colorTolerance : result.colorTolerance,
    searchRadius: boundary.locks.searchRadius ? boundary.searchRadius : result.searchRadius,
    insideSamples: boundary.locks.samples ? boundary.insideSamples : result.inside,
    outsideSamples: boundary.locks.samples ? boundary.outsideSamples : result.outside,
  };
}

/**
 * Bounded search over sensitivity, tolerance, and radius.
 * Coarse trials use a disposable downscale. The retained settings are remeasured on the original.
 */
export async function autoCalibrateReference(
  raster: Raster,
  input: {
    boundary: BoundaryDef;
    orientationTurns: 0 | 1 | 2 | 3;
    proposal?: Quad | null;
  },
  hooks?: { cancelled?: () => boolean; onProgress?: (done: number, total: number) => void },
): Promise<AutoCalibration> {
  const started = Date.now();
  const warnings: string[] = [];
  const current: Settings = {
    sensitivity: input.boundary.sensitivity,
    colorTolerance: input.boundary.colorTolerance,
    searchRadius: input.boundary.searchRadius ?? 8,
  };
  const samples = { inside: input.boundary.insideSamples, outside: input.boundary.outsideSamples };
  const locked = input.boundary.locks.sensitivity && input.boundary.locks.colorTolerance && input.boundary.locks.searchRadius;
  const settings = locked ? [current] : grid(current, input.boundary.locks);
  const coarseRaster = locked ? raster : downscale(raster, 200);
  const coarseProposal = input.proposal && coarseRaster !== raster ? scaleQuad(input.proposal, raster, coarseRaster) : (input.proposal ?? null);
  const trials: AutoTrial[] = [];
  let best = current;
  let bestQuality = -Infinity;
  for (let index = 0; index < settings.length; index++) {
    if (hooks?.cancelled?.()) {
      return finish(raster, current, samples, input, trials, -1, -1, true, !locked, started, ["Calibration was cancelled. No setting was applied."], null);
    }
    const detection = run(coarseRaster, settings[index], samples, input.orientationTurns, coarseProposal);
    const trial = trialFrom(settings[index], detection, coarseRaster === raster ? "full" : "coarse");
    trials.push(trial);
    if (trial.quality > bestQuality) {
      bestQuality = trial.quality;
      best = settings[index];
    }
    hooks?.onProgress?.(index + 1, settings.length);
    if (index % 2 === 1) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (hooks?.cancelled?.()) {
    return finish(raster, current, samples, input, trials, -1, -1, true, !locked, started, ["Calibration was cancelled. No setting was applied."], null);
  }
  const baselineDetection = run(raster, current, samples, input.orientationTurns, input.proposal ?? null);
  const chosenDetection = same(best, current) ? baselineDetection : run(raster, best, samples, input.orientationTurns, input.proposal ?? null);
  const baselineQuality = qualityOf(baselineDetection);
  const chosenQuality = qualityOf(chosenDetection);
  const keptBaseline = chosenQuality < baselineQuality - 0.01 || !chosenDetection.corners;
  const retainedSettings = keptBaseline ? current : best;
  const retainedDetection = keptBaseline ? baselineDetection : chosenDetection;
  trials.push(trialFrom(current, baselineDetection, "full"));
  if (!same(best, current)) trials.push(trialFrom(best, chosenDetection, "full"));
  let inside = samples.inside;
  let outside = samples.outside;
  if (!input.boundary.locks.samples && retainedDetection.corners) {
    const sampled = sampleAcrossEdges(raster, retainedDetection.corners);
    if (sampled.inside.length && sampled.outside.length) {
      inside = sampled.inside;
      outside = sampled.outside;
      const withSamples = run(raster, retainedSettings, { inside, outside }, input.orientationTurns, input.proposal ?? null);
      const sampleQuality = qualityOf(withSamples);
      if (withSamples.corners && sampleQuality + 0.01 >= qualityOf(retainedDetection)) {
        trials.push(trialFrom(retainedSettings, withSamples, "full"));
        if (!keptBaseline || sampleQuality >= baselineQuality) {
          return finish(raster, retainedSettings, { inside, outside }, input, trials, baselineQuality, sampleQuality, false, !locked, started, warnings, withSamples, keptBaseline && sampleQuality <= baselineQuality);
        }
      }
    } else warnings.push("Inside and outside patches were not stable enough to store. Existing samples were left alone.");
  }
  if (!retainedDetection.corners) warnings.push("No quadrilateral survived the search. Nothing was confirmed.");
  else if (!retainedDetection.confident) warnings.push("The best measured boundary still has a weak edge. It was not confirmed.");
  if (keptBaseline) warnings.push("The previous settings measured better than the other trials. They were kept.");
  const measured = retainedDetection.corners ? measureEdges(raster, retainedDetection.corners, retainedSettings.sensitivity, retainedSettings.searchRadius) : null;
  if (measured && Math.min(...measured.support) < 0.34) {
    warnings.push(`Weak edge support ${Math.min(...measured.support).toFixed(2)}. Auto calibration did not confirm it.`);
  }
  return finish(raster, retainedSettings, { inside, outside }, input, trials, baselineQuality, qualityOf(retainedDetection), false, !locked, started, warnings, retainedDetection, keptBaseline);
}

/** Search settings around an existing boundary. Does not run the outer-object detector. */
export async function autoCalibrateNeighborhood(
  raster: Raster,
  input: { boundary: BoundaryDef; orientationTurns: 0 | 1 | 2 | 3 },
  hooks?: { cancelled?: () => boolean; onProgress?: (done: number, total: number) => void },
): Promise<AutoCalibration> {
  if (!input.boundary.corners) return autoCalibrateReference(raster, input, hooks);
  const started = Date.now();
  const current: Settings = {
    sensitivity: input.boundary.sensitivity,
    colorTolerance: input.boundary.colorTolerance,
    searchRadius: input.boundary.searchRadius ?? 8,
  };
  const locked = input.boundary.locks.sensitivity && input.boundary.locks.colorTolerance && input.boundary.locks.searchRadius;
  const settings = locked ? [current] : grid(current, input.boundary.locks);
  const anchor = input.boundary.corners;
  const trials: AutoTrial[] = [];
  let best = current;
  let bestQuality = -Infinity;
  let bestDetection = measuredDetection(raster, anchor, current);
  for (let index = 0; index < settings.length; index++) {
    if (hooks?.cancelled?.()) {
      return finish(raster, current, { inside: input.boundary.insideSamples, outside: input.boundary.outsideSamples }, input, trials, -1, -1, true, !locked, started, ["Calibration was cancelled. No setting was applied."], null);
    }
    const detection = measuredDetection(raster, anchor, settings[index]);
    const trial = trialFrom(settings[index], detection, "full");
    trials.push(trial);
    if (trial.quality > bestQuality) {
      bestQuality = trial.quality;
      best = settings[index];
      bestDetection = detection;
    }
    hooks?.onProgress?.(index + 1, settings.length);
    if (index % 2 === 1) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const baseline = measuredDetection(raster, anchor, current);
  const keptBaseline = qualityOf(bestDetection) < qualityOf(baseline) - 0.01 || !bestDetection.corners;
  const retainedSettings = keptBaseline ? current : best;
  const retained = keptBaseline ? baseline : bestDetection;
  let inside = input.boundary.insideSamples;
  let outside = input.boundary.outsideSamples;
  const warnings = ["Settings were searched around this boundary, not across the whole photograph."];
  if (!input.boundary.locks.samples && retained.corners) {
    const sampled = sampleAcrossEdges(raster, retained.corners);
    if (sampled.inside.length && sampled.outside.length) {
      inside = sampled.inside;
      outside = sampled.outside;
    }
  }
  if (!retained.confident) warnings.push("The boundary still has a weak edge. It was not confirmed.");
  return finish(raster, retainedSettings, { inside, outside }, input, trials, qualityOf(baseline), qualityOf(retained), false, !locked, started, warnings, retained, keptBaseline);
}

function measuredDetection(raster: Raster, corners: Quad, settings: Settings): Detection {
  const snapped = snapQuadToRidges(raster, corners, settings.sensitivity, settings.searchRadius) ?? corners;
  const measured = measureEdges(raster, snapped, settings.sensitivity, settings.searchRadius);
  const support = measured.support;
  const residual = measured.residualPx;
  const mean = support.reduce((sum, value) => sum + value, 0) / 4;
  const minSupport = Math.min(...support);
  const meanResidual = residual.reduce((sum, value) => sum + value, 0) / 4;
  const confident = minSupport >= 0.34 && mean >= 0.45 && residual.every((value) => value <= 5.5);
  return {
    corners: snapped,
    lines: null,
    overlayPoints: [],
    contour: null,
    cornerRadiusPx: null,
    support: [support[0], support[1], support[2], support[3]],
    residualPx: [residual[0], residual[1], residual[2], residual[3]],
    foregroundFraction: 0,
    alternateQuads: [],
    ranked: [{ quad: snapped, support: mean, minSupport, residual: meanResidual, quality: qualityFrom(mean, minSupport, meanResidual) }],
    confident,
    explanation: confident ? "Edges around this boundary were measured." : "At least one edge around this boundary is still weak.",
    warnings: [],
  };
}

function qualityFrom(mean: number, minSupport: number, residual: number): number {
  return minSupport * 0.55 + mean * 0.35 - Math.min(0.45, residual / 18);
}

function finish(
  _raster: Raster,
  settings: Settings,
  samples: { inside: Sample[]; outside: Sample[] },
  _input: { orientationTurns: 0 | 1 | 2 | 3 },
  trials: AutoTrial[],
  baselineQuality: number,
  chosenQuality: number,
  cancelled: boolean,
  searched: boolean,
  started: number,
  warnings: string[],
  detection: Detection | null,
  keptBaseline = false,
): AutoCalibration {
  return {
    ...settings,
    detection: detection ?? {
      corners: null,
      lines: null,
      overlayPoints: [],
      contour: null,
      cornerRadiusPx: null,
      support: null,
      residualPx: null,
      foregroundFraction: 0,
      alternateQuads: [],
      ranked: [],
      confident: false,
      explanation: warnings[0] ?? "",
      warnings,
    },
    inside: samples.inside,
    outside: samples.outside,
    trials,
    baselineQuality,
    chosenQuality,
    keptBaseline,
    searched,
    elapsedMs: Date.now() - started,
    cancelled,
    warnings,
  };
}
