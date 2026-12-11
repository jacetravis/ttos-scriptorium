import { detectOuterBoundary, measureEdges, type DetectParams } from "./detect.ts";
import {
  aspectIsUsable,
  canonicalToView,
  cloneQuad,
  cropWindow,
  estimateRectangleAspect,
  mappingCoverage,
  mappingRoundtripPx,
  photographedLongEdge,
  quadIssues,
  quadToRect,
  viewToCanonical,
} from "./geometry.ts";
import { applyOrientation, exifForViewTurns } from "./io.ts";
import type {
  Anchor,
  AspectSetting,
  BatchState,
  BoundaryDef,
  CalibrationRevision,
  Candidate,
  EdgeId,
  Evidence,
  EvidenceScore,
  FrozenPlan,
  GateResult,
  Provenance,
  Quad,
  Raster,
  SourceRecord,
} from "./types.ts";
import { COVERAGE_PASS, EDGE_IDS, EVIDENCE_THRESHOLD, EVIDENCE_VERSION } from "./types.ts";

const IMPROVEMENT_SUPPORT = 0.02;
const EARLY_STOP_SUPPORT = 0.01;
const EARLY_STOP_MOVE_PX = 0.5;

export function blankBoundary(): BoundaryDef {
  return {
    id: "b1",
    label: "Boundary 1",
    planeGroup: "plane-1",
    policy: "required",
    roles: ["reference", "canvas", "crop", "output-critical"],
    sensitivity: 28,
    colorTolerance: 24,
    insideSamples: [],
    outsideSamples: [],
    offsetGlobal: 0,
    offsetPerEdge: { top: 0, right: 0, bottom: 0, left: 0 },
    offsetUnit: "px",
    contourPolicy: "rectangular",
    enabled: true,
  };
}

export function blankAspect(): AspectSetting {
  return {
    mode: "unset",
    widthOverHeight: null,
    longEdgePx: 0,
    note: "No aspect ratio yet. Enter a known ratio or accept an estimate. Nothing is assumed.",
  };
}

export function createRevision(sourceReferenceId: string | null, parent: CalibrationRevision | null): CalibrationRevision {
  const version = parent ? parent.version + 1 : 1;
  return {
    id: `cal_${version}_${Math.random().toString(36).slice(2, 8)}`,
    version,
    parentId: parent?.id ?? null,
    sourceReferenceId,
    boundaries: [blankBoundary()],
    aspect: blankAspect(),
    orientationTurns: 0,
    createdAt: new Date().toISOString(),
  };
}

export function emptyBatch(): BatchState {
  return {
    sources: [],
    revisions: [],
    activeRevisionId: null,
    referenceSourceId: null,
    anchors: {},
    evidence: [],
    candidates: [],
    passesRequested: 1,
    passesCompleted: 0,
    earlyStop: false,
    stopReport: null,
    phase: "import",
    detectionFingerprint: null,
    geometryFingerprint: null,
    frozen: null,
    exports: [],
    exclusions: [],
    instrumentation: {
      analysisPasses: 0,
      remeasures: 0,
      finalResamples: 0,
      previewResamples: 0,
      outputFilesWritten: 0,
      aiCalls: 0,
    },
  };
}

export function activeRevision(batch: BatchState): CalibrationRevision | null {
  return batch.revisions.find((r) => r.id === batch.activeRevisionId) ?? null;
}

export function primaryBoundary(rev: CalibrationRevision): BoundaryDef {
  const found = rev.boundaries.find((b) => b.enabled) ?? rev.boundaries[0];
  if (!found) throw new Error("Calibration has no boundary.");
  return found;
}

