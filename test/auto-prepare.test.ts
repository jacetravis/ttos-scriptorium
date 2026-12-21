import assert from "node:assert/strict";
import test from "node:test";
import { resetTelemetry, telemetry } from "../src/lib/scriptorium/resample.ts";
import { createRevision, emptyBatch, latestCandidate, latestProfileRevisions, primaryBoundary, tryFreeze } from "../src/lib/scriptorium/plan.ts";
import { sourceId } from "../src/lib/scriptorium/io.ts";
import { applyDeckPrior, deckCardRatio, deckPrior, isCardFaceRatio, sameCardProportion } from "../src/lib/scriptorium/deck-model.ts";
import { recoverRelationQuad, marginFractions } from "../src/lib/scriptorium/cooperate.ts";
import { completeMissingCorner } from "../src/lib/scriptorium/geometry.ts";
import {
  AUTO_PASS_LIMIT,
  automaticReleaseDecision,
  clusterPopulations,
  finishMeasuredCollection,
  finishKeepingEveryPhotograph,
  sourcesToReanalyze,
  incompatibleAutomatic,
  migrateOperatingMode,
  nextAutomaticAction,
  prepareAutomatically,
  rankRepresentatives,
  releaseBlockers,
  restoreAutoPhase,
  shouldApplyAutomaticResult,
} from "../src/lib/scriptorium/auto-prepare.ts";
import { defaultOutputPolicy, normalizeOutputPolicy } from "../src/lib/scriptorium/output-policy.ts";
import { useScriptorium } from "../src/lib/scriptorium/store.ts";
import type { BatchState, Candidate, Quad, Raster } from "../src/lib/scriptorium/types.ts";

function card(width: number, height: number, x: number, y: number, w: number, h: number): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const o = (py * width + px) * 4;
      const inside = px >= x && px < x + w && py >= y && py < y + h;
      const color = inside ? [244, 242, 236] : [18, 20, 22];
      data[o] = color[0];
      data[o + 1] = color[1];
      data[o + 2] = color[2];
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

function flat(width: number, height: number): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 40;
    data[i + 1] = 40;
    data[i + 2] = 42;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function collection(items: Array<{ name: string; raster: Raster }>, aspect?: BatchState["revisions"][number]["aspect"]): { batch: BatchState; rasters: Map<string, Raster> } {
  const batch = emptyBatch();
  const rasters = new Map<string, Raster>();
  items.forEach((item, index) => {
    const id = sourceId((index + 1).toString(16).padStart(64, "b"), index + 1);
    rasters.set(id, item.raster);
    batch.sources.push({
      id,
      filename: item.name,
      sha256: "cd".repeat(32),
      byteLength: item.raster.data.byteLength,
      width: item.raster.width,
      height: item.raster.height,
      exifOrientation: 1,
      orientationMapping: "identity",
      viewTurns: 0,
      orientationPipeline: "test",
      importOrder: index + 1,
    });
  });
  if (aspect && batch.sources[0]) {
    const draft = createRevision(batch.sources[0].id, null);
    draft.aspect = aspect;
    draft.expectation = { mode: "exact", count: 1 };
    batch.revisions = [draft];
    batch.activeRevisionId = draft.id;
  }
  return { batch, rasters };
}

function candidate(partial: Partial<Candidate> & Pick<Candidate, "sourceId" | "corners">): Candidate {
  return {
    id: `c-${partial.sourceId}`,
    boundaryId: "b1",
    profileRevisionId: "rev",
    pass: 1,
    userAdjusted: false,
    homography: null,
    inverseHomography: null,
    aspectProvenance: "unset",
    referenceSize: null,
    canvas: null,
    coverage: partial.coverage ?? null,
    contour: null,
    cornerRadiusPx: null,
    score: {
      version: "scriptorium-evidence-1",
      components: { edgeSupport: null, sampleSeparation: null, residual: null, coverage: null, consistency: null },
      aggregate: null,
      note: "",
    },
    gates: [],
    resolved: false,
    warnings: [],
    ...partial,
  };
}

