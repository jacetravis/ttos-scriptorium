import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { decodeStraightPng, encodeStraightPng } from "../src/lib/scriptorium/png-straight.ts";
import { detectOuterBoundary, detectReporting, judgeSnap, measureEdges, snapQuadToRidges } from "../src/lib/scriptorium/detect.ts";
import { detectInWorker } from "../src/lib/scriptorium/detect-worker-client.ts";
import { parseBoundaryCount, selectBoundarySet } from "../src/lib/scriptorium/boundaries.ts";
import { augmentDetection, cohortScales, collectiveBaseline, marginFractions, measuredCohortRows, predictInset, relateQuads } from "../src/lib/scriptorium/cooperate.ts";
import { visionRequestPlan } from "../src/lib/scriptorium/vision-plan.ts";
import { applyUnlocked, autoCalibrateReference, sampleAcrossEdges } from "../src/lib/scriptorium/calibrate.ts";
import { findingModel, loupeGeometry, readMeter, stepLoupe } from "../src/lib/scriptorium/present.ts";
import { deliveredOriginalKeys, workspaceStorageKeys } from "../src/lib/scriptorium/session.ts";
import { executeFrozenPlan } from "../src/lib/scriptorium/execute.ts";
import { evictRasters, retainedRasterBytes } from "../src/lib/scriptorium/cache.ts";
import { carveLayers, carveMask, complementaryCoverage, compositeOver, compositePartition, exactPartition, rgbaEqual, sourceLayerPolygons, tightCrop } from "../src/lib/scriptorium/layers.ts";
import {
  applyH,
  canonicalizeQuad,
  canonicalToView,
  estimateRectangleAspect,
  isSelfIntersecting,
  quadToRect,
  polygonArea,
  screenToSource,
  viewToCanonical,
} from "../src/lib/scriptorium/geometry.ts";
import {
  applyOrientation,
  decideOrientation,
  outputFilename,
  quadMeanError,
  restoredGeometryIsStale,
  sanitizeZipName,
  claimArchivePath,
  sha256Hex,
  sourceId,
  storedRasterSize,
  zipStore,
} from "../src/lib/scriptorium/io.ts";
import {
  activeRevision,
  analyzeBatch,
  anchorFor,
  anchorKey,
  blankAspect,
  blankBoundary,
  batchDisposition,
  buildCandidate,
  batchDetectionFingerprint,
  createRevision,
  detectionFingerprint,
  emptyBatch,
  exceptionGroups,
  evidenceForCandidate,
  geometryFingerprint,
  knownAspect,
  latestCandidate,
  lineageParent,
  materializeBoundaries,
  normalizeBatch,
  observationKind,
  photoStatus,
  primaryBoundary,
  regressionNotes,
  remeasureBatch,
  revisionForSource,
  tryFreeze,
} from "../src/lib/scriptorium/plan.ts";
import { ANALYSIS_ENTRYPOINTS, analyzeResamplerBoundary, codeDefinesFunction, identifierInCode } from "../src/lib/scriptorium/analysis-boundary.ts";
import { resetTelemetry, telemetry } from "../src/lib/scriptorium/resample.ts";
import type { Quad, Raster } from "../src/lib/scriptorium/types.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(repoRoot, "fixtures/scriptorium");
const truth = JSON.parse(readFileSync(`${root}/ground_truth.json`, "utf8")) as {
  fixtures: Array<{
    file: string;
    boundaries: Record<string, { projected_virtual_corners: number[][] }>;
  }>;
};

function load(file: string): { raster: Raster; bytes: Buffer } {
  const bytes = readFileSync(`${root}/${file}`);
  const png = PNG.sync.read(bytes);
  return { raster: { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) }, bytes };
}

function quadOf(file: string, boundary = "B1"): Quad {
  const fixture = truth.fixtures.find((item) => item.file === file);
  if (!fixture) throw new Error(file);
  return fixture.boundaries[boundary].projected_virtual_corners.map((p) => ({ x: p[0], y: p[1] })) as Quad;
}

function encode(raster: Raster): Uint8Array {
  const png = new PNG({ width: raster.width, height: raster.height });
  png.data.set(raster.data);
  return PNG.sync.write(png);
}

function checksum(raster: Raster): number {
  let s = 0;
  for (let i = 0; i < raster.data.length; i += 64) s = (s + raster.data[i] * (i + 1)) % 1000000007;
  return s;
}

function batchFor(file: string, raster: Raster, corners: Quad | null, aspect: ReturnType<typeof knownAspect> | typeof blankAspect extends never ? never : ReturnType<typeof knownAspect>) {
  const rev = createRevision(null, null);
  rev.aspect = aspect;
  const batch = emptyBatch();
  const id = sourceId("a".repeat(64), 1);
  batch.sources.push({
    id,
    filename: file,
    sha256: "a".repeat(64),
    byteLength: 10,
    width: raster.width,
    height: raster.height,
    exifOrientation: 1,
    orientationMapping: "exif-1",
    viewTurns: 0,
    orientationPipeline: "scriptorium-orient-2",
    importOrder: 1,
  });
  batch.revisions = [rev];
  batch.activeRevisionId = rev.id;
  batch.referenceSourceId = id;
  if (corners) batch.anchors[id] = { quad: corners, confirmed: true, userAdjusted: true };
  return { batch, id };
}

test("homography round-trips the clear ground-truth corners", () => {
  const quad = quadOf("01_clear.png");
  const mapped = quadToRect(quad, 480, 720);
  assert.ok(mapped);
  for (const [i, dst] of [
    { x: 0, y: 0 },
    { x: 480, y: 0 },
    { x: 480, y: 720 },
    { x: 0, y: 720 },
  ].entries()) {
    const forward = applyH(mapped.H, quad[i]);
    assert.ok(Math.hypot(forward.x - dst.x, forward.y - dst.y) < 0.05);
    const back = applyH(mapped.inverse, dst);
    assert.ok(Math.hypot(back.x - quad[i].x, back.y - quad[i].y) < 0.05);
  }
});

test("screen anchors invert pan and zoom exactly", () => {
  const view = { scale: 2.5, tx: 18, ty: -7 };
  const source = { x: 235.5, y: 140.25 };
  const screen = { x: source.x * view.scale + view.tx, y: source.y * view.scale + view.ty };
  const back = screenToSource(screen.x, screen.y, view);
  assert.ok(Math.abs(back.x - source.x) < 1e-9);
  assert.ok(Math.abs(back.y - source.y) < 1e-9);
});

test("EXIF orientation 6 rotates into canonical coordinates", () => {
  const data = new Uint8ClampedArray(2 * 1 * 4);
  data.set([200, 0, 0, 255, 0, 180, 0, 255]);
  const oriented = applyOrientation({ width: 2, height: 1, data }, 6);
  assert.equal(oriented.raster.width, 1);
  assert.equal(oriented.raster.height, 2);
  assert.equal(oriented.raster.data[0], 200);
  assert.equal(oriented.raster.data[5], 180);
  assert.match(oriented.mapping, /exif-6/);
});

test("self-intersecting quadrilateral is rejected", () => {
  const bow: Quad = [
    { x: 0, y: 0 },
    { x: 100, y: 100 },
    { x: 100, y: 0 },
    { x: 0, y: 100 },
  ];
  assert.equal(isSelfIntersecting(bow), true);
});

test("known ratio is labeled known and an estimate is not", () => {
  const known = knownAspect(480, 720);
  assert.equal(known.mode, "known");
  assert.ok(Math.abs((known.widthOverHeight ?? 0) - 480 / 720) < 1e-12);
  const quad: Quad = [
    { x: 100, y: 80 },
    { x: 400, y: 90 },
    { x: 380, y: 500 },
    { x: 120, y: 490 },
  ];
  const estimate = estimateRectangleAspect(quad, 960, 1100);
  assert.ok(estimate.widthOverHeight > 0);
  assert.match(estimate.note.toLowerCase(), /not a known physical/);
});

test("clear fixture automatic corners stay within 3px median", () => {
  const { raster } = load("01_clear.png");
  const found = detectOuterBoundary(raster, {
    sensitivity: 28,
    colorTolerance: 24,
    insideSamples: [],
    outsideSamples: [],
    orientationTurns: 0,
  });
  assert.ok(found.corners, found.warnings.join(" "));
  const error = quadMeanError(found.corners, quadOf("01_clear.png"));
  assert.ok(error.median <= 3, `median ${error.median} max ${error.max} ${error.errors.join(",")}`);
});

test("boundary measurement reports progress that moves forward and matches the sync result", async () => {
  const { raster } = load("01_clear.png");
  const params = { sensitivity: 28, colorTolerance: 24, insideSamples: [], outsideSamples: [], orientationTurns: 0 as const };
  const marks: number[] = [];
  const found = await detectReporting(raster, params, async (fraction) => {
    marks.push(fraction);
  });
  const sync = detectOuterBoundary(raster, params);
  assert.ok(marks.length >= 4);
  assert.equal(marks[0], 0);
  for (let index = 1; index < marks.length; index++) assert.ok(marks[index] >= marks[index - 1]);
  assert.ok((marks.at(-1) ?? 0) >= 0.62);
  assert.deepEqual(found.corners, sync.corners);
});

test("rounded fixture recovers virtual corners from straight edges", () => {
  const { raster } = load("02_rounded.png");
  const found = detectOuterBoundary(raster, {
    sensitivity: 28,
    colorTolerance: 24,
    insideSamples: [],
    outsideSamples: [],
    orientationTurns: 0,
  });
  assert.ok(found.corners, found.warnings.join(" "));
  const error = quadMeanError(found.corners, quadOf("02_rounded.png"));
  assert.ok(error.median <= 3, `median ${error.median} max ${error.max}`);
  assert.ok(found.contour && found.contour.length > 8);
});

test("sensitivity changes measured evidence on the low-contrast fixture", () => {
  const { raster } = load("03_low_contrast.png");
  const params = { colorTolerance: 24, insideSamples: [], outsideSamples: [], orientationTurns: 0 as const };
  const loose = detectOuterBoundary(raster, { ...params, sensitivity: 0 });
  const tight = detectOuterBoundary(raster, { ...params, sensitivity: 40 });
  assert.ok(loose.corners && tight.corners);
  const looseErr = quadMeanError(loose.corners, quadOf("03_low_contrast.png")).median;
  const tightErr = quadMeanError(tight.corners, quadOf("03_low_contrast.png")).median;
  assert.ok(Math.abs(looseErr - tightErr) > 20, `loose ${looseErr} tight ${tightErr}`);
  const again = detectOuterBoundary(raster, { ...params, sensitivity: 0 });
  assert.ok(quadMeanError(loose.corners, again.corners!).median < 0.05);
});

test("a bright rectangle on noisy stone is preferred to the color blob", () => {
  const w = 480;
  const h = 640;
  const data = new Uint8ClampedArray(w * h * 4);
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < w * h; i++) {
    const n = 42 + Math.floor(rnd() * 55);
    data[i * 4] = n;
    data[i * 4 + 1] = n + 3;
    data[i * 4 + 2] = n + 8;
    data[i * 4 + 3] = 255;
  }
  const x0 = 150;
  const y0 = 70;
  const x1 = 330;
  const y1 = 540;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const border = x < x0 + 7 || y < y0 + 7 || x > x1 - 7 || y > y1 - 7;
      const o = (y * w + x) * 4;
      if (border) {
        data[o] = 236;
        data[o + 1] = 228;
        data[o + 2] = 210;
      } else {
        data[o] = 28;
        data[o + 1] = 44;
        data[o + 2] = 62;
      }
    }
  }
  for (let y = y0 + 36; y < y1 - 36; y += 28) {
    for (let x = x0 + 18; x < x1 - 18; x++) {
      const o = (y * w + x) * 4;
      data[o] = 210;
      data[o + 1] = 186;
      data[o + 2] = 120;
    }
  }
  const found = detectOuterBoundary(
    { width: w, height: h, data },
    { sensitivity: 28, colorTolerance: 24, insideSamples: [], outsideSamples: [], orientationTurns: 0 },
  );
  assert.ok(found.corners, found.warnings.join(" "));
  const truth: Quad = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  const error = quadMeanError(found.corners, truth);
  assert.ok(error.median <= 4, `median ${error.median} max ${error.max}`);
});

