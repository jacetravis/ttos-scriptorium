import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PNG } from "pngjs";
import { applyH } from "../src/lib/scriptorium/geometry.ts";
import { sha256Hex, sourceId } from "../src/lib/scriptorium/io.ts";
import { analyzeBatch, createRevision, emptyBatch, knownAspect, tryFreeze } from "../src/lib/scriptorium/plan.ts";
import { resampleMaster, resetTelemetry, telemetry } from "../src/lib/scriptorium/resample.ts";
import { executeFrozenPlan } from "../src/lib/scriptorium/execute.ts";
import { workspaceStorageKeys } from "../src/lib/scriptorium/session.ts";
import { migrateOperatingMode } from "../src/lib/scriptorium/auto-prepare.ts";
import {
  OUTPUT_EDGE_LIMIT,
  assertEncodableFormat,
  defaultOutputPolicy,
  detailLabel,
  diagnosticOutputPolicy,
  interpretSavePicker,
  isIdentityOutput,
  linearRetention,
  normalizeOutputPolicy,
  photographedSpan,
  pixelPolicyKey,
  planOutputs,
  preCropEstimate,
  preparationFraction,
  presentationMode,
  retrySavePlan,
  retargetSource,
  savePickerSupported,
  writeVerifiedBlob,
  type OutputPolicy,
} from "../src/lib/scriptorium/output-policy.ts";
import type { FrozenSource, Quad, Raster } from "../src/lib/scriptorium/types.ts";

const root = "fixtures/scriptorium";

function load(file: string): { raster: Raster; bytes: Buffer } {
  const bytes = readFileSync(`${root}/${file}`);
  const png = PNG.sync.read(bytes);
  return { raster: { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) }, bytes };
}

function quadOf(file: string): Quad {
  const truth = JSON.parse(readFileSync(`${root}/ground_truth.json`, "utf8")) as {
    fixtures: Array<{ file: string; boundaries: Record<string, { projected_virtual_corners: number[][] }> }>;
  };
  const fixture = truth.fixtures.find((item) => item.file === file);
  if (!fixture) throw new Error(file);
  return fixture.boundaries.B1.projected_virtual_corners.map((point) => ({ x: point[0], y: point[1] })) as Quad;
}

function policy(patch: Partial<OutputPolicy> = {}): OutputPolicy {
  return normalizeOutputPolicy({ ...defaultOutputPolicy(), ...patch });
}

test("8K-class object extent is kept and a partial object is not enlarged to the frame", () => {
  const frame = photographedSpan([
    { x: 0, y: 0 },
    { x: 7680, y: 0 },
    { x: 7680, y: 4320 },
    { x: 0, y: 4320 },
  ]);
  const object = photographedSpan([
    { x: 640, y: 360 },
    { x: 7040, y: 400 },
    { x: 7000, y: 3960 },
    { x: 680, y: 3900 },
  ]);
  assert.ok(object.width > 4096 && object.width < 7680, `object ${object.width}`);
  assert.ok(object.height > 3000 && object.height < 4320);
  assert.ok(object.width < frame.width);
  const planned = planOutputs([{ sourceId: "object", width: object.width, height: object.height }], defaultOutputPolicy());
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  assert.ok(planned.outputs[0].canvas.width > 4096);
  assert.notEqual(planned.outputs[0].canvas.width, 2048);
  assert.notEqual(planned.outputs[0].canvas.width, 4096);
  assert.ok(planned.outputs[0].canvas.width < 7680);
  assert.match(planned.note, /Nothing is enlarged|not capped at 2048/i);
  const partial = photographedSpan([
    { x: 2000, y: 1000 },
    { x: 4000, y: 1000 },
    { x: 4000, y: 3000 },
    { x: 2000, y: 3000 },
  ]);
  assert.ok(Math.abs(partial.width - 2000) < 2);
  assert.ok(Math.abs(partial.height - 2000) < 2);
  const partPlan = planOutputs([{ sourceId: "part", width: partial.width, height: partial.height }], defaultOutputPolicy());
  assert.equal(partPlan.ok, true);
  if (!partPlan.ok) return;
  assert.equal(partPlan.outputs[0].canvas.width, partial.width);
  assert.notEqual(partPlan.outputs[0].canvas.width, 7680);
});

