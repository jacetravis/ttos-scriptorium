import type { RankedQuad } from "./detect.ts";
import { polygonArea } from "./geometry.ts";
import { chooseCompatible } from "./cooperate.ts";
import type { BoundaryExpectation, CountMode, Quad } from "./types.ts";
import { BOUNDARY_COUNT_MAX } from "./types.ts";

export type FoundBoundary = {
  index: number;
  quad: Quad | null;
  status: "direct" | "unresolved" | "extra";
  support: number;
  minSupport: number;
  residual: number;
  quality: number;
  reason: string;
};

export type BoundarySet = {
  found: FoundBoundary[];
  expected: number;
  present: number;
  unresolved: number;
  extras: number;
  note: string;
};

export function parseBoundaryCount(
  mode: CountMode,
  count: number,
): { ok: true; expectation: BoundaryExpectation } | { ok: false; reason: string } {
  if (!Number.isInteger(count) || count < 1) {
    return { ok: false, reason: "Expected boundary count must be a whole number of at least 1. It was not changed." };
  }
  if (count > BOUNDARY_COUNT_MAX) {
    return {
      ok: false,
      reason: `Expected boundary count ${count} is above the practical maximum of ${BOUNDARY_COUNT_MAX}. It was not changed.`,
    };
  }
  return { ok: true, expectation: { mode, count } };
}

function quadKey(quad: Quad): string {
  return quad.map((point) => `${Math.round(point.x)}:${Math.round(point.y)}`).join("|");
}

function cornerMedian(found: Quad, truth: Quad): number {
  const errors = found.map((point, index) => Math.hypot(point.x - truth[index].x, point.y - truth[index].y)).sort((a, b) => a - b);
  const mid = Math.floor(errors.length / 2);
  return errors.length % 2 ? errors[mid] : (errors[mid - 1] + errors[mid]) / 2;
}

/** A complete measured border, not every gradient. */
function credible(choice: RankedQuad): boolean {
  return choice.minSupport >= 0.32 && choice.support >= 0.42 && choice.residual <= 5.5 && choice.quality >= 0.45;
}

/**
 * Choose a compatible set from measured candidates.
 * Missing slots stay unresolved. Extra slots are reported. Nothing is invented.
 */
export function selectBoundarySet(ranked: RankedQuad[], expectation: BoundaryExpectation, width: number, height: number): BoundarySet {
  const diagonal = Math.hypot(width, height) || 1;
  const distinct: RankedQuad[] = [];
  const ordered = ranked.slice().sort((a, b) => b.quality - a.quality || b.minSupport - a.minSupport);
  for (const choice of ordered) {
    const duplicate = distinct.some((kept) => cornerMedian(kept.quad, choice.quad) < Math.max(10, diagonal * 0.035));
    if (!duplicate) distinct.push(choice);
  }
  const pool = distinct.filter(credible);
  const target = expectation.mode === "discover" ? pool.length : expectation.count;
  const chosenChoices = chooseCompatible(pool, expectation);
  const chosenKeys = new Set(chosenChoices.map((choice) => quadKey(choice.quad)));
  const extraSource = expectation.mode === "exact" ? pool.filter((choice) => !chosenKeys.has(quadKey(choice.quad))) : [];
  const present = chosenChoices.length;
  const unresolvedCount = expectation.mode === "discover" ? 0 : Math.max(0, expectation.count - present);
  const byArea = chosenChoices.slice().sort((a, b) => Math.abs(polygonArea(b.quad)) - Math.abs(polygonArea(a.quad)));
  const found: FoundBoundary[] = byArea.map((choice, index) => ({
    index,
    quad: choice.quad,
    status: "direct" as const,
    support: choice.support,
    minSupport: choice.minSupport,
    residual: choice.residual,
    quality: choice.quality,
    reason: `Measured boundary. Mean support ${choice.support.toFixed(2)}, minimum ${choice.minSupport.toFixed(2)}, residual ${choice.residual.toFixed(2)} px.`,
  }));
  for (let n = 0; n < unresolvedCount; n++) {
    found.push({
      index: found.length,
      quad: null,
      status: "unresolved",
      support: 0,
      minSupport: 0,
      residual: 0,
      quality: 0,
      reason: "Expected boundary was not supported by the photograph. No edge was invented.",
    });
  }
  extraSource.forEach((choice) => {
    found.push({
      index: found.length,
      quad: choice.quad,
      status: "extra",
      support: choice.support,
      minSupport: choice.minSupport,
      residual: choice.residual,
      quality: choice.quality,
      reason: "Credible boundary beyond the exact count. It is reported, not required, and not invented.",
    });
  });
  const extras = extraSource.length;
  const modeLabel = expectation.mode === "exact" ? "exactly" : expectation.mode === "minimum" ? "at least" : "however many are supported, currently";
  const note = [
    expectation.mode === "discover"
      ? `Discovery proposed ${present} boundar${present === 1 ? "y" : "ies"} from measured candidates.`
      : `Asked for ${modeLabel} ${expectation.count}. Found ${present} supported.`,
    unresolvedCount ? `${unresolvedCount} unresolved. No missing edge was filled in.` : "",
    extras ? `${extras} additional credible boundar${extras === 1 ? "y" : "ies"} ${expectation.mode === "exact" ? "need review" : "are proposed, not required"}.` : "",
    expectation.mode === "minimum" && pool.length > expectation.count
      ? `${pool.length - expectation.count} additional credible boundar${pool.length - expectation.count === 1 ? "y is" : "ies are"} proposed, not required.`
      : "",
    target === 0 ? "No plausible boundary cleared the support bar." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { found, expected: expectation.mode === "discover" ? present : expectation.count, present, unresolved: unresolvedCount, extras, note };
}
