import { ASPECT_SPLIT, clusterPopulations, releaseBlockers, STRONG_EDGE, type AutoMetrics } from "./auto-prepare.ts";
import { DECK_PRIOR_SUPPORT } from "./deck-model.ts";
import { aspectIsUsable, mappingRoundtripPx } from "./geometry.ts";
import { defaultOutputPolicy, normalizeOutputPolicy, planOutputs, type PlannedOutput } from "./output-policy.ts";
import { anchorFor, evidenceForCandidate, latestCandidate, primaryBoundary, revisionForSource } from "./plan.ts";
import { SCRIPTORIUM_VERSION } from "./release.ts";
import {
  defaultAcceptance,
  EDGE_IDS,
  type AcceptancePolicy,
  type AspectSetting,
  type BatchState,
  type Candidate,
  type Evidence,
  type FrozenPlan,
  type FrozenSource,
  type SourceRecord,
} from "./types.ts";

/** The mapping gate fails a corner round-trip at or above this. Interior stretch is not part of it. */
export const MAPPING_ROUNDTRIP_LIMIT_PX = 1.5;
/** JPEG packaging rejects an encode whose mean absolute error exceeds this. Not a card-quality score. */
export const MEAN_ABS_REJECT = 8;

const MEAN_ABS_NOTE = "meanAbs is the encoded file's distance from the already-warped raster. A smooth smear can score lower than an intact card. It is not a card-quality score, and it is not a gate on the quad.";

export type ReviewOutput = {
  sourceId: string;
  path: string;
  sha256: string;
  format: "jpeg" | "png";
  width: number;
  height: number;
  bytes: number;
  meanAbs: number | null;
  note: string | null;
  census: unknown;
  encoderSetting: number | null;
  chroma: string | null;
  role: "card-face" | "shared-back" | "collection" | "reserved-back";
  faceNumber: number | null;
};

export type ReviewOriginalRef = { sourceId: string; path: string; sha256: string };

export type ReviewSourceRecord = {
  source: SourceRecord;
  evidence: Evidence | null;
  candidate: Candidate | null;
  aspect: AspectSetting | null;
  acceptance: AcceptancePolicy | null;
  cornersLocked: boolean;
  profileId: string | null;
  profileName: string | null;
};

export type ReviewPackInput = {
  /** False writes nothing. A normal deck export stays a deck export. */
  include: boolean;
  plan: FrozenPlan;
  records: ReviewSourceRecord[];
  metrics: AutoMetrics | null;
  blockers: Array<{ sourceId: string; filename: string; reason: string }>;
  outputs: ReviewOutput[];
  originals: ReviewOriginalRef[];
  stopReport: string | null;
};

export type ReviewFile = { path: string; bytes: Uint8Array };

export function reviewPackActive(imagePackage: boolean, _includeOriginals: boolean): boolean {
  // Diagnostic mode: the review ledger is written for every image package.
  // Original image bytes are never included; they are referenced as living in a separate uploaded zip.
  return imagePackage;
}

export function reviewPhotographPath(sourceId: string): string {
  let stem = sourceId.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/g, "").slice(0, 80);
  if (!stem || !/^[A-Za-z0-9_-]/.test(stem)) stem = `p_${stem || "source"}`.slice(0, 80);
  return `review/photographs/${stem}.json`;
}

export function reviewRecordsFromBatch(batch: BatchState): ReviewSourceRecord[] {
  return batch.sources.map((source) => {
    const revision = revisionForSource(batch, source.id);
    const boundary = revision?.boundaries.length ? primaryBoundary(revision) : null;
    const candidate = boundary ? latestCandidate(batch, source.id, boundary.id) : latestCandidate(batch, source.id);
    const evidence = candidate ? evidenceForCandidate(batch, candidate) : null;
    const anchor = boundary && revision ? anchorFor(batch.anchors, source.id, boundary.id, boundary.id) : undefined;
    return {
      source,
      evidence,
      candidate,
      aspect: revision?.aspect ?? null,
      acceptance: revision?.acceptance ?? null,
      cornersLocked: !!anchor?.userAdjusted || !!boundary?.locks.anchors,
      profileId: revision?.profileId ?? null,
      profileName: revision?.profileName ?? null,
    };
  });
}

export function reviewBlockers(batch: BatchState): Array<{ sourceId: string; filename: string; reason: string }> {
  return releaseBlockers(batch).map((item) => ({ sourceId: item.sourceId, filename: item.filename, reason: item.reason }));
}

