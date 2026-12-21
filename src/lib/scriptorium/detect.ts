import {
  canonicalizeQuad,
  centroid,
  dist,
  intersectLines,
  pointInPoly,
  pointLineDistance,
  polygonArea,
  quadIssues,
} from "./geometry.ts";
import type { LineEq, Point, Quad, Raster, Sample } from "./types.ts";

export type DetectParams = {
  sensitivity: number;
  colorTolerance: number;
  insideSamples: Sample[];
  outsideSamples: Sample[];
  orientationTurns: 0 | 1 | 2 | 3;
  /** Approximate extent from vision. Refined against pixels. Never stored as truth. */
  proposal?: Quad | null;
  /** Ridge half-width in source pixels. Defaults to 8. */
  searchRadius?: number;
  /** When set, a failed first fit may try a few other sensitivities or tolerances. */
  lockSensitivity?: boolean;
  lockColor?: boolean;
  lockRadius?: boolean;
  /** Internal: a recovery trial must not start another recovery. */
  lockDetection?: boolean;
  /** support-area is the previous ranker, kept so accuracy can be compared. */
  rank?: "quality" | "support-area";
  /** When set, a quad far from this width/height is ranked down. It does not create corners. */
  aspectHint?: number | null;
};

export type RankedQuad = {
  quad: Quad;
  support: number;
  minSupport: number;
  residual: number;
  quality: number;
};

export type Detection = {
  corners: Quad | null;
  lines: LineEq[] | null;
  overlayPoints: Point[];
  contour: Point[] | null;
  cornerRadiusPx: number | null;
  support: [number, number, number, number] | null;
  residualPx: [number, number, number, number] | null;
  foregroundFraction: number;
  alternateQuads: Quad[];
  /** Distinct measured candidates, best quality first. Display and set selection, not confirmation. */
  ranked: RankedQuad[];
  confident: boolean;
  explanation: string;
  warnings: string[];
};

type RGB = { r: number; g: number; b: number };

function clamp(n: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, n));
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function colorDist(r: number, g: number, b: number, c: RGB): number {
  return Math.hypot(r - c.r, g - c.g, b - c.b);
}

function minSampleDist(r: number, g: number, b: number, samples: Sample[]): number {
  let best = Infinity;
  for (const s of samples) best = Math.min(best, Math.hypot(r - s.r, g - s.g, b - s.b));
  return best;
}

function lumaPlane(raster: Raster): Float32Array {
  const n = raster.width * raster.height;
  const out = new Float32Array(n);
  const d = raster.data;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    out[i] = 0.2126 * d[o] + 0.7152 * d[o + 1] + 0.0722 * d[o + 2];
  }
  return out;
}

let cachedLuma: { data: Uint8ClampedArray; luma: Float32Array } | null = null;

function lumaOf(raster: Raster): Float32Array {
  if (cachedLuma && cachedLuma.data === raster.data) return cachedLuma.luma;
  const luma = lumaPlane(raster);
  cachedLuma = { data: raster.data, luma };
  return luma;
}

function gradAt(luma: Float32Array, w: number, h: number, x: number, y: number): number {
  const xi = Math.round(x);
  const yi = Math.round(y);
  if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) return 0;
  const i = yi * w + xi;
  const gx =
    -luma[i - w - 1] + luma[i - w + 1] - 2 * luma[i - 1] + 2 * luma[i + 1] - luma[i + w - 1] + luma[i + w + 1];
  const gy =
    -luma[i - w - 1] - 2 * luma[i - w] + -luma[i - w + 1] + luma[i + w - 1] + 2 * luma[i + w] + luma[i + w + 1];
  return Math.hypot(gx, gy);
}

export function samplePatch(raster: Raster, x: number, y: number, radius: number): RGB | null {
  const r0 = Math.max(0, Math.round(radius));
  let r = 0,
    g = 0,
    b = 0,
    n = 0;
  for (let yy = Math.round(y) - r0; yy <= Math.round(y) + r0; yy++) {
    if (yy < 0 || yy >= raster.height) continue;
    for (let xx = Math.round(x) - r0; xx <= Math.round(x) + r0; xx++) {
      if (xx < 0 || xx >= raster.width) continue;
      const o = (yy * raster.width + xx) * 4;
      r += raster.data[o];
      g += raster.data[o + 1];
      b += raster.data[o + 2];
      n++;
    }
  }
  if (!n) return null;
  return { r: r / n, g: g / n, b: b / n };
}

function buildMask(raster: Raster, params: DetectParams): { mask: Uint8Array; fraction: number; warning?: string } {
  const w = raster.width;
  const h = raster.height;
  const mask = new Uint8Array(w * h);
  const data = raster.data;
  const sens = clamp(params.sensitivity, 0, 100);
  let fg = 0;

  if (params.insideSamples.length && params.outsideSamples.length) {
    const margin = (sens - 28) * 0.45 + (params.colorTolerance - 24) * 0.15;
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      const inside = minSampleDist(data[o], data[o + 1], data[o + 2], params.insideSamples);
      const outside = minSampleDist(data[o], data[o + 1], data[o + 2], params.outsideSamples);
      if (inside + margin < outside) {
        mask[i] = 1;
        fg++;
      }
    }
  } else if (params.outsideSamples.length || params.insideSamples.length) {
    const samples = params.outsideSamples.length ? params.outsideSamples : params.insideSamples;
    const outsideMode = params.outsideSamples.length > 0;
    const tol = 6 + params.colorTolerance * 0.7 + sens * (outsideMode ? 0.55 : -0.2);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      const d = minSampleDist(data[o], data[o + 1], data[o + 2], samples);
      const on = outsideMode ? d > tol : d < Math.max(8, tol);
      if (on) {
        mask[i] = 1;
        fg++;
      }
    }
  } else {
    const band = Math.max(4, Math.round(Math.min(w, h) * 0.012));
    const dists: number[] = [];
    const colors: RGB[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x >= band && y >= band && x < w - band && y < h - band) continue;
        const o = (y * w + x) * 4;
        colors.push({ r: data[o], g: data[o + 1], b: data[o + 2] });
      }
    }
    const step = Math.max(1, Math.floor(colors.length / 4000));
    const sampleColors = colors.filter((_, i) => i % step === 0);
    const bg: RGB = {
      r: median(sampleColors.map((c) => c.r)),
      g: median(sampleColors.map((c) => c.g)),
      b: median(sampleColors.map((c) => c.b)),
    };
    for (const c of sampleColors) dists.push(colorDist(c.r, c.g, c.b, bg));
    const med = median(dists);
    const mad = median(dists.map((d) => Math.abs(d - med))) || 0;
    const k = 3 + sens * 0.35 + params.colorTolerance * 0.08;
    const threshold = med + k * Math.max(mad, 1.15);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      if (colorDist(data[o], data[o + 1], data[o + 2], bg) > threshold) {
        mask[i] = 1;
        fg++;
      }
    }
  }

  const fraction = fg / (w * h);
  if (fraction < 0.004) return { mask, fraction, warning: "Almost nothing separated from the surround. Lower sensitivity or add samples." };
  if (fraction > 0.98) return { mask, fraction, warning: "Nearly the whole frame was treated as the object. Raise sensitivity or sample the surround." };
  return { mask: largestComponent(fillEnclosedHoles(mask, w, h), w, h), fraction };
}

function fillEnclosedHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const outside = new Uint8Array(w * h);
  const qx = new Int32Array(w * h);
  const qy = new Int32Array(w * h);
  let qe = 0;
  const push = (x: number, y: number) => {
    const i = y * w + x;
    if (outside[i] || mask[i]) return;
    outside[i] = 1;
    qx[qe] = x;
    qy[qe] = y;
    qe++;
  };
  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }
  let qs = 0;
  while (qs < qe) {
    const x = qx[qs];
    const y = qy[qs];
    qs++;
    if (x + 1 < w) push(x + 1, y);
    if (x > 0) push(x - 1, y);
    if (y + 1 < h) push(x, y + 1);
    if (y > 0) push(x, y - 1);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (!outside[i]) out[i] = 1;
  return out;
}

function largestComponent(mask: Uint8Array, w: number, h: number): Uint8Array {
  const seen = new Uint8Array(w * h);
  const qx = new Int32Array(w * h);
  const qy = new Int32Array(w * h);
  let bestCount = 0;
  let bestSeed = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (!mask[start] || seen[start]) continue;
      let qs = 0;
      let qe = 0;
      qx[qe] = x;
      qy[qe] = y;
      qe++;
      seen[start] = 1;
      let count = 0;
      while (qs < qe) {
        const cx = qx[qs];
        const cy = qy[qs];
        qs++;
        count++;
        const neigh = [
          [cx + 1, cy],
          [cx - 1, cy],
          [cx, cy + 1],
          [cx, cy - 1],
        ];
        for (const [nx, ny] of neigh) {
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (!mask[ni] || seen[ni]) continue;
          seen[ni] = 1;
          qx[qe] = nx;
          qy[qe] = ny;
          qe++;
        }
      }
      if (count > bestCount) {
        bestCount = count;
        bestSeed = start;
      }
    }
  }
  const out = new Uint8Array(w * h);
  if (bestSeed < 0) return out;
  const sx = bestSeed % w;
  const sy = (bestSeed - sx) / w;
  let qs = 0;
  let qe = 0;
  qx[qe] = sx;
  qy[qe] = sy;
  qe++;
  out[bestSeed] = 1;
  while (qs < qe) {
    const cx = qx[qs];
    const cy = qy[qs];
    qs++;
    const neigh = [
      [cx + 1, cy],
      [cx - 1, cy],
      [cx, cy + 1],
      [cx, cy - 1],
    ];
    for (const [nx, ny] of neigh) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (!mask[ni] || out[ni]) continue;
      out[ni] = 1;
      qx[qe] = nx;
      qy[qe] = ny;
      qe++;
    }
  }
  return out;
}

/** Bright foil spill is not part of the card. Interior highlights are enclosed, so they come back. */
function withoutExteriorSpecular(mask: Uint8Array, raster: Raster): Uint8Array {
  const w = raster.width;
  const h = raster.height;
  const luma = lumaOf(raster);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    sum += luma[i];
    n++;
  }
  if (n < 32) return mask;
  const mean = sum / n;
  const data = raster.data;
  const next = mask.slice();
  let punched = 0;
  for (let i = 0; i < next.length; i++) {
    if (!next[i] || luma[i] <= mean + 35) continue;
    const o = i * 4;
    const chroma = Math.max(data[o], data[o + 1], data[o + 2]) - Math.min(data[o], data[o + 1], data[o + 2]);
    if (luma[i] < 242 && chroma < 48) continue;
    next[i] = 0;
    punched++;
  }
  if (punched < n * 0.004) return mask;
  const filled = largestComponent(fillEnclosedHoles(next, w, h), w, h);
  let kept = 0;
  for (let i = 0; i < filled.length; i++) if (filled[i]) kept++;
  if (kept < n * 0.35) return mask;
  return filled;
}

function boundaryPoints(mask: Uint8Array, w: number, h: number): Point[] {
  const pts: Point[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      if (!mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w]) pts.push({ x, y });
    }
  }
  return pts;
}

function subsample<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const out: T[] = [];
  const step = items.length / max;
  for (let i = 0; i < max; i++) out.push(items[Math.floor(i * step)]);
  return out;
}

/** Local-maximum gradients. Stone grain stays below a real border. */
function gradientPoints(raster: Raster, sensitivity: number): Point[] {
  const luma = lumaOf(raster);
  const w = raster.width;
  const h = raster.height;
  const stride = w * h > 1_500_000 ? Math.max(2, Math.ceil(Math.min(w, h) / 900)) : 1;
  const hist = new Uint32Array(256);
  let total = 0;
  for (let y = stride; y < h - stride; y += stride) {
    for (let x = stride; x < w - stride; x += stride) {
      hist[Math.min(255, gradAt(luma, w, h, x, y) >>> 2)]++;
      total++;
    }
  }
  if (!total) return [];
  const keepFrac = Math.max(0.012, 0.08 - sensitivity * 0.00055);
  let need = Math.max(160, Math.floor(total * keepFrac));
  let cutoff = 0;
  let acc = 0;
  for (let b = 255; b >= 0; b--) {
    acc += hist[b];
    if (acc >= need) {
      cutoff = b * 4;
      break;
    }
  }
  const thresh = Math.max(cutoff, 14 + sensitivity * 0.45);
  const pts: Point[] = [];
  for (let y = stride; y < h - stride; y += stride) {
    for (let x = stride; x < w - stride; x += stride) {
      const g = gradAt(luma, w, h, x, y);
      if (g < thresh) continue;
      if (gradAt(luma, w, h, x + stride, y) > g) continue;
      if (gradAt(luma, w, h, x - stride, y) > g) continue;
      if (gradAt(luma, w, h, x, y + stride) > g) continue;
      if (gradAt(luma, w, h, x, y - stride) > g) continue;
      pts.push({ x, y });
    }
  }
  return subsample(pts, 6000);
}

