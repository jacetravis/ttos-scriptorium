import type { BoundaryDef, BoundaryExpectation, CornerStatus, Evidence } from "./types.ts";
import { EDGE_IDS } from "./types.ts";

const STATUS_LABEL: Record<CornerStatus, string> = {
  empty: "Empty",
  direct: "Measured",
  manual: "Moved by you",
  uncertain: "Uncertain",
  inferred: "Inferred",
  unresolved: "Not found",
  extra: "Extra",
};

const EXPECTATION_LABEL: Record<BoundaryExpectation["mode"], string> = {
  exact: "exactly",
  minimum: "at least",
  discover: "up to",
};

export function readMeter(busy: string): { label: string; done: number | null; total: number | null } {
  const match = busy.match(/^(.*?)(\d+)\s+of\s+(\d+)\s*$/);
  if (!match) return { label: busy, done: null, total: null };
  const total = Number(match[3]);
  const label = match[1].replace(/[\s:—-]+$/, "").trim() || busy;
  return { label, done: Number(match[2]), total: total > 0 ? total : null };
}

type FindingEdge = { id: string; label: string; weak: boolean };

export type FindingModel = {
  title: string;
  edges: FindingEdge[];
  note: string;
};

export function findingModel(input: {
  boundaries: BoundaryDef[];
  activeBoundaryId: string | null;
  expectation: BoundaryExpectation | null;
  confirmed: boolean;
  evidence: Pick<Evidence, "support" | "alternateQuads" | "warnings" | "score"> | null;
  hasQuad: boolean;
}): FindingModel {
  const placed = input.boundaries.filter((boundary) => boundary.enabled && boundary.corners);
  const active = input.boundaries.find((boundary) => boundary.id === input.activeBoundaryId) ?? placed[0] ?? input.boundaries[0] ?? null;
  const status = active?.cornerStatus ?? (input.hasQuad ? "direct" : "empty");
  const expected = input.expectation ? `${EXPECTATION_LABEL[input.expectation.mode]} ${input.expectation.count}` : null;
  const title =
    !input.hasQuad && placed.length === 0
      ? "Nothing found yet"
      : placed.length > 1
        ? `${placed.length} boundaries`
        : `${active?.label ?? "Boundary"} · ${STATUS_LABEL[status]}`;
  const edges: FindingEdge[] = input.evidence
    ? EDGE_IDS.map((edge) => {
        if (input.evidence?.score.components.edgeSupport == null) {
          return { id: edge, label: `${edge} not measured`, weak: true };
        }
        const support = input.evidence?.support[edge] ?? 0;
        const weak = support < 0.34;
        return { id: edge, label: `${edge} ${support.toFixed(2)}${weak ? " weak" : ""}`, weak };
      })
    : [];
  const notes: string[] = [];
  if (expected) notes.push(`Expected ${expected}.`);
  if (!input.hasQuad && placed.length === 0) {
    notes.push("Auto calibrate, or place the corners yourself. Nothing is invented.");
  } else if (!input.evidence) {
    notes.push("The bright region is the boundary on the photograph. Edges are not measured yet.");
  } else {
    notes.push(input.confirmed ? "Corners confirmed. This has not been resampled." : "Not confirmed. The bright region is what was found.");
    const alternates = input.evidence.alternateQuads?.length ?? 0;
    if (alternates) notes.push(`${alternates} other candidate${alternates === 1 ? "" : "s"} shown faintly.`);
    const warning = input.evidence.warnings.find(Boolean);
    if (warning) notes.push(warning);
    if (input.evidence.score.aggregate != null) notes.push(`Evidence ${input.evidence.score.aggregate.toFixed(2)}, not a probability.`);
  }
  const inside = active?.insideSamples.length ?? 0;
  const outside = active?.outsideSamples.length ?? 0;
  if (inside || outside) notes.push(`${inside} inside and ${outside} outside color samples.`);
  if (placed.length > 1) {
    notes.unshift(placed.map((boundary) => `${boundary.label}: ${STATUS_LABEL[boundary.cornerStatus]}`).join(" · ") + ".");
  }
  return { title, edges, note: notes.join(" ") };
}

export function damp(current: number, target: number, tauMs: number, dt: number): number {
  if (dt <= 0) return current;
  return current + (target - current) * (1 - Math.exp(-dt / tauMs));
}

/** 0 while the corner is traveling, 1 once it has been held still. */
export function stepLoupe(
  state: { zoom: number; opacity: number },
  input: { holding: boolean; stillFor: number; dt: number; reduceMotion: boolean },
): { zoom: number; opacity: number; done: boolean } {
  const target = input.holding && input.stillFor >= 200 ? 1 : 0;
  const opacityTarget = input.holding ? 1 : 0;
  if (input.reduceMotion) {
    return { zoom: target, opacity: opacityTarget, done: !input.holding };
  }
  const zoom = damp(state.zoom, target, target > state.zoom ? 420 : 140, input.dt);
  const opacity = damp(state.opacity, opacityTarget, input.holding ? 110 : 200, input.dt);
  const done = !input.holding && opacity < 0.02 && zoom < 0.02;
  return { zoom: done ? 0 : zoom, opacity: done ? 0 : opacity, done };
}

/** Circle grows from 112 to 224 as refinement completes. The source window shrinks, so the view zooms in. */
export function loupeGeometry(zoom: number, viewScale: number, shortSide: number): { size: number; sourceSpan: number } {
  const t = Math.min(1, Math.max(0, zoom));
  const size = 112 * (1 + t);
  const screenSpan = 168 + (56 - 168) * t;
  const cap = Math.max(32, shortSide * (0.24 + (0.07 - 0.24) * t));
  const sourceSpan = Math.max(32, Math.min(cap, screenSpan / Math.max(viewScale, 1e-4)));
  return { size, sourceSpan };
}