test("legacy workspaces without a mode stay in Advanced", () => {
  assert.equal(migrateOperatingMode({ sourceCount: 4 }), "advanced");
  assert.equal(migrateOperatingMode({ mode: null, sourceCount: 0 }), "choose");
  assert.equal(migrateOperatingMode({ mode: "automatic", sourceCount: 2 }), "automatic");
  assert.equal(migrateOperatingMode({ mode: "choose", sourceCount: 2 }), "advanced");
});

test("refresh does not restart processing or request a download", () => {
  assert.equal(restoreAutoPhase("automatic", "processing"), "interrupted");
  assert.equal(restoreAutoPhase("automatic", "exporting"), "interrupted");
  assert.equal(restoreAutoPhase("automatic", "ready"), "ready");
  assert.equal(restoreAutoPhase("automatic", "cancelled"), "cancelled");
  assert.equal(restoreAutoPhase("automatic", "completed"), "completed");
  assert.equal(restoreAutoPhase("advanced", "processing"), "not-started");
  assert.equal(restoreAutoPhase("automatic", null), "interrupted");
});

test("automatic continuation policy stops for success, keeps going after one failure, and caps at five", () => {
  assert.equal(AUTO_PASS_LIMIT, 5);
  assert.equal(nextAutomaticAction({ pass: 1, limit: 5, unresolved: 0, improvedFailing: true, cancelled: false }), "stop-resolved");
  assert.equal(nextAutomaticAction({ pass: 1, limit: 5, unresolved: 2, improvedFailing: false, cancelled: false }), "continue");
  assert.equal(nextAutomaticAction({ pass: 5, limit: 5, unresolved: 1, improvedFailing: true, cancelled: false }), "stop-limit");
  assert.equal(nextAutomaticAction({ pass: 3, limit: 5, unresolved: 1, improvedFailing: false, cancelled: false }), "stop-no-improvement");
  assert.equal(nextAutomaticAction({ pass: 2, limit: 5, unresolved: 1, improvedFailing: true, cancelled: true }), "stop-cancelled");
});

test("representative ranking does not prefer the first photograph", () => {
  const batch = emptyBatch();
  const rev = createRevision("s1", null);
  rev.boundaries[0].id = "b1";
  batch.revisions = [rev];
  batch.activeRevisionId = rev.id;
  batch.sources = [
    { id: "s1", filename: "blurry-first.png", sha256: "aa".repeat(32), byteLength: 1, width: 10, height: 10, exifOrientation: 1, orientationMapping: "identity", viewTurns: 0, orientationPipeline: "test", importOrder: 1 },
    { id: "s2", filename: "clear-second.png", sha256: "bb".repeat(32), byteLength: 1, width: 10, height: 10, exifOrientation: 1, orientationMapping: "identity", viewTurns: 0, orientationPipeline: "test", importOrder: 2 },
  ];
  const weak = candidate({ sourceId: "s1", boundaryId: "b1", profileRevisionId: rev.id, corners: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }, { x: 1, y: 2 }], coverage: 0.2 });
  weak.score.components.edgeSupport = 0.05;
  weak.score.components.residual = 0.1;
  const strong = candidate({ sourceId: "s2", boundaryId: "b1", profileRevisionId: rev.id, corners: [{ x: 1, y: 1 }, { x: 8, y: 1 }, { x: 8, y: 8 }, { x: 1, y: 8 }], coverage: 0.99 });
  strong.score.components.edgeSupport = 0.92;
  strong.score.components.residual = 0.9;
  batch.candidates = [weak, strong];
  const ranked = rankRepresentatives(batch);
  assert.equal(ranked[0].sourceId, "s2");
  assert.match(ranked[0].reason, /clear-second\.png/);
  assert.match(ranked[0].reason, /blurry-first\.png scored lower/);
  assert.equal(ranked[0].reason.includes("known physical"), false);
});

test("distinct proportions become separate populations and a weak outlier does not", () => {
  const split = clusterPopulations([
    { sourceId: "a", ratio: 0.66, support: 0.9 },
    { sourceId: "b", ratio: 0.67, support: 0.88 },
    { sourceId: "c", ratio: 1.05, support: 0.91 },
    { sourceId: "d", ratio: null, support: 0.1 },
  ]);
  assert.equal(split.length, 2);
  assert.ok(split.some((group) => group.sourceIds.includes("a") && group.sourceIds.includes("b")));
  assert.ok(split.some((group) => group.sourceIds.includes("c") && !group.sourceIds.includes("a")));
  assert.equal(split.reduce((sum, group) => sum + group.sourceIds.length, 0), 4);
  const same = clusterPopulations([
    { sourceId: "a", ratio: 0.7, support: 0.8 },
    { sourceId: "b", ratio: 0.72, support: 0.81 },
  ]);
  assert.equal(same.length, 1);
  assert.deepEqual(same[0].sourceIds, ["a", "b"]);
});