function distToQuad(p: Point, quad: Quad): number {
  let best = Infinity;
  for (let e = 0; e < 4; e++) {
    const a = quad[e];
    const b = quad[(e + 1) % 4];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1);
    best = Math.min(best, Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)));
  }
  return best;
}

function contourFollowsQuad(contour: Point[] | null, quad: Quad): boolean {
  if (!contour || contour.length < 8) return false;
  const sample = subsample(contour, 400);
  let near = 0;
  for (const p of sample) if (distToQuad(p, quad) <= 8) near++;
  return near / sample.length >= 0.55;
}

function contourMatchesQuad(contour: Point[] | null, quad: Quad): boolean {
  if (!contour || contour.length < 8) return false;
  if (contourFollowsQuad(contour, quad)) return true;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of contour) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const box = Math.max(1, (maxX - minX) * (maxY - minY));
  const area = Math.abs(polygonArea(quad));
  const pad = 48;
  const inside = quad.every((p) => p.x >= minX - pad && p.x <= maxX + pad && p.y >= minY - pad && p.y <= maxY + pad);
  return inside && area > box * 0.45 && area < box * 1.8;
}

function fitLine(points: Point[]): LineEq | null {
  if (points.length < 2) return null;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p.x;
    my += p.y;
  }
  mx /= points.length;
  my /= points.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of points) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const trace = sxx + syy;
  const det = sxx * syy - sxy * sxy;
  const disc = Math.sqrt(Math.max(0, trace * trace - 4 * det));
  const lambda = (trace - disc) / 2;
  let nx: number;
  let ny: number;
  if (Math.abs(sxy) > 1e-8) {
    nx = -sxy;
    ny = sxx - lambda;
  } else if (sxx <= syy) {
    nx = 1;
    ny = 0;
  } else {
    nx = 0;
    ny = 1;
  }
  const len = Math.hypot(nx, ny);
  if (len < 1e-9) return null;
  nx /= len;
  ny /= len;
  return { a: nx, b: ny, c: -(nx * mx + ny * my) };
}

function houghQuads(points: Point[], w: number, h: number): Quad[] {
  const used = subsample(points, 5000);
  const nTheta = 180;
  const maxRho = Math.ceil(Math.hypot(w, h));
  const nRho = maxRho * 2 + 1;
  const acc = new Uint32Array(nTheta * nRho);
  for (const p of used) {
    for (let t = 0; t < nTheta; t++) {
      const th = (t * Math.PI) / nTheta;
      const rho = p.x * Math.cos(th) + p.y * Math.sin(th);
      const ri = Math.round(rho) + maxRho;
      if (ri >= 0 && ri < nRho) acc[t * nRho + ri]++;
    }
  }
  let maxV = 0;
  for (let i = 0; i < acc.length; i++) if (acc[i] > maxV) maxV = acc[i];
  const minVotes = Math.max(18, Math.floor(maxV * 0.18));
  const cells: { t: number; r: number; v: number }[] = [];
  for (let t = 0; t < nTheta; t++) {
    for (let r = 0; r < nRho; r++) {
      const v = acc[t * nRho + r];
      if (v >= minVotes) cells.push({ t, r, v });
    }
  }
  cells.sort((a, b) => b.v - a.v);
  const peaks: LineEq[] = [];
  const thetaWin = (5 * Math.PI) / 180;
  const rhoWin = 16;
  for (const c of cells) {
    const rho = c.r - maxRho;
    const th = (c.t * Math.PI) / nTheta;
    const line: LineEq = { a: Math.cos(th), b: Math.sin(th), c: -rho };
    const near = peaks.some((p) => {
      const parallel = Math.abs(p.a * line.a + p.b * line.b) > Math.cos(thetaWin);
      return parallel && Math.abs(p.c - line.c) <= rhoWin;
    });
    if (near) continue;
    peaks.push(line);
    if (peaks.length >= 8) break;
  }
  if (peaks.length < 4) return [];
  const quads: Quad[] = [];
  const limit = Math.min(peaks.length, 8);
  for (let a = 0; a < limit; a++) {
    for (let b = a + 1; b < limit; b++) {
      for (let c = b + 1; c < limit; c++) {
        for (let d = c + 1; d < limit; d++) {
          const quad = quadFromLines([peaks[a], peaks[b], peaks[c], peaks[d]], points, w, h);
          if (quad) quads.push(quad);
        }
      }
    }
  }
  return quads;
}

function quadFromLines(lines: LineEq[], points: Point[], w: number, h: number): Quad | null {
  const info = lines.map((line) => {
    const near = points.filter((p) => pointLineDistance(p, line) <= 8);
    return { line, near, c: near.length ? centroid(near) : null, n: near.length };
  });
  if (info.some((item) => !item.c || item.n < 12)) return null;
  const g = centroid(info.map((item) => item.c!));
  const ordered = info.slice().sort((p, q) => Math.atan2(p.c!.y - g.y, p.c!.x - g.x) - Math.atan2(q.c!.y - g.y, q.c!.x - g.x));
  const corners: Point[] = [];
  for (let i = 0; i < 4; i++) {
    const hit = intersectLines(ordered[i].line, ordered[(i + 1) % 4].line);
    if (!hit) return null;
    corners.push(hit);
  }
  const quad = canonicalizeQuad(corners, 0);
  if (!quad || quadIssues(quad).length) return null;
  const diag = Math.hypot(w, h);
  if (quad.some((p) => dist(p, { x: w / 2, y: h / 2 }) > diag * 2.4)) return null;
  if (Math.abs(polygonArea(quad)) < w * h * 0.01) return null;
  return quad;
}

