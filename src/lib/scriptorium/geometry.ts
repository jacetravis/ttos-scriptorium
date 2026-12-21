import type { AspectSetting, CanvasSpec, EdgeId, Point, Quad } from "./types.ts";

export function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function centroid(points: Point[]): Point {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  const n = points.length || 1;
  return { x: x / n, y: y / n };
}

/** Signed area. Positive means clockwise in y-down coordinates. */
export function polygonArea(points: Point[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

export function lineThrough(p: Point, q: Point): { a: number; b: number; c: number } | null {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return null;
  const a = dy / len;
  const b = -dx / len;
  return { a, b, c: -(a * p.x + b * p.y) };
}

export function intersectLines(
  l1: { a: number; b: number; c: number },
  l2: { a: number; b: number; c: number },
): Point | null {
  const det = l1.a * l2.b - l2.a * l1.b;
  if (Math.abs(det) < 1e-10) return null;
  const x = (l1.b * l2.c - l2.b * l1.c) / det;
  const y = (l2.a * l1.c - l1.a * l2.c) / det;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

export function pointLineDistance(p: Point, line: { a: number; b: number; c: number }): number {
  return Math.abs(line.a * p.x + line.b * p.y + line.c);
}

export function signedLineDistance(p: Point, line: { a: number; b: number; c: number }): number {
  return line.a * p.x + line.b * p.y + line.c;
}

function segmentsProperlyCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const cross = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const c1 = cross(a, b, c);
  const c2 = cross(a, b, d);
  const c3 = cross(c, d, a);
  const c4 = cross(c, d, b);
  if (c1 === 0 || c2 === 0 || c3 === 0 || c4 === 0) return false;
  return c1 > 0 !== c2 > 0 && c3 > 0 !== c4 > 0;
}

export function isSelfIntersecting(q: Quad): boolean {
  return segmentsProperlyCross(q[0], q[1], q[2], q[3]) || segmentsProperlyCross(q[1], q[2], q[3], q[0]);
}

export function quadIssues(q: Quad | null): string[] {
  if (!q) return ["No quadrilateral."];
  const issues: string[] = [];
  for (const p of q) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) issues.push("A corner is not finite.");
  }
  if (issues.length) return issues;
  const area = Math.abs(polygonArea(q));
  if (area < 16) issues.push("Quadrilateral is degenerate.");
  for (let i = 0; i < 4; i++) {
    if (dist(q[i], q[(i + 1) % 4]) < 2) issues.push("An edge is too short.");
  }
  if (isSelfIntersecting(q)) issues.push("Quadrilateral is self-intersecting.");
  return issues;
}

/**
 * Order four points TL, TR, BR, BL.
 * Clockwise in y-down. The first edge is the one whose midpoint is highest
 * in the image (smallest y), then `turns` extra quarter-turns. This is not
 * “smallest x+y”.
 */
/**
 * Fourth corner from the other three. Parallelogram is unique.
 * The circle pair is triangulation: each new edge copies the length of the
 * opposite known edge. The caller keeps a result only when the photograph supports it.
 */
export function completeMissingCorner(quad: Quad, index: 0 | 1 | 2 | 3): { parallelogram: Point; triangulated: Point | null } | null {
  if (quadIssues(quad).length) return null;
  const opposite = quad[(index + 2) % 4];
  const prev = quad[(index + 3) % 4];
  const next = quad[(index + 1) % 4];
  const parallelogram = { x: prev.x + next.x - opposite.x, y: prev.y + next.y - opposite.y };
  const radiusPrev = dist(opposite, next);
  const radiusNext = dist(opposite, prev);
  const triangulated = circleIntersection(prev, radiusPrev, next, radiusNext, opposite);
  return { parallelogram, triangulated };
}

function circleIntersection(c1: Point, r1: number, c2: Point, r2: number, awayFrom: Point): Point | null {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  if (!(d > 1e-6) || d > r1 + r2 || d < Math.abs(r1 - r2)) return null;
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = r1 * r1 - a * a;
  if (h2 < 0) return null;
  const h = Math.sqrt(h2);
  const mx = c1.x + (a * dx) / d;
  const my = c1.y + (a * dy) / d;
  const rx = (-dy * h) / d;
  const ry = (dx * h) / d;
  const p1 = { x: mx + rx, y: my + ry };
  const p2 = { x: mx - rx, y: my - ry };
  return dist(p1, awayFrom) >= dist(p2, awayFrom) ? p1 : p2;
}

