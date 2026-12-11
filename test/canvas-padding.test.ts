import assert from "node:assert/strict";
import test from "node:test";
import { censusTransparency, fillAuthorizedPadding, INSPECTED_STANDARD_EXPORT, NEUTRAL_PADDING_HEX, prepareOpaquePadding } from "../src/lib/scriptorium/canvas-padding.ts";
import { sha256Hex } from "../src/lib/scriptorium/io.ts";
import { decodeBaselineJpeg, jpegFrameSize, jpegSignature, meanAbsRgb } from "../src/lib/scriptorium/jpeg-baseline.ts";
import { decodeStraightPng } from "../src/lib/scriptorium/png-straight.ts";
import { normalizeOutputPolicy, pixelPolicyKey } from "../src/lib/scriptorium/output-policy.ts";
import { encodeDeckRaster, estimateCollectionSize, THRESHOLD_PROFILES } from "../src/lib/scriptorium/threshold.ts";
import type { Raster } from "../src/lib/scriptorium/types.ts";

const PLACEMENT = INSPECTED_STANDARD_EXPORT.placement;

function paintPlaced(width: number, height: number, placement: { x: number; y: number; width: number; height: number }, hole?: { x: number; y: number }): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const inside = x + 0.5 >= placement.x && y + 0.5 >= placement.y && x + 0.5 < placement.x + placement.width && y + 0.5 < placement.y + placement.height;
      if (!inside || (hole && hole.x === x && hole.y === y)) continue;
      data[offset] = Math.round((x / Math.max(1, width - 1)) * 180) + 20;
      data[offset + 1] = Math.round((y / Math.max(1, height - 1)) * 140) + 30;
      data[offset + 2] = 90;
      data[offset + 3] = 255;
    }
  }
  return { width, height, data };
}

test("the inspected pad is 2948 artificial pixels and nothing inside the photograph", () => {
  const { width, height } = INSPECTED_STANDARD_EXPORT;
  const raster = paintPlaced(width, height, PLACEMENT);
  const census = censusTransparency(raster, PLACEMENT, { contourPolicy: "rectangular", layerCount: 0 });
  assert.equal(census.artificialPadding, INSPECTED_STANDARD_EXPORT.transparentPixelsEach);
  assert.equal(census.artificialPadding, width * 2);
  assert.equal(census.blockedPadding, 0);
  assert.equal(census.contentTransparency, 0);
  assert.equal(census.contour, 0);
  assert.equal(census.layers, 0);
  assert.equal(census.missingCoverage, 0);
  const filled = fillAuthorizedPadding(raster, PLACEMENT, { r: 255, g: 255, b: 255 });
  assert.equal(raster.data[3], 0);
  assert.equal(filled.data[0], 255);
  assert.equal(filled.data[3], 255);
  const content = (1 * width + 4) * 4;
  assert.equal(filled.data[content], raster.data[content]);
  assert.equal(filled.data[content + 3], 255);
  const hole = paintPlaced(width, height, PLACEMENT, { x: 20, y: 40 });
  const guarded = censusTransparency(hole, PLACEMENT);
  assert.equal(guarded.artificialPadding, width * 2);
  assert.equal(guarded.missingCoverage, 1);
  const untouched = fillAuthorizedPadding(hole, PLACEMENT, { r: 255, g: 255, b: 255 });
  const holeOffset = (40 * width + 20) * 4;
  assert.equal(untouched.data[holeOffset + 3], 0);
});

