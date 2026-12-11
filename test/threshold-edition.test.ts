import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PNG } from "pngjs";
import { sha256Hex, sourceId } from "../src/lib/scriptorium/io.ts";
import { analyzeBatch, createRevision, emptyBatch, knownAspect, tryFreeze } from "../src/lib/scriptorium/plan.ts";
import { executeFrozenPlan } from "../src/lib/scriptorium/execute.ts";
import { resetTelemetry, telemetry } from "../src/lib/scriptorium/resample.ts";
import { contrastEnergy, decodeBaselineJpeg, encodeJpegForBudget, jpegFrameSize, jpegSignature, meanAbsRgb } from "../src/lib/scriptorium/jpeg-baseline.ts";
import {
  assertEncodableFormat,
  defaultOutputPolicy,
  isIdentityOutput,
  normalizeOutputPolicy,
  pixelPolicyKey,
  planOutputs,
  type OutputPolicy,
} from "../src/lib/scriptorium/output-policy.ts";
import {
  FUTURE_KEEP_NOTE,
  THRESHOLD_PROFILES,
  TTOS_CURRENT,
  capToLongEdge,
  compatibilityNote,
  deckFilename,
  deckLimitDecision,
  encodeDeckRaster,
  estimateCollectionSize,
  rasterHasTransparency,
  refuseDeckPackage,
  webpSupport,
} from "../src/lib/scriptorium/threshold.ts";
import { ZipStream } from "../src/lib/scriptorium/zip-stream.ts";
import type { Quad, Raster } from "../src/lib/scriptorium/types.ts";

const root = "fixtures/scriptorium";

function policy(patch: Partial<OutputPolicy> = {}): OutputPolicy {
  return normalizeOutputPolicy({ ...defaultOutputPolicy(), ...patch });
}

function paint(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = (y * width + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = a;
    }
  }
  return { width, height, data };
}

function artwork(width: number, height: number): Raster {
  return paint(width, height, (x, y) => {
    const edge = x < 3 || y < 3 || x >= width - 3 || y >= height - 3;
    if (edge) return [16, 16, 18, 255];
    if (y % 11 < 2) return [210, 196, 150, 255];
    const t = x / Math.max(1, width - 1);
    return [40 + Math.round(140 * t), 48, 90 + Math.round(80 * (y / height)), 255];
  });
}

test("threshold ceilings never enlarge and keep measured proportions", () => {
  assert.deepEqual(capToLongEdge(400, 220, 640), { width: 400, height: 220 });
  const capped = capToLongEdge(2000, 3000, 640);
  assert.ok(Math.max(capped.width, capped.height) <= 640);
  assert.ok(capped.width < 2000 && capped.height < 3000);
  assert.ok(Math.abs(capped.width / capped.height - 2000 / 3000) < 0.02);
  const odd = capToLongEdge(8, 5, 3);
  assert.ok(Math.max(odd.width, odd.height) <= 3);
  assert.ok(odd.width <= 8 && odd.height <= 5);
  for (const profile of Object.values(THRESHOLD_PROFILES)) {
    const fitted = capToLongEdge(4200, 2800, profile.longEdge);
    if (profile.longEdge) assert.ok(Math.max(fitted.width, fitted.height) <= profile.longEdge);
    else assert.deepEqual(fitted, { width: 4200, height: 2800 });
    assert.ok(fitted.width <= 4200 && fitted.height <= 2800);
  }
});