export function canonicalizeQuad(points: Point[], turns: 0 | 1 | 2 | 3 = 0): Quad | null {
  if (points.length !== 4) return null;
  if (points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  const g = centroid(points);
  const ordered = points
    .slice()
    .sort((a, b) => Math.atan2(a.y - g.y, a.x - g.x) - Math.atan2(b.y - g.y, b.x - g.x));
  let q = ordered as Quad;
  if (polygonArea(q) < 0) q = [q[0], q[3], q[2], q[1]];
  let best = 0;
  let bestY = Infinity;
  for (let i = 0; i < 4; i++) {
    const mid = (q[i].y + q[(i + 1) % 4].y) / 2;
    if (mid < bestY) {
      bestY = mid;
      best = i;
    }
  }
  const rotated: Point[] = [];
  for (let k = 0; k < 4; k++) rotated.push({ ...q[(best + k) % 4] });
  for (let t = 0; t < turns; t++) {
    const first = rotated.shift();
    if (first) rotated.push(first);
  }
  return [rotated[0], rotated[1], rotated[2], rotated[3]];
}

function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const div = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

function matMul(A: number[], B: number[]): number[] {
  const C = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      for (let k = 0; k < 3; k++) C[r * 3 + c] += A[r * 3 + k] * B[k * 3 + c];
    }
  }
  return C;
}

function normalizing(pts: Point[]): { s: number; mx: number; my: number } {
  const c = centroid(pts);
  let scale = 0;
  for (const p of pts) scale += Math.hypot(p.x - c.x, p.y - c.y);
  scale /= pts.length || 1;
  return { s: Math.SQRT2 / (scale || 1), mx: c.x, my: c.y };
}

/** Homography mapping src → dst. Row-major 3×3. Null if the system is singular. */
export function homography(src: Quad, dst: Quad): number[] | null {
  const ns = normalizing(src);
  const nd = normalizing(dst);
  const srcN = src.map((p) => ({ x: ns.s * (p.x - ns.mx), y: ns.s * (p.y - ns.my) }));
  const dstN = dst.map((p) => ({ x: nd.s * (p.x - nd.mx), y: nd.s * (p.y - nd.my) }));
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const x = srcN[i].x;
    const y = srcN[i].y;
    const u = dstN[i].x;
    const v = dstN[i].y;
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]);
    b.push(v);
  }
  const h = solveLinear(A, b);
  if (!h || h.some((v) => !Number.isFinite(v))) return null;
  const Hn = [...h, 1];
  const Tsrc = [ns.s, 0, -ns.s * ns.mx, 0, ns.s, -ns.s * ns.my, 0, 0, 1];
  const invTdst = [1 / nd.s, 0, nd.mx, 0, 1 / nd.s, nd.my, 0, 0, 1];
  const H = matMul(invTdst, matMul(Hn, Tsrc));
  if (H.some((v) => !Number.isFinite(v))) return null;
  if (Math.abs(H[8]) > 1e-12) {
    for (let i = 0; i < 9; i++) H[i] /= H[8];
  }
  return H;
}

export function applyH(H: number[], p: Point): Point {
  const x = H[0] * p.x + H[1] * p.y + H[2];
  const y = H[3] * p.x + H[4] * p.y + H[5];
  const w = H[6] * p.x + H[7] * p.y + H[8];
  return { x: x / w, y: y / w };
}

export function invert3(m: number[]): number[] | null {
  const a = m[0],
    b = m[1],
    c = m[2],
    d = m[3],
    e = m[4],
    f = m[5],
    g = m[6],
    h = m[7],
    i = m[8];
  const c00 = e * i - f * h;
  const c01 = -(d * i - f * g);
  const c02 = d * h - e * g;
  const c10 = -(b * i - c * h);
  const c11 = a * i - c * g;
  const c12 = -(a * h - b * g);
  const c20 = b * f - c * e;
  const c21 = -(a * f - c * d);
  const c22 = a * e - b * d;
  const det = a * c00 + b * c01 + c * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-14) return null;
  const inv = 1 / det;
  return [c00 * inv, c10 * inv, c20 * inv, c01 * inv, c11 * inv, c21 * inv, c02 * inv, c12 * inv, c22 * inv];
}

export function referenceSize(widthOverHeight: number, longEdge: number): { width: number; height: number } {
  const edge = Math.max(32, Math.round(longEdge));
  if (widthOverHeight >= 1) {
    return { width: edge, height: Math.max(1, Math.round(edge / widthOverHeight)) };
  }
  return { width: Math.max(1, Math.round(edge * widthOverHeight)), height: edge };
}

