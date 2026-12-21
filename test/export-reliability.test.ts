import assert from "node:assert/strict";
import test from "node:test";
import { retainObservationCounts } from "../src/lib/scriptorium/auto-prepare.ts";
import { deliveryRecord, exportFailure } from "../src/lib/scriptorium/batch-export.ts";
import { concatJpeg, decodeBaselineJpeg, encodeBaselineJpeg, encodeJpegForBudget, jpegFrameSize, jpegSignature, meanAbsRgb } from "../src/lib/scriptorium/jpeg-baseline.ts";
import { encodeJpegOffThread } from "../src/lib/scriptorium/jpeg-worker-client.ts";
import { deckFilename, encodeDeckRaster, THRESHOLD_PROFILES } from "../src/lib/scriptorium/threshold.ts";
import type { Raster } from "../src/lib/scriptorium/types.ts";

function paint(width: number, height: number, mode: "gradient" | "mono" | "type" | "grain"): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      let red = 0;
      let green = 0;
      let blue = 0;
      if (mode === "gradient") {
        red = Math.round((x / Math.max(1, width - 1)) * 255);
        green = Math.round((y / Math.max(1, height - 1)) * 180);
        blue = 70;
      } else if (mode === "mono") {
        const value = ((x >> 3) ^ (y >> 3)) & 1 ? 18 : 228;
        red = green = blue = value;
      } else if (mode === "type") {
        const ink = x % 11 < 2 || y % 13 < 2;
        red = green = blue = ink ? 12 : 236;
      } else {
        const noise = (x * 13 + y * 17) & 255;
        red = noise;
        green = (noise * 3) & 255;
        blue = (noise * 7) & 255;
      }
      data[offset] = red;
      data[offset + 1] = green;
      data[offset + 2] = blue;
      data[offset + 3] = 255;
    }
  }
  return { width, height, data };
}

test("a 500000-byte JPEG scan is copied instead of spread into call arguments", () => {
  const header = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  const scan = new Uint8Array(500_000);
  scan[0] = 0x11;
  scan[499_999] = 0x22;
  assert.throws(() => {
    const sink: number[] = [];
    sink.push(...scan);
  }, RangeError);
  const file = concatJpeg(header, scan);
  assert.equal(file.length, header.length + scan.length + 2);
  assert.equal(file[0], 0xff);
  assert.equal(file[1], 0xd8);
  assert.equal(file[header.length], 0x11);
  assert.equal(file[header.length + 499_999], 0x22);
  assert.equal(file[file.length - 2], 0xff);
  assert.equal(file[file.length - 1], 0xd9);
});

test("recovery does not wipe photographs already examined", () => {
  const kept = retainObservationCounts({ analyzed: 20, resolved: 16, examined: 20 }, { analyzed: 0, resolved: 0 });
  assert.equal(kept.analyzed, 20);
  assert.equal(kept.examined, 20);
  assert.equal(kept.resolved, 16);
  const moved = retainObservationCounts(kept, { analyzed: 20, resolved: 18 });
  assert.equal(moved.analyzed, 20);
  assert.equal(moved.resolved, 18);
});

test("export failures name the image and do not invent a completed archive", () => {
  const message = exportFailure(3, 20, "JPEG encoding", "Maximum call stack size exceeded");
  assert.match(message, /JPEG encoding failed while preparing image 3 of 20/);
  assert.match(message, /Maximum call stack size exceeded/);
  assert.doesNotMatch(message, /success|fully validated/i);
});

test("delivery records keep length and checksum, not the encoded buffer", async () => {
  for (const count of [1, 20, 78]) {
    let unpacked = 0;
    const names = new Set<string>();
    for (let index = 0; index < count; index++) {
      const delivery = await encodeDeckRaster(paint(32, 24, "gradient"), THRESHOLD_PROFILES.legacy, deckFilename(index + 1, `card-${index}.jpg`, "jpg"));
      const record = deliveryRecord(delivery);
      unpacked += record.byteLength;
      names.add(record.filename);
      assert.equal(Object.hasOwn(record, "bytes"), false);
      assert.equal(record.byteLength, delivery.bytes.byteLength);
      assert.equal(record.format, "jpeg");
    }
    assert.equal(names.size, count);
    assert.ok(unpacked > 0);
  }
});

test("cancellation is refused before another encode starts", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(async () => encodeJpegOffThread(paint(16, 16, "gradient"), null, controller.signal), (error: unknown) => error instanceof Error && error.name === "AbortError");
});

test("representative long edges encode, decode, and keep their grid", async () => {
  const cases: Array<{ width: number; height: number; mode: "gradient" | "mono" | "type" | "grain"; minBytes: number }> = [
    { width: 480, height: 640, mode: "type", minBytes: 1000 },
    { width: 1066, height: 1600, mode: "mono", minBytes: 8_000 },
    { width: 1474, height: 2560, mode: "gradient", minBytes: 20_000 },
    { width: 3840, height: 640, mode: "gradient", minBytes: 20_000 },
  ];
  for (const item of cases) {
    const source = paint(item.width, item.height, item.mode);
    const bytes = encodeBaselineJpeg(source, 92);
    assert.ok(jpegSignature(bytes), `${item.width} signature`);
    assert.ok(bytes.length >= item.minBytes, `${item.width} produced ${bytes.length} bytes`);
    const frame = jpegFrameSize(bytes);
    assert.equal(frame.width, item.width);
    assert.equal(frame.height, item.height);
    const decoded = decodeBaselineJpeg(bytes);
    assert.ok(meanAbsRgb(source, decoded) <= 8, `${item.width} fidelity`);
    assert.equal(new TextDecoder().decode(bytes).includes("Exif"), false);
  }
});

test("dense texture can exceed half a megabyte without shrinking the raster", () => {
  const source = paint(960, 640, "grain");
  const bytes = encodeBaselineJpeg(source, 92);
  assert.ok(bytes.length > 500_000, `expected a large payload, got ${bytes.length}`);
  const frame = jpegFrameSize(bytes);
  assert.equal(frame.width, 960);
  assert.equal(frame.height, 640);
  const decoded = decodeBaselineJpeg(bytes);
  assert.ok(meanAbsRgb(source, decoded) <= 8);
  const larger = paint(1280, 960, "grain");
  const heavy = encodeBaselineJpeg(larger, 92);
  assert.ok(heavy.length > 1_000_000, `expected a payload above 1 MB, got ${heavy.length}`);
  assert.equal(jpegFrameSize(heavy).width, 1280);
  assert.equal(jpegFrameSize(heavy).height, 960);
});

test("the quality ladder reuses one forward transform and matches a single encode", () => {
  const source = paint(48, 40, "gradient");
  const encoded = encodeJpegForBudget(source, { min: 1, max: 50_000 });
  assert.equal(encoded.chroma, "4:4:4");
  assert.ok(encoded.meanAbs <= 8);
  assert.ok(encoded.attempts.length >= 1);
  assert.equal(encoded.attempts.some((attempt) => attempt.accepted), true);
  const direct = encodeBaselineJpeg(source, encoded.setting);
  assert.deepEqual(direct, encoded.bytes);
});