test("individual sizes differ and similar proportions can share a size without stretching", () => {
  const individual = planOutputs(
    [
      { sourceId: "a", width: 1000, height: 1500 },
      { sourceId: "b", width: 800, height: 1200 },
    ],
    defaultOutputPolicy(),
  );
  assert.equal(individual.ok, true);
  if (!individual.ok) return;
  assert.equal(individual.outputs[0].canvas.width, 1000);
  assert.equal(individual.outputs[1].canvas.width, 800);
  const uniform = planOutputs(
    [
      { sourceId: "a", width: 1000, height: 1500 },
      { sourceId: "b", width: 980, height: 1470 },
    ],
    policy({ dimensions: "uniform" }),
  );
  assert.equal(uniform.ok, true);
  if (!uniform.ok) return;
  assert.equal(uniform.outputs[0].canvas.width, uniform.outputs[1].canvas.width);
  assert.equal(uniform.outputs[0].canvas.height, uniform.outputs[1].canvas.height);
  assert.ok(uniform.outputs.every((item) => item.canvas.width <= 980 && item.canvas.height <= 1470));
  assert.ok(uniform.outputs.every((item) => !item.padded));
  const mixed = planOutputs(
    [
      { sourceId: "tall", width: 1000, height: 1500 },
      { sourceId: "wide", width: 1500, height: 1000 },
    ],
    policy({ dimensions: "uniform" }),
  );
  assert.equal(mixed.ok, true);
  if (!mixed.ok) return;
  assert.ok(mixed.outputs.every((item) => item.padded));
  assert.equal(mixed.outputs[0].canvas.width, mixed.outputs[1].canvas.width);
  assert.equal(mixed.outputs[0].canvas.height, mixed.outputs[1].canvas.height);
  const tall = mixed.outputs.find((item) => item.sourceId === "tall");
  const wide = mixed.outputs.find((item) => item.sourceId === "wide");
  assert.equal(tall?.content.width, 1000);
  assert.equal(tall?.content.height, 1500);
  assert.equal(wide?.content.width, 1500);
  assert.equal(wide?.content.height, 1000);
  assert.match(mixed.note, /transparent/);
  const grouped = planOutputs(
    [
      { sourceId: "a", width: 1000, height: 1500 },
      { sourceId: "b", width: 900, height: 1350 },
      { sourceId: "c", width: 1500, height: 1000 },
    ],
    policy({ dimensions: "grouped" }),
  );
  assert.equal(grouped.ok, true);
  if (!grouped.ok) return;
  const groups = new Set(grouped.outputs.map((item) => item.group));
  assert.equal(groups.size, 2);
  assert.notEqual(grouped.outputs.find((item) => item.sourceId === "a")?.canvas.width, grouped.outputs.find((item) => item.sourceId === "c")?.canvas.width);
});