test("analysis passes write no corrected pixels and do not resample", async () => {
  resetTelemetry();
  const { raster } = load("01_clear.png");
  const before = checksum(raster);
  const { batch, id } = batchFor("photo.png", raster, quadOf("01_clear.png"), knownAspect(480, 720));
  const rasters = new Map([[id, raster]]);
  const once = await analyzeBatch(batch, rasters, 1, false);
  assert.equal(once.passesRun, 1);
  assert.equal(telemetry.finalResamples, 0);
  assert.equal(telemetry.previewResamples, 0);
  assert.equal(checksum(raster), before);
  const thrice = await analyzeBatch(once.batch, rasters, 3, false);
  assert.equal(thrice.passesRun, 3);
  assert.equal(thrice.batch.passesCompleted, 3);
  assert.equal(telemetry.finalResamples, 0);
  const ten = await analyzeBatch(thrice.batch, rasters, 10, false);
  assert.equal(ten.passesRun, 10);
  assert.equal(telemetry.finalResamples, 0);
  assert.equal(checksum(raster), before);
  const early = await analyzeBatch(batch, rasters, 10, true);
  assert.ok(early.passesRun < 10);
  assert.match(early.stopReport ?? "", /0\.01/);
  assert.match(early.stopReport ?? "", /0\.5/);
  assert.equal(telemetry.finalResamples, 0);
});

test("validated records still produce no output until execution", async () => {
  resetTelemetry();
  const { raster } = load("01_clear.png");
  const { batch, id } = batchFor("01_clear.png", raster, quadOf("01_clear.png"), knownAspect(480, 720));
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const candidate = analyzed.candidates.find((item) => item.sourceId === id);
  assert.ok(candidate?.resolved, candidate?.gates.map((g) => `${g.id}:${g.pass}`).join(" "));
  assert.equal(analyzed.exports.length, 0);
  assert.equal(analyzed.frozen, null);
  assert.equal(telemetry.finalResamples, 0);
});

test("offsets do not move the reference corners", async () => {
  const { raster } = load("01_clear.png");
  const corners = quadOf("01_clear.png");
  const { batch, id } = batchFor("01_clear.png", raster, corners, knownAspect(480, 720));
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const before = analyzed.candidates.at(-1)!;
  const rev = activeRevision(analyzed)!;
  rev.boundaries[0].offsetGlobal = 20;
  const next = remeasureBatch(analyzed, new Map([[id, raster]]));
  const after = next.candidates.at(-1)!;
  assert.ok(before.canvas && after.canvas);
  assert.ok(after.canvas.width > before.canvas.width);
  assert.ok(after.canvas.height > before.canvas.height);
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.hypot(after.corners![i].x - corners[i].x, after.corners![i].y - corners[i].y) < 1e-6);
  }
});

test("strict release of the clear fixture resamples once and keeps source colors", async () => {
  resetTelemetry();
  const { raster, bytes } = load("01_clear.png");
  const hash = await sha256Hex(bytes);
  const before = checksum(raster);
  const aspect = knownAspect(480, 720);
  aspect.longEdgePx = 720;
  const { batch, id } = batchFor("photo.png", raster, quadOf("01_clear.png"), aspect);
  batch.sources[0].sha256 = hash;
  batch.sources[0].filename = "photo.png";
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const frozen = tryFreeze(analyzed, "strict");
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  assert.equal(telemetry.finalResamples, 0);
  const executed = await executeFrozenPlan(
    frozen.batch.frozen!,
    new Map([[id, { raster, filename: "photo.png", sha256: hash }]]),
    encode,
  );
  assert.equal(executed.finalResamples, 1);
  assert.equal(telemetry.finalResamples, 1);
  assert.equal(checksum(raster), before);
  assert.equal(await sha256Hex(bytes), hash);
  const out = executed.outputs[0];
  assert.equal(out.width, 480);
  assert.equal(out.height, 720);
  assert.equal(out.uncertain, false);
  assert.equal(out.filename, outputFilename("photo.png", id, "corrected-master"));
  const back = PNG.sync.read(Buffer.from(out.pngBytes));
  assert.equal(back.width, 480);
  assert.equal(back.height, 720);
  const sample = (x: number, y: number) => {
    const o = (y * out.width + x) * 4;
    return [out.raster.data[o], out.raster.data[o + 1], out.raster.data[o + 2], out.raster.data[o + 3]];
  };
  const near = (rgb: number[], expected: number[]) => expected.every((v, i) => Math.abs(v - rgb[i]) <= 28);
  assert.ok(near(sample(20, 360), [217, 210, 190, 255]), sample(20, 360).join(","));
  assert.ok(near(sample(50, 90), [34, 55, 65, 255]), sample(50, 90).join(","));
  assert.ok(near(sample(120, 180), [119, 156, 146, 255]), sample(120, 180).join(","));
  const retry = await executeFrozenPlan(
    frozen.batch.frozen!,
    new Map([[id, { raster, filename: "photo.png", sha256: hash }]]),
    encode,
  );
  assert.equal(retry.finalResamples, 1);
  assert.equal(telemetry.finalResamples, 2);
});

test("an estimated aspect does not make a strict release geometrically uncertain", async () => {
  resetTelemetry();
  const { raster } = load("01_clear.png");
  const estimated = { ...knownAspect(480, 720), mode: "estimated" as const, note: "Estimated from the outline. Not a known physical measurement." };
  const { batch, id } = batchFor("01_clear.png", raster, quadOf("01_clear.png"), estimated);
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const candidate = analyzed.candidates.find((item) => item.sourceId === id);
  assert.equal(candidate?.aspectProvenance, "estimated");
  assert.equal(candidate?.resolved, true, candidate?.gates.map((gate) => `${gate.id}:${gate.pass}`).join(" "));
  const frozen = tryFreeze(analyzed, "strict");
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  assert.equal(frozen.batch.frozen!.sources[0].uncertain, false);
  assert.equal(frozen.batch.frozen!.sources[0].aspectProvenance, "estimated");
  assert.equal(frozen.batch.frozen!.waivedGates.length, 0);
  assert.equal(frozen.batch.exports.length, 0);
  assert.equal(telemetry.finalResamples, 0);
  const claim = frozen.batch.frozen!.decision === "strict" && frozen.batch.frozen!.waivedGates.length === 0 && frozen.batch.frozen!.sources.every((source) => !source.uncertain);
  assert.equal(claim, true);
});

test("clipped geometry cannot be strict and does not invent missing pixels", async () => {
  resetTelemetry();
  const { raster } = load("05_clipped.png");
  const hash = "b".repeat(64);
  const { batch, id } = batchFor("05_clipped.png", raster, quadOf("05_clipped.png"), knownAspect(480, 720));
  batch.sources[0].sha256 = hash;
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const candidate = analyzed.candidates.at(-1)!;
  assert.ok((candidate.coverage ?? 1) < 0.995, `coverage ${candidate.coverage}`);
  const strict = tryFreeze(analyzed, "strict");
  assert.equal(strict.ok, false);
  const effort = tryFreeze(analyzed, "best-effort");
  assert.equal(effort.ok, true, effort.ok ? "" : effort.reason);
  if (!effort.ok) return;
  const executed = await executeFrozenPlan(
    effort.batch.frozen!,
    new Map([[id, { raster, filename: "05_clipped.png", sha256: hash }]]),
    encode,
  );
  assert.equal(executed.outputs[0].uncertain, true);
  let transparent = 0;
  const data = executed.outputs[0].raster.data;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) {
      transparent++;
      assert.equal(data[i], 0);
      assert.equal(data[i + 1], 0);
      assert.equal(data[i + 2], 0);
    }
  }
  assert.ok(transparent > 100);
});

test("best effort still refuses a self-intersecting quadrilateral", async () => {
  const { raster } = load("01_clear.png");
  const bow: Quad = [
    { x: 80, y: 80 },
    { x: 700, y: 800 },
    { x: 700, y: 120 },
    { x: 120, y: 900 },
  ];
  const { batch, id } = batchFor("01_clear.png", raster, bow, knownAspect(2, 3));
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const effort = tryFreeze(analyzed, "best-effort");
  assert.equal(effort.ok, false);
  assert.match(effort.ok ? "" : effort.reason, /invalid geometry|self-intersecting|degenerate|No valid/i);
});

test("duplicate filenames get distinct collision-safe output names", () => {
  const a = outputFilename("Card.PNG", sourceId("abc123abc123abcd", 1), "corrected-master");
  const b = outputFilename("Card.PNG", sourceId("abc123abc123abcd", 2), "corrected-master");
  assert.notEqual(a, b);
  assert.equal(sanitizeZipName("../../etc/passwd"), "passwd");
  assert.equal(sanitizeZipName("CON.png"), "_CON.png");
  assert.equal(sanitizeZipName("nested/../../secret.txt"), "secret.txt");
  const used = new Set<string>();
  assert.equal(claimArchivePath(used, "A.png"), "A.png");
  assert.equal(claimArchivePath(used, "a.png"), "a-2.png");
  const zip = zipStore([
    { name: "../../etc/passwd", data: new Uint8Array([1, 2, 3]) },
    { name: "manifest.json", data: new TextEncoder().encode("{}") },
  ]);
  const text = new TextDecoder().decode(zip);
  assert.equal(text.includes(".."), false);
  assert.ok(text.includes("passwd"));
  assert.ok(text.includes("manifest.json"));
});

test("analysis modules do not import the resampler", () => {
  const read = (path: string) => {
    try {
      return readFileSync(join(repoRoot, path), "utf8");
    } catch {
      return null;
    }
  };
  const report = analyzeResamplerBoundary({ entrypoints: ANALYSIS_ENTRYPOINTS, read });
  assert.deepEqual(report.violations, []);
  const plan = read("src/lib/scriptorium/plan.ts") ?? "";
  const detect = read("src/lib/scriptorium/detect.ts") ?? "";
  assert.match(plan, /It does not resample or fill pixels inside the photograph/);
  assert.equal(identifierInCode(plan, "resample"), false);
  assert.equal(identifierInCode(detect, "opacity"), false);
  assert.equal(codeDefinesFunction(detect, "maskAgreement"), true);
  assert.equal(codeDefinesFunction(detect, "penalizeObjectMismatch"), true);
  for (const entry of ["src/lib/scriptorium/plan.ts", "src/lib/scriptorium/detect.ts", "src/lib/scriptorium/auto-prepare.ts", "src/lib/scriptorium/calibrate.ts"]) {
    assert.ok(report.reached.includes(entry), entry);
  }
});

test("manual corner measurement reads the original gradient", () => {
  const { raster } = load("01_clear.png");
  const truthQuad = quadOf("01_clear.png");
  const good = measureEdges(raster, truthQuad, 28);
  const bad = measureEdges(
    raster,
    truthQuad.map((p) => ({ x: p.x + 30, y: p.y + 24 })) as Quad,
    28,
  );
  const goodResidual = good.residualPx.reduce((s, v) => s + v, 0) / 4;
  const badResidual = bad.residualPx.reduce((s, v) => s + v, 0) / 4;
  assert.ok(goodResidual < 1.5, `good residual ${goodResidual}`);
  assert.ok(badResidual > goodResidual + 1, `bad ${badResidual} good ${goodResidual}`);
});