test("authorized neutral padding allows JPEG at 1474×2560 without cropping or a second resample", async () => {
  const { width, height } = INSPECTED_STANDARD_EXPORT;
  const raster = paintPlaced(width, height, PLACEMENT);
  const before = raster.data[3];
  const delivery = await encodeDeckRaster(raster, THRESHOLD_PROFILES.standard, "001-card.jpg", undefined, {
    policy: "neutral",
    placement: PLACEMENT,
    contourPolicy: "rectangular",
    layerCount: 0,
  });
  assert.equal(before, 0);
  assert.equal(raster.data[3], 0);
  assert.equal(delivery.format, "jpeg");
  assert.equal(delivery.width, width);
  assert.equal(delivery.height, height);
  assert.notEqual(delivery.height, PLACEMENT.height);
  assert.equal(jpegSignature(delivery.bytes), true);
  const frame = jpegFrameSize(delivery.bytes);
  assert.equal(frame.width, 1474);
  assert.equal(frame.height, 2560);
  assert.equal(delivery.sha256, await sha256Hex(delivery.bytes));
  assert.match(delivery.sha256, /^[a-f0-9]{64}$/);
  assert.equal(delivery.chroma, "4:4:4");
  assert.ok((delivery.meanAbs ?? 99) <= 8);
  assert.match(delivery.note, /neutral white \(#ffffff\)/);
  assert.match(delivery.note, /not resampled/);
  const decoded = decodeBaselineJpeg(delivery.bytes);
  assert.ok(meanAbsRgb(fillAuthorizedPadding(raster, PLACEMENT, { r: 255, g: 255, b: 255 }), decoded) <= 8);
  let paddingError = 0;
  for (let x = 0; x < width; x += 40) {
    const offset = x * 4;
    paddingError += Math.abs(decoded.data[offset] - 255) + Math.abs(decoded.data[offset + 1] - 255) + Math.abs(decoded.data[offset + 2] - 255);
  }
  assert.ok(paddingError / ((width / 40) * 3) < 12);
});

test("genuine transparency, contours, layers, and missing samples stay PNG", async () => {
  const placement = { x: 0, y: 1, width: 8, height: 4 };
  const hole = paintPlaced(8, 6, placement, { x: 3, y: 2 });
  const kept = await encodeDeckRaster(hole, THRESHOLD_PROFILES.compact, "001-hole.jpg", undefined, {
    policy: "neutral",
    placement,
    contourPolicy: "rectangular",
  });
  assert.equal(kept.format, "png");
  assert.equal(kept.filename.endsWith(".png"), true);
  assert.match(kept.note, /no source sample|not invented/);
  const decoded = await decodeStraightPng(kept.bytes);
  assert.equal(decoded.data[(2 * 8 + 3) * 4 + 3], 0);
  assert.equal(decoded.data[3], 0);
  const contour = paintPlaced(8, 6, placement, { x: 2, y: 2 });
  const contoured = prepareOpaquePadding(contour, { policy: "neutral", placement, contourPolicy: "preserve-contour" });
  assert.equal(contoured.encode, "png");
  assert.match(contoured.note, /Contour preservation/);
  const layered = prepareOpaquePadding(contour, { policy: "neutral", placement, layerCount: 1 });
  assert.equal(layered.encode, "png");
  assert.match(layered.note, /not lossy-encoded/);
  const preserved = await encodeDeckRaster(paintPlaced(8, 6, placement), THRESHOLD_PROFILES.legacy, "001-pad.jpg", undefined, {
    policy: "preserve",
    placement,
  });
  assert.equal(preserved.format, "png");
  assert.match(preserved.note, /remained lossless PNG/);
  const colored = await encodeDeckRaster(paintPlaced(8, 6, placement), THRESHOLD_PROFILES.legacy, "001-pad.jpg", undefined, {
    policy: "color",
    color: "#203040",
    placement,
  });
  assert.equal(colored.format, "jpeg");
  assert.match(colored.note, /#203040/);
  const view = decodeBaselineJpeg(colored.bytes);
  assert.ok(Math.abs(view.data[0] - 0x20) <= 8);
  assert.ok(Math.abs(view.data[1] - 0x30) <= 8);
  assert.ok(Math.abs(view.data[2] - 0x40) <= 8);
  const unauthorized = await encodeDeckRaster(hole, THRESHOLD_PROFILES.compact, "001-clear.png");
  assert.equal(unauthorized.format, "png");
  assert.match(unauthorized.note, /JPEG background was not invented/);
});

test("padding policy does not change the resample key, and observed bytes replace the target guess", () => {
  const neutral = normalizeOutputPolicy({ fidelity: "threshold", thresholdProfile: "standard", thresholdPadding: "neutral" });
  const preserve = normalizeOutputPolicy({ fidelity: "threshold", thresholdProfile: "standard", thresholdPadding: "preserve" });
  const colored = normalizeOutputPolicy({ fidelity: "threshold", thresholdProfile: "standard", thresholdPadding: "color", thresholdPaddingColor: "#ABCDEF" });
  const invalid = normalizeOutputPolicy({ fidelity: "threshold", thresholdPadding: "color", thresholdPaddingColor: "blue" });
  assert.equal(neutral.thresholdPadding, "neutral");
  assert.equal(neutral.thresholdPaddingColor, NEUTRAL_PADDING_HEX);
  assert.equal(neutral.padding, "transparent");
  assert.equal(pixelPolicyKey(neutral), pixelPolicyKey(preserve));
  assert.equal(pixelPolicyKey(neutral), pixelPolicyKey(colored));
  assert.equal(colored.thresholdPadding, "color");
  assert.equal(colored.thresholdPaddingColor, "#abcdef");
  assert.equal(invalid.thresholdPadding, "neutral");
  const guess = estimateCollectionSize([{ width: 1474, height: 2560 }], "standard");
  assert.equal(guess.estimate, true);
  assert.equal(guess.observed, false);
  assert.match(guess.note, /37\.76/);
  assert.match(guess.note, /targets, not limits/);
  const measured = estimateCollectionSize([{ width: 10, height: 10 }, { width: 10, height: 10 }], "legacy", [120_000, 80_000]);
  assert.equal(measured.observed, true);
  assert.equal(measured.estimate, false);
  assert.equal(measured.bytes, 200_000);
  assert.match(measured.note, /Not a new resample/);
});