test("optimization strength is monotonic through the published knots and is not a quality percentage", () => {
  assert.equal(linearRetention(0), 1);
  assert.ok(Math.abs(linearRetention(25) - 0.83) < 1e-9);
  assert.ok(Math.abs(linearRetention(50) - 0.67) < 1e-9);
  assert.ok(Math.abs(linearRetention(75) - 0.5) < 1e-9);
  assert.ok(Math.abs(linearRetention(100) - 0.33) < 1e-9);
  let previous = linearRetention(0);
  for (let strength = 1; strength <= 100; strength++) {
    const next = linearRetention(strength);
    assert.ok(next <= previous + 1e-9, `${strength}`);
    previous = next;
  }
  const estimate = preCropEstimate(7680, 4320, 50);
  assert.equal(estimate.preCrop, true);
  assert.equal(estimate.width, Math.round(7680 * 0.67));
  assert.equal(estimate.height, Math.round(4320 * 0.67));
  assert.match(estimate.note, /pre-crop/i);
  assert.match(estimate.note, /8K/);
  assert.match(detailLabel(50), /Balanced/);
  assert.doesNotMatch(detailLabel(50), /% quality|quality percentage/i);
  const reduced = planOutputs([{ sourceId: "a", width: 1000, height: 500 }], policy({ fidelity: "optimized", strength: 50 }));
  const smaller = planOutputs([{ sourceId: "a", width: 1000, height: 500 }], policy({ fidelity: "optimized", strength: 100 }));
  assert.equal(reduced.ok && smaller.ok, true);
  if (!reduced.ok || !smaller.ok) return;
  assert.ok(smaller.outputs[0].canvas.width < reduced.outputs[0].canvas.width);
  assert.equal(reduced.outputs[0].canvas.height / reduced.outputs[0].canvas.width, 0.5);
});

test("an edge above the explicit limit is refused instead of clamped", () => {
  const refused = planOutputs([{ sourceId: "huge", width: 9000, height: 4000 }], defaultOutputPolicy());
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.match(refused.reason, new RegExp(String(OUTPUT_EDGE_LIMIT)));
  assert.match(refused.alternative, /not reduced silently/i);
  assert.equal(OUTPUT_EDGE_LIMIT > 4096, true);
});

