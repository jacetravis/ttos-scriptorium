import { useEffect, useMemo, useState } from "react";
import { Aperture, Settings2 } from "lucide-react";
import { Viewport } from "./viewport.tsx";
import { ProcessingInstrument } from "./processing-instrument.tsx";
import { proportionsDisclosure } from "@/lib/scriptorium/auto-prepare.ts";
import { exceptionGroups, latestCandidate } from "@/lib/scriptorium/plan.ts";
import { detailLabel, linearRetention, planOutputs, preCropEstimate, uncompressedRasterNote, type OutputPolicy } from "@/lib/scriptorium/output-policy.ts";
import { useScriptorium } from "@/lib/scriptorium/store.ts";
import "./studio-shell.css";

export function ModeChoice() {
  const choose = useScriptorium((state) => state.chooseMode);
  return (
    <main className="ss-shell" data-mode="choose" data-busy="false">
      <header className="ss-header">
        <div className="ss-brand"><span className="ss-mark"><Aperture size={24} /></span><div><strong>The Scriptorium</strong><small>Geometric imaging studio</small></div></div>
      </header>
      <section className="ss-choice">
        <h1>How should this collection be prepared?</h1>
        <p>Both choices use the same extraction engine. Original photographs stay unchanged.</p>
        <button type="button" className="ss-choice-card ss-choice-primary" aria-label="Fully Automated" onClick={() => choose("automatic")}>
          <small>Recommended</small>
          <strong>Fully Automated</strong>
          <span>Import your photographs and let The Scriptorium find, measure, straighten and prepare your collection for export.</span>
        </button>
        <button type="button" className="ss-choice-card" aria-label="Advanced" onClick={() => choose("advanced")}>
          <strong>Advanced</strong>
          <span>Control every stage of the geometric extraction process.</span>
        </button>
      </section>
    </main>
  );
}

