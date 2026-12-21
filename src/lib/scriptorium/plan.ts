import { reviewGateId } from "./rc2-core.ts";
import { sourceSlots, inspectRelease, outputGeometry, checkedAcceptance, relationGates } from "./rc2-review.ts";
import { measureEdges, type DetectParams, type Detection } from "./detect.ts";
import { detectInWorker } from "./detect-worker-client.ts";
import { BOUNDARY_COLORS, augmentDetection, collectiveBaseline, marginFractions, measuredCohortRows, relateQuads, relationNote, type MarginFractions } from "./cooperate.ts";
import { sourceLayerPolygons } from "./layers.ts";
import { selectBoundarySet, type BoundarySet } from "./boundaries.ts";
import { aspectIsUsable,
  canonicalToView,
  cloneQuad,
  cropWindow,
  estimateRectangleAspect,
  mappingCoverage,
  mappingRoundtripPx,
  photographedLongEdge,
  pointLineDistance,
  polygonArea,
  quadIssues,
  quadToRect,
  lineThrough,
  viewToCanonical,
} from "./geometry.ts";
import { applyOrientation, exifForViewTurns } from "./io.ts";
import { assertEncodableFormat, isIdentityOutput, linearRetention, normalizeOutputPolicy, planOutputs, retargetSource, thresholdPlanNote, type OutputPolicy } from "./output-policy.ts";
import type {
  Anchor,
  AspectSetting,
  BatchState,
  BoundaryDef,
  BoundaryLocks,
  CalibrationRevision,
  Candidate,
  CornerStatus,
  EdgeId,
  Evidence,
  EvidenceScore,
  FrozenPlan,
  GateResult,
  LayerDef,
  Provenance,
  Quad,
  Raster,
  SourceRecord,
} from "./types.ts";
import { COVERAGE_PASS, defaultAcceptance, EDGE_IDS, EVIDENCE_THRESHOLD, EVIDENCE_VERSION } from "./types.ts";

const IMPROVEMENT_SUPPORT = 0.02;
const EARLY_STOP_SUPPORT = 0.01;
const EARLY_STOP_MOVE_PX = 0.5;

export function blankLocks(): BoundaryLocks {
  return {
    sensitivity: false,
    colorTolerance: false,
    searchRadius: false,
    anchors: false,
    samples: false,
    offsets: false,
  };
}

export function blankBoundary(index = 1): BoundaryDef {
  return {
    id: `b${index}`,
    label: `Boundary ${index}`,
    planeGroup: "plane-1",
    policy: "required",
    roles: index === 1 ? ["reference", "canvas", "crop", "output-critical"] : ["reference", "supporting"],
    sensitivity: 28,
    colorTolerance: 24,
    searchRadius: 8,
    locks: blankLocks(),
    corners: null,
    cornerStatus: "empty",
    insideSamples: [],
    outsideSamples: [],
    offsetGlobal: 0,
    offsetPerEdge: { top: 0, right: 0, bottom: 0, left: 0 },
    offsetUnit: "px",
    contourPolicy: "rectangular",
    enabled: true,
    visible: true,
    overlayColor: BOUNDARY_COLORS[(index - 1) % BOUNDARY_COLORS.length],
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
    expectation: { mode: "exact", count: 1 },
    aspect: blankAspect(),
    orientationTurns: 0,
    angularToleranceDeg: 5,
    layers: parent?.layers?.map((layer) => ({ ...layer })) ?? [],
    profileId: parent?.profileId ?? "profile-default",
    profileName: parent?.profileName ?? "Default",
    acceptance: parent?.acceptance ? { ...parent.acceptance } : defaultAcceptance(),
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
    earlyStop: true,
    stopReport: null,
    phase: "import",
    detectionFingerprint: null,
    geometryFingerprint: null,
    frozen: null,
    exports: [],
    exclusions: [],
    assignments: {},
    pins: {},
    composition: null,
    boundaryReport: null,
    instrumentation: {
      analysisPasses: 0,
      remeasures: 0,
      finalResamples: 0,
      previewResamples: 0,
      outputFilesWritten: 0,
      aiCalls: 0,
      aiAttempts: 0,
      aiSuccesses: 0,
      aiErrors: 0,
      aiCacheHits: 0,
    },
  };
}

export function activeRevision(batch: BatchState): CalibrationRevision | null {
  return batch.revisions.find((revision) => revision.id === batch.activeRevisionId) ?? null;
}

export function lineageParent(batch: BatchState, draft: CalibrationRevision): { parentId: string | null; version: number } {
  const editing = batch.revisions.find((revision) => revision.id === draft.id && revision.profileId === draft.profileId);
  if (editing) return { parentId: editing.id, version: editing.version + 1 };
  const family = batch.revisions.filter((revision) => revision.profileId === draft.profileId);
  const previous = family.at(-1);
  return { parentId: previous?.id ?? null, version: (previous?.version ?? 0) + 1 };
}

/** Settings that make an older observation still usable. A different profile never matches. */
export function revisionDependency(revision: CalibrationRevision): string {
  return JSON.stringify({
    profileId: revision.profileId,
    expectation: revision.expectation,
    aspect: revision.aspect,
    turns: revision.orientationTurns,
    tolerance: revision.angularToleranceDeg,
    outputGeometry: revision.outputGeometry ?? null,
    boundaries: revision.boundaries.map((boundary) => ({
      id: boundary.id,
      sensitivity: boundary.sensitivity,
      colorTolerance: boundary.colorTolerance,
      searchRadius: boundary.searchRadius,
      enabled: boundary.enabled,
      policy: boundary.policy,
      roles: boundary.roles,
      planeGroup: boundary.planeGroup,
      referenceMargins: boundary.referenceMargins,
      insideSamples: boundary.insideSamples,
      outsideSamples: boundary.outsideSamples,
      contourPolicy: boundary.contourPolicy,
      offsetUnit: boundary.offsetUnit,
      corners: boundary.corners,
      offsetGlobal: boundary.offsetGlobal,
      offsetPerEdge: boundary.offsetPerEdge,
    })),
    acceptance: revision.acceptance ?? defaultAcceptance(),
  });
}

export function latestProfileRevisions(batch: BatchState): CalibrationRevision[] {
  const seen = new Map<string, CalibrationRevision>();
  for (const revision of batch.revisions) seen.set(revision.profileId || "profile-default", revision);
  return [...seen.values()];
}

/** The revision that actually applies to this photograph. The open profile is not a substitute. */
export function revisionForSource(batch: BatchState, sourceId: string): CalibrationRevision | null {
  const pin = batch.pins?.[sourceId];
  if (pin) {
    const pinned = batch.revisions.find((revision) => revision.id === pin);
    if (pinned) return pinned;
  }
  const assigned = batch.assignments?.[sourceId];
  const profileId = assigned || "profile-default";
  const chain = batch.revisions.filter((revision) => (revision.profileId || "profile-default") === profileId);
  if (chain.length) return chain[chain.length - 1];
  return assigned ? null : (latestProfileRevisions(batch).length===1 ? latestProfileRevisions(batch)[0] : null);
}

export function outputLayers(batch: BatchState, revision: CalibrationRevision): LayerDef[] {
  if (batch.composition && batch.composition.length) return batch.composition;
  return revision.layers ?? [];
}

export function primaryBoundary(rev: CalibrationRevision): BoundaryDef {
  const found = rev.boundaries.find((b) => b.enabled) ?? rev.boundaries[0];
  if (!found) throw new Error("Calibration has no boundary.");
  return found;
}

export function anchorKey(sourceId: string, boundaryId: string): string {
  return `${sourceId}::${boundaryId}`;
}

/** A legacy source-only anchor belongs to the primary boundary. It is not applied to every boundary. */
export function anchorFor(
  anchors: Record<string, Anchor>,
  sourceId: string,
  boundaryId: string,
  primaryId: string,
): Anchor | undefined {
  return anchors[anchorKey(sourceId, boundaryId)] ?? (boundaryId === primaryId ? anchors[sourceId] : undefined);
}

export function cropBoundary(rev: CalibrationRevision): BoundaryDef {
  return rev.boundaries.find((boundary) => boundary.enabled && boundary.roles.includes("crop")) ?? primaryBoundary(rev);
}

export function boundaryById(rev: CalibrationRevision, id: string | null | undefined): BoundaryDef {
  return rev.boundaries.find((boundary) => boundary.id === id) ?? primaryBoundary(rev);
}