export function detectionFingerprint(rev: CalibrationRevision, sources?: Array<{ id: string; viewTurns?: 0 | 1 | 2 | 3 }>): string {
  const b = primaryBoundary(rev);
  return JSON.stringify({
    sensitivity: b.sensitivity,
    colorTolerance: b.colorTolerance,
    inside: b.insideSamples.map((s) => [round(s.x), round(s.y), round(s.r), round(s.g), round(s.b)]),
    outside: b.outsideSamples.map((s) => [round(s.x), round(s.y), round(s.r), round(s.g), round(s.b)]),
    turns: rev.orientationTurns,
    views: (sources ?? []).map((source) => [source.id, source.viewTurns ?? 0]),
    boundaryId: b.id,
  });
}

export function geometryFingerprint(rev: CalibrationRevision, anchors: Record<string, Anchor>): string {
  const b = primaryBoundary(rev);
  return JSON.stringify({
    aspect: rev.aspect,
    offsets: { g: b.offsetGlobal, e: b.offsetPerEdge, u: b.offsetUnit, c: b.contourPolicy },
    anchors: Object.fromEntries(
      Object.entries(anchors).map(([id, a]) => [id, { q: a.quad.map((p) => [round(p.x), round(p.y)]), c: a.confirmed }]),
    ),
  });
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function sampleSeparation(boundary: BoundaryDef): number | null {
  if (!boundary.insideSamples.length || !boundary.outsideSamples.length) return null;
  let sum = 0;
  let n = 0;
  for (const inner of boundary.insideSamples) {
    for (const outer of boundary.outsideSamples) {
      sum += Math.hypot(inner.r - outer.r, inner.g - outer.g, inner.b - outer.b);
      n++;
    }
  }
  return clamp01((sum / n) / 128);
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function scoreFrom(parts: EvidenceScore["components"]): EvidenceScore {
  const values = Object.values(parts).filter((v): v is number => v != null && Number.isFinite(v));
  return {
    version: EVIDENCE_VERSION,
    components: parts,
    aggregate: values.length ? values.reduce((s, v) => s + v, 0) / values.length : null,
    note: "Heuristic evidence score v1. Each component is a measured 0–1 term. The aggregate is their mean, not a probability.",
  };
}

function provenanceFor(userAdjusted: boolean, support: number, residual: number): Provenance {
  if (userAdjusted) return "manual";
  if (support >= 0.55 && residual <= 2.5) return "direct";
  return "uncertain";
}

export function buildCandidate(input: {
  source: SourceRecord;
  raster: Raster;
  revision: CalibrationRevision;
  corners: Quad | null;
  userAdjusted: boolean;
  userConfirmed: boolean;
  pass: number;
  detection: ReturnType<typeof detectOuterBoundary> | null;
}): { evidence: Evidence; candidate: Candidate } {
  const boundary = primaryBoundary(input.revision);
  const corners = input.corners ? cloneQuad(input.corners) : null;
  const issues = quadIssues(corners);
  const measured = corners ? measureEdges(input.raster, corners, boundary.sensitivity) : null;
  const support = Object.fromEntries(EDGE_IDS.map((id, i) => [id, measured ? measured.support[i] : 0])) as Record<EdgeId, number>;
  const residualPx = Object.fromEntries(EDGE_IDS.map((id, i) => [id, measured ? measured.residualPx[i] : 0])) as Record<
    EdgeId,
    number
  >;
  const edgeProvenance = Object.fromEntries(
    EDGE_IDS.map((id, i) => [id, provenanceFor(input.userAdjusted, support[id], residualPx[id])]),
  ) as Record<EdgeId, Provenance>;
  const meanSupport = measured ? measured.support.reduce((s, v) => s + v, 0) / 4 : null;
  const meanResidual = measured ? measured.residualPx.reduce((s, v) => s + v, 0) / 4 : null;
  const consistency =
    measured && Math.max(...measured.support) > 0.05
      ? Math.min(...measured.support) / Math.max(...measured.support)
      : null;

  let homography: number[] | null = null;
  let inverse: number[] | null = null;
  let referenceSize: { width: number; height: number } | null = null;
  let canvas: Candidate["canvas"] = null;
  let coverage: number | null = null;
  let roundtrip = Infinity;
  const warnings = [...(input.detection?.warnings ?? [])];
  if (input.userAdjusted) warnings.push("Corners are user-confirmed. Edge support was measured on the original; it was not replaced by the detector.");

  if (corners && issues.length === 0 && aspectIsUsable(input.revision.aspect) && input.revision.aspect.widthOverHeight) {
    const longEdge = input.revision.aspect.longEdgePx > 0 ? input.revision.aspect.longEdgePx : photographedLongEdge(corners);
    referenceSize = { ...referenceSizeFrom(input.revision.aspect.widthOverHeight, longEdge) };
    const mapped = quadToRect(corners, referenceSize.width, referenceSize.height);
    if (mapped) {
      homography = mapped.H;
      inverse = mapped.inverse;
      roundtrip = mappingRoundtripPx(corners, mapped.H, mapped.inverse, referenceSize.width, referenceSize.height);
      const inset =
        boundary.contourPolicy === "inset" && input.detection?.cornerRadiusPx
          ? input.detection.cornerRadiusPx *
            (referenceSize.width / Math.max(1, (edgeLength(corners, 0) + edgeLength(corners, 2)) / 2))
          : 0;
      if (inset > 0) warnings.push(`Inset policy pulls the crop inward by about ${inset.toFixed(1)} rectified pixels. That removes source content near the corners.`);
      const crop = cropWindow(referenceSize.width, referenceSize.height, {
        global: boundary.offsetGlobal,
        perEdge: boundary.offsetPerEdge,
        unit: boundary.offsetUnit,
        insetPx: inset,
      });
      if (crop.width >= 2 && crop.height >= 2 && crop.width <= 8000 && crop.height <= 8000) {
        canvas = { width: crop.width, height: crop.height, x0: crop.x0, y0: crop.y0 };
        coverage = mappingCoverage(mapped.inverse, canvas, input.raster.width, input.raster.height);
      } else warnings.push("The offset crop is not a usable canvas.");
    }
  }

  const separation = sampleSeparation(boundary);
  const score = scoreFrom({
    edgeSupport: meanSupport,
    sampleSeparation: separation,
    residual: meanResidual == null ? null : 1 - Math.max(0, Math.min(1, meanResidual / 6)),
    coverage,
    consistency,
  });

  const gates: GateResult[] = [];
  gates.push({
    id: "geometry-valid",
    level: "mandatory",
    pass: issues.length === 0,
    detail: issues.length ? issues.join(" ") : "Quadrilateral is finite, simple, and non-degenerate.",
  });
  const mappingOk = !!homography && !!inverse && roundtrip < 1.5 && !!canvas;
  gates.push({
    id: "mapping-valid",
    level: "mandatory",
    pass: mappingOk,
    detail: mappingOk
      ? `Homography round-trip error ${roundtrip.toFixed(3)} px.`
      : "No valid single mapping onto the reference rectangle.",
  });
  const aspect = input.revision.aspect;
  const aspectOk = aspectIsUsable(aspect);
  gates.push({
    id: "aspect-set",
    level: "mandatory",
    pass: aspectOk,
    detail: aspectOk
      ? `${aspect.mode === "known" ? "Known" : "Estimated"} ratio ${aspect.widthOverHeight?.toFixed(4)}. ${aspect.note}`
      : "Set a known aspect ratio or explicitly accept an estimate before this can be resolved.",
  });
  const covered = coverage != null && coverage >= COVERAGE_PASS;
  gates.push({
    id: "coverage",
    level: "review",
    pass: covered,
    detail:
      coverage == null
        ? "Coverage was not computed because the mapping is incomplete."
        : `${(coverage * 100).toFixed(2)}% of the output canvas has a real source sample. Missing samples stay transparent; they are not invented.`,
  });
  const evidencePass =
    score.aggregate != null &&
    (score.aggregate >= EVIDENCE_THRESHOLD || (input.userConfirmed && score.aggregate >= 0));
  gates.push({
    id: "evidence",
    level: "review",
    pass: evidencePass,
    detail:
      score.aggregate == null
        ? "No evidence score could be computed."
        : input.userConfirmed
          ? `User confirmed these corners. Evidence aggregate ${score.aggregate.toFixed(3)} (threshold ${EVIDENCE_THRESHOLD}). Confirmation does not raise the score.`
          : `Evidence aggregate ${score.aggregate.toFixed(3)} against review threshold ${EVIDENCE_THRESHOLD}. This is not a probability.`,
  });
  gates.push({
    id: "independent-angle",
    level: "review",
    pass: true,
    detail:
      "Only one boundary is on the ledger, so there is no second measurement to compare in the rectified plane. Angles are not forced and then congratulated.",
  });

  const resolved = gates.every((g) => g.pass);
  const evidence: Evidence = {
    id: `ev_${input.source.id}_p${input.pass}_${boundary.id}`,
    sourceId: input.source.id,
    boundaryId: boundary.id,
    pass: input.pass,
    profileRevisionId: input.revision.id,
    corners,
    lines: input.detection?.lines ?? null,
    edgeProvenance,
    support,
    residualPx,
    sampleSeparation: separation,
    overlayPoints: input.detection?.overlayPoints ?? [],
    contour: input.detection?.contour ?? null,
    cornerRadiusPx: input.detection?.cornerRadiusPx ?? null,
    foregroundFraction: input.detection?.foregroundFraction ?? 0,
    alternateQuads: input.detection?.alternateQuads ?? [],
    confident: input.detection?.confident ?? false,
    warnings,
    score,
  };
  const candidate: Candidate = {
    id: `cand_${input.source.id}_p${input.pass}`,
    sourceId: input.source.id,
    boundaryId: boundary.id,
    profileRevisionId: input.revision.id,
    pass: input.pass,
    corners,
    userAdjusted: input.userAdjusted,
    homography,
    inverseHomography: inverse,
    aspectProvenance: aspect.mode,
    referenceSize,
    canvas,
    coverage,
    contour: evidence.contour,
    cornerRadiusPx: evidence.cornerRadiusPx,
    score,
    gates,
    resolved,
    warnings,
  };
  return { evidence, candidate };
}

function referenceSizeFrom(ratio: number, longEdge: number): { width: number; height: number } {
  const edge = Math.max(32, Math.round(longEdge));
  if (ratio >= 1) return { width: edge, height: Math.max(1, Math.round(edge / ratio)) };
  return { width: Math.max(1, Math.round(edge * ratio)), height: edge };
}

function edgeLength(quad: Quad, index: number): number {
  const a = quad[index];
  const b = quad[(index + 1) % 4];
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function detectParams(rev: CalibrationRevision): DetectParams {
  const b = primaryBoundary(rev);
  return {
    sensitivity: b.sensitivity,
    colorTolerance: b.colorTolerance,
    insideSamples: b.insideSamples,
    outsideSamples: b.outsideSamples,
    orientationTurns: rev.orientationTurns,
  };
}

function better(next: Candidate, prev: Candidate | undefined): boolean {
  if (!prev?.corners || !next.corners) return !!next.corners;
  if (quadIssues(next.corners).length) return false;
  const ns = next.score.components.edgeSupport ?? 0;
  const ps = prev.score.components.edgeSupport ?? 0;
  const nr = next.score.components.residual ?? 0;
  const pr = prev.score.components.residual ?? 0;
  return ns >= ps + IMPROVEMENT_SUPPORT && nr + 0.05 >= pr;
}

function cornerMove(a: Quad | null, b: Quad | null): number {
  if (!a || !b) return Infinity;
  const errs = a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)).sort((x, y) => x - y);
  const mid = Math.floor(errs.length / 2);
  return errs.length % 2 ? errs[mid] : (errs[mid - 1] + errs[mid]) / 2;
}

export type AnalysisCycle = {
  batch: BatchState;
  passesRun: number;
  stopReport: string | null;
};

function viewRaster(raster: Raster, turns: 0 | 1 | 2 | 3): Raster {
  if (!turns) return raster;
  return applyOrientation(raster, exifForViewTurns(turns)).raster;
}

function mapQuad(quad: Quad, width: number, height: number, turns: 0 | 1 | 2 | 3, direction: "to-view" | "to-canonical"): Quad {
  const map = direction === "to-view" ? canonicalToView : viewToCanonical;
  return quad.map((point) => map(point, width, height, turns)) as Quad;
}

function mapDetection(
  detection: ReturnType<typeof detectOuterBoundary>,
  width: number,
  height: number,
  turns: 0 | 1 | 2 | 3,
): ReturnType<typeof detectOuterBoundary> {
  if (!turns) return detection;
  const map = (point: { x: number; y: number }) => viewToCanonical(point, width, height, turns);
  return {
    ...detection,
    corners: detection.corners ? (detection.corners.map(map) as Quad) : null,
    lines: null,
    overlayPoints: detection.overlayPoints.map(map),
    contour: detection.contour ? detection.contour.map(map) : null,
    alternateQuads: detection.alternateQuads.map((quad) => quad.map(map) as Quad),
  };
}

/**
 * Reads original rasters and writes ledger records only.
 * A later pass replaces a corner set only when support improves and residual does not worsen.
 * There is no cross-image baseline in this milestone; inference is not treated as an observation.
 */
export function analyzeBatch(
  batch: BatchState,
  rasters: Map<string, Raster>,
  passes: number,
  earlyStop: boolean,
  proposals?: ReadonlyMap<string, Quad | null>,
): AnalysisCycle {
  const revision = activeRevision(batch);
  if (!revision) throw new Error("No calibration revision.");
  const requested = Math.max(1, Math.min(10, Math.round(passes)));
  const evidence = batch.evidence.slice();
  let candidates = batch.candidates.filter((c) => c.profileRevisionId !== revision.id);
  let passesRun = 0;
  let stopReport: string | null = null;
  const previousBySource = new Map<string, Candidate>();

  for (let pass = 1; pass <= requested; pass++) {
    const passCandidates: Candidate[] = [];
    const passEvidence: Evidence[] = [];
    for (const source of batch.sources) {
      if (batch.exclusions.includes(source.id)) continue;
      const raster = rasters.get(source.id);
      if (!raster) throw new Error(`Original pixels for ${source.filename} are not in memory.`);
      const anchor = batch.anchors[source.id];
      const turns = source.viewTurns ?? 0;
      const view = viewRaster(raster, turns);
      const proposal = proposals?.get(source.id) ?? null;
      const detection = mapDetection(
        detectOuterBoundary(view, {
          ...detectParams(revision),
          proposal: proposal ? mapQuad(proposal, raster.width, raster.height, turns, "to-view") : null,
        }),
        raster.width,
        raster.height,
        turns,
      );
      const locked = !!anchor?.userAdjusted;
      const built = buildCandidate({
        source,
        raster,
        revision,
        corners: locked ? anchor.quad : detection.corners,
        userAdjusted: locked,
        userConfirmed: !!anchor?.confirmed,
        pass,
        detection,
      });
      const prev = previousBySource.get(source.id);
      const chosen = !prev || locked || better(built.candidate, prev) ? built.candidate : { ...prev, pass };
      if (chosen === built.candidate) passEvidence.push(built.evidence);
      else {
        passEvidence.push({ ...built.evidence, corners: chosen.corners, warnings: [...built.evidence.warnings, "Kept the earlier corner set; this pass was not better supported."] });
      }
      passCandidates.push(chosen);
    }
    evidence.push(...passEvidence);
    const moves: number[] = [];
    const supportDelta: number[] = [];
    for (const cand of passCandidates) {
      const prev = previousBySource.get(cand.sourceId);
      moves.push(cornerMove(cand.corners, prev?.corners ?? null));
      supportDelta.push((cand.score.components.edgeSupport ?? 0) - (prev?.score.components.edgeSupport ?? 0));
      previousBySource.set(cand.sourceId, cand);
    }
    candidates = candidates.filter((c) => !passCandidates.some((n) => n.sourceId === c.sourceId)).concat(passCandidates);
    passesRun = pass;
    if (earlyStop && pass >= 2) {
      const meanDelta = supportDelta.reduce((s, v) => s + v, 0) / Math.max(1, supportDelta.length);
      const finiteMoves = moves.filter((m) => Number.isFinite(m));
      const medMove = finiteMoves.length
        ? finiteMoves.slice().sort((a, b) => a - b)[Math.floor(finiteMoves.length / 2)]
        : 0;
      if (meanDelta < EARLY_STOP_SUPPORT && medMove < EARLY_STOP_MOVE_PX) {
        stopReport = `Stopped after ${pass} of ${requested} passes: mean edge-support change ${meanDelta.toFixed(4)} < ${EARLY_STOP_SUPPORT} and median corner movement ${medMove.toFixed(3)} px < ${EARLY_STOP_MOVE_PX}. No further pass was run.`;
        break;
      }
    }
  }

  const next: BatchState = {
    ...batch,
    evidence,
    candidates,
    passesRequested: requested,
    passesCompleted: passesRun,
    earlyStop,
    stopReport,
    phase: "review",
    detectionFingerprint: detectionFingerprint(revision, batch.sources),
    geometryFingerprint: geometryFingerprint(revision, batch.anchors),
    frozen: null,
    exports: [],
    instrumentation: {
      ...batch.instrumentation,
      analysisPasses: batch.instrumentation.analysisPasses + passesRun,
    },
  };
  return { batch: next, passesRun, stopReport };
}

/** Recompute mapping, coverage, and scores from current corners without a new detection. */
export function remeasureBatch(batch: BatchState, rasters: Map<string, Raster>): BatchState {
  const revision = activeRevision(batch);
  if (!revision) return batch;
  const candidates: Candidate[] = [];
  const added: Evidence[] = [];
  for (const source of batch.sources) {
    const raster = rasters.get(source.id);
    const previous = latestCandidate(batch, source.id);
    if (!raster || !previous) continue;
    const anchor = batch.anchors[source.id];
    const corners = anchor?.quad ?? previous.corners;
    const prior = batch.evidence.filter((e) => e.sourceId === source.id).at(-1);
    const detection = {
      corners,
      lines: prior?.lines ?? null,
      overlayPoints: prior?.overlayPoints ?? [],
      contour: previous.contour,
      cornerRadiusPx: previous.cornerRadiusPx,
      support: null,
      residualPx: null,
      foregroundFraction: prior?.foregroundFraction ?? 0,
      alternateQuads: prior?.alternateQuads ?? [],
      confident: prior?.confident ?? false,
      explanation: prior?.warnings[0] ?? "",
      warnings: [],
    };
    const built = buildCandidate({
      source,
      raster,
      revision,
      corners,
      userAdjusted: !!anchor?.userAdjusted,
      userConfirmed: !!anchor?.confirmed,
      pass: previous.pass,
      detection,
    });
    candidates.push(built.candidate);
    added.push(built.evidence);
  }
  return {
    ...batch,
    candidates,
    evidence: batch.evidence.concat(added),
    geometryFingerprint: geometryFingerprint(revision, batch.anchors),
    frozen: null,
    exports: [],
    phase: batch.phase === "import" ? "calibrate" : "review",
    instrumentation: { ...batch.instrumentation, remeasures: batch.instrumentation.remeasures + 1 },
  };
}

export function latestCandidate(batch: BatchState, sourceId: string): Candidate | null {
  const list = batch.candidates.filter((c) => c.sourceId === sourceId);
  return list.length ? list[list.length - 1] : null;
}

export function tryFreeze(batch: BatchState, decision: "strict" | "best-effort"): { ok: true; batch: BatchState } | { ok: false; reason: string } {
  const revision = activeRevision(batch);
  if (!revision) return { ok: false, reason: "Nothing is calibrated." };
  if (batch.detectionFingerprint !== detectionFingerprint(revision, batch.sources)) {
    return { ok: false, reason: "Detection settings changed after the last analysis. Run analysis again before freezing." };
  }
  if (batch.geometryFingerprint !== geometryFingerprint(revision, batch.anchors)) {
    return { ok: false, reason: "Corners, ratio, or offsets changed after the last measurement. Re-measure before freezing." };
  }
  const included = batch.sources.filter((s) => !batch.exclusions.includes(s.id));
  if (!included.length) return { ok: false, reason: "Every source is excluded." };
  const waived: string[] = [];
  const frozenSources: FrozenPlan["sources"] = [];
  for (const source of included) {
    const candidate = latestCandidate(batch, source.id);
    if (!candidate) return { ok: false, reason: `${source.filename} has no analysis record.` };
    const mandatory = candidate.gates.filter((g) => g.level === "mandatory" && !g.pass);
    if (mandatory.length || !candidate.corners || !candidate.homography || !candidate.inverseHomography || !candidate.canvas) {
      return {
        ok: false,
        reason: `${source.filename} has invalid geometry or no mapping. Best effort cannot execute that. ${mandatory.map((g) => g.detail).join(" ")}`,
      };
    }
    const reviewFails = candidate.gates.filter((g) => g.level === "review" && !g.pass);
    if (reviewFails.length && decision === "strict") {
      return {
        ok: false,
        reason: `${source.filename} is unresolved (${reviewFails.map((g) => g.id).join(", ")}). Adjust it, exclude it, or choose an explicit best-effort release.`,
      };
    }
    if (decision === "best-effort") {
      for (const gate of reviewFails) waived.push(`${source.id}:${gate.id}`);
    }
    if (candidate.aspectProvenance === "unset") {
      return { ok: false, reason: `${source.filename} has no aspect ratio.` };
    }
    frozenSources.push({
      sourceId: source.id,
      sha256: source.sha256,
      candidateId: candidate.id,
      corners: cloneQuad(candidate.corners),
      homography: candidate.homography.slice(),
      inverseHomography: candidate.inverseHomography.slice(),
      canvas: { ...candidate.canvas },
      contourPolicy: primaryBoundary(revision).contourPolicy,
      contour: candidate.contour ? candidate.contour.map((p) => ({ ...p })) : null,
      warnings: candidate.warnings.slice(),
      uncertain: decision === "best-effort" || reviewFails.length > 0 || candidate.aspectProvenance === "estimated",
    });
  }
  const plan: FrozenPlan = {
    id: `plan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    decision,
    createdAt: new Date().toISOString(),
    profileRevisionId: revision.id,
    detectionFingerprint: batch.detectionFingerprint ?? "",
    sources: frozenSources,
    waivedGates: waived,
  };
  return {
    ok: true,
    batch: { ...batch, frozen: plan, phase: "frozen", exports: [] },
  };
}

export function suggestAspect(raster: Raster, quad: Quad): AspectSetting {
  const estimate = estimateRectangleAspect(quad, raster.width, raster.height);
  return {
    mode: "estimated",
    widthOverHeight: estimate.widthOverHeight,
    longEdgePx: 0,
    note: estimate.note,
  };
}

export function knownAspect(width: number, height: number): AspectSetting {
  if (!(width > 0 && height > 0)) {
    return blankAspect();
  }
  return {
    mode: "known",
    widthOverHeight: width / height,
    longEdgePx: 0,
    note: `Known ratio ${width}∶${height}. These are the proportions you entered, not a measurement taken from the photograph.`,
  };
}