test("canonical order is stable for the clear fixture", () => {
  const quad = quadOf("01_clear.png");
  const ordered = canonicalizeQuad(quad, 0);
  assert.ok(ordered);
  assert.ok(quadMeanError(ordered, quad).max < 1e-6);
});

test("ledger snapshots do not contain pixel buffers", async () => {
  const { raster } = load("01_clear.png");
  const { batch, id } = batchFor("01_clear.png", raster, quadOf("01_clear.png"), knownAspect(2, 3));
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const json = JSON.stringify(analyzed);
  assert.equal(json.includes("data:image"), false);
  assert.equal(/"data":\[/.test(json), false);
  assert.ok(json.length < 2_000_000);
});

const params = { sensitivity: 28, colorTolerance: 24, insideSamples: [], outsideSamples: [], orientationTurns: 0 as const };

test("all eight EXIF orientations land on the specified pixels", () => {
  const data = new Uint8ClampedArray(2 * 2 * 4);
  const paint = (x: number, y: number, r: number) => {
    const o = (y * 2 + x) * 4;
    data[o] = r;
    data[o + 3] = 255;
  };
  paint(0, 0, 10);
  paint(1, 0, 20);
  paint(0, 1, 30);
  paint(1, 1, 40);
  const red = (raster: { width: number; data: Uint8ClampedArray }, x: number, y: number) => raster.data[(y * raster.width + x) * 4];
  const oriented = (value: number) => applyOrientation({ width: 2, height: 2, data }, value).raster;
  assert.equal(red(oriented(1), 0, 0), 10);
  assert.equal(red(oriented(2), 0, 0), 20);
  assert.equal(red(oriented(2), 1, 1), 30);
  assert.equal(red(oriented(3), 0, 0), 40);
  assert.equal(red(oriented(3), 1, 1), 10);
  assert.equal(red(oriented(4), 0, 0), 30);
  assert.equal(red(oriented(4), 1, 1), 20);
  assert.equal(red(oriented(5), 0, 0), 10);
  assert.equal(red(oriented(5), 1, 0), 30);
  assert.equal(red(oriented(6), 0, 0), 30);
  assert.equal(red(oriented(6), 1, 0), 10);
  assert.equal(red(oriented(7), 0, 0), 40);
  assert.equal(red(oriented(7), 1, 0), 20);
  assert.equal(red(oriented(8), 0, 0), 20);
  assert.equal(red(oriented(8), 0, 1), 10);
});

test("a browser that already oriented the fallback is not oriented again", () => {
  const stored = { width: 4000, height: 3000 };
  const raw = decideOrientation({
    orientation: 6,
    stored,
    none: stored,
    auto: { width: 3000, height: 4000 },
    pixelsDiffer: true,
  });
  assert.equal(raw.apply, true);
  assert.equal(raw.source, "none");
  const fallback = decideOrientation({
    orientation: 6,
    stored,
    none: null,
    auto: { width: 3000, height: 4000 },
    pixelsDiffer: null,
  });
  assert.equal(fallback.apply, false);
  assert.match(fallback.mapping, /not applied again/);
  const ignoredFlag = decideOrientation({
    orientation: 6,
    stored,
    none: { width: 3000, height: 4000 },
    auto: { width: 3000, height: 4000 },
    pixelsDiffer: false,
  });
  assert.equal(ignoredFlag.apply, false);
  const mirrored = decideOrientation({
    orientation: 2,
    stored,
    none: stored,
    auto: stored,
    pixelsDiffer: true,
  });
  assert.equal(mirrored.apply, true);
  assert.equal(mirrored.source, "none");
});

test("stored PNG size is read from the IHDR, not from a decoded bitmap", () => {
  const size = storedRasterSize(readFileSync(`${root}/01_clear.png`));
  const { raster } = load("01_clear.png");
  assert.deepEqual(size, { width: raster.width, height: raster.height });
});

test("a restored session with a different frame drops its corners", () => {
  assert.equal(
    restoredGeometryIsStale({ width: 3000, height: 4000, orientationPipeline: "old", exifOrientation: 6 }, { width: 4000, height: 3000 }),
    true,
  );
  assert.equal(
    restoredGeometryIsStale({ width: 400, height: 600, orientationPipeline: "scriptorium-orient-2", exifOrientation: 1 }, { width: 400, height: 600 }),
    false,
  );
  assert.equal(
    restoredGeometryIsStale({ width: 400, height: 600, exifOrientation: 1 }, { width: 400, height: 600 }),
    false,
  );
});

test("view rotation round-trips and does not resample", () => {
  resetTelemetry();
  const point = { x: 12, y: 40 };
  for (const turns of [0, 1, 2, 3] as const) {
    const back = viewToCanonical(canonicalToView(point, 200, 300, turns), 200, 300, turns);
    assert.ok(Math.abs(back.x - point.x) < 1e-9 && Math.abs(back.y - point.y) < 1e-9);
  }
  assert.equal(telemetry.finalResamples, 0);
  assert.equal(telemetry.previewResamples, 0);
});

function fill(w: number, h: number, paint: (x: number, y: number, o: number, data: Uint8ClampedArray) => void): Raster {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) paint(x, y, (y * w + x) * 4, data);
  }
  return { width: w, height: h, data };
}

function insidePoly(x: number, y: number, poly: Quad): boolean {
  let hit = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y || 1e-9) + a.x) hit = !hit;
  }
  return hit;
}

test("a white border on dark textured fabric beats the frame and the inner art", () => {
  const w = 360;
  const h = 480;
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const outer: Quad = [
    { x: 70, y: 48 },
    { x: 250, y: 60 },
    { x: 268, y: 420 },
    { x: 84, y: 408 },
  ];
  const inner: Quad = [
    { x: 110, y: 120 },
    { x: 210, y: 126 },
    { x: 214, y: 250 },
    { x: 114, y: 246 },
  ];
  const raster = fill(w, h, (x, y, o, data) => {
    const n = 28 + Math.floor(rnd() * 36);
    let r = n;
    let g = n + 4;
    let b = n + 10;
    if (insidePoly(x, y, outer)) {
      const border = !insidePoly(x, y, [
        { x: outer[0].x + 8, y: outer[0].y + 8 },
        { x: outer[1].x - 8, y: outer[1].y + 8 },
        { x: outer[2].x - 8, y: outer[2].y - 8 },
        { x: outer[3].x + 8, y: outer[3].y - 8 },
      ]);
      if (border) {
        r = 236;
        g = 230;
        b = 214;
      } else if (insidePoly(x, y, inner)) {
        r = 250;
        g = 250;
        b = 250;
      } else {
        r = 46;
        g = 58;
        b = 72;
      }
    }
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = 255;
  });
  const legacy = detectOuterBoundary(raster, { ...params, rank: "support-area" });
  const found = detectOuterBoundary(raster, params);
  assert.ok(found.corners, found.warnings.join(" "));
  const error = quadMeanError(found.corners, outer);
  const legacyError = legacy.corners ? quadMeanError(legacy.corners, outer).median : 999;
  assert.ok(error.median <= 8, `median ${error.median} max ${error.max}; previous rank ${legacyError}`);
  assert.ok(error.median <= legacyError + 0.5, `new ${error.median} previous ${legacyError}`);
});

test("foil glare and interior ink do not replace the physical card", () => {
  const w = 360;
  const h = 520;
  const card: Quad = [
    { x: 78, y: 70 },
    { x: 248, y: 78 },
    { x: 260, y: 430 },
    { x: 92, y: 424 },
  ];
  const raster = fill(w, h, (x, y, o, data) => {
    let seed = (x * 374761393 + y * 668265263) >>> 0;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const n = 24 + (seed % 18);
    let r = n;
    let g = n + 2;
    let b = n + 6;
    const on = insidePoly(x, y, card);
    let distEdge = Infinity;
    for (let i = 0; i < 4; i++) {
      const a = card[i];
      const c = card[(i + 1) % 4];
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const L2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / L2));
      distEdge = Math.min(distEdge, Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t)));
    }
    const d = on ? -distEdge : distEdge;
    const blend = Math.max(0, Math.min(1, 0.5 - d / 22));
    if (blend > 0) {
      r += 90 * blend;
      g += 83 * blend;
      b += 72 * blend;
      if (d < -24 && x > 150 && x < 198 && y > 270 && y < 330) {
        const cell = (Math.floor(x / 5) + Math.floor(y / 5)) % 2 === 0;
        r = cell ? 250 : 15;
        g = cell ? 235 : 18;
        b = cell ? 200 : 20;
      }
    }
    const edgeX = 250 + (y - 70) * 0.028;
    if (y > 12 && y < 508 && x > edgeX - 2 && x < edgeX + 18) {
      const hue = (y * 0.05) % 1;
      r = hue < 0.33 ? 255 : 50;
      g = hue >= 0.33 && hue < 0.66 ? 255 : 40;
      b = hue >= 0.66 ? 255 : 70;
    }
    const span = 16 + Math.abs(y - 250) * 0.42;
    if (x > 262 && x < 262 + span && y > 40 && y < 480) {
      r = Math.min(255, r * 0.2 + 240);
      g = Math.min(255, g * 0.2 + 190);
      b = Math.min(255, b * 0.2 + 70);
    }
    data[o] = Math.max(0, Math.min(255, r));
    data[o + 1] = Math.max(0, Math.min(255, g));
    data[o + 2] = Math.max(0, Math.min(255, b));
    data[o + 3] = 255;
  });
  const found = detectOuterBoundary(raster, params);
  assert.ok(found.corners, found.warnings.join(" "));
  const error = quadMeanError(found.corners, card);
  assert.ok(error.median <= 16, `median ${error.median} max ${error.max}`);
});

test("a bright glare triangle beside the card is not the boundary", () => {
  const card: Quad = [
    { x: 78, y: 70 },
    { x: 248, y: 78 },
    { x: 260, y: 430 },
    { x: 92, y: 424 },
  ];
  const raster = fill(360, 520, (x, y, o, data) => {
    let seed = (x * 374761393 + y * 668265263) >>> 0;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const n = 24 + (seed % 18);
    let r = n;
    let g = n + 2;
    let b = n + 6;
    const on = insidePoly(x, y, card);
    let distEdge = Infinity;
    for (let i = 0; i < 4; i++) {
      const a = card[i];
      const c = card[(i + 1) % 4];
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const L2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / L2));
      distEdge = Math.min(distEdge, Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t)));
    }
    const d = on ? -distEdge : distEdge;
    const blend = Math.max(0, Math.min(1, 0.5 - d / 22));
    if (blend > 0) {
      r += 90 * blend;
      g += 83 * blend;
      b += 72 * blend;
    }
    const span = 16 + Math.abs(y - 250) * 0.42;
    if (x > 262 && x < 262 + span && y > 40 && y < 480) {
      r = Math.min(255, r * 0.2 + 240);
      g = Math.min(255, g * 0.2 + 190);
      b = Math.min(255, b * 0.2 + 70);
    }
    data[o] = Math.max(0, Math.min(255, r));
    data[o + 1] = Math.max(0, Math.min(255, g));
    data[o + 2] = Math.max(0, Math.min(255, b));
    data[o + 3] = 255;
  });
  const found = detectOuterBoundary(raster, params);
  assert.ok(found.corners, found.warnings.join(" "));
  const error = quadMeanError(found.corners, card);
  assert.ok(error.median <= 16, `median ${error.median} max ${error.max}`);
});

