import { applyUnlocked, autoCalibrateReference } from "./calibrate.ts";
import { aspectIsUsable, completeMissingCorner, dist, polygonArea, quadIssues } from "./geometry.ts";
import { applyDeckPrior, deckCardRatio, deckPrior, isCardFaceRatio, sameCardProportion } from "./deck-model.ts";
import { recoverRelationQuad } from "./cooperate.ts";
import { measureEdges, snapQuadToRidges } from "./detect.ts";
import { inspectRelease } from "./rc2-review.ts";
import {
  activeRevision,
  analyzeBatch,
  anchorFor,
  anchorKey,
  batchDetectionFingerprint,
  batchGeometryFingerprint,
  batchDisposition,
  buildCandidate,
  createRevision,
  cropBoundary,
  evidenceForCandidate,
  exceptionGroups,
  latestCandidate,
  latestProfileRevisions,
  lineageParent,
  outputLayers,
  primaryBoundary,
  revisionForSource,
  sealMeasurements,
  suggestAspect,
  tryFreeze,
  type RasterPool,
} from "./plan.ts";
import type { BatchState, CalibrationRevision, Quad, Raster } from "./types.ts";
import { EDGE_IDS } from "./types.ts";
import { preparationFraction, type OutputPolicy, type PrepStage } from "./output-policy.ts";
import { applySilhouetteDiagnostics, protectedStrongAgreement, sealGeometryAudit, silhouetteLocked } from "./autonomous-diagnostic.ts";

export const AUTO_PASS_LIMIT = 5;
/** Same split `clusterAspects` uses when grouping export sizes. */
export const ASPECT_SPLIT = 0.08;
/** A population may use an edge only at or above this support. It is not a corner. */
export const STRONG_SUPPORT = 0.45;
/** An outer edge below this blocks automatic release. It is not an acceptance-number change. */
export const STRONG_EDGE = 0.9;
/** Below this, a measured edge is not a usable card boundary and is not written as a deck face. */
export const DECK_USABLE_EDGE = 0.5;

export type OperatingMode = "choose" | "automatic" | "advanced";
export type AutoPhase = "not-started" | "processing" | "interrupted" | "cancelled" | "awaiting" | "ready" | "exporting" | "completed";

export type AutoMetrics = {
  phase: AutoPhase;
  operationId: string;
  imported: number;
  analyzed: number;
  resolved: number;
  recovering: string[];
  stage: string;
  passesCompleted: number;
  unresolved: number;
  representativeId: string | null;
  representativeReason: string;
  populations: number;
  populationNames: string[];
  interventions: number;
  manualCorrections: number;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  termination: string | null;
  initialDetected: number;
  initialStrict: number;
  recovered: number;
  estimated: boolean;
  visionUsed: boolean;
  omitted: string[];
  prepStage: PrepStage;
  stageFraction: number;
  overall: number;
  ready: boolean;
  skipRecover: boolean;
  exportFraction: number;
  /** Unique photographs that have had an observation. Never reset when a later stage starts. */
  examined: number;
  /** Measurement attempts, including recovery passes. Not the same as unique photographs. */
  attempts: number;
  /** 1-based cursor inside the current stage. 0 before the first photograph of that stage. */
  sourceCursor: number;
  exportIndex: number;
  exportTotal: number;
  /** Wall time of the first search. Not a quality score. */
  discoverMs: number;
  /** Wall time of the follow-up search of photographs that were not already strict. */
  recoverMs: number;
  /** Photographs whose existing corners were rescored without a new search. */
  carried: number;
  /** Photographs sent to a follow-up search. Already-strict photographs are not included. */
  researched: number;
  /** Autonomous diagnostic trace. Null outside that run. */
  autonomous: import("./autonomous-diagnostic.ts").AutonomousRun | null;
  /** True only when the written archive is a complete, in-limit Reliquary deck. Null before export. */
  importReady: boolean | null;
};

export type AutomaticStop = "continue" | "stop-resolved" | "stop-limit" | "stop-cancelled" | "stop-no-improvement";

export function emptyAuto(phase: AutoPhase = "not-started"): AutoMetrics {
  return {
    phase,
    operationId: "",
    imported: 0,
    analyzed: 0,
    resolved: 0,
    recovering: [],
    stage: phase === "not-started" ? "Waiting for photographs" : "",
    passesCompleted: 0,
    unresolved: 0,
    representativeId: null,
    representativeReason: "",
    populations: 0,
    populationNames: [],
    interventions: 0,
    manualCorrections: 0,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    termination: null,
    initialDetected: 0,
    initialStrict: 0,
    recovered: 0,
    estimated: false,
    visionUsed: false,
    omitted: [],
    prepStage: "discover",
    stageFraction: 0,
    overall: 0,
    ready: false,
    skipRecover: false,
    exportFraction: 0,
    examined: 0,
    attempts: 0,
    sourceCursor: 0,
    exportIndex: 0,
    exportTotal: 0,
    discoverMs: 0,
    recoverMs: 0,
    carried: 0,
    researched: 0,
    autonomous: null,
    importReady: null,
  };
}

/** Saved workspaces from before dual-mode have no mode. They stay Advanced. */
export function migrateOperatingMode(input: { mode?: string | null; sourceCount: number }): OperatingMode {
  if (input.mode === "automatic" || input.mode === "advanced" || input.mode === "choose") {
    if (input.mode === "choose" && input.sourceCount > 0) return "advanced";
    return input.mode;
  }
  return input.sourceCount > 0 ? "advanced" : "choose";
}

/** A refresh must not continue a cancelled run or start a download. */
export function restoreAutoPhase(mode: OperatingMode, phase?: AutoPhase | null): AutoPhase {
  if (mode !== "automatic") return "not-started";
  if (phase === "processing" || phase === "exporting" || phase == null) return "interrupted";
  return phase;
}

export function retainObservationCounts(
  previous: { analyzed: number; resolved: number; examined: number },
  live: { analyzed: number; resolved: number },
): { analyzed: number; resolved: number; examined: number } {
  const examined = Math.max(previous.examined, previous.analyzed, live.analyzed);
  const analyzed = Math.max(previous.analyzed, live.analyzed);
  const resolved = live.analyzed === 0 && previous.analyzed > 0 ? Math.max(previous.resolved, live.resolved) : live.resolved;
  return { analyzed, resolved, examined };
}

export function shouldApplyAutomaticResult(
  started: { generation: number; serial: number },
  current: { generation: number; serial: number },
): boolean {
  return started.generation === current.generation && started.serial === current.serial;
}

export function nextAutomaticAction(input: {
  pass: number;
  limit: number;
  unresolved: number;
  improvedFailing: boolean;
  cancelled: boolean;
}): AutomaticStop {
  if (input.cancelled) return "stop-cancelled";
  if (input.unresolved <= 0) return "stop-resolved";
  if (input.pass >= input.limit) return "stop-limit";
  if (input.pass >= 2 && !input.improvedFailing) return "stop-no-improvement";
  return "continue";
}

export function incompatibleAutomatic(batch: BatchState): string | null {
  if (batch.composition?.length) {
    return "This collection has a shared output composition. Automatic processing will not discard it. Stay in Advanced, or remove that composition yourself.";
  }
  for (const rev of latestProfileRevisions(batch)) {
    const enabled = rev.boundaries.filter((boundary) => boundary.enabled);
    if (rev.expectation?.mode !== "exact" || (rev.expectation?.count ?? 1) !== 1 || enabled.length !== 1) {
      return `${rev.profileName} is set up for more than the single outer boundary. Those boundaries were not removed. Stay in Advanced to keep them.`;
    }
    if ((rev.layers?.length ?? 0) > 0) {
      return `${rev.profileName} has output layers. Automatic processing will not discard them. Stay in Advanced to keep that composition.`;
    }
  }
  return null;
}

