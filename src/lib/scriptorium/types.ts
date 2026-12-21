/** Geometric Ledger records. Image pixels never live in these objects. */

export type Point = { x: number; y: number };
export type Quad = [Point, Point, Point, Point];

/** ax + by + c = 0, with a² + b² = 1. */
export type LineEq = { a: number; b: number; c: number };

export type Raster = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

export type EdgeId = "top" | "right" | "bottom" | "left";
export const EDGE_IDS: EdgeId[] = ["top", "right", "bottom", "left"];

export type Provenance = "direct" | "inferred" | "manual" | "uncertain";

export type Sample = {
  id: string;
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
  patch: number;
  /** Spread of the patch. High values usually mean the patch crossed an edge. */
  dispersion?: number;
  provenance?: "auto" | "manual";
};

export type ContourPolicy = "rectangular" | "preserve-contour" | "inset";

export type BoundaryLocks = {
  sensitivity: boolean;
  colorTolerance: boolean;
  searchRadius: boolean;
  anchors: boolean;
  samples: boolean;
  offsets: boolean;
};

/** How many physical boundaries the search should look for. Not a crop count. */
export type CountMode = "exact" | "minimum" | "discover";

export type BoundaryExpectation = {
  mode: CountMode;
  /** Positive integer. Not silently clamped. */
  count: number;
};

export type CornerStatus = "empty" | "direct" | "manual" | "uncertain" | "inferred" | "unresolved" | "extra";

export type BoundaryDef = {
  id: string;
  label: string;
  planeGroup: string;
  policy: "required" | "optional" | "conditional";
  roles: Array<"reference" | "supporting" | "output-critical" | "canvas" | "crop" | "mask">;
  sensitivity: number;
  colorTolerance: number;
  /** Ridge search distance in source pixels. */
  searchRadius: number;
  locks: BoundaryLocks;
  /** Canonical corners for this boundary. Null means the slot is unresolved, not a guess. */
  corners: Quad | null;
  cornerStatus: CornerStatus;
  /** Optional dimensionless reference feature, retained when a slot is missing. */
  referenceMargins?: [number,number,number,number];
  insideSamples: Sample[];
  outsideSamples: Sample[];
  offsetGlobal: number;
  offsetPerEdge: Record<EdgeId, number>;
  offsetUnit: "px" | "relative";
  contourPolicy: ContourPolicy;
  enabled: boolean;
  /** Drawing only. Hiding a boundary does not remove it from the ledger. */
  visible: boolean;
  /** Drawing only. Not an analysis input. */
  overlayColor: string;
};

export type CompositionMode = "independent" | "partition" | "registered" | "tight" | "master";

export type LayerDef = {
  id: string;
  role: string;
  /** Boundary included in this mask, measured per photograph. */
  boundaryId: string;
  /** Optional hole. A hole does not by itself make the layer a complementary partition. */
  subtractBoundaryId?: string | null;
  /** False keeps the shared canvas. True is a tight copy with the origin recorded, not a new resample. */
  tight?: boolean;
  /** Independent masks may overlap. Only "partition" is checked for exclusive ownership. */
  mode?: CompositionMode;
  enabled: boolean;
};

export type AspectMode = "unset" | "known" | "estimated";

export type AspectSetting = {
  mode: AspectMode;
  /** Width ÷ height. Null until the user sets or accepts an estimate. */
  widthOverHeight: number | null;
  /** 0 means “match the longer photographed edge” once a quad exists. */
  longEdgePx: number;
  note: string;
};

export type CalibrationRevision = {
  id: string;
  version: number;
  parentId: string | null;
  sourceReferenceId: string | null;
  boundaries: BoundaryDef[];
  /** Search target. Independent of crop, mask, and pass count. */
  expectation: BoundaryExpectation;
  aspect: AspectSetting;
  /** Extra quarter-turns applied after the uppermost-edge rule. */
  orientationTurns: 0 | 1 | 2 | 3;
  /** Review tolerance for one corner in a shared plane. Not a physical measurement. */
  angularToleranceDeg: number;
  /** Opt-in independent perspective and canvas. Legacy plans use crop for both. */
  outputGeometry?: { perspectiveBoundaryId: string; canvasBoundaryId: string };
  /** Empty means the corrected master only. Masks do not change analysis. */
  layers: LayerDef[];
  /** Stable across revisions of the same calibration profile. */
  profileId: string;
  /** Stable name for this calibration population. Not a detection result. */
  profileName: string;
  /** Review bands for this profile. Defaults match the original fixed thresholds. */
  acceptance: AcceptancePolicy;
  createdAt: string;
};

