import { groupMargins } from "./rc2-core.ts";
import { measureEdges, snapQuadToRidges, type Detection, type RankedQuad } from "./detect.ts";
import { applyH, centroid, dist, homography, pointInPoly, polygonArea, quadIssues } from "./geometry.ts";
import type { BoundaryExpectation, EdgeId, Point, Quad, Raster } from "./types.ts";
import { BOUNDARY_COUNT_MAX, EDGE_IDS } from "./types.ts";

export const BOUNDARY_COLORS = ["#d4a574", "#7fbfa4", "#d08a8a", "#8eadd4", "#d2c48a", "#c3a0d4", "#e0b36a", "#9ec4c4"];

export type Containment = "contains" | "inside" | "separate" | "overlap";

export type QuadRelation = {
  containment: Containment;
  /** Rectified-pixel gaps from the inner edge to the outer edge. Null when neither contains the other. */
  margins: Record<EdgeId, number> | null;
  centerOffset: number;
  angularDisagreement: number;
  /** Largest single corner's departure from a right angle, in the larger boundary's plane. */
  maxCornerDeg: number;
  scale: number;
  samePlane: boolean;
  note: string;
};

function rectangleFor(quad: Quad): Quad {
  const width = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2;
  const height = (dist(quad[1], quad[2]) + dist(quad[0], quad[3])) / 2;
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
}

function angleAt(prev: Point, point: Point, next: Point): number {
  const ax = prev.x - point.x;
  const ay = prev.y - point.y;
  const bx = next.x - point.x;
  const by = next.y - point.y;
  const denom = Math.hypot(ax, ay) * Math.hypot(bx, by);
  if (denom < 1e-9) return 180;
  const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / denom));
  return (Math.acos(cos) * 180) / Math.PI;
}

function containsQuad(outer: Quad, inner: Quad): boolean {
  return inner.every((point) => pointInPoly(point.x, point.y, outer));
}

/** Compare two measured quads in the larger one's rectified plane. No raster is produced. */
export function relateQuads(a: Quad, b: Quad): QuadRelation {
  const areaA = Math.abs(polygonArea(a));
  const areaB = Math.abs(polygonArea(b));
  const outer = areaA >= areaB ? a : b;
  const inner = areaA >= areaB ? b : a;
  const containment: Containment = containsQuad(a, b) ? "contains" : containsQuad(b, a) ? "inside" : overlaps(a, b) ? "overlap" : "separate";
  const target = rectangleFor(outer);
  const H = homography(outer, target);
  const mappedOuter = H ? target : null;
  const mappedInner = H ? (inner.map((point) => applyH(H, point)) as Quad) : null;
  let angular = 180;
  let maxCorner = 180;
  if (mappedInner && quadIssues(mappedInner).length === 0) {
    const corners = mappedInner.map((point, index) => {
      const prev = mappedInner[(index + 3) % 4];
      const next = mappedInner[(index + 1) % 4];
      return Math.abs(angleAt(prev, point, next) - 90);
    });
    angular = corners.reduce((sum, value) => sum + value, 0) / 4;
    maxCorner = Math.max(...corners);
  }
  const centerOffset = mappedInner && mappedOuter ? dist(centroid(mappedInner), centroid(mappedOuter)) / Math.max(1, dist(mappedOuter[0], mappedOuter[2])) : 1;
  const margins = mappedInner && mappedOuter && (containment === "contains" || containment === "inside") ? marginRecord(mappedOuter, mappedInner) : null;
  const scale = areaA > 1 ? Math.min(areaA, areaB) / Math.max(areaA, areaB) : 0;
  const samePlane = angular < 14 && (containment === "contains" || containment === "inside" || centerOffset < 0.22);
  const note = samePlane
    ? `${containment} on one plane. Mean angular disagreement ${angular.toFixed(1)}°, worst corner ${maxCorner.toFixed(1)}°. Center offset ${(centerOffset * 100).toFixed(0)}% of the diagonal.${margins ? ` Margins ${EDGE_IDS.map((edge) => margins[edge].toFixed(1)).join(", ")} px.` : ""} These are projective, not a calibrated physical distance.`
    : `${containment}, not forced onto one plane. Mean angular disagreement ${angular.toFixed(1)}°, worst corner ${maxCorner.toFixed(1)}°.`;
  return { containment, margins, centerOffset, angularDisagreement: angular, maxCornerDeg: maxCorner, scale, samePlane, note };
}

