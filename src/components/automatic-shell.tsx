import { Aperture } from "lucide-react";
import { ProcessingInstrument } from "./processing-instrument.tsx";
import { useScriptorium } from "@/lib/scriptorium/store.ts";
import { ZIP_ACCEPT } from "@/lib/scriptorium/import-sources.ts";
import { SCRIPTORIUM_VERSION, releaseLabel } from "@/lib/scriptorium/release.ts";
import "./studio-shell.css";
import "./moonwell-forge.css";

export function AutomaticShell() {
  const state = useScriptorium();
  const { batch, auto, busy } = state;
  const disabled = !!busy;
  const staged = state.hasStagedArchive;
  const working = auto.phase === "processing" || auto.phase === "exporting";
  return (
    <main className={`ss-shell ss-auto ${working || auto.phase === "completed" ? "ss-export" : ""}`} data-theme="moonwell-forge" data-mode="forge" data-busy={busy ? "true" : "false"}>
      <header className="ss-header">
        <div className="ss-brand"><span className="ss-mark"><Aperture size={24} /></span><div><strong>The Scriptorium</strong><small>Moonwell Forge</small></div></div>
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
        <div className="ss-footer-text"><small>{busy ? "Working" : "Forge"}</small><span>Originals remain unchanged</span></div>
        <div className="ss-actions">
          {working ? <button className="ss-secondary" onClick={state.cancelAutomatic}>Cancel</button> : null}
          {auto.phase === "ready" && !staged ? <button className="ss-primary" disabled={disabled || !batch.frozen} onClick={() => void state.exportAutomatic()}>Seal the deck</button> : null}
          {staged && (auto.phase === "ready" || auto.phase === "completed") ? <button className="ss-primary" onClick={() => void state.saveVerifiedAgain()}>Download deck ZIP</button> : null}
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
      <h1>Forge a deck</h1>
      <p>Choose a ZIP of card photographs. Name the shared back back.jpg, back.png, or back.webp. Everything else becomes a card. Card names and meanings are added later in the Reliquary.</p>
      <label className="ss-primary">Choose a ZIP<input aria-label="Choose a ZIP of card photographs" className="sr-only" type="file" accept={ZIP_ACCEPT} onChange={(event) => { const input = event.currentTarget; const files = [...(input.files ?? [])]; window.setTimeout(() => { input.value = ""; }, 0); if (files.length) void importFiles(files); }} /></label>
      <p>Originals remain unchanged.</p>
    </section>
  );
}

function stageTitle(stage: string): string {
  if (stage === "discover") return "Reading photographs";
  if (stage === "measure") return "Measuring the cards";
  if (stage === "collective" || stage === "recover" || stage === "validate") return "Refining the outlines";
  return "Measuring the cards";
}

function ProgressStep() {
  const auto = useScriptorium((state) => state.auto);
  const title = stageTitle(auto.prepStage);
  return (
    <section className="ss-choice">
      <h1>{title}</h1>
      <p>{auto.imported ? `${Math.min(auto.examined || auto.analyzed, auto.imported)} of ${auto.imported} photographs` : "The collection is being read."}</p>
      <ProcessingInstrument
        plain
        stage={auto.prepStage}
        fraction={auto.stageFraction}
        overall={auto.overall}
        label={title}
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
  const sealing = auto.exportFraction < 1;
  return (
    <section className="ss-choice">
      <h1>{sealing ? "Sealing the deck" : "Verifying the archive"}</h1>
      <p>{auto.exportTotal ? `${auto.exportIndex} of ${auto.exportTotal} photographs sealed` : "The corrected photographs are being written."}</p>
      <ProcessingInstrument
        plain
        stage="finished"
        fraction={auto.exportFraction}
        overall={auto.exportFraction}
        label={sealing ? "Sealing the deck" : "Verifying the archive"}
        verified={false}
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
  const status = useScriptorium((state) => state.outputPolicy.backStatus);
  const ready = auto.phase === "completed" && staged && auto.importReady === true;
  const diagnostic = status === "ambiguous" || status === "unavailable";
  const title = auto.phase !== "completed" ? "The photographs are measured" : diagnostic ? "Diagnostic archive" : ready ? "Your deck is ready" : auto.phase === "completed" ? "The archive was verified" : "The deck archive is ready";
  return (
    <section className="ss-choice">
      <h1>{title}</h1>
      <p>{auto.termination || (staged ? "The archive is verified." : "The archive has not been written yet.")}</p>
      {ready ? <p>Import this ZIP into the Reliquary. Card information can be added there.</p> : null}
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
