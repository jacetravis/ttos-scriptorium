import assert from "node:assert/strict";
import test from "node:test";
import { decodeBaselineJpeg, encodeBaselineJpeg } from "../src/lib/scriptorium/jpeg-baseline.ts";
import { startObservation } from "../src/lib/scriptorium/stall-trace.ts";

test("a worker observation records the stall fields and does not treat them as a failure", () => {
  const watch = startObservation("jpeg", 4);
  watch.markStarted();
  watch.markProgress();
  const observation = watch.finish({ bytes: 1200, attempt: 86, cancelled: false });
  assert.equal(observation.generation, 4);
  assert.equal(observation.attempt, 86);
  assert.equal(observation.bytes, 1200);
  assert.equal(observation.cancelled, false);
  assert.equal(observation.cpuMs, null);
  assert.equal(typeof observation.slow, "boolean");
  assert.ok(observation.queueDelayMs >= 0);
});

test("cancellation is recorded and a slow flag is not implied", () => {
  const watch = startObservation("source", 2);
  const observation = watch.finish({ bytes: 0, attempt: null, cancelled: true });
  assert.equal(observation.cancelled, true);
  assert.equal(observation.slow, false);
  assert.equal(observation.cpuMs, null);
});

test("decoder progress does not change pixels", () => {
  const data = new Uint8ClampedArray(20 * 14 * 4);
  for (let index = 0; index < data.length; index++) data[index] = index % 4 === 3 ? 255 : (index * 17) % 256;
  const bytes = encodeBaselineJpeg({ width: 20, height: 14, data }, 86);
  let seen = 0;
  const withProgress = decodeBaselineJpeg(bytes, () => {
    seen += 1;
  });
  const plain = decodeBaselineJpeg(bytes);
  assert.ok(seen > 0);
  assert.deepEqual(withProgress, plain);
});
