import { useEffect, useState } from "react";
import { PreviewPlate, Viewport, WorkMeter } from "@/components/viewport.tsx";
import { complementaryCoverage } from "@/lib/scriptorium/layers.ts";
import { aspectIsUsable } from "@/lib/scriptorium/geometry.ts";
import { primaryBoundary, latestCandidate, batchDisposition, exceptionGroups, latestProfileRevisions, anchorFor } from "@/lib/scriptorium/plan.ts";
import { detectionStale, geometryStale, useScriptorium } from "@/lib/scriptorium/store.ts";
import type { EdgeId } from "@/lib/scriptorium/types.ts";
import { EDGE_IDS } from "@/lib/scriptorium/types.ts";

const destinations = [
  { id: "import", label: "Photos" },
  { id: "fit", label: "Fit" },
  { id: "review", label: "Check" },
  { id: "save", label: "Save" },
] as const;

const GATE_NAME: Record<string, string> = {
  "geometry-valid": "Boundary",
  "mapping-valid": "Straightening",
  "aspect-set": "Card shape",
  coverage: "Coverage",
  evidence: "Evidence",
  "edge-support": "Edges",
};

export function Workbench() {
  const stage = useScriptorium((s) => s.stage);
  const setStage = useScriptorium((s) => s.setStage);
  const boot = useScriptorium((s) => s.boot);
  const restored = useScriptorium((s) => s.restored);
  const busy = useScriptorium((s) => s.busy);
  const error = useScriptorium((s) => s.error);
  const note = useScriptorium((s) => s.note);
  const activeId = useScriptorium((s) => s.activeId);
  const batch = useScriptorium((s) => s.batch);
  const draft = useScriptorium((s) => s.draft);
  const resetPrompt = useScriptorium((s) => s.resetPrompt);
  const requestReset = useScriptorium((s) => s.requestReset);
  const cancelReset = useScriptorium((s) => s.cancelReset);
  const resetWorkspace = useScriptorium((s) => s.resetWorkspace);
  const shapeMissing = Boolean(draft && batch.sources.length && !aspectIsUsable(draft.aspect) && batchHasQuad(batch, draft));
  const echoedHold = Boolean(error && /aspect ratio|reference rectangle/i.test(error));

  useEffect(() => {
    if (!restored) void boot();
  }, [boot, restored]);

  const current = stage === "import" ? "import" : stage === "review" ? "review" : stage === "finalize" || stage === "export" ? "save" : "fit";

  function open(id: (typeof destinations)[number]["id"]) {
    if (id === "import") setStage("import");
    else if (id === "fit") setStage("calibrate");
    else if (id === "review") setStage("review");
    else setStage(batch.frozen ? "export" : "finalize");
  }

  return (
    <main className="flex h-dvh flex-col bg-bg text-fg">
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <Viewport />
        <aside className={`shrink-0 overflow-y-auto border-t border-line lg:max-h-none lg:w-96 lg:shrink lg:border-t-0 lg:border-l ${shapeMissing ? "max-h-[42dvh]" : "max-h-[32dvh]"}`}>
          <div className="flex flex-col gap-3 p-3">
            <NextStep />
            {error && !echoedHold ? <p className="text-sm text-brass">{error}</p> : null}
            {note && !shapeMissing ? <p className="line-clamp-2 text-sm text-muted">{note}</p> : null}
            {stage === "import" ? <ImportPanel /> : null}
            {stage === "calibrate" || stage === "analyze" ? <CalibratePanel /> : null}
            {stage === "review" ? <ReviewPanel /> : null}
            {stage === "finalize" || stage === "export" ? <SavePanel /> : null}
          </div>
        </aside>
      </div>
      {busy && !activeId ? (
        <div className="shrink-0 border-t border-line px-3 py-2">
          <WorkMeter busy={busy} />
        </div>
      ) : null}
      {resetPrompt ? (
        <div className="flex shrink-0 flex-col gap-2 border-t border-line px-3 py-3">
          <p className="text-sm">
            Clear all uploaded images, calibration settings, analysis and results from this Scriptorium workspace? This cannot be undone. Files on your device and previously downloaded exports will not be deleted.
          </p>
          <div className="flex gap-2">
            <button type="button" className="work-button" onClick={() => void resetWorkspace()}>
              Clear workspace
            </button>
            <button type="button" className="work-button" onClick={() => cancelReset()}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      <nav className="grid shrink-0 grid-cols-5 gap-1 border-t border-line px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]" aria-label="Steps">
        {destinations.map((item) => (
          <button
            key={item.id}
            type="button"
            className={item.id === current ? "stage stage-tab stage-on" : "stage stage-tab"}
            onClick={() => open(item.id)}
          >
            {item.label}
          </button>
        ))}
        <button type="button" className="stage stage-tab" onClick={() => requestReset()}>
          Reset
        </button>
      </nav>
    </main>
  );
}

function batchHasQuad(
  batch: ReturnType<typeof useScriptorium.getState>["batch"],
  draft: NonNullable<ReturnType<typeof useScriptorium.getState>["draft"]>,
) {
  const boundary = primaryBoundary(draft);
  return batch.sources.some((source) => {
    if (batch.exclusions.includes(source.id)) return false;
    return Boolean(
      anchorFor(batch.anchors, source.id, boundary.id, boundary.id)?.quad ??
        latestCandidate(batch, source.id)?.corners ??
        boundary.corners,
    );
  });
}

function NextStep() {
  const batch = useScriptorium((s) => s.batch);
  const draft = useScriptorium((s) => s.draft);
  const setStage = useScriptorium((s) => s.setStage);
  const setKnownRatio = useScriptorium((s) => s.setKnownRatio);
  const acceptEstimate = useScriptorium((s) => s.acceptEstimate);
  const setLongEdge = useScriptorium((s) => s.setLongEdge);
  const runAnalysis = useScriptorium((s) => s.runAnalysis);
  const autoCalibrate = useScriptorium((s) => s.autoCalibrate);
  const [width, setWidth] = useState("70");
  const [height, setHeight] = useState("120");
  if (!draft || !batch.sources.length) return null;
  const aspectReady = aspectIsUsable(draft.aspect);
  const hasQuad = batchHasQuad(batch, draft);
  const stale = detectionStale(batch, draft) || geometryStale(batch, draft);
  const summary = batchDisposition(batch);

  if (!hasQuad) {
    return (
      <section className="flex flex-col gap-2">
        <h2 className="font-display text-xl">Find the card</h2>
        <p className="text-sm text-muted">Nothing is outlined yet. This only looks for edges. It does not crop the photo.</p>
        <button type="button" className="work-button stage-on" onClick={() => { setStage("calibrate"); void autoCalibrate("selected"); }}>
          Find edges
        </button>
      </section>
    );
  }

  if (!aspectReady) {
    return (
      <section className="flex flex-col gap-2">
        <h2 className="font-display text-xl">Choose the card shape</h2>
        <p className="text-sm text-muted">
          The corners are already on the card. They cannot be straightened until you choose the real proportion. One choice covers every photo on this calibration.
        </p>
        <div className="grid grid-cols-3 gap-2">
          <button type="button" className="work-button text-center" onClick={() => setKnownRatio(70, 120)}>70×120 mm</button>
          <button type="button" className="work-button text-center" onClick={() => setKnownRatio(2.75, 4.75)}>2.75×4.75 in</button>
          <button type="button" className="work-button text-center" onClick={acceptEstimate}>This photo</button>
        </div>
        <div className="flex gap-2">
          <input className="field" inputMode="decimal" aria-label="Ratio width" value={width} onChange={(event) => setWidth(event.target.value)} />
          <input className="field" inputMode="decimal" aria-label="Ratio height" value={height} onChange={(event) => setHeight(event.target.value)} />
          <button type="button" className="work-button stage-on shrink-0" onClick={() => setKnownRatio(Number(width), Number(height))}>
            Use ratio
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-2">
      <details>
        <summary className="cursor-pointer text-sm text-muted">
          Card shape {draft.aspect.widthOverHeight?.toFixed(3)} · {draft.aspect.mode === "known" ? "the size you entered" : "estimated from a photo"}
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-sm text-muted">{draft.aspect.note}</p>
          <div className="grid grid-cols-3 gap-2">
            <button type="button" className="work-button text-center" onClick={() => setKnownRatio(70, 120)}>70×120 mm</button>
            <button type="button" className="work-button text-center" onClick={() => setKnownRatio(2.75, 4.75)}>2.75×4.75 in</button>
            <button type="button" className="work-button text-center" onClick={acceptEstimate}>This photo</button>
          </div>
          <div className="flex gap-2">
            <input className="field" inputMode="decimal" aria-label="Ratio width" value={width} onChange={(event) => setWidth(event.target.value)} />
            <input className="field" inputMode="decimal" aria-label="Ratio height" value={height} onChange={(event) => setHeight(event.target.value)} />
            <button type="button" className="work-button shrink-0" onClick={() => setKnownRatio(Number(width), Number(height))}>Use ratio</button>
          </div>
          <Slider
            label={draft.aspect.longEdgePx > 0 ? "Output long edge" : "Output long edge, 0 matches the photo"}
            min={0}
            max={2400}
            step={10}
            value={draft.aspect.longEdgePx}
            onChange={setLongEdge}
          />
        </div>
      </details>
      {stale ? (
        <button type="button" className="work-button stage-on" onClick={() => void runAnalysis()}>
          Measure edges
        </button>
      ) : summary.included > summary.resolved ? (
        <button type="button" className="work-button stage-on" onClick={() => setStage("review")}>
          {summary.resolved} of {summary.included} ready · review the rest
        </button>
      ) : !batch.frozen ? (
        <button type="button" className="work-button stage-on" onClick={() => setStage("finalize")}>
          Ready · save the plan
        </button>
      ) : (
        <button type="button" className="work-button stage-on" onClick={() => setStage("export")}>
          Plan saved · download
        </button>
      )}
    </section>
  );
}

function ImportPanel() {
  const importFiles = useScriptorium((s) => s.importFiles);
  const importVisionConsent=useScriptorium(s=>s.visionConsent);
  const setImportVisionConsent=useScriptorium(s=>s.setVisionConsent);
  const batch = useScriptorium((s) => s.batch);
  const activeId = useScriptorium((s) => s.activeId);
  const selectSource = useScriptorium((s) => s.selectSource);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-xl">Originals</h2>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={importVisionConsent} onChange={e=>setImportVisionConsent(e.target.checked)}/> Allow Grok to receive a reduced thumbnail for geometric proposals (optional)</label>
      <label className="work-button text-center">
        Import images
        <input
          className="sr-only"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            if (files.length) void importFiles(files);
          }}
        />
      </label>
      <label className="work-button text-center">
        Camera
        <input
          className="sr-only"
          type="file"
          accept="image/*"
          capture="environment"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            if (files.length) void importFiles(files);
          }}
        />
      </label>
      <ul className="flex flex-col gap-2">
        {batch.sources.map((source) => (
          <li key={source.id}>
            <button
              type="button"
              className={source.id === activeId ? "source source-on" : "source"}
              onClick={() => selectSource(source.id)}
            >
              <span className="block truncate">{source.filename}</span>
              <span className="text-muted">
                {source.width}×{source.height} · {source.sha256.slice(0, 8)} · {source.orientationMapping}
                {source.viewTurns ? ` · turned ${source.viewTurns * 90}°` : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {!batch.sources.length ? (
        <p className="text-sm text-muted">PNG, JPEG, or WebP. Each file is hashed and kept as the only pixel source.</p>
      ) : null}
    </section>
  );
}

function CalibratePanel() {
  const draft = useScriptorium((s) => s.draft);
  const batch = useScriptorium((s) => s.batch);
  const activeId = useScriptorium((s) => s.activeId);
  const opacity = useScriptorium((s) => s.opacity);
  const tool = useScriptorium((s) => s.tool);
  const patchBoundary = useScriptorium((s) => s.patchBoundary);
  const setAcceptance = useScriptorium((s) => s.setAcceptance);
  const setAngularTolerance=useScriptorium(s=>s.setAngularTolerance);
  const setOutputGeometry=useScriptorium(s=>s.setOutputGeometry);
  const setOpacity = useScriptorium((s) => s.setOpacity);
  const setTool = useScriptorium((s) => s.setTool);
  const rotateLabels = useScriptorium((s) => s.rotateLabels);
  const rotateView = useScriptorium((s) => s.rotateView);
  const redetect = useScriptorium((s) => s.redetect);
  const placeQuad = useScriptorium((s) => s.placeQuad);
  const confirmCorners = useScriptorium((s) => s.confirmCorners);
  const snapToEdges = useScriptorium((s) => s.snapToEdges);
  const askVision = useScriptorium((s) => s.askVision);
  const removeSample = useScriptorium((s) => s.removeSample);
  const visionConfigured = useScriptorium((s) => s.visionConfigured);
  const visionConsent = useScriptorium((s) => s.visionConsent);
  const setVisionConsent = useScriptorium((s) => s.setVisionConsent);
  const setExpectation = useScriptorium((s) => s.setExpectation);
  const autoCalibrate = useScriptorium((s) => s.autoCalibrate);
  const addBoundary = useScriptorium((s) => s.addBoundary);
  const removeBoundary = useScriptorium((s) => s.removeBoundary);
  const renameBoundary = useScriptorium((s) => s.renameBoundary);
  const setBoundaryVisible = useScriptorium((s) => s.setBoundaryVisible);
  const setCropBoundary = useScriptorium((s) => s.setCropBoundary);
  const undoCalibration = useScriptorium((s) => s.undoCalibration);
  const resetCalibration = useScriptorium((s) => s.resetCalibration);
  const selectBoundary = useScriptorium((s) => s.selectBoundary);
  const toggleLock = useScriptorium((s) => s.toggleLock);
  const activeBoundaryId = useScriptorium((s) => s.activeBoundaryId);
  const redetectForce = useScriptorium((s) => s.redetect);
  const [countText, setCountText] = useState(String(useScriptorium.getState().draft?.expectation.count ?? 1));
  if (!draft) return <p className="text-sm text-muted">Import an image first.</p>;
  const boundary = draft.boundaries.find((item) => item.id === activeBoundaryId) ?? primaryBoundary(draft);
  const candidate = activeId ? latestCandidate(batch, activeId) : null;
  const evidence = activeId ? batch.evidence.filter((item) => item.sourceId === activeId).at(-1) : null;
  const source = batch.sources.find((item) => item.id === activeId);
  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-display text-xl">Fit</h2>
      <p className="text-sm text-muted">
        {batch.boundaryReport ?? "How many edges to look for. Drag a corner if the outline is off. Card shape is the step above."}
      </p>
      <details className="flex flex-col gap-3">
        <summary className="cursor-pointer text-sm text-muted">Measurement passes</summary>
        <div className="mt-3">
          <AnalyzePanel />
        </div>
      </details>
      <label className="flex flex-col gap-1 text-sm">
        Expected boundaries
        <select
          className="field"
          value={draft.expectation.mode}
          onChange={(event) => setExpectation(event.target.value as typeof draft.expectation.mode, Number(countText))}
        >
          <option value="exact">Exact count</option>
          <option value="minimum">At least</option>
          <option value="discover">Discover</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Count (1–8, not clamped)
        <input
          className="field"
          inputMode="numeric"
          aria-label="Expected boundary count"
          value={countText}
          onChange={(event) => {
            setCountText(event.target.value);
            const count = Number(event.target.value);
            if (Number.isInteger(count)) setExpectation(draft.expectation.mode, count);
          }}
        />
      </label>
      <button type="button" className="work-button stage-on" onClick={() => void autoCalibrate("selected")}>
        Auto calibrate selected
      </button>
      <button type="button" className="work-button" onClick={() => void autoCalibrate("boundaries")}>
        Auto calibrate all
      </button>
      <button type="button" className="work-button" onClick={() => void autoCalibrate("all")}>
        Measure every source
      </button>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="work-button" onClick={undoCalibration}>Undo calibration</button>
        <button type="button" className="work-button" onClick={resetCalibration}>Reset calibration</button>
      </div>
      <p className="text-sm text-muted">Reset calibration restores default settings and keeps the uploads. Start over clears the workspace.</p>
      <div className="flex flex-col gap-2">
        {draft.boundaries.map((item) => (
          <div key={item.id} className="flex items-center gap-2">
            <button type="button" className="h-4 w-4 shrink-0 border border-line" style={{ background: item.overlayColor }} aria-label={item.label} onClick={() => selectBoundary(item.id)} />
            <input
              className="field"
              aria-label={`Name ${item.label}`}
              value={item.label}
              onChange={(event) => renameBoundary(item.id, event.target.value)}
              onFocus={() => selectBoundary(item.id)}
            />
            <button type="button" className={item.id === boundary.id ? "work-button stage-on" : "work-button"} onClick={() => selectBoundary(item.id)}>
              {item.cornerStatus}
            </button>
            <button type="button" className="work-button" onClick={() => setBoundaryVisible(item.id, item.visible === false)}>
              {item.visible === false ? "Show" : "Hide"}
            </button>
            <button type="button" className={item.roles.includes("crop") ? "work-button stage-on" : "work-button"} onClick={() => setCropBoundary(item.id)}>
              Crop
            </button>
            {draft.boundaries.length > 1 ? (
              <button type="button" className="work-button" onClick={() => removeBoundary(item.id)}>
                Remove
              </button>
            ) : null}
          </div>
        ))}
        <button type="button" className="work-button" onClick={addBoundary}>
          Add boundary
        </button>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={visionConsent} onChange={(event) => setVisionConsent(event.target.checked)} />
        Allow Grok to see a thumbnail for a geometric proposal
      </label>
      <details className="flex flex-col gap-4">
        <summary className="cursor-pointer text-sm text-muted">Advanced calibration</summary>
        <div className="mt-3 flex flex-col gap-4">
      <h2 className="font-display text-xl">{boundary.label}</h2>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="work-button" onClick={() => rotateView("ccw")}>Rotate counterclockwise</button>
        <button type="button" className="work-button" onClick={() => rotateView("cw")}>Rotate clockwise</button>
        <button type="button" className="work-button" onClick={() => rotateView("reset")} disabled={!source?.viewTurns}>Reset orientation</button>
      </div>
      <p className="text-sm text-muted">
        These turn the photograph and its anchors together. They do not resample it, and they are not the same as changing which edge is the top of the export.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="work-button" onClick={() => void redetect()}>Detect boundaries again</button>
        <button type="button" className="work-button" onClick={() => void redetectForce(true)}>Replace manual anchors</button>
        <button type="button" className="work-button" onClick={placeQuad}>Place quad</button>
        <button type="button" className="work-button" onClick={snapToEdges}>Snap to edges</button>
        <button type="button" className="work-button" onClick={confirmCorners}>Confirm</button>
        <button type="button" className="work-button" onClick={rotateLabels}>Rotate label</button>
      </div>
      <button type="button" className="work-button" onClick={() => void askVision()}>
        {visionConfigured === false ? "Vision unavailable" : "Ask Grok for a proposal"}
      </button>
      <p className="text-sm text-muted">
        {visionConfigured === false
          ? "Grok vision is not available here. Corners come from the photograph itself, or from you."
          : visionConfigured === null
            ? "Checking whether Grok vision answers."
            : "On import, Grok may suggest where the object is. Measured edges decide the corners. A suggestion is not a confirmation."}
      </p>
      <p className="text-sm text-muted">
        Dots are gradients. The solid line is the selected boundary. A dashed side lacks support. Faint quads are other candidates. Dragging an anchor is a manual adjustment and is kept until you detect again.
      </p>
      <Slider label="Edge sensitivity" min={0} max={100} value={boundary.sensitivity} onChange={(value) => patchBoundary({ sensitivity: value })} />
      <label className="block text-sm">
        Minimum edge support
        <input className="field mt-1" type="number" min={0} max={1} step={0.01} value={draft.acceptance?.minEdgeSupport ?? 0.34} onChange={(event) => setAcceptance({ minEdgeSupport: event.target.valueAsNumber })} />
      </label>
      <label className="block text-sm">
        Maximum residual, px
        <input className="field mt-1" type="number" min={0.1} max={50} step={0.1} value={draft.acceptance?.maxResidualPx ?? 6} onChange={(event) => setAcceptance({ maxResidualPx: event.target.valueAsNumber })} />
      </label>
      <label className="block text-sm">
        Evidence threshold
        <input className="field mt-1" type="number" min={0} max={1} step={0.01} value={draft.acceptance?.evidenceThreshold ?? 0.45} onChange={(event) => setAcceptance({ evidenceThreshold: event.target.valueAsNumber })} />
      </label>
      <label className="block text-sm">
        Minimum coverage
        <input className="field mt-1" type="number" min={0} max={1} step={0.001} value={draft.acceptance?.minCoverage ?? 0.995} onChange={(event) => setAcceptance({ minCoverage: event.target.valueAsNumber })} />
      </label>
      <details className="source"><summary>Advanced geometry and acceptance</summary>
        <label className="block text-sm">Boundary policy<select className="field" value={boundary.policy} onChange={e=>patchBoundary({policy:e.target.value as "required"|"optional"|"conditional"})}><option value="required">Required</option><option value="optional">Optional</option><option value="conditional">Required when used in output</option></select></label>
        <label className="block text-sm">Maximum corner disagreement, degrees<input className="field" type="number" min={0} max={45} step={.5} value={draft.angularToleranceDeg} onChange={e=>setAngularTolerance(e.target.valueAsNumber)}/></label>
        <label className="block text-sm">Normalized margin tolerance<input className="field" type="number" min={0} max={1} step={.01} value={draft.acceptance.marginTolerance??.08} onChange={e=>setAcceptance({marginTolerance:e.target.valueAsNumber})}/></label>
        <label className="block text-sm">Relative aspect tolerance<input className="field" type="number" min={0} max={1} step={.01} value={draft.acceptance.aspectTolerance??.15} onChange={e=>setAcceptance({aspectTolerance:e.target.valueAsNumber})}/></label>
        <label className="block text-sm"><input type="checkbox" checked={draft.acceptance.allowInferred??false} onChange={e=>setAcceptance({allowInferred:e.target.checked})}/> Allow inferred geometry as review evidence</label>
        {(["perspectiveBoundaryId","canvasBoundaryId"] as const).map(role=><label className="block text-sm" key={role}>{role==="perspectiveBoundaryId"?"Perspective reference (ratio applies here)":"Master canvas"}<select className="field" value={draft.outputGeometry?.[role]??draft.boundaries.find(b=>b.roles.includes("crop"))?.id??boundary.id} onChange={e=>setOutputGeometry(role,e.target.value)}>{draft.boundaries.filter(b=>b.enabled).map(b=><option key={b.id} value={b.id}>{b.label}</option>)}</select></label>)}
        <p className="text-sm text-muted">A separate crop is exported as a tight derived region of the shared master. Independent canvas and crop currently use rectangular contours.</p>
      </details>
      <Slider label="Color tolerance" min={0} max={100} value={boundary.colorTolerance} onChange={(value) => patchBoundary({ colorTolerance: value })} />
      <Slider label="Search radius" min={2} max={24} value={boundary.searchRadius} onChange={(value) => patchBoundary({ searchRadius: value })} />
      <div className="flex flex-wrap gap-2 text-sm">
        {(["sensitivity", "colorTolerance", "searchRadius", "anchors", "samples", "offsets"] as const).map((key) => (
          <button key={key} type="button" className={boundary.locks[key] ? "work-button stage-on" : "work-button"} onClick={() => toggleLock(key)}>
            {boundary.locks[key] ? "Locked" : "Unlocked"} {key}
          </button>
        ))}
      </div>
      <Slider label="Overlay opacity" min={0.15} max={1} step={0.05} value={opacity} onChange={setOpacity} />
      <p className="text-sm text-muted">Opacity changes the drawing only. It is not an analysis input.</p>
      <div className="flex gap-2">
        <button type="button" className={tool === "inside" ? "work-button stage-on" : "work-button"} onClick={() => setTool("inside")}>Inside sample</button>
        <button type="button" className={tool === "outside" ? "work-button stage-on" : "work-button"} onClick={() => setTool("outside")}>Outside sample</button>
      </div>
      <Swatches title="Inside" samples={boundary.insideSamples} onRemove={(id) => removeSample("inside", id)} />
      <Swatches title="Outside" samples={boundary.outsideSamples} onRemove={(id) => removeSample("outside", id)} />
      <Slider label="Global offset" min={-80} max={80} value={boundary.offsetGlobal} onChange={(value) => patchBoundary({ offsetGlobal: value })} />
      <div className="grid grid-cols-2 gap-2">
        {(["top", "right", "bottom", "left"] as EdgeId[]).map((edge) => (
          <Slider
            key={edge}
            label={`${edge} offset`}
            min={-80}
            max={80}
            value={boundary.offsetPerEdge[edge]}
            onChange={(value) => patchBoundary({ offsetPerEdge: { ...boundary.offsetPerEdge, [edge]: value } })}
          />
        ))}
      </div>
      <label className="flex flex-col gap-1 text-sm">
        Offset unit
        <select
          className="field"
          value={boundary.offsetUnit}
          onChange={(event) => patchBoundary({ offsetUnit: event.target.value as "px" | "relative" })}
        >
          <option value="px">Pixels in the rectified plane</option>
          <option value="relative">Fraction of that side</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Contour
        <select
          className="field"
          value={boundary.contourPolicy}
          onChange={(event) => patchBoundary({ contourPolicy: event.target.value as typeof boundary.contourPolicy })}
        >
          <option value="rectangular">Rectangular crop</option>
          <option value="preserve-contour">Keep measured contour transparent outside</option>
          <option value="inset">Inset inside the rounded corner</option>
        </select>
      </label>
        </div>
      </details>
      {candidate ? (
        <p className="text-sm text-muted">
          Coverage {candidate.coverage == null ? "not computed" : `${(candidate.coverage * 100).toFixed(1)}%`}. Evidence{" "}
          {candidate.score.aggregate == null ? "none" : candidate.score.aggregate.toFixed(2)} (not a probability).
        </p>
      ) : null}
      {evidence ? (
        <ul className="flex flex-col gap-1 text-sm text-muted">
          {EDGE_IDS.map((edge) => (
            <li key={edge}>
              {edge}: support {evidence.support[edge].toFixed(2)}
              {evidence.edgeReasons?.[edge] ? ` · ${evidence.edgeReasons[edge]}` : ""}
              {evidence.support[edge] < 0.34 ? " — uncertain" : ""}
              {evidence.edgeProvenance[edge] === "manual" ? " — moved by you" : ""}
            </li>
          ))}
        </ul>
      ) : null}
      {candidate?.warnings.map((warning) => (
        <p key={warning} className="text-sm text-muted">{warning}</p>
      ))}
    </section>
  );
}

function AnalyzePanel() {
  const cancelAnalysis = useScriptorium((s) => s.cancelAnalysis);
  const analyzing = useScriptorium((s) => s.busy?.startsWith("Analyzing originals") ?? false);
  const batch = useScriptorium((s) => s.batch);
  const draft = useScriptorium((s) => s.draft);
  const setPasses = useScriptorium((s) => s.setPasses);
  const runAnalysis = useScriptorium((s) => s.runAnalysis);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-xl">Analysis</h2>
      <p className="text-sm text-muted">
        Each pass remeasures the originals and writes only ledger numbers. A later pass replaces corners only when edge support improves. Later passes may use measured collective geometry to guide searches.
      </p>
      <Slider label="Passes" min={1} max={10} value={batch.passesRequested} onChange={(value) => setPasses(value, batch.earlyStop)} />
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={batch.earlyStop}
          onChange={(event) => setPasses(batch.passesRequested, event.target.checked)}
        />
        Early stop for single-boundary analysis only; multi-boundary analysis runs the requested passes
      </label>
      {detectionStale(batch, draft) ? <p className="text-sm text-brass">Detection settings changed. Run analysis before freezing.</p> : null}
      <button type="button" className="work-button stage-on" disabled={analyzing} onClick={() => void runAnalysis()}>Run analysis</button>
      {analyzing ? <button type="button" className="work-button" onClick={cancelAnalysis}>Cancel analysis</button> : null}
      {batch.stopReport ? <p className="text-sm text-muted">{batch.stopReport}</p> : null}
    </section>
  );
}