function refineQuad(quad: Quad, points: Point[]): { quad: Quad; lines: LineEq[] } | null {
  let current = quad;
  let lines: LineEq[] = [];
  for (let iter = 0; iter < 4; iter++) {
    const nextLines: LineEq[] = [];
    const band = iter === 0 ? 4.5 : 2.6;
    for (let e = 0; e < 4; e++) {
      const a = current[e];
      const b = current[(e + 1) % 4];
      const line = fitLine([a, b]);
      if (!line) return null;
      const edgeLen = dist(a, b);
      const trim = Math.min(36, edgeLen * 0.14);
      const inliers: Point[] = [];
      for (const p of points) {
        if (pointLineDistance(p, line) > band) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const L2 = dx * dx + dy * dy || 1;
        const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2;
        const along = t * edgeLen;
        if (along < trim || edgeLen - along < trim) continue;
        inliers.push(p);
      }
      const fitted = inliers.length >= 10 ? fitLine(inliers) : line;
      if (!fitted) return null;
      nextLines.push(fitted);
    }
    const corners: Point[] = [];
    for (let e = 0; e < 4; e++) {
      const hit = intersectLines(nextLines[e], nextLines[(e + 1) % 4]);
      if (!hit) return null;
      corners.push(hit);
    }
    const next = canonicalizeQuad(corners, 0);
    if (!next || quadIssues(next).length) return { quad: current, lines };
    current = next;
    lines = nextLines;
  }
  return lines.length === 4 ? { quad: current, lines } : null;
}

function convexHull(points: Point[]): Point[] {
  const pts = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function hullQuad(points: Point[], w: number, h: number): Quad | null {
  const hull = convexHull(subsample(points, 2500));
  if (hull.length < 8) return null;
  const k = Math.max(3, Math.round(hull.length / 50));
  const straight = hull.map((_, i) => {
    const n = hull.length;
    const a = hull[(i - k + n) % n];
    const c = hull[(i + k) % n];
    const b = hull[i];
    const a1 = Math.atan2(b.y - a.y, b.x - a.x);
    const a2 = Math.atan2(c.y - b.y, c.x - b.x);
    let d = a2 - a1;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    return Math.abs(d) < 0.28;
  });
  const runs: Point[][] = [];
  let current: Point[] = [];
  for (let i = 0; i < hull.length * 2; i++) {
    const idx = i % hull.length;
    if (straight[idx]) current.push(hull[idx]);
    else if (current.length) {
      runs.push(current);
      current = [];
    }
    if (i >= hull.length && runs.length && current.length === 0) break;
  }
  if (current.length) runs.push(current);
  if (runs.length > 1) {
    const first = runs[0];
    const last = runs[runs.length - 1];
    if (first[0] === hull[0] || dist(last[last.length - 1], first[0]) < 3) {
      runs[0] = last.concat(first);
      runs.pop();
    }
  }
  const lines = runs
    .filter((run) => run.length > 6)
    .map((run) => fitLine(run))
    .filter((line): line is LineEq => !!line);
  if (lines.length < 4) return null;
  const ranked = lines
    .map((line) => ({ line, n: points.filter((p) => pointLineDistance(p, line) < 3).length }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 6)
    .map((item) => item.line);
  let best: Quad | null = null;
  let bestScore = -1;
  for (let a = 0; a < ranked.length; a++) {
    for (let b = a + 1; b < ranked.length; b++) {
      for (let c = b + 1; c < ranked.length; c++) {
        for (let d = c + 1; d < ranked.length; d++) {
          const quad = quadFromLines([ranked[a], ranked[b], ranked[c], ranked[d]], points, w, h);
          if (!quad) continue;
          const score = Math.abs(polygonArea(quad));
          if (score > bestScore) {
            bestScore = score;
            best = quad;
          }
        }
      }
    }
  }
  return best;
}

export type EdgeMeasure = {
  support: [number, number, number, number];
  residualPx: [number, number, number, number];
  shifts: [number, number, number, number];
};

/** Perpendicular gradient ridge along each edge. This is measured, not assumed. */
export function measureEdges(raster: Raster, quad: Quad, sensitivity: number, reach = 8): EdgeMeasure {
  const luma = lumaOf(raster);
  const threshold = 12 + clamp(sensitivity, 0, 100) * 0.65;
  const support: number[] = [];
  const residual: number[] = [];
  const shifts: number[] = [];
  let cx = 0;
  let cy = 0;
  for (const p of quad) {
    cx += p.x;
    cy += p.y;
  }
  cx /= 4;
  cy /= 4;
  for (let e = 0; e < 4; e++) {
    const a = quad[e];
    const b = quad[(e + 1) % 4];
    const line = fitLine([a, b]);
    const offsets: number[] = [];
    const signed: number[] = [];
    let strong = 0;
    const samples = 72;
    if (!line) {
      support.push(0);
      residual.push(reach);
      shifts.push(0);
      continue;
    }
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const outwardSign = (midX - cx) * line.a + (midY - cy) * line.b >= 0 ? 1 : -1;
    for (let s = 1; s < samples; s++) {
      const t = s / samples;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const ks: number[] = [];
      const gs: number[] = [];
      for (let k = -reach; k <= reach; k += 0.5) {
        ks.push(k);
        gs.push(gradAt(luma, raster.width, raster.height, p.x + line.a * k, p.y + line.b * k));
      }
      let maxG = 0;
      for (const g of gs) if (g > maxG) maxG = g;
      let bestT = 0;
      let bestOut = -Infinity;
      let found = false;
      for (let i = 0; i < gs.length; i++) {
        const left = i === 0 ? -1 : gs[i - 1];
        const right = i === gs.length - 1 ? -1 : gs[i + 1];
        if (gs[i] < threshold || gs[i] < maxG * 0.75 || gs[i] < left || gs[i] < right) continue;
        const outward = ks[i] * outwardSign;
        if (!found || outward > bestOut) {
          found = true;
          bestOut = outward;
          bestT = ks[i];
        }
      }
      if (found) {
        strong++;
        offsets.push(Math.abs(bestT));
        signed.push(bestT);
      } else {
        offsets.push(reach);
      }
    }
    support.push(strong / (samples - 1));
    residual.push(median(offsets));
    shifts.push(signed.length >= 8 ? median(signed) : 0);
  }
  return {
    support: support as EdgeMeasure["support"],
    residualPx: residual as EdgeMeasure["residualPx"],
    shifts: shifts as EdgeMeasure["shifts"],
  };
}

export function snapQuadToRidges(raster: Raster, quad: Quad, sensitivity: number, reach = 8): Quad | null {
  const before = measureEdges(raster, quad, sensitivity, reach);
  const lines: LineEq[] = [];
  for (let e = 0; e < 4; e++) {
    const line = fitLine([quad[e], quad[(e + 1) % 4]]);
    if (!line) return null;
    if (before.support[e] < 0.28) lines.push(line);
    else lines.push({ a: line.a, b: line.b, c: line.c - before.shifts[e] });
  }
  const corners: Point[] = [];
  for (let e = 0; e < 4; e++) {
    const hit = intersectLines(lines[e], lines[(e + 1) % 4]);
    if (!hit) return null;
    corners.push(hit);
  }
  const next = canonicalizeQuad(corners, 0);
  if (!next || quadIssues(next).length) return null;
  let moved = 0;
  for (let i = 0; i < 4; i++) moved = Math.max(moved, dist(quad[i], next[i]));
  if (moved > reach + 6) return null;
  const after = measureEdges(raster, next, sensitivity, reach);
  if (edgeQuality(after) + 0.02 < edgeQuality(before)) return null;
  if (Math.min(...after.support) + 0.12 < Math.min(...before.support)) return null;
  return next;
}

const EDGE_NAMES = ["top", "right", "bottom", "left"] as const;

export type SnapJudgement = {
  quad: Quad;
  accepted: boolean;
  uncertain: boolean;
  reasons: string[];
};

/** Accept a snap only when it stays local and does not discard a previously supported edge. */
export function judgeSnap(raster: Raster, quad: Quad, sensitivity: number, reach = 8): SnapJudgement {
  const before = measureEdges(raster, quad, sensitivity, reach);
  const snapped = snapQuadToRidges(raster, quad, sensitivity, reach);
  if (!snapped) {
    return {
      quad,
      accepted: false,
      uncertain: true,
      reasons: ["Snap stayed put. The ridge fit would have left the neighborhood or weakened an edge."],
    };
  }
  const after = measureEdges(raster, snapped, sensitivity, reach);
  const reasons: string[] = [];
  let uncertain = false;
  for (let i = 0; i < 4; i++) {
    if (after.support[i] + 0.08 < before.support[i] && before.support[i] >= 0.34) {
      return {
        quad,
        accepted: false,
        uncertain: true,
        reasons: [
          `${EDGE_NAMES[i]} support would fall from ${before.support[i].toFixed(2)} to ${after.support[i].toFixed(2)}. Previous anchors kept.`,
        ],
      };
    }
    if (after.support[i] < 0.34) {
      uncertain = true;
      reasons.push(`${EDGE_NAMES[i]} support ${after.support[i].toFixed(2)} is below 0.34`);
    }
    if (after.residualPx[i] > 6) {
      uncertain = true;
      reasons.push(`${EDGE_NAMES[i]} residual ${after.residualPx[i].toFixed(1)} px`);
    }
  }
  const mean = after.support.reduce((sum, value) => sum + value, 0) / 4;
  if (Math.min(...after.support) < 0.2 && mean < 0.28) {
    return {
      quad,
      accepted: false,
      uncertain: true,
      reasons: ["No edge was strong enough to accept the snap. Previous anchors kept.", ...reasons],
    };
  }
  if (!reasons.length) reasons.push("Each edge stayed inside the snap neighborhood.");
  return { quad: snapped, accepted: true, uncertain, reasons };
}

function edgeQuality(measured: EdgeMeasure): number {
  const minS = Math.min(...measured.support);
  const meanS = measured.support.reduce((s, v) => s + v, 0) / 4;
  const meanR = measured.residualPx.reduce((s, v) => s + v, 0) / 4;
  return minS * 0.6 + meanS * 0.4 - Math.min(0.5, meanR / 20);
}

function traceContour(mask: Uint8Array, w: number, h: number): Point[] | null {
  let sx = -1;
  let sy = -1;
  for (let y = 0; y < h && sx < 0; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) {
        sx = x;
        sy = y;
        break;
      }
    }
  }
  if (sx < 0) return null;
  const dirs = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
  ];
  const pts: Point[] = [];
  let cx = sx;
  let cy = sy;
  let dir = 4;
  const limit = Math.min(w * h, 80_000);
  for (let step = 0; step < limit; step++) {
    pts.push({ x: cx, y: cy });
    let found = false;
    const begin = (dir + 6) % 8;
    for (let i = 0; i < 8; i++) {
      const d = (begin + i) % 8;
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (nx >= 0 && ny >= 0 && nx < w && ny < h && mask[ny * w + nx]) {
        cx = nx;
        cy = ny;
        dir = d;
        found = true;
        break;
      }
    }
    if (!found) break;
    if (pts.length > 8 && cx === sx && cy === sy) break;
  }
  return pts.length > 16 ? pts : null;
}