test("output policy does not change detection and identity freeze leaves the mapping alone", async () => {
  const { raster } = load("01_clear.png");
  const aspect = knownAspect(480, 720);
  aspect.longEdgePx = 720;
  const revision = createRevision(null, null);
  revision.aspect = aspect;
  const batch = emptyBatch();
  const id = sourceId("a".repeat(64), 1);
  batch.sources.push({
    id,
    filename: "photo.png",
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
  batch.revisions = [revision];
  batch.activeRevisionId = revision.id;
  batch.anchors[id] = { quad: quadOf("01_clear.png"), confirmed: true, userAdjusted: true };
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const before = JSON.stringify(analyzed.candidates.map((item) => item.score));
  const fingerprint = analyzed.detectionFingerprint;
  const native = tryFreeze(analyzed, "strict");
  const optimized = tryFreeze(analyzed, "strict", { outputPolicy: policy({ fidelity: "optimized", strength: 100, filename: "other.zip" }) });
  assert.equal(native.ok && optimized.ok, true);
  if (!native.ok || !optimized.ok) return;
  assert.equal(JSON.stringify(optimized.batch.candidates.map((item) => item.score)), before);
  assert.equal(optimized.batch.detectionFingerprint, fingerprint);
  assert.equal(optimized.batch.candidates, analyzed.candidates);
  assert.equal(native.batch.frozen?.sources[0].outputPlacement, undefined);
  assert.equal(native.batch.frozen?.sources[0].canvas.width, 480);
  assert.ok((optimized.batch.frozen?.sources[0].canvas.width ?? 999) < 480);
  assert.equal(optimized.batch.frozen?.sources[0].uncertain, false);
  assert.equal(pixelPolicyKey(policy({ filename: "a.zip" })), pixelPolicyKey(policy({ filename: "b.zip" })));
  assert.notEqual(pixelPolicyKey(defaultOutputPolicy()), pixelPolicyKey(policy({ fidelity: "optimized", strength: 50 })));
  assert.equal(isIdentityOutput(defaultOutputPolicy()), true);
  assert.equal(isIdentityOutput(policy({ fidelity: "optimized", strength: 0 })), false);
});

test("optimized extraction is one resample, a real PNG, and padding stays transparent", async () => {
  resetTelemetry();
  const { raster, bytes } = load("01_clear.png");
  const hash = await sha256Hex(bytes);
  const aspect = knownAspect(480, 720);
  aspect.longEdgePx = 720;
  const revision = createRevision(null, null);
  revision.aspect = aspect;
  const batch = emptyBatch();
  const id = sourceId("b".repeat(64), 1);
  batch.sources.push({
    id,
    filename: "photo.png",
    sha256: hash,
    byteLength: bytes.byteLength,
    width: raster.width,
    height: raster.height,
    exifOrientation: 1,
    orientationMapping: "exif-1",
    viewTurns: 0,
    orientationPipeline: "scriptorium-orient-2",
    importOrder: 1,
  });
  batch.revisions = [revision];
  batch.activeRevisionId = revision.id;
  batch.anchors[id] = { quad: quadOf("01_clear.png"), confirmed: true, userAdjusted: true };
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const frozen = tryFreeze(analyzed, "strict", { outputPolicy: policy({ fidelity: "optimized", strength: 100 }) });
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  assert.equal(telemetry.finalResamples, 0);
  const executed = await executeFrozenPlan(
    frozen.batch.frozen!,
    new Map([[id, { raster, filename: "photo.png", sha256: hash }]]),
    (image) => {
      const png = new PNG({ width: image.width, height: image.height });
      png.data.set(image.data);
      return PNG.sync.write(png);
    },
  );
  assert.equal(executed.finalResamples, 1);
  assert.equal(telemetry.finalResamples, 1);
  const output = executed.outputs[0];
  assert.equal(output.width, frozen.batch.frozen?.sources[0].canvas.width);
  assert.equal(output.height, frozen.batch.frozen?.sources[0].canvas.height);
  assert.ok(output.width < 480 && output.height < 720);
  assert.equal(output.pngBytes[0], 0x89);
  assert.equal(output.pngBytes[1], 0x50);
  assert.equal(output.pngBytes[2], 0x4e);
  assert.equal(output.pngBytes[3], 0x47);
  assert.equal(output.uncertain, false);
  const decoded = PNG.sync.read(Buffer.from(output.pngBytes));
  assert.equal(decoded.width, output.width);
  assert.equal(decoded.height, output.height);
  const jpeg = assertEncodableFormat("jpeg");
  const webp = assertEncodableFormat("webp");
  assert.equal(jpeg.ok, true);
  if (jpeg.ok) assert.equal(jpeg.format, "jpeg");
  assert.equal(webp.ok, false);
  if (!webp.ok) assert.match(webp.reason, /WebP/);
  assert.equal(assertEncodableFormat("png").ok, true);

  const source: FrozenSource = {
    sourceId: "pad",
    sha256: "c".repeat(64),
    candidateId: "c",
    corners: [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0, y: 4 },
    ],
    homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    inverseHomography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    canvas: { width: 4, height: 4, x0: 0, y0: 0 },
    contourPolicy: "rectangular",
    contour: null,
    warnings: [],
    uncertain: false,
  };
  const placed = retargetSource(source, {
    sourceId: "pad",
    native: { width: 4, height: 4 },
    content: { x: 2, y: 2, width: 4, height: 4 },
    canvas: { width: 8, height: 8 },
    scale: 1,
    padded: true,
    group: "padded",
  });
  const paint = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < paint.length; i += 4) {
    paint[i] = 200;
    paint[i + 3] = 255;
  }
  const sampled = resampleMaster({
    source: { width: 4, height: 4, data: paint },
    inverseHomography: placed.inverseHomography,
    canvas: placed.canvas,
    mode: "preview",
    contour: null,
    content: placed.outputPlacement,
  });
  const at = (x: number, y: number) => sampled.data[(y * sampled.width + x) * 4 + 3];
  assert.equal(at(0, 0), 0);
  assert.ok(at(3, 3) > 0);
  const center = applyH(placed.inverseHomography, { x: 4, y: 4 });
  assert.ok(Math.abs(center.x - 2) < 0.2, `${center.x}`);
  assert.ok(Math.abs(center.y - 2) < 0.2, `${center.y}`);
});

