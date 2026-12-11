import { create } from "zustand";
import { thumbnailJpeg, decodeOriginal, rasterToPng, verifyPng } from "./decode.ts";
import { attachExports, executeFrozenPlan } from "./execute.ts";
import { applyOrientation, exifForViewTurns, ORIENTATION_PIPELINE, restoredGeometryIsStale, sha256Hex, sourceId, zipStore } from "./io.ts";
import { viewToCanonical } from "./geometry.ts";
import { defaultQuad, measureEdges, snapQuadToRidges } from "./detect.ts";
import {
  activeRevision,
  analyzeBatch,
  createRevision,
  detectionFingerprint,
  emptyBatch,
  geometryFingerprint,
  knownAspect,
  latestCandidate,
  primaryBoundary,
  remeasureBatch,
  suggestAspect,
  tryFreeze,
} from "./plan.ts";
import { resampleMaster, telemetry } from "./resample.ts";
import { sessionGet, sessionSet } from "./session.ts";
import type { Anchor, BatchState, BoundaryDef, CalibrationRevision, Quad, Raster } from "./types.ts";
import { PROMPT_VERSION, VISION_MODEL } from "./types.ts";
import { proposeBoundary, visionAvailability } from "./vision.ts";
import { parseVisionProposal } from "./vision-validate.ts";

export type Stage = "import" | "calibrate" | "analyze" | "review" | "finalize" | "export";

type Original = { bytes: ArrayBuffer; raster: Raster; filename: string };

const originals = new Map<string, Original>();
const visionCache = new Map<string, string>();
let previewRaster: Raster | null = null;

export function getOriginal(id: string): Original | undefined {
  return originals.get(id);
}

export function getPreviewRaster(): Raster | null {
  return previewRaster;
}

type Persisted = {
  batch: BatchState;
  draft: CalibrationRevision | null;
  activeId: string | null;
  stage: Stage;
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
  liveQuad: Quad | null;
  restored: boolean;
  boot: () => Promise<void>;
  setStage: (stage: Stage) => void;
  setOpacity: (opacity: number) => void;
  setTool: (tool: WorkState["tool"]) => void;
  selectSource: (id: string) => void;
  importFiles: (files: File[]) => Promise<void>;
  patchBoundary: (partial: Partial<BoundaryDef>) => void;
  setKnownRatio: (width: number, height: number) => void;
  acceptEstimate: () => void;
  setLongEdge: (px: number) => void;
  rotateLabels: () => void;
  rotateView: (direction: "cw" | "ccw" | "reset") => void;
  redetect: () => Promise<void>;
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
  freeze: (decision: "strict" | "best-effort") => void;
  execute: () => Promise<void>;
  showPreview: () => void;
  clearPreview: () => void;
};

function cloneRev(rev: CalibrationRevision): CalibrationRevision {
  return structuredClone(rev);
}

function commit(batch: BatchState, draft: CalibrationRevision): { batch: BatchState; draft: CalibrationRevision } {
  const snapshot = cloneRev(draft);
  snapshot.version = batch.revisions.length + 1;
  snapshot.parentId = batch.revisions.at(-1)?.id ?? null;
  snapshot.id = `cal_${snapshot.version}_${Math.random().toString(36).slice(2, 7)}`;
  snapshot.createdAt = new Date().toISOString();
  return {
    batch: { ...batch, revisions: [...batch.revisions, snapshot], activeRevisionId: snapshot.id },
    draft: cloneRev(snapshot),
  };
}

async function persist(state: Pick<WorkState, "batch" | "draft" | "activeId" | "stage">) {
  const payload: Persisted = {
    batch: state.batch,
    draft: state.draft,
    activeId: state.activeId,
    stage: state.stage,
  };
  try {
    await sessionSet("ledger", payload);
  } catch {
    /* session storage is optional; the in-memory ledger still works */
  }
}

function rasters(): Map<string, Raster> {
  return new Map([...originals.entries()].map(([id, value]) => [id, value.raster]));
}