test("grouped threshold sizes stay inside each proportion and do not share one card shape", () => {
  const grouped = planOutputs(
    [
      { sourceId: "a", width: 2000, height: 3000 },
      { sourceId: "b", width: 1800, height: 2700 },
      { sourceId: "c", width: 3000, height: 2000 },
    ],
    policy({ fidelity: "threshold", thresholdProfile: "legacy", dimensions: "grouped" }),
  );
  assert.equal(grouped.ok, true);
  if (!grouped.ok) return;
  const [a, b, c] = grouped.outputs;
  assert.equal(a.canvas.width, b.canvas.width);
  assert.equal(a.canvas.height, b.canvas.height);
  assert.ok(Math.max(a.canvas.width, a.canvas.height) <= 640);
  assert.ok(Math.max(c.canvas.width, c.canvas.height) <= 640);
  assert.notEqual(a.canvas.width, c.canvas.width);
  assert.ok(Math.abs(a.content.width / a.content.height - 2000 / 3000) < 0.03);
  assert.ok(Math.abs(c.content.width / c.content.height - 3000 / 2000) < 0.03);
  const uniform = planOutputs(
    [
      { sourceId: "a", width: 2000, height: 3000 },
      { sourceId: "c", width: 3000, height: 2000 },
    ],
    policy({ fidelity: "threshold", thresholdProfile: "standard", dimensions: "uniform" }),
  );
  assert.equal(uniform.ok, true);
  if (!uniform.ok) return;
  assert.ok(uniform.outputs.some((item) => item.padded));
  assert.match(uniform.note, /not stretched|transparent/i);
  assert.notEqual(uniform.outputs[0].content.width / uniform.outputs[0].content.height, uniform.outputs[1].content.width / uniform.outputs[1].content.height);
});

