import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compareRelease as guardCompare, parseRelease as guardParse } from "../scripts/check-release.mjs";
import {
  SCRIPTORIUM_VERSION,
  compareRelease,
  formatRelease,
  parseRelease,
  refreshOffer,
  releaseIdentity,
  releaseLabel,
} from "../src/lib/scriptorium/release.ts";

test("legacy v1 migrates to four parts and the guard agrees", () => {
  const legacy = parseRelease("1");
  const current = parseRelease(SCRIPTORIUM_VERSION);
  assert.ok(legacy);
  assert.ok(current);
  assert.deepEqual(legacy, { major: 1, minor: 0, patch: 0, revision: 0 });
  assert.equal(formatRelease(current), "1.0.0.7");
  assert.equal(SCRIPTORIUM_VERSION, "1.0.0.7");
  assert.equal(compareRelease(legacy, current), -1);
  assert.equal(compareRelease(current, current), 0);
  assert.equal(guardCompare(guardParse("1"), guardParse("1.0.0.2")), -1);
  assert.equal(guardParse("1.2"), null);
  assert.equal(parseRelease("01.0.0.1"), null);
});

test("the label uses a real sha only and marks a dirty local build", () => {
  assert.equal(releaseIdentity({ sha: "", dirty: false }).label, "v1.0.0.7");
  assert.equal(releaseIdentity({ sha: "latest", dirty: false }).label, "v1.0.0.7");
  assert.equal(releaseIdentity({ sha: "bbba1f84daa3552a8808d87fd1bce150fee9e76a", dirty: false }).label, "v1.0.0.7 · bbba1f8");
  assert.equal(releaseIdentity({ sha: "bbba1f84daa3552a8808d87fd1bce150fee9e76a", dirty: true }).label, "v1.0.0.7 · bbba1f8 · local");
  assert.equal(releaseLabel().startsWith("v1.0.0.7"), true);
  assert.equal(releaseLabel().includes("undefined"), false);
});

test("refresh stays manual and is withheld during active work", () => {
  const running = refreshOffer({ jobActive: true });
  const idle = refreshOffer({ jobActive: false });
  assert.equal(running.automatic, false);
  assert.equal(running.offer, false);
  assert.equal(idle.automatic, false);
  assert.equal(idle.offer, true);
});

test("the bundled version is shown on choice, automatic, advanced and boot views", () => {
  const choice = readFileSync(new URL("../src/components/automatic-shell.tsx", import.meta.url), "utf8");
  const advanced = readFileSync(new URL("../src/components/studio-shell.tsx", import.meta.url), "utf8");
  const boot = readFileSync(new URL("../src/components/workbench.tsx", import.meta.url), "utf8");
  assert.match(choice, /function ModeChoice[\s\S]*?data-release=\{SCRIPTORIUM_VERSION\}/);
  assert.match(choice, /function AutomaticShell[\s\S]*<footer[\s\S]*?data-release=\{SCRIPTORIUM_VERSION\}/);
  assert.match(advanced, /inspect&&<p className="ss-version" data-release=\{SCRIPTORIUM_VERSION\}/);
  assert.match(advanced, /<footer className="ss-footer"><p className="ss-version" data-release=\{SCRIPTORIUM_VERSION\}/);
  assert.match(boot, /Opening workspace[\s\S]*data-release=\{SCRIPTORIUM_VERSION\}/);
  assert.equal(choice.includes("fetch(") && choice.includes("SCRIPTORIUM_VERSION"), false);
});