function overlaps(a: Quad, b: Quad): boolean {
  return a.some((point) => pointInPoly(point.x, point.y, b)) || b.some((point) => pointInPoly(point.x, point.y, a));
}

function marginRecord(outer: Quad, inner: Quad): Record<EdgeId, number> {
  const record = { top: 0, right: 0, bottom: 0, left: 0 };
  EDGE_IDS.forEach((edge, index) => {
    const mid = {
      x: (inner[index].x + inner[(index + 1) % 4].x) / 2,
      y: (inner[index].y + inner[(index + 1) % 4].y) / 2,
    };
    if (index === 0) record.top = Math.abs(mid.y - outer[0].y);
    if (index === 1) record.right = Math.abs(outer[1].x - mid.x);
    if (index === 2) record.bottom = Math.abs(outer[2].y - mid.y);
    if (index === 3) record.left = Math.abs(mid.x - outer[0].x);
  });
  return record;
}

export function relationNote(quads: Quad[]): string {
  if (quads.length < 2) return "";
  const notes: string[] = [];
  for (let index = 1; index < quads.length; index++) notes.push(relateQuads(quads[0], quads[index]).note);
  return notes.join(" ");
}

function pairScore(a: Quad, b: Quad): number {
  const relation = relateQuads(a, b);
  if (relation.containment === "contains" || relation.containment === "inside") return relation.samePlane ? 0.28 : 0.12;
  if (relation.samePlane) return 0.08;
  if (relation.containment === "separate" && relation.centerOffset > 0.35) return -0.5;
  return -0.12;
}

export function combinationScore(choices: RankedQuad[]): number {
  const base = choices.reduce((sum, choice) => sum + choice.quality, 0);
  let relation = 0;
  for (let i = 0; i < choices.length; i++) {
    for (let j = i + 1; j < choices.length; j++) relation += pairScore(choices[i].quad, choices[j].quad);
  }
  return base + relation;
}

function combinations<T>(items: T[], count: number): T[][] {
  if (count <= 0) return [[]];
  if (count > items.length) return [];
  const found: T[][] = [];
  const walk = (start: number, acc: T[]) => {
    if (acc.length === count) {
      found.push(acc.slice());
      return;
    }
    for (let index = start; index <= items.length - (count - acc.length); index++) {
      acc.push(items[index]);
      walk(index + 1, acc);
      acc.pop();
    }
  };
  walk(0, []);
  return found;
}

function groupCompatible(group: RankedQuad[]): boolean {
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) if (pairScore(group[i].quad, group[j].quad) <= -0.2) return false;
  }
  return true;
}

/** Largest compatible subset up to the requested count. An incompatible pair is not forced in to fill the count. */
export function chooseCompatible(pool: RankedQuad[], expectation: BoundaryExpectation): RankedQuad[] {
  if (!pool.length) return [];
  if (expectation.mode === "exact" && expectation.count === 1) return [pool[0]];
  const capped = pool.slice(0, BOUNDARY_COUNT_MAX);
  const limit = expectation.mode === "discover" ? capped.length : Math.min(expectation.count, capped.length);
  let best: RankedQuad[] = [];
  for (let size = limit; size >= 1; size--) {
    let winner: RankedQuad[] | null = null;
    let winnerScore = -Infinity;
    for (const group of combinations(capped, size)) {
      if (!groupCompatible(group)) continue;
      const score = combinationScore(group);
      if (score > winnerScore) {
        winner = group;
        winnerScore = score;
      }
    }
    if (winner) {
      best = winner;
      break;
    }
  }
  if (expectation.mode === "minimum" || expectation.mode === "discover") {
    for (const choice of capped) {
      if (best.includes(choice)) continue;
      if (best.every((item) => pairScore(item.quad, choice.quad) > -0.2)) best.push(choice);
    }
  }
  return best;
}

