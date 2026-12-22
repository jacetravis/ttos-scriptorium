import assert from "node:assert/strict";
import test from "node:test";
import { encodeJpegForBudget } from "../src/lib/scriptorium/jpeg-baseline.ts";
import { assessShadow, photographicShadow } from "../src/lib/scriptorium/shadow-pass.ts";
import { encodeDeckRaster, THRESHOLD_PROFILES } from "../src/lib/scriptorium/threshold.ts";
import type { Raster } from "../src/lib/scriptorium/types.ts";

function solid(width: number, height: number, paint: (x: number, y: number, data: Uint8ClampedArray, offset: number) => void): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) paint(x, y, data, (y * width + x) * 4);
  }
  return { width, height, data };
}

test("the enhancement gate rejects protected, clipped, shifted, and oversized edits", () => {
  const image = (values: number[], alpha = 255) => ({ width: 1, height: 1, data: Uint8Array.of(...values, alpha) });
  const before = image([30, 40, 50]);
  const mask = Uint8Array.of(1);
  assert.equal(assessShadow(before, image([32, 42, 52]), mask).previewEligible, true);
  assert.equal(assessShadow(before, image([32, 42, 52]), Uint8Array.of(0)).reason, "protected");
  assert.equal(assessShadow(before, image([32, 42, 52], 100), mask).reason, "alpha");
  assert.equal(assessShadow(before, image([0, 42, 52]), mask).reason, "clipping");
  assert.equal(assessShadow(before, image([38, 40, 50]), mask).reason, "color-shift");
  assert.equal(assessShadow(before, image([43, 53, 63]), mask).reason, "change-budget");
  assert.equal(assessShadow(before, before, mask).reason, "input");
  assert.equal(assessShadow(before, { ...image([32, 42, 52]), width: 2 }, mask).reason, "geometry");
});

test("a flat field can take a bounded preview and a mild gradient stays inside the gate", () => {
  const flat = solid(24, 24, (_x, _y, data, offset) => {
    data[offset] = 96;
    data[offset + 1] = 96;
    data[offset + 2] = 96;
    data[offset + 3] = 255;
  });
  const flatReport = photographicShadow(flat);
  assert.equal(flatReport.packaged, "original");
  assert.equal(flatReport.previewEligible, true);
  const graded = solid(24, 24, (x, _y, data, offset) => {
    const tone = 80 + x;
    data[offset] = tone;
    data[offset + 1] = tone;
    data[offset + 2] = tone;
    data[offset + 3] = 255;
  });
  const gradedReport = photographicShadow(graded);
  assert.equal(gradedReport.previewEligible, true);
  assert.ok((gradedReport.peak ?? 0) <= 12);
  assert.ok((gradedReport.mean ?? 0) <= 4);
});

test("glare, an empty frame, calibration color, and gold are left alone", () => {
  const mixed = solid(24, 24, (x, y, data, offset) => {
    let tone = 100;
    if (x < 4 && y < 4) tone = 250;
    data[offset] = tone;
    data[offset + 1] = tone;
    data[offset + 2] = tone;
    data[offset + 3] = 255;
  });
  const before = mixed.data.slice();
  const glare = photographicShadow(mixed);
  assert.equal(glare.glare, true);
  assert.equal(mixed.data[0], before[0]);
  const empty = solid(8, 8, (_x, _y, data, offset) => {
    data[offset + 3] = 0;
  });
  assert.equal(photographicShadow(empty).reason, "empty-frame");
  const chart = solid(24, 24, (x, y, data, offset) => {
    if (x > 16 && y > 16) {
      data[offset] = 210;
      data[offset + 1] = 20;
      data[offset + 2] = 20;
    } else if (x < 4 && y < 4) {
      data[offset] = 180;
      data[offset + 1] = 140;
      data[offset + 2] = 40;
    } else {
      data[offset] = 90;
      data[offset + 1] = 92;
      data[offset + 2] = 88;
    }
    data[offset + 3] = 255;
  });
  const original = chart.data.slice();
  photographicShadow(chart);
  const red = (17 * 24 + 17) * 4;
  const gold = 0;
  assert.equal(chart.data[red], original[red]);
  assert.equal(chart.data[gold], original[gold]);
  assert.equal(chart.data[gold + 1], original[gold + 1]);
});

test("a cancelled preview is not a result", () => {
  const raster = solid(8, 8, (_x, _y, data, offset) => {
    data[offset] = 40;
    data[offset + 1] = 40;
    data[offset + 2] = 40;
    data[offset + 3] = 255;
  });
  assert.throws(() => photographicShadow(raster, AbortSignal.abort()), (error: unknown) => error instanceof Error && error.name === "AbortError");
});

test("packaged JPEG bytes are the unenhanced raster", async () => {
  const raster = solid(16, 16, (x, y, data, offset) => {
    const tone = 70 + (x + y) % 17;
    data[offset] = tone;
    data[offset + 1] = tone;
    data[offset + 2] = tone;
    data[offset + 3] = 255;
  });
  const untouched = raster.data.slice();
  const delivery = await encodeDeckRaster(raster, THRESHOLD_PROFILES.standard, "001-card.jpg");
  assert.deepEqual(raster.data, untouched);
  const direct = encodeJpegForBudget(raster, { min: 0, max: 500_000 });
  assert.deepEqual(delivery.bytes, direct.bytes);
  assert.equal(delivery.photographic?.packaged, "original");
});