test("incompatible advanced configuration is explained and not discarded", () => {
  const batch = emptyBatch();
  const draft = createRevision(null, null);
  draft.layers = [{ id: "layer", role: "frame", boundaryId: draft.boundaries[0].id, enabled: true }];
  batch.revisions = [draft];
  batch.activeRevisionId = draft.id;
  const reason = incompatibleAutomatic(batch);
  assert.match(reason ?? "", /will not discard/);
  assert.equal(batch.revisions[0].layers.length, 1);
});

test("a stale automatic result is not applied after reset", () => {
  assert.equal(shouldApplyAutomaticResult({ generation: 2, serial: 4 }, { generation: 2, serial: 4 }), true);
  assert.equal(shouldApplyAutomaticResult({ generation: 2, serial: 4 }, { generation: 3, serial: 4 }), false);
  assert.equal(shouldApplyAutomaticResult({ generation: 2, serial: 4 }, { generation: 2, serial: 5 }), false);
});

test("opening Advanced keeps the imported originals", () => {
  const batch = emptyBatch();
  batch.sources.push({ id: "kept", filename: "kept.png", sha256: "ee".repeat(32), byteLength: 4, width: 8, height: 8, exifOrientation: 1, orientationMapping: "identity", viewTurns: 0, orientationPipeline: "test", importOrder: 1 });
  useScriptorium.setState({ mode: "automatic", batch, auto: useScriptorium.getState().auto, restored: true });
  useScriptorium.getState().openAdvanced("kept");
  const next = useScriptorium.getState();
  assert.equal(next.mode, "advanced");
  assert.equal(next.batch.sources[0].filename, "kept.png");
  assert.equal(next.batch.sources[0].sha256, "ee".repeat(32));
});

test("one clear photograph is prepared without resampling or a known ratio", { timeout: 180000 }, async () => {
  resetTelemetry();
  const raster = card(280, 380, 40, 36, 180, 270);
  const { batch, rasters } = collection([{ name: "one.png", raster }]);
  const result = await prepareAutomatically({ batch, rasters, vision: { enabled: false } });
  assert.equal(result.metrics.visionUsed, false);
  assert.equal(result.metrics.interventions, 0);
  assert.ok(result.metrics.passesCompleted >= 1 && result.metrics.passesCompleted <= 5);
  assert.equal(result.batch.exports.length, 0);
  assert.equal(telemetry.finalResamples, 0);
  assert.equal(result.metrics.phase, "ready", result.metrics.termination ?? "");
  assert.ok(result.metrics.passesCompleted < 5, `ran ${result.metrics.passesCompleted} passes`);
  assert.ok(result.metrics.resolved === 1);
  assert.equal(result.batch.frozen?.decision, "strict");
  assert.equal(result.metrics.researched, 0);
  assert.ok(result.metrics.carried >= 1);
  assert.equal(result.batch.frozen?.sources.length, 1);
  assert.equal(result.batch.frozen?.sources[0].uncertain, false);
  assert.equal(result.batch.frozen?.sources[0].aspectProvenance, "estimated");
  assert.equal((result.batch.frozen?.sources[0].layers ?? []).length, 0);
  const revision = latestProfileRevisions(result.batch)[0];
  assert.equal(revision.aspect.mode, "estimated");
  assert.doesNotMatch(revision.aspect.note, /^Known ratio/);
  assert.match(revision.aspect.note, /not a known physical measurement/i);
});