async function localizeExtent(
  id: string,
  set: (partial: Partial<WorkState> | ((state: WorkState) => Partial<WorkState>)) => void,
  get: () => WorkState,
): Promise<{ quad: Quad | null; detail: string | null }> {
  const original = originals.get(id);
  const source = get().batch.sources.find((item) => item.id === id);
  if (!original || !source) return { quad: null, detail: null };
  if (get().visionConfigured === false) {
    return { quad: null, detail: "Grok vision is not available. The in-browser boundary fit is running instead." };
  }
  const turns = source.viewTurns ?? 0;
  const raster = turns ? applyOrientation(original.raster, exifForViewTurns(turns)).raster : original.raster;
  set({ busy: "Locating the photographed object" });
  try {
    const imageBase64 = await thumbnailJpeg(raster);
    const result = await proposeBoundary({ data: { imageBase64, width: raster.width, height: raster.height } });
    if (!result.ok) {
      set({ visionConfigured: result.error.includes("not configured") ? false : get().visionConfigured });
      return { quad: null, detail: result.error };
    }
    set({ visionConfigured: true });
    const parsed = parseVisionProposal(result.text, raster.width, raster.height);
    if (!parsed.ok) return { quad: null, detail: parsed.reason };
    const quad = turns
      ? (parsed.corners.map((point) => viewToCanonical(point, original.raster.width, original.raster.height, turns)) as Quad)
      : parsed.corners;
    return { quad, detail: null };
  } catch (err) {
    return { quad: null, detail: err instanceof Error ? err.message : "The vision request failed." };
  }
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
  liveQuad: null,
  restored: false,
  boot: async () => {
    const visionPromise = visionAvailability()
      .then((availability) => availability)
      .catch(() => null);
    try {
      const saved = await sessionGet<Persisted>("ledger");
      if (!saved?.batch) {
        set({ restored: true });
      } else {
      const decodedById = new Map<string, Awaited<ReturnType<typeof decodeOriginal>>>();
      for (const source of saved.batch.sources) {
        const bytes = await sessionGet<ArrayBuffer>(`bytes:${source.id}`);
        if (!bytes) continue;
        const decoded = await decodeOriginal(bytes);
        decodedById.set(source.id, decoded);
        originals.set(source.id, { bytes, raster: decoded.raster, filename: source.filename });
      }
      const present = [];
      let dropped = false;
      const anchors = { ...saved.batch.anchors };
      const droppedIds = new Set<string>();
      for (const source of saved.batch.sources) {
        const decoded = decodedById.get(source.id);
        if (!decoded) continue;
        const stale = restoredGeometryIsStale(source, decoded.raster);
        if (stale) {
          dropped = true;
          droppedIds.add(source.id);
          delete anchors[source.id];
        }
        present.push({
          ...source,
          width: decoded.raster.width,
          height: decoded.raster.height,
          exifOrientation: decoded.exifOrientation,
          orientationMapping: decoded.orientationMapping,
          viewTurns: stale ? 0 : (source.viewTurns ?? 0),
          orientationPipeline: ORIENTATION_PIPELINE,
        });
      }
      set({
        batch: {
          ...saved.batch,
          sources: present,
          anchors,
          evidence: dropped ? saved.batch.evidence.filter((item) => !droppedIds.has(item.sourceId)) : saved.batch.evidence,
          candidates: dropped ? saved.batch.candidates.filter((item) => !droppedIds.has(item.sourceId)) : saved.batch.candidates,
          frozen: dropped ? null : saved.batch.frozen,
          exports: dropped ? [] : saved.batch.exports,
          detectionFingerprint: dropped ? null : saved.batch.detectionFingerprint,
        },
        draft: saved.draft,
        activeId: present.some((source) => source.id === saved.activeId) ? saved.activeId : (present[0]?.id ?? null),
        stage: present.length ? saved.stage : "import",
        restored: true,
        note: dropped
          ? "Saved corners were cleared because the orientation frame changed. Detect the boundary again. Original bytes were not modified."
          : present.length
            ? "Session restored from this browser. Original bytes were not modified."
            : null,
      });
      }
    } catch {
      set({ restored: true, error: "The saved session could not be read. You can import again." });
    }
    const availability = await visionPromise;
    if (!availability) {
      set({ visionConfigured: false });
      return;
    }
    const working = availability.working === true;
    const current = get().note;
    set({
      visionConfigured: working,
      note:
        availability.configured && !working
          ? current
            ? `${current} ${availability.detail}`
            : availability.detail
          : current,
    });
  },
  setStage: (stage) => set({ stage }),
  setOpacity: (opacity) => set({ opacity }),
  setTool: (tool) => set({ tool }),
  selectSource: (id) => {
    const candidate = latestCandidate(get().batch, id);
    set({ activeId: id, liveQuad: candidate?.corners ? structuredClone(candidate.corners) : get().batch.anchors[id]?.quad ?? null });
  },
  importFiles: async (files) => {
    set({ busy: "Reading originals", error: null });
    const state = get();
    let batch = state.batch;
    let draft = state.draft ?? createRevision(null, null);
    const errors: string[] = [];
    let firstNew: string | null = null;
    for (const file of files) {
      try {
        const bytes = await file.arrayBuffer();
        const sha = await sha256Hex(bytes);
        const decoded = await decodeOriginal(bytes);
        const id = sourceId(sha, batch.sources.length + 1);
        originals.set(id, { bytes, raster: decoded.raster, filename: file.name });
        await sessionSet(`bytes:${id}`, bytes);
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
            },
          ],
          referenceSourceId: batch.referenceSourceId ?? id,
        };
        if (!draft.sourceReferenceId) draft = { ...draft, sourceReferenceId: id };
        firstNew ??= id;
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : "could not be read"}`);
      }
    }
    if (!batch.sources.length) {
      set({ busy: null, error: errors.join(" ") || "No images were imported." });
      return;
    }
    const committed = commit(batch, draft);
    const referenceId = committed.batch.referenceSourceId;
    const proposals = new Map<string, Quad | null>();
    let visionDetail: string | null = null;
    let visionCalls = 0;
    if (referenceId && get().visionConfigured !== false) {
      const located = await localizeExtent(referenceId, set, get);
      visionDetail = located.detail;
      if (located.quad) {
        proposals.set(referenceId, located.quad);
        visionCalls = 1;
      }
    }
    set({ busy: "Measuring boundaries", draft: committed.draft });
    const analyzed = analyzeBatch(committed.batch, rasters(), committed.batch.passesRequested || 1, committed.batch.earlyStop, proposals);
    if (visionCalls) {
      analyzed.batch.instrumentation.aiCalls += visionCalls;
    }
    const activeId = firstNew ?? get().activeId ?? analyzed.batch.sources[0]?.id ?? null;
    const corners = activeId ? latestCandidate(analyzed.batch, activeId)?.corners ?? null : null;
    const confident = activeId ? analyzed.batch.evidence.filter((item) => item.sourceId === activeId).at(-1)?.confident : false;
    set({
      batch: analyzed.batch,
      draft: committed.draft,
      activeId,
      liveQuad: corners,
      stage: "calibrate",
      busy: null,
      error: errors.length ? errors.join(" ") : null,
      note: [
        `Imported ${files.length - errors.length} original${files.length - errors.length === 1 ? "" : "s"}. Hashes are stored. No corrected image was written.`,
        confident ? "A boundary was measured. It is not confirmed until you confirm it." : "The automatic boundary is uncertain. Move the anchors or detect again.",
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
    const boundary = { ...primaryBoundary(draft), ...partial };
    const next = { ...draft, boundaries: draft.boundaries.map((item) => (item.id === boundary.id ? boundary : item)) };
    const detectionTouch = ["sensitivity", "colorTolerance", "insideSamples", "outsideSamples"].some((key) => key in partial);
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
  setKnownRatio: (width, height) => {
    const draft = get().draft;
    if (!draft) return;
    set({ draft: { ...draft, aspect: { ...knownAspect(width, height), longEdgePx: draft.aspect.longEdgePx } } });
    remeasureNow(set, get);
  },
  acceptEstimate: () => {
    const { draft, activeId, batch } = get();
    const original = activeId ? originals.get(activeId) : undefined;
    const corners = activeId ? (batch.anchors[activeId]?.quad ?? latestCandidate(batch, activeId)?.corners) : null;
    if (!draft || !original || !corners) {
      set({ error: "Estimate needs a quadrilateral on the current image." });
      return;
    }
    const aspect = suggestAspect(original.raster, corners);
    aspect.longEdgePx = draft.aspect.longEdgePx;
    set({ draft: { ...draft, aspect } });
    remeasureNow(set, get);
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
  redetect: async () => {
    const state = get();
    if (!state.activeId || !state.draft) return;
    const anchors = { ...state.batch.anchors };
    delete anchors[state.activeId];
    const committed = commit({ ...state.batch, anchors, frozen: null, exports: [], detectionFingerprint: null }, state.draft);
    set({ batch: committed.batch, draft: committed.draft, busy: "Detecting the boundary again", error: null });
    const proposals = new Map<string, Quad | null>();
    const located = await localizeExtent(state.activeId, set, get);
    if (located.quad) proposals.set(state.activeId, located.quad);
    const analyzed = analyzeBatch(get().batch, rasters(), 1, false, proposals);
    if (located.quad) analyzed.batch.instrumentation.aiCalls += 1;
    const corners = latestCandidate(analyzed.batch, state.activeId)?.corners ?? null;
    const evidence = analyzed.batch.evidence.filter((item) => item.sourceId === state.activeId).at(-1);
    set({
      batch: analyzed.batch,
      draft: committed.draft,
      liveQuad: corners,
      busy: null,
      stage: "calibrate",
      note: [evidence?.warnings[0], located.detail, "Automatic detection replaced the previous anchors. It is not a confirmation."]
        .filter(Boolean)
        .join(" "),
    });
    await persist(get());
  },
  placeQuad: () => {
    const { activeId, draft } = get();
    const original = activeId ? originals.get(activeId) : undefined;
    if (!activeId || !original || !draft) return;
    const quad = defaultQuad(original.raster.width, original.raster.height, draft.orientationTurns);
    const anchors = { ...get().batch.anchors, [activeId]: { quad, confirmed: false, userAdjusted: true } satisfies Anchor };
    set({ batch: { ...get().batch, anchors, frozen: null }, liveQuad: quad, selectedCorner: 0, note: "Starter quadrilateral. It is not a detection until you snap or run analysis." });
  },
  confirmCorners: () => {
    const { activeId, batch, liveQuad } = get();
    if (!activeId || !liveQuad) return;
    const anchors = {
      ...batch.anchors,
      [activeId]: { quad: liveQuad, confirmed: true, userAdjusted: true },
    };
    set({ batch: { ...batch, anchors } });
    remeasureNow(set, get);
  },
  moveCorner: (index, point, commitMove) => {
    const { activeId, batch, liveQuad } = get();
    const base = liveQuad ?? (activeId ? latestCandidate(batch, activeId)?.corners : null);
    if (!activeId || !base) return;
    const quad = base.map((corner, i) => (i === index ? { x: point.x, y: point.y } : { ...corner })) as Quad;
    set({ liveQuad: quad, selectedCorner: index });
    if (!commitMove) return;
    const anchors = { ...batch.anchors, [activeId]: { quad, confirmed: true, userAdjusted: true } };
    set({ batch: { ...get().batch, anchors } });
    remeasureNow(set, get);
  },
  snapToEdges: () => {
    const { activeId, draft, liveQuad, batch } = get();
    const original = activeId ? originals.get(activeId) : undefined;
    const quad = liveQuad ?? (activeId ? latestCandidate(batch, activeId)?.corners : null);
    if (!activeId || !original || !draft || !quad) return;
    const snapped = snapQuadToRidges(original.raster, quad, primaryBoundary(draft).sensitivity) ?? quad;
    const measured = measureEdges(original.raster, snapped, primaryBoundary(draft).sensitivity);
    const support = measured.support.reduce((sum, value) => sum + value, 0) / 4;
    if (support < 0.2) {
      set({ error: "No strong edge was found near the anchors. They were left where they are." });
      return;
    }
    const anchors = { ...batch.anchors, [activeId]: { quad: snapped, confirmed: false, userAdjusted: true } };
    set({
      liveQuad: snapped,
      batch: { ...batch, anchors, frozen: null },
      error: null,
      note: "Anchors moved onto nearby ridges. That is not a confirmation, and it did not rewrite the photograph.",
    });
    remeasureNow(set, get);
  },
  addSample: (which, point) => {
    const { activeId, draft } = get();
    const original = activeId ? originals.get(activeId) : undefined;
    if (!original || !draft) return;
    const patch = sampleMean(original.raster, point.x, point.y, 2);
    if (!patch) return;
    const boundary = primaryBoundary(draft);
    const sample = { id: `s_${Math.random().toString(36).slice(2, 7)}`, ...patch, x: point.x, y: point.y, patch: 2 };
    const key = which === "inside" ? "insideSamples" : "outsideSamples";
    get().patchBoundary({ [key]: [...boundary[key], sample] });
    set({ batch: { ...get().batch, detectionFingerprint: null }, note: "Sample stored. Run analysis to use it. Opacity is display-only." });
  },
  removeSample: (which, id) => {
    const draft = get().draft;
    if (!draft) return;
    const boundary = primaryBoundary(draft);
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
    if (!state.draft || !state.batch.sources.length) return;
    set({ busy: "Analyzing originals", error: null });
    const committed = commit(state.batch, state.draft);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const analyzed = analyzeBatch(committed.batch, rasters(), committed.batch.passesRequested || 1, committed.batch.earlyStop);
    const corners = state.activeId ? latestCandidate(analyzed.batch, state.activeId)?.corners ?? null : null;
    set({
      batch: analyzed.batch,
      draft: committed.draft,
      liveQuad: corners,
      stage: "review",
      busy: null,
      note: analyzed.stopReport ?? `Completed ${analyzed.passesRun} analysis pass${analyzed.passesRun === 1 ? "" : "es"}. No output image was written.`,
    });
    await persist(get());
  },
  exclude: (id, excluded) => {
    const exclusions = get().batch.exclusions.filter((item) => item !== id);
    if (excluded) exclusions.push(id);
    set({ batch: { ...get().batch, exclusions, frozen: null, exports: [] } });
  },
  askVision: async () => {
    const { activeId, draft } = get();
    const original = activeId ? originals.get(activeId) : undefined;
    if (!activeId || !original || !draft) return;
    const cacheKey = `${get().batch.sources.find((s) => s.id === activeId)?.sha256}|${PROMPT_VERSION}|${VISION_MODEL}`;
    const cached = visionCache.get(cacheKey);
    set({ busy: "Asking Grok for a boundary proposal", error: null });
    try {
      let text = cached;
      if (!text) {
        const imageBase64 = await thumbnailJpeg(original.raster);
        const result = await proposeBoundary({ data: { imageBase64, width: original.raster.width, height: original.raster.height } });
        if (!result.ok) {
          set({ busy: null, error: result.error, visionConfigured: result.error.includes("not configured") ? false : get().visionConfigured });
          return;
        }
        text = result.text;
        visionCache.set(cacheKey, text);
        set({
          batch: {
            ...get().batch,
            instrumentation: { ...get().batch.instrumentation, aiCalls: get().batch.instrumentation.aiCalls + 1 },
          },
        });
      }
      const parsed = parseVisionProposal(text, original.raster.width, original.raster.height);
      if (!parsed.ok) {
        set({ busy: null, error: parsed.reason });
        return;
      }
      const snapped = snapQuadToRidges(original.raster, parsed.corners, primaryBoundary(draft).sensitivity);
      const measured = measureEdges(original.raster, snapped ?? parsed.corners, primaryBoundary(draft).sensitivity);
      const support = measured.support.reduce((sum, value) => sum + value, 0) / 4;
      const current = get().liveQuad;
      const currentSupport = current
        ? measureEdges(original.raster, current, primaryBoundary(draft).sensitivity).support.reduce((sum, value) => sum + value, 0) / 4
        : 0;
      if (!snapped || support < 0.22) {
        set({
          busy: null,
          error: "Grok proposed a quadrilateral, but it did not land on measured edges. The proposal was discarded.",
        });
        return;
      }
      if (support + 0.02 < currentSupport) {
        set({
          busy: null,
          note: "Grok's proposal was weaker than the edges already on the photograph. It was not applied.",
        });
        return;
      }
      const anchors = { ...get().batch.anchors, [activeId]: { quad: snapped, confirmed: false, userAdjusted: false } };
      set({
        liveQuad: snapped,
        busy: null,
        batch: { ...get().batch, anchors },
        note: "Proposal snapped to edges in the original. Raw model coordinates were not stored as truth. Confirm or run analysis.",
      });
    } catch (err) {
      set({ busy: null, error: err instanceof Error ? err.message : "Vision request failed." });
    }
  },
  freeze: (decision) => {
    const result = tryFreeze(get().batch, decision);
    if (!result.ok) {
      set({ error: result.reason });
      return;
    }
    previewRaster = null;
    set({ batch: result.batch, stage: "export", error: null, note: decision === "strict" ? "Plan frozen. Nothing has been resampled yet." : "Best-effort plan frozen. Invalid geometry was not waived. Nothing has been resampled yet." });
    void persist(get());
  },
  execute: async () => {
    const plan = get().batch.frozen;
    if (!plan) {
      set({ error: "Freeze a plan before execution." });
      return;
    }
    set({ busy: "Executing from originals", error: null });
    const map = new Map(
      [...originals.entries()].map(([id, value]) => [id, { raster: value.raster, filename: value.filename, sha256: get().batch.sources.find((s) => s.id === id)?.sha256 ?? "" }]),
    );
    try {
      const executed = await executeFrozenPlan(plan, map, rasterToPng);
      const verified = [];
      for (const output of executed.outputs) {
        const problem = await verifyPng(output.pngBytes, output.raster);
        verified.push({ ...output, status: problem ? ("failed" as const) : output.status, warnings: problem ? [...output.warnings, problem] : output.warnings });
      }
      if (verified.some((item) => item.status === "failed")) {
        set({
          busy: null,
          error: "Execution failed verification. No collection was released. You can retry from the originals.",
          batch: {
            ...get().batch,
            instrumentation: { ...get().batch.instrumentation, finalResamples: telemetry.finalResamples },
          },
        });
        return;
      }
      const files = verified.map((item) => ({ name: item.filename, data: item.pngBytes }));
      const manifest = {
        application: "The Scriptorium",
        planId: plan.id,
        decision: plan.decision,
        fullyValidated: plan.decision === "strict" && verified.every((item) => !item.uncertain),
        note: "Each master was sampled once from the immutable original. Missing source pixels are transparent. Content was not regenerated.",
        outputs: verified.map(({ pngBytes: _png, raster: _raster, ...rest }) => rest),
      };
      files.push({ name: "manifest.json", data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) });
      const zip = zipStore(files);
      downloadBlob(new Blob([Uint8Array.from(zip)], { type: "application/zip" }), `scriptorium-${plan.id}.zip`);
      const next = attachExports(get().batch, verified.map(({ pngBytes: _p, raster: _r, ...rest }) => rest));
      next.instrumentation.finalResamples = telemetry.finalResamples;
      next.instrumentation.previewResamples = telemetry.previewResamples;
      set({ batch: next, busy: null, stage: "export", note: "Export verified and downloaded. Original hashes were not changed." });
      await persist(get());
    } catch (err) {
      set({ busy: null, error: err instanceof Error ? err.message : "Execution failed." });
    }
  },
  showPreview: () => {
    const { activeId, batch } = get();
    const plan = batch.frozen;
    const original = activeId ? originals.get(activeId) : undefined;
    const item = plan?.sources.find((source) => source.sourceId === activeId);
    if (!original || !item) {
      set({ error: "Freeze the plan, then preview. The preview is not stored and is not analyzed." });
      return;
    }
    previewRaster = resampleMaster({
      source: original.raster,
      inverseHomography: item.inverseHomography,
      canvas: item.canvas,
      mode: "preview",
      contour: item.contourPolicy === "preserve-contour" ? item.contour : null,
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
}));

function remeasureNow(set: (partial: Partial<WorkState>) => void, get: () => WorkState) {
  const { batch, draft } = get();
  if (!draft) return;
  const committed = commit(batch, draft);
  const next = remeasureBatch(committed.batch, rasters());
  set({ batch: next, draft: committed.draft, error: null });
  void persist(get());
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

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function detectionStale(batch: BatchState, draft: CalibrationRevision | null): boolean {
  const rev = draft ?? activeRevision(batch);
  if (!rev || !batch.detectionFingerprint) return true;
  return detectionFingerprint(rev, batch.sources) !== batch.detectionFingerprint;
}

export function geometryStale(batch: BatchState, draft: CalibrationRevision | null): boolean {
  const rev = draft ?? activeRevision(batch);
  if (!rev || !batch.geometryFingerprint) return true;
  return geometryFingerprint(rev, batch.anchors) !== batch.geometryFingerprint;
}
