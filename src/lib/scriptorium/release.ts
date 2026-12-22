/**
 * Authoritative release of the running page.
 * Four integers, compared numerically: MAJOR.MINOR.PATCH.REVISION.
 * The value is compiled into this module. A cached page shows its own build,
 * not a version advertised by a later server file.
 */

export const SCRIPTORIUM_VERSION = "1.0.0.12";

export type ReleaseParts = {
  major: number;
  minor: number;
  patch: number;
  revision: number;
};

const FOUR_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const LEGACY_MAJOR = /^(0|[1-9]\d*)$/;

/** Parse a four-part release. A legacy single integer migrates as MAJOR.0.0.0. */
export function parseRelease(value: string): ReleaseParts | null {
  const text = value.trim().replace(/^v/i, "");
  const four = FOUR_PART.exec(text);
  if (four) {
    return { major: Number(four[1]), minor: Number(four[2]), patch: Number(four[3]), revision: Number(four[4]) };
  }
  const legacy = LEGACY_MAJOR.exec(text);
  if (legacy) return { major: Number(legacy[1]), minor: 0, patch: 0, revision: 0 };
  return null;
}

export function formatRelease(parts: ReleaseParts): string {
  return `${parts.major}.${parts.minor}.${parts.patch}.${parts.revision}`;
}

/** Negative when `a` is older than `b`. */
export function compareRelease(a: ReleaseParts, b: ReleaseParts): number {
  const keys = ["major", "minor", "patch", "revision"] as const;
  for (const key of keys) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  return 0;
}

export type ReleaseIdentity = {
  version: string;
  label: string;
  sha: string;
  dirty: boolean;
};

function envValue(name: string): string {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  return String(env?.[name] ?? "").trim();
}

/** Commit identity injected at build time. Empty when git could not be read. Never invented. */
export function readBuildIdentity(): { sha: string; dirty: boolean } {
  const sha = envValue("VITE_SCRIPTORIUM_BUILD_SHA");
  const valid = /^[0-9a-f]{7,40}$/i.test(sha) ? sha : "";
  const dirtyFlag = envValue("VITE_SCRIPTORIUM_BUILD_DIRTY");
  return { sha: valid, dirty: dirtyFlag === "1" || dirtyFlag === "true" };
}

export function releaseIdentity(identity: { sha?: string; dirty?: boolean } = readBuildIdentity()): ReleaseIdentity {
  const parsed = parseRelease(SCRIPTORIUM_VERSION);
  if (!parsed) throw new Error(`SCRIPTORIUM_VERSION is not a four-part release: ${SCRIPTORIUM_VERSION}`);
  const version = formatRelease(parsed);
  const sha = String(identity.sha ?? "").trim();
  const short = /^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7) : "";
  const dirty = Boolean(identity.dirty);
  let label = `v${version}`;
  if (short) label += ` · ${short}`;
  if (dirty) label += " · local";
  return { version, label, sha: short ? sha : "", dirty };
}

export function releaseLabel(): string {
  return releaseIdentity().label;
}

/**
 * Never reload a running job. There is no separate version endpoint:
 * refreshing loads whatever bundle this page already has.
 */
export function refreshOffer(input: { jobActive: boolean }): { automatic: false; offer: boolean; reason: string } {
  if (input.jobActive) {
    return {
      automatic: false,
      offer: false,
      reason: "A job is running. Refresh stays withheld so saved work is not interrupted.",
    };
  }
  return {
    automatic: false,
    offer: true,
    reason: "No job is running. Refresh reloads this page's own bundled release.",
  };
}