test("similar photographs stay in one population and do not share absolute corners", { timeout: 180000 }, async () => {
  resetTelemetry();
  const { batch, rasters } = collection([
    { name: "left.png", raster: card(300, 400, 30, 40, 160, 240) },
    { name: "right.png", raster: card(300, 400, 90, 70, 160, 240) },
  ]);
  const result = await prepareAutomatically({ batch, rasters, vision: { enabled: false } });
  assert.equal(result.metrics.populations, 1, result.metrics.termination ?? "");
  assert.equal(result.metrics.phase, "ready", result.metrics.termination ?? "");
  assert.equal(result.metrics.researched, 0);
  const ids = result.batch.sources.map((source) => source.id);
  const a = latestCandidate(result.batch, ids[0])?.corners;
  const b = latestCandidate(result.batch, ids[1])?.corners;
  assert.ok(a && b);
  const moved = a!.some((point, index) => Math.hypot(point.x - b![index].x, point.y - b![index].y) > 20);
  assert.equal(moved, true);
  assert.equal(telemetry.finalResamples, 0);
  assert.equal(result.batch.exports.length, 0);
});

test("a blank first photograph is not the calibration reference and receives no invented outline", { timeout: 180000 }, async () => {
  const { batch, rasters } = collection([
    { name: "blank-first.png", raster: flat(240, 320) },
    { name: "card-second.png", raster: card(280, 380, 40, 36, 180, 270) },
  ]);
  const result = await prepareAutomatically({ batch, rasters, vision: { enabled: false } });
  assert.equal(result.metrics.representativeId, result.batch.sources[1].id);
  assert.match(result.metrics.representativeReason, /blank-first\.png scored lower/);
  const blank = latestCandidate(result.batch, result.batch.sources[0].id);
  assert.equal(blank?.corners ?? null, null);
  const cardCorners = latestCandidate(result.batch, result.batch.sources[1].id)?.corners;
  assert.ok(cardCorners, "the usable photograph was still measured");
  assert.notEqual(result.metrics.phase, "ready");
  assert.match(result.metrics.termination ?? "", /blank-first\.png|need attention|No quadrilateral/i);
  assert.equal(result.batch.frozen, null);
  assert.equal(result.batch.exports.length, 0);
});

test("different object proportions do not inherit one ratio", { timeout: 180000 }, async () => {
  const { batch, rasters } = collection([
    { name: "tall.png", raster: card(280, 380, 40, 30, 150, 250) },
    { name: "square.png", raster: card(320, 320, 40, 40, 200, 200) },
  ]);
  const result = await prepareAutomatically({ batch, rasters, vision: { enabled: false } });
  assert.equal(result.metrics.populations, 2, result.metrics.termination ?? "");
  const revisions = latestProfileRevisions(result.batch);
  assert.equal(revisions.length, 2);
  const ratios = revisions.map((revision) => revision.aspect.widthOverHeight ?? 0).sort((a, b) => a - b);
  assert.ok(ratios[0] > 0 && ratios[1] > 0);
  assert.ok(Math.abs(ratios[0] - ratios[1]) / Math.max(ratios[1], 1e-6) > 0.08);
  assert.ok(revisions.every((revision) => revision.aspect.mode === "estimated"));
});

test("cancellation leaves the partial ledger and creates no archive", async () => {
  resetTelemetry();
  const controller = new AbortController();
  controller.abort();
  const { batch, rasters } = collection([{ name: "one.png", raster: card(120, 160, 10, 10, 80, 120) }]);
  const result = await prepareAutomatically({ batch, rasters, signal: controller.signal, vision: { enabled: false } });
  assert.equal(result.metrics.phase, "cancelled");
  assert.match(result.metrics.termination ?? "", /No archive/);
  assert.equal(result.batch.frozen, null);
  assert.equal(result.batch.exports.length, 0);
  assert.equal(telemetry.finalResamples, 0);
  assert.equal(result.batch.sources.length, 1);
});

test("a thrown generation guard does not freeze a newer workspace", async () => {
  const { batch, rasters } = collection([{ name: "one.png", raster: card(80, 100, 8, 8, 40, 60) }]);
  const result = await prepareAutomatically({
    batch,
    rasters,
    vision: { enabled: false },
    assertCurrent: () => {
      const error = new Error("Stale automatic preparation.");
      error.name = "AbortError";
      throw error;
    },
  });
  assert.equal(result.metrics.phase, "cancelled");
  assert.equal(result.batch.frozen, null);
  assert.equal(tryFreeze(result.batch, "strict").ok, false);
});