function scaleAbout(quad: Quad, factor: number): Quad {
  const center = centroid(quad);
  return quad.map((point) => ({
    x: center.x + (point.x - center.x) * factor,
    y: center.y + (point.y - center.y) * factor,
  })) as Quad;
}

function distinct(quad: Quad, others: Quad[], diagonal: number): boolean {
  return others.every((other) => {
    const errors = quad.map((point, index) => dist(point, other[index])).sort((a, b) => a - b);
    return errors[1] > Math.max(8, diagonal * 0.03);
  });
}

/**
 * Search the original pixels around an already measured boundary.
 * A scale or nudge is only a place to look. It is kept only when the edges there are measured.
 */
export function seekAround(raster: Raster, anchor: Quad, sensitivity: number, reach: number, scales?: number[], predictions?: Quad[]): RankedQuad[] {
  if (quadIssues(anchor).length) return [];
  const diagonal = Math.hypot(raster.width, raster.height) || 1;
  const factors = scales?.length ? scales : [0.5, 0.62, 0.74, 0.86, 0.94, 1.12, 1.28];
  const guesses = [...(predictions ?? []), ...factors.map((factor) => scaleAbout(anchor, factor))];
  const found: RankedQuad[] = [];
  const accepted: Quad[] = [anchor];
  for (const prediction of guesses) {
    if (quadIssues(prediction).length) continue;
    const snapped = snapQuadToRidges(raster, prediction, sensitivity, reach) ?? prediction;
    if (quadIssues(snapped).length || !distinct(snapped, accepted, diagonal)) continue;
    const measured = measureEdges(raster, snapped, sensitivity, reach);
    const support = measured.support.reduce((sum, value) => sum + value, 0) / 4;
    const minSupport = Math.min(...measured.support);
    const residual = measured.residualPx.reduce((sum, value) => sum + value, 0) / 4;
    if (minSupport < 0.3 || support < 0.42 || residual > 6) continue;
    const relation = relateQuads(anchor, snapped);
    if (relation.containment === "separate" && !relation.samePlane) continue;
    const quality = minSupport * 0.45 + support * 0.35 + (1 - Math.min(1, residual / 8)) * 0.2;
    found.push({ quad: snapped, support, minSupport, residual, quality });
    accepted.push(snapped);
    if (found.length >= 6) break;
  }
  return found;
}

export function augmentDetection(
  raster: Raster,
  detection: Detection,
  expectation: BoundaryExpectation | null | undefined,
  scales?: number[],
  insets?: MarginFractions[],
): Detection {
  if (!expectation || (expectation.mode === "exact" && expectation.count <= 1) || !detection.corners) return detection;
  const predicted = (insets ?? [])
    .map((inset) => predictInset(detection.corners as Quad, inset))
    .filter((quad): quad is Quad => !!quad);
  const extra = seekAround(raster, detection.corners, 28, 10, scales, predicted);
  if (!extra.length) return detection;
  const ranked = detection.ranked.slice();
  for (const choice of extra) {
    const duplicate = ranked.some((item) => !distinct(choice.quad, [item.quad], Math.hypot(raster.width, raster.height)));
    if (!duplicate) ranked.push(choice);
  }
  ranked.sort((a, b) => b.quality - a.quality || b.minSupport - a.minSupport);
  return {
    ...detection,
    ranked,
    alternateQuads: ranked.slice(1, 4).map((item) => item.quad),
    warnings: [
      ...detection.warnings,
      `Searched ${extra.length} additional boundar${extra.length === 1 ? "y" : "ies"} around the measured one${predicted.length ? " including a rectified inset" : scales?.length ? " using a scale hint" : ""}. Unsupported predictions were discarded.`,
    ],
  };
}

export type CohortRow = {
  sourceId: string;
  outerArea: number;
  innerArea: number;
  confident: boolean;
  provenance: string;
};

