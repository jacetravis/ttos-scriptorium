import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PNG } from "pngjs";
import { detectOuterBoundary, measureEdges } from "../src/lib/scriptorium/detect.ts";
import { executeFrozenPlan } from "../src/lib/scriptorium/execute.ts";
import {
  applyH,
  canonicalizeQuad,
  estimateRectangleAspect,
  isSelfIntersecting,
  quadToRect,
  screenToSource,
} from "../src/lib/scriptorium/geometry.ts";
import { applyOrientation, outputFilename, quadMeanError, sanitizeZipName, sha256Hex, sourceId, zipStore } from "../src/lib/scriptorium/io.ts";
import {
  activeRevision,
  analyzeBatch,
  blankAspect,
  createRevision,
  emptyBatch,
  knownAspect,
  remeasureBatch,
  tryFreeze,
} from "../src/lib/scriptorium/plan.ts";
import { resetTelemetry, telemetry } from "../src/lib/scriptorium/resample.ts";
import type { Quad, Raster } from "../src/lib/scriptorium/types.ts";

const root = "/workspace/fixtures/scriptorium";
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

test("analysis passes write no corrected pixels and do not resample", () => {
  resetTelemetry();
  const { raster } = load("01_clear.png");
  const before = checksum(raster);
  const { batch, id } = batchFor("photo.png", raster, quadOf("01_clear.png"), knownAspect(480, 720));
  const rasters = new Map([[id, raster]]);
  const once = analyzeBatch(batch, rasters, 1, false);
  assert.equal(once.passesRun, 1);
  assert.equal(telemetry.finalResamples, 0);
  assert.equal(telemetry.previewResamples, 0);
  assert.equal(checksum(raster), before);
  const thrice = analyzeBatch(once.batch, rasters, 3, false);
  assert.equal(thrice.passesRun, 3);
  assert.equal(thrice.batch.passesCompleted, 3);
  assert.equal(telemetry.finalResamples, 0);
  const ten = analyzeBatch(thrice.batch, rasters, 10, false);
  assert.equal(ten.passesRun, 10);
  assert.equal(telemetry.finalResamples, 0);
  assert.equal(checksum(raster), before);
  const early = analyzeBatch(batch, rasters, 10, true);
  assert.ok(early.passesRun < 10);
  assert.match(early.stopReport ?? "", /0\.01/);
  assert.match(early.stopReport ?? "", /0\.5/);
  assert.equal(telemetry.finalResamples, 0);
});

test("validated records still produce no output until execution", async () => {
  resetTelemetry();
  const { raster } = load("01_clear.png");
  const { batch, id } = batchFor("01_clear.png", raster, quadOf("01_clear.png"), knownAspect(480, 720));
  const analyzed = analyzeBatch(batch, new Map([[id, raster]]), 1, false).batch;
  const candidate = analyzed.candidates.find((item) => item.sourceId === id);
  assert.ok(candidate?.resolved, candidate?.gates.map((g) => `${g.id}:${g.pass}`).join(" "));
  assert.equal(analyzed.exports.length, 0);
  assert.equal(analyzed.frozen, null);
  assert.equal(telemetry.finalResamples, 0);
});

test("offsets do not move the reference corners", () => {
  const { raster } = load("01_clear.png");
  const corners = quadOf("01_clear.png");
  const { batch, id } = batchFor("01_clear.png", raster, corners, knownAspect(480, 720));
  const analyzed = analyzeBatch(batch, new Map([[id, raster]]), 1, false).batch;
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
  const analyzed = analyzeBatch(batch, new Map([[id, raster]]), 1, false).batch;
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

test("clipped geometry cannot be strict and does not invent missing pixels", async () => {
  resetTelemetry();
  const { raster } = load("05_clipped.png");
  const hash = "b".repeat(64);
  const { batch, id } = batchFor("05_clipped.png", raster, quadOf("05_clipped.png"), knownAspect(480, 720));
  batch.sources[0].sha256 = hash;
  const analyzed = analyzeBatch(batch, new Map([[id, raster]]), 1, false).batch;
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

test("best effort still refuses a self-intersecting quadrilateral", () => {
  const { raster } = load("01_clear.png");
  const bow: Quad = [
    { x: 80, y: 80 },
    { x: 700, y: 800 },
    { x: 700, y: 120 },
    { x: 120, y: 900 },
  ];
  const { batch, id } = batchFor("01_clear.png", raster, bow, knownAspect(2, 3));
  const analyzed = analyzeBatch(batch, new Map([[id, raster]]), 1, false).batch;
  const effort = tryFreeze(analyzed, "best-effort");
  assert.equal(effort.ok, false);
  assert.match(effort.ok ? "" : effort.reason, /invalid geometry|self-intersecting|degenerate|No valid/i);
});

test("duplicate filenames get distinct collision-safe output names", () => {
  const a = outputFilename("Card.PNG", sourceId("abc123abc123abcd", 1), "corrected-master");
  const b = outputFilename("Card.PNG", sourceId("abc123abc123abcd", 2), "corrected-master");
  assert.notEqual(a, b);
  assert.equal(sanitizeZipName("../../etc/passwd"), "passwd");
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
  const plan = readFileSync("/workspace/src/lib/scriptorium/plan.ts", "utf8");
  const detect = readFileSync("/workspace/src/lib/scriptorium/detect.ts", "utf8");
  assert.equal(/resample/.test(plan), false);
  assert.equal(/resample/.test(detect), false);
  assert.equal(/opacity/.test(detect), false);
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

test("ledger snapshots do not contain pixel buffers", () => {
  const { raster } = load("01_clear.png");
  const { batch, id } = batchFor("01_clear.png", raster, quadOf("01_clear.png"), knownAspect(2, 3));
  const analyzed = analyzeBatch(batch, new Map([[id, raster]]), 1, false).batch;
  const json = JSON.stringify(analyzed);
  assert.equal(json.includes("data:image"), false);
  assert.equal(/"data":\[/.test(json), false);
  assert.ok(json.length < 2_000_000);
});