test("automatic preparation does not change acceptance thresholds", { timeout: 180000 }, async () => {
  const { batch, rasters } = collection([{ name: "one.png", raster: card(280, 380, 40, 36, 180, 270) }]);
  const draft = createRevision(batch.sources[0].id, null);
  const acceptance = { ...draft.acceptance, minCoverage: draft.acceptance.minCoverage, evidenceThreshold: draft.acceptance.evidenceThreshold };
  draft.acceptance = acceptance;
  batch.revisions = [draft];
  batch.activeRevisionId = draft.id;
  const before = JSON.stringify(acceptance);
  const result = await prepareAutomatically({ batch, rasters, vision: { enabled: false } });
  for (const revision of latestProfileRevisions(result.batch)) {
    assert.equal(revision.acceptance.minCoverage, acceptance.minCoverage);
    assert.equal(revision.acceptance.evidenceThreshold, acceptance.evidenceThreshold);
    assert.equal(JSON.stringify(revision.acceptance), before);
  }
  assert.equal(primaryBoundary(latestProfileRevisions(result.batch)[0]).locks.anchors, false);
});

test("explicit omission records only the named photograph", async () => {
  const batch = emptyBatch();
  const make = (id: string, filename: string, order: number) => ({
    id,
    filename,
    sha256: id.padEnd(64, "a").slice(0, 64),
    byteLength: 4,
    width: 8,
    height: 8,
    exifOrientation: 1 as const,
    orientationMapping: "identity",
    viewTurns: 0 as const,
    orientationPipeline: "test",
    importOrder: order,
  });
  batch.sources.push(make("keep", "keep.png", 1), make("drop", "drop.png", 2));
  useScriptorium.setState({ mode: "automatic", batch, restored: true, busy: null });
  await useScriptorium.getState().confirmOmit(["drop"]);
  const next = useScriptorium.getState();
  assert.ok(next.batch.exclusions.includes("drop"));
  assert.equal(next.batch.exclusions.includes("keep"), false);
  assert.ok(next.auto.omitted.includes("drop"));
  assert.equal(next.batch.sources.length, 2);
  assert.equal(next.batch.exports.length, 0);
});

test("an inset with no measured edge is not invented", () => {
  const raster = flat(80, 110);
  const outer: Quad = [
    { x: 10, y: 12 },
    { x: 68, y: 12 },
    { x: 68, y: 96 },
    { x: 10, y: 96 },
  ];
  const recovered = recoverRelationQuad({
    raster,
    outer,
    current: null,
    margins: { top: 0.12, right: 0.12, bottom: 0.12, left: 0.12 },
    sensitivity: 28,
  });
  assert.equal(recovered, null);
});

test("a measured inset closer to the reference is kept", () => {
  const width = 160;
  const height = 220;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x0: number, y0: number, x1: number, y1: number, color: number[]) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const o = (y * width + x) * 4;
        data[o] = color[0];
        data[o + 1] = color[1];
        data[o + 2] = color[2];
        data[o + 3] = 255;
      }
    }
  };
  paint(0, 0, width, height, [16, 18, 20]);
  paint(20, 24, 130, 184, [250, 248, 242]);
  paint(40, 48, 110, 160, [210, 206, 198]);
  const raster = { width, height, data };
  const outer: Quad = [
    { x: 20, y: 24 },
    { x: 130, y: 24 },
    { x: 130, y: 184 },
    { x: 20, y: 184 },
  ];
  const inner: Quad = [
    { x: 40, y: 48 },
    { x: 110, y: 48 },
    { x: 110, y: 160 },
    { x: 40, y: 160 },
  ];
  const margins = marginFractions(outer, inner);
  assert.ok(margins);
  const drifted: Quad = [
    { x: 28, y: 34 },
    { x: 122, y: 34 },
    { x: 122, y: 174 },
    { x: 28, y: 174 },
  ];
  const recovered = recoverRelationQuad({ raster, outer, current: drifted, margins: margins!, sensitivity: 28, reach: 10 });
  assert.ok(recovered, "the inset ridge was measured");
  const before = marginFractions(outer, drifted);
  const after = recovered ? marginFractions(outer, recovered) : null;
  assert.ok(before && after);
  const gap = (item: NonNullable<typeof before>) =>
    Math.max(
      Math.abs(item.top - margins!.top),
      Math.abs(item.right - margins!.right),
      Math.abs(item.bottom - margins!.bottom),
      Math.abs(item.left - margins!.left),
    );
  assert.ok(gap(after!) < gap(before!));
});

