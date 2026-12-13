import assert from "node:assert/strict";
import test from "node:test";
import { evaluateReleaseChange, isAppAffecting, readVersionConstant } from "./check-release.mjs";

test("docs, tests and workflow edits do not require a release bump", () => {
  const result = evaluateReleaseChange({
    baseVersion: "1.0.0.1",
    headVersion: "1.0.0.1",
    files: ["docs/notes.md", "README.md", "test/scriptorium.test.ts", ".github/workflows/check.yml"],
    history: "available",
  });
  assert.equal(result.ok, true);
  assert.equal(result.code, "docs-only");
});

test("an application change with the same release number fails", () => {
  const result = evaluateReleaseChange({
    baseVersion: "1.0.0.1",
    headVersion: "1.0.0.1",
    files: ["src/lib/scriptorium/plan.ts"],
    history: "available",
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "unchanged");
});

test("moving from legacy v1 to 1.0.0.1 is a bump", () => {
  const result = evaluateReleaseChange({
    baseVersion: "1",
    headVersion: "1.0.0.1",
    files: ["src/lib/scriptorium/release.ts", "src/components/automatic-shell.tsx"],
    history: "available",
  });
  assert.equal(result.ok, true);
  assert.equal(result.code, "bumped");
});

test("missing parent history fails closed", () => {
  const result = evaluateReleaseChange({
    baseVersion: "1",
    headVersion: "1.0.0.1",
    files: ["src/lib/scriptorium/release.ts"],
    history: "unavailable",
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "history-unavailable");
});

test("the release constant is read from source and the guard script is not application code", () => {
  assert.equal(readVersionConstant('export const SCRIPTORIUM_VERSION = "1.0.0.1";\n'), "1.0.0.1");
  assert.equal(isAppAffecting("scripts/check-release.mjs"), false);
  assert.equal(isAppAffecting("src/lib/scriptorium/release.ts"), true);
  assert.equal(isAppAffecting("scripts/with-app-env.mjs"), true);
});
