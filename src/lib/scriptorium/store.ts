import { checkedAcceptance } from "./rc2-review.ts";
import { create } from "zustand";
import { thumbnailJpeg, decodeOriginal } from "./decode.ts";
import { filesForImport, isZipUpload } from "./import-sources.ts";
import { acceptDeckAbout } from "./deck-about.ts";
import { attachExports } from "./execute.ts";
import { stageBatchExport, type BatchExportResult } from "./batch-export.ts";
import { clearPrivateArchives } from "./archive-stage.ts";
import { applyOrientation, exifForViewTurns, ORIENTATION_PIPELINE, restoredGeometryIsStale, sha256Hex, sourceId } from "./io.ts";
import { viewToCanonical } from "./geometry.ts";
import { defaultQuad, judgeSnap } from "./detect.ts";
import { clearBitmapCache } from "./caches.ts";
import { applyUnlocked, autoCalibrateNeighborhood, autoCalibrateReference } from "./calibrate.ts";
import { parseBoundaryCount } from "./boundaries.ts";
import {
  activeRevision,
  analyzeBatch,
  anchorFor,
  anchorKey,
  blankBoundary,
  batchDetectionFingerprint,
  batchGeometryFingerprint,
  boundaryById,
  createRevision,
  detectionFingerprint,
  emptyBatch,
  geometryFingerprint,
  knownAspect,
  latestCandidate,
  lineageParent,
  normalizeBatch,
  normalizeRevision,
  primaryBoundary,
  revisionForSource,
  remeasureSource,
  applyRemeasure,
  suggestAspect,
  tryFreeze,
  exceptionGroups,
} from "./plan.ts";
import {
  automaticReleaseDecision,
  emptyAuto,
  incompatibleAutomatic,
  prepareAutomatically,
  finishMeasuredCollection,
  finishKeepingEveryPhotograph,
  releaseBlockers,
  sourcesToReanalyze,
  restoreAutoPhase,
  shouldApplyAutomaticResult,
  type AutoMetrics,
  type OperatingMode,
} from "./auto-prepare.ts";
import { resampleMaster, telemetry } from "./resample.ts";
import { deleteWorkspaceStorage, deliveredOriginalKeys, sessionDelete, sessionGet, sessionKeys, sessionSet } from "./session.ts";
import {
  diagnosticOutputPolicy,
  forgeOutputPolicy,
  interpretSavePicker,
  isIdentityOutput,
  normalizeOutputPolicy,
  pixelPolicyKey,
  retrySavePlan,
  safeArchiveName,
  savePickerSupported,
  writeVerifiedBlob,
  type OutputPolicy,
} from "./output-policy.ts";
import { stridePreview, type StridePreview } from "./reliquary.ts";
import type { Anchor, BatchState, BoundaryDef, BoundaryLocks, CalibrationRevision, CountMode, LayerDef, Quad, Raster } from "./types.ts";
import { PROMPT_VERSION, VISION_MODEL } from "./types.ts";
import { proposeBoundary, visionAvailability } from "./vision.ts";
import { visionRequestPlan } from "./vision-plan.ts";
import { DECODED_BUDGET_BYTES, evictRasters, rasterBytes } from "./cache.ts";
import { parseVisionProposal } from "./vision-validate.ts";

export type Stage = "import" | "calibrate" | "analyze" | "review" | "finalize" | "export";

type Original = { raster: Raster | null; filename: string };

const originals = new Map<string, Original>();
const decodedOrder: string[] = [];
let activePhotoId: string | null = null;
const visionCache = new Map<string, string>();
let previewRaster: Raster | null = null;
let workspaceGeneration = 1;
const decoding = new Map<string, Promise<Raster | null>>();
let exportAbort: AbortController | null = null;
let exportTask: Promise<void> | null = null;
let resetting = false;
let analysisAbort = new AbortController();
let analysisRunning = false;
let autoSerial = 0;
let autoRunning = false;
let lastAutoPersist = { t: 0, stage: "" };
let saveHandle: { name?: string; createWritable: () => Promise<WritableStream & { write?: (data: Blob) => Promise<void>; close?: () => Promise<void> }> } | null = null;
let retainedArchive: { blob: Blob; filename: string; dispose: () => Promise<void> } | null = null;
let encodingReport: Uint8Array | null = null;
let carriedDeckAbout: string | null = null;
const offeredArchives = new Map<string, () => Promise<void>>();
async function readOriginalBytes(id: string): Promise<ArrayBuffer> {
  const bytes = await sessionGet<ArrayBuffer>(`bytes:${id}`);
  if (!bytes) throw new Error(`Original ${id} is missing from browser storage. Reimport the source.`);
  return bytes;
}

