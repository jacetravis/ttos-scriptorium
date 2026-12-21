import { aspectIsUsable } from "./geometry.ts";
import type { CalibrationRevision } from "./types.ts";

/** High-support photographs may lend a proportion. They may not lend a corner. */
export const DECK_PRIOR_SUPPORT = 0.45;

export type DeckObservation = {
  sourceId: string;
  ratio: number | null;
  support: number;
};

export type DeckPrior = {
  widthOverHeight: number | null;
  supportCount: number;
  note: string;
};

/**
 * Median width/height of photographs whose own edges already support a ratio.
 * A weak or missing edge contributes nothing. This is not a quadrilateral.
 */
export function deckPrior(observations: readonly DeckObservation[], minSupport = DECK_PRIOR_SUPPORT): DeckPrior {
  const ratios = observations
    .filter((item) => item.support >= minSupport && item.ratio != null && Number.isFinite(item.ratio) && item.ratio > 0)
    .map((item) => item.ratio as number);
  if (!ratios.length) {
    return {
      widthOverHeight: null,
      supportCount: 0,
      note: "No supported photograph established a shared proportion. Nothing was assumed.",
    };
  }
  const sorted = ratios.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const widthOverHeight = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    widthOverHeight,
    supportCount: ratios.length,
    note: `Estimated from ${ratios.length} supported photograph${ratios.length === 1 ? "" : "s"} in this collection. Recorded as an estimate, not a known physical measurement.`,
  };
}

/** A playing-card face, portrait or landscape. A square or a strip is not one. */
export function isCardFaceRatio(ratio: number | null): boolean {
  if (ratio == null || !Number.isFinite(ratio) || ratio <= 0) return false;
  const norm = ratio >= 1 ? 1 / ratio : ratio;
  return norm >= 0.55 && norm <= 0.82;
}

/** Same orientation. A sideways reciprocal is not treated as the same measured shape. */
export function sameCardProportion(measured: number | null, prior: number | null): boolean {
  if (measured == null || prior == null || !(measured > 0) || !(prior > 0)) return false;
  return Math.abs(measured - prior) / Math.max(measured, prior) <= 0.08;
}

/**
 * One card proportion from outlines that already clear a high edge floor.
 * Disagreeing ratios do not pull the median. The strongest credible outline is used instead.
 */
export function deckCardRatio(observations: readonly DeckObservation[], minSupport = 0.9): DeckPrior {
  const credible = observations.filter((item) => item.support >= minSupport && isCardFaceRatio(item.ratio));
  if (!credible.length) {
    return {
      widthOverHeight: null,
      supportCount: 0,
      note: "No strong card face established a shared proportion. Nothing was assumed.",
    };
  }
  const medianPrior = deckPrior(credible, minSupport);
  const agreeing = credible.filter((item) => sameCardProportion(item.ratio, medianPrior.widthOverHeight));
  if (agreeing.length && medianPrior.widthOverHeight != null) {
    return {
      widthOverHeight: medianPrior.widthOverHeight,
      supportCount: agreeing.length,
      note: `Card proportion from ${agreeing.length} strong photograph${agreeing.length === 1 ? "" : "s"}. Differing ratios were not treated as different card shapes. This is an estimate, not a known physical measurement.`,
    };
  }
  const best = credible.slice().sort((a, b) => b.support - a.support || a.sourceId.localeCompare(b.sourceId))[0];
  return {
    widthOverHeight: best.ratio,
    supportCount: 1,
    note: "Card proportion from the strongest outline. Other measured ratios were not close enough to share it. This is an estimate, not a known physical measurement.",
  };
}
export function applyDeckPrior(revision: CalibrationRevision, prior: DeckPrior): CalibrationRevision {
  if (revision.aspect.mode === "known" && aspectIsUsable(revision.aspect)) return revision;
  if (prior.widthOverHeight == null || !(prior.widthOverHeight > 0)) return revision;
  const aspect = {
    mode: "estimated" as const,
    widthOverHeight: prior.widthOverHeight,
    longEdgePx: 0,
    note: prior.note,
  };
  if (!aspectIsUsable(aspect)) return revision;
  return { ...revision, aspect };
}
