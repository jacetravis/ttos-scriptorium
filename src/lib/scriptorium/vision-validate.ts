import { canonicalizeQuad, quadIssues } from "./geometry.ts";
import type { Quad } from "./types.ts";

/** Treat model text as untrusted. Only a finite quadrilateral is even considered. */
export function parseVisionProposal(
  text: string,
  width: number,
  height: number,
): { ok: true; corners: Quad; note: string } | { ok: false; reason: string } {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { ok: false, reason: "Grok did not return a JSON quadrilateral." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return { ok: false, reason: "Grok returned malformed JSON. Nothing was applied." };
  }
  if (!parsed || typeof parsed !== "object") return { ok: false, reason: "Grok returned an unusable payload." };
  const record = parsed as { corners?: unknown; notes?: unknown; note?: unknown };
  const note = typeof record.notes === "string" ? record.notes : typeof record.note === "string" ? record.note : "";
  if (record.corners == null) return { ok: false, reason: note || "Grok did not see a boundary." };
  if (!Array.isArray(record.corners) || record.corners.length !== 4) {
    return { ok: false, reason: "The proposal did not contain four corners." };
  }
  const points = [];
  for (const corner of record.corners) {
    if (!corner || typeof corner !== "object") return { ok: false, reason: "A corner was not an object." };
    const x = Number((corner as { x?: unknown }).x);
    const y = Number((corner as { y?: unknown }).y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: "A corner was not a finite number." };
    const px = x >= 0 && x <= 1.2 ? x * width : x;
    const py = y >= 0 && y <= 1.2 ? y * height : y;
    if (px < -width * 0.25 || py < -height * 0.25 || px > width * 1.25 || py > height * 1.25) {
      return { ok: false, reason: "A proposed corner is outside the image." };
    }
    points.push({ x: px, y: py });
  }
  const quad = canonicalizeQuad(points, 0);
  if (!quad || quadIssues(quad).length) return { ok: false, reason: "The proposal is degenerate or self-intersecting." };
  return { ok: true, corners: quad, note };
}