export type RankedRepresentative = {
  sourceId: string;
  filename: string;
  importOrder: number;
  score: number;
  support: number | null;
  residual: number | null;
  coverage: number | null;
  reason: string;
};

export function rankRepresentatives(batch: BatchState): RankedRepresentative[] {
  const included = batch.sources.filter((source) => !batch.exclusions.includes(source.id));
  const ranked = included.map((source) => {
    const rev = revisionForSource(batch, source.id);
    const boundaryId = rev ? primaryBoundary(rev).id : undefined;
    const candidate = latestCandidate(batch, source.id, boundaryId);
    const support = candidate?.score.components.edgeSupport ?? null;
    const residual = candidate?.score.components.residual ?? null;
    const coverage = candidate?.coverage ?? candidate?.score.components.coverage ?? null;
    const score =
      (candidate?.corners ? 100 : 0) +
      (support ?? 0) * 40 +
      (residual ?? 0) * 10 +
      (coverage != null && coverage >= 0 ? coverage : 0);
    return { sourceId: source.id, filename: source.filename, importOrder: source.importOrder, score, support, residual, coverage, reason: "" };
  });
  ranked.sort((a, b) => b.score - a.score || (b.support ?? -1) - (a.support ?? -1) || a.importOrder - b.importOrder || a.sourceId.localeCompare(b.sourceId));
  const best = ranked[0];
  const first = included.slice().sort((a, b) => a.importOrder - b.importOrder)[0];
  return ranked.map((item, index) => {
    if (index !== 0 || !best) return { ...item, reason: "" };
    const supportText = item.support == null ? "no measured edge support" : `mean edge support ${item.support.toFixed(2)}`;
    const notFirst = first && first.id !== item.sourceId ? ` ${first.filename} scored lower and was not used as the reference.` : "";
    return {
      ...item,
      reason: `Selected ${item.filename} as the representative because it has ${supportText}, residual score ${(item.residual ?? 0).toFixed(2)}, and coverage ${item.coverage == null ? "unavailable" : item.coverage.toFixed(3)}. Import order ${item.importOrder}. Tie breaks are score, then support, then import order, then source id.${notFirst}`,
    };
  });
}

export type PopulationDraft = { name: string; sourceIds: string[]; representativeId: string; ratio: number | null };

export function clusterPopulations(
  observations: Array<{ sourceId: string; ratio: number | null; support: number }>,
): PopulationDraft[] {
  const strong = observations
    .filter((item) => item.ratio != null && item.ratio > 0.02 && item.ratio < 50 && item.support >= STRONG_SUPPORT)
    .slice()
    .sort((a, b) => a.ratio! - b.ratio! || a.sourceId.localeCompare(b.sourceId));
  const groups: Array<typeof strong> = [];
  for (const item of strong) {
    const last = groups.at(-1);
    const ref = last?.[0]?.ratio ?? item.ratio!;
    const gap = Math.abs(item.ratio! - ref) / Math.max(item.ratio!, ref, 1e-6);
    if (!last || gap > ASPECT_SPLIT) groups.push([item]);
    else last.push(item);
  }
  if (groups.length <= 1) {
    const representativeId = [...observations].sort((a, b) => b.support - a.support || a.sourceId.localeCompare(b.sourceId))[0]?.sourceId ?? observations[0]?.sourceId ?? "";
    return [{
      name: "Collection",
      sourceIds: observations.map((item) => item.sourceId),
      representativeId,
      ratio: groups[0] ? median(groups[0].map((item) => item.ratio!)) : observations.find((item) => item.ratio)?.ratio ?? null,
    }];
  }
  const buckets = groups.map((group) => ({
    ratio: median(group.map((item) => item.ratio!)),
    strongIds: group.map((item) => item.sourceId),
    members: [] as string[],
  }));
  const largest = buckets.reduce((best, bucket, index, all) => (bucket.strongIds.length >= all[best].strongIds.length ? index : best), 0);
  for (const item of observations) {
    let index = largest;
    if (item.ratio != null) {
      let bestGap = Infinity;
      buckets.forEach((bucket, bucketIndex) => {
        const gap = Math.abs(item.ratio! - bucket.ratio) / Math.max(item.ratio!, bucket.ratio, 1e-6);
        if (gap < bestGap - 1e-9 || (Math.abs(gap - bestGap) <= 1e-9 && bucketIndex < index)) {
          bestGap = gap;
          index = bucketIndex;
        }
      });
    }
    buckets[index].members.push(item.sourceId);
  }
  return buckets.map((bucket, index) => {
    const representativeId = observations
      .filter((item) => bucket.members.includes(item.sourceId))
      .sort((a, b) => b.support - a.support || a.sourceId.localeCompare(b.sourceId))[0]?.sourceId ?? bucket.members[0];
    return { name: `Population ${index + 1}`, sourceIds: bucket.members, representativeId, ratio: bucket.ratio };
  });
}