function simplify(points: Point[], epsilon: number): Point[] {
  if (points.length < 4) return points;
  const closed = dist(points[0], points[points.length - 1]) < 1.5;
  const work = closed ? points.slice(0, -1) : points.slice();
  const keep = new Uint8Array(work.length);
  keep[0] = 1;
  keep[work.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, work.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let maxD = 0;
    let idx = -1;
    const line = fitLine([work[a], work[b]]);
    if (!line) continue;
    for (let i = a + 1; i < b; i++) {
      const d = pointLineDistance(work[i], line);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx >= 0 && maxD > epsilon) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = work.filter((_, i) => keep[i]);
  return out.length > 500 ? subsample(out, 500) : out;
}

function cornerRadius(quad: Quad, contour: Point[] | null): number | null {
  if (!contour || contour.length < 8) return null;
  const radii = quad.map((corner) => {
    let best = Infinity;
    for (const p of contour) best = Math.min(best, dist(corner, p));
    return best;
  });
  return median(radii);
}

function quadKey(quad: Quad): string {
  return quad.map((p) => `${Math.round(p.x / 6)}:${Math.round(p.y / 6)}`).join("|");
}

function* detectionSteps(raster: Raster, params: DetectParams): Generator<number, Detection> {
  yield 0;
  const built = buildMask(raster, params);
  const warnings: string[] = [];
  if (built.warning) warnings.push(built.warning);
  yield 0.2;
  const points = boundaryPoints(built.mask, raster.width, raster.height);
  const traced = traceContour(built.mask, raster.width, raster.height);
  const maskContour = traced ? simplify(traced, 1.35) : simplify(convexHull(subsample(points, 2000)), 1.35);
  yield 0.36;
  const edges = gradientPoints(raster, params.sensitivity);
  const candidates: Quad[] = [];
  if (points.length >= 40) {
    for (const quad of houghQuads(points, raster.width, raster.height)) candidates.push(quad);
    const fromHull = hullQuad(points, raster.width, raster.height);
    if (fromHull) candidates.push(fromHull);
  }
  if (edges.length >= 40) {
    for (const quad of houghQuads(edges, raster.width, raster.height)) candidates.push(quad);
    const fromEdges = hullQuad(edges, raster.width, raster.height);
    if (fromEdges) candidates.push(fromEdges);
  }
  if (params.proposal && quadIssues(params.proposal).length === 0) candidates.unshift(params.proposal);
  const solid = withoutExteriorSpecular(built.mask, raster);
  if (solid !== built.mask) {
    const solidPoints = boundaryPoints(solid, raster.width, raster.height);
    if (solidPoints.length >= 40) {
      for (const quad of houghQuads(solidPoints, raster.width, raster.height)) candidates.push(quad);
      const fromSolid = hullQuad(solidPoints, raster.width, raster.height);
      if (fromSolid) candidates.push(fromSolid);
    }
  }
  yield 0.62;
  const overlayFallback = subsample(edges.length ? edges : points, 500);
  const reach = clamp(params.searchRadius ?? 8, 2, 28);
  if (!candidates.length) {
    warnings.push("Not enough boundary evidence to fit a quadrilateral.");
    return empty(built.fraction, overlayFallback, maskContour, warnings);
  }

  type Choice = {
    quad: Quad;
    lines: LineEq[];
    support: number;
    minSupport: number;
    residual: number;
    area: number;
    quality: number;
    coverage: number;
    precision: number;
  };
  const choices: Choice[] = [];
  const seen = new Set<string>();
  const refinePool = edges.length >= 40 ? subsample(edges, 4000) : subsample(points, 3500);
  for (let index = 0; index < candidates.length; index++) {
    const quad = candidates[index];
    if (seen.has(quadKey(quad))) continue;
    seen.add(quadKey(quad));
    const refined = refineQuad(quad, refinePool) ?? { quad, lines: [] as LineEq[] };
    const snapped = snapQuadToRidges(raster, refined.quad, params.sensitivity, reach) ?? refined.quad;
    const turned = canonicalizeQuad(snapped, params.orientationTurns);
    if (!turned || quadIssues(turned).length) continue;
    const measured = measureEdges(raster, turned, params.sensitivity, reach);
    const support = measured.support.reduce((s, v) => s + v, 0) / 4;
    const minSupport = Math.min(...measured.support);
    const residual = measured.residualPx.reduce((s, v) => s + v, 0) / 4;
    const area = Math.abs(polygonArea(turned));
    const transition = edgeTransition(raster, turned);
    let quality =
      support * 0.25 +
      minSupport * 0.35 +
      (1 - Math.min(1, residual / 8)) * 0.1 +
      Math.min(1, transition.mean / 36) * 0.15 +
      transition.stable * 0.15;
    const frac = area / (raster.width * raster.height);
    if (frac < 0.035) quality *= 0.45;
    if (frac > 0.93) quality *= 0.8;
    const objectLike = built.fraction >= 0.02 && built.fraction <= 0.85;
    const agreement = objectLike
      ? maskAgreement(solid, raster.width, raster.height, turned)
      : { coverage: 1, precision: 1 };
    quality = penalizeObjectMismatch(quality, agreement.coverage, agreement.precision, objectLike);
    if (params.aspectHint && params.aspectHint > 0) {
      const widthPx = (dist(turned[0], turned[1]) + dist(turned[3], turned[2])) / 2;
      const heightPx = (dist(turned[0], turned[3]) + dist(turned[1], turned[2])) / 2;
      const raw = widthPx / Math.max(heightPx, 1e-6);
      const gap = Math.abs(raw - params.aspectHint) / Math.max(raw, params.aspectHint, 1e-6);
      if (gap > 0.08) quality *= Math.max(0.5, 1 - (gap - 0.08) * 1.5);
    }
    choices.push({
      quad: turned,
      lines: refined.lines.length === 4 ? refined.lines : [],
      support,
      minSupport,
      residual,
      area,
      quality,
      coverage: agreement.coverage,
      precision: agreement.precision,
    });
    yield 0.62 + 0.3 * ((index + 1) / candidates.length);
  }
  const objectLike = built.fraction >= 0.02 && built.fraction <= 0.85;
  const agrees = (choice: { coverage: number; precision: number }) =>
    objectLike && choice.coverage >= 0.55 && choice.precision >= 0.42;
  const supported = choices.filter((c) => (c.support >= 0.45 && c.residual <= 4.5) || agrees(c));
  const pool = supported.length ? supported : choices.filter((c) => c.minSupport >= 0.18 || c.support >= 0.22 || agrees(c));
  const usable = (pool.length ? pool : choices).slice();
  if (!usable.length) {
    warnings.push("No stable four-edge fit. Place the anchors yourself.");
    return empty(built.fraction, overlayFallback, maskContour, warnings);
  }
  const winner = params.rank === "support-area" ? rankBySupportArea(usable, params.sensitivity) : rankByObject(usable, raster, params.proposal ?? null);
  const measured = measureEdges(raster, winner.quad, params.sensitivity, reach);
  const meanSupport = measured.support.reduce((s, v) => s + v, 0) / 4;
  const names = ["top", "right", "bottom", "left"];
  const weak = measured.support.map((value, index) => (value < 0.34 ? names[index] : null)).filter((name): name is string => !!name);
  const confident = weak.length === 0 && meanSupport >= 0.45 && measured.residualPx.every((value) => value <= 5.5);
  if (!confident) {
    warnings.unshift(
      weak.length
        ? `Uncertain ${weak.join(" and ")} — not enough continuous support to confirm this boundary.`
        : "This boundary is only a candidate. Confirm it or detect again.",
    );
  } else {
    warnings.unshift("All four edges have continuous support. This is still a measurement, not a confirmation.");
  }
  const matched = contourMatchesQuad(maskContour, winner.quad);
  const alternates = usable
    .filter((choice) => quadKey(choice.quad) !== quadKey(winner.quad))
    .sort((a, b) => b.quality - a.quality)
    .slice(0, 3)
    .map((choice) => choice.quad);
  const ranked = usable
    .slice()
    .sort((a, b) => b.quality - a.quality || b.minSupport - a.minSupport)
    .map((choice) => ({
      quad: choice.quad,
      support: choice.support,
      minSupport: choice.minSupport,
      residual: choice.residual,
      quality: choice.quality,
    }));
  return {
    corners: winner.quad,
    lines: winner.lines.length === 4 ? winner.lines : null,
    overlayPoints: overlayFallback,
    contour: matched ? maskContour : null,
    cornerRadiusPx: matched ? cornerRadius(winner.quad, maskContour) : null,
    support: measured.support,
    residualPx: measured.residualPx,
    foregroundFraction: built.fraction,
    alternateQuads: alternates,
    ranked,
    confident,
    explanation: warnings[0] ?? "",
    warnings,
  };
}

export function detectOuterBoundary(raster: Raster, params: DetectParams): Detection {
  const steps = detectionSteps(raster, params);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** Same measurement, pausing at each finished stage so a caller can show real progress. */
async function detectReportingRaw(
  raster: Raster,
  params: DetectParams,
  onProgress: (fraction: number) => void | Promise<void>,
): Promise<Detection> {
  const steps = detectionSteps(raster, params);
  let step = steps.next();
  while (!step.done) {
    await onProgress(step.value);
    step = steps.next();
  }
  return step.value;
}

function detectionStrength(detection: Detection): { mean: number; min: number; max: number } {
  if (!detection.corners || !detection.support) return { mean: 0, min: 0, max: 0 };
  const support = detection.support;
  const mean = support.reduce((sum, value) => sum + value, 0) / 4;
  return { mean, min: Math.min(...support), max: Math.max(...support) };
}

function detectionAcceptable(detection: Detection): boolean {
  const strength = detectionStrength(detection);
  return strength.mean >= 0.34 && strength.min >= 0.12;
}

export const SEARCH_LONG_EDGE = 1200;

export function downscaleRaster(raster: Raster, maxSide: number): Raster {
  const scale = Math.min(1, maxSide / Math.max(raster.width, raster.height));
  if (scale >= 0.999) return raster;
  const width = Math.max(1, Math.round(raster.width * scale));
  const height = Math.max(1, Math.round(raster.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(raster.height - 1, Math.round((y + 0.5) / scale - 0.5));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(raster.width - 1, Math.round((x + 0.5) / scale - 0.5));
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

function scalePoint(point: Point, sx: number, sy: number): Point {
  return { x: point.x * sx, y: point.y * sy };
}

function scaleQuadBy(quad: Quad, sx: number, sy: number): Quad {
  return quad.map((point) => scalePoint(point, sx, sy)) as Quad;
}

/** Search on a bounded raster, then accept only a candidate the original pixels still support. */
export async function detectReporting(
  raster: Raster,
  params: DetectParams,
  onProgress: (fraction: number) => void | Promise<void>,
): Promise<Detection> {
  const long = Math.max(raster.width, raster.height);
  const working = long <= SEARCH_LONG_EDGE ? raster : downscaleRaster(raster, SEARCH_LONG_EDGE);
  let found = await detectReportingRaw(working, params, onProgress);
  if (!params.lockDetection && !detectionAcceptable(found)) {
    const trials: Array<Partial<DetectParams>> = [];
    if (!params.lockSensitivity) {
      trials.push({ sensitivity: clamp(params.sensitivity - 16, 0, 100) });
      trials.push({ sensitivity: clamp(params.sensitivity + 20, 0, 100) });
    }
    if (!params.lockColor) trials.push({ colorTolerance: clamp(params.colorTolerance + 28, 0, 100) });
    if (!params.lockRadius) trials.push({ searchRadius: clamp((params.searchRadius ?? 8) + 10, 2, 28) });
    let tried = 0;
    for (const patch of trials) {
      if (tried >= 4 || detectionAcceptable(found)) break;
      const sensitivity = patch.sensitivity ?? params.sensitivity;
      const colorTolerance = patch.colorTolerance ?? params.colorTolerance;
      const searchRadius = patch.searchRadius ?? params.searchRadius;
      if (sensitivity === params.sensitivity && colorTolerance === params.colorTolerance && searchRadius === params.searchRadius) continue;
      tried += 1;
      const next = await detectReportingRaw(working, { ...params, ...patch, lockDetection: true }, async () => {});
      if (detectionStrength(next).mean > detectionStrength(found).mean) found = next;
    }
  }
  if (working === raster) return found;
  return acceptSearchedDetection(raster, found, params, raster.width / working.width, raster.height / working.height);
}

/** Corners from a reduced search, accepted only when the original pixels still support them. */
export function acceptSearchedDetection(
  raster: Raster,
  found: Detection,
  params: DetectParams,
  scaleX: number,
  scaleY: number,
): Detection {
  if (Math.abs(scaleX - 1) < 1e-9 && Math.abs(scaleY - 1) < 1e-9) return found;
  if (!found.corners) return found;
  const quad = scaleQuadBy(found.corners, scaleX, scaleY);
  const reach = clamp(Math.round((params.searchRadius ?? 8) * Math.max(scaleX, scaleY)), 4, 80);
  const snappedRaw = snapQuadToRidges(raster, quad, params.sensitivity, reach);
  let snapped = snappedRaw ?? quad;
  if (snappedRaw) {
    const full = buildMask(raster, params);
    const solidFull = withoutExteriorSpecular(full.mask, raster);
    if (full.fraction >= 0.02 && full.fraction <= 0.85) {
      const before = maskAgreement(solidFull, raster.width, raster.height, quad);
      const after = maskAgreement(solidFull, raster.width, raster.height, snappedRaw);
      if (after.coverage < before.coverage - 0.08 || after.precision < before.precision - 0.08) snapped = quad;
    }
  }
  if (quadIssues(snapped).length) {
    return { ...found, corners: null, warnings: [...found.warnings, "The scaled candidate was not a usable quadrilateral on the original."] };
  }
  const measured = measureEdges(raster, snapped, params.sensitivity, reach);
  const coarseMin = found.support && found.support.length === 4 ? Math.min(...found.support) : 0;
  const fullMin = Math.min(...measured.support);
  const lostOnRefine = coarseMin >= 0.34 && fullMin < 0.12;
  if (Math.max(...measured.support) < 0.08 || lostOnRefine) {
    return {
      ...found,
      corners: null,
      support: measured.support,
      residualPx: measured.residualPx,
      warnings: [...found.warnings, "Full-resolution edges did not support that candidate. It was not kept."],
    };
  }
  return {
    ...found,
    corners: snapped,
    support: measured.support,
    residualPx: measured.residualPx,
    alternateQuads: (found.alternateQuads ?? []).map((item) => scaleQuadBy(item, scaleX, scaleY)),
    overlayPoints: found.overlayPoints.map((point) => scalePoint(point, scaleX, scaleY)),
  };
}

/** Share of the separated object a quad covers, and how little bare surround it includes. */
function maskAgreement(mask: Uint8Array, w: number, h: number, quad: Quad): { coverage: number; precision: number } {
  const stride = Math.max(1, Math.round(Math.sqrt((w * h) / 24000)));
  let object = 0;
  let inside = 0;
  let both = 0;
  for (let y = 0; y < h; y += stride) {
    for (let x = 0; x < w; x += stride) {
      const on = mask[y * w + x] === 1;
      const inn = pointInPoly(x + 0.5, y + 0.5, quad);
      if (on) object++;
      if (inn) inside++;
      if (on && inn) both++;
    }
  }
  return { coverage: object ? both / object : 0, precision: inside ? both / inside : 0 };
}

/**
 * A foil streak or a patch of interior ink can outscore the card on contrast alone.
 * When a real object was separated from the surround, a quad that misses it or is
 * mostly background is not a better boundary.
 */
function penalizeObjectMismatch(quality: number, coverage: number, precision: number, objectLike: boolean): number {
  if (!objectLike) return quality;
  let next = quality;
  if (coverage < 0.55) next *= 0.35 * (coverage / 0.55) ** 2;
  if (precision < 0.42) next *= 0.35 * (precision / 0.42) ** 2;
  return next;
}

function rankBySupportArea(usable: Array<{ quad: Quad; lines: LineEq[]; support: number; area: number }>, sensitivity: number) {
  const ranked = usable.slice().sort((a, b) => b.support - a.support);
  const slack = Math.max(0.05, 0.26 - sensitivity * 0.0045);
  const band = ranked.filter((choice) => choice.support >= ranked[0].support - slack);
  band.sort((a, b) => b.area - a.area || b.support - a.support);
  return band[0];
}

function rankByObject(
  usable: Array<{
    quad: Quad;
    lines: LineEq[];
    support: number;
    minSupport: number;
    area: number;
    quality: number;
    coverage: number;
    precision: number;
  }>,
  raster: Raster,
  proposal: Quad | null,
) {
  let pool = usable;
  if (proposal && quadIssues(proposal).length === 0) {
    const diag = Math.hypot(raster.width, raster.height);
    const near = usable.filter((choice) => cornerMedian(choice.quad, proposal) < diag * 0.12);
    if (near.length) pool = near;
  }
  const viable = pool.filter(
    (choice) => (choice.minSupport >= 0.3 && choice.support >= 0.4) || (choice.coverage >= 0.55 && choice.precision >= 0.42),
  );
  const ranked = (viable.length ? viable : pool).slice().sort((a, b) => b.quality - a.quality || b.minSupport - a.minSupport);
  let best = ranked[0];
  const near = ranked.filter((choice) => choice.quality >= best.quality - 0.04);
  near.sort((a, b) => b.coverage - a.coverage || b.precision - a.precision || b.quality - a.quality);
  best = near[0];
  const enclosing = ranked.filter(
    (choice) =>
      choice !== best &&
      choice.area > best.area * 1.12 &&
      choice.minSupport >= Math.max(0.22, best.minSupport - 0.28) &&
      choice.quality >= best.quality - 0.28 &&
      choice.precision >= Math.min(0.92, best.precision - 0.12) &&
      quadContains(choice.quad, best.quad),
  );
  if (!enclosing.length) return best;
  enclosing.sort((a, b) => b.minSupport - a.minSupport || b.area - a.area);
  return enclosing[0];
}

function cornerMedian(found: Quad, truth: Quad): number {
  const errors = found.map((point, index) => Math.hypot(point.x - truth[index].x, point.y - truth[index].y)).sort((a, b) => a - b);
  const mid = Math.floor(errors.length / 2);
  return errors.length % 2 ? errors[mid] : (errors[mid - 1] + errors[mid]) / 2;
}

function quadContains(outer: Quad, inner: Quad): boolean {
  if (Math.abs(polygonArea(outer)) <= Math.abs(polygonArea(inner)) * 1.05) return false;
  return inner.every((point) => pointInPoly(point.x, point.y, outer));
}

function edgeTransition(raster: Raster, quad: Quad): { mean: number; stable: number } {
  const distances: number[] = [];
  let cx = 0;
  let cy = 0;
  for (const point of quad) {
    cx += point.x;
    cy += point.y;
  }
  cx /= 4;
  cy /= 4;
  for (let edge = 0; edge < 4; edge++) {
    const a = quad[edge];
    const b = quad[(edge + 1) % 4];
    const line = fitLine([a, b]);
    if (!line) continue;
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const outward = (midX - cx) * line.a + (midY - cy) * line.b >= 0 ? 1 : -1;
    for (let s = 2; s <= 6; s++) {
      const t = s / 8;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      const inside = pixelAt(raster, x - line.a * outward * 5, y - line.b * outward * 5);
      const outside = pixelAt(raster, x + line.a * outward * 5, y + line.b * outward * 5);
      if (!inside || !outside) continue;
      distances.push(Math.hypot(inside[0] - outside[0], inside[1] - outside[1], inside[2] - outside[2]));
    }
  }
  if (!distances.length) return { mean: 0, stable: 0 };
  const mean = distances.reduce((sum, value) => sum + value, 0) / distances.length;
  const variance = distances.reduce((sum, value) => sum + (value - mean) ** 2, 0) / distances.length;
  const stable = mean <= 1 ? 0 : Math.max(0, 1 - Math.sqrt(variance) / mean);
  return { mean, stable };
}

function pixelAt(raster: Raster, x: number, y: number): [number, number, number] | null {
  const xi = Math.round(x);
  const yi = Math.round(y);
  if (xi < 0 || yi < 0 || xi >= raster.width || yi >= raster.height) return null;
  const o = (yi * raster.width + xi) * 4;
  return [raster.data[o], raster.data[o + 1], raster.data[o + 2]];
}

function empty(fraction: number, overlayPoints: Point[], contour: Point[] | null, warnings: string[]): Detection {
  return {
    corners: null,
    lines: null,
    overlayPoints,
    contour,
    cornerRadiusPx: null,
    support: null,
    residualPx: null,
    foregroundFraction: fraction,
    alternateQuads: [],
    ranked: [],
    confident: false,
    explanation: warnings[0] ?? "No boundary.",
    warnings,
  };
}

export function defaultQuad(w: number, h: number, turns: 0 | 1 | 2 | 3): Quad {
  const mx = w * 0.14;
  const my = h * 0.14;
  const q: Quad = [
    { x: mx, y: my },
    { x: w - mx, y: my },
    { x: w - mx, y: h - my },
    { x: mx, y: h - my },
  ];
  return canonicalizeQuad(q, turns) ?? q;
}