function boundaryProgress(label: string, set: (partial: { busy: string }) => void, gen: number) {
  return async (done: number, total: number) => {
    if (gen !== workspaceGeneration) return;
    set({ busy: `${label} ${done} of ${total}` });
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
}

export function workspaceGenerationNow(): number {
  return workspaceGeneration;
}

const previews = new Map<string, StridePreview>();
const previewWait: string[] = [];
let previewRunning = false;

export function getSourcePreview(id: string): StridePreview | null {
  return previews.get(id) ?? null;
}

function storePreview(id: string, raster: Raster) {
  const preview = stridePreview(raster, 72);
  if (preview) previews.set(id, preview);
}

function bumpPreview() {
  useScriptorium.setState((state) => ({ previewEpoch: state.previewEpoch + 1 }));
}

export function requestSourcePreview(id: string) {
  if (!id || previews.has(id) || previewWait.includes(id)) return;
  const existing = originals.get(id)?.raster;
  if (existing) {
    storePreview(id, existing);
    bumpPreview();
    return;
  }
  previewWait.push(id);
  void drainPreviews();
}

async function drainPreviews() {
  if (previewRunning) return;
  previewRunning = true;
  try {
    while (previewWait.length) {
      const id = previewWait.shift();
      if (!id || previews.has(id)) continue;
      try {
        const raster = await ensureDecoded(id);
        if (raster) storePreview(id, raster);
      } catch {
        /* A missing original stays unlabeled. Export does not depend on the thumbnail. */
      }
      bumpPreview();
    }
  } finally {
    previewRunning = false;
    if (previewWait.length) void drainPreviews();
  }
}

export function getOriginal(id: string): Original | undefined {
  return originals.get(id);
}

export function decodedRasterBytes(): number {
  let total = 0;
  for (const item of originals.values()) total += rasterBytes(item.raster);
  return total;
}

function touchDecoded(id: string) {
  const index = decodedOrder.indexOf(id);
  if (index >= 0) decodedOrder.splice(index, 1);
  decodedOrder.push(id);
}

function evictDecoded(keep: Set<string>) {
  const order = evictRasters(decodedOrder, originals, DECODED_BUDGET_BYTES, keep);
  decodedOrder.length = 0;
  decodedOrder.push(...order);
}

async function ensureDecoded(id: string): Promise<Raster | null> {
  const item = originals.get(id);
  if (!item) return null;
  const gen = workspaceGeneration;
  if (!item.raster) {
    const existing = decoding.get(id);
    if (existing) return existing;
    const task = (async () => {
      const bytes = await readOriginalBytes(id);
      const decoded = await decodeOriginal(bytes);
      if (gen !== workspaceGeneration || originals.get(id) !== item) return null;
      const source = useScriptorium.getState().batch.sources.find((entry) => entry.id === id);
      if (source && await sha256Hex(bytes) !== source.sha256) throw new Error(`Stored original checksum changed: ${source.filename}`);
      if (source && restoredGeometryIsStale(source, decoded.raster)) {
        const state = useScriptorium.getState();
        const anchors = { ...state.batch.anchors };
        delete anchors[id];
        for (const key of Object.keys(anchors)) if (key.startsWith(`${id}::`)) delete anchors[key];
        useScriptorium.setState({
          batch: normalizeBatch({
            ...state.batch,
            anchors,
            sources: state.batch.sources.map((entry) => entry.id === id ? { ...entry, width: decoded.raster.width, height: decoded.raster.height, exifOrientation: decoded.exifOrientation, orientationMapping: decoded.orientationMapping, viewTurns: 0, orientationPipeline: ORIENTATION_PIPELINE } : entry),
            evidence: state.batch.evidence.filter((entry) => entry.sourceId !== id),
            candidates: state.batch.candidates.filter((entry) => entry.sourceId !== id),
            frozen: null,
            exports: [],
            detectionFingerprint: null,
          }),
          note: "Saved corners were cleared because the orientation frame changed. Detect the boundary again. Original bytes were not modified.",
        });
      }
      item.raster = decoded.raster;
      storePreview(id, decoded.raster);
      touchDecoded(id);
      evictDecoded(new Set([id, ...(activePhotoId ? [activePhotoId] : [])]));
      if (activePhotoId === id) useScriptorium.setState(state => ({ decodedEpoch: state.decodedEpoch + 1 }));
      return item.raster;
    })();
    decoding.set(id, task);
    try { return await task; } finally { if (decoding.get(id) === task) decoding.delete(id); }
  }
  touchDecoded(id);
  evictDecoded(new Set([id, ...(activePhotoId ? [activePhotoId] : [])]));
  return item.raster;
}

function analysisPool() {
  if (!analysisRunning && analysisAbort.signal.aborted) analysisAbort = new AbortController();
  return {
    signal: analysisAbort.signal,
    acquire(id: string) {
      this.signal.throwIfAborted();
      return ensureDecoded(id);
    },
    release(id: string) {
      if (id === activePhotoId) return;
      const item = originals.get(id);
      if (!item) return;
      item.raster = null;
      const index = decodedOrder.indexOf(id);
      if (index >= 0) decodedOrder.splice(index, 1);
    },
  };
}

export function getPreviewRaster(): Raster | null {
  return previewRaster;
}

type Persisted = {
  batch: BatchState;
  draft: CalibrationRevision | null;
  activeId: string | null;
  stage: Stage;
  mode?: OperatingMode;
  auto?: AutoMetrics;
  outputPolicy?: OutputPolicy;
};

type WorkState = {
  batch: BatchState;
  draft: CalibrationRevision | null;
  stage: Stage;
  activeId: string | null;
  opacity: number;
  tool: "corners" | "pan" | "inside" | "outside";
  selectedCorner: number;
  busy: string | null;
  error: string | null;
  note: string | null;
  visionConfigured: boolean | null;
  visionConsent: boolean;
  activeBoundaryId: string | null;
  resetPrompt: boolean;
  liveQuad: Quad | null;
  restored: boolean;
  decodedEpoch: number;
  previewEpoch: number;
  mode: OperatingMode;
  auto: AutoMetrics;
  outputPolicy: OutputPolicy;
  destinationName: string | null;
  chooseMode: (mode: OperatingMode) => void;
  openAdvanced: (sourceId?: string) => void;
  returnToAutomatic: () => Promise<void>;
  continueAutomatic: () => Promise<void>;
  finishStrong: () => Promise<void>;
  finishAsideWeak: () => Promise<void>;
  finishKeepingAll: () => Promise<void>;
  retryUnresolved: () => Promise<void>;
  cancelAutomatic: () => void;
  confirmOmit: (sourceIds: string[]) => Promise<void>;
  setOutputPolicy: (patch: Partial<OutputPolicy>) => void;
  chooseDestination: () => Promise<void>;
  saveVerifiedAgain: () => Promise<void>;
  exportAutomatic: () => Promise<void>;
  cancelExecution: () => void;
  cancelAnalysis: () => void;
  releaseArchive: () => Promise<void>;
  hasStagedArchive: boolean;
  hasEncodingReport: boolean;
  saveEncodingReport: () => void;
  boot: () => Promise<void>;
  setStage: (stage: Stage) => void;
  setOpacity: (opacity: number) => void;
  setTool: (tool: WorkState["tool"]) => void;
  selectSource: (id: string) => void;
  importFiles: (files: File[]) => Promise<void>;
  patchBoundary: (partial: Partial<BoundaryDef>) => void;
  setAcceptance: (patch: Partial<import("./types.ts").AcceptancePolicy>) => void;
  setKnownRatio: (width: number, height: number) => void;
  acceptEstimate: () => void;
  setLongEdge: (px: number) => void;
  rotateLabels: () => void;
  rotateView: (direction: "cw" | "ccw" | "reset") => void;
  redetect: (force?: boolean) => Promise<void>;
  placeQuad: () => void;
  confirmCorners: () => void;
  moveCorner: (index: number, point: { x: number; y: number }, commit: boolean) => void;
  snapToEdges: () => void;
  addSample: (which: "inside" | "outside", point: { x: number; y: number }) => void;
  removeSample: (which: "inside" | "outside", id: string) => void;
  setPasses: (passes: number, earlyStop: boolean) => void;
  runAnalysis: () => Promise<void>;
  exclude: (id: string, excluded: boolean) => void;
  askVision: () => Promise<void>;
  freeze: (decision: "strict" | "best-effort", allowOmissions?:boolean) => void;
  setOutputGeometry: (role:"perspectiveBoundaryId"|"canvasBoundaryId",id:string) => void;
  setAngularTolerance: (value:number)=>void;
  setComplement: () => void;
  useAsReference: () => void;
  forkProfile: (name: string, sourceId?: string, groupIds?: string[]) => void;
  assignProfile: (sourceIds: string[], profileId: string) => void;
  renameProfile: (profileId: string, name: string) => void;
  openProfile: (profileId: string) => void;
  addLayer: () => void;
  patchLayer: (id: string, patch: Partial<LayerDef>) => void;
  removeLayer: (id: string) => void;
  execute: (options?: { includeOriginals?: boolean }) => Promise<void>;
  showPreview: () => void;
  clearPreview: () => void;
  setVisionConsent: (consent: boolean) => void;
  setExpectation: (mode: CountMode, count: number) => void;
  selectBoundary: (id: string) => void;
  addBoundary: () => void;
  removeBoundary: (id: string) => void;
  renameBoundary: (id: string, label: string) => void;
  setBoundaryVisible: (id: string, visible: boolean) => void;
  setCropBoundary: (id: string) => void;
  toggleLock: (key: keyof BoundaryLocks) => void;
  autoCalibrate: (scope: "reference" | "all" | "selected" | "boundaries") => Promise<void>;
  undoCalibration: () => void;
  resetCalibration: () => void;
  requestReset: () => void;
  cancelReset: () => void;
  resetWorkspace: () => Promise<void>;
};

function cloneRev(rev: CalibrationRevision): CalibrationRevision {
  return structuredClone(rev);
}

function commit(batch: BatchState, draft: CalibrationRevision): { batch: BatchState; draft: CalibrationRevision } {
  const snapshot = cloneRev(draft);
  const lineage = lineageParent(batch, draft);
  snapshot.version = lineage.version;
  snapshot.parentId = lineage.parentId;
  snapshot.id = `cal_${snapshot.version}_${Math.random().toString(36).slice(2, 7)}`;
  snapshot.createdAt = new Date().toISOString();
  return {
    batch: { ...batch, revisions: [...batch.revisions, snapshot], activeRevisionId: snapshot.id },
    draft: cloneRev(snapshot),
  };
}

async function persist(state: Pick<WorkState, "batch" | "draft" | "activeId" | "stage" | "mode" | "auto" | "outputPolicy">) {
  const gen = workspaceGeneration;
  const serial = autoSerial;
  const payload: Persisted = {
    batch: state.batch,
    draft: state.draft,
    activeId: state.activeId,
    stage: state.stage,
    mode: state.mode,
    auto: state.auto,
    outputPolicy: state.outputPolicy,
  };
  try {
    if (gen !== workspaceGeneration || serial !== autoSerial) return;
    await sessionSet("output-policy", state.outputPolicy);
    await sessionSet("ledger", payload);
  } catch {
    /* session storage is optional; the in-memory ledger still works */
  }
}

async function rememberBytes(gen: number, id: string, bytes: ArrayBuffer) {
  if (gen !== workspaceGeneration) return;
  await sessionSet(`bytes:${id}`, bytes);
  // Reset serializes workspace deletion after already submitted writes.
}

async function previousCollectionPresent(): Promise<boolean> {
  if (useScriptorium.getState().batch.sources.length) return true;
  if (originals.size || retainedArchive || offeredArchives.size) return true;
  const keys = await sessionKeys();
  return keys.some((key) => key === "ledger" || key.startsWith("bytes:"));
}

async function waitForAutomaticIdle(): Promise<void> {
  const start = Date.now();
  while ((autoRunning || analysisRunning || exportTask) && Date.now() - start < 8000) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (autoRunning || analysisRunning || exportTask) throw new Error("the previous collection was still running");
}

/** Drop a finished collection before a new zip is imported. Does not delete files on the device. */
async function discardPreviousCollection(): Promise<void> {
  workspaceGeneration += 1;
  autoSerial += 1;
  analysisAbort.abort(new DOMException("Replaced by a new upload", "AbortError"));
  exportAbort?.abort(new DOMException("Replaced by a new upload", "AbortError"));
  await waitForAutomaticIdle();
  if (exportTask) await exportTask.catch(() => {});
  for (const cleanup of [...offeredArchives.values()]) await cleanup().catch(() => {});
  if (retainedArchive) {
    await retainedArchive.dispose().catch(() => {});
    retainedArchive = null;
  }
  encodingReport = null;
  carriedDeckAbout = null;
  void sessionDelete("deck-about");
  saveHandle = null;
  decoding.clear();
  decodedOrder.length = 0;
  activePhotoId = null;
  originals.clear();
  previews.clear();
  previewWait.length = 0;
  visionCache.clear();
  previewRaster = null;
  clearBitmapCache();
  await deleteWorkspaceStorage();
  await clearPrivateArchives();
  useScriptorium.setState({
    batch: emptyBatch(),
    draft: null,
    stage: "import",
    activeId: null,
    activeBoundaryId: null,
    liveQuad: null,
    auto: emptyAuto(),
    hasStagedArchive: false,
    hasEncodingReport: false,
    busy: "Reading the zip",
    error: null,
    resetPrompt: false,
    note: null,
  });
}

/** The archive blob is already delivered. Original bytes and the reload ledger are no longer needed. */
async function releaseDeliveredOriginals(ids: string[]): Promise<void> {
  const drop = new Set(ids);
  for (const id of ids) {
    const item = originals.get(id);
    if (item) item.raster = null;
  }
  for (let i = decodedOrder.length - 1; i >= 0; i--) if (drop.has(decodedOrder[i])) decodedOrder.splice(i, 1);
  for (const key of deliveredOriginalKeys(ids)) await sessionDelete(key);
}

async function localizeExtent(
  source: { id: string; sha256: string; viewTurns?: 0 | 1 | 2 | 3 },
  original: Original,
  expectationKey: string,
): Promise<{ quad: Quad | null; detail: string | null; attempt: boolean; success: boolean; error: boolean; cacheHit: boolean }> {
  const turns = source.viewTurns ?? 0;
  if (!original.raster) {
    return { quad: null, detail: "That photograph is not decoded.", attempt: false, success: false, error: false, cacheHit: false };
  }
  const sourceRaster = original.raster;
  const raster = turns ? applyOrientation(sourceRaster, exifForViewTurns(turns)).raster : sourceRaster;
  const cacheKey = `${source.sha256}|${PROMPT_VERSION}|${VISION_MODEL}|turns:${turns}|${expectationKey}`;
  const cached = visionCache.get(cacheKey);
  try {
    let text = cached ?? null;
    let attempt = false;
    let success = false;
    const cacheHit = !!cached;
    if (!text) {
      attempt = true;
      const imageBase64 = await thumbnailJpeg(raster);
      const result = await proposeBoundary({ data: { imageBase64, width: raster.width, height: raster.height } });
      if (!result.ok) {
        return { quad: null, detail: result.error, attempt, success: false, error: true, cacheHit: false };
      }
      text = result.text;
      success = true;
      visionCache.set(cacheKey, text);
    }
    const parsed = parseVisionProposal(text, raster.width, raster.height);
    if (!parsed.ok) return { quad: null, detail: parsed.reason, attempt, success, error: false, cacheHit };
    const quad = turns
      ? (parsed.corners.map((point) => viewToCanonical(point, sourceRaster.width, sourceRaster.height, turns)) as Quad)
      : parsed.corners;
    return { quad, detail: null, attempt, success: success || cacheHit, error: false, cacheHit };
  } catch (err) {
    return { quad: null, detail: err instanceof Error ? err.message : "The vision request failed.", attempt: !cached, success: false, error: true, cacheHit: !!cached };
  }
}

function countVision(batch: BatchState, located: { attempt: boolean; success: boolean; error: boolean; cacheHit: boolean }): BatchState {
  return {
    ...batch,
    instrumentation: {
      ...batch.instrumentation,
      aiAttempts: batch.instrumentation.aiAttempts + (located.attempt ? 1 : 0),
      aiSuccesses: batch.instrumentation.aiSuccesses + (located.success && located.attempt ? 1 : 0),
      aiErrors: batch.instrumentation.aiErrors + (located.error ? 1 : 0),
      aiCacheHits: batch.instrumentation.aiCacheHits + (located.cacheHit ? 1 : 0),
      aiCalls: batch.instrumentation.aiCalls + (located.attempt && located.success ? 1 : 0),
    },
  };
}

export const useScriptorium = create<WorkState>((set, get) => ({
  batch: emptyBatch(),
  draft: null,
  stage: "import",
  activeId: null,
  opacity: 0.9,
  tool: "corners",
  selectedCorner: 0,
  busy: null,
  error: null,
  note: null,
  visionConfigured: null,
  visionConsent: false,
  activeBoundaryId: null,
  resetPrompt: false,
  liveQuad: null,
  restored: false,
  decodedEpoch: 0,
  previewEpoch: 0,
  mode: "automatic",
  auto: emptyAuto(),
  outputPolicy: diagnosticOutputPolicy(),
  destinationName: null,
  cancelExecution: () => exportAbort?.abort(new DOMException("Export cancelled", "AbortError")),
  cancelAnalysis: () => analysisAbort.abort(new DOMException("Analysis cancelled", "AbortError")),
  hasStagedArchive: false,
  hasEncodingReport: false,
  saveEncodingReport: () => {
    if (!encodingReport) return;
    const blob = new Blob([new Uint8Array(encodingReport)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "scriptorium-encoding-report.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  },
  releaseArchive: async () => { try { for (const cleanup of [...offeredArchives.values()]) await cleanup(); if (retainedArchive) { await retainedArchive.dispose().catch(() => {}); retainedArchive = null; } set({ hasStagedArchive: false }); } catch (err) { set({ error: err instanceof Error ? err.message : "Could not remove staged archive." }); } },
  boot: async () => {
    const gen = workspaceGeneration;
    const visionPromise = visionAvailability()
      .then((availability) => availability)
      .catch(() => null);
    try {
      const saved = await sessionGet<Persisted>("ledger");
      const outputPolicy = saved?.batch?.sources?.length
        ? forgeOutputPolicy({ sources: saved.batch.sources, stem: saved.batch.archiveStem ?? null })
        : diagnosticOutputPolicy();
      if (gen !== workspaceGeneration) return;
      if (!saved?.batch) {
        set({ restored: true, mode: "automatic", auto: emptyAuto(), outputPolicy });
      } else {
      const present = saved.batch.sources.map((source) => {
        originals.set(source.id, { raster: null, filename: source.filename });
        return source;
      });
      const nextBatch = normalizeBatch({ ...saved.batch, sources: present });
      const nextDraft = saved.draft ? normalizeRevision(saved.draft) : null;
      const nextActive = present.some((source) => source.id === saved.activeId) ? saved.activeId : (present[0]?.id ?? null);
      const nextBoundary = nextDraft ? primaryBoundary(nextDraft).id : null;
      const restoredCandidate = nextActive && nextBoundary ? latestCandidate(nextBatch, nextActive, nextBoundary) : null;
      const mode = "automatic" as const;
      let auto = { ...emptyAuto("interrupted"), ...(saved.auto ?? {}) };
      auto = { ...auto, phase: restoreAutoPhase(mode, auto.phase) };
      if (auto.phase !== "ready" && auto.phase !== "completed") {
        auto.ready = false;
        auto.overall = Math.min(0.99, Number(auto.overall) || 0);
      }
      set({
        batch: nextBatch,
        draft: nextDraft,
        activeId: nextActive,
        activeBoundaryId: nextBoundary,
        liveQuad: restoredCandidate?.corners ?? null,
        stage: present.length ? saved.stage : "import",
        mode,
        auto,
        outputPolicy,
        restored: true,
        note: present.length ? "Session restored from this browser. Photographs are opened when needed. Original bytes were not modified." : null,
      });
      if (present.length) {
        const storedAbout = await sessionGet<string>("deck-about");
        const accepted = typeof storedAbout === "string" ? acceptDeckAbout(storedAbout) : { json: null, warning: null };
        if (gen === workspaceGeneration) carriedDeckAbout = accepted.json;
      }
      }
    } catch {
      set({ restored: true, error: "The saved session could not be read. You can import again." });
    }
    const availability = await visionPromise;
    if (gen !== workspaceGeneration) return;
    if (!availability) {
      set({ visionConfigured: false });
      return;
    }
    const working = availability.working === true;
    set({ visionConfigured: working });
  },
  setStage: (stage) => set({ stage }),
  chooseMode: (mode) => {
    if (get().batch.sources.length && mode === "choose") return;
    set({ mode, error: null, auto: mode === "automatic" ? { ...get().auto, phase: get().batch.sources.length ? get().auto.phase : "not-started" } : get().auto });
    void persist(get());
  },
  setOutputPolicy: (patch) => {
    const prev = get().outputPolicy;
    const next = normalizeOutputPolicy({ ...prev, ...patch });
    const pixelChanged = pixelPolicyKey(next) !== pixelPolicyKey(prev);
    let batch = get().batch;
    let error: string | null = get().error;
    let note: string | null = null;
    if (!pixelChanged) {
      const paddingChanged = prev.thresholdPadding !== next.thresholdPadding || prev.thresholdPaddingColor !== next.thresholdPaddingColor;
      const orderChanged = prev.sharedBackSourceId !== next.sharedBackSourceId || prev.cardOrder.join("\n") !== next.cardOrder.join("\n");
      const packageChanged = prev.package !== next.package;
      const reviewChanged = prev.includeOriginals !== next.includeOriginals;
      const reviewNote = !reviewChanged
        ? null
        : next.package === "studio"
          ? next.includeOriginals
            ? "The next Scriptorium archive will include the original files. Measurements were not repeated."
            : "The next Scriptorium archive will not include the original files. Measurements were not repeated."
          : next.includeOriginals
            ? "The next archive will include the original photographs and a review ledger. The deck files stay the same. Measurements were not repeated."
            : "The next archive will be the deck only. Measurements were not repeated.";
      const unchanged = patch.filename
        ? "Archive name updated. The measurements were not repeated."
        : paddingChanged
          ? "Deck padding was updated. The photograph was not resampled."
          : orderChanged
            ? "Card order or the shared back changed. Measurements were not repeated."
            : packageChanged
              ? "The archive package changed. Measurements were not repeated."
              : reviewNote;
      set({ outputPolicy: next, note: unchanged });
      void persist(get());
      return;
    }
    batch = { ...batch, frozen: null, exports: [] };
    note = "Output size was recalculated from the existing measurements. Boundary discovery was not repeated.";
    if (batch.candidates.length && batch.detectionFingerprint && !detectionStale(batch, get().draft) && !geometryStale(batch, get().draft)) {
      const decision = automaticReleaseDecision(batch);
      if (decision === "hold") {
        error = "Measurements were kept. The output plan could not be rebuilt without waiving a weak edge. Nothing was reduced silently.";
        note = "Limits were not lowered.";
      } else {
        const frozen = tryFreeze(batch, decision, { outputPolicy: next });
        if (frozen.ok) batch = frozen.batch;
        else {
          error = frozen.reason;
          note = "Measurements were kept. The output plan could not be rebuilt, and nothing was reduced silently.";
        }
      }
    }
    set({ outputPolicy: next, batch, error, note });
    void persist(get());
  },
  chooseDestination: async () => {
    const host = typeof window === "undefined" ? null : (window as Window & { showSaveFilePicker?: (options: { suggestedName?: string; types?: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<{ name?: string; createWritable: () => Promise<WritableStream> }> });
    if (!savePickerSupported(host)) {
      saveHandle = null;
      set({ destinationName: null, note: "This browser cannot open a save location. Create export uses the normal download. The browser chooses the folder, and this app cannot see it." });
      return;
    }
    const picked = await interpretSavePicker(() => host!.showSaveFilePicker!({
      suggestedName: safeArchiveName(get().outputPolicy.filename),
      types: [{ description: "Zip archive", accept: { "application/zip": [".zip"] } }],
    }));
    if (!picked.ok) {
      set({ note: picked.detail, error: null });
      return;
    }
    saveHandle = picked.value;
    set({ destinationName: picked.value.name ?? safeArchiveName(get().outputPolicy.filename), note: "Save location selected. The archive is written only after it has been verified. Export has not started.", error: null });
  },
  saveVerifiedAgain: async () => {
    if (retrySavePlan(!!retainedArchive) !== "reuse-staged" || !retainedArchive) {
      set({ error: "No verified archive is staged. Create export first. Extraction was not repeated." });
      return;
    }
    const filename = safeArchiveName(get().outputPolicy.filename || retainedArchive.filename);
    if (saveHandle) {
      const written = await writeVerifiedBlob(retainedArchive.blob, saveHandle);
      if (!written.ok) {
        set({
          busy: null,
          error: `${written.detail} The verified archive is still staged. Extraction was not repeated.`,
          auto: get().mode === "automatic" ? { ...get().auto, phase: "ready", ready: true, stage: "Save was not completed" } : get().auto,
        });
        return;
      }
      set({
        busy: null,
        error: null,
        hasStagedArchive: true,
        note: `Saved the verified archive${saveHandle.name ? ` to ${saveHandle.name}` : ""}. Extraction was not repeated.`,
        auto: get().mode === "automatic" ? { ...get().auto, phase: "completed", ready: true, stage: "Export completed", termination: get().outputPolicy.package === "reliquary" ? "Your deck is ready for the Reliquary. The verified archive was saved again. Extraction was not repeated." : "The verified archive was saved again. Extraction was not repeated." } : get().auto,
      });
      return;
    }
    triggerDownload(retainedArchive.blob, filename);
    set({
      busy: null,
      error: null,
      hasStagedArchive: true,
      note: "The verified archive was offered to the browser again. The browser chooses the folder. This app cannot see it. Extraction was not repeated.",
      auto: get().mode === "automatic" ? { ...get().auto, phase: "completed", ready: true, stage: "Export completed", termination: get().outputPolicy.package === "reliquary" ? "Your deck is ready for the Reliquary. The verified archive was offered again. Extraction was not repeated." : get().auto.termination } : get().auto,
    });
  },
  exportAutomatic: async () => {
    const state = get();
    if (state.mode !== "automatic") {
      await state.execute();
      return;
    }
    if (retainedArchive) {
      set({ error: "A verified archive is already staged. Save it again or release it before extracting once more." });
      return;
    }
    let batch = state.batch;
    const policy = forgeOutputPolicy({ sources: batch.sources, stem: batch.archiveStem ?? null });
    const frozen = batch.frozen;
    const currentKey = frozen?.outputPolicy ? pixelPolicyKey(normalizeOutputPolicy(frozen.outputPolicy)) : null;
    const needsPlan = !frozen || (currentKey ? currentKey !== pixelPolicyKey(policy) : !isIdentityOutput(policy));
    if (needsPlan) {
      if (detectionStale(batch, state.draft) || geometryStale(batch, state.draft)) {
        set({ error: "Measurements changed. Preparation has to run again before export. Discovery was not started automatically." });
        return;
      }
      const clean = automaticReleaseDecision(batch);
      const release = clean === "strict" ? "strict" : "best-effort";
      const rebuilt = tryFreeze(batch, release, { outputPolicy: policy });
      if (!rebuilt.ok) {
        set({ error: `${rebuilt.reason} No boundary was invented and no threshold was lowered.` });
        return;
      }
      batch = rebuilt.batch;
      set({ batch, outputPolicy: policy });
    }
    await get().execute({ includeOriginals: false });
  },
  openAdvanced: (sourceId) => {
    autoSerial += 1;
    analysisAbort.abort(new DOMException("Opened Advanced", "AbortError"));
    const state = get();
    const batch = state.batch;
    set({
      mode: "advanced",
      busy: null,
      error: null,
      stage: batch.frozen ? "export" : batch.candidates.length ? "review" : batch.sources.length ? "calibrate" : "import",
      auto: { ...state.auto, phase: state.auto.phase === "processing" ? "interrupted" : state.auto.phase },
    });
    if (sourceId && batch.sources.some((source) => source.id === sourceId)) get().selectSource(sourceId);
    void persist(get());
  },
  returnToAutomatic: async () => {
    const state = get();
    const reason = incompatibleAutomatic(state.batch);
    if (reason) {
      set({ error: reason, note: "Advanced configuration was kept. Nothing was discarded." });
      return;
    }
    const ready = !!state.batch.frozen && !detectionStale(state.batch, state.draft) && !geometryStale(state.batch, state.draft);
    const phase = ready ? "ready" : state.auto.phase === "completed" ? "completed" : state.auto.phase === "cancelled" ? "cancelled" : "interrupted";
    set({ mode: "automatic", error: null, auto: { ...state.auto, phase, stage: ready ? "Ready to export" : state.auto.stage } });
    await persist(get());
    if (phase === "ready" || phase === "completed" || phase === "cancelled") return;
    await get().continueAutomatic();
  },
  continueAutomatic: async () => {
    const phase = get().auto.phase;
    if (phase === "awaiting") {
      set({ error: null });
      await get().retryUnresolved();
      return;
    }
    const count = phase === "interrupted" || phase === "cancelled" ? get().auto.interventions + 1 : get().auto.interventions;
    set({ auto: { ...get().auto, interventions: count }, error: null });
    await runAutomaticPrepare();
  },
  finishStrong: async () => {
    if (resetting || autoRunning || analysisRunning) return;
    const state = get();
    if (!state.batch.sources.length) return;
    if (detectionStale(state.batch, state.draft) || geometryStale(state.batch, state.draft)) {
      set({ error: "Measure the collection again before finishing. Limits were not lowered." });
      return;
    }
    await applyMeasuredFinish(get().batch);
  },
  finishAsideWeak: async () => {
    if (resetting || autoRunning || analysisRunning) return;
    const state = get();
    if (!state.batch.sources.length) return;
    if (detectionStale(state.batch, state.draft) || geometryStale(state.batch, state.draft)) {
      set({ error: "Measure the collection again before finishing. Limits were not lowered." });
      return;
    }
    const blockers = releaseBlockers(state.batch);
    const included = state.batch.sources.filter((source) => !state.batch.exclusions.includes(source.id));
    if (!blockers.length) {
      await applyMeasuredFinish(state.batch);
      return;
    }
    if (blockers.length >= included.length) {
      set({ error: "Every included photograph has a weak or invalid outline. None were omitted. Thresholds were not lowered." });
      return;
    }
    analysisRunning = true;
    const ids = blockers.map((item) => item.sourceId);
    const batch = { ...state.batch, exclusions: [...state.batch.exclusions, ...ids], frozen: null, exports: [] };
    set({
      batch,
      auto: {
        ...state.auto,
        omitted: [...new Set([...state.auto.omitted, ...ids])],
        interventions: state.auto.interventions + 1,
      },
      note: `${ids.length} photograph${ids.length === 1 ? "" : "s"} with a weak or invalid outline will be omitted. The omission is recorded. The rest use the measurements already made.`,
    });
    try {
      await persist(get());
      await applyMeasuredFinish(get().batch);
    } finally {
      analysisRunning = false;
    }
  },
  finishKeepingAll: async () => {
    if (resetting || autoRunning || analysisRunning) return;
    const state = get();
    if (!state.batch.sources.length) return;
    if (detectionStale(state.batch, state.draft) || geometryStale(state.batch, state.draft)) {
      set({ error: "Measure the collection again before finishing. Limits were not lowered. No photograph was omitted." });
      return;
    }
    await applyKeptFinish(get().batch);
  },
  retryUnresolved: async () => {
    if (resetting || autoRunning || analysisRunning) return;
    const state = get();
    const ids = sourcesToReanalyze(state.batch);
    if (!ids.length) {
      set({ error: null, note: "Every included photograph is already ready for export. None were analyzed again." });
      return;
    }
    const serial = ++autoSerial;
    const gen = workspaceGeneration;
    const ticket = { generation: gen, serial };
    autoRunning = true;
    analysisRunning = true;
    if (analysisAbort.signal.aborted) analysisAbort = new AbortController();
    const signal = analysisAbort.signal;
    const names = state.batch.sources.filter((source) => ids.includes(source.id)).map((source) => source.filename);
    set({
      busy: `Measuring unresolved photographs 0 of ${ids.length}`,
      error: null,
      auto: { ...state.auto, interventions: state.auto.interventions + 1, recovering: ids },
    });
    try {
      const cycle = await analyzeBatch(get().batch, analysisPool(), 1, true, undefined, async (done, total) => {
        if (!shouldApplyAutomaticResult(ticket, { generation: workspaceGeneration, serial: autoSerial })) return;
        const photos = Math.max(1, Math.round(total / 100));
        const index = Math.min(photos, Math.max(0, Math.round(done / 100)));
        set({ busy: `Measuring unresolved photographs ${index} of ${ids.length}` });
      }, { onlySourceIds: ids });
      if (!shouldApplyAutomaticResult(ticket, { generation: workspaceGeneration, serial: autoSerial })) return;
      signal.throwIfAborted();
      let batch = cycle.batch;
      const release = automaticReleaseDecision(batch);
      let phase: "ready" | "awaiting" = "awaiting";
      let termination = `Measured ${names.length} unresolved photograph${names.length === 1 ? "" : "s"} again: ${names.join(", ")}. Photographs already ready for export were not analyzed or processed. Thresholds were not lowered and no boundary was invented.`;
      if (release === "strict" || release === "best-effort") {
        const frozen = tryFreeze(batch, release, { outputPolicy: get().outputPolicy });
        if (frozen.ok && !(frozen.batch.frozen?.sources ?? []).some((source) => (source.layers?.length ?? 0) > 0)) {
          batch = frozen.batch;
          phase = "ready";
          termination = release === "strict"
            ? `The unresolved photographs now pass strict validation. Ready photographs were not measured again. No image has been resampled.`
            : `The unresolved photographs now have a solid outline. Ready photographs were not measured again. Remaining review holds were recorded as best effort. No image has been resampled.`;
        } else if (!frozen.ok) termination = `${termination} ${frozen.reason}`;
      } else {
        const still = releaseBlockers(batch).map((item) => item.filename);
        if (still.length) termination = `${termination} ${still.join(", ")} still cannot be released with the others.`;
      }
      const draft = activeRevision(batch) ?? get().draft;
      const unresolved = [...new Set(exceptionGroups(batch).flatMap((group) => group.sourceIds))];
      set({
        batch,
        draft,
        busy: null,
        error: null,
        note: termination,
        stage: phase === "ready" ? "export" : "review",
        auto: {
          ...get().auto,
          phase,
          ready: phase === "ready",
          stage: phase === "ready" ? "Ready to export" : "Needs attention",
          termination,
          unresolved: unresolved.length,
          recovering: [],
          finishedAt: new Date().toISOString(),
        },
      });
      await persist(get());
    } catch (err) {
      if (!shouldApplyAutomaticResult(ticket, { generation: workspaceGeneration, serial: autoSerial })) return;
      const aborted = signal.aborted || (err instanceof Error && err.name === "AbortError");
      set({
        busy: null,
        error: aborted ? null : err instanceof Error ? err.message : "Could not measure the unresolved photographs.",
        auto: aborted
          ? { ...get().auto, phase: "cancelled", stage: "Cancelled", termination: "Cancelled. No archive was created.", recovering: [], finishedAt: new Date().toISOString() }
          : get().auto,
      });
      if (!aborted) await persist(get());
    } finally {
      autoRunning = false;
      analysisRunning = false;
    }
  },
  cancelAutomatic: () => {
    autoSerial += 1;
    analysisAbort.abort(new DOMException("Automatic preparation cancelled", "AbortError"));
    const current = get();
    set({
      busy: null,
      auto: {
        ...current.auto,
        phase: "cancelled",
        recovering: [],
        stage: "Cancelled",
        termination: "Cancelled. No archive was created.",
        finishedAt: new Date().toISOString(),
      },
    });
    void persist(get());
  },
  confirmOmit: async (sourceIds) => {
    const batch = get().batch;
    const known = sourceIds.filter((id) => batch.sources.some((source) => source.id === id) && !batch.exclusions.includes(id));
    if (!known.length) return;
    const exclusions = [...batch.exclusions, ...known];
    set({
      batch: { ...batch, exclusions, frozen: null, exports: [] },
      auto: { ...get().auto, omitted: [...new Set([...get().auto.omitted, ...known])], interventions: get().auto.interventions + 1 },
      note: `${known.length} photograph${known.length === 1 ? "" : "s"} will be omitted. The omission is recorded. Thresholds were not lowered.`,
    });
    await persist(get());
    const next = get();
    const measured = next.batch.candidates.some((candidate) => candidate.corners) && !!next.batch.detectionFingerprint && !detectionStale(next.batch, next.draft) && !geometryStale(next.batch, next.draft);
    if (measured) {
      await applyMeasuredFinish(next.batch);
      return;
    }
    await runAutomaticPrepare();
  },
  setOpacity: (opacity) => set({ opacity }),
  setTool: (tool) => set({ tool }),
  selectSource: (id) => {
    const state=get();let batch=state.batch;
    const assigned=revisionForSource(batch,id);
    if(!assigned){set({error:"This photograph has no valid calibration profile."});return;}
    const switching=state.draft?.profileId!==assigned.profileId;
    if(switching&&state.draft){const saved=activeRevision(batch);if(!saved||JSON.stringify(saved)!==JSON.stringify(state.draft)){batch=commit(batch,state.draft).batch;batch={...batch,detectionFingerprint:null,frozen:null,exports:[]};}}
    const draft=switching?{...structuredClone(assigned),layers:batch.composition??assigned.layers}:state.draft;
    const activeBoundaryId=switching?primaryBoundary(assigned).id:state.activeBoundaryId;
    if(switching){batch={...batch,activeRevisionId:assigned.id};set({draft,batch,activeBoundaryId});void persist(get());}
    const boundaryId = activeBoundaryId ?? (draft ? primaryBoundary(draft).id : undefined);
    const primaryId = draft ? primaryBoundary(draft).id : boundaryId;
    const anchor = draft && boundaryId && primaryId ? anchorFor(batch.anchors, id, boundaryId, primaryId) : undefined;
    const candidate = boundaryId ? latestCandidate(batch, id, boundaryId) : latestCandidate(batch, id);
    set({ activeId: id, activeBoundaryId: boundaryId ?? null, liveQuad: anchor?.quad ?? candidate?.corners ?? null });
    // Active-image subscription below owns lazy decode and viewport notification.
  },
  importFiles: async (files) => {
    if (resetting || exportTask) return;
    let gen = workspaceGeneration;
    const zips = files.filter((file) => isZipUpload(file));
    if (!zips.length) {
      set({ busy: null, error: "Choose a zip that contains the card photographs." });
      return;
    }
    set({ busy: "Reading the zip", error: null, mode: "automatic", outputPolicy: diagnosticOutputPolicy() });
    let opened: Awaited<ReturnType<typeof filesForImport>>;
    try {
      opened = await filesForImport(zips, (message) => {
        if (gen === workspaceGeneration) set({ busy: message });
      });
    } catch (error) {
      if (gen !== workspaceGeneration) return;
      set({ busy: null, error: error instanceof Error ? error.message : "Could not read that upload." });
      return;
    }
    if (gen !== workspaceGeneration) return;
    const sources = opened.files;
    const notices = [...opened.failures, ...opened.notices];
    if (!sources.length) {
      set({ busy: null, error: notices.join(" ") || "No images were imported." });
      return;
    }
    carriedDeckAbout = opened.aboutJson;
    if (opened.aboutJson) void sessionSet("deck-about", opened.aboutJson);
    else void sessionDelete("deck-about");
    let replaced = false;
    if (await previousCollectionPresent()) {
      set({ busy: "Clearing the previous collection" });
      try {
        await discardPreviousCollection();
      } catch (error) {
        set({
          busy: null,
          error: `The previous collection could not be cleared${error instanceof Error ? `: ${error.message}` : ""}. The new zip was not imported.`,
        });
        return;
      }
      gen = workspaceGeneration;
      replaced = true;
      carriedDeckAbout = opened.aboutJson;
      if (opened.aboutJson) void sessionSet("deck-about", opened.aboutJson);
      else void sessionDelete("deck-about");
    }
    const state = get();
    let batch = state.batch;
    let draft = state.draft ?? createRevision(null, null);
    const errors: string[] = [];
    let firstNew: string | null = null;
    // Decode up to 2 photographs at once. Apply results in order so source ids stay stable.
    const decodedResults: Array<{ file: File; bytes: ArrayBuffer; sha: string; decoded: Awaited<ReturnType<typeof decodeOriginal>> } | { file: File; error: string } | null> = new Array(sources.length).fill(null);
    let next = 0;
    const decodeOne = async (index: number) => {
      const file = sources[index];
      try {
        const bytes = await file.arrayBuffer();
        const sha = await sha256Hex(bytes);
        const decoded = await decodeOriginal(bytes);
        decodedResults[index] = { file, bytes, sha, decoded };
      } catch (err) {
        decodedResults[index] = { file, error: err instanceof Error ? err.message : "could not be read" };
      }
    };
    const pumps: Promise<void>[] = [];
    const pump = async () => {
      while (next < sources.length) {
        if (gen !== workspaceGeneration) return;
        const index = next++;
        set({ busy: `Reading photograph ${index + 1} of ${sources.length}` });
        await decodeOne(index);
      }
    };
    for (let i = 0; i < Math.min(2, sources.length); i++) pumps.push(pump());
    await Promise.all(pumps);
    if (gen !== workspaceGeneration) return;
    const census = opened.census.map((entry) => ({ ...entry }));
    for (let index = 0; index < sources.length; index++) {
      const result = decodedResults[index];
      if (!result) continue;
      const origin = opened.origins[index];
      if ("error" in result) {
        errors.push(`${result.file.name}: ${result.error}`);
        const row = origin ? census.find((entry) => entry.entryId === origin.entryId) : undefined;
        if (row) {
          row.status = "decode-failed";
          row.reason = result.error;
          row.sourceId = null;
        }
        continue;
      }
      const { file, bytes, sha, decoded } = result;
      const id = sourceId(sha, batch.sources.length + 1);
      const row = origin ? census.find((entry) => entry.entryId === origin.entryId) : undefined;
      if (row) row.sourceId = id;
      await rememberBytes(gen, id, bytes);
      if (gen !== workspaceGeneration) return;
      originals.set(id, { raster: decoded.raster, filename: file.name });
      storePreview(id, decoded.raster);
      touchDecoded(id);
      evictDecoded(new Set([id, ...(activePhotoId ? [activePhotoId] : [])]));
      batch = {
        ...batch,
        sources: [
          ...batch.sources,
          {
            id,
            filename: file.name,
            sha256: sha,
            byteLength: bytes.byteLength,
            width: decoded.raster.width,
            height: decoded.raster.height,
            exifOrientation: decoded.exifOrientation,
            orientationMapping: decoded.orientationMapping,
            viewTurns: 0,
            orientationPipeline: ORIENTATION_PIPELINE,
            importOrder: batch.sources.length + 1,
            originalPath: origin?.originalPath,
            archiveOrdinal: origin?.ordinal,
            entryId: origin?.entryId,
          },
        ],
        referenceSourceId: batch.referenceSourceId ?? id,
      };
      if (!draft.sourceReferenceId) draft = { ...draft, sourceReferenceId: id };
      firstNew ??= id;
    }
    if (gen !== workspaceGeneration) return;
    const problems = [...notices, ...errors];
    if (!batch.sources.length) {
      set({ busy: null, error: problems.join(" ") || "No images were imported." });
      return;
    }
    batch = { ...batch, importCensus: census, archiveStem: opened.stem, censusComplete: opened.censusComplete };
    const committed = commit(batch, draft);
    if (get().mode === "automatic") {
      const activeId = firstNew ?? committed.batch.referenceSourceId;
      set({
        batch: committed.batch,
        draft: committed.draft,
        activeId,
        activeBoundaryId: committed.draft.boundaries[0]?.id ?? null,
        stage: "import",
        busy: null,
        error: [...opened.failures, ...errors].join(" ") || null,
        note: [`Imported ${committed.batch.sources.length} original${committed.batch.sources.length === 1 ? "" : "s"}. No archive has been created. Original bytes were not modified.`, replaced ? "The previous collection was removed from this browser." : "", ...opened.notices].filter(Boolean).join(" "),
        auto: { ...get().auto, imported: committed.batch.sources.length, phase: "processing", stage: "Photographs imported" },
      });
      await persist(get());
      if (gen !== workspaceGeneration) return;
      await runAutomaticPrepare();
      return;
    }
    const referenceId = committed.batch.referenceSourceId;
    const reference = referenceId ? committed.batch.sources.find((item) => item.id === referenceId) : undefined;
    const expectationKey = `${committed.draft.expectation?.mode ?? "exact"}:${committed.draft.expectation?.count ?? 1}`;
    const plan = visionRequestPlan({
      consent: get().visionConsent,
      configured: get().visionConfigured,
      sourcePresent: !!reference && !!referenceId && originals.has(referenceId),
    });
    set({
      batch: committed.batch,
      draft: committed.draft,
      activeId: firstNew ?? referenceId,
      stage: "calibrate",
      busy: plan.call ? "Asking for a geometric proposal" : "Measuring boundaries 0 of 100",
    });
    const proposals = new Map<string, Quad | null>();
    let visionDetail: string | null = null;
    let visionBatch = committed.batch;
    if (!plan.call) visionDetail = plan.reason;
    if (plan.call && reference && referenceId) {
      await ensureDecoded(referenceId);
      if (gen !== workspaceGeneration) return;
      const original = originals.get(referenceId);
      if (original) {
        const located = await localizeExtent(reference, original, expectationKey);
        if (gen !== workspaceGeneration) return;
        visionDetail = located.detail ?? (located.cacheHit ? "Used a cached geometric proposal. The photograph was not sent again." : null);
        if (located.error && located.detail?.includes("not configured")) set({ visionConfigured: false });
        if (located.success && located.attempt) set({ visionConfigured: true });
        if (located.quad) proposals.set(referenceId, located.quad);
        visionBatch = countVision(get().batch.sources.length ? get().batch : committed.batch, located);
      }
    }
    if (gen !== workspaceGeneration) return;
    const analyzed = await safeAnalyzeBatch(
      visionBatch,
      analysisPool(),
      visionBatch.passesRequested || 1,
      visionBatch.earlyStop,
      proposals,
      boundaryProgress("Measuring boundaries", set, gen),
    );
    if (!analyzed) return;
    if (gen !== workspaceGeneration) return;
    const activeId = firstNew ?? get().activeId ?? analyzed.batch.sources[0]?.id ?? null;
    const corners = activeId ? latestCandidate(analyzed.batch, activeId)?.corners ?? null : null;
    const confident = activeId ? analyzed.batch.evidence.filter((item) => item.sourceId === activeId).at(-1)?.confident : false;
    set({
      batch: analyzed.batch,
      draft: analyzed.revision ?? committed.draft,
      activeId,
      activeBoundaryId: analyzed.revision?.boundaries[0]?.id ?? committed.draft.boundaries[0]?.id ?? null,
      liveQuad: corners,
      stage: "calibrate",
      busy: null,
      error: [...opened.failures, ...errors].join(" ") || null,
      note: [
        `Imported ${sources.length - errors.length} original${sources.length - errors.length === 1 ? "" : "s"}. Hashes are stored. No corrected image was written.`,
        ...opened.notices,
        confident ? "A boundary was measured. It is not confirmed until you confirm it." : "The automatic boundary is uncertain. Move the anchors or detect again.",
        analyzed.batch.boundaryReport,
        visionDetail,
      ]
        .filter(Boolean)
        .join(" "),
    });
    await persist(get());
  },
  patchBoundary: (partial) => {
    const draft = get().draft;
    if (!draft) return;
    const current = boundaryById(draft, get().activeBoundaryId);
    const locks = { ...current.locks };
    if (!("locks" in partial)) {
      if ("sensitivity" in partial) locks.sensitivity = true;
      if ("colorTolerance" in partial) locks.colorTolerance = true;
      if ("searchRadius" in partial) locks.searchRadius = true;
      if ("offsetGlobal" in partial || "offsetPerEdge" in partial || "offsetUnit" in partial) locks.offsets = true;
      if ("insideSamples" in partial || "outsideSamples" in partial) locks.samples = true;
    }
    const boundary = { ...current, ...partial, locks: partial.locks ?? locks };
    const next = { ...draft, boundaries: draft.boundaries.map((item) => (item.id === current.id ? boundary : item)) };
    const detectionTouch = ["sensitivity", "colorTolerance", "searchRadius", "insideSamples", "outsideSamples"].some((key) => key in partial);
    set({
      draft: next,
      batch: {
        ...get().batch,
        frozen: null,
        exports: [],
        phase: "calibrate",
        detectionFingerprint: detectionTouch ? null : get().batch.detectionFingerprint,
      },
    });
  },
  setAngularTolerance: (value)=>{const draft=get().draft;if(!draft||!Number.isFinite(value)||value<0||value>45)return;set({draft:{...draft,angularToleranceDeg:value},batch:{...get().batch,detectionFingerprint:null,frozen:null,exports:[]}});},
  setOutputGeometry: (role,id)=>{const draft=get().draft;if(!draft||!draft.boundaries.some(b=>b.id===id&&b.enabled))return;const crop=draft.boundaries.find(b=>b.enabled&&b.roles.includes("crop"))??primaryBoundary(draft);set({draft:{...draft,outputGeometry:{perspectiveBoundaryId:crop.id,canvasBoundaryId:crop.id,...draft.outputGeometry,[role]:id}},batch:{...get().batch,frozen:null,exports:[],detectionFingerprint:null},note:"Shared-plane selection changed. Run analysis again before freezing."});},
  setAcceptance: (patch) => {
    const draft = get().draft;
    if (!draft) return;
    let acceptance: typeof draft.acceptance; try{acceptance=checkedAcceptance({...draft.acceptance,...patch});}catch(e){set({error:e instanceof Error?e.message:"Invalid acceptance setting."});return;}
    set({
      draft: { ...draft, acceptance },
      batch: { ...get().batch, frozen: null, exports: [], detectionFingerprint: null },
      note: "Review thresholds changed. Run analysis again. This is not a probability.",
    });
  },
  setKnownRatio: (width, height) => {
    const draft = get().draft;
    if (!draft) return;
    set({ draft: { ...draft, aspect: { ...knownAspect(width, height), longEdgePx: draft.aspect.longEdgePx } }, error: null, note: "Card shape saved. Remeasuring every photo on this calibration." });
    remeasureNow(set, get);
  },
  acceptEstimate: () => {
    const { draft, activeId } = get();
    if (!draft || !activeId) return;
    void (async () => {
      const raster = originals.get(activeId)?.raster ?? (await ensureDecoded(activeId));
      const state = get();
      if (!state.draft || state.activeId !== activeId) return;
      const boundary = boundaryById(state.draft, state.activeBoundaryId);
      const corners = anchorFor(state.batch.anchors, activeId, boundary.id, primaryBoundary(state.draft).id)?.quad ?? latestCandidate(state.batch, activeId, boundary.id)?.corners ?? null;
      if (!raster || !corners) {
        set({ error: "Estimate needs a quadrilateral on the current image." });
        return;
      }
      const aspect = suggestAspect(raster, corners);
      aspect.longEdgePx = state.draft.aspect.longEdgePx;
      set({ draft: { ...state.draft, aspect }, error: null, note: "Using the proportion estimated from this photo. Remeasuring every photo on this calibration." });
      remeasureNow(set, get);
    })();
  },
  setLongEdge: (px) => {
    const draft = get().draft;
    if (!draft) return;
    set({ draft: { ...draft, aspect: { ...draft.aspect, longEdgePx: px } } });
    remeasureNow(set, get);
  },
  rotateLabels: () => {
    const draft = get().draft;
    if (!draft) return;
    const turns = ((draft.orientationTurns + 1) % 4) as 0 | 1 | 2 | 3;
    set({ draft: { ...draft, orientationTurns: turns }, batch: { ...get().batch, detectionFingerprint: null } });
  },
  rotateView: (direction) => {
    const { activeId, batch } = get();
    if (!activeId) return;
    const sources = batch.sources.map((source) => {
      if (source.id !== activeId) return source;
      const current = source.viewTurns ?? 0;
      const viewTurns =
        direction === "reset" ? 0 : direction === "cw" ? (((current + 1) % 4) as 0 | 1 | 2 | 3) : (((current + 3) % 4) as 0 | 1 | 2 | 3);
      return { ...source, viewTurns };
    });
    set({
      batch: { ...batch, sources, detectionFingerprint: null },
      note: "The photograph turned with its anchors. Nothing was resampled. Detect again if the top edge should follow this view. Rotate label only changes which edge is the top of the export.",
    });
  },
  redetect: async (force) => {
    const state = get();
    const gen = workspaceGeneration;
    if (!state.activeId || !state.draft) return;
    const boundary = boundaryById(state.draft, state.activeBoundaryId);
    const primaryId = primaryBoundary(state.draft).id;
    const anchor = anchorFor(state.batch.anchors, state.activeId, boundary.id, primaryId);
    if ((anchor?.userAdjusted || boundary.locks.anchors) && !force) {
      set({
        error: "These anchors were adjusted by hand. They were not replaced. Choose Replace manual anchors to detect again.",
      });
      return;
    }
    const anchors = { ...state.batch.anchors };
    delete anchors[anchorKey(state.activeId, boundary.id)];
    if (boundary.id === primaryId) delete anchors[state.activeId];
    const committed = commit({ ...state.batch, anchors, frozen: null, exports: [], detectionFingerprint: null }, state.draft);
    set({ batch: committed.batch, draft: committed.draft, busy: "Detecting the boundary again", error: null });
    const proposals = new Map<string, Quad | null>();
    const source = committed.batch.sources.find((item) => item.id === state.activeId);
    const original = originals.get(state.activeId);
    const plan = visionRequestPlan({
      consent: get().visionConsent,
      configured: get().visionConfigured,
      sourcePresent: !!source && !!original,
    });
    let detail = plan.call ? null : plan.reason;
    let nextBatch = committed.batch;
    if (plan.call && source && original) {
      const expectationKey = `${committed.draft.expectation.mode}:${committed.draft.expectation.count}`;
      const located = await localizeExtent(source, original, expectationKey);
      if (gen !== workspaceGeneration) return;
      detail = located.detail;
      if (located.quad) proposals.set(state.activeId, located.quad);
      nextBatch = countVision(get().batch, located);
    }
    if (gen !== workspaceGeneration) return;
    const analyzed = await safeAnalyzeBatch(nextBatch, analysisPool(), 1, false, proposals, boundaryProgress("Detecting the boundary again", set, gen));
    if (!analyzed) return;
    if (gen !== workspaceGeneration) return;
    const corners = latestCandidate(analyzed.batch, state.activeId)?.corners ?? null;
    const evidence = analyzed.batch.evidence.filter((item) => item.sourceId === state.activeId).at(-1);
    set({
      batch: analyzed.batch,
      draft: analyzed.revision ?? committed.draft,
      liveQuad: corners,
      busy: null,
      stage: "calibrate",
      note: [evidence?.warnings[0], detail, "Automatic detection replaced the previous anchors. It is not a confirmation."]
        .filter(Boolean)
        .join(" "),
    });
    await persist(get());
  },
  placeQuad: () => {
    const { activeId, draft } = get();
    const original = activeId ? originals.get(activeId) : undefined;
    if (!activeId || !original?.raster || !draft) return;
    const quad = defaultQuad(original.raster.width, original.raster.height, draft.orientationTurns);
    const boundary = boundaryById(draft, get().activeBoundaryId);
    const anchors = { ...get().batch.anchors, [anchorKey(activeId, boundary.id)]: { quad, confirmed: false, userAdjusted: true } satisfies Anchor };
    const referenceId = draft.sourceReferenceId ?? get().batch.referenceSourceId;
    const onReference = activeId === referenceId;
    const nextBoundary = onReference
      ? { ...boundary, locks: { ...boundary.locks, anchors: true }, corners: quad, cornerStatus: "manual" as const }
      : boundary;
    set({
      draft: { ...draft, boundaries: draft.boundaries.map((item) => (item.id === boundary.id ? nextBoundary : item)) },
      batch: { ...get().batch, anchors, frozen: null },
      liveQuad: quad,
      selectedCorner: 0,
      note: "Starter quadrilateral. It is not a detection until you snap or run analysis.",
    });
  },
  confirmCorners: () => {
    const { activeId, batch, liveQuad, draft } = get();
    if (!activeId || !liveQuad || !draft) return;
    const boundary = boundaryById(draft, get().activeBoundaryId);
    const anchors = {
      ...batch.anchors,
      [anchorKey(activeId, boundary.id)]: { quad: liveQuad, confirmed: true, userAdjusted: true },
    };
    set({ batch: { ...batch, anchors }, note: "Corners explicitly confirmed for this image and this boundary. Invalid geometry still cannot be waived." });
    remeasureNow(set, get);
  },
  moveCorner: (index, point, commitMove) => {
    const { activeId, batch, liveQuad, draft } = get();
    if (!activeId || !draft) return;
    const boundary = boundaryById(draft, get().activeBoundaryId);
    const base = liveQuad ?? latestCandidate(batch, activeId, boundary.id)?.corners ?? null;
    if (!base) return;
    const quad = base.map((corner, i) => (i === index ? { x: point.x, y: point.y } : { ...corner })) as Quad;
    set({ liveQuad: quad, selectedCorner: index });
    if (!commitMove) return;
    const referenceId = draft.sourceReferenceId ?? batch.referenceSourceId;
    const onReference = activeId === referenceId;
    const nextBoundary = onReference
      ? { ...boundary, locks: { ...boundary.locks, anchors: true }, corners: quad, cornerStatus: "manual" as const }
      : boundary;
    const anchors = { ...batch.anchors, [anchorKey(activeId, boundary.id)]: { quad, confirmed: false, userAdjusted: true } };
    set({
      draft: { ...draft, boundaries: draft.boundaries.map((item) => (item.id === boundary.id ? nextBoundary : item)) },
      batch: { ...get().batch, anchors, frozen: null },
      note: onReference
        ? "Anchor moved on the reference. Other images were not given these coordinates."
        : "Anchor moved on this image only. The reference boundary was not changed.",
    });
    remeasureNow(set, get);
  },
  snapToEdges: () => {
    const { activeId, draft, liveQuad, batch } = get();
    const original = activeId ? originals.get(activeId) : undefined;
    if (!activeId || !original?.raster || !draft) return;
    const boundary = boundaryById(draft, get().activeBoundaryId);
    const quad = liveQuad ?? latestCandidate(batch, activeId, boundary.id)?.corners ?? null;
    if (!quad) return;
    const judged = judgeSnap(original.raster, quad, boundary.sensitivity, boundary.searchRadius || 8);
    if (!judged.accepted) {
      set({ error: judged.reasons.join(" "), note: "Previous anchor coordinates were kept." });
      return;
    }
    const anchors = { ...batch.anchors, [anchorKey(activeId, boundary.id)]: { quad: judged.quad, confirmed: false, userAdjusted: true } };
    set({
      liveQuad: judged.quad,
      batch: { ...batch, anchors, frozen: null },
      error: null,
      note: judged.uncertain
        ? `Snap moved the anchors, but ${judged.reasons.join("; ")}. This is not a confirmation.`
        : "Anchors moved onto nearby ridges. That is not a confirmation, and it did not rewrite the photograph.",
    });
    remeasureNow(set, get);
  },
  addSample: (which, point) => {
    const { activeId, draft } = get();
    const original = activeId ? originals.get(activeId) : undefined;
    if (!original?.raster || !draft) return;
    const patch = sampleMean(original.raster, point.x, point.y, 2);
    if (!patch) return;
    const boundary = boundaryById(draft, get().activeBoundaryId);
    const sample = { id: `s_${Math.random().toString(36).slice(2, 7)}`, ...patch, x: point.x, y: point.y, patch: 2, provenance: "manual" as const };
    const key = which === "inside" ? "insideSamples" : "outsideSamples";
    get().patchBoundary({ [key]: [...boundary[key], sample] });
    set({ batch: { ...get().batch, detectionFingerprint: null }, note: "Sample stored. Run analysis to use it. Opacity is display-only." });
  },
  removeSample: (which, id) => {
    const draft = get().draft;
    if (!draft) return;
    const boundary = boundaryById(draft, get().activeBoundaryId);
    const key = which === "inside" ? "insideSamples" : "outsideSamples";
    get().patchBoundary({ [key]: boundary[key].filter((sample) => sample.id !== id) });
    set({ batch: { ...get().batch, detectionFingerprint: null } });
  },
  setPasses: (passes, earlyStop) => {
    const bounded = Math.max(1, Math.min(10, Math.round(passes)));
    set({ batch: { ...get().batch, passesRequested: bounded, earlyStop } });
  },
  runAnalysis: async () => {
    const state = get();
    const gen = workspaceGeneration;
    if (!state.draft || !state.batch.sources.length) return;
    set({ busy: "Analyzing originals", error: null });
    const committed = commit(state.batch, state.draft);
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (gen !== workspaceGeneration) return;
    const analyzed = await safeAnalyzeBatch(
      committed.batch,
      analysisPool(),
      committed.batch.passesRequested || 1,
      committed.batch.earlyStop,
      undefined,
      boundaryProgress("Analyzing originals", set, gen),
    );
    if (!analyzed) return;
    if (gen !== workspaceGeneration) return;
    const boundaryId = state.activeBoundaryId ?? (analyzed.revision ? primaryBoundary(analyzed.revision).id : committed.draft.boundaries[0]?.id ?? null);
    const corners = state.activeId && boundaryId ? latestCandidate(analyzed.batch, state.activeId, boundaryId)?.corners ?? null : null;
    set({
      batch: analyzed.batch,
      draft: analyzed.revision ?? committed.draft,
      activeBoundaryId: boundaryId,
      liveQuad: corners,
      stage: "review",
      busy: null,
      note: [
        analyzed.stopReport ?? `Measured ${analyzed.passesRun} pass${analyzed.passesRun === 1 ? "" : "es"}. No image was written.`,
        analyzed.batch.boundaryReport,
      ]
        .filter(Boolean)
        .join(" "),
    });
    await persist(get());
  },
  exclude: (id, excluded) => {
    const exclusions = get().batch.exclusions.filter((item) => item !== id);
    if (excluded) exclusions.push(id);
    set({ batch: { ...get().batch, exclusions, frozen: null, exports: [] } });
  },
  askVision: async () => {
    const gen = workspaceGeneration;
    const { activeId, draft } = get();
    const original = activeId ? originals.get(activeId) : undefined;
    const source = get().batch.sources.find((item) => item.id === activeId);
    if (!activeId || !original?.raster || !draft || !source) return;
    const plan = visionRequestPlan({ consent: get().visionConsent, configured: get().visionConfigured, sourcePresent: true });
    if (!plan.call) {
      set({ error: plan.reason });
      return;
    }
    const visionBoundary = boundaryById(draft, get().activeBoundaryId);
    if (anchorFor(get().batch.anchors, activeId, visionBoundary.id, primaryBoundary(draft).id)?.userAdjusted || visionBoundary.locks.anchors) {
      set({ error: "Manual anchors are locked. The proposal was not applied." });
      return;
    }
    set({ busy: "Asking Grok for a boundary proposal", error: null });
    const expectationKey = `${draft.expectation.mode}:${draft.expectation.count}`;
    const located = await localizeExtent(source, original, expectationKey);
    if (gen !== workspaceGeneration) return;
    const counted = countVision(get().batch, located);
    if (located.error && located.detail?.includes("not configured")) set({ visionConfigured: false });
    if (!located.quad) {
      set({ busy: null, batch: counted, error: located.detail ?? "No geometric proposal was returned." });
      return;
    }
    const judged = judgeSnap(original.raster, located.quad, visionBoundary.sensitivity, visionBoundary.searchRadius || 8);
    if (!judged.accepted) {
      set({
        busy: null,
        batch: counted,
        error: "Grok proposed a quadrilateral, but it did not land on measured edges. The proposal was discarded.",
      });
      return;
    }
    const anchors = { ...counted.anchors, [anchorKey(activeId, visionBoundary.id)]: { quad: judged.quad, confirmed: false, userAdjusted: false } };
    set({
      liveQuad: judged.quad,
      busy: null,
      batch: { ...counted, anchors },
      note: "Proposal snapped to edges in the original. Raw model coordinates were not stored as truth, and this is not a confirmation.",
    });
  },
  setComplement: () => {
    const { draft, batch } = get();
    if (!draft) return;
    const measured = draft.boundaries.filter((boundary) => boundary.corners);
    if (measured.length < 2) {
      set({ error: "A complement needs two boundaries with corners. Nothing was added." });
      return;
    }
    const ordered = measured.slice().sort((a, b) => Math.abs((b.corners![2].x - b.corners![0].x) * (b.corners![2].y - b.corners![0].y)) - Math.abs((a.corners![2].x - a.corners![0].x) * (a.corners![2].y - a.corners![0].y)));
    const outer = ordered[0];
    const inner = ordered[ordered.length - 1];
    const layers: LayerDef[] = [
      { id: "layer-frame", role: "frame", boundaryId: outer.id, subtractBoundaryId: inner.id, tight: false, enabled: true, mode: "partition" },
      { id: "layer-interior", role: "interior", boundaryId: inner.id, subtractBoundaryId: null, tight: false, enabled: true, mode: "partition" },
    ];
    set({
      draft: { ...draft, layers },
      batch: { ...batch, composition: layers, frozen: null, exports: [] },
      note: "Frame is the outer boundary minus the inner one, both from each photograph's own corners. Interior is the inner boundary. Both stay on the shared canvas. Nothing was resampled.",
    });
    remeasureNow(set, get);
  },
  useAsReference: () => {
    const { activeId, draft, batch } = get();
    if (!activeId || !draft) return;
    set({
      batch: { ...batch, referenceSourceId: activeId, frozen: null, exports: [] },
      draft: { ...draft, sourceReferenceId: activeId },
      note: "This photograph is now the reference. Its coordinates were not copied onto the others.",
    });
  },
  forkProfile: (name, sourceId, groupIds) => {
    const { draft, batch, activeId } = get();
    const id = sourceId ?? activeId;
    if (!draft || !id) return;
    const profileId = `profile_${Math.random().toString(36).slice(2, 8)}`;
    const committed = commit(batch, {
      ...draft,
      profileId,
      profileName: name.trim() || "Condition",
      sourceReferenceId: id,
      boundaries: draft.boundaries.map(b=>({...b,corners:null,cornerStatus:"empty" as const,insideSamples:[],outsideSamples:[],locks:{...b.locks,anchors:false,samples:false}})),
    });
    const members = (groupIds?.length ? groupIds : [id]).filter((member) => batch.sources.some((source) => source.id === member));
    const assignments = { ...(batch.assignments ?? {}) };
    const pins = { ...(batch.pins ?? {}) };
    for (const member of members) {
      assignments[member] = profileId;
      delete pins[member];
    }
    set({
      batch: {
        ...committed.batch,
        assignments,
        pins,
        referenceSourceId: id,
        frozen: null,
        exports: [],
        detectionFingerprint: null,
      },
      draft: { ...committed.draft, sourceReferenceId: id },
      activeId: id,
      stage: "calibrate",
      note: `${committed.draft.profileName} uses this photograph as its reference. ${members.length} assigned. Other profiles were not edited.`,
    });
  },
  assignProfile: (sourceIds, profileId) => {
    const batch = get().batch;
    const assignments = { ...(batch.assignments ?? {}) };
    const pins = { ...(batch.pins ?? {}) };
    for (const id of sourceIds) {
      assignments[id] = profileId;
      delete pins[id];
    }
    set({
      batch: { ...batch, assignments, pins, frozen: null, detectionFingerprint: null },
      note: "Those photographs now use that profile. Run analysis again. Thresholds were not relaxed.",
    });
  },
  renameProfile: (profileId, name) => {
    const clean = name.trim() || "Profile";
    const batch = get().batch;
    const draft = get().draft;
    set({
      batch: { ...batch, revisions: batch.revisions.map((revision) => (revision.profileId === profileId ? { ...revision, profileName: clean } : revision)) },
      draft: draft && draft.profileId === profileId ? { ...draft, profileName: clean } : draft,
      note: `Profile renamed to ${clean}. Assignments were not changed.`,
    });
  },
  openProfile: (profileId) => {
    const batch = get().batch;
    const latest = [...batch.revisions].reverse().find((revision) => revision.profileId === profileId);
    if (!latest) return;
    set({
      batch: { ...batch, activeRevisionId: latest.id },
      draft: { ...structuredClone(latest), layers: batch.composition ?? latest.layers },
      note: `Editing ${latest.profileName}. Output masks stay with the batch, not this profile. Other photographs keep their assignment.`,
    });
  },
  addLayer: () => {
    const draft = get().draft;
    if (!draft) return;
    if (draft.layers.length >= 12) {
      set({ error: "Twelve layers is the working limit." });
      return;
    }
    const taken = new Set(draft.layers.map((layer) => layer.role));
    let role = `layer-${draft.layers.length + 1}`;
    while (taken.has(role)) role = `${role}-2`;
    const layer: LayerDef = {
      id: `layer_${Math.random().toString(36).slice(2, 7)}`,
      role,
      boundaryId: draft.boundaries[0]?.id ?? "",
      subtractBoundaryId: null,
      mode: "independent",
      enabled: true,
    };
    const layers = [...draft.layers, layer];
    set({
      draft: { ...draft, layers },
      batch: { ...get().batch, composition: layers, frozen: null, exports: [] },
      note: "Added as its own mask. It does not split the card unless you choose that.",
    });
  },
  patchLayer: (id, patch) => {
    const draft = get().draft;
    if (!draft) return;
    const taken = new Set(draft.layers.filter((layer) => layer.id !== id).map((layer) => layer.role));
    const nextRole = patch.role && taken.has(patch.role) ? `${patch.role}-2` : patch.role;
    const layers = draft.layers.map((layer) => (layer.id === id ? { ...layer, ...patch, role: nextRole ?? layer.role } : layer));
    set({
      draft: { ...draft, layers },
      batch: { ...get().batch, composition: layers, frozen: null, exports: [] },
    });
  },
  removeLayer: (id) => {
    const draft = get().draft;
    if (!draft) return;
    const layers = draft.layers.filter((layer) => layer.id !== id);
    set({
      draft: { ...draft, layers },
      batch: { ...get().batch, composition: layers, frozen: null, exports: [] },
    });
  },
  freeze: (decision,allowOmissions) => {
    if(detectionStale(get().batch,get().draft)||geometryStale(get().batch,get().draft)){set({error:"Run analysis after changing settings."});return;}
    const result = tryFreeze(get().batch, decision, {allowOmissions, outputPolicy: get().outputPolicy});
    if (!result.ok) {
      set({ error: result.reason });
      return;
    }
    previewRaster = null;
    set({ batch: result.batch, stage: "export", error: null, note: decision === "strict" ? "Plan frozen. Nothing has been resampled yet." : "Best-effort plan frozen. Invalid geometry was not waived. Nothing has been resampled yet." });
    void persist(get());
  },
  execute: async (options) => {
    if (exportTask || resetting) return;
    if (retainedArchive || offeredArchives.size) { set({ error: "A verified archive is already staged. Save it or release its staging file before exporting again." }); return; }
    const gen = workspaceGeneration;
    const state = get();
    const plan = state.batch.frozen;
    if (!plan) { set({ error: "Freeze a plan before execution." }); return; }
    if (detectionStale(state.batch, state.draft) || geometryStale(state.batch, state.draft)) {
      set({ error: "The frozen plan is stale. Reanalyze and freeze again." }); return;
    }
    const filename = state.mode === "automatic" ? safeArchiveName(state.outputPolicy.filename) : `scriptorium-${plan.id}.zip`;
    const controller = new AbortController();
    exportAbort = controller;
    const before = telemetry.finalResamples;
    const assertCurrent = () => {
      controller.signal.throwIfAborted();
      if (gen !== workspaceGeneration || get().batch.frozen !== plan) throw new Error("Workspace or frozen plan changed. Export cancelled.");
    };
    const job = (async () => {
      let result: BatchExportResult | undefined;
      let offered = false;
      try {
        set({
          busy: "Staging verified archive",
          error: null,
          auto: state.mode === "automatic" ? { ...get().auto, phase: "exporting", exportFraction: 0, stage: "Staging verified archive" } : get().auto,
        });
        const info = state.batch.sources.map(source => {
          const revision = revisionForSource(state.batch, source.id);
          return { id: source.id, filename: source.filename, sha256: source.sha256, profileId: revision?.profileId ?? null, profileRevisionId: revision?.id ?? null, profileName: revision?.profileName ?? null };
        });
        const imagePackage = state.outputPolicy.package === "future" || state.outputPolicy.package === "current" || state.outputPolicy.package === "reliquary";
        const reliquary = state.outputPolicy.package === "reliquary";
        const includeOriginals = !!options?.includeOriginals;
        const reviewBatch = state.batch;
        const reviewMetrics = { ...state.auto };
        const reviewNote = imagePackage ? " The review ledger is in this archive and references the originals in the separate uploaded zip you will supply. Original image bytes are not included. The deck files were not replaced." : "";
        result = await stageBatchExport({ plan: structuredClone(plan), sources: info, includeOriginals: false, packageMode: state.outputPolicy.package, sharedBackSourceId: state.outputPolicy.sharedBackSourceId, cardOrder: state.outputPolicy.cardOrder, deckAboutJson: carriedDeckAbout, readBytes: readOriginalBytes, readRaster: async (id) => originals.get(id)?.raster ?? null, signal: controller.signal, assertCurrent, review: imagePackage ? { batch: reviewBatch, metrics: reviewMetrics } : null,
          progress: (done, total, detail) => {
            assertCurrent();
            const fraction = total ? done / total : 0;
            set({
              busy: detail,
              auto: get().mode === "automatic" ? { ...get().auto, phase: "exporting", exportFraction: fraction, exportIndex: done, exportTotal: total, stage: detail } : get().auto,
            });
          },
        });
        assertCurrent();
        encodingReport = result.diagnostic;
        const measured = result.deliveryNote ? ` ${result.deliveryNote}` : "";
        const next = attachExports(get().batch, result.outputs);
        telemetry.finalResamples = before + result.resamples;
        next.instrumentation.finalResamples = telemetry.finalResamples;
        next.instrumentation.previewResamples = telemetry.previewResamples;
        if (state.mode === "automatic" && saveHandle) {
          retainedArchive = { blob: result.blob, filename, dispose: () => result!.stage.dispose() };
          const written = await writeVerifiedBlob(result.blob, saveHandle);
          if (!written.ok) {
            offered = true;
            set({
              batch: next,
              hasStagedArchive: true,
              hasEncodingReport: !!encodingReport,
              busy: null,
              error: `${written.detail} The verified archive is still staged. Extraction was not repeated.`,
              note: "Saving failed. This is not a completed export.",
              auto: { ...get().auto, phase: "ready", ready: true, exportFraction: 1, stage: "Save was not completed", termination: "The archive was verified, but saving it failed. Extraction was not repeated." },
            });
            await persist(get());
            return;
          }
          offered = true;
          set({
            batch: next,
            hasStagedArchive: true,
            hasEncodingReport: !!encodingReport,
            busy: null,
            stage: "export",
            error: null,
            note: `${reliquary ? (result.importerCompatible ? "Your deck is ready for the Reliquary. " : "The archive was verified. It is not marked ready to import. ") : ""}Saved the verified archive${saveHandle.name ? ` to ${saveHandle.name}` : ""}. Original bytes were not changed.${measured}${reviewNote} Original copies were removed from this browser after the archive was built. Files on your device were not deleted.`,
            auto: { ...get().auto, phase: "completed", ready: true, importReady: result.importerCompatible === true, exportFraction: 1, stage: "Export completed", termination: reliquary ? `${result.importerCompatible ? "Your deck is ready for the Reliquary." : "The archive was verified. It is not marked ready to import."}${measured}${reviewNote}` : `Archive saved${saveHandle.name ? ` to ${saveHandle.name}` : ""}.${measured}${reviewNote}` },
          });
          await persist(get());
          await releaseDeliveredOriginals(next.sources.map((source) => source.id)).catch(() => {});
          return;
        }
        offerStagedArchive(result, filename);
        retainedArchive = { blob: result.blob, filename, dispose: async () => {} };
        offered = true;
        const readyToImport = result.importerCompatible === true;
        const downloadNote = reliquary
          ? `${readyToImport ? "Your deck is ready for the Reliquary. Import this ZIP there. Card information can be added in the Reliquary." : "The archive was verified. It is not marked ready to import."} The browser chooses the download folder. This app cannot see that folder. The deck was not installed.${measured}${reviewNote} Original copies were removed from this browser after the archive was built. Files on your device were not deleted.`
          : imagePackage
          ? `The diagnostic archive is ready. It contains the corrected images and the review ledger, not the original photographs. Open review/index.json first. The browser chooses the download folder. This app cannot see that folder. Original copies were removed from this browser after the archive was built. Files on your device were not deleted.${measured}`
          : state.mode === "automatic"
          ? `Archive verified. The browser chooses the download folder. This app cannot see that folder. Original bytes were not changed.${measured}${reviewNote} Original copies were removed from this browser after the archive was built. Files on your device were not deleted.`
          : `Archive verified; browser download requested. Original bytes were not changed.${measured}${reviewNote}${reliquary ? " The deck was not installed." : ""} Original copies were removed from this browser after the archive was built. Files on your device were not deleted.`;
        set({ batch: next, hasStagedArchive: true, hasEncodingReport: !!encodingReport, busy: null, stage: "export", auto: get().mode === "automatic" ? { ...get().auto, phase: "completed", ready: true, importReady: readyToImport, exportFraction: 1, stage: "Export completed", termination: downloadNote } : get().auto, note: downloadNote });
        await persist(get());
        await releaseDeliveredOriginals(next.sources.map((source) => source.id)).catch(() => {});
      } catch (err) {
        if (gen === workspaceGeneration) set({
          busy: null,
          error: `${err instanceof Error ? err.message : "Execution failed."} The prepared plan was kept. Create export can be tried again without repeating boundary analysis.`,
          auto: get().mode === "automatic" && get().auto.phase === "exporting" ? { ...get().auto, phase: "ready", ready: !!get().batch.frozen, stage: "Export was not completed", exportFraction: 0 } : get().auto,
        });
      } finally {
        if (result && !offered) await result.stage.dispose().catch(() => {});
      }
    })();
    exportTask = job;
    try { await job; } finally { if (exportTask === job) { exportTask = null; exportAbort = null; } }
  },
  showPreview: () => {
    const { activeId, batch } = get();
    const plan = batch.frozen;
    const original = activeId ? originals.get(activeId) : undefined;
    const item = plan?.sources.find((source) => source.sourceId === activeId);
    if (!original?.raster || !item) {
      set({ error: "Freeze the plan, then preview. The preview is not stored and is not analyzed." });
      return;
    }
    const scale = item.outputScale ?? 1;
    previewRaster = resampleMaster({
      source: original.raster,
      inverseHomography: item.inverseHomography,
      canvas: item.canvas,
      mode: "preview",
      contour: item.contourPolicy === "preserve-contour" ? item.contour : null,
      content: item.outputPlacement ?? null,
      kernel: scale > 0 && scale < 1 / 1.75 ? "area" : "bilinear",
    });
    set({
      batch: {
        ...batch,
        instrumentation: { ...batch.instrumentation, previewResamples: telemetry.previewResamples },
      },
      note: "Ephemeral preview. It is not an input to analysis and it is not an export.",
    });
  },
  clearPreview: () => {
    previewRaster = null;
    set({ note: "Preview discarded." });
  },
  setVisionConsent: (consent) => {
    set({
      visionConsent: consent,
      note: consent
        ? "Grok may be asked for a geometric proposal. It does not run until you import, detect, or ask."
        : "Vision transmission is off. Photographs stay in this workspace.",
    });
  },
  setExpectation: (mode, count) => {
    const draft = get().draft;
    if (!draft) {
      set({ error: "Import an image before setting a boundary count." });
      return;
    }
    const parsed = parseBoundaryCount(mode, count);
    if (!parsed.ok) {
      set({ error: parsed.reason });
      return;
    }
    set({
      draft: { ...draft, expectation: parsed.expectation },
      batch: { ...get().batch, detectionFingerprint: null, frozen: null, exports: [] },
      error: null,
      note: `Expected boundaries: ${parsed.expectation.mode} ${parsed.expectation.count}. This changes the search. It does not invent edges. Run Auto Calibrate or analysis.`,
    });
  },
  selectBoundary: (id) => {
    const { draft, batch, activeId } = get();
    if (!draft) return;
    const boundary = draft.boundaries.find((item) => item.id === id);
    if (!boundary) return;
    const primaryId = primaryBoundary(draft).id;
    const anchor = activeId ? anchorFor(batch.anchors, activeId, id, primaryId) : undefined;
    const candidate = activeId ? latestCandidate(batch, activeId, id) : null;
    set({ activeBoundaryId: id, liveQuad: anchor?.quad ?? candidate?.corners ?? null, selectedCorner: -1 });
  },
  addBoundary: () => {
    const draft = get().draft;
    if (!draft) return;
    if (draft.boundaries.length >= 8) {
      set({ error: "Eight boundaries is the practical maximum. None was added." });
      return;
    }
    const boundary = blankBoundary(draft.boundaries.length + 1);
    boundary.id = `b${draft.boundaries.length + 1}_${Math.random().toString(36).slice(2, 6)}`;
    boundary.roles = ["supporting"];
    boundary.policy = "optional";
    boundary.cornerStatus = "empty";
    set({
      draft: { ...draft, boundaries: [...draft.boundaries, boundary] },
      activeBoundaryId: boundary.id,
      batch: { ...get().batch, detectionFingerprint: null, frozen: null, exports: [] },
      note: `${boundary.label} was added. It has no corners until it is measured or you place them. Nothing was invented.`,
    });
  },
  removeBoundary: (id) => {
    const draft = get().draft;
    if (!draft) return;
    if (draft.boundaries.length <= 1) {
      set({ error: "The last boundary cannot be removed." });
      return;
    }
    const boundaries = draft.boundaries.filter((item) => item.id !== id);
    if (!boundaries.some((item) => item.roles.includes("crop"))) boundaries[0] = { ...boundaries[0], roles: [...new Set([...boundaries[0].roles, "crop" as const])] };
    const active = get().activeBoundaryId === id ? boundaries[0].id : get().activeBoundaryId;
    set({
      draft: { ...draft, boundaries },
      activeBoundaryId: active,
      liveQuad: boundaries.find((item) => item.id === active)?.corners ?? null,
      batch: { ...get().batch, detectionFingerprint: null, frozen: null, exports: [] },
    });
  },
  renameBoundary: (id, label) => {
    const draft = get().draft;
    if (!draft) return;
    const name = label.trim();
    if (!name) return;
    set({
      draft: { ...draft, boundaries: draft.boundaries.map((item) => (item.id === id ? { ...item, label: name } : item)) },
    });
  },
  setBoundaryVisible: (id, visible) => {
    const draft = get().draft;
    if (!draft) return;
    set({
      draft: { ...draft, boundaries: draft.boundaries.map((item) => (item.id === id ? { ...item, visible } : item)) },
    });
  },
  setCropBoundary: (id) => {
    const draft = get().draft;
    if (!draft) return;
    const boundaries = draft.boundaries.map((item) => {
      const roles = item.roles.filter((role) => role !== "crop" && role !== "canvas");
      return item.id === id ? { ...item, roles: [...roles, "crop" as const, "canvas" as const] } : { ...item, roles };
    });
    set({
      draft: { ...draft, boundaries },
      batch: { ...get().batch, frozen: null, exports: [] },
      note: "The crop boundary changed. Run analysis before a strict release so every source is measured for that boundary. No image was resampled.",
    });
  },
  toggleLock: (key) => {
    const draft = get().draft;
    if (!draft) return;
    const boundary = boundaryById(draft, get().activeBoundaryId);
    const locks = { ...boundary.locks, [key]: !boundary.locks[key] };
    get().patchBoundary({ locks });
    set({ note: locks[key] ? `${key} is locked. Auto calibration will not change it.` : `${key} is unlocked.` });
  },
  autoCalibrate: async (scope) => {
    const gen = workspaceGeneration;
    const { draft, activeId, batch } = get();
    const referenceId = draft?.sourceReferenceId ?? batch.referenceSourceId ?? activeId;
    const original = referenceId ? await ensureDecoded(referenceId) : null;
    if (!draft || !original || !referenceId) {
      set({ error: "Import a reference image before auto calibration." });
      return;
    }
    if (scope === "boundaries") {
      let current = draft;
      for (let index = 0; index < current.boundaries.length; index++) {
        const item = current.boundaries[index];
        if (gen !== workspaceGeneration) return;
        set({ busy: `Calibrating ${item.label} ${index} of ${current.boundaries.length}` });
        const result = item.corners
          ? await autoCalibrateNeighborhood(original, { boundary: item, orientationTurns: current.orientationTurns }, { cancelled: () => gen !== workspaceGeneration })
          : await autoCalibrateReference(
              original,
              { boundary: item, orientationTurns: current.orientationTurns, proposal: null },
              { cancelled: () => gen !== workspaceGeneration },
            );
        if (gen !== workspaceGeneration || result.cancelled) return;
        const next = applyUnlocked(item, result);
        const locked = next.locks.anchors || !!anchorFor(batch.anchors, referenceId, item.id, current.boundaries[0]?.id ?? item.id)?.userAdjusted;
        if (!locked && result.detection.corners) {
          next.corners = result.detection.corners;
          next.cornerStatus = result.detection.confident ? "direct" : "uncertain";
        }
        current = { ...current, boundaries: current.boundaries.map((entry) => (entry.id === item.id ? next : entry)) };
        set({ busy: `Calibrating ${item.label} ${index + 1} of ${current.boundaries.length}` });
      }
      const committed = commit({ ...batch, frozen: null, exports: [], detectionFingerprint: null }, current);
      set({ busy: "Measuring the batch 0 of 100", draft: committed.draft, batch: committed.batch });
      const analyzed = await safeAnalyzeBatch(committed.batch, analysisPool(), 1, false, undefined, boundaryProgress("Measuring the batch", set, gen));
      if (!analyzed) return;
      if (gen !== workspaceGeneration) return;
      const active = current.boundaries.find((item) => item.id === get().activeBoundaryId) ?? current.boundaries[0];
      set({
        batch: analyzed.batch,
        draft: analyzed.revision ?? committed.draft,
        liveQuad: active?.corners ?? null,
        busy: null,
        stage: "calibrate",
        error: null,
        note: "Every registered boundary was calibrated on its own. Locked values were kept. Unsupported predictions were not stored as edges.",
      });
      await persist(get());
      return;
    }
    const boundary = boundaryById(draft, get().activeBoundaryId);
    const local = scope === "selected" && !!boundary.corners;
    set({ busy: local ? "Measuring this boundary" : "Reading the original for calibration", error: null });
    const result = await (local ? autoCalibrateNeighborhood : autoCalibrateReference)(
      original,
      { boundary, orientationTurns: draft.orientationTurns, proposal: null },
      {
        cancelled: () => gen !== workspaceGeneration,
        onProgress: (done, total) => {
          if (gen === workspaceGeneration) set({ busy: `Trying detection settings ${done} of ${total}` });
        },
      },
    );
    if (gen !== workspaceGeneration || result.cancelled) return;
    const nextBoundary = applyUnlocked(boundary, result);
    const lockedAnchors = nextBoundary.locks.anchors || !!anchorFor(batch.anchors, referenceId, boundary.id, primaryBoundary(draft).id)?.userAdjusted;
    if (!lockedAnchors && result.detection.corners) {
      nextBoundary.corners = result.detection.corners;
      nextBoundary.cornerStatus = result.detection.confident ? "direct" : "uncertain";
    }
    const nextDraft = { ...draft, boundaries: draft.boundaries.map((item) => (item.id === boundary.id ? nextBoundary : item)) };
    const anchors = { ...batch.anchors };
    if (!lockedAnchors && result.detection.corners) {
      anchors[anchorKey(referenceId, boundary.id)] = { quad: result.detection.corners, confirmed: false, userAdjusted: false };
    }
    const committed = commit({ ...batch, anchors, frozen: null, exports: [], detectionFingerprint: null }, nextDraft);
    let analyzed: Awaited<ReturnType<typeof analyzeBatch>> | null = null;
    if (scope === "all") {
      set({ busy: "Measuring the batch 0 of 100", draft: committed.draft, batch: committed.batch });
      analyzed = await safeAnalyzeBatch(committed.batch, analysisPool(), 1, false, undefined, boundaryProgress("Measuring the batch", set, gen));
      if (!analyzed) return;
      if (gen !== workspaceGeneration) return;
    }
    const qualityNote = `Auto calibration ran ${result.trials.length} measured trials in ${result.elapsedMs} ms. Baseline quality ${result.baselineQuality.toFixed(3)}, chosen ${result.chosenQuality.toFixed(3)}. ${result.keptBaseline ? "Previous settings scored higher and were kept." : "A measured candidate replaced the previous settings."} ${result.searched ? "Settings were searched, not preset." : "Locked parameters were not searched."}`;
    set({
      batch: analyzed?.batch ?? committed.batch,
      draft: analyzed?.revision ?? committed.draft,
      liveQuad: !lockedAnchors && result.detection.corners ? result.detection.corners : get().liveQuad,
      busy: null,
      stage: "calibrate",
      error: null,
      note: [qualityNote, ...result.warnings, "Crop offsets, output size, pass count, and confirmation were not changed."].filter(Boolean).join(" "),
    });
    await persist(get());
  },
  undoCalibration: () => {
    const { batch, draft } = get();
    const parent = draft?.parentId ? batch.revisions.find((item) => item.id === draft.parentId && item.profileId === draft.profileId) : undefined;
    if (!parent) {
      set({ error: "There is no earlier revision of this profile." });
      return;
    }
    set({
      draft: { ...structuredClone(parent), layers: batch.composition ?? parent.layers },
      batch: { ...batch, activeRevisionId: parent.id, frozen: null, exports: [], detectionFingerprint: null, geometryFingerprint: null },
      note: "Restored the previous revision of this profile. Other profiles were not changed.",
    });
    void persist(get());
  },
  resetCalibration: () => {
    const { batch, draft } = get();
    if (!draft && !batch.sources.length) return;
    const fresh = createRevision(draft?.sourceReferenceId ?? batch.referenceSourceId, draft);
    const committed = commit(
      { ...batch, anchors: {}, frozen: null, exports: [], detectionFingerprint: null, geometryFingerprint: null, phase: "calibrate" },
      fresh,
    );
    set({
      batch: committed.batch,
      draft: committed.draft,
      liveQuad: null,
      activeBoundaryId: committed.draft.boundaries[0]?.id ?? null,
      error: null,
      note: "Calibration settings returned to defaults. Uploads remain. This is not Start Over.",
    });
    void persist(get());
  },
  requestReset: () => {
    const { batch, draft } = get();
    const empty = !batch.sources.length && !batch.evidence.length && !batch.frozen && !draft;
    if (empty) {
      void get().resetWorkspace();
      return;
    }
    set({ resetPrompt: true });
  },
  cancelReset: () => set({ resetPrompt: false, note: "Reset cancelled. The workspace was not changed." }),
  resetWorkspace: async () => {
    if (resetting) return;
    workspaceGeneration += 1;
    autoSerial += 1;
    const gen = workspaceGeneration;
    set({ busy: "Clearing the workspace", resetPrompt: false, error: null });
    resetting = true;
    analysisAbort.abort(new DOMException("Workspace reset", "AbortError"));
    exportAbort?.abort(new DOMException("Workspace reset", "AbortError"));
    if (exportTask) await exportTask.catch(() => {});
    for (const cleanup of [...offeredArchives.values()]) await cleanup().catch(() => {});
    if (retainedArchive) { await retainedArchive.dispose().catch(() => {}); retainedArchive = null; }
    encodingReport = null;
    carriedDeckAbout = null;
    void sessionDelete("deck-about");
    saveHandle = null;
    decoding.clear();
    decodedOrder.length = 0;
    activePhotoId = null;
    originals.clear();
    previews.clear();
    previewWait.length = 0;
    visionCache.clear();
    previewRaster = null;
    clearBitmapCache();
    try {
      await deleteWorkspaceStorage();
      await clearPrivateArchives();
    } catch (err) {
      if (gen !== workspaceGeneration) return;
      resetting = false;
      set({
        busy: null,
        error: `The workspace could not be cleared${err instanceof Error ? `: ${err.message}` : ""}. It was not marked empty. Try Start Over again.`,
      });
      return;
    }
    if (gen !== workspaceGeneration) return;
    resetting = false;
    set({
      batch: emptyBatch(),
      hasStagedArchive: false,
      hasEncodingReport: false,
      visionConsent: false,
      draft: null,
      stage: "import",
      activeId: null,
      activeBoundaryId: null,
      liveQuad: null,
      mode: "automatic",
      auto: emptyAuto(),
      outputPolicy: diagnosticOutputPolicy(),
      destinationName: null,
      opacity: 0.9,
      tool: "corners",
      selectedCorner: 0,
      busy: null,
      error: null,
      resetPrompt: false,
      note: "Workspace cleared. Uploaded copies, calibration, analysis, and staged results are gone. Files on your device and earlier downloads were not deleted.",
    });
  },
}));

async function applyKeptFinish(batch: BatchState): Promise<void> {
  const owned = !analysisRunning;
  analysisRunning = true;
  if (analysisAbort.signal.aborted) analysisAbort = new AbortController();
  const mode = useScriptorium.getState().mode;
  useScriptorium.setState({ busy: "Keeping every photograph", error: null });
  try {
    const result = await finishKeepingEveryPhotograph({
      batch,
      rasters: analysisPool(),
      signal: analysisAbort.signal,
      outputPolicy: useScriptorium.getState().outputPolicy,
    });
    const draft = activeRevision(result.batch) ?? useScriptorium.getState().draft;
    const ready = result.decision !== "hold";
    const previous = useScriptorium.getState().auto;
    const unresolved = [...new Set(exceptionGroups(result.batch).flatMap((group) => group.sourceIds))];
    useScriptorium.setState({
      batch: result.batch,
      draft,
      busy: null,
      error: null,
      note: result.reason,
      stage: ready ? "export" : "review",
      auto: mode === "automatic"
        ? {
            ...previous,
            phase: ready ? "ready" : "awaiting",
            ready,
            stage: ready ? "Ready to export" : "Needs attention",
            termination: result.reason,
            unresolved: unresolved.length,
            recovering: unresolved,
            omitted: previous.omitted,
            finishedAt: new Date().toISOString(),
          }
        : previous,
    });
    await persist(useScriptorium.getState());
  } catch (err) {
    const aborted = analysisAbort.signal.aborted || (err instanceof Error && err.name === "AbortError");
    useScriptorium.setState({ busy: null, error: aborted ? null : err instanceof Error ? err.message : "Could not finish the collection." });
  } finally {
    if (owned) analysisRunning = false;
  }
}

async function applyMeasuredFinish(batch: BatchState): Promise<void> {
  const owned = !analysisRunning;
  analysisRunning = true;
  if (analysisAbort.signal.aborted) analysisAbort = new AbortController();
  const mode = useScriptorium.getState().mode;
  useScriptorium.setState({ busy: "Checking strong outlines", error: null });
  try {
    const result = await finishMeasuredCollection({
      batch,
      rasters: analysisPool(),
      signal: analysisAbort.signal,
      outputPolicy: useScriptorium.getState().outputPolicy,
    });
    const draft = activeRevision(result.batch) ?? useScriptorium.getState().draft;
    const ready = result.decision !== "hold";
    const previous = useScriptorium.getState().auto;
    const unresolved = [...new Set(exceptionGroups(result.batch).flatMap((group) => group.sourceIds))];
    useScriptorium.setState({
      batch: result.batch,
      draft,
      busy: null,
      error: null,
      note: result.reason,
      stage: ready ? "export" : "review",
      auto: mode === "automatic"
        ? {
            ...previous,
            phase: ready ? "ready" : "awaiting",
            ready,
            stage: ready ? "Ready to export" : "Needs attention",
            termination: result.reason,
            unresolved: unresolved.length,
            recovering: unresolved,
            finishedAt: new Date().toISOString(),
          }
        : previous,
    });
    await persist(useScriptorium.getState());
  } catch (err) {
    const aborted = analysisAbort.signal.aborted || (err instanceof Error && err.name === "AbortError");
    useScriptorium.setState({ busy: null, error: aborted ? null : err instanceof Error ? err.message : "Could not finish the collection." });
  } finally {
    if (owned) analysisRunning = false;
  }
}

async function runAutomaticPrepare(): Promise<void> {
  if (resetting || autoRunning || analysisRunning) return;
  const state = useScriptorium.getState();
  if (state.mode !== "automatic") return;
  const blocked = incompatibleAutomatic(state.batch);
  if (blocked) {
    useScriptorium.setState({ error: blocked, busy: null, auto: { ...state.auto, phase: "awaiting", termination: blocked, stage: "Needs attention" } });
    await persist(useScriptorium.getState());
    return;
  }
  const serial = ++autoSerial;
  const gen = workspaceGeneration;
  const ticket = { generation: gen, serial };
  autoRunning = true;
  analysisRunning = true;
  if (analysisAbort.signal.aborted) analysisAbort = new AbortController();
  const signal = analysisAbort.signal;
  try {
    const policy = forgeOutputPolicy({ sources: state.batch.sources, stem: state.batch.archiveStem ?? null });
    useScriptorium.setState({ outputPolicy: policy });
    const result = await prepareAutomatically({
      batch: useScriptorium.getState().batch,
      rasters: analysisPool(),
      signal,
      assertCurrent: () => {
        if (!shouldApplyAutomaticResult(ticket, { generation: workspaceGeneration, serial: autoSerial })) {
          const error = new Error("Stale automatic preparation.");
          error.name = "AbortError";
          throw error;
        }
      },
      maxPasses: 5,
      interventions: useScriptorium.getState().auto.interventions,
      omitted: useScriptorium.getState().auto.omitted,
      outputPolicy: policy,
      bestEffort: true,
      vision: { enabled: false },
      onProgress: async (metrics, batch) => {
        if (!shouldApplyAutomaticResult(ticket, { generation: workspaceGeneration, serial: autoSerial })) return;
        const draft = activeRevision(batch) ?? useScriptorium.getState().draft;
        const measured = Math.min(metrics.imported, Math.max(metrics.examined, metrics.analyzed, metrics.sourceCursor));
        useScriptorium.setState({
          auto: metrics,
          batch,
          draft,
          busy: metrics.imported ? `Measuring ${measured} of ${metrics.imported} photographs` : "Measuring photographs",
        });
        // Persist on stage changes and at most every 2s. A full ledger write on every tick was the main stall.
        const now = Date.now();
        const stageKey = `${metrics.prepStage}:${Math.floor(metrics.stageFraction * 10)}`;
        if (now - lastAutoPersist.t >= 2000 || lastAutoPersist.stage !== stageKey) {
          lastAutoPersist = { t: now, stage: stageKey };
          await persist(useScriptorium.getState());
        }
      },
    });
    if (!shouldApplyAutomaticResult(ticket, { generation: workspaceGeneration, serial: autoSerial })) return;
    const draft = activeRevision(result.batch) ?? useScriptorium.getState().draft;
    const activeId = result.metrics.representativeId ?? useScriptorium.getState().activeId;
    const boundaryId = draft ? primaryBoundary(draft).id : null;
    useScriptorium.setState({
      batch: result.batch,
      draft,
      auto: result.metrics,
      activeId,
      activeBoundaryId: boundaryId,
      liveQuad: activeId && boundaryId ? latestCandidate(result.batch, activeId, boundaryId)?.corners ?? null : null,
      busy: null,
      stage: result.metrics.phase === "ready" ? "export" : "review",
      error: result.metrics.phase === "awaiting" ? null : null,
      note: result.metrics.termination,
    });
    await persist(useScriptorium.getState());
    if (result.metrics.phase === "ready" && result.batch.frozen) {
      await useScriptorium.getState().exportAutomatic();
    }
  } catch (err) {
    if (!shouldApplyAutomaticResult(ticket, { generation: workspaceGeneration, serial: autoSerial })) return;
    const aborted = signal.aborted || (err instanceof Error && err.name === "AbortError");
    useScriptorium.setState({
      busy: null,
      error: aborted ? null : err instanceof Error ? err.message : "Automatic preparation stopped.",
      auto: {
        ...useScriptorium.getState().auto,
        phase: aborted ? "cancelled" : "awaiting",
        stage: aborted ? "Cancelled" : "Needs attention",
        termination: aborted ? "Cancelled. No archive was created." : err instanceof Error ? err.message : "Automatic preparation stopped.",
        finishedAt: new Date().toISOString(),
      },
    });
    await persist(useScriptorium.getState());
  } finally {
    autoRunning = false;
    analysisRunning = false;
  }
}

async function safeAnalyzeBatch(...args: Parameters<typeof analyzeBatch>): Promise<Awaited<ReturnType<typeof analyzeBatch>> | null> {
  const gen = workspaceGeneration;
  if (analysisRunning || resetting) {
    if (!resetting) useScriptorium.setState({ error: "An analysis is already running." });
    return null;
  }
  analysisRunning = true;
  try { return await analyzeBatch(...args); }
  catch (err) { if (gen === workspaceGeneration) useScriptorium.setState({ busy: null, error: err instanceof Error ? err.message : "Analysis failed." }); return null; }
  finally { analysisRunning = false; }
}

// The active photo can change through selection, restoration, import or profile review.
useScriptorium.subscribe((state, previous) => {
  if (resetting || state.activeId === previous.activeId) return;
  activePhotoId = state.activeId;
  if (state.activeId) {
    const id = state.activeId;
    const gen = workspaceGeneration;
    void ensureDecoded(id).catch(err => {
      if (gen === workspaceGeneration && useScriptorium.getState().activeId === id) useScriptorium.setState({ error: err instanceof Error ? err.message : "Could not open source." });
    });
  }
});

let remeasureSerial = 0;

function remeasureNow(set: (partial: Partial<WorkState>) => void, get: () => WorkState) {
  const { batch, draft } = get();
  if (!draft) return;
  const gen = workspaceGeneration;
  const token = ++remeasureSerial;
  const committed = commit(batch, draft);
  set({ batch: committed.batch, draft: committed.draft, error: null });
  void (async () => {
    const measured = new Map<string, { candidates: import("./types.ts").Candidate[]; evidence: import("./types.ts").Evidence[] }>();
    for (const source of committed.batch.sources) {
      if (gen !== workspaceGeneration || token !== remeasureSerial) return;
      try {
        const raster = await ensureDecoded(source.id);
        if (!raster) continue;
        measured.set(source.id, remeasureSource(committed.batch, source, raster));
      } catch {
        // Leave this photograph unmeasured. A valid earlier record is kept.
      } finally {
        if (source.id !== activePhotoId) {
          const item = originals.get(source.id);
          if (item) item.raster = null;
        }
      }
    }
    if (gen !== workspaceGeneration || token !== remeasureSerial) return;
    const next = applyRemeasure(committed.batch, measured);
    const current = get();
    set({
      batch: next,
      draft: current.draft?.id === committed.draft.id ? committed.draft : current.draft,
      error: null,
    });
    void persist(get());
  })();
}

function sampleMean(raster: Raster, x: number, y: number, radius: number) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let yy = Math.round(y) - radius; yy <= Math.round(y) + radius; yy++) {
    if (yy < 0 || yy >= raster.height) continue;
    for (let xx = Math.round(x) - radius; xx <= Math.round(x) + radius; xx++) {
      if (xx < 0 || xx >= raster.width) continue;
      const o = (yy * raster.width + xx) * 4;
      r += raster.data[o];
      g += raster.data[o + 1];
      b += raster.data[o + 2];
      n++;
    }
  }
  if (!n) return null;
  return { r: r / n, g: g / n, b: b / n };
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

function offerStagedArchive(result: BatchExportResult, filename: string) {
  const url = URL.createObjectURL(result.blob);
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    URL.revokeObjectURL(url);
    await result.stage.dispose();
    cleaned = true; offeredArchives.delete(url);
  };
  offeredArchives.set(url, cleanup);
  try {
    const link = document.createElement("a");
    link.href = url; link.download = filename; link.click();
    // Browser does not report when its save finishes. Keep private file backing until the
    // user resets / reloads; do not delete a large archive while download may still read it.
  } catch (err) { void cleanup().catch(() => {}); throw err; }
}

export function detectionStale(batch: BatchState, draft: CalibrationRevision | null): boolean {
  if (!batch.detectionFingerprint) return true;
  const rev = draft ?? activeRevision(batch);
  if (!rev) return true;
  const revisions = batch.revisions.some((item) => item.id === rev.id)
    ? batch.revisions.map((item) => (item.id === rev.id ? rev : item))
    : [...batch.revisions, rev];
  return batchDetectionFingerprint({ ...batch, revisions, activeRevisionId: rev.id }) !== batch.detectionFingerprint;
}

export function geometryStale(batch: BatchState, draft: CalibrationRevision | null): boolean {
  if (!batch.geometryFingerprint) return true;
  const rev = draft ?? activeRevision(batch);
  if (!rev) return true;
  const revisions = batch.revisions.some((item) => item.id === rev.id)
    ? batch.revisions.map((item) => (item.id === rev.id ? rev : item))
    : [...batch.revisions, rev];
  return batchGeometryFingerprint({ ...batch, revisions, activeRevisionId: rev.id }) !== batch.geometryFingerprint;
}