export function proportionsDisclosure(batch: BatchState): string {
  const revisions = latestProfileRevisions(batch);
  const known = revisions.filter((revision) => revision.aspect.mode === "known" && aspectIsUsable(revision.aspect)).length;
  const estimated = revisions.filter((revision) => revision.aspect.mode === "estimated" && aspectIsUsable(revision.aspect)).length;
  if (estimated && !known) return "Object proportions were estimated from the photographs. They were not supplied as known measurements.";
  if (known && !estimated) return "Object proportions were supplied as known measurements.";
  if (known && estimated) return "Some profiles use known proportions and some use estimates. An estimate is not a known measurement.";
  return "Object proportions are not set.";
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function profileKey(members: string[]): string {
  const key = members.slice().sort().join("|");
  let hash = 2166136261;
  for (let index = 0; index < key.length; index++) hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
  return `profile_${(hash >>> 0).toString(36)}`;
}

function commitRevision(batch: BatchState, draft: CalibrationRevision): { batch: BatchState; draft: CalibrationRevision } {
  const snapshot = structuredClone(draft);
  const lineage = lineageParent(batch, snapshot);
  snapshot.version = lineage.version;
  snapshot.parentId = lineage.parentId;
  snapshot.id = `cal_${snapshot.version}_${Math.random().toString(36).slice(2, 7)}`;
  snapshot.createdAt = new Date().toISOString();
  return {
    batch: { ...batch, revisions: [...batch.revisions, snapshot], activeRevisionId: snapshot.id, frozen: null, exports: [] },
    draft: structuredClone(snapshot),
  };
}

function counted(batch: BatchState) {
  const groups = exceptionGroups(batch);
  const unresolvedIds = [...new Set(groups.flatMap((group) => group.sourceIds))];
  return { groups, unresolvedIds, disposition: batchDisposition(batch) };
}

function manualCorrections(batch: BatchState): number {
  let count = 0;
  for (const source of batch.sources) {
    const revision = revisionForSource(batch, source.id);
    if (!revision) continue;
    const boundary = primaryBoundary(revision);
    if (anchorFor(batch.anchors, source.id, boundary.id, boundary.id)?.userAdjusted) count++;
  }
  return count;
}

async function borrow(rasters: Map<string, Raster> | RasterPool, id: string, signal?: AbortSignal): Promise<{ raster: Raster | null; done: () => void }> {
  if (rasters instanceof Map) return { raster: rasters.get(id) ?? null, done: () => {} };
  signal?.throwIfAborted();
  const raster = await rasters.acquire(id);
  return { raster, done: () => rasters.release?.(id) };
}

function withAspect(revision: CalibrationRevision, raster: Raster, corners: Quad | null): CalibrationRevision {
  if (revision.aspect.mode === "known" && aspectIsUsable(revision.aspect)) return revision;
  if (!corners) return revision;
  const estimate = suggestAspect(raster, corners);
  if (!aspectIsUsable({ ...estimate, mode: "estimated" })) return revision;
  return {
    ...revision,
    aspect: {
      mode: "estimated",
      widthOverHeight: estimate.widthOverHeight,
      longEdgePx: 0,
      note: `${estimate.note} Recorded as an estimate, not a known physical measurement.`,
    },
  };
}

function marginsOf(value: [number, number, number, number] | undefined) {
  if (!value) return null;
  return { top: value[0], right: value[1], bottom: value[2], left: value[3] };
}


/** A weak corner between two soft edges is completed from the other three, then kept only if the pixels agree. */
async function repairMissingCorners(
  batch: BatchState,
  rasters: Map<string, Raster> | RasterPool,
  protectedOutlines: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<{ batch: BatchState; repaired: number; changes: Array<{ sourceId: string; before: Quad; after: Quad; reason: string }> }> {
  const candidates = batch.candidates.slice();
  const evidence = batch.evidence.slice();
  const changes: Array<{ sourceId: string; before: Quad; after: Quad; reason: string }> = [];
  let repaired = 0;
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    signal?.throwIfAborted();
    const revision = revisionForSource(batch, source.id);
    if (!revision) continue;
    const primary = primaryBoundary(revision);
    if (anchorFor(batch.anchors, source.id, primary.id, primary.id)?.userAdjusted) continue;
    if (protectedOutlines.has(source.id) || silhouetteLocked(batch, source.id)) {
      const kept = latestCandidate(batch, source.id, primary.id)?.corners ?? null;
      if (kept && protectedOutlines.has(source.id)) changes.push({ sourceId: source.id, before: kept, after: kept, reason: "protected-strong-agreement" });
      continue;
    }
    const support = primaryEdgeSupport(batch, source.id);
    const current = latestCandidate(batch, source.id, primary.id)?.corners ?? null;
    if (!support || !current) continue;
    const cornerScore = [0, 1, 2, 3].map((index) => Math.min(support[(index + 3) % 4], support[index]));
    const missing = cornerScore.indexOf(Math.min(...cornerScore));
    const weakEdges = [support[(missing + 3) % 4], support[missing]];
    const otherEdges = support.filter((_, index) => index !== (missing + 3) % 4 && index !== missing);
    if (Math.min(...weakEdges) >= DECK_USABLE_EDGE) continue;
    if (Math.min(...otherEdges) < 0.55) continue;
    const completed = completeMissingCorner(current, missing as 0 | 1 | 2 | 3);
    if (!completed) continue;
    const borrowed = await borrow(rasters, source.id, signal);
    try {
      if (!borrowed.raster) continue;
      const reach = primary.searchRadius || 8;
      const guesses = [completed.parallelogram, completed.triangulated].filter((point): point is NonNullable<typeof point> => !!point);
      let best: Quad | null = null;
      let bestMin = Math.min(...support);
      for (const point of guesses) {
        const next = current.slice() as Quad;
        next[missing] = point;
        const ordered = quadIssues(next).length ? null : next;
        if (!ordered) continue;
        const snapped = snapQuadToRidges(borrowed.raster, ordered, primary.sensitivity, Math.max(reach, 16)) ?? ordered;
        if (quadIssues(snapped).length) continue;
        const measured = measureEdges(borrowed.raster, snapped, primary.sensitivity, reach);
        const min = Math.min(...measured.support);
        if (min > bestMin + 0.05) {
          best = snapped;
          bestMin = min;
        }
      }
      if (!best) continue;
      const built = buildCandidate({
        source,
        raster: borrowed.raster,
        revision,
        corners: best,
        userAdjusted: false,
        userConfirmed: false,
        pass: Math.max(1, batch.passesCompleted),
        detection: null,
        boundary: primary,
      });
      let index = -1;
      for (let cursor = candidates.length - 1; cursor >= 0; cursor--) {
        const candidate = candidates[cursor];
        if (candidate.sourceId === source.id && candidate.boundaryId === primary.id && candidate.profileRevisionId === revision.id) {
          index = cursor;
          break;
        }
      }
      if (index >= 0) candidates[index] = built.candidate;
      else candidates.push(built.candidate);
      evidence.push(built.evidence);
      changes.push({ sourceId: source.id, before: current, after: best, reason: "completed-missing-corner" });
      repaired += 1;
    } finally {
      borrowed.done();
    }
  }
  if (!repaired) return { batch, repaired, changes };
  const next = sealMeasurements({ ...batch, candidates, evidence, frozen: null, exports: [] });
  next.detectionFingerprint = batchDetectionFingerprint(next);
  next.geometryFingerprint = batchGeometryFingerprint(next);
  return { batch: next, repaired, changes };
}


/** Diagnostic: a photograph with no usable outline borrows the strongest card's fractional shape. */
async function lendStrongOutline(
  batch: BatchState,
  rasters: Map<string, Raster> | RasterPool,
  protectedOutlines: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<{ batch: BatchState; lent: number; donorId: string | null; changes: Array<{ sourceId: string; before: Quad | null; after: Quad; reason: string }> }> {
  const changes: Array<{ sourceId: string; before: Quad | null; after: Quad; reason: string }> = [];
  const sane: Array<{ id: string; quad: Quad; width: number; height: number; min: number; frac: number }> = [];
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    const support = primaryEdgeSupport(batch, source.id);
    const corners = latestCandidate(batch, source.id)?.corners ?? null;
    if (!support || !corners) continue;
    const min = Math.min(...support);
    const frac = polygonArea(corners) / Math.max(1, source.width * source.height);
    let short = Infinity;
    for (let i = 0; i < 4; i++) short = Math.min(short, dist(corners[i], corners[(i + 1) % 4]));
    const long = Math.max(source.width, source.height);
    if (min < 0.85 || frac < 0.2 || frac > 0.85 || short < long * 0.12) continue;
    sane.push({ id: source.id, quad: corners, width: source.width, height: source.height, min, frac });
  }
  sane.sort((a, b) => b.min - a.min || Math.abs(a.frac - 0.5) - Math.abs(b.frac - 0.5));
  const donor = sane[0];
  if (!donor) return { batch, lent: 0, donorId: null, changes };
  const fraction = donor.quad.map((point) => ({ x: point.x / Math.max(1, donor.width), y: point.y / Math.max(1, donor.height) }));
  const candidates = batch.candidates.slice();
  const evidence = batch.evidence.slice();
  let lent = 0;
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id) || source.id === donor.id) continue;
    signal?.throwIfAborted();
    const revision = revisionForSource(batch, source.id);
    if (!revision) continue;
    const primary = primaryBoundary(revision);
    if (anchorFor(batch.anchors, source.id, primary.id, primary.id)?.userAdjusted) continue;
    const current = latestCandidate(batch, source.id, primary.id)?.corners ?? null;
    if (protectedOutlines.has(source.id) || silhouetteLocked(batch, source.id)) {
      if (current && protectedOutlines.has(source.id)) changes.push({ sourceId: source.id, before: current, after: current, reason: "protected-strong-agreement" });
      continue;
    }
    const support = primaryEdgeSupport(batch, source.id);
    const currentMin = support ? Math.min(...support) : 0;
    const frac = current ? polygonArea(current) / Math.max(1, source.width * source.height) : 0;
    let short = Infinity;
    if (current) for (let i = 0; i < 4; i++) short = Math.min(short, dist(current[i], current[(i + 1) % 4]));
    const long = Math.max(source.width, source.height);
    const offArea = !current || frac < donor.frac * 0.55 || frac > donor.frac * 1.65 || short < long * 0.08;
    if (current && !offArea && currentMin >= DECK_USABLE_EDGE) continue;
    const borrowed = await borrow(rasters, source.id, signal);
    try {
      if (!borrowed.raster) continue;
      const placed = fraction.map((point) => ({ x: point.x * source.width, y: point.y * source.height })) as Quad;
      if (quadIssues(placed).length) continue;
      const reach = Math.max(primary.searchRadius || 8, 64);
      const snapped = snapQuadToRidges(borrowed.raster, placed, primary.sensitivity, reach) ?? placed;
      const snappedFrac = polygonArea(snapped) / Math.max(1, source.width * source.height);
      const snappedOk = !quadIssues(snapped).length && snappedFrac > donor.frac * 0.55 && snappedFrac < donor.frac * 1.65;
      const chosen = snappedOk ? snapped : placed;
      const measured = measureEdges(borrowed.raster, chosen, primary.sensitivity, primary.searchRadius || 8);
      const placedMin = Math.min(...measured.support);
      if (!offArea && current && placedMin <= currentMin + 0.02) continue;
      const built = buildCandidate({
        source,
        raster: borrowed.raster,
        revision,
        corners: chosen,
        userAdjusted: false,
        userConfirmed: false,
        pass: Math.max(1, batch.passesCompleted),
        detection: null,
        boundary: primary,
      });
      built.candidate.warnings.push("Outline borrowed from a strong card because this measured shape did not cover a card. Snapped to this photograph. Diagnostic best effort, not a confirmed boundary.");
      let index = -1;
      for (let cursor = candidates.length - 1; cursor >= 0; cursor--) {
        const candidate = candidates[cursor];
        if (candidate.sourceId === source.id && candidate.boundaryId === primary.id && candidate.profileRevisionId === revision.id) {
          index = cursor;
          break;
        }
      }
      if (index >= 0) candidates[index] = built.candidate;
      else candidates.push(built.candidate);
      evidence.push(built.evidence);
      changes.push({ sourceId: source.id, before: current, after: chosen, reason: `borrowed-from:${donor.id}` });
      lent += 1;
    } finally {
      borrowed.done();
    }
  }
  if (!lent) return { batch, lent, donorId: donor.id, changes };
  const next = sealMeasurements({ ...batch, candidates, evidence, frozen: null, exports: [] });
  return { batch: next, lent, donorId: donor.id, changes };
}