type SizeGroup = {
  group: string;
  rule: "individual" | "fit-to-median" | "shared-canvas-max" | "unplanned";
  members: string[];
  common: { width: number; height: number } | null;
  widthSetBy: string[];
  heightSetBy: string[];
  sizeSettingMembers: string[];
  fitted: Array<{ sourceId: string; width: number; height: number }>;
  note: string;
};

/** Which photograph set the shared box. This reads the same plan the export already froze. It does not resize anything. */
export function exportSizeGroups(plan: FrozenPlan): SizeGroup[] {
  const policy = plan.outputPolicy ? normalizeOutputPolicy(plan.outputPolicy) : defaultOutputPolicy();
  const masters = plan.sources.map((source) => ({
    sourceId: source.sourceId,
    width: source.nativeExtent?.width ?? source.canvas.width,
    height: source.nativeExtent?.height ?? source.canvas.height,
  }));
  if (!masters.length) return [];
  const planned = planOutputs(masters, policy);
  if (!planned.ok) {
    return [{
      group: "unplanned",
      rule: "unplanned",
      members: masters.map((item) => item.sourceId),
      common: null,
      widthSetBy: [],
      heightSetBy: [],
      sizeSettingMembers: [],
      fitted: [],
      note: `${planned.reason} ${planned.alternative}`,
    }];
  }
  const byGroup = new Map<string, PlannedOutput[]>();
  for (const item of planned.outputs) {
    const list = byGroup.get(item.group) ?? [];
    list.push(item);
    byGroup.set(item.group, list);
  }
  return [...byGroup.entries()].map(([group, items]) => {
    const fitted = items.map((item) => ({ sourceId: item.sourceId, width: item.native.width, height: item.native.height }));
    const rule = group === "each" ? "individual" as const : group === "padded" ? "shared-canvas-max" as const : "fit-to-median" as const;
    if (rule === "individual") {
      return {
        group,
        rule,
        members: fitted.map((item) => item.sourceId),
        common: items[0] ? { width: items[0].canvas.width, height: items[0].canvas.height } : null,
        widthSetBy: fitted.map((item) => item.sourceId),
        heightSetBy: fitted.map((item) => item.sourceId),
        sizeSettingMembers: fitted.map((item) => item.sourceId),
        fitted,
        note: "Individual output. This photograph kept its own fitted size. It was not reduced to another photograph.",
      };
    }
    if (rule === "shared-canvas-max") {
      const maxW = Math.max(...fitted.map((item) => item.width));
      const maxH = Math.max(...fitted.map((item) => item.height));
      const widthSetBy = fitted.filter((item) => item.width === maxW).map((item) => item.sourceId);
      const heightSetBy = fitted.filter((item) => item.height === maxH).map((item) => item.sourceId);
      return {
        group,
        rule,
        members: fitted.map((item) => item.sourceId),
        common: { width: items[0].canvas.width, height: items[0].canvas.height },
        widthSetBy,
        heightSetBy,
        sizeSettingMembers: [...new Set([...widthSetBy, ...heightSetBy])],
        fitted,
        note: "These proportions were not close enough to share a shape, so nothing was stretched and nothing was reduced to the smallest. The shared canvas is the maximum fitted width and height. Empty padding is not photographed content.",
      };
    }
    const widths = fitted.map((item) => item.width).sort((a, b) => a - b);
    const heights = fitted.map((item) => item.height).sort((a, b) => a - b);
    const mid = (values: number[]) => {
      const i = Math.floor(values.length / 2);
      return values.length % 2 ? values[i] : (values[i - 1] + values[i]) / 2;
    };
    const midW = mid(widths);
    const midH = mid(heights);
    const nearest = (value: number, target: number) => Math.abs(value - target) / Math.max(target, 1);
    const widthGap = Math.min(...fitted.map((item) => nearest(item.width, midW)));
    const heightGap = Math.min(...fitted.map((item) => nearest(item.height, midH)));
    const widthSetBy = fitted.filter((item) => nearest(item.width, midW) <= widthGap + 0.02).map((item) => item.sourceId);
    const heightSetBy = fitted.filter((item) => nearest(item.height, midH) <= heightGap + 0.02).map((item) => item.sourceId);
    return {
      group,
      rule,
      members: fitted.map((item) => item.sourceId),
      common: { width: items[0].canvas.width, height: items[0].canvas.height },
      widthSetBy,
      heightSetBy,
      sizeSettingMembers: [...new Set([...widthSetBy, ...heightSetBy])],
      fitted,
      note: "The shared box is the median fitted size. A small or failed outline is padded up to that size. It does not shrink the other cards. Nothing is enlarged past its own measured object.",
    };
  });
}