test("save cancellation, failure, fallback, and a second save do not pretend or re-extract", async () => {
  assert.equal(savePickerSupported({ isSecureContext: true, showSaveFilePicker: () => undefined }), true);
  assert.equal(savePickerSupported({ isSecureContext: false, showSaveFilePicker: () => undefined }), false);
  assert.equal(savePickerSupported({ isSecureContext: true }), false);
  const cancelled = await interpretSavePicker(() => Promise.reject(Object.assign(new Error("nope"), { name: "AbortError" })));
  assert.equal(cancelled.ok, false);
  if (!cancelled.ok) {
    assert.equal(cancelled.reason, "cancelled");
    assert.match(cancelled.detail, /did not start/i);
  }
  const failed = await writeVerifiedBlob(new Blob(["zip"]), {
    createWritable: async () => {
      throw new Error("disk full");
    },
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.match(failed.detail, /disk full|Extraction was not repeated/);
  assert.equal(retrySavePlan(true), "reuse-staged");
  assert.equal(retrySavePlan(false), "needs-export");
  const css = readFileSync("src/components/studio-shell.css", "utf8");
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /data-motion="static"/);
  assert.equal(presentationMode({ reduced: true, hidden: false }), "static");
  assert.equal(presentationMode({ reduced: false, hidden: true }), "static");
  assert.equal(presentationMode({ reduced: false, hidden: false }), "animated");
});

test("preparation progress stays below ready until the collection is ready, and preferences survive the workspace key list", () => {
  for (const stage of ["discover", "measure", "collective", "recover", "validate", "finished"] as const) {
    assert.ok(preparationFraction(stage, 1, false) < 1, stage);
  }
  assert.equal(preparationFraction("validate", 1, true), 1);
  assert.ok(preparationFraction("validate", 1, false, true) > preparationFraction("collective", 1, false, false) * 0);
  let overall = 0;
  const events: Array<{ stage: string; overall: number; ready: boolean }> = [];
  const push = (stage: "discover" | "measure" | "collective" | "recover" | "validate" | "finished", fraction: number, ready: boolean) => {
    overall = ready ? 1 : Math.min(0.99, Math.max(overall, preparationFraction(stage, fraction, false)));
    events.push({ stage, overall, ready });
  };
  push("discover", 0.4, false);
  push("measure", 1, false);
  push("collective", 0.5, false);
  push("recover", 1, false);
  push("validate", 1, false);
  push("finished", 1, false);
  assert.ok(events.every((event) => event.overall < 1 && event.ready === false));
  push("finished", 1, true);
  assert.equal(events.at(-1)?.overall, 1);
  assert.equal(events.at(-1)?.ready, true);
  const keys = workspaceStorageKeys(["ledger", "bytes:a", "output-policy", "profile:one", "auth-session"]);
  assert.equal(keys.includes("output-policy"), false);
  assert.equal(keys.includes("ledger"), true);
  assert.equal(migrateOperatingMode({ sourceCount: 3 }), "advanced");
  assert.equal(normalizeOutputPolicy({ fidelity: "optimized", strength: 50, filename: " My:File " }).format, "png");
  assert.match(normalizeOutputPolicy({ filename: "My File" }).filename, /\.zip$/);
});

test("the diagnostic archive is the only output policy", () => {
  const policy = diagnosticOutputPolicy();
  assert.equal(policy.package, "reliquary");
  assert.equal(policy.fidelity, "threshold");
  assert.equal(policy.thresholdProfile, "standard");
  assert.equal(policy.dimensions, "grouped");
  assert.equal(policy.includeOriginals, false);
  assert.equal(policy.filename, "scriptorium-diagnostic.zip");
  assert.equal(policy.sharedBackSourceId, null);
});
