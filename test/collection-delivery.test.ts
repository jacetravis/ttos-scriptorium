import assert from "node:assert/strict";
import test from "node:test";
import { oversizedRasterMessage, storedRasterSize } from "../src/lib/scriptorium/io.ts";
import { prepareOpaquePadding } from "../src/lib/scriptorium/canvas-padding.ts";
import { defaultOutputPolicy, normalizeOutputPolicy, pixelPolicyKey } from "../src/lib/scriptorium/output-policy.ts";
import {
  collectionDeliveryDecision,
  deckLimitDecision,
  encodeDeckRaster,
  formatBytes,
  planArchiveSplits,
  summarizeDeliveries,
  THRESHOLD_PROFILES,
  TTOS_CURRENT,
} from "../src/lib/scriptorium/threshold.ts";
import type { Raster } from "../src/lib/scriptorium/types.ts";

const REPORTED_BYTES = 557_153_882;

test("a stored deck package becomes future-ready and does not change pixels", () => {
  const future = normalizeOutputPolicy({ ...defaultOutputPolicy(), package: "deck", fidelity: "threshold", thresholdProfile: "standard" });
  assert.equal(future.package, "future");
  assert.equal(normalizeOutputPolicy({ package: "current" }).package, "current");
  assert.equal(normalizeOutputPolicy({ package: "studio" }).package, "studio");
  const back = normalizeOutputPolicy({ sharedBackSourceId: "source-back", package: "future" });
  assert.equal(back.sharedBackSourceId, "source-back");
  assert.equal(pixelPolicyKey(back), pixelPolicyKey(normalizeOutputPolicy({ package: "studio" })));
  assert.equal(pixelPolicyKey(normalizeOutputPolicy({ package: "current" })), pixelPolicyKey(normalizeOutputPolicy({ package: "future" })));
});

test("79 images above 160 MB stay finishable and are not described as a failed extraction", () => {
  const future = collectionDeliveryDecision("future", 79, REPORTED_BYTES);
  const current = collectionDeliveryDecision("current", 79, REPORTED_BYTES);
  assert.equal(future.finish, true);
  assert.equal(current.finish, true);
  assert.equal(future.compatible, false);
  assert.equal(current.compatible, false);
  assert.match(current.reason, /557\.2 MB/);
  assert.match(current.reason, /160\.0 MB/);
  assert.doesNotMatch(current.reason, /557153882/);
  assert.match(formatBytes(REPORTED_BYTES), /557\.2 MB/);
  const legacy = deckLimitDecision(79, REPORTED_BYTES);
  assert.equal(legacy.blocked, true);
  assert.match(legacy.alternative, /not reduced/);
  assert.match(legacy.alternative, /not dropped/);
  assert.match(legacy.alternative, /Scriptorium archive/);
  assert.equal(collectionDeliveryDecision("future", 20, 50_000_000).compatible, true);
  assert.equal(collectionDeliveryDecision("current", 201, 1_000).compatible, false);
});

test("an ordered split stays under the importer limit without dropping or reordering images", () => {
  const each = Math.round(REPORTED_BYTES / 79);
  const items = Array.from({ length: 79 }, (_, index) => ({ filename: `${String(index + 1).padStart(3, "0")}-card.jpg`, bytes: each }));
  const parts = planArchiveSplits(items, TTOS_CURRENT.maxUnpackedBytes);
  assert.ok(parts.length > 1);
  assert.deepEqual(parts.flatMap((part) => part.filenames), items.map((item) => item.filename));
  for (const part of parts) {
    assert.equal(part.withinLimit, true);
    assert.ok(part.bytes <= TTOS_CURRENT.maxUnpackedBytes);
  }
  const huge = planArchiveSplits([{ filename: "001-large.png", bytes: TTOS_CURRENT.maxUnpackedBytes + 5 }], TTOS_CURRENT.maxUnpackedBytes);
  assert.equal(huge.length, 1);
  assert.equal(huge[0].withinLimit, false);
  assert.match(huge[0].filenames[0], /001-large/);
});

test("the encoding summary separates JPEG and PNG instead of assuming one format", () => {
  const summary = summarizeDeliveries([
    { filename: "001-a.jpg", format: "jpeg", byteLength: 638_000, width: 1474, height: 2560, withinPreferredBudget: false, note: "kept", census: null },
    { filename: "002-b.png", format: "png", byteLength: 5_630_000, width: 1474, height: 2560, withinPreferredBudget: null, note: "Transparency inside the extracted photograph was kept.", census: null },
    { filename: "003-c.png", format: "png", byteLength: 5_630_000, width: 1474, height: 2560, withinPreferredBudget: null, note: "Transparency inside the extracted photograph was kept.", census: null },
  ]);
  assert.equal(summary.jpegImages, 1);
  assert.equal(summary.pngImages, 2);
  assert.equal(summary.jpegBytes, 638_000);
  assert.equal(summary.pngBytes, 11_260_000);
  assert.equal(summary.overBudget, 1);
  assert.equal(summary.largest?.filename, "002-b.png");
  assert.equal(summary.pngReasons.length, 1);
  assert.match(summary.prose, /1 JPEG/);
  assert.match(summary.prose, /2 PNG/);
  assert.match(summary.prose, /MB/);
});

test("a camera-sized JPEG is refused from its header before a bitmap exists", () => {
  const width = 9504;
  const height = 6336;
  const bytes = new Uint8Array(32);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xc0;
  bytes[4] = 0;
  bytes[5] = 11;
  bytes[6] = 8;
  bytes[7] = height >> 8;
  bytes[8] = height & 255;
  bytes[9] = width >> 8;
  bytes[10] = width & 255;
  bytes[11] = 3;
  const size = storedRasterSize(bytes);
  assert.deepEqual(size, { width, height });
  const message = oversizedRasterMessage(size?.width ?? 0, size?.height ?? 0);
  assert.match(message ?? "", /9504×6336/);
  assert.match(message ?? "", /not opened/);
  assert.equal(oversizedRasterMessage(1474, 2560), null);
});

test("artificial edge rows can be JPEG and a hole inside the photograph stays PNG", async () => {
  const width = 8;
  const height = 6;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const edge = y === 0 || y === height - 1;
      data[index] = edge ? 0 : 20 + x;
      data[index + 1] = edge ? 0 : 40;
      data[index + 2] = edge ? 0 : 60;
      data[index + 3] = edge ? 0 : 255;
    }
  }
  const raster: Raster = { width, height, data };
  const placement = { x: 0, y: 1, width, height: height - 2 };
  const prepared = prepareOpaquePadding(raster, { policy: "neutral", placement });
  assert.equal(prepared.census.artificialPadding, width * 2);
  assert.equal(prepared.census.contentTransparency, 0);
  assert.equal(prepared.encode, "jpeg");
  const encoded = await encodeDeckRaster(raster, THRESHOLD_PROFILES.standard, "001-edge.jpg", undefined, { policy: "neutral", placement });
  assert.equal(encoded.format, "jpeg");
  assert.equal(encoded.census?.artificialPadding, width * 2);
  const holeIndex = (2 * width + 3) * 4;
  data[holeIndex + 3] = 120;
  const hole = await encodeDeckRaster({ width, height, data }, THRESHOLD_PROFILES.standard, "001-hole.jpg", undefined, { policy: "neutral", placement });
  assert.equal(hole.format, "png");
  assert.ok((hole.census?.contentTransparency ?? 0) > 0);
  assert.match(hole.note, /not filled|inside the extracted photograph/i);
});
