import { downscaleRaster } from "./detect.ts";
import { canonicalizeQuad, polygonArea, quadIssues } from "./geometry.ts";
import { SCRIPTORIUM_VERSION } from "./release.ts";
import {
  anchorFor,
  buildCandidate,
  latestCandidate,
  primaryBoundary,
  revisionForSource,
  sealMeasurements,
  type RasterPool,
} from "./plan.ts";
import type { BatchState, FrozenPlan, Quad, Raster } from "./types.ts";
import { compareQuads, diagnoseSilhouette, toSourceQuad } from "./reference/silhouette-candidate.mjs";
import { finalizeDiagnosticLedger } from "./reference/diagnostic-ledger.mjs";

export const SILHOUETTE_MARK = "Independent silhouette diagnostic. Local contrast cues only. Not a confirmed boundary.";
const ANALYSIS_LONG_EDGE = 960;

export type ObservedInteractions = {
  interactiveRequests: number;
  manualCornersApplied: number;
  userRoleHintsApplied: number;
};

export type AutonomousTrace = {
  sourceId: string;
  filename: string;
  sha256: string;
  status: string;
  adopted: boolean;
  reason: string;
  findings: string[];
  decision: string | null;
  comparison: { iou: number; maxCornerDeltaPx: number } | null;
  sourceQuad: Quad | null;
  analysisSize: [number, number] | null;
  attempts: unknown[];
};

export type AutonomousRun = {
  schema: "scriptorium-autonomous-run/1";
  adopted: number;
  traces: AutonomousTrace[];
  observedInteractions: ObservedInteractions;
};

type SilhouetteSelected = {
  quad: number[][];
  cue?: string;
  advisoryPass?: boolean;
  analysisSize: [number, number];
  areaFraction?: number;
};

type SilhouetteResult = {
  status: string;
  selected: SilhouetteSelected | null;
  attempts: unknown[];
  findings?: string[];
  decision?: string;
};

function asQuad(points: Array<{ x: number; y: number }> | null): Quad | null {
  if (!points || points.length !== 4) return null;
  return canonicalizeQuad(points, 0);
}

async function takeRaster(
  rasters: Map<string, Raster> | RasterPool,
  id: string,
  signal?: AbortSignal,
): Promise<{ raster: Raster | null; done: () => void }> {
  signal?.throwIfAborted();
  if (rasters instanceof Map) return { raster: rasters.get(id) ?? null, done: () => {} };
  rasters.signal?.throwIfAborted();
  const raster = await rasters.acquire(id);
  return { raster, done: () => rasters.release?.(id) };
}

function frameFraction(quad: Quad, width: number, height: number): number {
  return polygonArea(quad) / Math.max(1, width * height);
}

/** Counted from this run. The autonomous path has no prompt, role picker, or corner editor. */
export function measureInteractions(batch: BatchState): ObservedInteractions {
  const manualCornersApplied = Object.values(batch.anchors).filter((anchor) => anchor.userAdjusted).length;
  return { interactiveRequests: 0, manualCornersApplied, userRoleHintsApplied: 0 };
}

export function silhouetteLocked(batch: BatchState, sourceId: string): boolean {
  return !!latestCandidate(batch, sourceId)?.warnings.some((warning) => warning.includes("Independent silhouette"));
}

/**
 * Runs the tested three-cue silhouette on a 960-long thumbnail and adopts it
 * when the existing outline is missing, degenerate, or disagrees. A strong
 * outline that agrees is left alone. Nothing here warps pixels.
 */