function priorApplied(aspect: AspectSetting | null): boolean {
  if (!aspect || aspect.mode === "known") return false;
  return /supported photograph/i.test(aspect.note);
}

function populationsOf(records: ReviewSourceRecord[], metrics: AutoMetrics | null) {
  const observations = records.map((record) => ({
    sourceId: record.source.id,
    ratio: record.aspect && aspectIsUsable(record.aspect) ? record.aspect.widthOverHeight : null,
    support: record.candidate?.score.components.edgeSupport ?? record.evidence?.score.components.edgeSupport ?? 0,
    aspectMode: record.aspect?.mode ?? "unset",
    priorApplied: priorApplied(record.aspect),
    aspectNote: record.aspect?.note ?? "",
  }));
  const reconstructed = observations.length
    ? clusterPopulations(observations.map(({ sourceId, ratio, support }) => ({ sourceId, ratio, support }))).map((population) => ({
        name: population.name,
        sourceIds: population.sourceIds,
        representativeId: population.representativeId,
        ratio: population.ratio,
        priorNote: "A deck prior, when it was applied, is an estimated aspect. It does not write a corner. A known aspect is left alone.",
      }))
    : [];
  return {
    split: ASPECT_SPLIT,
    priorSupport: DECK_PRIOR_SUPPORT,
    members: observations,
    reconstructed,
    recordedAtPreparation: metrics
      ? {
          count: metrics.populations,
          names: metrics.populationNames,
          representativeId: metrics.representativeId,
          representativeReason: metrics.representativeReason,
        }
      : null,
    note: "Reconstructed at export from the aspect and edge support still stored on each photograph. The names recorded during preparation are kept beside it, because a later edit can change a ratio. This is not a new clustering.",
  };
}

function roundtripOf(candidate: Candidate | null): number | null {
  if (!candidate?.corners || !candidate.homography || !candidate.inverseHomography || !candidate.referenceSize) return null;
  const value = mappingRoundtripPx(
    candidate.corners,
    candidate.homography,
    candidate.inverseHomography,
    candidate.referenceSize.width,
    candidate.referenceSize.height,
  );
  return Number.isFinite(value) ? value : null;
}

function edgesOf(evidence: Evidence | null) {
  if (!evidence) {
    return {
      present: false,
      note: "No evidence record was attached. Per-edge support, residual, and reasons were not invented.",
      support: null,
      residualPx: null,
      provenance: null,
      reasons: null,
      lines: null,
    };
  }
  return {
    present: true,
    note: "Support and residual are in the original photograph's pixels. Alternate quads below do not carry their own support; those scores were not stored.",
    support: evidence.support,
    residualPx: evidence.residualPx,
    provenance: evidence.edgeProvenance,
    reasons: evidence.edgeReasons,
    lines: evidence.lines,
  };
}

function claimPhotographPath(used: Set<string>, sourceId: string): string {
  const base = reviewPhotographPath(sourceId);
  const slash = base.lastIndexOf("/");
  const dir = base.slice(0, slash + 1);
  const file = base.slice(slash + 1);
  const dot = file.lastIndexOf(".");
  const stem = file.slice(0, dot);
  const ext = file.slice(dot);
  let path = base;
  let index = 2;
  while (used.has(path.toLowerCase())) {
    path = `${dir}${stem}-${index}${ext}`;
    index += 1;
  }
  used.add(path.toLowerCase());
  return path;
}

function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

