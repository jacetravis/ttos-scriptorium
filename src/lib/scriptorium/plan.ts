import { detectReporting, measureEdges, type DetectParams, type Detection } from "./detect.ts";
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
    earlyStop: false,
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
    boundaries: revision.boundaries.map((boundary) => ({
      id: boundary.id,
      sensitivity: boundary.sensitivity,
      colorTolerance: boundary.colorTolerance,
      searchRadius: boundary.searchRadius,
      enabled: boundary.enabled,
      policy: boundary.policy,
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
  return activeRevision(batch);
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
      revision: item.id,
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
    layers: (rev.layers ?? []).map((layer) => ({
      id: layer.id,
      role: layer.role,
      boundaryId: layer.boundaryId,
      subtractBoundaryId: layer.subtractBoundaryId ?? null,
      tight: !!layer.tight,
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
  const acceptance = { ...defaultAcceptance(), ...(input.revision.acceptance ?? {}) };
  const corners = input.corners ? cloneQuad(input.corners) : null;
  const issues = quadIssues(corners);
  const measured = corners ? measureEdges(input.raster, corners, boundary.sensitivity) : null;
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
      const supportValue = support[id];
      const residual = residualPx[id];
      const weak = supportValue < acceptance.minEdgeSupport || residual > acceptance.maxResidualPx;
      return [id, weak ? `${id} support ${supportValue.toFixed(2)} residual ${residual.toFixed(1)} px` : `${id} support ${supportValue.toFixed(2)}`];
    }),
  ) as Record<EdgeId, string>;
  const weakEdges = EDGE_IDS.filter((id) => support[id] < acceptance.minEdgeSupport || residualPx[id] > acceptance.maxResidualPx);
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

  const separation = sampleSeparation(boundary);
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
    pass: weakEdges.length === 0 || input.userConfirmed,
    detail: weakEdges.length
      ? `${edgeHoldWaived ? "Explicit confirmation waives this review hold only. " : ""}Weak required edges: ${weakEdges.join(", ")}. ${weakEdges.map((id) => edgeReasons[id]).join("; ")}. The aggregate score does not waive this.`
      : "Each required edge is inside the review band for support and residual.",
  });
  const tolerance = input.revision.angularToleranceDeg ?? 5;
  const others = input.revision.boundaries.filter((item) => item.corners && item.id !== boundary.id);
  const relations = corners ? others.map((item) => relateQuads(corners, item.corners as Quad)) : [];
  const disagree = relations.filter(
    (relation) => (relation.containment === "contains" || relation.containment === "inside") && relation.maxCornerDeg > tolerance,
  );
  gates.push({
    id: "independent-angle",
    level: "review",
    pass: disagree.length === 0,
    detail: relations.length
      ? `${relations.map((relation) => relation.note).join(" ")} Tolerance ${tolerance.toFixed(1)}° is per corner, not a mean that can hide one bad corner.`
      : "Only one boundary is on the ledger, so there is no second measurement to compare in the rectified plane. Angles are not forced and then congratulated.",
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

function assignExistingSlots(
  rev: CalibrationRevision,
  set: BoundarySet,
  primary: { quad: Quad | null; locked: boolean },
): CalibrationRevision {
  const slots = rev.boundaries.map((boundary, index) => normalizeBoundary(boundary, index + 1));
  const primaryId = primaryBoundary(rev).id;
  const quads = set.found.filter((item) => item.quad);
  const usedSlots = new Set<number>();
  const usedQuads = new Set<number>();
  const pairs: Array<{ slot: number; quad: number; cost: number }> = [];
  quads.forEach((item, quadIndex) => {
    slots.forEach((slot, slotIndex) => {
      if (!slot.corners || !item.quad) return;
      if (slot.locks.anchors) return;
      const previous = Math.abs(polygonArea(slot.corners));
      const next = Math.abs(polygonArea(item.quad));
      pairs.push({ slot: slotIndex, quad: quadIndex, cost: Math.abs(previous - next) / Math.max(previous, 1) });
    });
  });
  pairs.sort((a, b) => a.cost - b.cost);
  for (const pair of pairs) {
    if (pair.cost > 0.45 || usedSlots.has(pair.slot) || usedQuads.has(pair.quad)) continue;
    usedSlots.add(pair.slot);
    usedQuads.add(pair.quad);
    const item = quads[pair.quad];
    slots[pair.slot] = {
      ...slots[pair.slot],
      corners: item.quad,
      cornerStatus: item.status === "extra" ? "extra" : "direct",
    };
  }
  slots.forEach((slot, index) => {
    if (usedSlots.has(index)) return;
    if (slot.locks.anchors && slot.corners) return;
    if (slot.id === primaryId && primary.locked && (slot.corners || primary.quad)) {
      slots[index] = { ...slot, corners: slot.corners ?? primary.quad, cornerStatus: "manual" };
      return;
    }
    if (slot.corners) slots[index] = { ...slot, corners: null, cornerStatus: "unresolved" };
  });
  return { ...rev, boundaries: slots };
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
  const rest = set.found.filter((item) => item.quad && (!primary.quad || cornerMove(item.quad, primary.quad) > 12));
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
  acquire(id: string): Promise<Raster | null> | Raster | null;
  release?(id: string): void;
};

async function borrowRaster(
  rasters: Map<string, Raster> | RasterPool,
  id: string,
): Promise<{ raster: Raster | null; done: () => void }> {
  if (rasters instanceof Map) return { raster: rasters.get(id) ?? null, done: () => {} };
  const raster = await rasters.acquire(id);
  return { raster, done: () => rasters.release?.(id) };
}

export async function analyzeBatch(
  batch: BatchState,
  rasters: Map<string, Raster> | RasterPool,
  passes: number,
  earlyStop: boolean,
  proposals?: ReadonlyMap<string, Quad | null>,
  onProgress?: (done: number, total: number) => void | Promise<void>,
): Promise<AnalysisCycle> {
  const revision = activeRevision(batch);
  if (!revision) throw new Error("No calibration revision.");
  const requested = Math.max(1, Math.min(10, Math.round(passes)));
  const evidence = batch.evidence.slice();
  let passesRun = 0;
  let stopReport: string | null = null;
  const previousBySource = new Map<string, Candidate>();
  let referenceDetection: Detection | null = null;
  let referenceCorners: Quad | null = null;
  let referenceLocked = false;
  const referenceId = revision.sourceReferenceId ?? batch.sources[0]?.id ?? null;
  const planned = Math.max(
    1,
    batch.sources.filter((source) => !batch.exclusions.includes(source.id) && (rasters instanceof Map ? rasters.has(source.id) : true)).length * requested,
  );
  const totalUnits = planned * 100;
  let completed = 0;
  const seen = new Map<string, Detection>();
  const guides = new Map<string, { scales?: number[]; insets?: MarginFractions[] }>();
  let cohortNote = "";
  const previousInner = new Map<string, Quad | null>();
  const profileFor = (sourceId: string) => revisionForSource(batch, sourceId) ?? revision;
  const analyzedProfiles = new Set(
    batch.sources.filter((source) => !batch.exclusions.includes(source.id)).map((source) => profileFor(source.id).profileId),
  );
  const priorSame = batch.candidates.filter((candidate) => {
    const owner = batch.revisions.find((item) => item.id === candidate.profileRevisionId);
    return owner ? analyzedProfiles.has(owner.profileId) : analyzedProfiles.has(revision.profileId);
  });
  let candidates = batch.candidates.filter((candidate) => {
    const owner = batch.revisions.find((item) => item.id === candidate.profileRevisionId);
    return owner ? !analyzedProfiles.has(owner.profileId) : false;
  });

  for (let pass = 1; pass <= requested; pass++) {
    const passCandidates: Candidate[] = [];
    const passEvidence: Evidence[] = [];
    for (const source of batch.sources) {
      if (batch.exclusions.includes(source.id)) continue;
      const borrowed = await borrowRaster(rasters, source.id);
      const raster = borrowed.raster;
      if (!raster) {
        borrowed.done();
        throw new Error(`Original pixels for ${source.filename} are not in memory.`);
      }
      const profile = profileFor(source.id);
      const primaryId = primaryBoundary(profile).id;
      const guide = pass > 1 ? guides.get(profile.id) : undefined;
      const anchor = anchorFor(batch.anchors, source.id, primaryId, primaryId);
      const turns = source.viewTurns ?? 0;
      const view = viewRaster(raster, turns);
      const proposal = proposals?.get(source.id) ?? null;
      const raw = await detectReporting(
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
      );
      const detection = mapDetection(
        augmentDetection(view, raw, profile.expectation, guide?.scales, guide?.insets),
        raster.width,
        raster.height,
        turns,
      );
      seen.set(source.id, detection);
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
      const chosen = !prev || locked || better(built.candidate, prev) ? built.candidate : { ...prev, pass };
      if (chosen === built.candidate) passEvidence.push(built.evidence);
      else {
        passEvidence.push({ ...built.evidence, corners: chosen.corners, warnings: [...built.evidence.warnings, "Kept the earlier corner set; this pass was not better supported."] });
      }
      passCandidates.push(chosen);
      if (source.id === referenceId) {
        referenceDetection = detection;
        referenceCorners = chosen.corners;
        referenceLocked = locked;
      }
      completed += 1;
      borrowed.done();
      if (onProgress) await onProgress(Math.min(totalUnits, completed * 100), totalUnits);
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
    if ((revision.expectation?.count ?? 1) > 1 || batch.revisions.some((item) => (item.expectation?.count ?? 1) > 1)) {
      const grouped = new Map<string, Array<{ sourceId: string; slot: string; margins: MarginFractions }>>();
      for (const source of batch.sources) {
        if (batch.exclusions.includes(source.id)) continue;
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
        if (direct.length < 2 || !direct[0].quad) continue;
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

  const expectation = revision.expectation ?? { mode: "exact" as const, count: 1 };
  const borrowedReference = referenceId ? await borrowRaster(rasters, referenceId) : null;
  const referenceRaster = borrowedReference?.raster ?? undefined;
  let working = revision;
  let report =
    expectation.mode === "exact" && expectation.count === 1
      ? "Expected 1 boundary. Search uses the outer measured object. Additional artwork lines are not extra borders unless you raise the count."
      : "No reference photograph was available for a boundary set.";
  if (referenceRaster && referenceDetection && expectation.mode === "exact" && expectation.count === 1) {
    working = pinPrimary(revision, referenceCorners, referenceLocked, !!referenceDetection.confident);
  } else if (referenceRaster && referenceDetection) {
    const set = selectBoundarySet(referenceDetection.ranked ?? [], expectation, referenceRaster.width, referenceRaster.height);
    working = materializeBoundaries(revision, set, { quad: referenceCorners, locked: referenceLocked });
    report = `${set.note} ${relationNote(working.boundaries.flatMap((boundary) => (boundary.corners ? [boundary.corners] : [])))}`.trim();
    const countPass = set.unresolved === 0 && (expectation.mode !== "exact" || set.extras === 0);
    const candidateIndex = candidates.findIndex((candidate) => candidate.sourceId === referenceId);
    const evidenceIndex = lastIndex(evidence, (item) => item.sourceId === referenceId && item.boundaryId === primaryBoundary(revision).id);
    if (candidateIndex >= 0 && evidenceIndex >= 0) {
      const gated = withCountGate(candidates[candidateIndex], evidence[evidenceIndex], countPass, report);
      candidates[candidateIndex] = gated.candidate;
      evidence[evidenceIndex] = gated.evidence;
    }
    const source = batch.sources.find((item) => item.id === referenceId);
    if (source) {
      for (const boundary of working.boundaries) {
        if (boundary.id === primaryBoundary(working).id) continue;
        if (!boundary.corners) {
          evidence.push(boundaryRecord(source, boundary, passesRun, working.id, referenceRaster));
          continue;
        }
        const built = buildCandidate({
          source,
          raster: referenceRaster,
          revision: working,
          corners: boundary.corners,
          userAdjusted: false,
          userConfirmed: false,
          pass: passesRun,
          detection: null,
          boundary,
        });
        candidates.push(built.candidate);
        evidence.push(built.evidence);
      }
    }
  }
  borrowedReference?.done();

  if (!(expectation.mode === "exact" && expectation.count === 1)) {
    for (const source of batch.sources) {
      if (batch.exclusions.includes(source.id) || source.id === referenceId) continue;
      const detection = seen.get(source.id);
      const borrowed = await borrowRaster(rasters, source.id);
      const raster = borrowed.raster;
      const profile = profileFor(source.id);
      const expected = profile.expectation ?? expectation;
      if (!detection || !raster || (expected.mode === "exact" && expected.count === 1)) {
        borrowed.done();
        continue;
      }
      const set = selectBoundarySet(detection.ranked ?? [], expected, raster.width, raster.height);
      const countPass = set.unresolved === 0 && (expected.mode !== "exact" || set.extras === 0);
      const detail = `${source.filename}: ${set.note}`;
      const candidateIndex = candidates.findIndex((candidate) => candidate.sourceId === source.id && candidate.boundaryId === primaryBoundary(profile).id);
      const evidenceIndex = lastIndex(evidence, (item) => item.sourceId === source.id && item.boundaryId === primaryBoundary(profile).id);
      if (candidateIndex >= 0 && evidenceIndex >= 0) {
        const gated = withCountGate(candidates[candidateIndex], evidence[evidenceIndex], countPass, detail);
        candidates[candidateIndex] = gated.candidate;
        evidence[evidenceIndex] = gated.evidence;
      }
      profile.boundaries.forEach((boundary, index) => {
        if (boundary.id === primaryBoundary(profile).id) return;
        const item = set.found[index];
        if (!item?.quad) {
          evidence.push(boundaryRecord(source, { ...boundary, corners: null, cornerStatus: "unresolved" }, passesRun, profile.id, raster));
          return;
        }
        const built = buildCandidate({
          source,
          raster,
          revision: profile,
          corners: item.quad,
          userAdjusted: false,
          userConfirmed: false,
          pass: passesRun,
          detection: null,
          boundary: { ...boundary, corners: item.quad },
        });
        candidates.push(built.candidate);
        evidence.push(built.evidence);
      });
      borrowed.done();
    }
  }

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
    revisions: batch.revisions.map((item) => (item.id === working.id ? working : item)),
    evidence,
    candidates,
    passesRequested: requested,
    passesCompleted: passesRun,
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
  next.detectionFingerprint = batchDetectionFingerprint(next);
  next.geometryFingerprint = batchGeometryFingerprint(next);
  return { batch: next, passesRun, stopReport, revision: working };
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

export function exceptionGroups(batch: BatchState): Array<{ gate: string; sourceIds: string[]; filenames: string[] }> {
  const groups = new Map<string, { sourceIds: string[]; filenames: string[] }>();
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    const candidate = latestCandidate(batch, source.id);
    if (!candidate || candidate.resolved) continue;
    const gate = candidate.gates.find((item) => !item.pass)?.id ?? "unresolved";
    const group = groups.get(gate) ?? { sourceIds: [], filenames: [] };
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
  return {
    ...batch,
    candidates,
    evidence: batch.evidence.concat(added),
    geometryFingerprint: batchGeometryFingerprint(batch),
    frozen: null,
    exports: [],
    phase: batch.phase === "import" ? "calibrate" : "review",
    instrumentation: { ...batch.instrumentation, remeasures: batch.instrumentation.remeasures + 1 },
  };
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
  const chosen = preferred.length ? preferred : pool;
  return chosen[chosen.length - 1];
}

export function tryFreeze(batch: BatchState, decision: "strict" | "best-effort"): { ok: true; batch: BatchState } | { ok: false; reason: string } {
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
  const frozenSources: FrozenPlan["sources"] = [];
  for (const source of included) {
    const sourceRevision = revisionForSource(batch, source.id) ?? revision;
    const output = cropBoundary(sourceRevision);
    const layers = outputLayers(batch, sourceRevision);
    const candidate = latestCandidate(batch, source.id, output.id);
    if (!candidate) return { ok: false, reason: `${source.filename} has no analysis record for ${output.label}. Run analysis again.` };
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
    for (const boundary of sourceRevision.boundaries) {
      if (!boundary.enabled || boundary.id === output.id) continue;
      const layered = layers.some((layer) => layer.enabled && (layer.boundaryId === boundary.id || layer.subtractBoundaryId === boundary.id));
      const needed = boundary.policy === "required" || boundary.roles.includes("output-critical") || layered;
      if (!needed) continue;
      const other = latestCandidate(batch, source.id, boundary.id);
      if (!other || !other.corners) {
        if (!needed) continue;
        return { ok: false, reason: `${source.filename} is missing required ${boundary.label}. Selecting a different crop does not waive it.` };
      }
      const invalid = other.gates.filter((gate) => gate.level === "mandatory" && !gate.pass);
      if (invalid.length) {
        return { ok: false, reason: `${source.filename} ${boundary.label} has invalid geometry. Best effort cannot execute that.` };
      }
      const review = other.gates.filter((gate) => gate.level === "review" && !gate.pass);
      if (review.length && decision === "strict") {
        return { ok: false, reason: `${source.filename} ${boundary.label} is unresolved (${review.map((gate) => gate.id).join(", ")}). The crop record being valid does not waive it.` };
      }
      if (decision === "best-effort") for (const gate of review) waived.push(`${source.id}:${boundary.id}:${gate.id}`);
    }
    const homography = candidate.homography;
    const canvas = candidate.canvas;
    const observations = sourceRevision.boundaries.map((boundary) => ({
      boundaryId: boundary.id,
      corners: latestCandidate(batch, source.id, boundary.id)?.corners ?? null,
    }));
    const builtLayers = sourceLayerPolygons({ layers, observations, homography, canvas });
    const layerWarnings = builtLayers.missing;
    if (decision === "strict" && layerWarnings.length) return { ok: false, reason: layerWarnings.join(" ") };
    frozenSources.push({
      sourceId: source.id,
      sha256: source.sha256,
      candidateId: candidate.id,
      corners: cloneQuad(candidate.corners),
      homography: candidate.homography.slice(),
      inverseHomography: candidate.inverseHomography.slice(),
      canvas: { ...candidate.canvas },
      contourPolicy: output.contourPolicy,
      contour: candidate.contour ? candidate.contour.map((p) => ({ ...p })) : null,
      warnings: [...candidate.warnings, ...layerWarnings],
      uncertain: decision === "best-effort" || reviewFails.length > 0 || candidate.aspectProvenance === "estimated",
      layers: builtLayers.masks,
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