export function normalizeBoundary(boundary: Partial<BoundaryDef> | undefined, index = 1): BoundaryDef {
  const blank = blankBoundary(index);
  const merged = { ...blank, ...(boundary ?? {}) } as BoundaryDef;
  return {
    ...merged,
    id: merged.id || blank.id,
    searchRadius: Number.isFinite(merged.searchRadius) ? merged.searchRadius : 8,
    locks: { ...blank.locks, ...(boundary?.locks ?? {}) },
    corners: merged.corners ?? null,
    cornerStatus: merged.cornerStatus ?? "empty",
    offsetPerEdge: { ...blank.offsetPerEdge, ...(boundary?.offsetPerEdge ?? {}) },
    insideSamples: merged.insideSamples ?? [],
    outsideSamples: merged.outsideSamples ?? [],
  };
}

export function normalizeRevision(rev: CalibrationRevision): CalibrationRevision {
  const boundaries = (rev.boundaries?.length ? rev.boundaries : [blankBoundary()]).map((boundary, index) => normalizeBoundary(boundary, index + 1));
  const expectation = rev.expectation?.count >= 1 ? rev.expectation : { mode: "exact" as const, count: 1 };
  return {
    ...rev,
    boundaries,
    expectation,
    orientationTurns: rev.orientationTurns ?? 0,
    angularToleranceDeg: rev.angularToleranceDeg ?? 5,
    layers: (rev.layers ?? []).map((layer) => ({
      ...layer,
      mode: layer.mode ?? (layer.tight ? "tight" : "independent"),
    })),
    profileId: rev.profileId || (rev.profileName && rev.profileName !== "Default" ? `profile-${rev.profileName}` : "profile-default"),
    profileName: rev.profileName || "Default",
    acceptance: { ...defaultAcceptance(), ...(rev.acceptance ?? {}) },
  };
}

export function normalizeBatch(batch: BatchState): BatchState {
  const blank = emptyBatch();
  const revisions = (batch.revisions ?? []).map(normalizeRevision);
  const assignments = { ...(batch.assignments ?? {}) };
  for (const [sourceId, token] of Object.entries(assignments)) {
    if (revisions.some((revision) => revision.profileId === token)) continue;
    const revision = revisions.find((item) => item.id === token);
    if (revision) assignments[sourceId] = revision.profileId;
  }
  return {
    ...blank,
    ...batch,
    revisions,
    assignments,
    pins: batch.pins ?? {},
    composition: batch.composition ?? null,
    boundaryReport: batch.boundaryReport ?? null,
    instrumentation: { ...blank.instrumentation, ...(batch.instrumentation ?? {}) },
  };
}

export function detectionFingerprint(rev: CalibrationRevision, sources?: Array<{ id: string; viewTurns?: 0 | 1 | 2 | 3 }>): string {
  const b = primaryBoundary(rev);
  return JSON.stringify({
    expectation: rev.expectation ?? { mode: "exact", count: 1 },
    boundaries: rev.boundaries.map((boundary) => ({
      id: boundary.id,
      enabled: boundary.enabled,
      sensitivity: boundary.sensitivity,
      colorTolerance: boundary.colorTolerance,
      searchRadius: boundary.searchRadius ?? 8,
      inside: boundary.insideSamples.map((s) => [round(s.x), round(s.y), round(s.r), round(s.g), round(s.b)]),
      outside: boundary.outsideSamples.map((s) => [round(s.x), round(s.y), round(s.r), round(s.g), round(s.b)]),
    })),
    turns: rev.orientationTurns,
    views: (sources ?? []).map((source) => [source.id, source.viewTurns ?? 0]),
    acceptance: rev.acceptance ?? defaultAcceptance(),
    boundaryId: b.id,
  });
}

export function batchDetectionFingerprint(batch: BatchState): string {
  const latest = latestProfileRevisions(batch);
  if (!latest.length) return "";
  return JSON.stringify({
    assignments: batch.assignments ?? {},
    pins: batch.pins ?? {},
    profiles: latest.map((item) => ({
      profileId: item.profileId,
      name: item.profileName || "Default",
      base: JSON.parse(detectionFingerprint(item, batch.sources)) as unknown,
    })),
  });
}

export function batchGeometryFingerprint(batch: BatchState): string {
  const latest = latestProfileRevisions(batch);
  const active = activeRevision(batch) ?? latest[0];
  if (!active) return "";
  if (latest.length <= 1) return geometryFingerprint(active, batch.anchors);
  return JSON.stringify(latest.map((revision) => [revision.profileId, geometryFingerprint(revision, batch.anchors)]));
}