function photographDocument(
  plan: FrozenPlan,
  frozen: FrozenSource,
  record: ReviewSourceRecord | undefined,
  output: ReviewOutput | undefined,
  original: ReviewOriginalRef | undefined,
  group: SizeGroup | undefined,
  recordPath: string,
  metrics: AutoMetrics | null,
) {
  const acceptance = record?.acceptance ?? defaultAcceptance();
  const candidate = record?.candidate ?? null;
  const evidence = record?.evidence ?? null;
  return {
    schema: "scriptorium-review-photograph/1",
    application: "The Scriptorium",
    version: SCRIPTORIUM_VERSION,
    planId: plan.id,
    sourceId: frozen.sourceId,
    record: recordPath,
    original: original
      ? {
          path: original.path,
          location: "separate-uploaded-zip",
          note: "This original is not in the diagnostic archive. It lives in the separate uploaded zip you will supply for pairing (matched by filename and sha256).",
          sha256: original.sha256,
          filename: record?.source.filename ?? null,
          byteLength: record?.source.byteLength ?? null,
          decoded: record ? { width: record.source.width, height: record.source.height } : null,
          exifOrientation: record?.source.exifOrientation ?? null,
          orientationMapping: record?.source.orientationMapping ?? null,
          importOrder: record?.source.importOrder ?? null,
        }
      : null,
    output: output
      ? {
          path: output.path,
          sha256: output.sha256,
          format: output.format,
          role: output.role,
          faceNumber: output.faceNumber,
          width: output.width,
          height: output.height,
          bytes: output.bytes,
          encoderSetting: output.encoderSetting,
          chroma: output.chroma,
          meanAbs: output.meanAbs,
          meanAbsMeaning: MEAN_ABS_NOTE,
          encodeNote: output.note,
          paddingCensus: output.census,
          nativeExtent: frozen.nativeExtent ?? null,
          canvas: frozen.canvas,
          outputPlacement: frozen.outputPlacement ?? null,
          outputScale: frozen.outputScale ?? null,
        }
      : null,
    quad: {
      space: "original photograph pixels",
      chosen: candidate?.corners ?? frozen.corners,
      chosenFrom: candidate?.corners ? "candidate" : "frozen-plan",
      alternateQuads: evidence?.alternateQuads ?? [],
      alternateQuadNote: "Up to three losing quadrilaterals. Their support and residual were not stored, so a missing score here is not a score of zero.",
    },
    geometryAudit: metrics?.autonomous?.traces.find((trace) => trace.sourceId === frozen.sourceId)?.geometryAudit ?? null,
    edges: edgesOf(evidence),
    evidence: evidence
      ? {
          id: evidence.id,
          pass: evidence.pass,
          confident: evidence.confident,
          foregroundFraction: evidence.foregroundFraction,
          sampleSeparation: evidence.sampleSeparation,
          cornerRadiusPx: evidence.cornerRadiusPx,
          contourPointCount: evidence.contour?.length ?? 0,
          contourCopied: false,
          score: evidence.score,
          warnings: evidence.warnings,
        }
      : null,
    gates: candidate?.gates ?? [],
    resolved: candidate?.resolved ?? null,
    coverage: candidate?.coverage ?? null,
    roundtripPx: roundtripOf(candidate),
    roundtripLimitPx: MAPPING_ROUNDTRIP_LIMIT_PX,
    roundtripNote: "Round-trip is the four corners only. Interior stretch is not measured here.",
    homography: {
      measurement: candidate?.homography ?? null,
      measurementInverse: candidate?.inverseHomography ?? null,
      export: frozen.homography,
      exportInverse: frozen.inverseHomography,
      referenceSize: candidate?.referenceSize ?? null,
      note: "The measurement homography maps the original photograph. The export homography includes the single output placement. Neither is a second resample.",
    },
    aspect: {
      mode: frozen.aspectProvenance ?? record?.aspect?.mode ?? "unset",
      widthOverHeight: record?.aspect?.widthOverHeight ?? null,
      note: record?.aspect?.note ?? "",
      priorApplied: priorApplied(record?.aspect ?? null),
      priorSupport: DECK_PRIOR_SUPPORT,
      profileId: record?.profileId ?? frozen.profileId ?? null,
      profileName: record?.profileName ?? null,
    },
    acceptance: {
      ...acceptance,
      strongEdgeReleaseBlock: STRONG_EDGE,
      note: "The numbers used for this photograph. They were not changed by the review export.",
    },
    recovery: {
      candidatePass: candidate?.pass ?? null,
      userAdjusted: candidate?.userAdjusted ?? null,
      cornersLocked: record?.cornersLocked ?? null,
      carriedThisPhotograph: null,
      researchedThisPhotograph: null,
      relationRepairChangedQuad: null,
      note: "Carried, researched, and relation repair are collection counts on review/collection.json. This build does not record which photograph each one touched, so those fields are null rather than guessed.",
    },
    exportGroup: group
      ? {
          group: group.group,
          rule: group.rule,
          members: group.members,
          common: group.common,
          widthSetBy: group.widthSetBy,
          heightSetBy: group.heightSetBy,
          sizeSettingMembers: group.sizeSettingMembers,
          note: group.note,
        }
      : null,
    uncertain: frozen.uncertain,
    warnings: frozen.warnings,
    decision: plan.decision,
    waivedGates: plan.waivedGates,
    collectionCounts: metrics
      ? { carried: metrics.carried, researched: metrics.researched, passesCompleted: metrics.passesCompleted }
      : null,
  };
}