/** Usable card faces may be frozen. The rest stay in the ledger and are not written. */
async function facesForDeck(
  batch: BatchState,
  rasters: Map<string, Raster> | RasterPool,
  signal?: AbortSignal,
): Promise<{ usable: string[]; held: Array<{ sourceId: string; filename: string; reason: string }>; prior: number | null }> {
  const samples: Array<{ sourceId: string; ratio: number | null; support: number }> = [];
  const ratios = new Map<string, number | null>();
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    signal?.throwIfAborted();
    const support = primaryEdgeSupport(batch, source.id);
    const min = support ? Math.min(...support) : 0;
    const corners = latestCandidate(batch, source.id)?.corners ?? null;
    let ratio: number | null = null;
    if (corners) {
      const borrowed = await borrow(rasters, source.id, signal);
      try {
        ratio = borrowed.raster ? suggestAspect(borrowed.raster, corners).widthOverHeight : null;
      } finally {
        borrowed.done();
      }
    }
    ratios.set(source.id, ratio);
    samples.push({ sourceId: source.id, ratio, support: min });
  }
  const prior = deckCardRatio(samples).widthOverHeight;
  const blockers = new Map(releaseBlockers(batch).map((item) => [item.sourceId, item.reason]));
  const usable: string[] = [];
  const held: Array<{ sourceId: string; filename: string; reason: string }> = [];
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    const support = primaryEdgeSupport(batch, source.id);
    const ratio = ratios.get(source.id) ?? null;
    const candidate = latestCandidate(batch, source.id);
    const mandatory = candidate?.gates.find((gate) => gate.level === "mandatory" && !gate.pass);
    if (!support || !candidate?.corners) {
      held.push({ sourceId: source.id, filename: source.filename, reason: blockers.get(source.id) ?? "No measured outer outline." });
      continue;
    }
    if (support.some((value) => value < DECK_USABLE_EDGE)) {
      const weak = EDGE_IDS.flatMap((edge, index) => (support[index] < DECK_USABLE_EDGE ? [`${edge} ${support[index].toFixed(2)}`] : []));
      held.push({ sourceId: source.id, filename: source.filename, reason: `Outer edge below 0.50: ${weak.join(", ")}. A near miss under 0.90 is kept.` });
      continue;
    }
    if (!isCardFaceRatio(ratio)) {
      held.push({ sourceId: source.id, filename: source.filename, reason: "Measured proportion is not a card face." });
      continue;
    }
    if (prior != null && !sameCardProportion(ratio, prior)) {
      held.push({ sourceId: source.id, filename: source.filename, reason: "Measured proportion does not match the strong card." });
      continue;
    }
    if (mandatory) {
      held.push({ sourceId: source.id, filename: source.filename, reason: briefReason(mandatory.detail) });
      continue;
    }
    usable.push(source.id);
  }
  return { usable, held, prior };
}

function primaryEdgeSupport(batch: BatchState, sourceId: string): number[] | null {
  const revision = revisionForSource(batch, sourceId);
  if (!revision) return null;
  const candidate = latestCandidate(batch, sourceId, primaryBoundary(revision).id);
  const evidence = candidate ? evidenceForCandidate(batch, candidate) : null;
  if (!candidate?.corners || !evidence) return null;
  const support = EDGE_IDS.map((edge) => evidence.support[edge]);
  return support.length === 4 && support.every((value) => Number.isFinite(value)) ? support : null;
}

export type ReleaseBlocker = { sourceId: string; filename: string; reason: string };

function briefReason(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 180 ? clean.slice(0, 177) : clean;
}

/** Photographs that cannot ride along on a recorded best-effort plan. Review holds are not blockers. */
export function releaseBlockers(batch: BatchState): ReleaseBlocker[] {
  const blockers: ReleaseBlocker[] = [];
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    const revision = revisionForSource(batch, source.id);
    if (!revision) {
      blockers.push({ sourceId: source.id, filename: source.filename, reason: "No calibration profile." });
      continue;
    }
    const primary = primaryBoundary(revision);
    const candidate = latestCandidate(batch, source.id, primary.id);
    const support = primaryEdgeSupport(batch, source.id);
    if (!candidate?.corners) {
      blockers.push({ sourceId: source.id, filename: source.filename, reason: "No measured outer outline." });
      continue;
    }
    if (!support) {
      blockers.push({ sourceId: source.id, filename: source.filename, reason: "The outer edges were not measured." });
      continue;
    }
    if (support.some((value) => value < STRONG_EDGE)) {
      const weak = EDGE_IDS.flatMap((edge, index) => (support[index] < STRONG_EDGE ? [`${edge} ${support[index].toFixed(2)}`] : []));
      blockers.push({ sourceId: source.id, filename: source.filename, reason: `Outer edge below 0.90: ${weak.join(", ")}.` });
      continue;
    }
    const mandatory = candidate.gates.find((gate) => gate.level === "mandatory" && !gate.pass);
    if (mandatory) {
      blockers.push({ sourceId: source.id, filename: source.filename, reason: briefReason(mandatory.detail) });
      continue;
    }
    const edge = candidate.gates.find((gate) => gate.id === "edge-support" && !gate.pass);
    if (edge) {
      blockers.push({ sourceId: source.id, filename: source.filename, reason: briefReason(edge.detail) });
      continue;
    }
    const issues = inspectRelease(
      revision,
      (id) => latestCandidate(batch, source.id, id),
      outputLayers(batch, revision),
      cropBoundary(revision).id,
      source.id,
      batch.evidence,
      "strict",
    ).issues;
    const invalid = issues.find((issue) => issue.kind === "output-invalid");
    if (invalid) {
      blockers.push({ sourceId: source.id, filename: source.filename, reason: briefReason(invalid.detail) });
      continue;
    }
    const unavailable = issues.find((issue) => issue.kind === "support-unavailable" && issue.id.includes(`:${primary.id}:`));
    if (unavailable) blockers.push({ sourceId: source.id, filename: source.filename, reason: briefReason(unavailable.detail) });
  }
  return blockers;
}