test("an off-center landscape card is the object, not a corner of the frame", () => {
  const raster = fill(420, 280, (x, y, o, data) => {
    const card = x > 180 && x < 390 && y > 40 && y < 230;
    const n = card ? 230 : 40 + ((x * 3 + y) % 17);
    data[o] = n;
    data[o + 1] = card ? 226 : n;
    data[o + 2] = card ? 210 : n + 5;
    data[o + 3] = 255;
  });
  const found = detectOuterBoundary(raster, params);
  assert.ok(found.corners, found.warnings.join(" "));
  const error = quadMeanError(found.corners, [
    { x: 180, y: 40 },
    { x: 390, y: 40 },
    { x: 390, y: 230 },
    { x: 180, y: 230 },
  ]);
  assert.ok(error.median <= 6, `median ${error.median}`);
});

test("a rotated rectangle is recovered without assuming portrait", () => {
  const w = 320;
  const h = 320;
  const center = { x: 160, y: 170 };
  const corners = [-0.4, 0.4].flatMap((dy) => [-0.7, 0.7].map((dx) => ({ dx, dy }))).map(({ dx, dy }) => {
    const angle = 0.42;
    const x = dx * 90;
    const y = dy * 120;
    return { x: center.x + x * Math.cos(angle) - y * Math.sin(angle), y: center.y + x * Math.sin(angle) + y * Math.cos(angle) };
  });
  const quad = canonicalizeQuad(corners as Quad, 0);
  assert.ok(quad);
  const raster = fill(w, h, (x, y, o, data) => {
    const on = insidePoly(x, y, quad);
    data[o] = on ? 232 : 36;
    data[o + 1] = on ? 224 : 40;
    data[o + 2] = on ? 206 : 48;
    data[o + 3] = 255;
  });
  const found = detectOuterBoundary(raster, params);
  assert.ok(found.corners, found.warnings.join(" "));
  assert.ok(quadMeanError(found.corners, quad).median <= 8, `median ${quadMeanError(found.corners, quad).median}`);
});

test("a strong perspective trapezoid stays on the physical corners", () => {
  const truth: Quad = [
    { x: 90, y: 40 },
    { x: 250, y: 70 },
    { x: 280, y: 400 },
    { x: 60, y: 370 },
  ];
  const raster = fill(340, 460, (x, y, o, data) => {
    const on = insidePoly(x, y, truth);
    const n = (x * 13 + y * 7) % 23;
    data[o] = on ? 240 : 30 + n;
    data[o + 1] = on ? 236 : 28 + n;
    data[o + 2] = on ? 220 : 34 + n;
    data[o + 3] = 255;
  });
  const found = detectOuterBoundary(raster, params);
  assert.ok(found.corners, found.warnings.join(" "));
  assert.ok(quadMeanError(found.corners, truth).median <= 8, `median ${quadMeanError(found.corners, truth).median}`);
});

test("no reliable boundary is left unconfirmed", () => {
  let seed = 99;
  const raster = fill(180, 220, (_x, _y, o, data) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const n = 80 + (seed % 12);
    data[o] = n;
    data[o + 1] = n;
    data[o + 2] = n;
    data[o + 3] = 255;
  });
  const found = detectOuterBoundary(raster, params);
  assert.equal(found.confident, false);
  assert.ok(found.warnings.length > 0);
});

test("snapping stays in the neighborhood and will not jump to an inner feature", () => {
  const w = 300;
  const h = 400;
  const raster = fill(w, h, (x, y, o, data) => {
    const outer = x > 40 && x < 250 && y > 30 && y < 360;
    const inner = x > 90 && x < 200 && y > 100 && y < 220;
    const n = outer ? (inner ? 20 : 210) : 50;
    data[o] = n;
    data[o + 1] = n;
    data[o + 2] = n + 4;
    data[o + 3] = 255;
  });
  const near: Quad = [
    { x: 36, y: 26 },
    { x: 254, y: 26 },
    { x: 254, y: 364 },
    { x: 36, y: 364 },
  ];
  const snapped = snapQuadToRidges(raster, near, 28);
  assert.ok(snapped);
  assert.ok(quadMeanError(snapped, [
    { x: 40, y: 30 },
    { x: 250, y: 30 },
    { x: 250, y: 360 },
    { x: 40, y: 360 },
  ]).median <= 6);
  const inner: Quad = [
    { x: 96, y: 106 },
    { x: 194, y: 106 },
    { x: 194, y: 214 },
    { x: 96, y: 214 },
  ];
  const stayed = snapQuadToRidges(raster, inner, 28) ?? inner;
  assert.ok(quadMeanError(stayed, inner).median < 12, `jumped ${quadMeanError(stayed, inner).median}`);
});

test("manual corners are kept when detection runs again", async () => {
  const { raster } = load("01_clear.png");
  const moved = quadOf("01_clear.png").map((point) => ({ x: point.x + 12, y: point.y - 9 })) as Quad;
  const { batch, id } = batchFor("01_clear.png", raster, moved, knownAspect(2, 3));
  batch.anchors[id] = { quad: moved, confirmed: false, userAdjusted: true };
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const kept = latestCandidate(analyzed, id)?.corners;
  assert.ok(kept);
  assert.ok(quadMeanError(kept, moved).median < 0.05);
});

test("turning the view does not change corner-label order by itself", async () => {
  resetTelemetry();
  const { raster } = load("01_clear.png");
  const { batch, id } = batchFor("01_clear.png", raster, quadOf("01_clear.png"), knownAspect(2, 3));
  batch.sources[0].viewTurns = 1;
  const before = activeRevision(batch)?.orientationTurns;
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  assert.equal(activeRevision(analyzed)?.orientationTurns, before);
  assert.equal(telemetry.finalResamples, 0);
});

test("vision is not called unless the published source exists and consent allows it", () => {
  assert.equal(visionRequestPlan({ consent: true, configured: null, sourcePresent: true }).call, true);
  assert.equal(visionRequestPlan({ consent: true, configured: false, sourcePresent: true }).call, false);
  assert.equal(visionRequestPlan({ consent: false, configured: true, sourcePresent: true }).call, false);
  assert.equal(visionRequestPlan({ consent: true, configured: true, sourcePresent: false }).call, false);
});

test("boundary count rejects values outside 1 through 8 without clamping", () => {
  assert.equal(parseBoundaryCount("exact", 0).ok, false);
  assert.equal(parseBoundaryCount("exact", 9).ok, false);
  assert.equal(parseBoundaryCount("exact", 1.5).ok, false);
  const parsed = parseBoundaryCount("minimum", 3);
  assert.equal(parsed.ok, true);
  if (parsed.ok) assert.deepEqual(parsed.expectation, { mode: "minimum", count: 3 });
});

test("exact five with three measured quads leaves two unresolved and invents nothing", () => {
  const ranked = [0, 1, 2].map((index) => ({
    quad: [
      { x: 10 + index * 30, y: 10 + index * 20 },
      { x: 200 - index * 20, y: 12 + index * 20 },
      { x: 190 - index * 20, y: 300 - index * 20 },
      { x: 20 + index * 20, y: 290 - index * 20 },
    ] as Quad,
    support: 0.8,
    minSupport: 0.6,
    residual: 1.2,
    quality: 0.9 - index * 0.05,
  }));
  const set = selectBoundarySet(ranked, { mode: "exact", count: 5 }, 320, 400);
  assert.equal(set.present, 3);
  assert.equal(set.unresolved, 2);
  assert.equal(set.found.filter((item) => item.status === "unresolved" && item.quad === null).length, 2);
  assert.equal(set.found.filter((item) => item.quad).length, 3);
});

test("exact three with four credible quads flags the extra instead of silently dropping the count", () => {
  const ranked = [0, 1, 2, 3].map((index) => ({
    quad: [
      { x: 8 + index * 25, y: 8 + index * 18 },
      { x: 280 - index * 18, y: 10 + index * 18 },
      { x: 270 - index * 18, y: 360 - index * 16 },
      { x: 16 + index * 18, y: 350 - index * 16 },
    ] as Quad,
    support: 0.77,
    minSupport: 0.55,
    residual: 1.4,
    quality: 0.88 - index * 0.04,
  }));
  const exact = selectBoundarySet(ranked, { mode: "exact", count: 3 }, 360, 420);
  const minimum = selectBoundarySet(ranked, { mode: "minimum", count: 3 }, 360, 420);
  assert.equal(exact.extras, 1);
  assert.equal(exact.present, 3);
  assert.equal(minimum.extras, 0);
  assert.equal(minimum.present, 4);
  assert.ok(minimum.note.includes("proposed"));
});

test("workspace reset keys do not include unrelated storage", () => {
  const keys = workspaceStorageKeys(["ledger", "bytes:abc", "profile:one", "cache:preview", "vision:x", "auth-session", "ttos-deck"]);
  assert.deepEqual(keys, ["ledger", "bytes:abc", "profile:one", "cache:preview", "vision:x"]);
});

test("a delivered diagnostic drops original bytes and the reload ledger only", () => {
  assert.deepEqual(deliveredOriginalKeys(["src_a", "src_b"]), ["ledger", "bytes:src_a", "bytes:src_b"]);
});

test("a weak bottom edge fails review even when the other edges are strong", async () => {
  const raster = fill(240, 300, (x, y, o, data) => {
    const top = y >= 28 && y <= 36 && x >= 40 && x <= 200;
    const left = x >= 38 && x <= 46 && y >= 30 && y <= 250;
    const right = x >= 194 && x <= 202 && y >= 30 && y <= 250;
    const n = top || left || right ? 245 : 18;
    data[o] = n;
    data[o + 1] = n;
    data[o + 2] = n;
    data[o + 3] = 255;
  });
  const quad: Quad = [
    { x: 42, y: 32 },
    { x: 198, y: 32 },
    { x: 198, y: 250 },
    { x: 42, y: 250 },
  ];
  const { batch, id } = batchFor("weak-bottom.png", raster, quad, knownAspect(156, 218));
  batch.anchors[id].confirmed = false;
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const candidate = latestCandidate(analyzed, id);
  const edge = candidate?.gates.find((gate) => gate.id === "edge-support");
  const evidenceGate = candidate?.gates.find((gate) => gate.id === "evidence");
  assert.ok(edge);
  assert.equal(edge?.pass, false);
  assert.match(edge?.detail ?? "", /bottom/);
  assert.equal(candidate?.gates.find((gate) => gate.id === "geometry-valid")?.pass, true);
  if ((candidate?.score.aggregate ?? 0) >= 0.45) assert.equal(evidenceGate?.pass, true);
});