export function AutomaticShell() {
  const state = useScriptorium();
  const { batch, auto, busy } = state;
  const [tools, setTools] = useState(false);
  const [omitPrompt, setOmitPrompt] = useState(false);
  const groups = useMemo(() => exceptionGroups(batch), [batch]);
  const omittedNames = batch.sources.filter((source) => batch.exclusions.includes(source.id)).map((source) => source.filename);
  const unresolvedIds = [...new Set(groups.flatMap((group) => group.sourceIds))];
  useEffect(() => { setOmitPrompt(false); }, [auto.phase, unresolvedIds.length]);
  const disabled = !!busy;
  const staged = state.hasStagedArchive;
  return (
    <main className={`ss-shell ss-auto ${auto.phase === "ready" || auto.phase === "completed" || auto.phase === "exporting" ? "ss-export" : ""}`} data-mode="automatic" data-busy={busy ? "true" : "false"}>
      <header className="ss-header">
        <div className="ss-brand"><span className="ss-mark"><Aperture size={24} /></span><div><strong>The Scriptorium</strong><small>Fully automated</small></div></div>
        <button className="ss-icon" aria-label="Workspace settings" aria-expanded={tools} onClick={() => setTools((value) => !value)}><Settings2 size={21} /></button>
      </header>
      {tools && (
        <section className="ss-tools" aria-label="Workspace settings">
          <button className="ss-secondary" onClick={() => state.openAdvanced()}>Open in Advanced</button>
          <button className="ss-secondary" onClick={state.requestReset}>Start over</button>
          <small>Build: {String(import.meta.env.VITE_SCRIPTORIUM_BUILD_SHA ?? "unknown").slice(0, 12)}</small>
        </section>
      )}
      <div className="ss-auto-body">
        {!batch.sources.length ? <ImportStep /> : null}
        {!!batch.sources.length && auto.phase === "processing" ? <ProgressStep /> : null}
        {!!batch.sources.length && auto.phase === "exporting" ? <ExportStep /> : null}
        {!!batch.sources.length && (auto.phase === "interrupted" || auto.phase === "cancelled") ? <StoppedStep /> : null}
        {!!batch.sources.length && auto.phase === "awaiting" ? (
          <section className="ss-choice">
            <h1>{groups.length ? `${batchDispositionReady(batch)} photographs are ready. ${unresolvedIds.length} still need attention.` : "Preparation stopped before a strict plan."}</h1>
            <p>Thresholds were not lowered. Nothing was silently excluded. Processing finished is not the same as ready. {auto.termination}</p>
            {groups.map((group) => (
              <article className="ss-card" key={group.gate}>
                <strong>{group.filenames.length} photograph{group.filenames.length === 1 ? "" : "s"}</strong>
                <p>{group.filenames.join(", ")}</p>
                {group.details.map((detail) => <p key={detail}>{detail}</p>)}
              </article>
            ))}
            {omitPrompt && (
              <div className="ss-card" role="dialog" aria-label="Omit unresolved photographs">
                <strong>Export only the validated photographs?</strong>
                <p>This leaves out {unresolvedIds.length}: {groups.flatMap((group) => group.filenames).join(", ") || "the unresolved photographs"}. The omission is written into the report. Strict checks still apply to every photograph that remains.</p>
                <button className="ss-primary" disabled={disabled} onClick={() => void state.confirmOmit(unresolvedIds)}>Omit these and prepare the rest</button>
                <button className="ss-secondary" onClick={() => setOmitPrompt(false)}>Keep them in the collection</button>
              </div>
            )}
          </section>
        ) : null}
        {!!batch.sources.length && (auto.phase === "ready" || auto.phase === "completed") ? (
          <section className="ss-choice">
            <h1>{auto.phase === "completed" ? "Export finished" : "Your collection is ready"}</h1>
            <p>{auto.phase === "completed" ? "The archive was created because Create export was used. Corrected images did not exist before that." : "The strict plan is prepared. Corrected images do not exist until you create the export."}</p>
            <article className="ss-card">
              <p>{batch.frozen?.sources.length ?? 0} validated photograph{batch.frozen?.sources.length === 1 ? "" : "s"}.</p>
              <p>{batch.frozen?.sources.length ?? 0} corrected PNG master{batch.frozen?.sources.length === 1 ? "" : "s"}. No extra layer is added.</p>
              <p>{proportionsDisclosure(batch)}</p>
              <p>{fidelityLine(state.outputPolicy)} {dimensionLine(state.outputPolicy)}</p>
              <p>{sizeLine(batch, state.outputPolicy)}</p>
              <p>Lossless PNG, relative to the final sampled raster. JPEG and WebP are not offered.</p>
              {omittedNames.length ? <p>Omitted: {omittedNames.join(", ")}.</p> : null}
              <p>{auto.passesCompleted} analysis pass{auto.passesCompleted === 1 ? "" : "es"}. {auto.populations} calibration population{auto.populations === 1 ? "" : "s"}.</p>
              {auto.phase === "completed" ? <p>{auto.termination}</p> : null}
            </article>
            <OutputPreferences />
            <details className="ss-disclosure">
              <summary>Inspect the measurement</summary>
              <div className="ss-view ss-auto-view"><Viewport /></div>
              <p>Numerical overlay on the original photograph. Not a corrected image.</p>
            </details>
          </section>
        ) : null}
        {state.error && <div className="ss-error" role="alert"><strong>Needs attention</strong><p>{state.error}</p></div>}
        {auto.representativeReason && batch.sources.length ? <details className="ss-disclosure"><summary>Why this representative</summary><p>{auto.representativeReason}</p></details> : null}
      </div>
      <footer className="ss-footer">
        <div className="ss-footer-text"><small>{busy || auto.stage || "Fully automated"}</small><span>Originals remain unchanged</span></div>
        <div className="ss-actions">
          {!!batch.sources.length && auto.phase === "processing" && <button className="ss-secondary" onClick={state.cancelAutomatic}>Cancel</button>}
          {!!batch.sources.length && auto.phase === "awaiting" && !omitPrompt && (
            <>
              <button className="ss-primary" disabled={disabled} onClick={() => void state.continueAutomatic()}>Retry unresolved photographs</button>
              <button className="ss-secondary" disabled={disabled || !unresolvedIds[0]} onClick={() => state.openAdvanced(unresolvedIds[0])}>Resolve remaining issues</button>
              <button className="ss-secondary" disabled={disabled || !unresolvedIds.length} onClick={() => setOmitPrompt(true)}>Export only the validated photographs</button>
            </>
          )}
          {!!batch.sources.length && (auto.phase === "interrupted" || auto.phase === "cancelled") && <button className="ss-primary" disabled={disabled} onClick={() => void state.continueAutomatic()}>Continue automatic processing</button>}
          {auto.phase === "ready" && !staged && <button className="ss-primary" disabled={disabled || !batch.frozen} onClick={() => void state.exportAutomatic()}>Create export</button>}
          {staged && (auto.phase === "ready" || auto.phase === "completed") && <button className="ss-secondary" onClick={() => void state.saveVerifiedAgain()}>Save verified archive</button>}
          {auto.phase === "completed" && staged && <button className="ss-secondary" onClick={() => void state.releaseArchive()}>Release staging file after download</button>}
        </div>
      </footer>
      <ResetDialog />
    </main>
  );
}