test("profiles, packages, and identity stay declarative", () => {
  const legacy = policy({ fidelity: "threshold" });
  assert.equal(legacy.thresholdProfile, "standard");
  assert.equal(legacy.format, "jpeg");
  assert.equal(legacy.package, "studio");
  const archival = policy({ fidelity: "threshold", thresholdProfile: "archival", dimensions: "individual" });
  assert.equal(archival.format, "png");
  assert.equal(isIdentityOutput(archival), true);
  assert.equal(isIdentityOutput(policy({ fidelity: "threshold", thresholdProfile: "archival", dimensions: "grouped" })), false);
  assert.equal(isIdentityOutput(policy({ fidelity: "threshold", thresholdProfile: "legacy", dimensions: "individual" })), false);
  assert.equal(isIdentityOutput(defaultOutputPolicy()), true);
  const aged = normalizeOutputPolicy({ fidelity: "original", dimensions: "individual", strength: 0, includeOriginals: false, filename: "kept.zip" });
  assert.equal(aged.format, "png");
  assert.equal(aged.package, "studio");
  assert.equal(aged.thresholdProfile, null);
  assert.equal(pixelPolicyKey(policy({ package: "deck" })), pixelPolicyKey(policy({ package: "studio" })));
  assert.notEqual(pixelPolicyKey(policy({ fidelity: "threshold", thresholdProfile: "legacy" })), pixelPolicyKey(policy({ fidelity: "threshold", thresholdProfile: "collector" })));
  const jpeg = assertEncodableFormat("jpeg");
  const webp = assertEncodableFormat("webp");
  assert.equal(jpeg.ok, true);
  assert.equal(webp.ok, false);
  assert.equal(webpSupport().available, false);
  if (!webp.ok) assert.match(webp.reason, /WebP/);
  assert.match(compatibilityNote("collector"), new RegExp(FUTURE_KEEP_NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(compatibilityNote("legacy"), /640/);
  assert.doesNotMatch(compatibilityNote("standard"), /preserves the exported high-resolution/i);
  const estimate = estimateCollectionSize([{ width: 2560, height: 1700 }, { width: 2560, height: 1700 }], "standard");
  assert.equal(estimate.estimate, true);
  assert.match(estimate.note, /Estimate/);
  assert.ok(estimate.bytes > 0);
});

test("deck limits and names do not reduce quality to fit", () => {
  const cards = deckLimitDecision(201, null);
  assert.equal(cards.blocked, true);
  assert.match(cards.reason, /200/);
  assert.match(cards.alternative, /Scriptorium archive/);
  assert.match(cards.alternative, /not reduced/);
  assert.match(cards.alternative, /not dropped/);
  const bytes = deckLimitDecision(2, TTOS_CURRENT.maxUnpackedBytes + 1);
  assert.equal(bytes.blocked, true);
  assert.match(bytes.alternative, /not reduced/i);
  const layers = refuseDeckPackage(3, 2, null);
  assert.equal(layers.ok, false);
  if (layers.ok) return;
  assert.match(layers.reason, /not lossy-encoded/);
  assert.match(layers.alternative, /Scriptorium archive/);
  assert.equal(refuseDeckPackage(2, 0, 1000).ok, true);
  assert.equal(deckFilename(1, "Card Face.png", "jpg"), "001-Card_Face.jpg");
  assert.equal(deckFilename(12, "../back.png", "png"), "012-back.png");
});

test("jpeg is verified, transparency stays png, and the byte search does not change the grid", async () => {
  const image = artwork(48, 64);
  const encoded = await encodeDeckRaster(image, THRESHOLD_PROFILES.standard, "001-art.jpg");
  assert.equal(encoded.format, "jpeg");
  assert.equal(jpegSignature(encoded.bytes), true);
  const frame = jpegFrameSize(encoded.bytes);
  assert.equal(frame.width, 48);
  assert.equal(frame.height, 64);
  assert.equal(encoded.chroma, "4:4:4");
  const decoded = decodeBaselineJpeg(encoded.bytes);
  assert.ok(meanAbsRgb(image, decoded) <= 8);
  assert.ok(contrastEnergy(image) < 24 || contrastEnergy(decoded) >= contrastEnergy(image) * 0.7);
  assert.equal(new TextDecoder().decode(encoded.bytes).includes("Exif"), false);
  assert.equal(encoded.bytes.includes(0xff) && encoded.bytes[1] === 0xd8, true);
  const under = encodeJpegForBudget(paint(16, 16, () => [180, 40, 40, 255]), THRESHOLD_PROFILES.legacy.budget ? { min: THRESHOLD_PROFILES.legacy.budget[0], max: THRESHOLD_PROFILES.legacy.budget[1] } : null);
  assert.equal(jpegFrameSize(under.bytes).width, 16);
  assert.equal(jpegFrameSize(under.bytes).height, 16);
  assert.ok(under.bytes.length < (THRESHOLD_PROFILES.legacy.budget?.[0] ?? 1));
  assert.match(under.note, /under the preferred range|without discarding detail/i);
  const over = encodeJpegForBudget(image, { min: 1, max: 80 });
  assert.equal(jpegFrameSize(over.bytes).width, 48);
  assert.equal(jpegFrameSize(over.bytes).height, 64);
  assert.equal(over.withinPreferredBudget, false);
  assert.match(over.note, /exceeded|detail/i);
  const clear = paint(12, 10, (x, y) => [x * 10, y * 12, 80, x === 0 ? 0 : 255]);
  assert.equal(rasterHasTransparency(clear), true);
  const kept = await encodeDeckRaster(clear, THRESHOLD_PROFILES.compact, "001-clear.png");
  assert.equal(kept.format, "png");
  assert.equal(kept.bytes[0], 0x89);
  assert.match(kept.note, /transparency|lossless PNG/i);
  const archival = await encodeDeckRaster(image, THRESHOLD_PROFILES.archival, "001-archive.png");
  assert.equal(archival.format, "png");
  assert.equal(archival.encoderSetting, null);
  assert.match(archival.note, /Archival PNG/);
});

test("a clean deck archive is one image plus a non-image record", async () => {
  const image = artwork(32, 40);
  const delivery = await encodeDeckRaster(image, THRESHOLD_PROFILES.legacy, deckFilename(1, "photo.png", "jpg"));
  const parts: Uint8Array[] = [];
  const zip = new ZipStream({
    write: async (chunk) => { parts.push(chunk); },
    close: async () => {},
    abort: async () => {},
  });
  await zip.add(delivery.filename, delivery.bytes);
  await zip.add("threshold-edition.json", new TextEncoder().encode(JSON.stringify({ schema: "threshold-edition/1", images: [{ sha256: delivery.sha256, bytes: delivery.bytes.length }] })));
  await zip.finish();
  const names: string[] = [];
  const blob = parts.reduce((sum, part) => sum + part.length, 0);
  const bytes = new Uint8Array(blob);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  offset = 0;
  while (offset + 30 < bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    if (view.getUint32(0, true) !== 0x04034b50) break;
    const nameLen = view.getUint16(26, true);
    const extra = view.getUint16(28, true);
    const size = view.getUint32(18, true);
    names.push(new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLen)));
    offset += 30 + nameLen + extra + size;
  }
  assert.deepEqual(names, ["001-photo.jpg", "threshold-edition.json"]);
  assert.equal(names.some((name) => name.endsWith(".png") || name.startsWith("originals/")), false);
});

