/** Visible release. Bump this when a publish should be distinguishable. */
export const SCRIPTORIUM_VERSION = "1";

export function releaseLabel(): string {
  const sha = String(import.meta.env.VITE_SCRIPTORIUM_BUILD_SHA ?? "").trim();
  const short = /^[0-9a-f]{7,}$/i.test(sha) ? sha.slice(0, 7) : "";
  return short ? `v${SCRIPTORIUM_VERSION} · ${short}` : `v${SCRIPTORIUM_VERSION}`;
}
