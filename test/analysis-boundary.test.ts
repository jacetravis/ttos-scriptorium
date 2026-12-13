import assert from "node:assert/strict";
import test from "node:test";
import { analyzeResamplerBoundary, identifierInCode, resolveModuleSpecifier } from "../src/lib/scriptorium/analysis-boundary.ts";

const EXPLANATION = "Deck import may fill only this artificial padding. It does not resample or fill pixels inside the photograph.";

function virtual(files: Record<string, string>) {
  return (path: string) => files[path] ?? null;
}

test("the explanatory resample sentence is not an engine import", () => {
  const files = {
    "src/lib/scriptorium/plan.ts": `import { applyH } from "./geometry.ts";\nconst note = "${EXPLANATION}";\napplyH();\n// import { resampleMaster } from "./resample.ts"\nconst quoted = 'import { resampleMaster } from "./resample.ts"';\n`,
    "src/lib/scriptorium/geometry.ts": `export function applyH() { return 1; }\n`,
  };
  const report = analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/plan.ts"], read: virtual(files) });
  assert.deepEqual(report.violations, []);
  assert.equal(identifierInCode(files["src/lib/scriptorium/plan.ts"], "resample"), false);
  assert.match(files["src/lib/scriptorium/plan.ts"], /does not resample/);
});

test("a direct resampler import is rejected", () => {
  const files = {
    "src/lib/scriptorium/plan.ts": `import { telemetry } from "./resample.ts";\n`,
    "src/lib/scriptorium/resample.ts": `export const telemetry = {};\nexport function resampleMaster() {}\n`,
  };
  const report = analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/plan.ts"], read: virtual(files) });
  assert.equal(report.violations.some((edge) => edge.kind === "import" && edge.resolved?.endsWith("resample.ts")), true);
});

test("an aliased path and a re-export path are rejected", () => {
  const alias = {
    "src/lib/scriptorium/plan.ts": `import { resampleMaster as paint } from "@/lib/scriptorium/resample.ts";\n`,
    "src/lib/scriptorium/resample.ts": `export function resampleMaster() {}\n`,
  };
  const aliased = analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/plan.ts"], read: virtual(alias) });
  assert.equal(aliased.violations[0]?.kind, "import");
  assert.equal(aliased.violations[0]?.resolved, "src/lib/scriptorium/resample.ts");

  const chain = {
    "src/lib/scriptorium/plan.ts": `import { paint } from "./bridge.ts";\n`,
    "src/lib/scriptorium/bridge.ts": `export { resampleMaster as paint } from "./resample.ts";\n`,
    "src/lib/scriptorium/resample.ts": `export function resampleMaster() {}\n`,
  };
  const reexported = analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/plan.ts"], read: virtual(chain) });
  assert.equal(reexported.violations.some((edge) => edge.kind === "reexport"), true);

  const star = {
    "src/lib/scriptorium/plan.ts": `import { paint } from "./bridge.ts";\n`,
    "src/lib/scriptorium/bridge.ts": `export * from "./resample.ts";\nexport const paint = 1;\n`,
    "src/lib/scriptorium/resample.ts": `export function resampleMaster() {}\n`,
  };
  const starred = analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/plan.ts"], read: virtual(star) });
  assert.equal(starred.violations.some((edge) => edge.kind === "reexport" && edge.from.endsWith("bridge.ts")), true);
});

test("calling the final resampler is rejected and geometry math is not", () => {
  const forbidden = {
    "src/lib/scriptorium/detect.ts": `import { resampleMaster } from "./resample.ts";\nresampleMaster();\nimport { applyH } from "./geometry.ts";\napplyH();\n`,
    "src/lib/scriptorium/resample.ts": `export function resampleMaster() {}\n`,
    "src/lib/scriptorium/geometry.ts": `export function applyH() { return { x: 0, y: 0 }; }\n`,
  };
  const report = analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/detect.ts"], read: virtual(forbidden) });
  assert.equal(report.violations.some((edge) => edge.kind === "invocation" && edge.symbols.includes("resampleMaster")), true);
  assert.equal(report.violations.some((edge) => edge.resolved?.endsWith("geometry.ts")), false);

  const previewMath = {
    "src/lib/scriptorium/calibrate.ts": `import { applyH } from "./geometry.ts";\nconst opacityNote = "opacity is not a detection signal";\napplyH();\n`,
    "src/lib/scriptorium/geometry.ts": `export function applyH() {}\n`,
  };
  const allowed = analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/calibrate.ts"], read: virtual(previewMath) });
  assert.deepEqual(allowed.violations, []);
  assert.equal(identifierInCode(previewMath["src/lib/scriptorium/calibrate.ts"], "opacity"), false);
  assert.equal(identifierInCode("const opacity = 1;", "opacity"), true);
});

test("dynamic import, require, and namespace invocation are rejected", () => {
  const dynamic = {
    "src/lib/scriptorium/auto-prepare.ts": `const engine = await import("./resample.ts");\n`,
  };
  const required = {
    "src/lib/scriptorium/auto-prepare.ts": `const engine = require("./resample.ts");\n`,
  };
  const namespace = {
    "src/lib/scriptorium/auto-prepare.ts": `import * as engine from "./resample.ts";\nengine.resampleMaster();\n`,
    "src/lib/scriptorium/resample.ts": `export function resampleMaster() {}\n`,
  };
  assert.equal(analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/auto-prepare.ts"], read: virtual(dynamic) }).violations[0]?.kind, "dynamic-import");
  assert.equal(analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/auto-prepare.ts"], read: virtual(required) }).violations[0]?.kind, "require");
  const called = analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/auto-prepare.ts"], read: virtual(namespace) });
  assert.equal(called.violations.some((edge) => edge.kind === "invocation"), true);
});

test("a type-only import of the resampler is not a runtime edge", () => {
  const files = {
    "src/lib/scriptorium/plan.ts": `import type { ResampleRequest } from "./resample.ts";\nimport { type ResampleRequest as Again } from "./resample.ts";\n`,
    "src/lib/scriptorium/resample.ts": `export type ResampleRequest = { mode: "final" | "preview" };\n`,
  };
  const report = analyzeResamplerBoundary({ entrypoints: ["src/lib/scriptorium/plan.ts"], read: virtual(files) });
  assert.deepEqual(report.violations, []);
});

test("alias resolution stays inside the repository", () => {
  assert.equal(resolveModuleSpecifier("src/lib/scriptorium/plan.ts", "@/lib/scriptorium/resample.ts"), "src/lib/scriptorium/resample.ts");
  assert.equal(resolveModuleSpecifier("src/lib/scriptorium/plan.ts", "./geometry.ts"), "src/lib/scriptorium/geometry.ts");
  assert.equal(resolveModuleSpecifier("src/lib/scriptorium/plan.ts", "node:fs"), null);
});