test("an empty collection is not released", () => {
  assert.equal(automaticReleaseDecision(emptyBatch()), "hold");
  assert.deepEqual(releaseBlockers(emptyBatch()), []);
});

test("a strong outline with a review hold can be best effort, and a weak outline cannot", { timeout: 180000 }, async () => {
  resetTelemetry();
  const raster = card(280, 380, 40, 36, 180, 270);
  const { batch, rasters } = collection([
    { name: "clear.png", raster },
    { name: "weak.png", raster: card(280, 380, 48, 42, 180, 270) },
  ]);
  const prepared = await prepareAutomatically({ batch, rasters, vision: { enabled: false } });
  assert.equal(prepared.batch.frozen?.decision, "strict", prepared.metrics.termination ?? "");
  assert.equal(prepared.batch.frozen?.sources.length, 2);
  assert.equal(telemetry.finalResamples, 0);
  const held = structuredClone(prepared.batch);
  held.frozen = null;
  held.exports = [];
  const clear = held.sources[0];
  const weak = held.sources[1];
  const clearCandidate = held.candidates.find((item) => item.sourceId === clear.id && item.gates.some((gate) => gate.id === "evidence"));
  assert.ok(clearCandidate);
  const evidenceGate = clearCandidate.gates.find((gate) => gate.id === "evidence");
  assert.ok(evidenceGate);
  evidenceGate.pass = false;
  evidenceGate.detail = "Evidence aggregate held for this test.";
  clearCandidate.resolved = false;
  assert.equal(releaseBlockers(held).length, 0);
  assert.equal(automaticReleaseDecision(held), "best-effort");
  for (const row of held.evidence) {
    if (row.sourceId === weak.id) row.support.bottom = 0.2;
  }
  for (const item of held.candidates) {
    if (item.sourceId !== weak.id) continue;
    const edge = item.gates.find((gate) => gate.id === "edge-support");
    if (edge) {
      edge.pass = false;
      edge.detail = "Weak required edges: bottom.";
    }
    item.resolved = false;
  }
  assert.deepEqual(releaseBlockers(held).map((item) => item.filename), ["weak.png"]);
  assert.equal(automaticReleaseDecision(held), "hold");
  assert.deepEqual(sourcesToReanalyze(held), [weak.id]);
  const kept = await finishKeepingEveryPhotograph({ batch: structuredClone(held), rasters });
  assert.equal(kept.decision, "best-effort", kept.reason);
  assert.equal(kept.batch.frozen?.sources.length, 2);
  assert.equal(kept.batch.exclusions.length, 0);
  assert.equal(kept.batch.exports.length, 0);
  assert.equal(telemetry.finalResamples, 0);
  const stopped = await finishMeasuredCollection({ batch: held, rasters });
  assert.equal(stopped.decision, "hold");
  assert.equal(stopped.batch.frozen, null);
  assert.match(stopped.reason, /weak\.png/);
  assert.equal(stopped.batch.exports.length, 0);
  const aside = structuredClone(stopped.batch);
  aside.exclusions = [weak.id];
  aside.frozen = null;
  assert.equal(automaticReleaseDecision(aside), "best-effort");
  const finished = await finishMeasuredCollection({ batch: aside, rasters });
  assert.equal(finished.decision, "best-effort", finished.reason);
  assert.equal(finished.batch.frozen?.decision, "best-effort");
  assert.equal(finished.batch.frozen?.sources.length, 1);
  assert.equal(finished.batch.exports.length, 0);
  assert.equal(telemetry.finalResamples, 0);
  const policy = normalizeOutputPolicy({ ...defaultOutputPolicy(), fidelity: "optimized", strength: 40 });
  const rebuilt = tryFreeze(finished.batch, automaticReleaseDecision(finished.batch), { outputPolicy: policy });
  assert.equal(rebuilt.ok, true, rebuilt.ok ? "" : rebuilt.reason);
  if (rebuilt.ok) assert.equal(rebuilt.batch.frozen?.decision, "best-effort");
});

