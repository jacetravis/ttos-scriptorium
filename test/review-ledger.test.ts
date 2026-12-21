import assert from "node:assert/strict";
import test from "node:test";
import { emptyAuto } from "../src/lib/scriptorium/auto-prepare.ts";
import { normalizeOutputPolicy } from "../src/lib/scriptorium/output-policy.ts";
import { createRevision, emptyBatch, primaryBoundary } from "../src/lib/scriptorium/plan.ts";
import { reviewPackActive } from "../src/lib/scriptorium/batch-export.ts";
import { buildReviewPack, reviewBlockers, reviewRecordsFromBatch, type ReviewOutput, type ReviewSourceRecord } from "../src/lib/scriptorium/review-ledger.ts";
import { defaultAcceptance, type Candidate, type Evidence, type FrozenPlan, type FrozenSource, type Quad, type SourceRecord } from "../src/lib/scriptorium/types.ts";
import { ZipStream } from "../src/lib/scriptorium/zip-stream.ts";

const LARGE = "src_large";
const SMALL = "src_small";

function quad(x: number): Quad {
  return [
    { x, y: 10 },
    { x: x + 200, y: 14 },
    { x: x + 196, y: 320 },
    { x: x + 4, y: 316 },
  ];
}

function source(id: string, filename: string, width: number, height: number): SourceRecord {
  return {
    id,
    filename,
    sha256: id.padEnd(64, "a"),
    byteLength: 32,
    width,
    height,
    exifOrientation: 1,
    orientationMapping: "exif-1",
    viewTurns: 0,
    orientationPipeline: "none",
    importOrder: id === LARGE ? 1 : 2,
  };
}

function score(edge: number): Evidence["score"] {
  return {
    version: "scriptorium-evidence-1",
    components: { edgeSupport: edge, sampleSeparation: null, residual: 0.8, coverage: 1, consistency: null },
    aggregate: edge,
    note: "Measured components. Not a probability.",
  };
}

function evidence(sourceId: string, revisionId: string, boundaryId: string, corners: Quad, edge: number): Evidence {
  const weak = edge < 0.34;
  return {
    id: `ev_${sourceId}`,
    sourceId,
    boundaryId,
    pass: 1,
    profileRevisionId: revisionId,
    corners,
    lines: null,
    edgeProvenance: { top: "direct", right: "direct", bottom: "direct", left: "direct" },
    support: { top: edge, right: edge, bottom: weak ? 0.2 : edge, left: edge },
    residualPx: { top: 1, right: 1.2, bottom: weak ? 9 : 1.4, left: 1.1 },
    edgeReasons: { top: "continuous", right: "continuous", bottom: weak ? "broken" : "continuous", left: "continuous" },
    sampleSeparation: null,
    overlayPoints: [],
    contour: null,
    cornerRadiusPx: null,
    foregroundFraction: 0.4,
    alternateQuads: [quad(40)],
    confident: !weak,
    warnings: [],
    score: score(edge),
  };
}

function candidate(sourceId: string, revisionId: string, boundaryId: string, corners: Quad, edge: number): Candidate {
  const supportPass = edge >= 0.34;
  return {
    id: `cand_${sourceId}`,
    sourceId,
    boundaryId,
    profileRevisionId: revisionId,
    pass: 1,
    corners,
    userAdjusted: false,
    homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    inverseHomography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    aspectProvenance: "estimated",
    referenceSize: null,
    canvas: { width: 100, height: 160, x0: 0, y0: 0 },
    coverage: 1,
    contour: null,
    cornerRadiusPx: null,
    score: score(edge),
    gates: [
      { id: "geometry-valid", level: "mandatory", pass: true, detail: "finite quad" },
      { id: "mapping-valid", level: "mandatory", pass: true, detail: "corners round-trip" },
      { id: "aspect-set", level: "mandatory", pass: true, detail: "estimated from the quad" },
      { id: "coverage", level: "review", pass: true, detail: "full" },
      { id: "evidence", level: "review", pass: supportPass, detail: supportPass ? "aggregate held" : "aggregate below 0.45" },
      { id: "edge-support", level: "review", pass: supportPass, detail: supportPass ? "each edge held" : "bottom support 0.20 residual 9" },
    ],
    resolved: supportPass,
    warnings: [],
  };
}

function frozen(id: string, width: number, height: number, corners: Quad): FrozenSource {
  return {
    sourceId: id,
    sha256: id.padEnd(64, "a"),
    candidateId: `cand_${id}`,
    corners,
    homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    inverseHomography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    canvas: { width: 400, height: 640, x0: 0, y0: 0 },
    contourPolicy: "rectangular",
    contour: null,
    warnings: [],
    uncertain: id === SMALL,
    aspectProvenance: "estimated",
    outputPlacement: { x: 0, y: 0, width: 400, height: 640 },
    outputScale: id === SMALL ? 1 : 0.5,
    nativeExtent: { width, height },
  };
}

