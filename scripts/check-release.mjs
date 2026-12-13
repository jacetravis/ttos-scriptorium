#!/usr/bin/env node
/**
 * Fail when application source changes without a newer four-part release.
 * Docs, tests and workflow files may change without a bump.
 * Shallow history is reported and fails closed unless the checkout has a parent.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION_CONST = /export const SCRIPTORIUM_VERSION = "([^"]+)"/;
const FOUR_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const LEGACY_MAJOR = /^(0|[1-9]\d*)$/;

const BUILD_SCRIPTS = new Set([
  "scripts/with-app-env.mjs",
  "scripts/grok-pwa-plugin.mjs",
  "scripts/app-env-plugin.mjs",
  "scripts/migrate.mjs",
  "scripts/preview.mjs",
]);

const APP_FILES = new Set([
  "package.json",
  "package-lock.json",
  "vite.config.ts",
  "tsconfig.json",
  "eslint.config.mjs",
  "vercel.json",
]);

export function parseRelease(value) {
  const text = String(value ?? "").trim().replace(/^v/i, "");
  const four = FOUR_PART.exec(text);
  if (four) {
    return { major: Number(four[1]), minor: Number(four[2]), patch: Number(four[3]), revision: Number(four[4]) };
  }
  const legacy = LEGACY_MAJOR.exec(text);
  if (legacy) return { major: Number(legacy[1]), minor: 0, patch: 0, revision: 0 };
  return null;
}

export function formatRelease(parts) {
  return `${parts.major}.${parts.minor}.${parts.patch}.${parts.revision}`;
}

export function compareRelease(a, b) {
  for (const key of ["major", "minor", "patch", "revision"]) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  return 0;
}

export function readVersionConstant(source) {
  const match = VERSION_CONST.exec(source);
  return match ? match[1] : null;
}

export function isDocsOnlyPath(file) {
  const path = file.replaceAll("\\", "/");
  if (path.startsWith("docs/")) return true;
  if (path.endsWith(".md")) return true;
  if (path.startsWith("test/")) return true;
  if (path.startsWith(".github/")) return true;
  return false;
}

/** True when the path is part of the running application rather than notes or tests. */
export function isAppAffecting(file) {
  const path = file.replaceAll("\\", "/");
  if (!path || isDocsOnlyPath(path)) return false;
  if (path.startsWith("src/") || path.startsWith("public/") || path.startsWith("migrations/")) return true;
  if (APP_FILES.has(path) || BUILD_SCRIPTS.has(path)) return true;
  return false;
}

/**
 * @param {{ baseVersion: string, headVersion: string, files: string[], history: "available" | "unavailable" }} input
 */
export function evaluateReleaseChange(input) {
  const head = parseRelease(input.headVersion);
  if (!head) {
    return { ok: false, code: "invalid-head", message: `Release is not four-part or a legacy major: ${input.headVersion}` };
  }
  if (input.history !== "available") {
    return {
      ok: false,
      code: "history-unavailable",
      message: "Cannot compare the release because the parent commit is not in this checkout. Fetch history and rerun.",
    };
  }
  const base = parseRelease(input.baseVersion) ?? { major: 0, minor: 0, patch: 0, revision: 0 };
  const appFiles = input.files.filter(isAppAffecting);
  if (appFiles.length === 0) {
    return { ok: true, code: "docs-only", message: "No application files changed; the release number may stay.", base: formatRelease(base), head: formatRelease(head) };
  }
  if (compareRelease(head, base) <= 0) {
    return {
      ok: false,
      code: "unchanged",
      message: `Application files changed but the release did not advance (${formatRelease(base)} -> ${formatRelease(head)}).`,
      files: appFiles,
    };
  }
  return { ok: true, code: "bumped", message: `Release ${formatRelease(base)} -> ${formatRelease(head)}.`, files: appFiles };
}

function git(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

export function projectRoot() {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

function resolveBase(cwd) {
  const explicit = process.env.SCRIPTORIUM_RELEASE_BASE || "";
  const before = process.env.GITHUB_EVENT_BEFORE || "";
  const candidates = [explicit, before].filter((sha) => sha && !/^0+$/.test(sha));
  for (const sha of candidates) {
    if (git(cwd, ["cat-file", "-e", `${sha}^{commit}`]).status === 0) return sha;
  }
  if (process.env.GITHUB_EVENT_NAME === "pull_request" && process.env.GITHUB_BASE_REF) {
    const baseRef = `origin/${process.env.GITHUB_BASE_REF}`;
    const merged = git(cwd, ["merge-base", "HEAD", baseRef]);
    if (merged.status === 0 && merged.stdout.trim()) return merged.stdout.trim();
  }
  const parent = git(cwd, ["rev-parse", "--verify", "HEAD^"]);
  if (parent.status === 0 && parent.stdout.trim()) return parent.stdout.trim();
  return null;
}

function versionAt(cwd, sha) {
  if (!sha) return "0.0.0.0";
  const shown = git(cwd, ["show", `${sha}:src/lib/scriptorium/release.ts`]);
  if (shown.status !== 0) return "0.0.0.0";
  return readVersionConstant(shown.stdout) ?? "0.0.0.0";
}

function changedFiles(cwd, base) {
  const diff = git(cwd, ["diff", "--name-only", base, "HEAD"]);
  if (diff.status !== 0) return null;
  return diff.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
}

export function checkWorkingTree(cwd = projectRoot()) {
  const headSource = readFileSync(join(cwd, "src/lib/scriptorium/release.ts"), "utf8");
  const headVersion = readVersionConstant(headSource);
  const base = resolveBase(cwd);
  if (!base) {
    return evaluateReleaseChange({ baseVersion: "0.0.0.0", headVersion: headVersion ?? "", files: [], history: "unavailable" });
  }
  const files = changedFiles(cwd, base);
  if (!files) {
    return { ok: false, code: "history-unavailable", message: `Could not diff ${base}..HEAD.` };
  }
  return evaluateReleaseChange({
    baseVersion: versionAt(cwd, base),
    headVersion: headVersion ?? "",
    files,
    history: "available",
  });
}

function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  return fileURLToPath(import.meta.url) === entry || entry.endsWith("check-release.mjs");
}

if (isMain()) {
  const result = checkWorkingTree();
  const line = result.ok ? result.message : result.message;
  if (result.ok) {
    console.log(line);
    process.exit(0);
  }
  console.error(line);
  if (result.files?.length) console.error(result.files.map((file) => `  ${file}`).join("\n"));
  process.exit(1);
}