function gatePhrase(gate: { id: string; pass: boolean; detail: string }, shapeReady: boolean) {
  const name = GATE_NAME[gate.id] ?? gate.id;
  if (gate.pass) return `${name} is fine.`;
  if (!shapeReady && (gate.id === "mapping-valid" || gate.id === "coverage")) return `${name} is waiting on the card shape.`;
  if (gate.id === "aspect-set") return "Choose the card shape above. A size you know is better than a guess from the photo.";
  if (gate.id === "geometry-valid") return gate.detail.includes("not measured") || gate.detail.includes("No quadrilateral")
    ? "No boundary was found on this photograph."
    : "The outline crosses itself or is not a usable four-sided card. Move the corners.";
  if (gate.id === "edge-support") return gate.detail.replace(/^Explicit confirmation waives this review hold only\. /, "");
  return gate.detail;
}

function SavePanel() {
  return (
    <div className="flex flex-col gap-6">
      <FinalizePanel />
      <ExportPanel />
    </div>
  );
}

function ReviewPanel() {
  const batch = useScriptorium((s) => s.batch);
  const selectSource = useScriptorium((s) => s.selectSource);
  const exclude = useScriptorium((s) => s.exclude);
  const useAsReference = useScriptorium((s) => s.useAsReference);
  const forkProfile = useScriptorium((s) => s.forkProfile);
  const assignProfile = useScriptorium((s) => s.assignProfile);
  const openProfile = useScriptorium((s) => s.openProfile);
  const setStage = useScriptorium((s) => s.setStage);
  const draft = useScriptorium((s) => s.draft);
  const activeId = useScriptorium((s) => s.activeId);
  const shapeReady = draft ? aspectIsUsable(draft.aspect) : false;
  const summary = batchDisposition(batch);
  const groups = exceptionGroups(batch);
  const profiles = latestProfileRevisions(batch);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-xl">Check</h2>
      <p className="text-sm text-muted">
        {summary.resolved} of {summary.included} ready
        {summary.excluded ? ` · ${summary.excluded} set aside` : ""}
        {summary.invalid ? ` · ${summary.invalid} cannot be used` : ""}
      </p>
      {profiles.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {profiles.map((profile) => (
            <button key={profile.profileId} type="button" className="work-button" onClick={() => openProfile(profile.profileId)}>
              Edit {profile.profileName}
            </button>
          ))}
        </div>
      ) : null}
      {groups.map((group) => (
        <article key={group.gate} className="source">
          <p className="text-sm">
            {group.gate === "card-shape" ? "Card shape is still unset" : group.gate}: {group.filenames.join(", ")}
          </p>
          <button
            type="button"
            className="work-button mt-2"
            onClick={() => {
              selectSource(group.sourceIds[0]);
              setStage("calibrate");
            }}
          >
            {group.gate === "card-shape" ? "Set the card shape once" : "Calibrate this photo"}
          </button>
          <button type="button" className="work-button mt-2" onClick={() => forkProfile(group.gate, group.sourceIds[0], group.sourceIds)}>
            New profile for this group
          </button>
          {profiles.length > 1 ? (
            <label className="mt-2 block text-sm">
              Assign the group
              <select className="field mt-1" value="" onChange={(event) => { if (event.target.value) assignProfile(group.sourceIds, event.target.value); }}>
                <option value="">Choose a profile</option>
                {profiles.map((profile) => (
                  <option key={profile.profileId} value={profile.profileId}>{profile.profileName}</option>
                ))}
              </select>
            </label>
          ) : null}
        </article>
      ))}
      {batch.sources.map((source) => {
        const candidate = latestCandidate(batch, source.id);
        const excluded = batch.exclusions.includes(source.id);
        return (
          <article key={source.id} className={source.id === activeId ? "source source-on" : "source"}>
            <button type="button" className="text-left" onClick={() => selectSource(source.id)}>
              <span className="block">{source.filename}</span>
              <span className="text-muted">{candidate?.resolved ? "Ready" : "Not ready"}{excluded ? " · set aside" : ""}</span>
            </button>
            <ul className="mt-2 flex flex-col gap-1">
              {candidate?.gates.map((gate) => (
                <li key={gate.id} className="text-sm">
                  <span className={gate.pass ? "text-fg" : "text-brass"}>{gate.pass ? "Ready" : "Needs you"}</span>
                  {" · "}
                  {gatePhrase(gate, shapeReady)}
                </li>
              ))}
            </ul>
            <button type="button" className="work-button mt-2" onClick={() => exclude(source.id, !excluded)}>
              {excluded ? "Include" : "Exclude"}
            </button>
            <button type="button" className="work-button mt-2" onClick={() => { selectSource(source.id); useAsReference(); }}>
              Use as reference
            </button>
            {profiles.length ? (
              <label className="mt-2 block text-sm">
                Profile
                <select
                  className="field mt-1"
                  value={batch.assignments[source.id] ?? "profile-default"}
                  onChange={(event) => assignProfile([source.id], event.target.value)}
                >
                  {profiles.map((profile) => (
                    <option key={profile.profileId} value={profile.profileId}>{profile.profileName}</option>
                  ))}
                </select>
              </label>
            ) : null}
          </article>
        );
      })}
    </section>
  );
}