export async function applySilhouetteDiagnostics(
  batch: BatchState,
  rasters: Map<string, Raster> | RasterPool,
  signal?: AbortSignal,
): Promise<{ batch: BatchState; run: AutonomousRun }> {
  const candidates = batch.candidates.slice();
  const evidence = batch.evidence.slice();
  const traces: AutonomousTrace[] = [];
  let adopted = 0;
  let changed = false;
  for (const source of batch.sources) {
    if (batch.exclusions.includes(source.id)) continue;
    signal?.throwIfAborted();
    const revision = revisionForSource(batch, source.id);
    const primary = revision ? primaryBoundary(revision) : null;
    const locked = !!primary && !!anchorFor(batch.anchors, source.id, primary.id, primary.id)?.userAdjusted;
    const existing = latestCandidate(batch, source.id)?.corners ?? null;
    const borrowed = await takeRaster(rasters, source.id, signal);
    let trace: AutonomousTrace = {
      sourceId: source.id,
      filename: source.filename,
      sha256: source.sha256,
      status: "no-candidate",
      adopted: false,
      reason: borrowed.raster ? "No silhouette candidate." : "Raster was not available.",
      findings: [],
      decision: null,
      comparison: null,
      sourceQuad: null,
      analysisSize: null,
      attempts: [],
    };
    try {
      if (!borrowed.raster || !revision || !primary || locked) {
        if (locked) trace.reason = "A user-adjusted corner was left untouched. Autonomous mode did not apply it as a hint.";
      } else {
      const thumb = downscaleRaster(borrowed.raster, ANALYSIS_LONG_EDGE);
      const diagnosed = diagnoseSilhouette(thumb.data, thumb.width, thumb.height, { channels: 4 }) as SilhouetteResult;
      trace.status = diagnosed.status;
      trace.findings = diagnosed.findings ?? [];
      trace.decision = diagnosed.decision ?? null;
      trace.attempts = diagnosed.attempts ?? [];
      trace.analysisSize = diagnosed.selected?.analysisSize ?? [thumb.width, thumb.height];
      const mapped = diagnosed.selected
        ? asQuad(toSourceQuad(diagnosed.selected, source.width, source.height) as Array<{ x: number; y: number }> | null)
        : null;
      trace.sourceQuad = mapped;
      if (existing && mapped) {
        const compared = compareQuads(existing, mapped) as { iou: number; maxCornerDeltaPx: number } | null;
        trace.comparison = compared ? { iou: compared.iou, maxCornerDeltaPx: compared.maxCornerDeltaPx } : null;
      }
      const agree = (trace.comparison?.iou ?? 0) >= 0.92;
      const existingFraction = existing ? frameFraction(existing, source.width, source.height) : 0;
      const proposedFraction = mapped ? frameFraction(mapped, source.width, source.height) : 0;
      const existingBroken = !existing || existingFraction < proposedFraction * 0.55 || existingFraction > proposedFraction * 1.65 || quadIssues(existing).length > 0;
      const adopt = !!mapped && quadIssues(mapped).length === 0 && (existingBroken || !agree);
      if (!mapped) {
        trace.reason = "No silhouette candidate. Existing geometry, if any, is unchanged.";
      } else if (!adopt && agree) {
        trace.reason = "Existing outline agrees with the silhouette. It was kept.";
      } else if (!adopt) {
        trace.reason = "Silhouette was not a safe quadrilateral. Existing geometry was kept.";
      } else {
        const built = buildCandidate({
          source,
          raster: borrowed.raster,
          revision,
          corners: mapped,
          userAdjusted: false,
          userConfirmed: false,
          pass: Math.max(1, batch.passesCompleted),
          detection: null,
          boundary: primary,
        });
        built.candidate.warnings.push(SILHOUETTE_MARK);
        let index = -1;
        for (let cursor = candidates.length - 1; cursor >= 0; cursor--) {
          const candidate = candidates[cursor];
          if (candidate.sourceId === source.id && candidate.boundaryId === primary.id && candidate.profileRevisionId === revision.id) {
            index = cursor;
            break;
          }
        }
        if (index >= 0) candidates[index] = built.candidate;
        else candidates.push(built.candidate);
        evidence.push(built.evidence);
        adopted += 1;
        changed = true;
        trace.adopted = true;
        trace.reason = existingBroken
          ? "Existing outline was missing or did not cover the card. The silhouette was adopted as best effort."
          : "Existing outline disagreed with the silhouette. The silhouette was adopted as best effort.";
      }
      }
    } finally {
      borrowed.done();
    }
    traces.push(trace);
  }
  const run: AutonomousRun = { schema: "scriptorium-autonomous-run/1", adopted, traces, observedInteractions: measureInteractions(batch) };
  if (!changed) return { batch, run };
  const next = sealMeasurements({ ...batch, candidates, evidence, frozen: null, exports: [] });
  return { batch: next, run };
}

type ArchiveOutput = { sourceId: string; path: string; sha256: string; bytes: number };

