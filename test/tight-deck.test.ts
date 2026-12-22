import assert from "node:assert/strict";
import test from "node:test";
import { diagnosticOutputPolicy, normalizeOutputPolicy, planOutputs, retargetSource } from "../src/lib/scriptorium/output-policy.ts";
import type { FrozenSource } from "../src/lib/scriptorium/types.ts";

const close = [
  { sourceId: "a", width: 1146, height: 2413 },
  { sourceId: "b", width: 1152, height: 2424 },
  { sourceId: "c", width: 1148, height: 2416 },
];

test("a standard reliquary group shares one unpadded canvas", () => {
  const planned = planOutputs(close, diagnosticOutputPolicy());
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  const first = planned.outputs[0].canvas;
  assert.ok(planned.outputs.every((item) => item.canvas.width === first.width && item.canvas.height === first.height));
  assert.ok(planned.outputs.every((item) => !item.padded && item.content.x === 0 && item.content.y === 0));
  assert.ok(planned.outputs.every((item) => item.content.width === item.canvas.width && item.content.height === item.canvas.height));
  assert.match(planned.note, /artificial margins/);
});

test("individual, archival, and a divergent group keep the earlier placement", () => {
  const individual = planOutputs(close, normalizeOutputPolicy({ ...diagnosticOutputPolicy(), dimensions: "individual" }));
  assert.equal(individual.ok, true);
  if (!individual.ok) return;
  assert.equal(individual.outputs[0].canvas.width, 1146);
  const archival = planOutputs(close, normalizeOutputPolicy({ fidelity: "threshold", thresholdProfile: "archival", dimensions: "grouped", package: "reliquary" }));
  assert.equal(archival.ok, true);
  if (!archival.ok) return;
  assert.ok(archival.outputs.some((item) => item.padded));
  const apart = planOutputs(
    [...close, { sourceId: "tiny", width: 190, height: 400 }],
    diagnosticOutputPolicy(),
  );
  assert.equal(apart.ok, true);
  if (!apart.ok) return;
  assert.ok(apart.outputs.some((item) => item.padded));
});

test("the tight canvas is the single sample placement", () => {
  const planned = planOutputs(close, diagnosticOutputPolicy());
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  const item = planned.outputs[0];
  const source = {
    sourceId: item.sourceId,
    canvas: { width: item.native.width, height: item.native.height, x0: 0, y0: 0 },
    homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    inverseHomography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    layers: [],
  } as unknown as FrozenSource;
  const placed = retargetSource(source, item);
  assert.equal(placed.canvas.width, item.canvas.width);
  assert.equal(placed.canvas.height, item.canvas.height);
  assert.equal(placed.outputPlacement?.width, item.canvas.width);
  assert.equal(placed.outputPlacement?.height, item.canvas.height);
});