function FinalizePanel() {
  const batch = useScriptorium((s) => s.batch);
  const draft = useScriptorium((s) => s.draft);
  const freeze = useScriptorium((s) => s.freeze);
  const setComplement = useScriptorium((s) => s.setComplement);
  const addLayer = useScriptorium((s) => s.addLayer);
  const patchLayer = useScriptorium((s) => s.patchLayer);
  const removeLayer = useScriptorium((s) => s.removeLayer);
  const [effort, setEffort] = useState(false);
  const [omit,setOmit]=useState(false);
  const blocked = detectionStale(batch, draft) || geometryStale(batch, draft);
  const outer = draft?.boundaries.filter((boundary) => boundary.corners).sort((a, b) => Math.abs((b.corners![2].x - b.corners![0].x) * (b.corners![2].y - b.corners![0].y)) - Math.abs((a.corners![2].x - a.corners![0].x) * (a.corners![2].y - a.corners![0].y)))[0];
  const enabled = draft?.layers.filter((layer) => layer.enabled) ?? [];
  const parts = enabled.flatMap((layer) => {
    const include = draft?.boundaries.find((boundary) => boundary.id === layer.boundaryId)?.corners;
    if (!include) return [];
    const subtract = layer.subtractBoundaryId ? draft?.boundaries.find((boundary) => boundary.id === layer.subtractBoundaryId)?.corners ?? null : null;
    return [{ include, subtract }];
  });
  const coverage = outer?.corners && parts.length ? complementaryCoverage(outer.corners, parts) : null;
  const complementary = !!coverage && coverage.overlap === 0 && coverage.uncovered === 0 && coverage.covered > 0;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-xl">Save</h2>
      <p className="text-sm text-muted">
        Saving records the plan. It does not change the photographs. A best-effort save can skip soft warnings, never a broken outline.
      </p>
      <button type="button" className="work-button" onClick={setComplement}>
        Add frame and interior masks
      </button>
      <button type="button" className="work-button" onClick={addLayer}>
        Add a layer
      </button>
      {draft?.layers.map((layer) => (
        <article key={layer.id} className="source">
          <input className="field" value={layer.role} onChange={(event) => patchLayer(layer.id, { role: event.target.value })} />
          <label className="mt-2 block text-sm">
            Include
            <select className="field mt-1" value={layer.boundaryId} onChange={(event) => patchLayer(layer.id, { boundaryId: event.target.value })}>
              {draft.boundaries.map((boundary) => (
                <option key={boundary.id} value={boundary.id}>{boundary.label}</option>
              ))}
            </select>
          </label>
          <label className="mt-2 block text-sm">
            Subtract
            <select className="field mt-1" value={layer.subtractBoundaryId ?? ""} onChange={(event) => patchLayer(layer.id, { subtractBoundaryId: event.target.value || null })}>
              <option value="">None</option>
              {draft.boundaries.map((boundary) => (
                <option key={boundary.id} value={boundary.id}>{boundary.label}</option>
              ))}
            </select>
          </label>
          <label className="mt-2 block text-sm">
            Kind
            <select className="field mt-1" value={layer.mode ?? "independent"} onChange={(event) => patchLayer(layer.id, { mode: event.target.value as "independent" | "partition" | "registered" | "tight" | "master" })}>
              <option value="independent">Independent mask</option>
              <option value="partition">Complementary partition</option>
              <option value="registered">Registered region</option>
              <option value="tight">Tight isolated region</option>
              <option value="master">Corrected master</option>
            </select>
          </label>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!layer.tight} onChange={(event) => patchLayer(layer.id, { tight: event.target.checked })} />
            Tight crop, origin recorded
          </label>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={layer.enabled} onChange={(event) => patchLayer(layer.id, { enabled: event.target.checked })} />
            Export this layer
          </label>
          <button type="button" className="work-button mt-2" onClick={() => removeLayer(layer.id)}>Remove</button>
        </article>
      ))}
      {coverage ? (
        <p className="text-sm text-muted">
          {complementary
            ? "These masks are complementary on the reference corners: the samples sit in exactly one layer. Each photograph still uses its own corners at export."
            : `Not complementary. Overlap samples ${coverage.overlap}, uncovered ${coverage.uncovered}. Independent masks are still exported; they are just not a partition.`}
        </p>
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={effort} onChange={(event) => setEffort(event.target.checked)} />
        Best-effort release
      </label>
      {effort ? <label className="text-sm"><input type="checkbox" checked={omit} onChange={e=>setOmit(e.target.checked)}/> Authorize omission of unavailable independent layers (recorded in report; never omit a declared partition member).</label> : null}
      {blocked ? <p className="text-sm text-brass">Measurements are stale. Run analysis again.</p> : null}
      <button type="button" className="work-button stage-on" disabled={blocked} onClick={() => freeze(effort ? "best-effort" : "strict",effort&&omit)}>
        Save plan
      </button>
    </section>
  );
}