function output(id: string, face: number, meanAbs: number): ReviewOutput {
  return {
    sourceId: id,
    path: `images/card-${String(face).padStart(3, "0")}.jpg`,
    sha256: `out-${id}`,
    format: "jpeg",
    width: 400,
    height: 640,
    bytes: 1000 + face,
    meanAbs,
    note: "encoded",
    census: null,
    encoderSetting: 80,
    chroma: "4:4:4",
    role: "card-face",
    faceNumber: face,
  };
}

function session() {
  const revision = createRevision(LARGE, null);
  revision.aspect = {
    mode: "estimated",
    widthOverHeight: 800 / 1200,
    longEdgePx: 0,
    note: "Estimated by treating the boundary as a rectangle. Not a known physical measurement.",
  };
  const boundaryId = primaryBoundary(revision).id;
  const largeCorners = quad(20);
  const smallCorners = quad(30);
  const batch = emptyBatch();
  batch.revisions = [revision];
  batch.activeRevisionId = revision.id;
  batch.sources = [source(LARGE, "large-card.jpg", 2000, 3000), source(SMALL, "small-card.jpg", 900, 1400)];
  batch.evidence = [
    evidence(LARGE, revision.id, boundaryId, largeCorners, 0.95),
    evidence(SMALL, revision.id, boundaryId, smallCorners, 0.2),
  ];
  batch.candidates = [
    candidate(LARGE, revision.id, boundaryId, largeCorners, 0.95),
    candidate(SMALL, revision.id, boundaryId, smallCorners, 0.2),
  ];
  const policy = normalizeOutputPolicy({
    fidelity: "threshold",
    thresholdProfile: "standard",
    dimensions: "grouped",
    package: "reliquary",
    includeOriginals: true,
    filename: "My-Deck.zip",
  });
  const plan: FrozenPlan = {
    id: "plan_review",
    decision: "best-effort",
    createdAt: "2026-12-11T00:00:00.000Z",
    profileRevisionId: revision.id,
    detectionFingerprint: "fp",
    sources: [frozen(LARGE, 800, 1200, largeCorners), frozen(SMALL, 400, 640, smallCorners)],
    waivedGates: [`${SMALL}: edge-support bottom support 0.20 residual 9`],
    outputPolicy: policy,
  };
  const metrics = { ...emptyAuto("ready"), discoverMs: 12, recoverMs: 4, carried: 1, researched: 1, passesCompleted: 2, initialStrict: 1, recovered: 0 };
  const records = reviewRecordsFromBatch(batch);
  return { plan, records, metrics, batch, largeCorners, smallCorners };
}