test("a deck prior is the median of supported proportions and does not replace a known ratio", () => {
  const prior = deckPrior([
    { sourceId: "a", ratio: 0.6, support: 0.9 },
    { sourceId: "b", ratio: 0.7, support: 0.8 },
    { sourceId: "c", ratio: 2, support: 0.2 },
    { sourceId: "d", ratio: null, support: 0.99 },
  ]);
  assert.equal(prior.supportCount, 2);
  assert.ok(Math.abs((prior.widthOverHeight ?? 0) - 0.65) < 1e-9);
  assert.match(prior.note, /not a known physical measurement/i);
  const revision = createRevision("a", null);
  revision.aspect = { mode: "known", widthOverHeight: 0.5, longEdgePx: 0, note: "Known ratio 1∶2." };
  const kept = applyDeckPrior(revision, prior);
  assert.equal(kept.aspect.mode, "known");
  assert.equal(kept.aspect.widthOverHeight, 0.5);
  const estimated = applyDeckPrior(createRevision("a", null), prior);
  assert.equal(estimated.aspect.mode, "estimated");
  assert.equal(estimated.aspect.widthOverHeight, prior.widthOverHeight);
  assert.equal(applyDeckPrior(createRevision("a", null), deckPrior([{ sourceId: "z", ratio: 1, support: 0.1 }])).aspect.mode, "unset");
});

test("a deck card proportion ignores squares and strips", () => {
  assert.equal(isCardFaceRatio(0.67), true);
  assert.equal(isCardFaceRatio(1 / 0.67), true);
  assert.equal(isCardFaceRatio(1), false);
  assert.equal(isCardFaceRatio(5), false);
  assert.equal(sameCardProportion(0.7, 0.66), true);
  assert.equal(sameCardProportion(1.5, 0.67), false);
  const prior = deckCardRatio([
    { sourceId: "card", ratio: 0.66, support: 0.95 },
    { sourceId: "square", ratio: 1, support: 0.99 },
    { sourceId: "strip", ratio: 5.2, support: 0.4 },
  ]);
  assert.equal(prior.supportCount, 1);
  assert.ok(Math.abs((prior.widthOverHeight ?? 0) - 0.66) < 1e-9);
  const split = deckCardRatio([
    { sourceId: "a", ratio: 0.58, support: 0.96 },
    { sourceId: "b", ratio: 0.8, support: 0.91 },
  ]);
  assert.ok(Math.abs((split.widthOverHeight ?? 0) - 0.58) < 1e-9);
});

test("diagnostic best effort writes every photograph and records issues", { timeout: 180000 }, async () => {
  resetTelemetry();
  const { batch, rasters } = collection([
    { name: "card.png", raster: card(280, 380, 40, 36, 180, 270) },
    { name: "square.png", raster: card(320, 320, 40, 40, 200, 200) },
  ]);
  const result = await prepareAutomatically({ batch, rasters, vision: { enabled: false }, bestEffort: true });
  assert.equal(result.metrics.phase, "ready", result.metrics.termination ?? "");
  assert.equal(result.batch.frozen?.sources.length, 2);
  assert.equal(result.batch.exclusions.length, 0);
  assert.match(result.metrics.termination ?? "", /every included photograph/i);
  assert.equal(telemetry.finalResamples, 0);
  const ratios = latestProfileRevisions(result.batch).map((revision) => revision.aspect.widthOverHeight ?? 0);
  assert.ok(ratios.length >= 1);
  assert.ok(ratios.every((ratio) => Math.abs(ratio - ratios[0]) < 1e-6));
  assert.ok(isCardFaceRatio(ratios[0]));
});

test("three card corners triangulate the fourth", () => {
  const quad = [
    { x: 40, y: 36 },
    { x: 220, y: 40 },
    { x: 214, y: 306 },
    { x: 36, y: 300 },
  ] as Quad;
  const completed = completeMissingCorner(quad, 2);
  assert.ok(completed);
  assert.ok(Math.hypot(completed!.parallelogram.x - 214, completed!.parallelogram.y - 306) < 8);
  assert.ok(completed!.triangulated);
  assert.ok(Math.hypot(completed!.triangulated!.x - 214, completed!.triangulated!.y - 306) < 20);
});