function batchDispositionReady(batch: ReturnType<typeof useScriptorium.getState>["batch"]): number {
  return batch.sources.filter((source) => !batch.exclusions.includes(source.id)).length - new Set(exceptionGroups(batch).flatMap((group) => group.sourceIds)).size;
}

function ImportStep() {
  const importFiles = useScriptorium((state) => state.importFiles);
  const consent = useScriptorium((state) => state.visionConsent);
  const setConsent = useScriptorium((state) => state.setVisionConsent);
  const choose = useScriptorium((state) => state.chooseMode);
  return (
    <section className="ss-choice">
      <h1>Fully Automated</h1>
      <p>Import your photographs and let The Scriptorium find, measure, straighten and prepare your collection for export. You will not be asked to set calibration, and nothing downloads until you create the export.</p>
      <label className="ss-check"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> Allow Grok to receive a reduced thumbnail for geometric proposals (optional)</label>
      <OutputPreferences compact />
      <label className="ss-primary">Import photographs<input aria-label="Import images" className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; if (files.length) void importFiles(files); }} /></label>
      <label className="ss-secondary">Camera<input aria-label="Camera" className="sr-only" type="file" accept="image/*" capture="environment" onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; if (files.length) void importFiles(files); }} /></label>
      <button type="button" className="ss-secondary" onClick={() => choose("advanced")}>Use Advanced instead</button>
    </section>
  );
}

function ProgressStep() {
  const auto = useScriptorium((state) => state.auto);
  const verified = auto.unresolved === 0 && (auto.prepStage === "validate" || auto.prepStage === "finished");
  return (
    <section className="ss-choice">
      <h1>Preparing your collection</h1>
      <p>The original photographs are not being changed. This is measurement, not the final export.</p>
      <ProcessingInstrument
        stage={auto.prepStage}
        fraction={auto.stageFraction}
        overall={auto.overall}
        label={auto.stage || "Working"}
        verified={verified}
        recovered={auto.recovered > 0}
        exporting={false}
      />
      <ul className="ss-metrics">
        <li>Photographs imported: {auto.imported}</li>
        <li>Photographs analyzed: {auto.analyzed}</li>
        <li>Boundaries resolved: {auto.resolved}</li>
        <li>Undergoing recovery: {auto.recovering.length}</li>
        <li>Current stage: {auto.stage || "Working"}</li>
        <li>Completed analysis passes: {auto.passesCompleted}</li>
        <li>Still unresolved: {auto.unresolved}</li>
      </ul>
      <details className="ss-disclosure"><summary>Progress details</summary><p>{auto.termination || auto.stage}</p>{auto.representativeReason ? <p>{auto.representativeReason}</p> : null}</details>
    </section>
  );
}