async function zipOf(entries: Array<{ path: string; bytes: Uint8Array }>): Promise<Map<string, Uint8Array>> {
  const parts: Uint8Array[] = [];
  const zip = new ZipStream({
    write: async (chunk) => { parts.push(chunk); },
    close: async () => {},
    abort: async () => {},
  });
  for (const entry of entries) await zip.add(entry.path, entry.bytes);
  await zip.finish();
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  const files = new Map<string, Uint8Array>();
  offset = 0;
  while (offset + 30 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    if (view.getUint32(0, true) !== 0x04034b50) break;
    const nameLen = view.getUint16(26, true);
    const extra = view.getUint16(28, true);
    const size = view.getUint32(18, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
    const start = offset + 30 + nameLen + extra;
    files.set(name, bytes.slice(start, start + size));
    offset = start + size;
  }
  return files;
}

test("a review export is on for every image package; originals are never written", () => {
  assert.equal(reviewPackActive(true, false), true);
  assert.equal(reviewPackActive(false, true), false);
  assert.equal(reviewPackActive(true, true), true);
  const { plan, records } = session();
  assert.deepEqual(buildReviewPack({ include: false, plan, records, metrics: null, blockers: [], outputs: [], originals: [], stopReport: null }), []);
});

test("two photographs: the ledger joins originals to outputs and names the size-setting member", async () => {
  const { plan, records, metrics, batch, largeCorners } = session();
  const found = records.find((record) => record.source.id === LARGE);
  assert.ok(found?.evidence);
  assert.equal(found?.evidence?.support.bottom, 0.95);
  assert.equal(reviewBlockers(batch).some((item) => item.sourceId === SMALL), true);

  const deck = [
    { path: "cards.csv", bytes: new TextEncoder().encode("cards") },
    { path: "deck.json", bytes: new TextEncoder().encode("{}") },
    { path: "images/card-001.jpg", bytes: new Uint8Array([5]) },
    { path: "images/card-002.jpg", bytes: new Uint8Array([6]) },
    { path: "threshold-edition.json", bytes: new TextEncoder().encode("{}") },
  ];
  const originals = [
    { sourceId: LARGE, path: "originals/large-card.jpg", sha256: LARGE.padEnd(64, "a") },
    { sourceId: SMALL, path: "originals/small-card.jpg", sha256: SMALL.padEnd(64, "a") },
  ];
  const outputs = [output(LARGE, 1, 1.9), output(SMALL, 2, 0.22)];
  const on = buildReviewPack({
    include: true,
    plan,
    records,
    metrics,
    blockers: reviewBlockers(batch),
    outputs,
    originals,
    stopReport: "stop-resolved",
  });
  assert.ok(on.some((file) => file.path === "review/index.json"));
  assert.ok(on.some((file) => file.path === "review/collection.json"));
  assert.ok(on.some((file) => file.path === `review/photographs/${LARGE}.json`));
  const packed = await zipOf([
    ...deck,
    ...on,
  ]);
  const names = [...packed.keys()];
  assert.equal(names.includes("originals/large-card.jpg"), false);
  assert.equal(names.includes("originals/small-card.jpg"), false);
  assert.ok(names.includes("review/index.json"));
  assert.ok(names.includes(`review/photographs/${SMALL}.json`));

  const index = JSON.parse(new TextDecoder().decode(packed.get("review/index.json")!)) as {
    photographs: Array<{ sourceId: string; faceNumber: number; original: { path: string }; output: { path: string; meanAbs: number }; record: string }>;
    meanAbsMeaning: string;
  };
  const largeRow = index.photographs.find((row) => row.sourceId === LARGE);
  const smallRow = index.photographs.find((row) => row.sourceId === SMALL);
  assert.equal(largeRow?.original.path, "originals/large-card.jpg");
  assert.equal(largeRow?.output.path, "images/card-001.jpg");
  assert.equal(largeRow?.record, `review/photographs/${LARGE}.json`);
  assert.equal(smallRow?.faceNumber, 2);
  assert.equal(smallRow?.output.path, "images/card-002.jpg");
  assert.match(index.meanAbsMeaning, /not a card-quality score/i);

  const collection = JSON.parse(new TextDecoder().decode(packed.get("review/collection.json")!)) as {
    schema: string;
    decision: string;
    waivedGates: string[];
    acceptance: { minEdgeSupport: number; maxResidualPx: number; evidenceThreshold: number; minCoverage: number };
    exportGroups: Array<{ rule: string; sizeSettingMembers: string[]; widthSetBy: string[]; heightSetBy: string[] }>;
    metrics: { discoverMs: number; carried: number; researched: number };
  };
  assert.equal(collection.schema, "scriptorium-review/1");
  assert.equal(collection.decision, "best-effort");
  assert.ok(collection.waivedGates.some((gate) => gate.includes(SMALL)));
  const published = defaultAcceptance();
  assert.equal(collection.acceptance.minEdgeSupport, published.minEdgeSupport);
  assert.equal(collection.acceptance.maxResidualPx, published.maxResidualPx);
  assert.equal(collection.acceptance.evidenceThreshold, published.evidenceThreshold);
  assert.equal(collection.acceptance.minCoverage, published.minCoverage);
  assert.equal(collection.exportGroups.length, 1);
  assert.equal(collection.exportGroups[0].rule, "fit-to-median");
  assert.ok(collection.exportGroups[0].sizeSettingMembers.includes(LARGE));
  assert.ok(collection.exportGroups[0].sizeSettingMembers.includes(SMALL));
  assert.equal(collection.metrics.discoverMs, 12);
  assert.equal(collection.metrics.carried, 1);
  assert.equal(collection.metrics.researched, 1);

  const photo = JSON.parse(new TextDecoder().decode(packed.get(`review/photographs/${LARGE}.json`)!)) as {
    quad: { chosen: Quad; alternateQuads: Quad[] };
    edges: { support: { bottom: number } };
    exportGroup: { sizeSettingMembers: string[] };
    recovery: { carriedThisPhotograph: null };
  };
  assert.deepEqual(photo.quad.chosen, largeCorners);
  assert.equal(photo.quad.alternateQuads.length, 1);
  assert.equal(photo.edges.support.bottom, 0.95);
  assert.ok(photo.exportGroup.sizeSettingMembers.includes(LARGE));
  assert.equal(photo.recovery.carriedThisPhotograph, null);

  const off = await zipOf(deck);
  const offNames = [...off.keys()];
  assert.equal(offNames.some((name) => name.startsWith("originals/") || name.startsWith("review/")), false);
  assert.deepEqual(offNames.filter((name) => name.startsWith("images/")).sort(), ["images/card-001.jpg", "images/card-002.jpg"]);
});

test("records keep the evidence that was measured", () => {
  const { records } = session();
  const small = records.find((record: ReviewSourceRecord) => record.source.id === SMALL);
  assert.equal(small?.evidence?.support.bottom, 0.2);
  assert.equal(small?.candidate?.gates.find((gate) => gate.id === "edge-support")?.pass, false);
  assert.equal(small?.cornersLocked, false);
});