/** Included photographs that still cannot export. A review hold on an otherwise solid outline is left out, because that photograph is already ready for a recorded best-effort plan. */
export function sourcesToReanalyze(batch: BatchState): string[] {
  const blocked = new Set(releaseBlockers(batch).map((item) => item.sourceId));
  return batch.sources.filter((source) => !batch.exclusions.includes(source.id) && blocked.has(source.id)).map((source) => source.id);
}

/** Strict when every included photograph is clean. Best effort when every solid outline is strong and only review holds remain. */
export function automaticReleaseDecision(batch: BatchState): "strict" | "best-effort" | "hold" {
  const tally = counted(batch);
  if (!tally.disposition.included || tally.disposition.invalid > 0) return "hold";
  if (!tally.unresolvedIds.length) return "strict";
  if (releaseBlockers(batch).length) return "hold";
  return "best-effort";
}

async function repairRelations(
  batch: BatchState,
  rasters: Map<string, Raster> | RasterPool,
  signal?: AbortSignal,
): Promise<BatchState> {
  let changed = false;
  const candidates = batch.candidates.slice();
  const evidence = batch.evidence.slice();
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    signal?.throwIfAborted();
    const revision = revisionForSource(batch, source.id);
    if (!revision) continue;
    const primary = primaryBoundary(revision);
    const extras = revision.boundaries.filter((boundary) => boundary.enabled && boundary.id !== primary.id && boundary.policy !== "optional");
    if (!extras.length) continue;
    const outer = latestCandidate({ ...batch, candidates }, source.id, primary.id);
    const support = primaryEdgeSupport({ ...batch, candidates, evidence }, source.id);
    if (!outer?.corners || !support || support.some((value) => value < STRONG_EDGE)) continue;
    const borrowed = await borrow(rasters, source.id, signal);
    try {
      if (!borrowed.raster) continue;
      for (const boundary of extras) {
        if (anchorFor(batch.anchors, source.id, boundary.id, primary.id)?.userAdjusted) continue;
        const margins = marginsOf(boundary.referenceMargins);
        if (!margins) continue;
        const current = latestCandidate({ ...batch, candidates }, source.id, boundary.id)?.corners ?? null;
        const quad = recoverRelationQuad({
          raster: borrowed.raster,
          outer: outer.corners,
          current,
          margins,
          sensitivity: boundary.sensitivity,
          reach: boundary.searchRadius || 8,
        });
        if (!quad) continue;
        const built = buildCandidate({
          source,
          raster: borrowed.raster,
          revision,
          corners: quad,
          userAdjusted: false,
          userConfirmed: false,
          pass: Math.max(1, batch.passesCompleted),
          detection: null,
          boundary,
        });
        let index = -1;
        for (let cursor = candidates.length - 1; cursor >= 0; cursor--) {
          const candidate = candidates[cursor];
          if (candidate.sourceId === source.id && candidate.boundaryId === boundary.id && candidate.profileRevisionId === revision.id) {
            index = cursor;
            break;
          }
        }
        if (index >= 0) candidates[index] = built.candidate;
        else candidates.push(built.candidate);
        evidence.push(built.evidence);
        changed = true;
      }
    } finally {
      borrowed.done();
    }
  }
  if (!changed) return batch;
  return sealMeasurements({ ...batch, candidates, evidence, frozen: null, exports: [] });
}

export async function finishMeasuredCollection(args: {
  batch: BatchState;
  rasters: Map<string, Raster> | RasterPool;
  signal?: AbortSignal;
  outputPolicy?: OutputPolicy;
}): Promise<{ batch: BatchState; decision: "strict" | "best-effort" | "hold"; reason: string }> {
  const repaired = await repairRelations(args.batch, args.rasters, args.signal);
  const decision = automaticReleaseDecision(repaired);
  if (decision === "hold") {
    const blockers = releaseBlockers(repaired);
    if (blockers.length) {
      const names = blockers.map((item) => item.filename);
      const rest = counted(repaired).disposition.included - blockers.length;
      const others = rest > 0
        ? `${rest} other photograph${rest === 1 ? "" : "s"} stay included and were not released with the weak outlines.`
        : "No included photograph was left to release.";
      const detail = blockers.slice(0, 3).map((item) => item.reason).join(" ");
      return {
        batch: repaired,
        decision,
        reason: `${names.join(", ")} block the collection. ${others} A solid outline below 0.90 on any edge was not waived. Thresholds were not lowered and no boundary was invented. ${detail}`.trim(),
      };
    }
    const names = counted(repaired).groups.flatMap((group) => group.filenames);
    const detail = counted(repaired).groups.flatMap((group) => group.details).slice(0, 3).join(" ");
    return {
      batch: repaired,
      decision,
      reason: `${names.length ? `${names.join(", ")} still need attention.` : "Some photographs still need attention."} A solid outline below 0.90 on any edge was not waived. Thresholds were not lowered and no boundary was invented. ${detail}`.trim(),
    };
  }
  const frozen = tryFreeze(repaired, decision, args.outputPolicy ? { outputPolicy: args.outputPolicy } : undefined);
  if (!frozen.ok) return { batch: repaired, decision: "hold", reason: frozen.reason };
  const reason = decision === "strict"
    ? `Every included photograph passed strict validation. The plan is frozen. No image has been resampled. ${proportionsDisclosure(frozen.batch)}`
    : `Every solid outline measured at least 0.90 on each edge. Remaining review holds were recorded and the plan was frozen as best effort. Thresholds were not lowered and no boundary was invented. No image has been resampled. ${proportionsDisclosure(frozen.batch)}`;
  return { batch: frozen.batch, decision, reason };
}

/** The user asked to keep every photograph. Review holds, including a weak edge, are recorded. Nothing is omitted and no acceptance number changes. */
export async function finishKeepingEveryPhotograph(args: {
  batch: BatchState;
  rasters: Map<string, Raster> | RasterPool;
  signal?: AbortSignal;
  outputPolicy?: OutputPolicy;
}): Promise<{ batch: BatchState; decision: "strict" | "best-effort" | "hold"; reason: string }> {
  const repaired = await repairRelations(args.batch, args.rasters, args.signal);
  const policy = args.outputPolicy ? { outputPolicy: args.outputPolicy } : undefined;
  const clean = automaticReleaseDecision(repaired);
  const decision = clean === "strict" ? "strict" : "best-effort";
  const frozen = tryFreeze(repaired, decision, policy);
  if (!frozen.ok) {
    return { batch: repaired, decision: "hold", reason: `${frozen.reason} No photograph was omitted. Thresholds were not lowered and no boundary was invented.` };
  }
  if ((frozen.batch.frozen?.sources ?? []).some((source) => (source.layers?.length ?? 0) > 0)) {
    return { batch: repaired, decision: "hold", reason: "Automatic preparation only exports the outer master. Extra layers were left untouched and were not frozen. No photograph was omitted." };
  }
  const count = frozen.batch.frozen?.sources.length ?? 0;
  const reason = decision === "strict"
    ? `Every included photograph passed strict validation and was kept. ${count} outline${count === 1 ? "" : "s"} are frozen. No image has been resampled. ${proportionsDisclosure(frozen.batch)}`
    : `Every included photograph was kept. ${count} outline${count === 1 ? "" : "s"} were frozen as best effort. A weak edge or other review hold was recorded, not waived by lowering a threshold, and no photograph was omitted. The measured corners were used. No boundary was invented. No image has been resampled. ${proportionsDisclosure(frozen.batch)}`;
  return { batch: frozen.batch, decision, reason };
}

/**
 * Rescore corners that were already found, against the calibrated revision.
 * Does not search. A blank photograph stays without corners. A locked corner is kept.
 */