export type GateResult = {
  id: string;
  level: "mandatory" | "review";
  pass: boolean;
  detail: string;
};

export type EvidenceScore = {
  version: "scriptorium-evidence-1";
  components: {
    edgeSupport: number | null;
    sampleSeparation: number | null;
    residual: number | null;
    coverage: number | null;
    consistency: number | null;
  };
  /** Mean of the components that were actually measured. Not a probability. */
  aggregate: number | null;
  note: string;
};

export type Evidence = {
  id: string;
  sourceId: string;
  boundaryId: string;
  pass: number;
  profileRevisionId: string;
  corners: Quad | null;
  lines: LineEq[] | null;
  edgeProvenance: Record<EdgeId, Provenance>;
  support: Record<EdgeId, number>;
  residualPx: Record<EdgeId, number>;
  /** Measured reason for each edge. A score is not a substitute for this. */
  edgeReasons: Record<EdgeId, string>;
  sampleSeparation: number | null;
  overlayPoints: Point[];
  contour: Point[] | null;
  cornerRadiusPx: number | null;
  foregroundFraction: number;
  /** Other complete quadrilaterals that lost the ranking. Display only. */
  alternateQuads: Quad[];
  /** False when a side lacks continuous support. Not a confirmation. */
  confident: boolean;
  warnings: string[];
  score: EvidenceScore;
};

export type CanvasSpec = {
  width: number;
  height: number;
  /** Rectified x of canvas pixel 0. */
  x0: number;
  /** Rectified y of canvas pixel 0. */
  y0: number;
};

export type Candidate = {
  id: string;
  sourceId: string;
  boundaryId: string;
  profileRevisionId: string;
  pass: number;
  corners: Quad | null;
  userAdjusted: boolean;
  homography: number[] | null;
  inverseHomography: number[] | null;
  aspectProvenance: AspectMode;
  referenceSize: { width: number; height: number } | null;
  canvas: CanvasSpec | null;
  coverage: number | null;
  contour: Point[] | null;
  cornerRadiusPx: number | null;
  score: EvidenceScore;
  gates: GateResult[];
  resolved: boolean;
  warnings: string[];
};

export type ImportCensusEntry = {
  entryId: string;
  originalPath: string;
  ordinal: number;
  filename: string | null;
  sourceId: string | null;
  status: "imported" | "unpack-failed" | "decode-failed" | "limit";
  reason: string | null;
};

export type SourceRecord = {
  id: string;
  filename: string;
  sha256: string;
  byteLength: number;
  width: number;
  height: number;
  exifOrientation: number;
  orientationMapping: string;
  /** Clockwise quarter-turns after the canonical decode. Metadata only. */
  viewTurns: 0 | 1 | 2 | 3;
  orientationPipeline: string;
  importOrder: number;
  /** Original ZIP entry path, before a duplicate basename was renamed. Absent on a legacy session. */
  originalPath?: string;
  archiveOrdinal?: number;
  entryId?: string;
};

export type Anchor = {
  quad: Quad;
  confirmed: boolean;
  /** True when the user placed or moved it. Detection must not replace it. */
  userAdjusted: boolean;
};

export type FrozenSource = {
  sourceId: string;
  sha256: string;
  candidateId: string;
  profileRevisionId?: string;
  profileId?: string;
  perspectiveBoundaryId?: string;
  canvasBoundaryId?: string;
  cropBoundaryId?: string;
  corners: Quad;
  homography: number[];
  inverseHomography: number[];
  canvas: CanvasSpec;
  contourPolicy: ContourPolicy;
  contour: Point[] | null;
  warnings: string[];
  /** Waived review or best-effort geometry. An estimated aspect is not this flag. */
  uncertain: boolean;
  /** How the shared proportion was obtained. Independent of geometric uncertainty. */
  aspectProvenance?: AspectMode;
  /** Canvas-space masks from this source's own corners. Empty keeps a single file. */
  layers?: Array<{ role: string; polygon: Point[]; subtract?: Point[] | null; tight?: boolean; mode?: CompositionMode }>;
  /** Where the measured object sits on the export canvas. Null means the whole canvas. */
  outputPlacement?: { x: number; y: number; width: number; height: number } | null;
  /** Linear scale from the native master to the placed content. Absent means the native master. */
  outputScale?: number;
  /** Measured canvas before a Threshold or Optimized fit. Absent means the export canvas is that size. */
  nativeExtent?: { width: number; height: number } | null;
};

