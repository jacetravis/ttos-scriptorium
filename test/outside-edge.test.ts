import assert from "node:assert/strict";
import test from "node:test";
import { protectedStrongAgreement } from "../src/lib/scriptorium/autonomous-diagnostic.ts";
import { preferSupportedEnvelope } from "../src/lib/scriptorium/reference/silhouette-candidate.mjs";

const outer = [[0, 0], [100, 0], [100, 160], [0, 160]];
const inner = [[10, 10], [90, 10], [90, 150], [10, 150]];
const chroma = {
  cue: "chroma",
  advisoryPass: true,
  score: 1,
  maskIoU: 0.99,
  signedSupport: [1, 1, 1, 1],
  contrasts: [80, 80, 80, 80],
  maxNearCandidateCornerSpreadPx: 1,
  quad: inner,
};
const inverted = { ...chroma, cue: "inverted-value", score: 1.2, quad: outer };

test("a supported outer outline replaces a nested chroma outline", () => {
  assert.equal(preferSupportedEnvelope([chroma, inverted], chroma).cue, "inverted-value");
});

test("the outer outline is refused when a support gate fails or a third cue also passes", () => {
  assert.equal(preferSupportedEnvelope([chroma, { ...inverted, contrasts: [10, 80, 80, 80] }], chroma).cue, "chroma");
  assert.equal(preferSupportedEnvelope([chroma, inverted, { ...inverted, cue: "value" }], chroma).cue, "chroma");
  assert.equal(preferSupportedEnvelope([inverted, chroma], inverted).cue, "inverted-value");
  assert.equal(preferSupportedEnvelope([], null), null);
});

test("a strong agreeing outer cue is protected from a later loan", () => {
  const quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const trace = { adopted: false, status: "advisory-candidate", comparison: { iou: 0.99, maxCornerDeltaPx: 1 }, sourceQuad: quad, selectedCue: "value" as const };
  assert.equal(protectedStrongAgreement(trace), true);
  assert.equal(protectedStrongAgreement({ ...trace, selectedCue: "chroma" }), false);
  assert.equal(protectedStrongAgreement({ ...trace, adopted: true }), false);
  assert.equal(protectedStrongAgreement({ ...trace, comparison: { iou: 0.9, maxCornerDeltaPx: 8 } }), false);
});