function ExportPanel() {
  const cancelExecution = useScriptorium((s) => s.cancelExecution);
  const exportBusy = useScriptorium((s) => s.busy?.startsWith("Staging verified archive") ?? false);
  const releaseArchive = useScriptorium((s) => s.releaseArchive);
  const hasStagedArchive = useScriptorium((s) => s.hasStagedArchive);
  const batch = useScriptorium((s) => s.batch);
  const execute = useScriptorium((s) => s.execute);
  const showPreview = useScriptorium((s) => s.showPreview);
  const clearPreview = useScriptorium((s) => s.clearPreview);
  const plan = batch.frozen;
  const [originalsToo, setOriginalsToo] = useState(false);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-xl">Download</h2>
      {plan ? (
        <p className="text-sm text-muted">
          Plan {plan.id} · {plan.decision} · {plan.sources.length} master{plan.sources.length === 1 ? "" : "s"}.
          {plan.waivedGates.length ? ` Waived: ${plan.waivedGates.join(", ")}.` : ""}
        </p>
      ) : (
        <p className="text-sm text-muted">Nothing is saved yet. Save the plan first. The photographs stay untouched.</p>
      )}
      <button type="button" className="work-button" onClick={showPreview}>Ephemeral preview</button>
      <button type="button" className="work-button" onClick={clearPreview}>Discard preview</button>
      <PreviewPlate />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={originalsToo} onChange={(event) => setOriginalsToo(event.target.checked)} />
        Include the original files in the archive
      </label>
      {exportBusy ? <button type="button" className="work-button" onClick={cancelExecution}>Cancel export</button> : null}
      {hasStagedArchive ? <button type="button" className="work-button" onClick={() => void releaseArchive()}>Release staging file after download</button> : null}
      <button type="button" className="work-button stage-on" disabled={!plan || exportBusy || hasStagedArchive} onClick={() => void execute({ includeOriginals: originalsToo })}>
        Download
      </button>
      {batch.exports.length ? (
        <ul className="text-sm text-muted">
          {batch.exports.map((item) => (
            <li key={item.filename}>
              {item.filename} · {item.width}×{item.height} · {item.status}
              {item.uncertain ? " · not fully validated" : ""}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-sm text-muted">
        Host: in-browser edge fit (no OpenCV). Grok vision is optional and checked against the original. Output is one inverse sample per master, then a straight-alpha PNG. A browser may premultiply that file when displaying it.
      </p>
    </section>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="flex justify-between text-muted">
        {label}
        <span className="text-fg">{Number.isInteger(step) ? value : value.toFixed(2)}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
}

function Swatches({
  title,
  samples,
  onRemove,
}: {
  title: string;
  samples: Array<{ id: string; r: number; g: number; b: number }>;
  onRemove: (id: string) => void;
}) {
  return (
    <div>
      <p className="text-sm text-muted">{title}</p>
      <div className="mt-1 flex flex-wrap gap-2">
        {samples.map((sample) => (
          <button
            key={sample.id}
            type="button"
            className="h-11 w-11 border border-line"
            style={{ background: `rgb(${sample.r} ${sample.g} ${sample.b})` }}
            aria-label={`Remove ${title.toLowerCase()} sample`}
            onClick={() => onRemove(sample.id)}
          />
        ))}
        {!samples.length ? <span className="text-sm text-muted">None</span> : null}
      </div>
    </div>
  );
}