async function carryObservedCorners(
  batch: BatchState,
  rasters: Map<string, Raster> | RasterPool,
  signal?: AbortSignal,
): Promise<{ batch: BatchState; count: number }> {
  const candidates = batch.candidates.slice();
  const evidence = batch.evidence.slice();
  let count = 0;
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    signal?.throwIfAborted();
    const revision = revisionForSource(batch, source.id);
    if (!revision) continue;
    const primary = primaryBoundary(revision);
    const anchor = anchorFor(batch.anchors, source.id, primary.id, primary.id);
    const locked = !!anchor?.userAdjusted;
    let corners: Quad | null = anchor?.quad ?? null;
    if (!corners) {
      for (let index = candidates.length - 1; index >= 0; index--) {
        const candidate = candidates[index];
        if (candidate.sourceId === source.id && candidate.boundaryId === primary.id && candidate.corners) {
          corners = candidate.corners;
          break;
        }
      }
    }
    if (!corners && source.id === revision.sourceReferenceId) corners = primary.corners;
    if (!corners) continue;
    if (locked && anchor) corners = anchor.quad;
    const borrowed = await borrow(rasters, source.id, signal);
    try {
      if (!borrowed.raster) continue;
      const built = buildCandidate({
        source,
        raster: borrowed.raster,
        revision,
        corners,
        userAdjusted: locked,
        userConfirmed: !!anchor?.confirmed,
        pass: Math.max(1, batch.passesCompleted),
        detection: null,
        boundary: primary,
      });
      for (let index = candidates.length - 1; index >= 0; index--) {
        const candidate = candidates[index];
        if (candidate.sourceId === source.id && candidate.boundaryId === primary.id) candidates.splice(index, 1);
      }
      candidates.push(built.candidate);
      evidence.push(built.evidence);
      count += 1;
    } finally {
      borrowed.done();
    }
  }
  const next = sealMeasurements({ ...batch, candidates, evidence, frozen: null, exports: [] });
  next.detectionFingerprint = batchDetectionFingerprint(next);
  return { batch: next, count };
}