function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value, null, 2));
}

/** Additive diagnostic namespace. Does not replace the existing review ledger. */
export async function autonomousArchiveFiles(input: {
  metrics: { autonomous?: AutonomousRun | null; operationId?: string; startedAt?: string | null; finishedAt?: string | null; phase?: string } | null;
  batch: BatchState | null;
  plan: FrozenPlan;
  outputs: ArchiveOutput[];
}): Promise<Array<{ path: string; bytes: Uint8Array }>> {
  const run = input.metrics?.autonomous;
  if (!run) return [];
  const bySource = new Map(input.batch?.sources.map((source) => [source.id, source]) ?? []);
  const outputBySource = new Map(input.outputs.map((item) => [item.sourceId, item]));
  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  const records = run.traces.map((trace) => {
    const output = outputBySource.get(trace.sourceId);
    const advisory = trace.status === "advisory-candidate" && !trace.findings.includes("independent-cues-disagree");
    const outcome = output ? (advisory ? "advisory-rendered" : "best-effort-rendered") : "no-safe-transform";
    const artifacts = output
      ? [{ kind: "primary-raster", path: output.path, sha256: output.sha256, bytes: output.bytes }]
      : [];
    const photo = {
      schema: "scriptorium-autonomous-photograph/1",
      sourceId: trace.sourceId,
      sourceSha256: trace.sha256,
      outcome,
      findings: trace.findings.map((code) => ({ code })),
      decision: trace.decision,
      adopted: trace.adopted,
      reason: trace.reason,
      comparison: trace.comparison,
      sourceQuad: trace.sourceQuad,
      analysisSize: trace.analysisSize,
      stages: trace.attempts,
      artifacts,
    };
    const bytes = jsonBytes(photo);
    files.push({ path: `review/autonomous/photographs/${trace.sourceId}.json`, bytes });
    return photo;
  });
  const sources = (input.batch?.sources ?? []).filter((source) => !input.batch?.exclusions.includes(source.id)).map((source) => ({
    sourceId: source.id,
    filename: source.filename,
    sha256: source.sha256,
    byteLength: source.byteLength,
    importOrder: source.importOrder,
  }));
  for (const source of input.plan.sources) {
    if (sources.some((item) => item.sourceId === source.sourceId)) continue;
    const known = bySource.get(source.sourceId);
    sources.push({
      sourceId: source.sourceId,
      filename: known?.filename ?? source.sourceId,
      sha256: source.sha256,
      byteLength: known?.byteLength ?? 0,
      importOrder: known?.importOrder ?? sources.length + 1,
    });
  }
  const ledger = finalizeDiagnosticLedger(sources, records, {
    runId: input.metrics?.operationId ?? null,
    appVersion: SCRIPTORIUM_VERSION,
    startedAt: input.metrics?.startedAt ?? null,
    finishedAt: input.metrics?.finishedAt ?? null,
    runTermination: input.metrics?.phase === "cancelled" ? "interrupted" : "normal",
    observedInteractions: run.observedInteractions,
  } as never);
  const manifest = {
    schema: "scriptorium-autonomous-manifest/1",
    appVersion: SCRIPTORIUM_VERSION,
    runId: input.metrics?.operationId ?? null,
    mode: "autonomous-diagnostic",
    photographCount: sources.length,
    adopted: run.adopted,
    observedInteractions: run.observedInteractions,
    note: "One upload starts the run. No processing decision is requested. This manifest accounts for the run. It does not certify card quality.",
  };
  files.push({ path: "review/autonomous/collection-ledger.json", bytes: jsonBytes(ledger) });
  files.push({ path: "review/autonomous/manifest.json", bytes: jsonBytes(manifest) });
  files.push({
    path: "review/autonomous/metrics.json",
    bytes: jsonBytes({
      schema: "scriptorium-autonomous-metrics/1",
      adopted: run.adopted,
      traces: run.traces.length,
      attemptCues: run.traces.map((trace) => ({ sourceId: trace.sourceId, status: trace.status, attempts: Array.isArray(trace.attempts) ? trace.attempts.length : 0, adopted: trace.adopted })),
      observedInteractions: run.observedInteractions,
    }),
  });
  return files;
}