test("explicit confirmation does not waive invalid geometry", async () => {
  const { raster } = load("01_clear.png");
  const crossed: Quad = [
    { x: 10, y: 10 },
    { x: 100, y: 80 },
    { x: 20, y: 90 },
    { x: 110, y: 20 },
  ];
  const { batch, id } = batchFor("01_clear.png", raster, crossed, knownAspect(2, 3));
  batch.anchors[id] = { quad: crossed, confirmed: true, userAdjusted: true };
  const candidate = latestCandidate((await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch, id);
  assert.equal(candidate?.gates.find((gate) => gate.id === "geometry-valid")?.pass, false);
  assert.equal(tryFreeze((await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch, "best-effort").ok, false);
});

test("locked calibration values survive an auto result", () => {
  const boundary = blankBoundary();
  boundary.sensitivity = 17;
  boundary.colorTolerance = 19;
  boundary.searchRadius = 9;
  boundary.offsetGlobal = 4;
  boundary.locks = { ...boundary.locks, sensitivity: true, samples: true };
  boundary.insideSamples = [{ id: "keep", x: 1, y: 2, r: 3, g: 4, b: 5, patch: 2, provenance: "manual" }];
  const applied = applyUnlocked(boundary, {
    sensitivity: 80,
    colorTolerance: 40,
    searchRadius: 14,
    inside: [],
    outside: [],
  });
  assert.equal(applied.sensitivity, 17);
  assert.equal(applied.colorTolerance, 40);
  assert.equal(applied.searchRadius, 14);
  assert.equal(applied.offsetGlobal, 4);
  assert.equal(applied.insideSamples[0]?.id, "keep");
  assert.equal(applied.locks.sensitivity, true);
});

test("auto calibration searches more than one setting and does not confirm a weak field", async () => {
  const raster = fill(180, 220, (x, y, o, data) => {
    const card = x > 30 && x < 150 && y > 24 && y < 190;
    data[o] = card ? 236 : 22 + (x % 5);
    data[o + 1] = card ? 230 : 20;
    data[o + 2] = card ? 214 : 28;
    data[o + 3] = 255;
  });
  const boundary = blankBoundary();
  const result = await autoCalibrateReference(raster, { boundary, orientationTurns: 0 });
  assert.ok(result.trials.length >= 8, `trials ${result.trials.length}`);
  const distinct = new Set(result.trials.map((trial) => `${trial.sensitivity}:${trial.colorTolerance}:${trial.searchRadius}`));
  assert.ok(distinct.size >= 4, `distinct ${distinct.size}`);
  assert.equal(result.cancelled, false);
  assert.ok(result.elapsedMs >= 0);
  if (result.detection.corners) {
    const error = quadMeanError(result.detection.corners, [
      { x: 30, y: 24 },
      { x: 150, y: 24 },
      { x: 150, y: 190 },
      { x: 30, y: 190 },
    ]);
    assert.ok(error.median <= 8, `median ${error.median} max ${error.max}`);
    const samples = sampleAcrossEdges(raster, result.detection.corners);
    assert.ok(samples.inside.length > 0 && samples.outside.length > 0);
  }
  assert.equal(telemetry.finalResamples, 0);
});

test("changing the expected count changes the detection fingerprint", () => {
  const rev = createRevision(null, null);
  const first = detectionFingerprint(rev, []);
  const next = detectionFingerprint({ ...rev, expectation: { mode: "exact", count: 3 } }, []);
  assert.notEqual(first, next);
  assert.equal(first.includes("opacity"), false);
});

test("an exact count of two does not duplicate one quad or invent a missing mate", async () => {
  const raster = fill(300, 400, (x, y, o, data) => {
    const outer = x > 40 && x < 250 && y > 30 && y < 360;
    const inner = x > 80 && x < 200 && y > 90 && y < 250;
    const n = inner ? 250 : outer ? 40 : 140;
    data[o] = n;
    data[o + 1] = n;
    data[o + 2] = n;
    data[o + 3] = 255;
  });
  const { batch, id } = batchFor("nested.png", raster, null, knownAspect(210, 330));
  const rev = activeRevision(batch);
  assert.ok(rev);
  rev.expectation = { mode: "exact", count: 2 };
  batch.anchors = {};
  const cycle = await analyzeBatch(batch, new Map([[id, raster]]), 1, false);
  const boundaries = cycle.revision?.boundaries ?? [];
  const withCorners = boundaries.filter((boundary) => boundary.corners);
  const unresolved = boundaries.filter((boundary) => boundary.cornerStatus === "unresolved");
  assert.ok(withCorners.length + unresolved.length >= 1);
  for (let i = 0; i < withCorners.length; i++) {
    for (let j = i + 1; j < withCorners.length; j++) {
      const error = quadMeanError(withCorners[i].corners as Quad, withCorners[j].corners as Quad);
      assert.ok(error.median > 8, `duplicated quad ${error.median}`);
    }
  }
  if (withCorners.length < 2) {
    assert.ok(unresolved.some((boundary) => boundary.corners === null));
    assert.match(cycle.batch.boundaryReport ?? "", /unresolved|No edge was invented|not supported/i);
  }
  assert.equal(telemetry.finalResamples, 0);
  const gate = latestCandidate(cycle.batch, id)?.gates.find((item) => item.id === "boundary-count");
  if (withCorners.length < 2) assert.equal(gate?.pass, false);
});

test("snap rejection keeps the previous quadrilateral", () => {
  const raster = fill(120, 160, (x, y, o, data) => {
    const n = 90 + ((x * 3 + y) % 9);
    data[o] = n;
    data[o + 1] = n;
    data[o + 2] = n;
    data[o + 3] = 255;
  });
  const quad: Quad = [
    { x: 20, y: 20 },
    { x: 100, y: 24 },
    { x: 96, y: 140 },
    { x: 24, y: 136 },
  ];
  const judged = judgeSnap(raster, quad, 28, 8);
  if (!judged.accepted) assert.equal(quadMeanError(judged.quad, quad).median, 0);
  else assert.ok(quadMeanError(judged.quad, quad).median < 14);
  assert.ok(judged.reasons.length > 0);
});

test("progress meter splits a counted busy line and leaves the rest whole", () => {
  const counted = readMeter("Trying detection settings 8 of 24");
  assert.equal(counted.label, "Trying detection settings");
  assert.equal(counted.done, 8);
  assert.equal(counted.total, 24);
  const open = readMeter("Measuring boundaries");
  assert.equal(open.label, "Measuring boundaries");
  assert.equal(open.done, null);
});

test("the preview finding names weak edges and does not call a score a probability", () => {
  const boundary = blankBoundary();
  boundary.corners = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 20 },
    { x: 0, y: 20 },
  ];
  boundary.cornerStatus = "uncertain";
  const finding = findingModel({
    boundaries: [boundary],
    activeBoundaryId: boundary.id,
    expectation: { mode: "exact", count: 1 },
    confirmed: false,
    hasQuad: true,
    evidence: {
      support: { top: 0.91, right: 0.12, bottom: 0.8, left: 0.7 },
      alternateQuads: [],
      warnings: [],
      score: {
        version: "scriptorium-evidence-1",
        components: { edgeSupport: 0.63, sampleSeparation: null, residual: null, coverage: null, consistency: null },
        aggregate: 0.63,
        note: "",
      },
    },
  });
  assert.equal(finding.title, "Boundary 1 · Uncertain");
  assert.equal(finding.edges.find((edge) => edge.id === "right")?.weak, true);
  assert.match(finding.note, /Not confirmed/);
  assert.match(finding.note, /not a probability/);
  assert.match(finding.note, /exactly 1/);
});

test("an exact count of two prefers a nested pair over a higher-scoring unrelated quad", () => {
  const nested = [0, 1].map((index) => ({
    quad: [
      { x: 20 + index * 30, y: 20 + index * 24 },
      { x: 260 - index * 24, y: 22 + index * 24 },
      { x: 250 - index * 24, y: 340 - index * 20 },
      { x: 30 + index * 24, y: 330 - index * 20 },
    ] as Quad,
    support: 0.7,
    minSupport: 0.5,
    residual: 1.5,
    quality: 0.62,
  }));
  const unrelated = {
    quad: [
      { x: 300, y: 20 },
      { x: 420, y: 24 },
      { x: 410, y: 160 },
      { x: 310, y: 150 },
    ] as Quad,
    support: 0.95,
    minSupport: 0.9,
    residual: 0.4,
    quality: 0.98,
  };
  const set = selectBoundarySet([unrelated, ...nested], { mode: "exact", count: 2 }, 460, 400);
  assert.equal(set.present, 2);
  assert.equal(set.unresolved, 0);
  assert.equal(set.extras, 1);
  const chosen = set.found.filter((item) => item.status === "direct");
  assert.equal(chosen.length, 2);
  assert.ok(chosen.every((item) => (item.quad?.[0].x ?? 0) < 280));
});

test("shared-plane comparison does not treat a separate quadrilateral as the same perspective", () => {
  const outer = [
    { x: 10, y: 10 },
    { x: 210, y: 14 },
    { x: 200, y: 300 },
    { x: 16, y: 290 },
  ] as Quad;
  const inner = [
    { x: 40, y: 40 },
    { x: 170, y: 44 },
    { x: 164, y: 240 },
    { x: 46, y: 232 },
  ] as Quad;
  const beside = [
    { x: 260, y: 30 },
    { x: 400, y: 34 },
    { x: 390, y: 180 },
    { x: 270, y: 170 },
  ] as Quad;
  const nested = relateQuads(outer, inner);
  const separate = relateQuads(outer, beside);
  assert.equal(nested.containment, "contains");
  assert.equal(nested.samePlane, true);
  assert.ok(nested.margins);
  assert.equal(separate.containment, "separate");
  assert.equal(separate.samePlane, false);
});

test("count two searches around a measured boundary and count one does not", () => {
  const raster = fill(180, 240, (x, y, o, data) => {
    const outer = x > 20 && x < 150 && y > 16 && y < 210;
    const inner = x > 48 && x < 120 && y > 60 && y < 160;
    const n = inner ? 250 : outer ? 30 : 120;
    data[o] = n;
    data[o + 1] = n;
    data[o + 2] = n;
    data[o + 3] = 255;
  });
  const outer = [
    { x: 20, y: 16 },
    { x: 150, y: 16 },
    { x: 150, y: 210 },
    { x: 20, y: 210 },
  ] as Quad;
  const detection = {
    corners: outer,
    lines: null,
    overlayPoints: [],
    contour: null,
    cornerRadiusPx: null,
    support: [0.8, 0.8, 0.8, 0.8] as [number, number, number, number],
    residualPx: [1, 1, 1, 1] as [number, number, number, number],
    foregroundFraction: 0.4,
    alternateQuads: [],
    ranked: [{ quad: outer, support: 0.8, minSupport: 0.8, residual: 1, quality: 0.8 }],
    confident: true,
    explanation: "",
    warnings: [],
  };
  const single = augmentDetection(raster, detection, { mode: "exact", count: 1 });
  assert.equal(single, detection);
  const several = augmentDetection(raster, detection, { mode: "exact", count: 2 });
  assert.ok(several.ranked.length > detection.ranked.length);
  const extra = several.ranked.find((item) => item.quad !== outer);
  assert.ok(extra);
  assert.ok(extra.minSupport >= 0.3);
});

test("editing one source boundary does not rewrite another boundary or another source", () => {
  const revision = createRevision("a", null);
  revision.boundaries = [
    { ...blankBoundary(1), id: "b1", corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }] },
    { ...blankBoundary(2), id: "b2", corners: [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 30 }, { x: 10, y: 30 }] },
  ];
  const anchors: Record<string, { quad: Quad; confirmed: boolean; userAdjusted: boolean }> = {};
  const moved = [
    { x: 12, y: 12 },
    { x: 42, y: 12 },
    { x: 42, y: 34 },
    { x: 12, y: 34 },
  ] as Quad;
  anchors[anchorKey("source-a", "b2")] = { quad: moved, confirmed: false, userAdjusted: true };
  assert.equal(anchorFor(anchors, "source-a", "b1", "b1"), undefined);
  assert.equal(anchorFor(anchors, "source-b", "b2", "b1"), undefined);
  assert.equal(anchorFor(anchors, "source-a", "b2", "b1")?.quad[0].x, 12);
  assert.equal(revision.boundaries[0].corners?.[0].x, 0);
  assert.equal(revision.boundaries[1].corners?.[0].x, 10);
});