test("threshold output does not rerun detection, enlarge a measured object, or resample twice", async () => {
  resetTelemetry();
  const file = readFileSync(`${root}/01_clear.png`);
  const png = PNG.sync.read(file);
  const raster: Raster = { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) };
  const hash = await sha256Hex(file);
  const truth = JSON.parse(readFileSync(`${root}/ground_truth.json`, "utf8")) as { fixtures: Array<{ file: string; boundaries: Record<string, { projected_virtual_corners: number[][] }> }> };
  const corners = truth.fixtures.find((item) => item.file === "01_clear.png")!.boundaries.B1.projected_virtual_corners.map((point) => ({ x: point[0], y: point[1] })) as Quad;
  const aspect = knownAspect(480, 720);
  aspect.longEdgePx = 720;
  const revision = createRevision(null, null);
  revision.aspect = aspect;
  const batch = emptyBatch();
  const id = sourceId("c".repeat(64), 1);
  batch.sources.push({
    id,
    filename: "photo.png",
    sha256: hash,
    byteLength: file.byteLength,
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
  batch.anchors[id] = { quad: corners, confirmed: true, userAdjusted: true };
  const analyzed = (await analyzeBatch(batch, new Map([[id, raster]]), 1, false)).batch;
  const before = JSON.stringify(analyzed.candidates.map((item) => item.score));
  const fingerprint = analyzed.detectionFingerprint;
  const frozen = tryFreeze(analyzed, "strict", { outputPolicy: policy({ fidelity: "threshold", thresholdProfile: "legacy", dimensions: "individual" }) });
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  assert.equal(frozen.batch.candidates, analyzed.candidates);
  assert.equal(JSON.stringify(frozen.batch.candidates.map((item) => item.score)), before);
  assert.equal(frozen.batch.detectionFingerprint, fingerprint);
  const source = frozen.batch.frozen!.sources[0];
  assert.equal(source.sha256, hash);
  assert.equal(source.nativeExtent?.width, 480);
  assert.equal(source.nativeExtent?.height, 720);
  assert.ok(source.canvas.width <= 480 && source.canvas.height <= 720);
  assert.ok(Math.max(source.canvas.width, source.canvas.height) <= 640);
  assert.equal(source.uncertain, false);
  assert.match(source.warnings.join(" "), /not enlarged|640/);
  assert.equal(await sha256Hex(file), hash);
  const executed = await executeFrozenPlan(frozen.batch.frozen!, new Map([[id, { raster, filename: "photo.png", sha256: hash }]]), (image) => {
    const out = new PNG({ width: image.width, height: image.height });
    out.data.set(image.data);
    return PNG.sync.write(out);
  });
  assert.equal(executed.finalResamples, 1);
  assert.equal(telemetry.finalResamples, 1);
  assert.equal(executed.outputs[0].width, source.canvas.width);
  assert.equal(executed.outputs[0].height, source.canvas.height);
  const small = planOutputs([{ sourceId: "small", width: 300, height: 180 }], policy({ fidelity: "threshold", thresholdProfile: "legacy", dimensions: "individual" }));
  assert.equal(small.ok, true);
  if (!small.ok) return;
  assert.equal(small.outputs[0].canvas.width, 300);
  assert.equal(small.outputs[0].canvas.height, 180);
});