/** Dimensionless inner/outer scale. Raw coordinates are not averaged. Inferred rows are ignored. */
export function cohortScales(rows: CohortRow[]): { ok: true; scales: number[] } | { ok: false; reason: string } {
  const usable = rows.filter((row) => row.confident && row.provenance !== "inferred" && row.outerArea > 1 && row.innerArea > 1);
  if (usable.length < 2) return { ok: false, reason: "Fewer than two reliable observations. No cohort baseline was used." };
  const ratios = usable.map((row) => Math.sqrt(row.innerArea / row.outerArea)).sort((a, b) => a - b);
  const mid = ratios.length % 2 ? ratios[(ratios.length - 1) / 2] : (ratios[ratios.length / 2 - 1] + ratios[ratios.length / 2]) / 2;
  if (!Number.isFinite(mid) || mid <= 0.2 || mid >= 0.98) {
    return { ok: false, reason: "The cohort scale was not a usable inset. Independent measurements were kept." };
  }
  return { ok: true, scales: [Number(mid.toFixed(4))] };
}

/** A pair enters the cohort only when both boundaries are measured and one contains the other. Two quads are not enough. */
export function measuredCohortRows(
  items: Array<{ sourceId: string; outer: Quad; inner: Quad; raster: Raster; sensitivity: number }>,
): CohortRow[] {
  const rows: CohortRow[] = [];
  for (const item of items) {
    const outer = measureEdges(item.raster, item.outer, item.sensitivity, 8);
    const inner = measureEdges(item.raster, item.inner, item.sensitivity, 8);
    if (!outer || !inner) continue;
    const supported = (measured: { support: number[]; residualPx: number[] }) =>
      Math.min(...measured.support) >= 0.42 && measured.residualPx.reduce((sum, value) => sum + value, 0) / 4 <= 4;
    if (!supported(outer) || !supported(inner)) continue;
    const relation = relateQuads(item.outer, item.inner);
    if (relation.containment !== "contains" && relation.containment !== "inside") continue;
    rows.push({
      sourceId: item.sourceId,
      outerArea: Math.abs(polygonArea(item.outer)),
      innerArea: Math.abs(polygonArea(item.inner)),
      confident: true,
      provenance: "direct",
    });
  }
  return rows;
}

/** Fractions of the rectified outer span. Not a raw photographic area. */
export type MarginFractions = Record<EdgeId, number>;

export type CollectiveObservation = {
  sourceId: string;
  slot: string;
  margins: MarginFractions;
};

export type Population = {
  slot: string;
  margins: MarginFractions;
  sources: string[];
  outliers: string[];
};