test("a missing middle slot keeps its id instead of sliding later boundaries forward", () => {
  const revision = createRevision(null, null);
  const rect = (inset: number): Quad => [
    { x: inset, y: inset },
    { x: 200 - inset, y: inset },
    { x: 200 - inset, y: 300 - inset },
    { x: inset, y: 300 - inset },
  ];
  revision.boundaries = [0, 20, 40, 60, 80].map((inset, index) => ({ ...blankBoundary(index + 1), corners: rect(inset) }));
  const found = [0, 40, 80].map((inset, index) => ({
    index,
    quad: rect(inset),
    status: "direct" as const,
    support: 0.8,
    minSupport: 0.6,
    residual: 1,
    quality: 0.8,
    reason: "measured",
  }));
  const next = materializeBoundaries(revision, { found, expected: 5, present: 3, unresolved: 2, extras: 0, note: "" }, { quad: rect(0), locked: false });
  assert.deepEqual(next.boundaries.map((boundary) => boundary.id), ["b1", "b2", "b3", "b4", "b5"]);
  assert.equal(next.boundaries[1].corners, null);
  assert.equal(next.boundaries[3].corners, null);
  assert.ok(next.boundaries[2].corners);
  assert.equal(next.boundaries[2].cornerStatus, "direct");
});

test("two unrelated quads are not forced into an exact pair", () => {
  const left = {
    quad: [{ x: 10, y: 10 }, { x: 80, y: 12 }, { x: 78, y: 90 }, { x: 12, y: 88 }] as Quad,
    support: 0.9,
    minSupport: 0.8,
    residual: 1,
    quality: 0.95,
  };
  const right = {
    quad: [{ x: 200, y: 10 }, { x: 280, y: 12 }, { x: 276, y: 90 }, { x: 202, y: 88 }] as Quad,
    support: 0.9,
    minSupport: 0.8,
    residual: 1,
    quality: 0.9,
  };
  const set = selectBoundarySet([left, right], { mode: "exact", count: 2 }, 320, 160);
  assert.equal(set.present, 1);
  assert.equal(set.unresolved, 1);
});

test("complementary layers recompose the master and do not resample", async () => {
  const width = 6;
  const height = 5;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      data[offset] = 20 + x * 10;
      data[offset + 1] = 30 + y * 8;
      data[offset + 2] = x * y * 3;
      data[offset + 3] = x === 0 ? 128 : 255;
    }
  }
  const master = { width, height, data };
  const outer = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  const inner = [
    { x: 2, y: 1 },
    { x: 5, y: 1 },
    { x: 5, y: 4 },
    { x: 2, y: 4 },
  ];
  const layers = carveLayers(master, [outer, inner]);
  const owners = new Uint8Array(width * height);
  for (let index = 0; index < owners.length; index++) {
    const frame = layers[0].data[index * 4 + 3] > 0 ? 1 : 0;
    const hole = layers[1].data[index * 4 + 3] > 0 ? 1 : 0;
    assert.equal(frame + hole, 1);
    owners[index] = frame + hole;
  }
  assert.equal(rgbaEqual(compositePartition(layers), master), true);
  resetTelemetry();
  const encode = async (raster: Raster) => raster.data;
  const frozen = {
    id: "plan-layers",
    decision: "strict" as const,
    createdAt: new Date().toISOString(),
    profileRevisionId: "cal",
    detectionFingerprint: "x",
    waivedGates: [],
    sources: [
      {
        sourceId: "src",
        sha256: "abc",
        candidateId: "c",
        corners: outer as Quad,
        homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        inverseHomography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        canvas: { width, height, x0: 0, y0: 0 },
        contourPolicy: "rectangular" as const,
        contour: null,
        warnings: [],
        uncertain: false,
        layers: [
          { role: "frame", polygon: outer, subtract: inner, tight: false },
          { role: "interior", polygon: inner, subtract: null, tight: false },
        ],
      },
    ],
  };
  const executed = await executeFrozenPlan(frozen, new Map([["src", { raster: master, filename: "card.png", sha256: "abc" }]]), encode);
  assert.equal(executed.finalResamples, 1);
  assert.equal(telemetry.finalResamples, 1);
  assert.equal(executed.outputs.length, 3);
  assert.equal(executed.outputs[1].filename.startsWith("frame/"), true);
  assert.equal(rgbaEqual(compositePartition([executed.outputs[1].raster, executed.outputs[2].raster]), executed.outputs[0].raster), true);
  for (let index = 0; index < executed.outputs[1].raster.data.length; index += 4) {
    const frame = executed.outputs[1].raster.data[index + 3] > 0;
    const interior = executed.outputs[2].raster.data[index + 3] > 0;
    assert.equal(frame && interior, false);
  }
});

test("encoded PNG layers decode back to the same canonical pixels", () => {
  const width = 5;
  const height = 4;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      data[offset] = 10 + x * 20;
      data[offset + 1] = 40 + y * 15;
      data[offset + 2] = 80;
      data[offset + 3] = x === 0 ? 90 : 255;
    }
  }
  const master = { width, height, data };
  const outer = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  const inner = [
    { x: 2, y: 1 },
    { x: 4, y: 1 },
    { x: 4, y: 3 },
    { x: 2, y: 3 },
  ];
  const frame = carveMask(master, outer, inner);
  const interior = carveMask(master, inner, null);
  const encode = (raster: Raster) => {
    const png = new PNG({ width: raster.width, height: raster.height });
    png.data.set(raster.data);
    return PNG.sync.write(png);
  };
  const decode = (bytes: Uint8Array): Raster => {
    const png = PNG.sync.read(Buffer.from(bytes));
    return { width: png.width, height: png.height, data: png.data };
  };
  const back = [frame, interior, master].map((raster) => decode(encode(raster)));
  assert.equal(rgbaEqual(compositePartition([back[0], back[1]]), back[2]), true);
  assert.equal(back[0].data[3], 90);
  assert.equal(back[0].data[0], 10);
  const hole = (1 * width + 2) * 4;
  assert.equal(back[0].data[hole + 3], 0);
  assert.equal(back[0].data[hole], 0);
  const tight = tightCrop(interior);
  assert.ok(tight.originX >= 2);
  assert.ok(tight.raster.width < width);
  const left = { width: 1, height: 1, data: new Uint8ClampedArray([200, 0, 0, 128]) };
  const right = { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 200, 128]) };
  const over = compositeOver([left, right]);
  assert.equal(over.data[3], 192);
  assert.ok(over.data[0] > 0 && over.data[2] > 0);
});

test("a layer polygon comes from that photograph, not the reference corners", () => {
  const homography = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const canvas = { x0: 0, y0: 0 };
  const layers = [{ id: "interior", role: "interior", boundaryId: "b2", enabled: true }];
  const near = sourceLayerPolygons({
    layers,
    observations: [{ boundaryId: "b2", corners: [{ x: 10, y: 12 }, { x: 30, y: 12 }, { x: 30, y: 40 }, { x: 10, y: 40 }] }],
    homography,
    canvas,
  });
  const far = sourceLayerPolygons({
    layers,
    observations: [{ boundaryId: "b2", corners: [{ x: 210, y: 40 }, { x: 260, y: 40 }, { x: 260, y: 90 }, { x: 210, y: 90 }] }],
    homography,
    canvas,
  });
  assert.equal(near.masks[0].polygon[0].x, 10);
  assert.equal(far.masks[0].polygon[0].x, 210);
  const absent = sourceLayerPolygons({
    layers,
    observations: [{ boundaryId: "b2", corners: null }],
    homography,
    canvas,
  });
  assert.equal(absent.masks.length, 0);
  assert.equal(absent.missing.length, 1);
});

test("an optional boundary does not block a valid crop, and a required one does", () => {
  const raster = fill(60, 80, (x, y, o, data) => {
    const on = x > 8 && x < 50 && y > 8 && y < 70;
    const tone = on ? 240 : 16;
    data[o] = tone;
    data[o + 1] = tone;
    data[o + 2] = tone;
    data[o + 3] = 255;
  });
  const quad = [
    { x: 8, y: 8 },
    { x: 50, y: 8 },
    { x: 50, y: 70 },
    { x: 8, y: 70 },
  ] as Quad;
  const { batch, id } = batchFor("card.png", raster, quad, knownAspect(42, 62));
  const revision = batch.revisions[0];
  revision.aspect.longEdgePx = 62;
  revision.sourceReferenceId = id;
  revision.boundaries.push({ ...blankBoundary(2), policy: "optional", roles: ["supporting"], corners: null });
  const built = buildCandidate({
    source: batch.sources[0],
    raster,
    revision,
    corners: quad,
    userAdjusted: true,
    userConfirmed: true,
    pass: 1,
    detection: null,
  });
  batch.candidates = [built.candidate];
  batch.evidence = [built.evidence];
  batch.detectionFingerprint = batchDetectionFingerprint(batch);
  batch.geometryFingerprint = geometryFingerprint(revision, batch.anchors);
  const optional = tryFreeze(batch, "strict");
  assert.equal(optional.ok, true, optional.ok ? "" : optional.reason);
  revision.boundaries[1] = { ...revision.boundaries[1], policy: "required" };
  batch.detectionFingerprint = batchDetectionFingerprint(batch);
  batch.geometryFingerprint = geometryFingerprint(revision, batch.anchors);
  const required = tryFreeze(batch, "strict");
  assert.equal(required.ok, false);
  if (!required.ok) assert.match(required.reason, /missing required/i);
});

test("a cohort row requires measured edges, not merely two quadrilaterals", () => {
  const raster = fill(180, 240, (x, y, o, data) => {
    const outer = x > 20 && x < 150 && y > 16 && y < 210;
    const inner = x > 48 && x < 120 && y > 60 && y < 160;
    const tone = inner ? 250 : outer ? 30 : 120;
    data[o] = tone;
    data[o + 1] = tone;
    data[o + 2] = tone;
    data[o + 3] = 255;
  });
  const outer = [
    { x: 20, y: 16 },
    { x: 150, y: 16 },
    { x: 150, y: 210 },
    { x: 20, y: 210 },
  ] as Quad;
  const inner = [
    { x: 48, y: 60 },
    { x: 120, y: 60 },
    { x: 120, y: 160 },
    { x: 48, y: 160 },
  ] as Quad;
  const measured = measuredCohortRows([{ sourceId: "clear", outer, inner, raster, sensitivity: 28 }]);
  assert.equal(measured.length, 1);
  assert.equal(measured[0].provenance, "direct");
  const flat = fill(80, 80, (_x, _y, o, data) => {
    data[o] = 128;
    data[o + 1] = 128;
    data[o + 2] = 128;
    data[o + 3] = 255;
  });
  const unsupported = measuredCohortRows([
    {
      sourceId: "flat",
      outer: [
        { x: 10, y: 10 },
        { x: 60, y: 10 },
        { x: 60, y: 60 },
        { x: 10, y: 60 },
      ],
      inner: [
        { x: 20, y: 20 },
        { x: 40, y: 20 },
        { x: 40, y: 40 },
        { x: 20, y: 40 },
      ],
      raster: flat,
      sensitivity: 28,
    },
  ]);
  assert.equal(unsupported.length, 0);
  assert.equal(cohortScales(measured.map((row) => ({ ...row, provenance: "inferred" }))).ok, false);
});

test("rectified margins survive perspective and do not follow raw area", () => {
  const outer = [
    { x: 0, y: 0 },
    { x: 300, y: 8 },
    { x: 70, y: 240 },
    { x: 40, y: 230 },
  ] as Quad;
  const margins = { top: 0.15, right: 0.1, bottom: 0.2, left: 0.35 };
  const inner = predictInset(outer, margins);
  assert.ok(inner);
  const back = marginFractions(outer, inner);
  assert.ok(back);
  for (const edge of ["top", "right", "bottom", "left"] as const) {
    assert.ok(Math.abs(back[edge] - margins[edge]) < 0.02, `${edge} ${back[edge]}`);
  }
  const raw = Math.abs(polygonArea(inner) / polygonArea(outer));
  const rectified = (1 - margins.left - margins.right) * (1 - margins.top - margins.bottom);
  assert.ok(Math.abs(raw - rectified) > 0.1, `raw area ratio ${raw} was too close to the rectified area ${rectified}`);
});