export type FrozenPlan = {
  id: string;
  decision: "strict" | "best-effort";
  createdAt: string;
  profileRevisionId: string;
  detectionFingerprint: string;
  sources: FrozenSource[];
  waivedGates: string[];
  authorizedOmissions?: Array<{sourceId:string;layerId:string;detail:string}>;
  /** Approved output settings. Absent means the native individual PNG master. */
  outputPolicy?: {
    version: 1;
    fidelity: "original" | "optimized" | "threshold";
    dimensions: "individual" | "uniform" | "grouped";
    strength: number;
    format: "png" | "jpeg";
    includeOriginals: boolean;
    padding: "transparent";
    filename: string;
    thresholdProfile?: "legacy" | "compact" | "standard" | "collector" | "archival" | null;
    package?: "studio" | "deck" | "future" | "current" | "reliquary";
    /** Encode-time deck fill. Absent on older plans means neutral white for artificial padding only. */
    thresholdPadding?: "neutral" | "color" | "preserve";
    thresholdPaddingColor?: string;
    sharedBackSourceId?: string | null;
    /** Empty keeps source collection order. Absent on older plans means the same. */
    cardOrder?: string[];
    backStatus?: "absent" | "designated" | "ambiguous" | "unavailable";
    reservedSourceIds?: string[];
  } | null;
};

export type ExportResult = {
  planId: string;
  sourceId: string;
  role: string;
  filename: string;
  width: number;
  height: number;
  sha256: string;
  status: "verified" | "failed";
  uncertain: boolean;
  warnings: string[];
  /** Tight-crop origin on the shared canvas. Registered layers stay at 0, 0. */
  originX?: number;
  originY?: number;
};

export type BatchState = {
  sources: SourceRecord[];
  revisions: CalibrationRevision[];
  activeRevisionId: string | null;
  referenceSourceId: string | null;
  anchors: Record<string, Anchor>;
  evidence: Evidence[];
  candidates: Candidate[];
  passesRequested: number;
  passesCompleted: number;
  earlyStop: boolean;
  stopReport: string | null;
  phase: "import" | "calibrate" | "review" | "frozen" | "exported";
  detectionFingerprint: string | null;
  geometryFingerprint: string | null;
  frozen: FrozenPlan | null;
  exports: ExportResult[];
  exclusions: string[];
  /** Source id to profile id. Missing means the default profile, not whichever profile is open. */
  assignments: Record<string, string>;
  /** Source id to a specific revision id. Only set when the user pins an older revision. */
  pins: Record<string, string>;
  /** Shared output masks. Null means each source uses its own profile's layers. */
  composition: LayerDef[] | null;
  /** Human-readable found-versus-expected note. Not a confidence score. */
  boundaryReport: string | null;
  /** Eligible archive entries, including ones that never became a photograph. */
  importCensus?: ImportCensusEntry[];
  /** Upload name without .zip. Not guessed from a renamed photograph. */
  archiveStem?: string | null;
  censusComplete?: boolean;
  instrumentation: {
    analysisPasses: number;
    remeasures: number;
    finalResamples: number;
    previewResamples: number;
    outputFilesWritten: number;
    aiCalls: number;
    aiAttempts: number;
    aiSuccesses: number;
    aiErrors: number;
    aiCacheHits: number;
  };
};

export const EVIDENCE_VERSION = "scriptorium-evidence-1" as const;
export const EVIDENCE_THRESHOLD = 0.45;
export const COVERAGE_PASS = 0.995;

export type AcceptancePolicy = {
  /** Review fails an edge below this support. Not a probability. */
  minEdgeSupport: number;
  /** Review fails an edge above this residual, in source pixels. */
  maxResidualPx: number;
  /** Review threshold for the aggregate evidence score. Not a probability. */
  evidenceThreshold: number;
  /** Fraction of the canvas that must have a real source sample. */
  minCoverage: number;
  marginTolerance?: number;
  aspectTolerance?: number;
  allowInferred?: boolean;
};

export function defaultAcceptance(): AcceptancePolicy {
  return { minEdgeSupport: 0.34, maxResidualPx: 6, evidenceThreshold: EVIDENCE_THRESHOLD, minCoverage: COVERAGE_PASS };
}
export const PROMPT_VERSION = "scriptorium-boundary-v2";
export const VISION_MODEL = "grok-4.5";
/** Host-tested practical maximum. Requests above this are rejected, not clamped. */
export const BOUNDARY_COUNT_MAX = 8;