export async function prepareAutomatically(args: {
  batch: BatchState;
  rasters: Map<string, Raster> | RasterPool;
  signal?: AbortSignal;
  assertCurrent?: () => void;
  maxPasses?: number;
  interventions?: number;
  omitted?: string[];
  vision?: { enabled: boolean; propose?: (raster: Raster) => Promise<Quad | null> };
  outputPolicy?: OutputPolicy;
  /** Freeze every photograph that has a real outline. Review holds, including a weak edge, are recorded. A missing outline is not invented. */
  bestEffort?: boolean;
  onProgress?: (metrics: AutoMetrics, batch: BatchState) => void | Promise<void>;
}): Promise<{ batch: BatchState; metrics: AutoMetrics }> {
  const started = Date.now();
  const limit = Math.max(1, Math.min(AUTO_PASS_LIMIT, Math.round(args.maxPasses ?? AUTO_PASS_LIMIT)));
  let batch = args.batch;
  const metrics = emptyAuto("processing");
  metrics.operationId = `auto_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  metrics.startedAt = new Date().toISOString();
  metrics.imported = batch.sources.filter((source) => !batch.exclusions.includes(source.id)).length;
  metrics.interventions = args.interventions ?? 0;
  metrics.omitted = args.omitted ?? [];
  metrics.manualCorrections = manualCorrections(batch);
  const finish = (phase: AutoPhase, termination: string, next = batch) => {
    const tally = counted(next);
    metrics.phase = phase;
    metrics.stage = phase === "ready" ? "Ready to export" : phase === "cancelled" ? "Cancelled" : "Needs attention";
    metrics.unresolved = tally.unresolvedIds.length;
    metrics.recovering = [];
    const observed = next.sources.filter((source) => !next.exclusions.includes(source.id) && !!latestCandidate(next, source.id)?.corners).length;
    const kept = retainObservationCounts(metrics, { analyzed: observed, resolved: tally.disposition.resolved });
    metrics.analyzed = kept.analyzed;
    metrics.examined = kept.examined;
    metrics.resolved = phase === "ready" ? tally.disposition.resolved : kept.resolved;
    metrics.finishedAt = new Date().toISOString();
    metrics.durationMs = Date.now() - started;
    metrics.termination = termination;
    metrics.estimated = latestProfileRevisions(next).some((revision) => revision.aspect.mode === "estimated");
    metrics.manualCorrections = manualCorrections(next);
    metrics.populations = new Set(next.sources.filter((source) => !next.exclusions.includes(source.id)).map((source) => revisionForSource(next, source.id)?.profileId ?? "profile-default")).size;
    metrics.ready = phase === "ready";
    metrics.overall = phase === "ready" ? 1 : preparationFraction("finished", 1, false, metrics.skipRecover);
    if (phase === "ready") {
      metrics.prepStage = "finished";
      metrics.stageFraction = 1;
    }
    return { batch: next, metrics };
  };
  const guard = () => {
    args.signal?.throwIfAborted();
    args.assertCurrent?.();
  };
  let lastPublish = 0;
  const publish = async (stage: string, prep?: { stage: PrepStage; fraction: number }, force = false) => {
    if (prep) {
      metrics.prepStage = prep.stage;
      metrics.stageFraction = prep.fraction;
    }
    const computed = preparationFraction(metrics.prepStage, metrics.stageFraction, false, metrics.skipRecover);
    metrics.overall = Math.min(0.99, Math.max(metrics.overall, computed));
    metrics.ready = false;
    metrics.stage = stage;
    metrics.manualCorrections = manualCorrections(batch);
    const tally = counted(batch);
    const observed = batch.sources.filter((source) => !batch.exclusions.includes(source.id) && !!latestCandidate(batch, source.id)?.corners).length;
    const kept = retainObservationCounts(metrics, { analyzed: observed, resolved: tally.disposition.resolved });
    metrics.analyzed = kept.analyzed;
    metrics.examined = kept.examined;
    metrics.resolved = kept.resolved;
    metrics.unresolved = tally.unresolvedIds.length;
    if (prep && metrics.imported > 0) {
      metrics.sourceCursor = Math.min(metrics.imported, Math.max(metrics.sourceCursor, Math.round(prep.fraction * metrics.imported)));
      metrics.attempts = Math.max(metrics.attempts, metrics.passesCompleted * metrics.imported + metrics.sourceCursor);
    }
    if (!args.onProgress) return;
    const now = Date.now();
    if (!force && now - lastPublish < 120) return;
    lastPublish = now;
    await args.onProgress({ ...metrics, recovering: metrics.recovering.slice(), omitted: metrics.omitted.slice(), populationNames: metrics.populationNames.slice() }, batch);
  };
  try {
    guard();
    if (!metrics.imported) return finish("awaiting", "No photographs are included. Nothing was exported.");
    const blocked = incompatibleAutomatic(batch);
    if (blocked) return finish("awaiting", blocked);
    if (!batch.revisions.length) {
      const first = batch.sources.find((source) => !batch.exclusions.includes(source.id)) ?? null;
      const created = commitRevision(batch, { ...createRevision(first?.id ?? null, null), expectation: { mode: "exact", count: 1 }, layers: [] });
      batch = created.batch;
    }
    await publish("Measuring photographs", { stage: "discover", fraction: 0 }, true);
    guard();
    const discoverStarted = Date.now();
    const discovered = await analyzeBatch(batch, args.rasters, 1, false, undefined, async (done, total) => {
      args.signal?.throwIfAborted();
      if (!args.onProgress) return;
      await publish("Measuring photographs", { stage: "discover", fraction: total ? done / total : 0 });
    });
    metrics.discoverMs += Date.now() - discoverStarted;
    batch = discovered.batch;
    metrics.passesCompleted = discovered.passesRun;
    metrics.initialStrict = batchDisposition(batch).resolved;
    metrics.initialDetected = batch.sources.filter((source) => {
      if (batch.exclusions.includes(source.id)) return false;
      const candidate = latestCandidate(batch, source.id);
      return !!candidate?.corners && (candidate.score.components.edgeSupport ?? 0) >= STRONG_SUPPORT;
    }).length;
    guard();
    const ranked = rankRepresentatives(batch);
    const representative = ranked[0];
    if (representative) {
      metrics.representativeId = representative.sourceId;
      metrics.representativeReason = representative.reason;
      batch = { ...batch, referenceSourceId: representative.sourceId };
    }
    await publish("Measuring photographs", { stage: "measure", fraction: 0.2 }, true);
    const observations: Array<{ sourceId: string; ratio: number | null; support: number; minSupport: number; corners: Quad | null }> = [];
    for (const source of batch.sources) {
      if (batch.exclusions.includes(source.id)) continue;
      guard();
      const candidate = latestCandidate(batch, source.id);
      const borrowed = await borrow(args.rasters, source.id, args.signal);
      try {
        const corners = candidate?.corners ?? null;
        const edges = primaryEdgeSupport(batch, source.id);
        const support = candidate?.score.components.edgeSupport ?? 0;
        const minSupport = edges ? Math.min(...edges) : 0;
        const ratio = corners && borrowed.raster ? suggestAspect(borrowed.raster, corners).widthOverHeight : null;
        observations.push({ sourceId: source.id, ratio, support, minSupport, corners });
      } finally {
        borrowed.done();
      }
    }
    const deckObservations = observations.map((item) => ({ sourceId: item.sourceId, ratio: item.ratio, support: item.minSupport }));
    const cardPrior = args.bestEffort ? deckCardRatio(deckObservations) : null;
    const populations = args.bestEffort
      ? [{
          name: "Collection",
          sourceIds: observations.map((item) => item.sourceId),
          representativeId: representative?.sourceId && observations.some((item) => item.sourceId === representative.sourceId)
            ? representative.sourceId
            : [...observations].sort((a, b) => b.minSupport - a.minSupport || a.sourceId.localeCompare(b.sourceId))[0]?.sourceId ?? "",
          ratio: cardPrior?.widthOverHeight ?? null,
        }]
      : clusterPopulations(observations.map(({ sourceId, ratio, support }) => ({ sourceId, ratio, support })));
    metrics.populations = populations.length;
    metrics.populationNames = populations.map((population) => population.name);
    await publish("Measuring photographs", { stage: "measure", fraction: 0.45 }, true);
    const base = activeRevision(batch) ?? batch.revisions.at(-1)!;
    if (populations.length > 1) {
      const assignments = { ...(batch.assignments ?? {}) };
      const pins = { ...(batch.pins ?? {}) };
      const primary = populations[0];
      for (const id of primary.sourceIds) {
        assignments[id] = base.profileId;
        delete pins[id];
      }
      batch = { ...batch, assignments, pins, referenceSourceId: primary.representativeId };
      for (const population of populations.slice(1)) {
        guard();
        const profileId = profileKey(population.sourceIds);
        const draft: CalibrationRevision = {
          ...structuredClone(base),
          profileId,
          profileName: population.name,
          sourceReferenceId: population.representativeId,
          layers: [],
          boundaries: base.boundaries.map((boundary) => ({
            ...boundary,
            corners: null,
            cornerStatus: "empty" as const,
            insideSamples: [],
            outsideSamples: [],
          })),
        };
        const committed = commitRevision(batch, draft);
        const nextAssignments = { ...committed.batch.assignments };
        const nextPins = { ...committed.batch.pins };
        for (const id of population.sourceIds) {
          nextAssignments[id] = profileId;
          delete nextPins[id];
        }
        batch = { ...committed.batch, assignments: nextAssignments, pins: nextPins };
      }
    }
    await publish("Measuring photographs", { stage: "measure", fraction: 0.85 }, true);
    const seenProfiles = new Set<string>();
    for (const population of populations) {
      guard();
      const sample = batch.sources.find((source) => source.id === population.representativeId);
      if (!sample) continue;
      const revision = revisionForSource(batch, sample.id);
      if (!revision || seenProfiles.has(revision.profileId)) continue;
      seenProfiles.add(revision.profileId);
      const borrowed = await borrow(args.rasters, sample.id, args.signal);
      try {
        if (!borrowed.raster) throw new Error(`Original pixels for ${sample.filename} are not available.`);
        const boundary = primaryBoundary(revision);
        const existing = observations.find((item) => item.sourceId === sample.id);
        const alreadyStrong = !!args.bestEffort && !!existing?.corners && (existing.minSupport ?? 0) >= STRONG_EDGE && isCardFaceRatio(existing.ratio);
        let nextBoundary = boundary;
        let corners = existing?.corners ?? null;
        if (!alreadyStrong) {
          const result = await autoCalibrateReference(
            borrowed.raster,
            { boundary, orientationTurns: revision.orientationTurns, proposal: null },
            { cancelled: () => args.signal?.aborted === true },
          );
          if (result.cancelled) {
            const error = new Error("Automatic preparation was cancelled.");
            error.name = "AbortError";
            throw error;
          }
          nextBoundary = applyUnlocked(boundary, result);
          const locked = nextBoundary.locks.anchors || !!anchorFor(batch.anchors, sample.id, boundary.id, boundary.id)?.userAdjusted;
          if (!locked && result.detection.corners) {
            nextBoundary = { ...nextBoundary, corners: result.detection.corners, cornerStatus: result.detection.confident ? "direct" : "uncertain" };
          }
          corners = (!locked && result.detection.corners) || existing?.corners || null;
        }
        const prior = args.bestEffort ? deckCardRatio(deckObservations.filter((item) => population.sourceIds.includes(item.sourceId))) : deckPrior(observations.filter((item) => population.sourceIds.includes(item.sourceId)));
        let draft = applyDeckPrior(
          withAspect({ ...revision, sourceReferenceId: sample.id, boundaries: revision.boundaries.map((item) => (item.id === boundary.id ? nextBoundary : item)) }, borrowed.raster, corners),
          prior,
        );
        const committed = commitRevision(batch, draft);
        const anchors = { ...batch.anchors };
        const lockedNow = nextBoundary.locks.anchors || !!anchorFor(batch.anchors, sample.id, boundary.id, boundary.id)?.userAdjusted;
        if (!lockedNow && nextBoundary.corners) {
          anchors[anchorKey(sample.id, boundary.id)] = { quad: nextBoundary.corners, confirmed: false, userAdjusted: false };
        }
        batch = { ...committed.batch, anchors, referenceSourceId: populations[0]?.representativeId ?? sample.id };
      } finally {
        borrowed.done();
      }
    }
    metrics.estimated = latestProfileRevisions(batch).some((revision) => revision.aspect.mode === "estimated");
    await publish("Measuring photographs", { stage: "collective", fraction: 0.7 }, true);
    guard();
    const proposals = new Map<string, Quad | null>();
    if (args.vision?.enabled && args.vision.propose && metrics.representativeId) {
      const support = ranked.find((item) => item.sourceId === metrics.representativeId)?.support ?? 0;
      if (support < STRONG_SUPPORT) {
        const borrowed = await borrow(args.rasters, metrics.representativeId, args.signal);
        try {
          if (borrowed.raster) {
            try {
              const quad = await args.vision.propose(borrowed.raster);
              if (quad) {
                proposals.set(metrics.representativeId, quad);
                metrics.visionUsed = true;
              }
            } catch {
              metrics.visionUsed = false;
            }
          }
        } finally {
          borrowed.done();
        }
      }
    }
    const carried = await carryObservedCorners(batch, args.rasters, args.signal);
    batch = carried.batch;
    metrics.carried = carried.count;
    const failing = counted(batch).unresolvedIds;
    metrics.recovering = failing;
    const needsOutline = args.bestEffort ? (await facesForDeck(batch, args.rasters, args.signal)).held.map((item) => item.sourceId) : failing;
    // A second pass runs only for photographs that are not yet a usable card face.
    metrics.skipRecover = needsOutline.length === 0;
    const strongShare = metrics.imported ? metrics.initialDetected / metrics.imported : 0;
    const followPasses = strongShare >= 0.9 ? 1 : Math.max(1, limit - metrics.passesCompleted);
    const recoverLabel = needsOutline.length ? "Checking photographs that still need a card face" : "Checking the measured photographs";
    await publish(recoverLabel, { stage: failing.length ? "recover" : "validate", fraction: 0 }, true);
    guard();
    const onRecover = async (done: number, total: number) => {
      args.signal?.throwIfAborted();
      if (!args.onProgress) return;
      await publish(recoverLabel, { stage: failing.length ? "recover" : "validate", fraction: total ? done / total : 0 });
    };
    const recoverStarted = Date.now();
    let cycle: Awaited<ReturnType<typeof analyzeBatch>> | null = null;
    if (needsOutline.length && !metrics.skipRecover) {
      metrics.researched = needsOutline.length;
      cycle = await analyzeBatch(batch, args.rasters, followPasses, true, proposals.size ? proposals : undefined, onRecover, { stopWhenResolved: !args.bestEffort, onlySourceIds: needsOutline });
      batch = cycle.batch;
      metrics.passesCompleted += cycle.passesRun;
      batch = await repairRelations(batch, args.rasters, args.signal);
      if (!args.bestEffort && automaticReleaseDecision(batch) === "hold" && strongShare < 0.9 && metrics.passesCompleted < limit && !(cycle.stopReport ?? "").includes("edge-support change")) {
        guard();
        const againIds = counted(batch).unresolvedIds;
        if (againIds.length) {
          metrics.researched = new Set([...failing, ...againIds]).size;
          const again = await analyzeBatch(batch, args.rasters, limit - metrics.passesCompleted, true, proposals.size ? proposals : undefined, onRecover, { stopWhenResolved: true, onlySourceIds: againIds });
          batch = again.batch;
          metrics.passesCompleted += again.passesRun;
          cycle = again;
          batch = await repairRelations(batch, args.rasters, args.signal);
        }
      }
    }
    metrics.recoverMs += Date.now() - recoverStarted;
    const after = counted(batch);
    metrics.recovering = after.unresolvedIds;
    metrics.resolved = after.disposition.resolved;
    metrics.recovered = Math.max(0, after.disposition.resolved - metrics.initialStrict);
    const improved = !(cycle?.stopReport ?? "").includes("edge-support change");
    const action = nextAutomaticAction({
      pass: metrics.passesCompleted,
      limit,
      unresolved: after.unresolvedIds.length,
      improvedFailing: improved,
      cancelled: false,
    });
    guard();
    await publish("Preparing the export", { stage: "validate", fraction: 0.85 }, true);
    if (args.bestEffort) {
      const silhouette = await applySilhouetteDiagnostics(batch, args.rasters, args.signal);
      batch = silhouette.batch;
      metrics.autonomous = silhouette.run;
      if (silhouette.run.adopted) metrics.recovered += silhouette.run.adopted;
      const protectedOutlines = new Set(silhouette.run.traces.filter((trace) => protectedStrongAgreement(trace)).map((trace) => trace.sourceId));
      const corners = await repairMissingCorners(batch, args.rasters, protectedOutlines, args.signal);
      batch = corners.batch;
      if (corners.repaired) metrics.recovered += corners.repaired;
      const lent = await lendStrongOutline(batch, args.rasters, protectedOutlines, args.signal);
      batch = lent.batch;
      const kept = await finishKeepingEveryPhotograph({
        batch,
        rasters: args.rasters,
        signal: args.signal,
        outputPolicy: args.outputPolicy,
      });
      if (metrics.autonomous) {
        for (const change of corners.changes) {
          const trace = metrics.autonomous.traces.find((item) => item.sourceId === change.sourceId);
          if (!trace) continue;
          trace.geometryAudit.beforeRepair = change.before;
          trace.geometryAudit.afterRepair = change.after;
          trace.geometryAudit.repairReason = change.reason;
        }
        for (const change of lent.changes) {
          const trace = metrics.autonomous.traces.find((item) => item.sourceId === change.sourceId);
          if (!trace) continue;
          trace.geometryAudit.beforeLend = change.before;
          trace.geometryAudit.afterLend = change.after;
          trace.geometryAudit.lendReason = change.reason;
          trace.geometryAudit.donorId = lent.donorId;
        }
        sealGeometryAudit(metrics.autonomous, kept.batch.frozen?.sources ?? []);
      }
      if (kept.decision === "hold") return finish("awaiting", kept.reason, kept.batch);
      const issues = releaseBlockers(kept.batch);
      const issueNote = issues.length
        ? `${issues.length} photograph${issues.length === 1 ? "" : "s"} have recorded issues and were still written: ${issues.slice(0, 4).map((item) => item.filename).join(", ")}.`
        : "No photograph was flagged.";
      const count = kept.batch.frozen?.sources.length ?? 0;
      return finish("ready", `Autonomous diagnostic wrote every included photograph. ${count} card face${count === 1 ? "" : "s"} frozen. ${silhouette.run.adopted} silhouette outline${silhouette.run.adopted === 1 ? "" : "s"} adopted where the previous outline disagreed. ${issueNote} No decision was requested. No image has been resampled. ${proportionsDisclosure(kept.batch)}`, kept.batch);
    }
    const release = automaticReleaseDecision(batch);
    if ((release === "strict" || release === "best-effort") && after.disposition.invalid === 0 && after.disposition.included > 0) {
      const frozen = tryFreeze(batch, release, args.outputPolicy ? { outputPolicy: args.outputPolicy } : undefined);
      if (frozen.ok) {
        const masters = frozen.batch.frozen?.sources ?? [];
        if (masters.some((source) => (source.layers?.length ?? 0) > 0)) {
          return finish("awaiting", "Automatic preparation only exports the outer master. Extra layers were left untouched and were not frozen.", batch);
        }
        const passes = `${metrics.passesCompleted} analysis pass${metrics.passesCompleted === 1 ? "" : "es"}`;
        const phrase = release === "strict"
          ? `Every included photograph passed strict validation after ${passes}. The plan is frozen. No image has been resampled. ${proportionsDisclosure(frozen.batch)}`
          : `Every solid outline measured at least 0.90 on each edge. Remaining review holds were recorded and the plan was frozen as best effort after ${passes}. Thresholds were not lowered and no boundary was invented. No image has been resampled. ${proportionsDisclosure(frozen.batch)}`;
        return finish("ready", phrase, frozen.batch);
      }
      return finish("awaiting", frozen.reason);
    }
    const detail = after.groups.flatMap((group) => group.details).slice(0, 4).join(" ");
    const names = after.groups.flatMap((group) => group.filenames);
    const blockers = releaseBlockers(batch);
    const why = action === "stop-limit"
      ? `Stopped after ${limit} analysis passes.`
      : action === "stop-no-improvement"
        ? "Another pass did not improve the failing photographs, so automatic recovery stopped."
        : "Automatic recovery has stopped.";
    if (blockers.length) {
      const blockerNames = blockers.map((item) => item.filename);
      const rest = after.disposition.included - blockers.length;
      const others = rest > 0 ? `${rest} other photograph${rest === 1 ? "" : "s"} were not released with them.` : "";
      return finish("awaiting", `${blockerNames.join(", ")} block the collection. ${others} ${why} A weak edge was not waived. Thresholds were not lowered and no boundary was invented. ${blockers.slice(0, 3).map((item) => item.reason).join(" ")}`.trim());
    }
    return finish("awaiting", `${after.disposition.resolved} of ${after.disposition.included} photographs are ready. ${names.length ? `${names.join(", ")} still need attention.` : "Some photographs still need attention."} ${why} Thresholds were not lowered and no boundary was invented. ${detail}`.trim());
  } catch (error) {
    const aborted = args.signal?.aborted || (error instanceof Error && error.name === "AbortError");
    if (aborted) return finish("cancelled", "Cancelled. No archive was created.");
    const message = error instanceof Error ? error.message : "Automatic preparation stopped.";
    return finish("awaiting", message);
  }
}