test("two margin populations stay separate and an outlier is excluded", () => {
  const tight = { top: 0.1, right: 0.1, bottom: 0.1, left: 0.1 };
  const wide = { top: 0.28, right: 0.28, bottom: 0.28, left: 0.28 };
  const rows = [
    ...["a", "b", "c", "d"].map((sourceId) => ({ sourceId, slot: "1", margins: tight })),
    ...["e", "f", "g", "h"].map((sourceId) => ({ sourceId, slot: "1", margins: wide })),
  ];
  const split = collectiveBaseline(rows);
  assert.equal(split.populations.length, 2);
  assert.ok(Math.abs(split.populations[0].margins.left - 0.1) < 0.001);
  assert.ok(Math.abs(split.populations[1].margins.left - 0.28) < 0.001);
  const outlier = collectiveBaseline([
    ...["a", "b", "c", "d", "e"].map((sourceId) => ({ sourceId, slot: "1", margins: tight })),
    { sourceId: "z", slot: "1", margins: { top: 0.4, right: 0.4, bottom: 0.4, left: 0.4 } },
  ]);
  assert.equal(outlier.populations.length, 1);
  assert.ok(Math.abs(outlier.populations[0].margins.left - 0.1) < 0.001);
  assert.deepEqual(outlier.populations[0].outliers, ["z"]);
});

test("asymmetric margins are not collapsed to one scale", () => {
  const outer = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 200 },
    { x: 0, y: 200 },
  ] as Quad;
  const inner = [
    { x: 10, y: 20 },
    { x: 40, y: 20 },
    { x: 40, y: 160 },
    { x: 10, y: 160 },
  ] as Quad;
  const fractions = marginFractions(outer, inner);
  assert.ok(fractions);
  assert.ok(Math.abs(fractions.left - 0.1) < 0.02);
  assert.ok(Math.abs(fractions.right - 0.6) < 0.02);
  assert.ok(Math.abs(fractions.left - fractions.right) > 0.3);
});

test("a resolved record that later fails is named as a regression", () => {
  const notes = regressionNotes(
    [{ sourceId: "s1", boundaryId: "b1", resolved: true }],
    [{ sourceId: "s1", boundaryId: "b1", resolved: false }],
    ["b1"],
  );
  assert.equal(notes.length, 1);
  assert.equal(regressionNotes([{ sourceId: "s1", boundaryId: "b1", resolved: true }], [{ sourceId: "s1", boundaryId: "b1", resolved: true }], ["b1"]).length, 0);
});

test("unresolved photographs group by the first failing gate", () => {
  const batch = emptyBatch();
  batch.sources.push({
    id: "s1",
    filename: "one.png",
    sha256: "a".repeat(64),
    byteLength: 1,
    width: 10,
    height: 10,
    exifOrientation: 1,
    orientationMapping: "exif-1",
    viewTurns: 0,
    orientationPipeline: "scriptorium-orient-2",
    importOrder: 1,
  });
  batch.sources.push({ ...batch.sources[0], id: "s2", filename: "two.png", importOrder: 2 });
  const rev = createRevision(null, null);
  rev.boundaries[0].id = "b1";
  batch.revisions = [rev];
  batch.activeRevisionId = rev.id;
  const gate = (id: string, pass: boolean) => ({ id, level: "review" as const, pass, detail: id });
  const candidate = (sourceId: string, resolved: boolean) =>
    ({
      id: sourceId,
      sourceId,
      boundaryId: "b1",
      profileRevisionId: rev.id,
      pass: 1,
      corners: null,
      userAdjusted: false,
      homography: null,
      inverseHomography: null,
      aspectProvenance: "known" as const,
      referenceSize: null,
      canvas: null,
      coverage: null,
      contour: null,
      cornerRadiusPx: null,
      score: { version: "scriptorium-evidence-1" as const, components: { edgeSupport: null, sampleSeparation: null, residual: null, coverage: null, consistency: null }, aggregate: null, note: "" },
      gates: [gate("edge-support", resolved), gate("coverage", true)],
      resolved,
      warnings: [],
    });
  batch.candidates = [candidate("s1", false), candidate("s2", false)];
  const groups = exceptionGroups(batch);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].gate, "edge-support");
  assert.equal(groups[0].sourceIds.length, 2);
});

test("frame minus interior is complementary and two full masks are not", () => {
  const outer = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 80 },
    { x: 0, y: 80 },
  ];
  const inner = [
    { x: 20, y: 15 },
    { x: 70, y: 15 },
    { x: 70, y: 60 },
    { x: 20, y: 60 },
  ];
  const partition = complementaryCoverage(outer, [
    { include: outer, subtract: inner },
    { include: inner, subtract: null },
  ]);
  assert.equal(partition.overlap, 0);
  assert.equal(partition.uncovered, 0);
  const stacked = complementaryCoverage(outer, [
    { include: outer, subtract: null },
    { include: inner, subtract: null },
  ]);
  assert.ok(stacked.overlap > 0);
});

test("the production PNG path keeps straight alpha exactly", async () => {
  const raster = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray([10, 20, 30, 90, 0, 0, 0, 0, 1, 2, 3, 255, 4, 5, 6, 128]),
  };
  const back = await decodeStraightPng(await encodeStraightPng(raster));
  assert.equal(rgbaEqual(raster, back), true);
});

test("the open profile does not retarget photographs assigned elsewhere", () => {
  const batch = emptyBatch();
  const base = createRevision("a", null);
  const other = createRevision("b", null);
  other.profileId = "profile-other";
  other.profileName = "Other";
  other.expectation = { mode: "exact", count: 2 };
  const source = {
    id: "a",
    filename: "a.png",
    sha256: "a".repeat(64),
    byteLength: 1,
    width: 8,
    height: 8,
    exifOrientation: 1,
    orientationMapping: "exif-1",
    viewTurns: 0 as const,
    orientationPipeline: "scriptorium-orient-2",
    importOrder: 1,
  };
  batch.sources = [source, { ...source, id: "b", filename: "b.png", importOrder: 2 }];
  batch.revisions = [base, other];
  batch.activeRevisionId = other.id;
  batch.assignments = { b: "profile-other" };
  assert.equal(revisionForSource(batch, "a")?.profileId, "profile-default");
  assert.equal(revisionForSource(batch, "a")?.expectation.count, 1);
  assert.equal(revisionForSource(batch, "b")?.expectation.count, 2);
  const refined = createRevision("a", base);
  refined.expectation = { mode: "exact", count: 3 };
  batch.revisions = [base, other, refined];
  batch.activeRevisionId = other.id;
  assert.equal(revisionForSource(batch, "a")?.id, refined.id);
  assert.equal(revisionForSource(batch, "b")?.id, other.id);
  const home = {
    id: "home",
    sourceId: "a",
    boundaryId: base.boundaries[0].id,
    profileRevisionId: base.id,
    pass: 1,
    corners: null,
    userAdjusted: false,
    homography: null,
    inverseHomography: null,
    aspectProvenance: "known" as const,
    referenceSize: null,
    canvas: null,
    coverage: null,
    contour: null,
    cornerRadiusPx: null,
    score: { version: "scriptorium-evidence-1" as const, components: { edgeSupport: null, sampleSeparation: null, residual: null, coverage: null, consistency: null }, aggregate: null, note: "" },
    gates: [],
    resolved: true,
    warnings: [],
  };
  const foreign = { ...home, id: "foreign", profileRevisionId: other.id, resolved: false };
  batch.candidates = [home, foreign];
  assert.equal(latestCandidate(batch, "a"), null);
  const same = structuredClone(base);
  same.id = "same-settings";
  batch.revisions = [base, same];
  batch.activeRevisionId = same.id;
  assert.equal(latestCandidate(batch, "a")?.id, "home");
  const migrated = normalizeBatch({ ...emptyBatch(), revisions: [base], assignments: { a: base.id }, sources: [], anchors: {}, evidence: [], candidates: [] });
  assert.equal(migrated.assignments.a, "profile-default");
  const changed = createRevision("a", base);
  changed.boundaries[0].sensitivity = 90;
  batch.revisions = [base, changed];
  batch.activeRevisionId = changed.id;
  batch.assignments = {};
  assert.equal(latestCandidate(batch, "a"), null);
  const lineage = lineageParent({ ...batch, revisions: [other, base] }, { ...other, id: "unsaved-draft" });
  assert.equal(lineage.parentId, other.id);
  assert.notEqual(lineage.parentId, base.id);
});




test("a cohort baseline ignores inferred rows and does not depend on order", () => {
  const rows = [
    { sourceId: "b", outerArea: 100, innerArea: 25, confident: true, provenance: "direct" },
    { sourceId: "a", outerArea: 100, innerArea: 36, confident: true, provenance: "direct" },
    { sourceId: "c", outerArea: 100, innerArea: 4, confident: true, provenance: "inferred" },
  ];
  const forward = cohortScales(rows);
  const backward = cohortScales([...rows].reverse());
  assert.equal(forward.ok, true);
  assert.equal(backward.ok, true);
  if (forward.ok && backward.ok) assert.deepEqual(forward.scales, backward.scales);
  assert.equal(cohortScales([rows[0]]).ok, false);
});

test("batch disposition counts invalid geometry separately from review", () => {
  const batch = emptyBatch();
  batch.sources = [
    { id: "a", filename: "a.png", sha256: "a", byteLength: 1, width: 2, height: 2, exifOrientation: 1, orientationMapping: "", viewTurns: 0, orientationPipeline: "", importOrder: 1 },
    { id: "b", filename: "b.png", sha256: "b", byteLength: 1, width: 2, height: 2, exifOrientation: 1, orientationMapping: "", viewTurns: 0, orientationPipeline: "", importOrder: 2 },
  ];
  batch.exclusions = ["b"];
  batch.candidates = [
    {
      id: "c",
      sourceId: "a",
      boundaryId: "b1",
      profileRevisionId: "r",
      pass: 1,
      corners: null,
      userAdjusted: false,
      homography: null,
      inverseHomography: null,
      aspectProvenance: "unset",
      referenceSize: null,
      canvas: null,
      coverage: null,
      contour: null,
      cornerRadiusPx: null,
      score: { version: "scriptorium-evidence-1", components: { edgeSupport: null, sampleSeparation: null, residual: null, coverage: null, consistency: null }, aggregate: null, note: "" },
      gates: [{ id: "geometry-valid", level: "mandatory", pass: false, detail: "missing" }],
      resolved: false,
      warnings: [],
    },
  ];
  const summary = batchDisposition(batch);
  assert.equal(summary.excluded, 1);
  assert.equal(summary.invalid, 1);
  assert.equal(summary.resolved, 0);
});

test("raster cache keeps the active image and drops the rest past the budget", () => {
  const bytes = 256 * 256 * 4;
  const items = new Map<string, { raster: { width: number; height: number; data: Uint8ClampedArray } | null }>();
  for (let index = 0; index < 25; index++) {
    items.set(String(index), { raster: { width: 256, height: 256, data: new Uint8ClampedArray(bytes) } });
  }
  const started = performance.now();
  evictRasters([...items.keys()], items, bytes * 2, new Set(["24"]));
  const elapsed = performance.now() - started;
  const retained = retainedRasterBytes(items.values());
  assert.ok(retained <= bytes * 2);
  assert.ok(items.get("24")?.raster);
  assert.equal([...items.values()].filter((item) => item.raster).length, 2);
  console.log(`evict 25 images of 256x256 retained ${retained} bytes in ${elapsed.toFixed(2)} ms; full set would be ${bytes * 25} bytes`);
});