export function geometryFingerprint(rev: CalibrationRevision, anchors: Record<string, Anchor>): string {
  return JSON.stringify({
    aspect: rev.aspect,
    offsets: rev.boundaries.map((boundary) => ({
      id: boundary.id,
      g: boundary.offsetGlobal,
      e: boundary.offsetPerEdge,
      u: boundary.offsetUnit,
      c: boundary.contourPolicy,
      corners: boundary.corners?.map((point) => [round(point.x), round(point.y)]) ?? null,
    })),
    angularToleranceDeg: rev.angularToleranceDeg ?? 5,
    outputGeometry: rev.outputGeometry ?? null,
    roles: rev.boundaries.map(b=>[b.id,b.roles,b.planeGroup,b.policy,b.enabled]),
    layers: (rev.layers ?? []).map((layer) => ({
      id: layer.id,
      role: layer.role,
      boundaryId: layer.boundaryId,
      subtractBoundaryId: layer.subtractBoundaryId ?? null,
      tight: !!layer.tight,
      mode: layer.mode,
      enabled: layer.enabled,
    })),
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
  detection: Detection | null;
  boundary?: BoundaryDef;
}): { evidence: Evidence; candidate: Candidate } {
  const boundary = input.boundary ?? primaryBoundary(input.revision);
  const acceptance = checkedAcceptance({ ...defaultAcceptance(), ...(input.revision.acceptance ?? {}) });
  const corners = input.corners ? cloneQuad(input.corners) : null;
  const issues = quadIssues(corners);
  const measured = corners ? measureEdges(input.raster, corners, boundary.sensitivity, boundary.searchRadius || 8) : null;
  const support = Object.fromEntries(EDGE_IDS.map((id, i) => [id, measured ? measured.support[i] : 0])) as Record<EdgeId, number>;
  const residualPx = Object.fromEntries(EDGE_IDS.map((id, i) => [id, measured ? measured.residualPx[i] : 0])) as Record<
    EdgeId,
    number
  >;
  const edgeProvenance = Object.fromEntries(
    EDGE_IDS.map((id) => [id, provenanceFor(input.userAdjusted, support[id], residualPx[id])]),
  ) as Record<EdgeId, Provenance>;
  const meanSupport = measured ? measured.support.reduce((s, v) => s + v, 0) / 4 : null;
  const meanResidual = measured ? measured.residualPx.reduce((s, v) => s + v, 0) / 4 : null;
  const edgeReasons = Object.fromEntries(
    EDGE_IDS.map((id) => {
      if (!measured) return [id, `${id} was not measured. No quadrilateral was found on this photograph.`];
      const supportValue = support[id];
      const residual = residualPx[id];
      const weak = supportValue < acceptance.minEdgeSupport || residual > acceptance.maxResidualPx;
      return [id, weak ? `${id} support ${supportValue.toFixed(2)} residual ${residual.toFixed(1)} px` : `${id} support ${supportValue.toFixed(2)}`];
    }),
  ) as Record<EdgeId, string>;
  const weakEdges = measured
    ? EDGE_IDS.filter((id) => support[id] < acceptance.minEdgeSupport || residualPx[id] > acceptance.maxResidualPx)
    : [];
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
  if (input.userAdjusted && input.userConfirmed) {
    warnings.push("Corners were explicitly confirmed. Measurements still come from the original. Confirmation cannot repair invalid geometry.");
  } else if (input.userAdjusted) {
    warnings.push("Corners were adjusted by hand. That is not an explicit confirmation.");
  }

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

  const separation = measured ? sampleSeparation(boundary) : null;
  const score = scoreFrom({
    edgeSupport: meanSupport,
    sampleSeparation: separation,
    residual: meanResidual == null ? null : 1 - Math.max(0, Math.min(1, meanResidual / acceptance.maxResidualPx)),
    coverage,
    consistency,
  });

  const gates: GateResult[] = [];
  gates.push({
    id: "geometry-valid",
    level: "mandatory",
    pass: issues.length === 0,
    detail: !corners ? "No quadrilateral was measured on this photograph." : issues.length ? issues.join(" ") : "Quadrilateral is finite, simple, and non-degenerate.",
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
  const covered = coverage != null && coverage >= acceptance.minCoverage;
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
    (score.aggregate >= acceptance.evidenceThreshold || (input.userConfirmed && score.aggregate >= 0));
  gates.push({
    id: "evidence",
    level: "review",
    pass: evidencePass,
    detail:
      score.aggregate == null
        ? "No evidence score could be computed."
        : input.userConfirmed
          ? `User confirmed these corners. Evidence aggregate ${score.aggregate.toFixed(3)} (threshold ${acceptance.evidenceThreshold}). Confirmation does not raise the score.`
          : `Evidence aggregate ${score.aggregate.toFixed(3)} against review threshold ${acceptance.evidenceThreshold}. This is not a probability.`,
  });
  const edgeHoldWaived = input.userConfirmed && weakEdges.length > 0;
  gates.push({
    id: "edge-support",
    level: "review",
    pass: measured ? weakEdges.length === 0 || input.userConfirmed : false,
    detail: !measured
      ? "Edges were not measured because no quadrilateral was found. A missing edge is not a residual of 0."
      : weakEdges.length
      ? `${edgeHoldWaived ? "Explicit confirmation waives this review hold only. " : ""}Weak required edges: ${weakEdges.join(", ")}. ${weakEdges.map((id) => edgeReasons[id]).join("; ")}. The aggregate score does not waive this.`
      : "Each required edge is inside the review band for support and residual.",
  });
  // Independent relationships are evaluated after all observations for this source exist.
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
    edgeReasons,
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
    id: `cand_${input.source.id}_p${input.pass}_${boundary.id}`,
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
    searchRadius: b.searchRadius ?? 8,
    orientationTurns: rev.orientationTurns,
    lockSensitivity: b.locks.sensitivity,
    lockColor: b.locks.colorTolerance,
    lockRadius: b.locks.searchRadius,
    aspectHint: aspectIsUsable(rev.aspect) ? rev.aspect.widthOverHeight : null,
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

function referenceForProfile(batch: BatchState, profile: CalibrationRevision): SourceRecord | undefined {
  const members = batch.sources.filter((source) => !batch.exclusions.includes(source.id) && revisionForSource(batch, source.id)?.id === profile.id);
  const wanted = profile.sourceReferenceId || (batch.referenceSourceId && members.some((source) => source.id === batch.referenceSourceId) ? batch.referenceSourceId : null);
  if (wanted) return members.find((source) => source.id === wanted);
  return members[0];
}

function lastIndex<T>(items: T[], pred: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index--) if (pred(items[index])) return index;
  return -1;
}

function pinPrimary(rev: CalibrationRevision, corners: Quad | null, locked: boolean, confident = false): CalibrationRevision {
  const boundary = primaryBoundary(rev);
  const hold = locked || boundary.locks.anchors;
  const next: BoundaryDef = {
    ...boundary,
    corners: hold ? (boundary.corners ?? corners) : corners,
    cornerStatus: !corners ? "unresolved" : hold ? "manual" : confident ? "direct" : "uncertain",
  };
  return { ...rev, boundaries: rev.boundaries.map((item) => (item.id === boundary.id ? next : item)) };
}

function assignExistingSlots(rev: CalibrationRevision,set: BoundarySet,primary: {quad:Quad|null;locked:boolean}): CalibrationRevision {
  const slots=rev.boundaries.map((b,i)=>normalizeBoundary(b,i+1));const id=primaryBoundary(rev).id;
  const reference=slots.find(b=>b.id===id)?.corners??null;
  const found=set.found.flatMap(x=>x.quad&&x.status!=="extra"?[x.quad]:[]);
  const matched=sourceSlots({...rev,boundaries:slots},primary.quad,found,id);
  const others=slots.filter(b=>b.enabled&&b.id!==id);
  const allBlank=others.every(b=>!b.corners&&!b.referenceMargins);
  const ordered=found.filter(q=>primary.quad&&relateQuads(primary.quad,q).containment==="contains").sort((a,b)=>Math.abs(polygonArea(b))-Math.abs(polygonArea(a)));
  if(allBlank&&ordered.length===others.length&&ordered.every((q,i)=>!i||relateQuads(ordered[i-1],q).containment==="contains"))others.forEach((b,i)=>matched.set(b.id,ordered[i]));
  return {...rev,boundaries:slots.map(b=>{
    if(b.id===id)return {...b,corners:primary.locked&&b.corners?b.corners:primary.quad,cornerStatus:primary.locked?"manual":primary.quad?"direct":"unresolved"};
    const old=reference&&b.corners?marginFractions(reference,b.corners):null;
    const refFeature=b.referenceMargins??(old?[old.top,old.right,old.bottom,old.left] as [number,number,number,number]:undefined);
    if(b.locks.anchors&&b.corners)return {...b,referenceMargins:refFeature};
    const q=matched.get(b.id)??null;
    const next=primary.quad&&q?marginFractions(primary.quad,q):null;
    return {...b,corners:q,referenceMargins:refFeature??(next?[next.top,next.right,next.bottom,next.left] as [number,number,number,number]:undefined),cornerStatus:q?"direct":"unresolved"};
  })};
}

export function materializeBoundaries(
  rev: CalibrationRevision,
  set: BoundarySet,
  primary: { quad: Quad | null; locked: boolean },
): CalibrationRevision {
  if (rev.boundaries.length > 1) return assignExistingSlots(rev, set, primary);
  const previous = new Map(rev.boundaries.map((boundary) => [boundary.id, boundary]));
  const slots: BoundaryDef[] = [];
  const first = normalizeBoundary(previous.get("b1"), 1);
  const holdPrimary = primary.locked || first.locks.anchors;
  slots.push({
    ...first,
    corners: holdPrimary ? (first.corners ?? primary.quad) : primary.quad,
    cornerStatus: (!primary.quad && !holdPrimary ? "unresolved" : holdPrimary ? "manual" : "direct") as CornerStatus,
    enabled: true,
    policy: "required",
  });
  const rest = set.found.filter((item) => item.status === "direct" && item.quad && (!primary.quad || cornerMove(item.quad, primary.quad) > 12));
  let number = 2;
  for (const item of rest) {
    const prev = normalizeBoundary(previous.get(`b${number}`), number);
    const hold = prev.locks.anchors && !!prev.corners;
    slots.push({
      ...prev,
      id: `b${number}`,
      label: prev.label || `Boundary ${number}`,
      corners: hold ? prev.corners : item.quad,
      cornerStatus: (hold ? prev.cornerStatus : item.status === "extra" ? "extra" : "direct") as CornerStatus,
      policy: item.status === "extra" ? "optional" : "required",
      roles: ["reference", "supporting"],
      enabled: true,
    });
    number += 1;
  }
  for (const item of set.found.filter((entry) => entry.status === "unresolved")) {
    const prev = normalizeBoundary(previous.get(`b${number}`), number);
    slots.push({
      ...prev,
      id: `b${number}`,
      label: prev.label || `Boundary ${number}`,
      corners: prev.locks.anchors ? prev.corners : null,
      cornerStatus: prev.locks.anchors && prev.corners ? prev.cornerStatus : "unresolved",
      policy: "required",
      enabled: true,
    });
    number += 1;
    void item;
  }
  return { ...rev, boundaries: slots.length ? slots : rev.boundaries };
}

export function relationshipNote(quads: Quad[]): string {
  if (quads.length < 2) return "No second boundary to compare. Inference was not used.";
  const notes: string[] = [];
  const outer = quads[0];
  for (let index = 1; index < quads.length; index++) {
    const inner = quads[index];
    const margins = [0, 1, 2, 3].map((edge) => {
      const line = lineThrough(outer[edge], outer[(edge + 1) % 4]);
      const mid = { x: (inner[edge].x + inner[(edge + 1) % 4].x) / 2, y: (inner[edge].y + inner[(edge + 1) % 4].y) / 2 };
      return line ? pointLineDistance(mid, line) : 0;
    });
    notes.push(
      `Boundary ${index + 1} margins against boundary 1: ${margins.map((margin) => margin.toFixed(1)).join(", ")} px. These are direct measurements, not an inferred edge.`,
    );
  }
  return notes.join(" ");
}

function withCountGate(candidate: Candidate, evidence: Evidence, pass: boolean, detail: string): { candidate: Candidate; evidence: Evidence } {
  const gate: GateResult = { id: "boundary-count", level: "review", pass, detail };
  const gates = [...candidate.gates.filter((item) => item.id !== "boundary-count"), gate];
  return {
    candidate: { ...candidate, gates, resolved: gates.every((item) => item.pass) },
    evidence: { ...evidence, warnings: pass ? evidence.warnings : [...evidence.warnings, detail] },
  };
}

function boundaryRecord(source: SourceRecord, boundary: BoundaryDef, pass: number, revisionId: string, raster: Raster): Evidence {
  const measured = boundary.corners ? measureEdges(raster, boundary.corners, boundary.sensitivity, boundary.searchRadius || 8) : null;
  const support = Object.fromEntries(EDGE_IDS.map((id, index) => [id, measured ? measured.support[index] : 0])) as Record<EdgeId, number>;
  const residualPx = Object.fromEntries(EDGE_IDS.map((id, index) => [id, measured ? measured.residualPx[index] : 0])) as Record<EdgeId, number>;
  const reasons = Object.fromEntries(
    EDGE_IDS.map((id) => [
      id,
      boundary.cornerStatus === "unresolved" ? `${id} unresolved` : `${id} support ${support[id].toFixed(2)}, residual ${residualPx[id].toFixed(1)} px`,
    ]),
  ) as Record<EdgeId, string>;
  const mean = measured ? measured.support.reduce((sum, value) => sum + value, 0) / 4 : null;
  return {
    id: `ev_${source.id}_p${pass}_${boundary.id}`,
    sourceId: source.id,
    boundaryId: boundary.id,
    pass,
    profileRevisionId: revisionId,
    corners: boundary.corners,
    lines: null,
    edgeProvenance: Object.fromEntries(
      EDGE_IDS.map((id) => [id, boundary.cornerStatus === "direct" ? "direct" : boundary.cornerStatus === "manual" ? "manual" : "uncertain"]),
    ) as Record<EdgeId, Provenance>,
    support,
    residualPx,
    edgeReasons: reasons,
    sampleSeparation: null,
    overlayPoints: [],
    contour: null,
    cornerRadiusPx: null,
    foregroundFraction: 0,
    alternateQuads: [],
    confident: false,
    warnings: [
      boundary.cornerStatus === "unresolved"
        ? "Expected boundary has no measured corners."
        : `Recorded ${boundary.cornerStatus} ${boundary.label}. Mean support ${mean == null ? "n/a" : mean.toFixed(2)}.`,
    ],
    score: scoreFrom({
      edgeSupport: mean,
      sampleSeparation: null,
      residual: measured ? 1 - Math.max(0, Math.min(1, measured.residualPx.reduce((sum, value) => sum + value, 0) / 24)) : null,
      coverage: null,
      consistency: null,
    }),
  };
}

export type AnalysisCycle = {
  batch: BatchState;
  passesRun: number;
  stopReport: string | null;
  revision: CalibrationRevision | null;
};

function viewRaster(raster: Raster, turns: 0 | 1 | 2 | 3): Raster {
  if (!turns) return raster;
  return applyOrientation(raster, exifForViewTurns(turns)).raster;
}

function mapQuad(quad: Quad, width: number, height: number, turns: 0 | 1 | 2 | 3, direction: "to-view" | "to-canonical"): Quad {
  const map = direction === "to-view" ? canonicalToView : viewToCanonical;
  return quad.map((point) => map(point, width, height, turns)) as Quad;
}

function mapDetection(detection: Detection, width: number, height: number, turns: 0 | 1 | 2 | 3): Detection {
  if (!turns) return detection;
  const map = (point: { x: number; y: number }) => viewToCanonical(point, width, height, turns);
  return {
    ...detection,
    corners: detection.corners ? (detection.corners.map(map) as Quad) : null,
    lines: null,
    overlayPoints: detection.overlayPoints.map(map),
    contour: detection.contour ? detection.contour.map(map) : null,
    alternateQuads: detection.alternateQuads.map((quad) => quad.map(map) as Quad),
    ranked: detection.ranked.map((item) => ({ ...item, quad: item.quad.map(map) as Quad })),
  };
}

/**
 * Reads original rasters and writes ledger records only.
 * A later pass may look near a rectified inset from other photographs.
 * That inset is a place to search, not an observation, and a worse measurement is not kept.
 */
export type RasterPool = {
  signal?: AbortSignal;
  acquire(id: string): Promise<Raster | null> | Raster | null;
  release?(id: string): void;
};

async function borrowRaster(
  rasters: Map<string, Raster> | RasterPool,
  id: string,
): Promise<{ raster: Raster | null; done: () => void }> {
  if (rasters instanceof Map) return { raster: rasters.get(id) ?? null, done: () => {} };
  rasters.signal?.throwIfAborted();
  const raster = await rasters.acquire(id);
  if (rasters.signal?.aborted) { rasters.release?.(id); rasters.signal.throwIfAborted(); }
  return { raster, done: () => rasters.release?.(id) };
}

export async function analyzeBatch(
  batch: BatchState,
  rasters: Map<string, Raster> | RasterPool,
  passes: number,
  earlyStop: boolean,
  proposals?: ReadonlyMap<string, Quad | null>,
  onProgress?: (done: number, total: number) => void | Promise<void>,
  options?: { stopWhenResolved?: boolean; onlySourceIds?: readonly string[] },
): Promise<AnalysisCycle> {
  const revision = activeRevision(batch);
  if (!revision) throw new Error("No calibration revision.");
  const limited = new Set(options?.onlySourceIds ?? []);
  const inPass = (id: string) => !limited.size || limited.has(id);
  const requested = Math.max(1, Math.min(10, Math.round(passes)));
  const evidence = limited.size ? batch.evidence.filter((item) => !limited.has(item.sourceId)) : batch.evidence.slice();
  let passesRun = 0;
  let stopReport: string | null = null;
  const previousBySource = new Map<string, Candidate>();
  const bestEvidence = new Map<string, Evidence>();
  const bestDetection = new Map<string, Detection>();
  let referenceDetection: Detection | null = null;
  let referenceCorners: Quad | null = null;
  let referenceLocked = false;
  const referenceId = revision.sourceReferenceId ?? batch.sources[0]?.id ?? null;
  const planned = Math.max(
    1,
    batch.sources.filter((source) => !batch.exclusions.includes(source.id) && inPass(source.id) && (rasters instanceof Map ? rasters.has(source.id) : true)).length * requested,
  );
  const totalUnits = planned * 100;
  let completed = 0;
  const seen = new Map<string, Detection>();
  const guides = new Map<string, { scales?: number[]; insets?: MarginFractions[] }>();
  let cohortNote = "";
  const previousInner = new Map<string, Quad | null>();
  const profileFor = (sourceId: string) => {const resolved=revisionForSource(batch,sourceId);if(!resolved)throw new Error(`Source ${sourceId} has an unresolved profile assignment.`);return resolved;};
  const analyzedProfiles = new Set(
    batch.sources.filter((source) => !batch.exclusions.includes(source.id)).map((source) => profileFor(source.id).profileId),
  );
  const priorSame = batch.candidates.filter((candidate) => {
    const owner = batch.revisions.find((item) => item.id === candidate.profileRevisionId);
    return owner ? analyzedProfiles.has(owner.profileId) : analyzedProfiles.has(revision.profileId);
  });
  let candidates = limited.size
    ? batch.candidates.filter((candidate) => !limited.has(candidate.sourceId))
    : batch.candidates.filter((candidate) => {
    const owner = batch.revisions.find((item) => item.id === candidate.profileRevisionId);
    return owner ? !analyzedProfiles.has(owner.profileId) : false;
  });

  for (let pass = 1; pass <= requested; pass++) {
    const passCandidates: Candidate[] = [];
    const passEvidence: Evidence[] = [];
    const targets = batch.sources.filter((source) => !batch.exclusions.includes(source.id) && inPass(source.id));
    // Detection within a pass is independent. Run up to the worker-pool size at once.
    const concurrency = 2;
    let cursor = 0;
    const results = new Map<string, { chosen: Candidate; retained: Evidence; detection: Detection; locked: boolean }>();
    const runOne = async (source: typeof targets[number]) => {
      const borrowed = await borrowRaster(rasters, source.id);
      const raster = borrowed.raster;
      if (!raster) {
        borrowed.done();
        throw new Error(`Original pixels for ${source.filename} are not in memory.`);
      }
      try {
        const profile = profileFor(source.id);
        const primaryId = primaryBoundary(profile).id;
        const guide = pass > 1 ? guides.get(profile.id) : undefined;
        const anchor = anchorFor(batch.anchors, source.id, primaryId, primaryId);
        const turns = source.viewTurns ?? 0;
        const view = viewRaster(raster, turns);
        const proposal = proposals?.get(source.id) ?? null;
        const raw = await detectInWorker(
          view,
          {
            ...detectParams(profile),
            proposal: proposal ? mapQuad(proposal, raster.width, raster.height, turns, "to-view") : null,
          },
          async (fraction) => {
            if (!onProgress) return;
            const done = Math.min(totalUnits - 1, Math.round((completed + Math.min(0.999, fraction)) * 100));
            await onProgress(done, totalUnits);
          },
          rasters instanceof Map ? undefined : rasters.signal,
        );
        const detection = mapDetection(
          augmentDetection(view, raw, profile.expectation, guide?.scales, guide?.insets),
          raster.width,
          raster.height,
          turns,
        );
        const locked = !!anchor?.userAdjusted;
        const built = buildCandidate({
          source,
          raster,
          revision: profile,
          corners: locked ? anchor.quad : detection.corners,
          userAdjusted: locked,
          userConfirmed: !!anchor?.confirmed,
          pass,
          detection,
        });
        const prev = previousBySource.get(source.id);
        const chosen = !prev || locked || better(built.candidate, prev) ? built.candidate : prev;
        return { sourceId: source.id, chosen, retained: chosen === built.candidate ? built.evidence : (bestEvidence.get(source.id) ?? built.evidence), detection: chosen === built.candidate ? detection : (bestDetection.get(source.id) ?? detection), locked, builtEvidence: built.evidence, builtDetection: detection, keptNew: chosen === built.candidate };
      } finally {
        borrowed.done();
      }
    };
    const workers: Promise<void>[] = [];
    const pump = async () => {
      while (cursor < targets.length) {
        const source = targets[cursor++];
        const result = await runOne(source);
        results.set(result.sourceId, result);
        if (result.keptNew) {
          bestEvidence.set(result.sourceId, result.builtEvidence);
          bestDetection.set(result.sourceId, result.builtDetection);
        }
        seen.set(result.sourceId, result.detection);
        completed += 1;
        if (onProgress) await onProgress(Math.min(totalUnits, completed * 100), totalUnits);
      }
    };
    for (let i = 0; i < Math.min(concurrency, targets.length); i++) workers.push(pump());
    await Promise.all(workers);
    for (const source of targets) {
      const result = results.get(source.id);
      if (!result) continue;
      passEvidence.push(result.retained);
      passCandidates.push(result.chosen);
      if (source.id === referenceId) {
        referenceDetection = result.detection;
        referenceCorners = result.chosen.corners;
        referenceLocked = result.locked;
      }
    }
    const exemplars = batch.sources.flatMap((source) => {
      if (batch.exclusions.includes(source.id)) return [];
      const detection = seen.get(source.id);
      if (detection?.corners && edgeMean(detection) >= 0.45) return [{ quad: detection.corners, width: source.width, height: source.height }];
      if (limited.size && !limited.has(source.id)) {
        const corners = latestCandidate(batch, source.id)?.corners ?? null;
        return corners ? [{ quad: corners, width: source.width, height: source.height }] : [];
      }
      return [];
    });
    const fraction = cohortFraction(exemplars);
    if (fraction) {
      for (let index = 0; index < passCandidates.length; index++) {
        const current = passCandidates[index];
        const source = batch.sources.find((item) => item.id === current.sourceId);
        if (!source || edgeMean(seen.get(source.id)) >= 0.34) continue;
        const profile = profileFor(source.id);
        const primaryId = primaryBoundary(profile).id;
        if (anchorFor(batch.anchors, source.id, primaryId, primaryId)?.userAdjusted) continue;
        const borrowed = await borrowRaster(rasters, source.id);
        try {
          const raster = borrowed.raster;
          if (!raster) continue;
          const turns = source.viewTurns ?? 0;
          const absolute = fraction.map((point) => ({ x: point.x * raster.width, y: point.y * raster.height })) as Quad;
          if (quadIssues(absolute).length) continue;
          const view = viewRaster(raster, turns);
          const raw = await detectInWorker(
            view,
            {
              ...detectParams(profile),
              proposal: mapQuad(absolute, raster.width, raster.height, turns, "to-view"),
            },
            async () => {},
            rasters instanceof Map ? undefined : rasters.signal,
          );
          const detection = mapDetection(raw, raster.width, raster.height, turns);
          if (!detection.corners || edgeMean(detection) < 0.34) continue;
          const built = buildCandidate({
            source,
            raster,
            revision: profile,
            corners: detection.corners,
            userAdjusted: false,
            userConfirmed: false,
            pass,
            detection,
          });
          if ((built.candidate.score.components.edgeSupport ?? 0) < 0.34) continue;
          passCandidates[index] = built.candidate;
          passEvidence[index] = built.evidence;
          seen.set(source.id, detection);
          bestEvidence.set(source.id, built.evidence);
          bestDetection.set(source.id, detection);
        } finally {
          borrowed.done();
        }
      }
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
    if (options?.stopWhenResolved && passCandidates.length > 0 && passCandidates.every((candidate) => candidate.resolved && !!candidate.corners)) {
      stopReport = `Stopped after ${pass} of ${requested} passes: every included photograph passed its current gates. No further pass was run.`;
      break;
    }
    if ((revision.expectation?.count ?? 1) > 1 || batch.revisions.some((item) => (item.expectation?.count ?? 1) > 1)) {
      const grouped = new Map<string, Array<{ sourceId: string; slot: string; margins: MarginFractions }>>();
      for (const source of batch.sources) {
        if (batch.exclusions.includes(source.id) || !inPass(source.id)) continue;
        const detection = seen.get(source.id);
        const borrowed = await borrowRaster(rasters, source.id);
        const raster = borrowed.raster;
        const profile = profileFor(source.id);
        if (!detection || !raster || (profile.expectation?.count ?? 1) <= 1) {
          borrowed.done();
          continue;
        }
        const set = selectBoundarySet(detection.ranked ?? [], profile.expectation, raster.width, raster.height);
        const direct = set.found.filter((item) => item.quad && item.status === "direct");
        const inner = direct[1]?.quad ?? null;
        const priorInner = previousInner.get(source.id) ?? null;
        if (inner && priorInner) moves.push(cornerMove(inner, priorInner));
        else if (!!inner !== !!priorInner) moves.push(1000);
        previousInner.set(source.id, inner);
        if (direct.length < 2 || !direct[0].quad) { borrowed.done(); continue; }
        for (let index = 1; index < direct.length; index++) {
          const quad = direct[index]?.quad;
          if (!quad) continue;
          const supported = measuredCohortRows([
            { sourceId: source.id, outer: direct[0].quad, inner: quad, raster, sensitivity: primaryBoundary(profile).sensitivity },
          ]);
          if (!supported.length) continue;
          const fractions = marginFractions(direct[0].quad, quad);
          if (!fractions) continue;
          const list = grouped.get(profile.id) ?? [];
          list.push({ sourceId: source.id, slot: String(index), margins: fractions });
          grouped.set(profile.id, list);
        }
        borrowed.done();
      }
      const notes: string[] = [];
      guides.clear();
      for (const [profileId, rows] of grouped) {
        const baseline = collectiveBaseline(rows);
        notes.push(baseline.note);
        if (baseline.insets.length) guides.set(profileId, { scales: baseline.scales, insets: baseline.insets });
      }
      cohortNote = notes.filter(Boolean).join(" ");
    }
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

  const profiles = new Map<string, CalibrationRevision>();
  const reports: string[] = [];
  for (const source of batch.sources) {
    if (limited.size) break;
    if (batch.exclusions.includes(source.id)) continue;
    const p = profileFor(source.id); if (profiles.has(p.id)) continue;
    const ref = referenceForProfile(batch, p);
    const detection = ref ? seen.get(ref.id) : undefined;
    if (!ref || !detection) { profiles.set(p.id,p); reports.push(`${p.profileName}: reference unavailable; secondary slots need review.`); continue; }
    const primaryId = primaryBoundary(p).id;
    const candidate = candidates.find(c=>c.sourceId===ref.id && c.boundaryId===primaryId);
    const manual = anchorFor(batch.anchors,ref.id,primaryId,primaryId);
    const expectation = p.expectation;
    let next = expectation.mode==='exact' && expectation.count===1 ? pinPrimary(p,candidate?.corners??null,!!manual?.userAdjusted,detection.confident) : materializeBoundaries(p,selectBoundarySet(detection.ranked??[],expectation,ref.width,ref.height),{quad:candidate?.corners??null,locked:!!manual?.userAdjusted});
    // Retain source-specific manual anchors. A reference coordinate is never reused as another source's corner.
    next = {...next,boundaries:next.boundaries.map(b=>{const a=anchorFor(batch.anchors,ref.id,b.id,primaryId);return a?.userAdjusted?{...b,corners:a.quad,cornerStatus:'manual' as const}:b;})};
    const refPrimary=next.boundaries.find(b=>b.id===primaryId)?.corners;
    next={...next,boundaries:next.boundaries.map(b=>{if(b.id===primaryId||!b.corners||!refPrimary||b.referenceMargins)return b;const m=marginFractions(refPrimary,b.corners);return m?{...b,referenceMargins:[m.top,m.right,m.bottom,m.left] as [number,number,number,number]}:b;})};
    profiles.set(p.id,next);
  }
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id) || !inPass(source.id)) continue;
    const p = profiles.get(profileFor(source.id).id) ?? profileFor(source.id);
    const detection = seen.get(source.id); const primaryId = primaryBoundary(p).id;
    const expectation = p.expectation;
    if (!detection) continue;
    const ix = candidates.findIndex(c=>c.sourceId===source.id&&c.boundaryId===primaryId);
    const ex = lastIndex(evidence,e=>e.sourceId===source.id&&e.boundaryId===primaryId);
    if (ix<0 || ex<0) continue;
    if (expectation.mode==='exact' && expectation.count===1 && p.boundaries.filter(b=>b.enabled).length===1) continue;
    const borrowed=await borrowRaster(rasters,source.id);
    try {
      const raster=borrowed.raster; if(!raster)throw new Error(`Original ${source.filename} unavailable during secondary measurement.`);
      const set=selectBoundarySet(detection.ranked??[],expectation,raster.width,raster.height);
      const found=set.found.flatMap(x=>x.quad&&x.status!=='extra'?[x.quad]:[]);
      const matched=sourceSlots(p,candidates[ix].corners,found,primaryId);
      let count=candidates[ix].corners?1:0;
      for(const b of p.boundaries.filter(b=>b.enabled&&b.id!==primaryId)){
        const anchor=anchorFor(batch.anchors,source.id,b.id,primaryId);
        const q=anchor?.userAdjusted?anchor.quad:source.id===(p.sourceReferenceId||referenceForProfile(batch,p)?.id)?b.corners:matched.get(b.id)??null;
        const built=buildCandidate({source,raster,revision:p,corners:q,userAdjusted:!!anchor?.userAdjusted,userConfirmed:!!anchor?.confirmed,pass:passesRun,detection:null,boundary:b});
        candidates.push(built.candidate); evidence.push(built.evidence); if(q&&built.candidate.gates.some(g=>g.id==='geometry-valid'&&g.pass))count++;
      }
      const countPass=expectation.mode==='discover'||(expectation.mode==='minimum'?count>=expectation.count:count===expectation.count);
      const note=`${source.filename}: ${count} assigned of ${expectation.count} expected. ${set.note}`;
      const gated=withCountGate(candidates[ix],evidence[ex],countPass,note); candidates[ix]=gated.candidate;evidence[ex]=gated.evidence;
      reports.push(note);
    } finally {borrowed.done();}
  }
  const working=profiles.get(revision.id)??revision;
  const report=reports.join(" ") || "Source-specific boundary analysis complete.";

  const regressions = regressionNotes(
    priorSame,
    candidates.filter((candidate) => {
      const owner = batch.revisions.find((item) => item.id === candidate.profileRevisionId);
      return owner ? analyzedProfiles.has(owner.profileId) : false;
    }),
    working.boundaries.map((boundary) => boundary.id),
  );
  const next: BatchState = {
    ...batch,
    revisions: limited.size ? batch.revisions : batch.revisions.map((item) => profiles.get(item.id) ?? item),
    evidence,
    candidates,
    passesRequested: limited.size ? batch.passesRequested : requested,
    passesCompleted: limited.size ? Math.max(batch.passesCompleted, passesRun) : passesRun,
    earlyStop,
    stopReport,
    phase: "review",
    detectionFingerprint: "",
    geometryFingerprint: "",
    boundaryReport: [report, cohortNote, regressions.length ? `Regressions: ${regressions.join(" ")}` : ""].filter(Boolean).join(" "),
    frozen: null,
    exports: [],
    instrumentation: {
      ...batch.instrumentation,
      analysisPasses: batch.instrumentation.analysisPasses + passesRun,
    },
  };
  refreshRelationGates(next);
  next.detectionFingerprint = batchDetectionFingerprint(next);
  next.geometryFingerprint = batchGeometryFingerprint(next);
  return { batch: next, passesRun, stopReport, revision: working };
}

function refreshRelationGates(batch:BatchState):void {
  for(const source of batch.sources){const rev=revisionForSource(batch,source.id);if(!rev)continue;const gates=relationGates(rev,id=>latestCandidate(batch,source.id,id));batch.candidates=batch.candidates.map(c=>{if(c.sourceId!==source.id)return c;const next=[...c.gates.filter(g=>g.id!=="independent-angle"&&!g.id.startsWith("margin:")&&!g.id.startsWith("aspect-relation:")&&!g.id.startsWith("angle:")),...gates];return {...c,gates:next,resolved:next.every(g=>g.pass)};});}
}

/** Relation gates and fingerprints after a measured corner change. Does not resample. */
export function sealMeasurements(batch: BatchState): BatchState {
  refreshRelationGates(batch);
  batch.detectionFingerprint = batchDetectionFingerprint(batch);
  batch.geometryFingerprint = batchGeometryFingerprint(batch);
  return batch;
}

function edgeMean(detection: Detection | undefined): number {
  if (!detection?.corners || !detection.support?.length) return 0;
  return detection.support.reduce((sum, value) => sum + value, 0) / detection.support.length;
}

function cohortFraction(items: Array<{ quad: Quad; width: number; height: number }>): Quad | null {
  if (!items.length) return null;
  const points = [0, 1, 2, 3].map((index) => {
    const xs = items.map((item) => item.quad[index].x / Math.max(1, item.width)).sort((a, b) => a - b);
    const ys = items.map((item) => item.quad[index].y / Math.max(1, item.height)).sort((a, b) => a - b);
    const mid = Math.floor(xs.length / 2);
    return { x: xs[mid], y: ys[mid] };
  });
  const quad = points as Quad;
  return quadIssues(quad.map((point) => ({ x: point.x * 200, y: point.y * 280 })) as Quad).length ? null : quad;
}

export function regressionNotes(
  before: Array<{ sourceId: string; boundaryId: string; resolved: boolean }>,
  after: Array<{ sourceId: string; boundaryId: string; resolved: boolean }>,
  boundaryIds: string[],
): string[] {
  const notes: string[] = [];
  for (const boundaryId of boundaryIds) {
    const sources = new Set(before.filter((item) => item.boundaryId === boundaryId).map((item) => item.sourceId));
    for (const sourceId of sources) {
      const prior = before.filter((item) => item.sourceId === sourceId && item.boundaryId === boundaryId).at(-1);
      const next = after.filter((item) => item.sourceId === sourceId && item.boundaryId === boundaryId).at(-1);
      if (prior?.resolved && next && !next.resolved) notes.push(`${sourceId} ${boundaryId} was resolved and is no longer.`);
    }
  }
  return notes;
}

export function exceptionGroups(batch: BatchState): Array<{ gate: string; sourceIds: string[]; filenames: string[]; details: string[] }> {
  const groups = new Map<string, { sourceIds: string[]; filenames: string[]; details: string[] }>();
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    const rev=revisionForSource(batch,source.id);
    const candidate=latestCandidate(batch,source.id);
    const issues=rev?inspectRelease(rev,id=>latestCandidate(batch,source.id,id),outputLayers(batch,rev),cropBoundary(rev).id,source.id,batch.evidence,'strict').issues:[];
    const failing = candidate?.gates.filter((item) => !item.pass) ?? [];
    const shapeOnly =
      !!rev &&
      !aspectIsUsable(rev.aspect) &&
      failing.length > 0 &&
      failing.every((item) => item.id === "aspect-set" || item.id === "mapping-valid" || item.id === "coverage");
    if (rev ? !issues.length : !!candidate?.resolved) continue;
    const gateId = candidate?.gates.find((item) => !item.pass)?.id ?? (issues[0] ? reviewGateId(issues[0].id, issues[0].kind) : null);
    const gate = shapeOnly ? "card-shape" : gateId ?? "unresolved";
    const group = groups.get(gate) ?? { sourceIds: [], filenames: [], details: [] };
    const statements = [...failing.map((item) => item.detail), ...issues.map((item) => item.detail)]
      .map((text) => text.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    for (const text of statements) {
      if (group.details.length >= 3 || group.details.includes(text)) continue;
      group.details.push(text);
    }
    group.sourceIds.push(source.id);
    group.filenames.push(source.filename);
    groups.set(gate, group);
  }
  return [...groups.entries()].map(([gate, group]) => ({ gate, ...group }));
}

/** One photograph. Does not replace the rest of the batch. */
export function remeasureSource(batch: BatchState, source: SourceRecord, raster: Raster): { candidates: Candidate[]; evidence: Evidence[] } {
  const revision = revisionForSource(batch, source.id);
  if (!revision) return { candidates: [], evidence: [] };
  const candidates: Candidate[] = [];
  const evidence: Evidence[] = [];
  const primaryId = primaryBoundary(revision).id;
  for (const boundary of revision.boundaries) {
    const anchor = anchorFor(batch.anchors, source.id, boundary.id, primaryId);
    const previous = latestCandidate(batch, source.id, boundary.id) ?? (boundary.id === primaryId ? latestCandidate(batch, source.id) : null);
    const corners = anchor?.quad ?? previous?.corners ?? (source.id === revision.sourceReferenceId ? boundary.corners : null);
    if (!corners && !previous) continue;
    const prior = batch.evidence.filter((item) => item.sourceId === source.id && item.boundaryId === boundary.id).at(-1);
    const detection = {
      corners,
      lines: prior?.lines ?? null,
      overlayPoints: prior?.overlayPoints ?? [],
      contour: previous?.contour ?? null,
      cornerRadiusPx: previous?.cornerRadiusPx ?? null,
      support: null,
      residualPx: null,
      foregroundFraction: prior?.foregroundFraction ?? 0,
      alternateQuads: prior?.alternateQuads ?? [],
      ranked: [],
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
      pass: previous?.pass ?? batch.passesCompleted,
      detection,
      boundary,
    });
    const countGate = previous?.gates.find((gate) => gate.id === "boundary-count");
    const kept = countGate ? withCountGate(built.candidate, built.evidence, countGate.pass, countGate.detail) : built;
    candidates.push(kept.candidate);
    evidence.push(kept.evidence);
  }
  return { candidates, evidence };
}

function retainedObservations(batch: BatchState, sourceId: string): Candidate[] {
  const revision = revisionForSource(batch, sourceId);
  if (!revision) return [];
  const usable = new Set(
    batch.revisions.filter((item) => item.profileId === revision.profileId && (item.id === revision.id || revisionDependency(item) === revisionDependency(revision))).map((item) => item.id),
  );
  return batch.candidates.filter((candidate) => {
    if (candidate.sourceId !== sourceId || !usable.has(candidate.profileRevisionId)) return false;
    const boundaryId = candidate.boundaryId;
    const anchor = anchorFor(batch.anchors, sourceId, boundaryId, primaryBoundary(revision).id);
    if (anchor?.userAdjusted && candidate.corners && anchor.quad.some((point, index) => point.x !== candidate.corners?.[index]?.x || point.y !== candidate.corners?.[index]?.y)) {
      return false;
    }
    return true;
  });
}

function unresolvedObservation(batch: BatchState, source: SourceRecord): Candidate | null {
  const revision = revisionForSource(batch, source.id);
  if (!revision) return null;
  const boundary = primaryBoundary(revision);
  return {
    id: `unresolved_${source.id}_${boundary.id}`,
    sourceId: source.id,
    boundaryId: boundary.id,
    profileRevisionId: revision.id,
    pass: batch.passesCompleted,
    corners: null,
    userAdjusted: false,
    homography: null,
    inverseHomography: null,
    aspectProvenance: "unset",
    referenceSize: null,
    canvas: null,
    coverage: null,
    contour: null,
    cornerRadiusPx: null,
    score: { version: EVIDENCE_VERSION, components: { edgeSupport: null, sampleSeparation: null, residual: null, coverage: null, consistency: null }, aggregate: null, note: "Not remeasured." },
    gates: [{ id: "remeasure", level: "review", pass: false, detail: `${source.filename} was not decoded, so it was not remeasured. Open it and measure again.` }],
    resolved: false,
    warnings: [`${source.filename} was not decoded, so its earlier measurement was not reused.`],
  };
}

/** Recompute mapping, coverage, and scores from current corners without a new detection. */
export function remeasureBatch(batch: BatchState, rasters: Map<string, Raster>): BatchState {
  if (!batch.revisions.length) return batch;
  const measured = new Map<string, { candidates: Candidate[]; evidence: Evidence[] }>();
  for (const source of batch.sources) {
    const raster = rasters.get(source.id);
    if (!raster) continue;
    measured.set(source.id, remeasureSource(batch, source, raster));
  }
  return applyRemeasure(batch, measured);
}

export function applyRemeasure(batch: BatchState, measured: Map<string, { candidates: Candidate[]; evidence: Evidence[] }>): BatchState {
  const candidates: Candidate[] = [];
  const added: Evidence[] = [];
  for (const source of batch.sources) {
    const piece = measured.get(source.id);
    if (piece) {
      candidates.push(...piece.candidates);
      added.push(...piece.evidence);
      continue;
    }
    const kept = retainedObservations(batch, source.id);
    if (kept.length) {
      candidates.push(...kept);
      continue;
    }
    const unresolved = unresolvedObservation(batch, source);
    if (unresolved) candidates.push(unresolved);
  }
  const next = {
    ...batch,
    candidates,
    evidence: batch.evidence.concat(added),
    geometryFingerprint: batchGeometryFingerprint(batch),
    frozen: null,
    exports: [],
    phase: batch.phase === "import" ? "calibrate" : "review",
    instrumentation: { ...batch.instrumentation, remeasures: batch.instrumentation.remeasures + 1 },
  } satisfies BatchState;
  refreshRelationGates(next); return next;
}

export function evidenceForCandidate(batch: BatchState, candidate: Candidate): Evidence | null {
  const matches = batch.evidence.filter(
    (item) => item.sourceId === candidate.sourceId && item.boundaryId === candidate.boundaryId && item.profileRevisionId === candidate.profileRevisionId,
  );
  return matches.filter((item) => item.pass === candidate.pass).at(-1) ?? matches.at(-1) ?? null;
}

/** Presentation only. A corner set without an edge measurement stays a guide. */
export function observationKind(candidate: Candidate | null, evidence: Evidence | null, manual: boolean): "none" | "guide" | "uncertain" | "manual" | "measured" {
  const corners = candidate?.corners ?? evidence?.corners ?? null;
  if (!corners && !manual) return "none";
  const support = candidate?.score.components.edgeSupport ?? evidence?.score.components.edgeSupport ?? null;
  if (support == null) return corners || manual ? "guide" : "none";
  if (manual || candidate?.userAdjusted) return "manual";
  const failed = candidate?.gates.some((gate) => (gate.id === "geometry-valid" || gate.id === "edge-support") && !gate.pass);
  if (failed || (evidence != null && !evidence.confident && support < 0.45)) return "uncertain";
  return "measured";
}

export type PhotoStatus = "excluded" | "stale" | "unanalyzed" | "ready" | "attention";

export function photoStatus(batch: BatchState, sourceId: string, stale: boolean): PhotoStatus {
  if (batch.exclusions.includes(sourceId)) return "excluded";
  if (stale) return "stale";
  const revision = revisionForSource(batch, sourceId);
  const candidate = revision ? latestCandidate(batch, sourceId, primaryBoundary(revision).id) : latestCandidate(batch, sourceId);
  if (!candidate?.corners) return "unanalyzed";
  if (!revision) return candidate.resolved ? "ready" : "attention";
  const issues = inspectRelease(revision, (id) => latestCandidate(batch, sourceId, id), outputLayers(batch, revision), cropBoundary(revision).id, sourceId, batch.evidence, "strict").issues;
  return issues.length ? "attention" : "ready";
}

export function latestCandidate(batch: BatchState, sourceId: string, boundaryId?: string): Candidate | null {
  const revision = revisionForSource(batch, sourceId);
  if (!revision) return null;
  const family = batch.revisions.filter((item) => item.profileId === revision.profileId);
  const usableIds = new Set(
    family.filter((item) => item.id === revision.id || revisionDependency(item) === revisionDependency(revision)).map((item) => item.id),
  );
  const list = batch.candidates.filter(
    (candidate) => candidate.sourceId === sourceId && (!boundaryId || candidate.boundaryId === boundaryId) && usableIds.has(candidate.profileRevisionId),
  );
  if (!list.length) return null;
  const current = list.filter((candidate) => candidate.profileRevisionId === revision.id);
  const pool = current.length ? current : list;
  if (boundaryId) return pool[pool.length - 1];
  const cropId = cropBoundary(revision).id;
  const preferred = pool.filter((candidate) => candidate.boundaryId === cropId);
  return preferred.at(-1) ?? null;
}

export function tryFreeze(batch: BatchState, decision: "strict" | "best-effort", options?: {allowOmissions?:boolean; outputPolicy?: OutputPolicy}): { ok: true; batch: BatchState } | { ok: false; reason: string } {
  const revision = activeRevision(batch);
  if (!revision) return { ok: false, reason: "Nothing is calibrated." };
  if (batch.detectionFingerprint !== batchDetectionFingerprint(batch)) {
    return { ok: false, reason: "Detection settings changed after the last analysis. Run analysis again before freezing." };
  }
  if (batch.geometryFingerprint !== batchGeometryFingerprint(batch)) {
    return { ok: false, reason: "Corners, ratio, or offsets changed after the last measurement. Re-measure before freezing." };
  }
  const included = batch.sources.filter((s) => !batch.exclusions.includes(s.id));
  if (!included.length) return { ok: false, reason: "Every source is excluded." };
  const waived: string[] = [];
  const authorizedOmissions: NonNullable<FrozenPlan["authorizedOmissions"]> = [];
  const frozenSources: FrozenPlan["sources"] = [];
  for (const source of included) {
    const sourceRevision = revisionForSource(batch, source.id);
    if(!sourceRevision)return {ok:false,reason:`${source.filename}: unresolved calibration profile.`};
    const output = cropBoundary(sourceRevision);
    const layers = outputLayers(batch, sourceRevision);
    const lookup=(id:string)=>latestCandidate(batch,source.id,id);
    const review=inspectRelease(sourceRevision,lookup,layers,output.id,source.id,batch.evidence,decision,options?.allowOmissions??false);
    if(!review.ok)return {ok:false,reason:`${source.filename}: ${review.blocked.map(x=>x.detail).join(" ")}`};
    const geom=outputGeometry(sourceRevision,source,lookup,output);
    if(!geom.ok)return {ok:false,reason:`${source.filename}: ${geom.reason}`};
    if(geom.coverage<(sourceRevision.acceptance?.minCoverage??0.995)){
      if(decision==='strict')return {ok:false,reason:`${source.filename}: shared canvas coverage is below the configured minimum.`};
      waived.push(`${source.id}:shared-canvas-coverage`);
    }
    for(const issue of review.waived)waived.push(issue.id+": "+issue.detail);
    for(const issue of review.waived.filter(x=>x.kind==='layer-unavailable'))authorizedOmissions.push({sourceId:source.id,layerId:issue.layerId!,detail:issue.detail});
    const selected=layers.filter(l=>!review.omitted.includes(l.id));
    const observations=sourceRevision.boundaries.map(b=>({boundaryId:b.id,corners:lookup(b.id)?.corners??null}));
    const built=sourceLayerPolygons({layers:selected,observations,homography:geom.homography,canvas:geom.canvas});
    if(built.missing.length)return {ok:false,reason:built.missing.join(" ")};
    const outputRoles = ["corrected-master", ...built.masks.map(l=>l.role), ...geom.extra.map(l=>l.role)];
    const canonicalRoles = outputRoles.map(role=>role.trim().toLowerCase());
    if(canonicalRoles.some(role=>!role)||new Set(canonicalRoles).size!==canonicalRoles.length) return {ok:false,reason:`${source.filename}: output role names must be nonempty and unique, including corrected-master and any selected-crop.`};
    frozenSources.push({sourceId:source.id,sha256:source.sha256,candidateId:geom.candidate.id,profileId:sourceRevision.profileId,profileRevisionId:sourceRevision.id,
      perspectiveBoundaryId:sourceRevision.outputGeometry?.perspectiveBoundaryId??output.id,canvasBoundaryId:sourceRevision.outputGeometry?.canvasBoundaryId??output.id,cropBoundaryId:output.id,
      corners:cloneQuad(geom.candidate.corners!),homography:geom.homography.slice(),inverseHomography:geom.inverse.slice(),canvas:{...geom.canvas},contourPolicy:geom.contourPolicy,contour:geom.contour,
      warnings:[...geom.candidate.warnings,...review.waived.map(x=>x.detail)],uncertain:decision==='best-effort'||review.waived.length>0,aspectProvenance:geom.candidate.aspectProvenance,layers:[...built.masks,...geom.extra]});
  }
  const policy = options?.outputPolicy ? normalizeOutputPolicy(options.outputPolicy) : null;
  let sources = frozenSources;
  if (policy) {
    const encoded = assertEncodableFormat(policy.format);
    if (!encoded.ok) return { ok: false, reason: encoded.reason };
    const native = new Map(sources.map((source) => [source.sourceId, { width: source.canvas.width, height: source.canvas.height }]));
    const thresholdNote = thresholdPlanNote(policy);
    if (!isIdentityOutput(policy)) {
      const planned = planOutputs(sources.map((source) => ({ sourceId: source.sourceId, width: source.canvas.width, height: source.canvas.height })), policy);
      if (!planned.ok) return { ok: false, reason: `${planned.reason} ${planned.alternative}` };
      const byId = new Map(planned.outputs.map((item) => [item.sourceId, item]));
      const next: FrozenPlan["sources"] = [];
      for (const source of sources) {
        const item = byId.get(source.sourceId);
        if (!item) return { ok: false, reason: `${source.sourceId} is missing from the output plan.` };
        const placed = retargetSource(source, item);
        const notes = [...placed.warnings];
        if (item.padded) notes.push("Shared canvas padding is transparent. It is not photographed content and was not sampled from invented pixels.");
        if (item.padded && policy.fidelity === "threshold" && policy.format === "jpeg" && policy.thresholdPadding !== "preserve") {
          notes.push("Deck import may fill only this artificial padding. It does not resample or fill pixels inside the photograph.");
        }
        if (policy.fidelity === "optimized") notes.push(`Output linear retention is ${Math.round(linearRetention(policy.strength) * 100)}%. This is not a quality percentage. Detection was not changed.`);
        if (thresholdNote) notes.push(thresholdNote);
        next.push({ ...placed, nativeExtent: native.get(source.sourceId) ?? null, warnings: notes });
      }
      sources = next;
    } else {
      sources = sources.map((source) => ({
        ...source,
        nativeExtent: native.get(source.sourceId) ?? null,
        warnings: thresholdNote ? [...source.warnings, thresholdNote] : source.warnings,
      }));
    }
  }
  const plan: FrozenPlan = {
    id: `plan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    decision,
    createdAt: new Date().toISOString(),
    profileRevisionId: revision.id,
    detectionFingerprint: batch.detectionFingerprint ?? "",
    sources,
    waivedGates: waived,
    authorizedOmissions,
    outputPolicy: policy,
  };
  return {
    ok: true,
    batch: { ...batch, frozen: plan, phase: "frozen", exports: [] },
  };
}

export function batchDisposition(batch: BatchState): {
  total: number;
  included: number;
  resolved: number;
  review: number;
  invalid: number;
  excluded: number;
} {
  const included = batch.sources.filter((source) => !batch.exclusions.includes(source.id));
  let resolved = 0;
  let review = 0;
  let invalid = 0;
  for (const source of included) {
    const rev=revisionForSource(batch,source.id);
    if(rev){const issues=inspectRelease(rev,id=>latestCandidate(batch,source.id,id),outputLayers(batch,rev),cropBoundary(rev).id,source.id,batch.evidence,'strict').issues;if(issues.some(i=>i.kind==='output-invalid'))invalid++;else if(issues.length)review++;else resolved++;continue;}
    const records = batch.candidates.filter((candidate) => candidate.sourceId === source.id);
    const latest = new Map<string, Candidate>();
    for (const record of records) latest.set(record.boundaryId, record);
    const list = [...latest.values()];
    if (!list.length) {
      review += 1;
      continue;
    }
    if (list.some((candidate) => !candidate.corners || candidate.gates.some((gate) => gate.level === "mandatory" && !gate.pass))) invalid += 1;
    else if (list.some((candidate) => !candidate.resolved)) review += 1;
    else resolved += 1;
  }
  return { total: batch.sources.length, included: included.length, resolved, review, invalid, excluded: batch.exclusions.length };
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