export function quadToRect(
  quad: Quad,
  width: number,
  height: number,
): { H: number[]; inverse: number[] } | null {
  const dst: Quad = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  const H = homography(quad, dst);
  if (!H) return null;
  const inverse = invert3(H);
  if (!inverse) return null;
  return { H, inverse };
}

export function mappingRoundtripPx(quad: Quad, H: number[], inverse: number[], refW: number, refH: number): number {
  const dst = [
    { x: 0, y: 0 },
    { x: refW, y: 0 },
    { x: refW, y: refH },
    { x: 0, y: refH },
  ];
  let max = 0;
  for (let i = 0; i < 4; i++) {
    const forward = applyH(H, quad[i]);
    const back = applyH(inverse, dst[i]);
    if (![forward.x, forward.y, back.x, back.y].every(Number.isFinite)) return Infinity;
    max = Math.max(max, dist(forward, dst[i]), dist(back, quad[i]));
  }
  return max;
}

export type OffsetInput = {
  global: number;
  perEdge: Record<EdgeId, number>;
  unit: "px" | "relative";
  /** Extra inward inset in rectified pixels (positive shrinks). */
  insetPx: number;
};

export function cropWindow(refW: number, refH: number, offsets: OffsetInput): CanvasSpec & { x1: number; y1: number } {
  const unit = offsets.unit;
  const g = offsets.global;
  const side = (edge: EdgeId, span: number) => {
    const signed = unit === "relative" ? offsets.perEdge[edge] * span : offsets.perEdge[edge];
    const global = unit === "relative" ? g * Math.min(refW, refH) : g;
    return signed + global;
  };
  const left = side("left", refW) - offsets.insetPx;
  const right = side("right", refW) - offsets.insetPx;
  const top = side("top", refH) - offsets.insetPx;
  const bottom = side("bottom", refH) - offsets.insetPx;
  const x0 = -left;
  const y0 = -top;
  const x1 = refW + right;
  const y1 = refH + bottom;
  const width = Math.round(x1 - x0);
  const height = Math.round(y1 - y0);
  return { x0, y0, x1, y1, width, height };
}

export function mappingCoverage(
  inverse: number[],
  canvas: CanvasSpec,
  sourceW: number,
  sourceH: number,
): number {
  const pixels = canvas.width * canvas.height;
  const stride = pixels > 900_000 ? 4 : pixels > 250_000 ? 2 : 1;
  let inside = 0;
  let total = 0;
  for (let v = 0; v < canvas.height; v += stride) {
    for (let u = 0; u < canvas.width; u += stride) {
      total++;
      const p = applyH(inverse, { x: canvas.x0 + u + 0.5, y: canvas.y0 + v + 0.5 });
      if (p.x >= 0 && p.y >= 0 && p.x <= sourceW - 1 && p.y <= sourceH - 1) inside++;
    }
  }
  return total ? inside / total : 0;
}

