import { Aperture } from "lucide-react";
import { ProcessingInstrument } from "./processing-instrument.tsx";
import { useScriptorium } from "@/lib/scriptorium/store.ts";
import { ZIP_ACCEPT } from "@/lib/scriptorium/import-sources.ts";
import { SCRIPTORIUM_VERSION, releaseLabel } from "@/lib/scriptorium/release.ts";
import "./studio-shell.css";

export function AutomaticShell() {
  const state = useScriptorium();
  const { batch, auto, busy } = state;
  const disabled = !!busy;
  const staged = state.hasStagedArchive;
  const working = auto.phase === "processing" || auto.phase === "exporting";
  return (
    <main className={`ss-shell ss-auto ${working || auto.phase === "completed" ? "ss-export" : ""}`} data-mode="diagnostic" data-busy={busy ? "true" : "false"}>
      <header className="ss-header">
        <div className="ss-brand"><span className="ss-mark"><Aperture size={24} /></span><div><strong>The Scriptorium</strong><small>Diagnostic</small></div></div>
      </header>
      <div className="ss-auto-body">
        {!batch.sources.length ? <ImportStep /> : null}
        {!!batch.sources.length && auto.phase === "processing" ? <ProgressStep /> : null}
        {!!batch.sources.length && auto.phase === "exporting" ? <ExportStep /> : null}
        {!!batch.sources.length && (auto.phase === "ready" || auto.phase === "completed") ? <ReadyStep /> : null}
        {!!batch.sources.length && (auto.phase === "interrupted" || auto.phase === "cancelled" || auto.phase === "awaiting") ? <StoppedStep /> : null}
        {state.error ? <div className="ss-error" role="alert"><strong>Needs attention</strong><p>{state.error}</p></div> : null}
      </div>
      <footer className="ss-footer">
        <p className="ss-version" data-release={SCRIPTORIUM_VERSION}>{releaseLabel()}</p>
        <div className="ss-footer-text"><small>{busy ? "Working" : "Diagnostic"}</small><span>Originals remain unchanged</span></div>
        <div className="ss-actions">
          {working ? <button className="ss-secondary" onClick={state.cancelAutomatic}>Cancel</button> : null}
          {auto.phase === "ready" && !staged ? <button className="ss-primary" disabled={disabled || !batch.frozen} onClick={() => void state.exportAutomatic()}>Create the diagnostic archive</button> : null}
          {staged && (auto.phase === "ready" || auto.phase === "completed") ? <button className="ss-secondary" onClick={() => void state.saveVerifiedAgain()}>Save the archive again</button> : null}
          {!!batch.sources.length && !working ? <button className="ss-secondary" onClick={state.requestReset}>Start over</button> : null}
        </div>
      </footer>
      <ResetDialog />
    </main>
  );
}

function ImportStep() {
  const importFiles = useScriptorium((state) => state.importFiles);
  return (
    <section className="ss-choice">
      <h1>Diagnostic archive</h1>
      <p>Choose a zip of the card photographs. Every photograph is measured. A found outline is kept, including a weak one, and the archive is created as best effort. A missing outline is not filled in. The diagnostic archive contains the corrected images and a review ledger that references the originals in the separate uploaded zip you will supply. Original image bytes are not included.</p>
      <label className="ss-primary">Choose a zip<input aria-label="Choose a zip of card photographs" className="sr-only" type="file" accept={ZIP_ACCEPT} onChange={(event) => { const input = event.currentTarget; const files = [...(input.files ?? [])]; window.setTimeout(() => { input.value = ""; }, 0); if (files.length) void importFiles(files); }} /></label>
    </section>
  );
}

function ProgressStep() {
  const auto = useScriptorium((state) => state.auto);
  return (
    <section className="ss-choice">
      <h1>Measuring photographs</h1>
      <p>The whole collection is measured before the archive is written.</p>
      <ProcessingInstrument
        plain
        stage={auto.prepStage}
        fraction={auto.stageFraction}
        overall={auto.overall}
        label="Measuring photographs"
        verified={false}
        recovered={auto.recovered > 0}
        exporting={false}
        examined={auto.examined || auto.analyzed}
        resolved={auto.resolved}
        recovery={auto.recovering.length}
        pass={auto.passesCompleted}
        sourceIndex={auto.sourceCursor || auto.analyzed}
        sourceTotal={auto.imported}
        attempts={auto.attempts}
      />
    </section>
  );
}

function ExportStep() {
  const auto = useScriptorium((state) => state.auto);
  return (
    <section className="ss-choice">
      <h1>Creating the diagnostic archive</h1>
      <p>This is the one resampling. Original image bytes are not stored. The review ledger references them in the separate uploaded zip.</p>
      <ProcessingInstrument
        plain
        stage="finished"
        fraction={auto.exportFraction}
        overall={auto.exportFraction}
        label="Creating the diagnostic archive"
        verified
        exporting
        recovered={false}
        examined={auto.imported}
        resolved={auto.resolved}
        recovery={0}
        pass={auto.passesCompleted}
        sourceIndex={auto.exportIndex}
        sourceTotal={auto.exportTotal || auto.imported}
        attempts={auto.attempts}
      />
    </section>
  );
}

function ReadyStep() {
  const auto = useScriptorium((state) => state.auto);
  const staged = useScriptorium((state) => state.hasStagedArchive);
  return (
    <section className="ss-choice">
      <h1>{auto.phase === "completed" ? "The diagnostic archive is ready" : "Measurements are ready"}</h1>
      <p>{auto.termination || (staged ? "The archive contains the corrected images and the review ledger. Originals are not included; they stay in the separate uploaded zip. Open review/index.json first." : "The archive has not been written yet.")}</p>
    </section>
  );
}

function StoppedStep() {
  const auto = useScriptorium((state) => state.auto);
  const again = useScriptorium((state) => state.continueAutomatic);
  const busy = useScriptorium((state) => state.busy);
  return (
    <section className="ss-choice">
      <h1>{auto.phase === "cancelled" ? "Cancelled" : "The archive was not created"}</h1>
      <p>{auto.termination || "Nothing was downloaded. A missing outline was not filled in."}</p>
      <button type="button" className="ss-primary" disabled={!!busy} onClick={() => void again()}>Run again</button>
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