test("a review threshold is part of the detection fingerprint", () => {
  const revision = createRevision(null, null);
  const before = detectionFingerprint(revision);
  revision.acceptance = { ...revision.acceptance, minEdgeSupport: 0.9 };
  assert.notEqual(detectionFingerprint(revision), before);
});

test("a partial remeasure keeps a valid observation for a photograph that was not decoded", () => {
  const batch = emptyBatch();
  const revision = createRevision(null, null);
  const source = {
    id: "a",
    filename: "a.png",
    sha256: "a",
    byteLength: 1,
    width: 4,
    height: 4,
    exifOrientation: 1,
    orientationMapping: "",
    viewTurns: 0 as const,
    orientationPipeline: "",
    importOrder: 1,
  };
  batch.sources = [source, { ...source, id: "b", filename: "b.png", importOrder: 2 }];
  batch.revisions = [revision];
  batch.activeRevisionId = revision.id;
  const kept = {
    id: "kept-b",
    sourceId: "b",
    boundaryId: revision.boundaries[0].id,
    profileRevisionId: revision.id,
    pass: 1,
    corners: [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 3 },
      { x: 0, y: 3 },
    ],
    userAdjusted: false,
    homography: null,
    inverseHomography: null,
    aspectProvenance: "known" as const,
    referenceSize: null,
    canvas: null,
    coverage: null,
    contour: null,
    cornerRadiusPx: null,
    score: { version: "scriptorium-evidence-1" as const, components: { edgeSupport: null, sampleSeparation: null, residual: null, coverage: null, consistency: null }, aggregate: null, note: "" },
    gates: [],
    resolved: true,
    warnings: [],
  };
  batch.candidates = [kept];
  const raster = { width: 4, height: 4, data: new Uint8ClampedArray(64) };
  const next = remeasureBatch(batch, new Map([["a", raster]]));
  assert.equal(next.candidates.find((candidate) => candidate.sourceId === "b")?.id, "kept-b");
  const stale = createRevision(null, revision);
  stale.boundaries[0].sensitivity = 90;
  batch.revisions = [revision, stale];
  batch.activeRevisionId = stale.id;
  const dropped = remeasureBatch(batch, new Map([["a", raster]]));
  const replacement = dropped.candidates.find((candidate) => candidate.sourceId === "b");
  assert.equal(replacement?.resolved, false);
  assert.match(replacement?.warnings[0] ?? "", /not decoded/);
});

test("a measured candidate is not labeled as an unmeasured guide", () => {
  const batch = emptyBatch();
  const revision = createRevision("ready", null);
  revision.aspect = { mode: "known", widthOverHeight: 0.7, longEdgePx: 0, note: "known" };
  const boundaryId = primaryBoundary(revision).id;
  const source = {
    id: "ready",
    filename: "ready.png",
    sha256: "c".repeat(64),
    byteLength: 4,
    width: 20,
    height: 30,
    exifOrientation: 1,
    orientationMapping: "exif-1",
    viewTurns: 0 as const,
    orientationPipeline: "scriptorium-orient-2",
    importOrder: 1,
  };
  const quad = [
    { x: 2, y: 2 },
    { x: 16, y: 2 },
    { x: 16, y: 26 },
    { x: 2, y: 26 },
  ];
  const score = {
    version: "scriptorium-evidence-1" as const,
    components: { edgeSupport: 0.91, sampleSeparation: 0.4, residual: 0.8, coverage: 1, consistency: 1 },
    aggregate: 0.8,
    note: "",
  };
  const passGate = (id: string, level: "mandatory" | "review" = "mandatory") => ({ id, level, pass: true, detail: `${id} holds` });
  const measured = {
    id: "measured",
    sourceId: source.id,
    boundaryId,
    profileRevisionId: revision.id,
    pass: 3,
    corners: quad,
    userAdjusted: false,
    homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    inverseHomography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    aspectProvenance: "known" as const,
    referenceSize: { width: 70, height: 100 },
    canvas: { width: 70, height: 100, x0: 0, y0: 0 },
    coverage: 1,
    contour: null,
    cornerRadiusPx: null,
    score,
    gates: [passGate("geometry-valid"), passGate("mapping-valid"), passGate("aspect-set"), passGate("coverage", "review"), passGate("evidence", "review"), passGate("edge-support", "review")],
    resolved: true,
    warnings: [],
  };
  const evidence = {
    id: "ev",
    sourceId: source.id,
    boundaryId,
    pass: 1,
    profileRevisionId: revision.id,
    corners: quad,
    support: { top: 0.9, right: 0.92, bottom: 0.91, left: 0.9 },
    score,
    confident: true,
  };
  batch.sources = [
    source,
    { ...source, id: "aside", filename: "aside.png", importOrder: 2 },
    { ...source, id: "open", filename: "open.png", importOrder: 3 },
  ];
  batch.revisions = [revision];
  batch.activeRevisionId = revision.id;
  batch.exclusions = ["aside"];
  batch.candidates = [
    measured,
    { ...measured, id: "open-c", sourceId: "open", corners: quad, score: { ...score, components: { ...score.components, edgeSupport: null } }, gates: [{ id: "geometry-valid", level: "mandatory", pass: false, detail: "No quadrilateral was measured on this photograph." }] },
  ];
  batch.evidence = [evidence as never];
  const activeBoundaryId = null;
  const resolvedBoundary = activeBoundaryId ?? primaryBoundary(revision).id;
  const candidate = latestCandidate(batch, source.id, resolvedBoundary);
  assert.ok(candidate);
  const shown = evidenceForCandidate(batch, candidate!);
  assert.equal(shown?.pass, 1);
  assert.equal(observationKind(candidate, shown, false), "measured");
  assert.equal(observationKind({ ...candidate!, score: { ...score, components: { ...score.components, edgeSupport: null } } }, null, false), "guide");
  assert.equal(
    observationKind(
      { ...candidate!, score: { ...score, components: { ...score.components, edgeSupport: 0 } }, gates: [{ id: "edge-support", level: "review", pass: false, detail: "bottom support 0.00" }] },
      null,
      false,
    ),
    "uncertain",
  );
  assert.equal(observationKind(candidate, shown, true), "manual");
  assert.equal(photoStatus(batch, source.id, false), "ready");
  assert.equal(photoStatus(batch, "aside", false), "excluded");
  assert.equal(photoStatus(batch, source.id, true), "stale");
  assert.equal(photoStatus(batch, "open", false), "attention");
  const groups = exceptionGroups(batch);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].sourceIds.length, 1);
  assert.ok(groups[0].details.some((detail) => detail.includes("quadrilateral")));
});

test("the loupe stays wide while a corner travels and leans in once it is held", () => {
  const moving = stepLoupe({ zoom: 0.8, opacity: 1 }, { holding: true, stillFor: 0, dt: 200, reduceMotion: false });
  assert.ok(moving.zoom < 0.8);
  const held = stepLoupe({ zoom: 0, opacity: 1 }, { holding: true, stillFor: 400, dt: 420, reduceMotion: false });
  assert.ok(held.zoom > 0.5);
  const wide = loupeGeometry(0, 0.06, 4000);
  const tight = loupeGeometry(1, 0.06, 4000);
  assert.equal(tight.size, wide.size * 2);
  assert.ok(tight.sourceSpan < wide.sourceSpan);
});

function fabricCard(width: number, height: number): { raster: Raster; quad: Quad } {
  const data = new Uint8ClampedArray(width * height * 4);
  const x0 = Math.round(width * 0.16);
  const y0 = Math.round(height * 0.1);
  const x1 = Math.round(width * 0.84);
  const y1 = Math.round(height * 0.9);
  const margin = Math.max(8, Math.round(width * 0.035));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const weave = ((x * 17 + y * 11) % 19) - 9;
      const inside = x >= x0 && x < x1 && y >= y0 && y < y1;
      const border = inside && (x < x0 + margin || y < y0 + margin || x >= x1 - margin || y >= y1 - margin);
      const ink = inside && !border && (x + y) % 7 < 3;
      let r = 26 + weave;
      let g = 30 + weave;
      let b = 38 + weave;
      if (inside && border) {
        r = 238;
        g = 234;
        b = 226;
      } else if (ink) {
        r = 18;
        g = 18;
        b = 18;
      } else if (inside) {
        r = 246;
        g = 244;
        b = 238;
      }
      if (!inside && x >= x1 && x < x1 + 14) {
        r -= 12;
        g -= 12;
        b -= 12;
      }
      const offset = (y * width + x) * 4;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = 255;
    }
  }
  return {
    raster: { width, height, data },
    quad: [
      { x: x0, y: y0 },
      { x: x1 - 1, y: y0 },
      { x: x1 - 1, y: y1 - 1 },
      { x: x0, y: y1 - 1 },
    ],
  };
}

test("a missing quadrilateral is not scored as a zero residual or a shared color sample", () => {
  const raster = { width: 40, height: 60, data: new Uint8ClampedArray(40 * 60 * 4) };
  const { batch } = batchFor("missing.png", raster, null, blankAspect());
  const revision = batch.revisions[0];
  revision.boundaries[0].insideSamples = [{ id: "in", x: 1, y: 1, r: 20, g: 20, b: 20, patch: 2 }];
  revision.boundaries[0].outsideSamples = [{ id: "out", x: 2, y: 2, r: 42, g: 31, b: 28, patch: 2 }];
  const built = buildCandidate({
    source: batch.sources[0],
    raster,
    revision,
    corners: null,
    userAdjusted: false,
    userConfirmed: false,
    pass: 1,
    detection: null,
  });
  assert.equal(built.candidate.score.aggregate, null);
  assert.equal(built.candidate.score.components.edgeSupport, null);
  assert.equal(built.candidate.score.components.residual, null);
  assert.match(built.evidence.edgeReasons.top, /not measured/);
  assert.doesNotMatch(built.evidence.edgeReasons.top, /0\.0 px/);
  const geometry = built.candidate.gates.find((gate) => gate.id === "geometry-valid");
  assert.match(geometry?.detail ?? "", /No quadrilateral was measured/);
  assert.equal(geometry?.detail.includes("self-intersecting"), false);
  const finding = findingModel({
    boundaries: revision.boundaries,
    activeBoundaryId: revision.boundaries[0].id,
    expectation: revision.expectation,
    confirmed: false,
    hasQuad: false,
    evidence: built.evidence,
  });
  assert.match(finding.edges[0]?.label ?? "", /not measured/);
});

test("a white-bordered card on textured cloth is found without a known aspect ratio", async () => {
  const { raster, quad } = fabricCard(720, 960);
  const params = { sensitivity: 28, colorTolerance: 24, insideSamples: [], outsideSamples: [], orientationTurns: 0 as const };
  const found = await detectReporting(raster, params, async () => {});
  assert.ok(found.corners, found.warnings.join(" "));
  const error = quadMeanError(found.corners, quad);
  assert.ok(error.median <= 12, `median ${error.median} max ${error.max}`);
  const sameThread = found.corners;
  const worker = await detectInWorker(raster, params, async () => {});
  assert.ok(worker.corners, worker.warnings.join(" "));
  const drift = quadMeanError(worker.corners, sameThread);
  assert.ok(drift.median <= 1.5, `worker drifted ${drift.median}`);
});

test("camera-scale search still lands on the card after downscaling", async () => {
  const { raster, quad } = fabricCard(1400, 1860);
  const found = await detectReporting(raster, {
    sensitivity: 28,
    colorTolerance: 24,
    insideSamples: [],
    outsideSamples: [],
    orientationTurns: 0,
  }, async () => {});
  assert.ok(found.corners, found.warnings.join(" "));
  const error = quadMeanError(found.corners, quad);
  assert.ok(error.median <= 24, `median ${error.median} max ${error.max}`);
  assert.ok(Math.max(...(found.support ?? [0])) > 0.2);
});