export function pointInPoly(x: number, y: number, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const yi = poly[i].y;
    const yj = poly[j].y;
    const intersect = yi > y !== yj > y && x < ((poly[j].x - poly[i].x) * (y - yi)) / (yj - yi) + poly[i].x;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function photographedLongEdge(quad: Quad): number {
  const width = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2;
  const height = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2;
  return Math.max(32, Math.round(Math.max(width, height)));
}

/**
 * Aspect of a rectangle viewed by a camera with square pixels and a principal
 * point at the image center. Falls back to raw edge lengths when that model
 * does not fit. Never claimed as a known physical measurement.
 */
export function estimateRectangleAspect(
  quad: Quad,
  imageW: number,
  imageH: number,
): { widthOverHeight: number; reliable: boolean; note: string } {
  const [tl, tr, br, bl] = quad;
  const widthPx = (dist(tl, tr) + dist(bl, br)) / 2;
  const heightPx = (dist(tl, bl) + dist(tr, br)) / 2;
  const raw = widthPx / Math.max(heightPx, 1e-6);
  const rawNote =
    "Estimated from photographed edge lengths because a centered camera model did not fit. Not a known physical measurement.";
  const top = lineThrough(tl, tr);
  const bottom = lineThrough(bl, br);
  const left = lineThrough(tl, bl);
  const right = lineThrough(tr, br);
  if (!top || !bottom || !left || !right) {
    return { widthOverHeight: raw, reliable: false, note: rawNote };
  }
  const vx = intersectLines(top, bottom);
  const vy = intersectLines(left, right);
  const cx = imageW / 2;
  const cy = imageH / 2;
  const diag = Math.hypot(imageW, imageH);
  if (!vx || !vy || dist(vx, { x: cx, y: cy }) > diag * 40 || dist(vy, { x: cx, y: cy }) > diag * 40) {
    return {
      widthOverHeight: raw,
      reliable: false,
      note: "Edges are nearly parallel, so this is a raw edge-length estimate, not a known physical measurement.",
    };
  }
  const dot = (vx.x - cx) * (vy.x - cx) + (vx.y - cy) * (vy.y - cy);
  if (!(dot < -1)) {
    return { widthOverHeight: raw, reliable: false, note: rawNote };
  }
  const f = Math.sqrt(-dot);
  const ray = (p: Point) => [(p.x - cx) / f, (p.y - cy) / f, 1];
  const norm = (v: number[]) => {
    const n = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / n, v[1] / n, v[2] / n];
  };
  const cross = (p: number[], q: number[]) => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
  ];
  const dot3 = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  let nrm = norm(cross(norm(ray(vx)), norm(ray(vy))));
  const measure = (normal: number[]) => {
    const hit = (p: Point) => {
      const d = ray(p);
      const denom = dot3(normal, d);
      if (Math.abs(denom) < 1e-9) return null;
      const t = 1 / denom;
      if (!(t > 0)) return null;
      return [d[0] * t, d[1] * t, d[2] * t];
    };
    const P = [tl, tr, br, bl].map(hit);
    if (P.some((p) => !p)) return null;
    const d3 = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const width = (d3(P[0]!, P[1]!) + d3(P[3]!, P[2]!)) / 2;
    const height = (d3(P[0]!, P[3]!) + d3(P[1]!, P[2]!)) / 2;
    if (!(width > 1e-6 && height > 1e-6)) return null;
    return width / height;
  };
  const ratio = measure(nrm) ?? measure(nrm.map((v) => -v));
  if (ratio == null || !Number.isFinite(ratio) || ratio < 0.02 || ratio > 50) {
    return { widthOverHeight: raw, reliable: false, note: rawNote };
  }
  return {
    widthOverHeight: ratio,
    reliable: true,
    note: "Estimated by treating the boundary as a rectangle seen with square pixels and a centered principal point. Not a known physical measurement.",
  };
}

export function aspectIsUsable(aspect: AspectSetting): boolean {
  return (
    (aspect.mode === "known" || aspect.mode === "estimated") &&
    aspect.widthOverHeight != null &&
    Number.isFinite(aspect.widthOverHeight) &&
    aspect.widthOverHeight > 0.02 &&
    aspect.widthOverHeight < 50
  );
}

export type View = { scale: number; tx: number; ty: number };

export function screenToSource(sx: number, sy: number, view: View): Point {
  return { x: (sx - view.tx) / view.scale, y: (sy - view.ty) / view.scale };
}

export function sourceToScreen(p: Point, view: View): Point {
  return { x: p.x * view.scale + view.tx, y: p.y * view.scale + view.ty };
}

export function cloneQuad(q: Quad): Quad {
  return q.map((p) => ({ x: p.x, y: p.y })) as Quad;
}

export function fitView(srcW: number, srcH: number, viewW: number, viewH: number, pad = 24): View {
  const scale = Math.min((viewW - pad * 2) / srcW, (viewH - pad * 2) / srcH);
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    scale: s,
    tx: (viewW - srcW * s) / 2,
    ty: (viewH - srcH * s) / 2,
  };
}

export function viewDimensions(width: number, height: number, turns: 0 | 1 | 2 | 3): { width: number; height: number } {
  return turns % 2 === 0 ? { width, height } : { width: height, height: width };
}

/** Canonical pixel → upright view pixel. Turns are clockwise. This is not a resample. */
export function canonicalToView(p: Point, width: number, height: number, turns: 0 | 1 | 2 | 3): Point {
  if (turns === 1) return { x: height - p.y, y: p.x };
  if (turns === 2) return { x: width - p.x, y: height - p.y };
  if (turns === 3) return { x: p.y, y: width - p.x };
  return { x: p.x, y: p.y };
}

export function viewToCanonical(p: Point, width: number, height: number, turns: 0 | 1 | 2 | 3): Point {
  if (turns === 1) return { x: p.y, y: height - p.x };
  if (turns === 2) return { x: width - p.x, y: height - p.y };
  if (turns === 3) return { x: width - p.y, y: p.x };
  return { x: p.x, y: p.y };
}
