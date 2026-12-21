import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseSilhouette } from "../src/lib/scriptorium/reference/silhouette-candidate.mjs";
import { finalizeDiagnosticLedger } from "../src/lib/scriptorium/reference/diagnostic-ledger.mjs";

test("dark-on-light uses inverted value and a blank frame is not a card", () => {
  const width = 360;
  const height = 480;
  const dark = new Uint8Array(width * height * 3).fill(215);
  for (let y = 65; y < 385; y++) {
    for (let x = 85; x < 275; x++) {
      const index = (y * width + x) * 3;
      dark[index] = dark[index + 1] = dark[index + 2] = 25;
    }
  }
  const found = diagnoseSilhouette(dark, width, height, { channels: 3 });
  assert.equal(found.status, "advisory-candidate");
  assert.equal(found.selected.cue, "inverted-value");
  assert.equal(found.attempts.length, 4);
  assert.equal(found.attempts[3].status, "skipped");
  const blank = diagnoseSilhouette(new Uint8Array(width * height * 3).fill(40), width, height, { channels: 3 });
  assert.equal(blank.status, "no-candidate");
  assert.equal(blank.selected, null);
});

test("a missing terminal record is accounted for and is not reported as success", () => {
  const ledger = finalizeDiagnosticLedger(
    [{ sourceId: "src_a", sha256: "ab".repeat(32) }],
    [],
    { runId: "run", appVersion: "1.0.0.8", observedInteractions: { interactiveRequests: 0, manualCornersApplied: 0, userRoleHintsApplied: 0 } },
  );
  assert.equal(ledger.photographCount, 1);
  assert.equal(ledger.photographs[0].outcome, "instrumentation-missing");
  assert.equal(ledger.collectionStatus, "accounted-for-with-ledger-issues");
  assert.equal(ledger.observedInteractions.interactiveRequests, 0);
});