function averagedSpan(quad: Quad): { width: number; height: number } {
  return {
    width: Math.max(1, (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2),
    height: Math.max(1, (dist(quad[1], quad[2]) + dist(quad[0], quad[3])) / 2),
  };
}

export function marginFractions(outer: Quad, inner: Quad): MarginFractions | null {
  const relation = relateQuads(outer, inner);
  if (!relation.margins || (relation.containment !== "contains" && relation.containment !== "inside")) return null;
  const { width, height } = averagedSpan(outer);
  const fractions: MarginFractions = {
    top: relation.margins.top / height,
    right: relation.margins.right / width,
    bottom: relation.margins.bottom / height,
    left: relation.margins.left / width,
  };
  if (EDGE_IDS.some((edge) => !Number.isFinite(fractions[edge]) || fractions[edge] < -0.02 || fractions[edge] > 0.9)) return null;
  return fractions;
}

/** Map a rectified inset back onto the photograph. This does not create an image. */
export function predictInset(outer: Quad, margins: MarginFractions): Quad | null {
  const { width, height } = averagedSpan(outer);
  const target: Quad = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  const inset: Quad = [
    { x: margins.left * width, y: margins.top * height },
    { x: width * (1 - margins.right), y: margins.top * height },
    { x: width * (1 - margins.right), y: height * (1 - margins.bottom) },
    { x: margins.left * width, y: height * (1 - margins.bottom) },
  ];
  if (inset[1].x - inset[0].x < 2 || inset[2].y - inset[1].y < 2) return null;
  const mapped = homography(target, outer);
  if (!mapped) return null;
  const quad = inset.map((point) => applyH(mapped, point)) as Quad;
  return quadIssues(quad).length ? null : quad;
}

/**
 * Move a nested boundary toward the reference inset, but keep it only when the
 * original pixels still measure that edge. A failed measurement is discarded.
 */
export function recoverRelationQuad(input: {
  raster: Raster;
  outer: Quad;
  current: Quad | null;
  margins: MarginFractions;
  sensitivity: number;
  reach?: number;
}): Quad | null {
  const predicted = predictInset(input.outer, input.margins);
  if (!predicted || quadIssues(predicted).length) return null;
  const reach = input.reach ?? 8;
  const snapped = snapQuadToRidges(input.raster, predicted, input.sensitivity, reach) ?? predicted;
  if (quadIssues(snapped).length) return null;
  const measured = measureEdges(input.raster, snapped, input.sensitivity, reach);
  const minSupport = Math.min(...measured.support);
  const residual = measured.residualPx.reduce((sum, value) => sum + value, 0) / 4;
  if (minSupport < 0.34 || residual > 6) return null;
  const relation = relateQuads(input.outer, snapped);
  if (relation.containment !== "contains" && relation.containment !== "inside") return null;
  const nextMargins = marginFractions(input.outer, snapped);
  if (!nextMargins) return null;
  if (input.current && !quadIssues(input.current).length) {
    const currentMargins = marginFractions(input.outer, input.current);
    if (currentMargins) {
      const distance = (margins: MarginFractions) =>
        Math.max(
          Math.abs(margins.top - input.margins.top),
          Math.abs(margins.right - input.margins.right),
          Math.abs(margins.bottom - input.margins.bottom),
          Math.abs(margins.left - input.margins.left),
        );
      if (distance(nextMargins) >= distance(currentMargins) - 1e-4) return null;
    }
  }
  return snapped;
}

function medianOf(values: number[]): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function insetAmount(margins: MarginFractions): number {
  return (margins.top + margins.right + margins.bottom + margins.left) / 4;
}

function medianMargins(rows: CollectiveObservation[]): MarginFractions {
  const round = (edge: EdgeId) => Number(medianOf(rows.map((row) => row.margins[edge])).toFixed(4));
  return { top: round("top"), right: round("right"), bottom: round("bottom"), left: round("left") };
}

function rejectOutliers(rows: CollectiveObservation[]): { kept: CollectiveObservation[]; outliers: CollectiveObservation[] } {
  if (rows.length < 4) return { kept: rows, outliers: [] };
  const amounts = rows.map((row) => insetAmount(row.margins));
  const mid = medianOf(amounts);
  const mad = medianOf(amounts.map((value) => Math.abs(value - mid))) || 0.001;
  const kept: CollectiveObservation[] = [];
  const outliers: CollectiveObservation[] = [];
  for (const row of rows) {
    if (Math.abs(insetAmount(row.margins) - mid) > Math.max(0.06, mad * 3)) outliers.push(row);
    else kept.push(row);
  }
  return { kept, outliers };
}

/**
 * Median rectified margins per boundary slot.
 * A gap of 0.08 or more splits a second population instead of averaging them.
 * Fewer than two kept observations produce no inset.
 */
export function collectiveBaseline(observations: CollectiveObservation[]): {
  populations: Population[];
  scales: number[];
  insets: MarginFractions[];
  note: string;
} {
  if (observations.length < 2) {
    return { populations: [], scales: [], insets: [], note: "Fewer than two supported rectified observations. No collective inset was used." };
  }
  const populations: Population[] = groupMargins(observations);
  const insets = populations.map((item) => item.margins);
  const scales = insets
    .map((margins) => Number(Math.min(1 - margins.left - margins.right, 1 - margins.top - margins.bottom).toFixed(4)))
    .filter((scale) => scale > 0.2 && scale < 0.98);
  const note = populations.length
    ? `${populations
        .map(
          (item) =>
            `Slot ${item.slot}: rectified margins ${EDGE_IDS.map((edge) => item.margins[edge].toFixed(3)).join("/")} from ${item.sources.length}${item.outliers.length ? `, excluding ${item.outliers.length} outlier` : ""}.`,
        )
        .join(" ")} These are fractions of the rectified boundary, not raw photographic area.`
    : "Supported observations did not agree on a rectified inset.";
  return { populations, scales, insets, note };
}