/** Originals plus the three review documents. Empty when the option is off. Does not resample or score the card. */
export function buildReviewPack(input: ReviewPackInput): ReviewFile[] {
  if (!input.include) return [];
  const groups = exportSizeGroups(input.plan);
  const groupOf = new Map<string, SizeGroup>();
  for (const group of groups) for (const id of group.members) groupOf.set(id, group);
  const recordOf = new Map(input.records.map((record) => [record.source.id, record]));
  const outputOf = new Map(input.outputs.map((output) => [output.sourceId, output]));
  const originalOf = new Map(input.originals.map((original) => [original.sourceId, original]));
  const used = new Set<string>(["review/index.json", "review/collection.json"]);
  const photographs = input.plan.sources.map((frozen) => {
    const path = claimPhotographPath(used, frozen.sourceId);
    const body = photographDocument(
      input.plan,
      frozen,
      recordOf.get(frozen.sourceId),
      outputOf.get(frozen.sourceId),
      originalOf.get(frozen.sourceId),
      groupOf.get(frozen.sourceId),
      path,
      input.metrics,
    );
    return { path, body };
  });
  const index = {
    schema: "scriptorium-review-index/1",
    application: "The Scriptorium",
    version: SCRIPTORIUM_VERSION,
    planId: input.plan.id,
    note: "Open this file first. One row joins a photograph to its original (in the separate uploaded zip you will supply), its single exported raster in this archive, and its review record. Original image bytes are not in this zip. Coordinates in the records are in the original photograph's pixels. The deck files in this zip were not replaced.",
    meanAbsMeaning: MEAN_ABS_NOTE,
    photographs: photographs.map((item) => ({
      sourceId: item.body.sourceId,
      faceNumber: item.body.output?.faceNumber ?? null,
      role: item.body.output?.role ?? null,
      original: item.body.original,
      output: item.body.output,
      record: item.path,
    })),
  };
  const published = defaultAcceptance();
  const collection = {
    schema: "scriptorium-review/1",
    application: "The Scriptorium",
    version: SCRIPTORIUM_VERSION,
    planId: input.plan.id,
    planCreatedAt: input.plan.createdAt,
    startedAt: input.metrics?.startedAt ?? null,
    finishedAt: input.metrics?.finishedAt ?? null,
    durationMs: input.metrics?.durationMs ?? null,
    decision: input.plan.decision,
    decisionNote: "strict means every included photograph passed its gates. best-effort records review holds in waivedGates and still freezes. A hold is not written into a frozen plan. Keeping every photograph is a separate explicit path and is not recorded by this decision alone.",
    waivedGates: input.plan.waivedGates,
    releaseBlockers: input.blockers,
    acceptance: {
      ...published,
      strongEdgeReleaseBlock: STRONG_EDGE,
      aspectSplit: ASPECT_SPLIT,
      deckPriorSupport: DECK_PRIOR_SUPPORT,
      mappingRoundtripLimitPx: MAPPING_ROUNDTRIP_LIMIT_PX,
      meanAbsReject: MEAN_ABS_REJECT,
      note: "Recorded, not changed. meanAbsReject is an encoder check against the already-warped raster.",
    },
    meanAbsMeaning: MEAN_ABS_NOTE,
    populations: populationsOf(input.records, input.metrics),
    exportGroups: groups,
    metrics: input.metrics
      ? {
          passesCompleted: input.metrics.passesCompleted,
          discoverMs: input.metrics.discoverMs,
          recoverMs: input.metrics.recoverMs,
          carried: input.metrics.carried,
          researched: input.metrics.researched,
          initialStrict: input.metrics.initialStrict,
          initialDetected: input.metrics.initialDetected,
          recovered: input.metrics.recovered,
          visionUsed: input.metrics.visionUsed,
          estimated: input.metrics.estimated,
          omitted: input.metrics.omitted,
        }
      : null,
    stopReport: input.stopReport,
    edges: EDGE_IDS,
    limitsNote: "This ledger does not add a quality score, does not fill a hole, and does not decide a card is good.",
    originalsExcluded: true,
    uploadedZipReference: "The original photographs are not in this diagnostic archive. Pair this archive with the separate uploaded zip that contains the originals (matched by filename and sha256).",
    sizeConstraint: "Originals are excluded so the diagnostic archive stays under 100 MB (outputs + review ledger).",
  };
  return [
    { path: "review/index.json", bytes: jsonBytes(index) },
    { path: "review/collection.json", bytes: jsonBytes(collection) },
    ...photographs.map((item) => ({ path: item.path, bytes: jsonBytes(item.body) })),
  ];
}
