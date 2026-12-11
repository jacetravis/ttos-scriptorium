import { applyUnlocked, autoCalibrateReference } from "./calibrate.ts";
import { aspectIsUsable } from "./geometry.ts";
import {
  activeRevision,
  analyzeBatch,
  anchorFor,
  anchorKey,
  batchDisposition,
  createRevision,
  exceptionGroups,
  latestCandidate,
  latestProfileRevisions,
  lineageParent,
  primaryBoundary,
  revisionForSource,
  suggestAspect,
  tryFreeze,
  type RasterPool,
} from "./plan.ts";
import type { BatchState, CalibrationRevision, Quad, Raster } from "./types.ts";
import { preparationFraction, type OutputPolicy, type PrepStage } from "./output-policy.ts";

export const AUTO_PASS_LIMIT = 5;
const ASPECT_SPLIT = 0.08;
const STRONG_SUPPORT = 0.45;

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
    await publish("Discovering outer boundaries", { stage: "discover", fraction: 0 }, true);
    guard();
    const discovered = await analyzeBatch(batch, args.rasters, 1, false, undefined, async (done, total) => {
      args.signal?.throwIfAborted();
      if (!args.onProgress) return;
      await publish("Discovering outer boundaries", { stage: "discover", fraction: total ? done / total : 0 });
    });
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
    await publish("Choosing a representative photograph", { stage: "measure", fraction: 0.2 }, true);
    const observations: Array<{ sourceId: string; ratio: number | null; support: number; corners: Quad | null }> = [];
    for (const source of batch.sources) {
      if (batch.exclusions.includes(source.id)) continue;
      guard();
      const candidate = latestCandidate(batch, source.id);
      const borrowed = await borrow(args.rasters, source.id, args.signal);
      try {
        const corners = candidate?.corners ?? null;
        const support = candidate?.score.components.edgeSupport ?? 0;
        const ratio = corners && borrowed.raster ? suggestAspect(borrowed.raster, corners).widthOverHeight : null;
        observations.push({ sourceId: source.id, ratio, support, corners });
      } finally {
        borrowed.done();
      }
    }
    const populations = clusterPopulations(observations.map(({ sourceId, ratio, support }) => ({ sourceId, ratio, support })));
    metrics.populations = populations.length;
    metrics.populationNames = populations.map((population) => population.name);
    await publish("Comparing supported proportions", { stage: "measure", fraction: 0.45 }, true);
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
    await publish("Calibrating from the representative photograph", { stage: "measure", fraction: 0.85 }, true);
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
        let nextBoundary = applyUnlocked(boundary, result);
        const locked = nextBoundary.locks.anchors || !!anchorFor(batch.anchors, sample.id, boundary.id, boundary.id)?.userAdjusted;
        if (!locked && result.detection.corners) {
          nextBoundary = { ...nextBoundary, corners: result.detection.corners, cornerStatus: result.detection.confident ? "direct" : "uncertain" };
        }
        const corners = (!locked && result.detection.corners) || observations.find((item) => item.sourceId === sample.id)?.corners || null;
        let draft = withAspect({ ...revision, sourceReferenceId: sample.id, boundaries: revision.boundaries.map((item) => (item.id === boundary.id ? nextBoundary : item)) }, borrowed.raster, corners);
        const committed = commitRevision(batch, draft);
        const anchors = { ...batch.anchors };
        if (!locked && result.detection.corners) {
          anchors[anchorKey(sample.id, boundary.id)] = { quad: result.detection.corners, confirmed: false, userAdjusted: false };
        }
        batch = { ...committed.batch, anchors, referenceSourceId: populations[0]?.representativeId ?? sample.id };
      } finally {
        borrowed.done();
      }
    }
    metrics.estimated = latestProfileRevisions(batch).some((revision) => revision.aspect.mode === "estimated");
    await publish(metrics.estimated ? "Estimated proportions recorded. They are not known measurements." : "Measuring the collection", { stage: "collective", fraction: 0.7 }, true);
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
    const failing = counted(batch).unresolvedIds;
    metrics.recovering = failing;
    metrics.skipRecover = failing.length === 0;
    const remaining = Math.max(1, limit - metrics.passesCompleted);
    const recoverLabel = failing.length ? "Recovering unresolved photographs" : "Checking the measured collection";
    await publish(recoverLabel, { stage: failing.length ? "recover" : "validate", fraction: 0 }, true);
    guard();
    const onRecover = async (done: number, total: number) => {
      args.signal?.throwIfAborted();
      if (!args.onProgress) return;
      await publish(recoverLabel, { stage: failing.length ? "recover" : "validate", fraction: total ? done / total : 0 });
    };
    let cycle = await analyzeBatch(batch, args.rasters, remaining, true, proposals.size ? proposals : undefined, onRecover, { stopWhenResolved: true });
    batch = cycle.batch;
    metrics.passesCompleted += cycle.passesRun;
    if (counted(batch).unresolvedIds.length && metrics.passesCompleted < limit && (cycle.stopReport ?? "").includes("current gates")) {
      guard();
      const again = await analyzeBatch(batch, args.rasters, limit - metrics.passesCompleted, true, proposals.size ? proposals : undefined, onRecover, { stopWhenResolved: true });
      batch = again.batch;
      metrics.passesCompleted += again.passesRun;
      cycle = again;
    }
    const after = counted(batch);
    metrics.recovering = after.unresolvedIds;
    metrics.resolved = after.disposition.resolved;
    metrics.recovered = Math.max(0, after.disposition.resolved - metrics.initialStrict);
    const improved = !(cycle.stopReport ?? "").includes("edge-support change");
    const action = nextAutomaticAction({
      pass: metrics.passesCompleted,
      limit,
      unresolved: after.unresolvedIds.length,
      improvedFailing: improved,
      cancelled: false,
    });
    guard();
    await publish("Preparing the numerical output plan", { stage: "validate", fraction: 0.85 }, true);
    if (!after.unresolvedIds.length && after.disposition.invalid === 0 && after.disposition.included > 0) {
      const frozen = tryFreeze(batch, "strict", args.outputPolicy ? { outputPolicy: args.outputPolicy } : undefined);
      if (frozen.ok) {
        const masters = frozen.batch.frozen?.sources ?? [];
        if (masters.some((source) => (source.layers?.length ?? 0) > 0)) {
          return finish("awaiting", "Automatic preparation only exports the outer master. Extra layers were left untouched and were not frozen.", batch);
        }
        return finish("ready", `Every included photograph passed strict validation after ${metrics.passesCompleted} analysis pass${metrics.passesCompleted === 1 ? "" : "es"}. The plan is frozen. No image has been resampled. ${proportionsDisclosure(frozen.batch)}`, frozen.batch);
      }
      return finish("awaiting", frozen.reason);
    }
    const detail = after.groups.flatMap((group) => group.details).slice(0, 4).join(" ");
    const names = after.groups.flatMap((group) => group.filenames);
    const why = action === "stop-limit"
      ? `Stopped after ${limit} analysis passes.`
      : action === "stop-no-improvement"
        ? "Another pass did not improve the failing photographs, so automatic recovery stopped."
        : "Automatic recovery has stopped.";
    return finish("awaiting", `${after.disposition.resolved} of ${after.disposition.included} photographs are ready. ${names.length ? `${names.join(", ")} still need attention.` : "Some photographs still need attention."} ${why} Thresholds were not lowered and no boundary was invented. ${detail}`.trim());
  } catch (error) {
    const aborted = args.signal?.aborted || (error instanceof Error && error.name === "AbortError");
    if (aborted) return finish("cancelled", "Cancelled. No archive was created.");
    const message = error instanceof Error ? error.message : "Automatic preparation stopped.";
    return finish("awaiting", message);
  }
}
