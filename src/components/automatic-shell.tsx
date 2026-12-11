import { useEffect, useMemo, useState } from "react";
import { Aperture, Settings2 } from "lucide-react";
import { Viewport } from "./viewport.tsx";
import { proportionsDisclosure } from "@/lib/scriptorium/auto-prepare.ts";
import { exceptionGroups } from "@/lib/scriptorium/plan.ts";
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
  const [originals, setOriginals] = useState(false);
  const [omitPrompt, setOmitPrompt] = useState(false);
  const groups = useMemo(() => exceptionGroups(batch), [batch]);
  const omittedNames = batch.sources.filter((source) => batch.exclusions.includes(source.id)).map((source) => source.filename);
  const unresolvedIds = [...new Set(groups.flatMap((group) => group.sourceIds))];
  useEffect(() => { setOmitPrompt(false); }, [auto.phase, unresolvedIds.length]);
  const disabled = !!busy;
  return (
    <main className={`ss-shell ss-auto ${auto.phase === "ready" || auto.phase === "completed" ? "ss-export" : ""}`} data-mode="automatic" data-busy={busy ? "true" : "false"}>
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
        {!!batch.sources.length && (auto.phase === "interrupted" || auto.phase === "cancelled") ? <StoppedStep /> : null}
        {!!batch.sources.length && auto.phase === "awaiting" ? (
          <section className="ss-choice">
            <h1>{groups.length ? `${batchDispositionReady(batch)} photographs are ready. ${unresolvedIds.length} still need attention.` : "Preparation stopped before a strict plan."}</h1>
            <p>Thresholds were not lowered. Nothing was silently excluded. {auto.termination}</p>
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
              {omittedNames.length ? <p>Omitted: {omittedNames.join(", ")}.</p> : null}
              <p>{auto.passesCompleted} analysis pass{auto.passesCompleted === 1 ? "" : "es"}. {auto.populations} calibration population{auto.populations === 1 ? "" : "s"}.</p>
            </article>
            {auto.phase === "ready" && (
              <label className="ss-check"><input type="checkbox" checked={originals} onChange={(event) => setOriginals(event.target.checked)} /> Include the original files in the archive</label>
            )}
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
          {auto.phase === "ready" && <button className="ss-primary" disabled={disabled || !batch.frozen} onClick={() => void state.execute({ includeOriginals: originals })}>Create export</button>}
          {auto.phase === "completed" && state.hasStagedArchive && <button className="ss-secondary" onClick={() => void state.releaseArchive()}>Release staging file after download</button>}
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
      <label className="ss-primary">Import photographs<input aria-label="Import images" className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; if (files.length) void importFiles(files); }} /></label>
      <label className="ss-secondary">Camera<input aria-label="Camera" className="sr-only" type="file" accept="image/*" capture="environment" onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; if (files.length) void importFiles(files); }} /></label>
      <button type="button" className="ss-secondary" onClick={() => choose("advanced")}>Use Advanced instead</button>
    </section>
  );
}

function ProgressStep() {
  const auto = useScriptorium((state) => state.auto);
  return (
    <section className="ss-choice">
      <h1>Preparing your collection</h1>
      <p>The original photographs are not being changed. This is measurement, not the final export.</p>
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