function ExportStep() {
  const auto = useScriptorium((state) => state.auto);
  return (
    <section className="ss-choice">
      <h1>Creating the archive</h1>
      <p>This is the final sampling and verification. It is not another boundary search.</p>
      <ProcessingInstrument stage="finished" fraction={auto.exportFraction} overall={auto.exportFraction} label={auto.stage || "Staging verified archive"} verified exporting recovered={false} />
    </section>
  );
}

function OutputPreferences({ compact = false }: { compact?: boolean }) {
  const policy = useScriptorium((state) => state.outputPolicy);
  const setPolicy = useScriptorium((state) => state.setOutputPolicy);
  const chooseDestination = useScriptorium((state) => state.chooseDestination);
  const destination = useScriptorium((state) => state.destinationName);
  const batch = useScriptorium((state) => state.batch);
  const photo = batch.sources[0];
  const estimate = photo && policy.fidelity === "optimized" ? preCropEstimate(photo.width, photo.height, policy.strength) : null;
  return (
    <details className="ss-disclosure">
      <summary>{compact ? "Output preferences" : "Output and destination"}</summary>
      <div className="ss-policy">
        <div className="ss-policy-row" role="group" aria-label="Resolution preference">
          <button type="button" className="ss-secondary" aria-pressed={policy.fidelity === "original"} onClick={() => setPolicy({ fidelity: "original" })}>Original Fidelity</button>
          <button type="button" className="ss-secondary" aria-pressed={policy.fidelity === "optimized"} onClick={() => setPolicy({ fidelity: "optimized" })}>Optimized</button>
        </div>
        <p>{policy.fidelity === "original" ? "Keeps the measured object’s available detail. An 8K photograph is not an 8K object unless the object fills the frame. Perspective correction resamples the original. It is not a bit-identical copy." : "Optimized changes only the final output size. Detection, locks, and thresholds stay as they are."}</p>
        <div className="ss-policy-row" role="group" aria-label="Dimension policy">
          <button type="button" className="ss-secondary" aria-pressed={policy.dimensions === "individual"} onClick={() => setPolicy({ dimensions: "individual" })}>Individual</button>
          <button type="button" className="ss-secondary" aria-pressed={policy.dimensions === "uniform"} onClick={() => setPolicy({ dimensions: "uniform" })}>Uniform</button>
          <button type="button" className="ss-secondary" aria-pressed={policy.dimensions === "grouped"} onClick={() => setPolicy({ dimensions: "grouped" })}>Grouped</button>
        </div>
        <p>{policy.dimensions === "uniform" ? "Similar proportions share one size by reducing to the smallest. Different proportions are not stretched. Padding, when needed, is transparent." : policy.dimensions === "grouped" ? "Each compatible proportion group shares one size. Groups are not stretched onto each other." : "Each photograph keeps the size of its own measured object."}</p>
        {policy.fidelity === "optimized" && (
          <label>
            <span>More detail ← → Smaller files</span>
            <input className="ss-slider" type="range" min={0} max={100} value={policy.strength} aria-valuetext={`${detailLabel(policy.strength)} · linear retention ${Math.round(linearRetention(policy.strength) * 100)} percent · not a quality percentage`} onChange={(event) => setPolicy({ strength: Number(event.target.value) })} />
            <small>{detailLabel(policy.strength)}. Linear retention {Math.round(linearRetention(policy.strength) * 100)}%. Pixel retention {Math.round(linearRetention(policy.strength) ** 2 * 100)}%. These are not a quality percentage.</small>
          </label>
        )}
        {estimate ? <p>Pre-crop estimate from the photograph {photo?.width}×{photo?.height}: about {estimate.width}×{estimate.height}. {estimate.note}</p> : <p>Import a photograph to see a pre-crop estimate. Final size follows the measured object, not the full frame.</p>}
        <p>{sizeLine(batch, policy)}</p>
        <p>Lossless PNG only. An unsupported format is refused and nothing is encoded.</p>
        <label className="ss-check"><input type="checkbox" checked={policy.includeOriginals} onChange={(event) => setPolicy({ includeOriginals: event.target.checked })} /> Include the original files in the archive</label>
        <label>Archive name<input className="ss-filename" value={policy.filename} onChange={(event) => setPolicy({ filename: event.target.value })} /></label>
        <button type="button" className="ss-secondary" onClick={() => void chooseDestination()}>Choose where to save</button>
        <small>{destination ? `Selected file: ${destination}. It is written only after verification.` : "If no location is chosen, the browser downloads the archive and chooses the folder. This app cannot see that folder."}</small>
      </div>
    </details>
  );
}

function fidelityLine(policy: OutputPolicy): string {
  return policy.fidelity === "original" ? "Original Fidelity." : `${detailLabel(policy.strength, "optimized")} at strength ${policy.strength}.`;
}

function dimensionLine(policy: OutputPolicy): string {
  if (policy.dimensions === "uniform") return "Uniform dimensions.";
  if (policy.dimensions === "grouped") return "Uniform within each proportion group.";
  return "Individual dimensions.";
}

function sizeLine(batch: ReturnType<typeof useScriptorium.getState>["batch"], policy: OutputPolicy): string {
  const frozen = batch.frozen?.sources ?? [];
  if (frozen.length) {
    const widths = frozen.map((source) => source.canvas.width);
    const heights = frozen.map((source) => source.canvas.height);
    const same = widths.every((width) => width === widths[0]) && heights.every((height) => height === heights[0]);
    const range = same ? `${widths[0]}×${heights[0]}` : `${Math.min(...widths)}×${Math.min(...heights)} to ${Math.max(...widths)}×${Math.max(...heights)}`;
    return `Planned output ${range}. ${uncompressedRasterNote(frozen.map((source) => ({ canvas: source.canvas })))}`;
  }
  const natives = batch.sources.flatMap((source) => {
    const canvas = latestCandidate(batch, source.id)?.canvas;
    return canvas ? [{ sourceId: source.id, width: canvas.width, height: canvas.height }] : [];
  });
  if (!natives.length) return "Planned output size appears after the object is measured. Nothing is capped at 2048 or 4096.";
  const planned = planOutputs(natives, policy);
  if (!planned.ok) return `${planned.reason} ${planned.alternative}`;
  const widths = planned.outputs.map((item) => item.canvas.width);
  const heights = planned.outputs.map((item) => item.canvas.height);
  const same = new Set(planned.outputs.map((item) => `${item.canvas.width}x${item.canvas.height}`)).size === 1;
  const range = same ? `${widths[0]}×${heights[0]}` : `${Math.min(...widths)}×${Math.min(...heights)} to ${Math.max(...widths)}×${Math.max(...heights)}`;
  return `Planned output ${range}. ${planned.note} ${uncompressedRasterNote(planned.outputs)}`;
}

function StoppedStep() {
  const auto = useScriptorium((state) => state.auto);
  return (
    <section className="ss-choice">
      <h1>{auto.phase === "cancelled" ? "Preparation was cancelled" : "Preparation was interrupted"}</h1>
      <p>{auto.termination || "Nothing was downloaded. You can continue from the measurements already kept, or open Advanced."}</p>
      <ul className="ss-metrics">
        <li>Photographs imported: {auto.imported}</li>
        <li>Photographs analyzed: {auto.analyzed}</li>
        <li>Completed analysis passes: {auto.passesCompleted}</li>
      </ul>
    </section>
  );
}

function ResetDialog() {
  const resetPrompt = useScriptorium((state) => state.resetPrompt);
  const cancel = useScriptorium((state) => state.cancelReset);
  const reset = useScriptorium((state) => state.resetWorkspace);
  return (
    <dialog className="ss-dialog" open={resetPrompt} onCancel={(event) => { event.preventDefault(); cancel(); }}>
      <h2>Start over?</h2>
      <p>Clear this workspace’s uploaded copies, calibration and results. Files on your device and downloaded archives remain.</p>
      <div className="ss-actions"><button className="ss-secondary" onClick={cancel}>Keep workspace</button><button className="ss-primary" onClick={() => void reset()}>Clear workspace</button></div>
    </dialog>
  );
}
