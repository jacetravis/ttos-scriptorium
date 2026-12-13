import { compatibilityNote, estimateCollectionSize, FUTURE_KEEP_NOTE, THRESHOLD_PROFILES, THRESHOLD_TAGLINE, thresholdProfile, TTOS_CURRENT, type ThresholdProfileId } from "@/lib/scriptorium/threshold.ts";
import { NEUTRAL_PADDING_HEX } from "@/lib/scriptorium/canvas-padding.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Aperture, Settings2 } from "lucide-react";
import { Viewport } from "./viewport.tsx";
import { ProcessingInstrument } from "./processing-instrument.tsx";
import { proportionsDisclosure } from "@/lib/scriptorium/auto-prepare.ts";
import { exceptionGroups, latestCandidate } from "@/lib/scriptorium/plan.ts";
import { detailLabel, linearRetention, planOutputs, preCropEstimate, uncompressedRasterNote, type OutputPolicy } from "@/lib/scriptorium/output-policy.ts";
import { deckTitleFromFilename, partitionCollection, type StridePreview } from "@/lib/scriptorium/reliquary.ts";
import { getSourcePreview, requestSourcePreview, useScriptorium } from "@/lib/scriptorium/store.ts";
import { SCRIPTORIUM_VERSION, releaseLabel } from "@/lib/scriptorium/release.ts";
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
      <p className="ss-version" data-release={SCRIPTORIUM_VERSION}>{releaseLabel()}</p>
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
          <small className="ss-version" data-release={SCRIPTORIUM_VERSION}>{releaseLabel()}</small>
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
            <h1>{readyHeading(auto.phase, state.outputPolicy.package)}</h1>
            <p>{readyCopy(auto.phase, state.outputPolicy.package)}</p>
            <article className="ss-card">
              {state.outputPolicy.package === "reliquary" ? <ReliquarySummary /> : <p>{batch.frozen?.sources.length ?? 0} validated photograph{batch.frozen?.sources.length === 1 ? "" : "s"}.</p>}
              <p>{masterLine(batch.frozen?.sources.length ?? batch.sources.length, state.outputPolicy)}</p>
              <p>{proportionsDisclosure(batch)}</p>
              <p>{fidelityLine(state.outputPolicy)} {dimensionLine(state.outputPolicy)}</p>
              <p>{sizeLine(batch, state.outputPolicy)}</p>
              <details className="ss-disclosure"><summary>Advanced size diagnostics</summary><p>{diagnosticLine(batch, state.outputPolicy)}</p></details>
              <p>{formatLine(state.outputPolicy)}</p>
              {omittedNames.length ? <p>Omitted: {omittedNames.join(", ")}.</p> : null}
              <p>{auto.passesCompleted} analysis pass{auto.passesCompleted === 1 ? "" : "es"}. {auto.populations} calibration population{auto.populations === 1 ? "" : "s"}.</p>
              {auto.phase === "completed" ? <p>{auto.termination}</p> : null}
            </article>
            {state.outputPolicy.package === "reliquary" ? <><ReliquaryBack /><ReliquaryOrder /></> : null}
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
        <p className="ss-version" data-release={SCRIPTORIUM_VERSION}>{releaseLabel()}</p>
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
          {auto.phase === "ready" && !staged && <button className="ss-primary" disabled={disabled || !batch.frozen} onClick={() => void state.exportAutomatic()}>{state.outputPolicy.package === "reliquary" ? "Create deck export" : "Create export"}</button>}
          {staged && (auto.phase === "ready" || auto.phase === "completed") && <button className="ss-secondary" onClick={() => void state.saveVerifiedAgain()}>Save verified archive</button>}
          {state.hasEncodingReport && <button className="ss-secondary" onClick={() => state.saveEncodingReport()}>Save encoding report</button>}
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
      <label className="ss-primary">Import photographs<input aria-label="Import images" className="sr-only" type="file" accept="image/*" multiple onChange={(event) => { const input = event.currentTarget; const files = [...(input.files ?? [])]; window.setTimeout(() => { input.value = ""; }, 0); if (files.length) void importFiles(files); }} /></label>
      <label className="ss-secondary">Photo library<input aria-label="Photo library" className="sr-only" type="file" accept="image/*" multiple onChange={(event) => { const input = event.currentTarget; const files = [...(input.files ?? [])]; window.setTimeout(() => { input.value = ""; }, 0); if (files.length) void importFiles(files); }} /></label>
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
      <ProcessingInstrument
        stage={auto.prepStage}
        fraction={auto.stageFraction}
        overall={auto.overall}
        label={auto.stage || "Working"}
        verified={verified}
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
      <details className="ss-disclosure"><summary>Progress details</summary>
        <ul className="ss-metrics">
          <li>Photographs imported: {auto.imported}</li>
          <li>Photographs examined: {auto.examined || auto.analyzed}</li>
          <li>Measurement attempts: {auto.attempts}</li>
          <li>Boundaries resolved: {auto.resolved}</li>
          <li>Undergoing recovery: {auto.recovering.length}</li>
          <li>Current stage: {auto.stage || "Working"}</li>
          <li>Completed analysis passes: {auto.passesCompleted}</li>
          <li>Still unresolved: {auto.unresolved}</li>
        </ul>
        <p>{auto.termination || "Counts are completed work. The picture is not a photograph and not a fabricated measurement."}</p>
        {auto.representativeReason ? <p>{auto.representativeReason}</p> : null}
      </details>
    </section>
  );
}

function ExportStep() {
  const auto = useScriptorium((state) => state.auto);
  return (
    <section className="ss-choice">
      <h1>Creating the archive</h1>
      <p>This is the final sampling and verification. It is not another boundary search.</p>
      <ProcessingInstrument
        stage="finished"
        fraction={auto.exportFraction}
        overall={auto.exportFraction}
        label={auto.stage || "Staging verified archive"}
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
          <button type="button" className="ss-secondary ss-threshold" aria-pressed={policy.fidelity === "threshold"} onClick={() => {
            if (policy.fidelity === "threshold") {
              setPolicy({ fidelity: "threshold" });
              return;
            }
            const filename = policy.filename === "scriptorium-collection.zip" ? "My Deck.zip" : policy.filename;
            setPolicy({ fidelity: "threshold", thresholdProfile: "standard", dimensions: "grouped", package: "reliquary", filename });
          }}>
            <DeckMark />
            Threshold Edition
          </button>
        </div>
        <p>{policy.fidelity === "original" ? "Keeps the measured object’s available detail. An 8K photograph is not an 8K object unless the object fills the frame. Perspective correction resamples the original. It is not a bit-identical copy." : policy.fidelity === "optimized" ? "Optimized changes only the final output size. Detection, locks, and thresholds stay as they are." : THRESHOLD_TAGLINE}</p>
        {policy.fidelity === "threshold" && (
          <div className="ss-policy-row" role="group" aria-label="Threshold Edition profile">
            {(Object.keys(THRESHOLD_PROFILES) as ThresholdProfileId[]).map((id) => (
              <button type="button" className="ss-secondary" key={id} aria-pressed={policy.thresholdProfile === id} onClick={() => setPolicy({ fidelity: "threshold", thresholdProfile: id })}>
                {THRESHOLD_PROFILES[id].label}
                {THRESHOLD_PROFILES[id].recommended ? <small className="ss-profile-mark"> Recommended</small> : null}
              </button>
            ))}
          </div>
        )}
        <div className="ss-policy-row" role="group" aria-label="Dimension policy">
          <button type="button" className="ss-secondary" aria-pressed={policy.dimensions === "individual"} onClick={() => setPolicy({ dimensions: "individual" })}>Individual</button>
          <button type="button" className="ss-secondary" aria-pressed={policy.dimensions === "uniform"} onClick={() => setPolicy({ dimensions: "uniform" })}>Uniform</button>
          <button type="button" className="ss-secondary" aria-pressed={policy.dimensions === "grouped"} onClick={() => setPolicy({ dimensions: "grouped" })}>Grouped</button>
        </div>
        <p>{dimensionCopy(policy)}</p>
        {policy.fidelity === "optimized" && (
          <label>
            <span>More detail ← → Smaller files</span>
            <input className="ss-slider" type="range" min={0} max={100} value={policy.strength} aria-valuetext={`${detailLabel(policy.strength)} · linear retention ${Math.round(linearRetention(policy.strength) * 100)} percent · not a quality percentage`} onChange={(event) => setPolicy({ strength: Number(event.target.value) })} />
            <small>{detailLabel(policy.strength)}. Linear retention {Math.round(linearRetention(policy.strength) * 100)}%. Pixel retention {Math.round(linearRetention(policy.strength) ** 2 * 100)}%. These are not a quality percentage.</small>
          </label>
        )}
        {policy.fidelity === "threshold" && thresholdProfile(policy.thresholdProfile).encoding === "jpeg" && (
          <div className="ss-policy" role="group" aria-label="Canvas padding">
            <p>A shared size can leave a thin transparent edge. That edge is not part of the photograph. Ordinary deck import fills only that edge so the image can be JPEG. Nothing inside the photograph is filled, and the image is not resampled again.</p>
            <div className="ss-policy-row">
              <button type="button" className="ss-secondary" aria-pressed={policy.thresholdPadding === "neutral"} onClick={() => setPolicy({ thresholdPadding: "neutral" })}>Neutral white<small className="ss-profile-mark"> Recommended</small></button>
              <button type="button" className="ss-secondary" aria-pressed={policy.thresholdPadding === "color"} onClick={() => setPolicy({ thresholdPadding: "color", thresholdPaddingColor: policy.thresholdPaddingColor || NEUTRAL_PADDING_HEX })}>Chosen color</button>
              <button type="button" className="ss-secondary" aria-pressed={policy.thresholdPadding === "preserve"} onClick={() => setPolicy({ thresholdPadding: "preserve" })}>Keep transparency</button>
            </div>
            {policy.thresholdPadding === "color" ? (
              <label className="ss-check">Padding color
                <input className="ss-color" type="color" aria-label="Padding color" value={policy.thresholdPaddingColor || NEUTRAL_PADDING_HEX} onChange={(event) => setPolicy({ thresholdPadding: "color", thresholdPaddingColor: event.target.value })} />
              </label>
            ) : null}
            <p>{policy.thresholdPadding === "preserve" ? "Transparent edges stay in the deck image, so that image remains lossless PNG." : policy.thresholdPadding === "color" ? `Chosen color ${policy.thresholdPaddingColor} is painted only on empty padding. The Scriptorium archive still keeps the transparent master.` : `Neutral white (${NEUTRAL_PADDING_HEX}) is painted only on empty padding. The Scriptorium archive still keeps the transparent master.`}</p>
          </div>
        )}
        {estimate ? <p>Pre-crop estimate from the photograph {photo?.width}×{photo?.height}: about {estimate.width}×{estimate.height}. {estimate.note}</p> : policy.fidelity === "threshold" ? <ThresholdEstimate batch={batch} policy={policy} /> : <p>Import a photograph to see a pre-crop estimate. Final size follows the measured object, not the full frame.</p>}
        <p>{sizeLine(batch, policy)}</p>
        <details className="ss-disclosure"><summary>Advanced size diagnostics</summary><p>{diagnosticLine(batch, policy)}</p></details>
        <p>{policy.fidelity === "threshold" ? "The Scriptorium archive stays verified PNG. A future-ready or current collection encodes opaque images as JPEG after that one resample. WebP is not offered. An encoder setting is not a visual-quality percentage." : "Lossless PNG only. An unsupported format is refused and nothing is encoded."}</p>
        <div className="ss-policy-row" role="group" aria-label="Archive package">
          <button type="button" className="ss-secondary" aria-pressed={policy.package === "reliquary"} onClick={() => setPolicy({ package: "reliquary", filename: policy.filename === "scriptorium-collection.zip" ? "My Deck.zip" : policy.filename })}>Reliquary deck{policy.fidelity === "threshold" ? <small className="ss-profile-mark"> Recommended</small> : null}</button>
          <button type="button" className="ss-secondary" aria-pressed={policy.package === "future"} onClick={() => setPolicy({ package: "future" })}>Future-ready</button>
          <button type="button" className="ss-secondary" aria-pressed={policy.package === "current"} onClick={() => setPolicy({ package: "current" })}>Current TToS</button>
          <button type="button" className="ss-secondary" aria-pressed={policy.package === "studio"} onClick={() => setPolicy({ package: "studio" })}>Scriptorium archive</button>
        </div>
        <p>{packageCopy(policy)}</p>
        <label className="ss-check"><input type="checkbox" checked={policy.includeOriginals} onChange={(event) => setPolicy({ includeOriginals: event.target.checked })} /> Include the original files in the Scriptorium archive</label>
        {policy.package !== "studio" ? <p>An image collection does not include original photographs, even if this box is checked. Those files would look like extra cards.</p> : null}
        {policy.package === "reliquary" && compact && batch.sources.length ? <ReliquaryBack /> : null}
        {policy.package !== "studio" && policy.package !== "reliquary" && batch.sources.length ? (
          <label>Shared card back
            <select className="ss-filename" aria-label="Shared card back" value={policy.sharedBackSourceId ?? ""} onChange={(event) => setPolicy({ sharedBackSourceId: event.target.value || null })}>
              <option value="">Not designated</option>
              {batch.sources.map((source) => <option key={source.id} value={source.id}>{source.filename}</option>)}
            </select>
          </label>
        ) : null}
        {policy.package !== "studio" && policy.package !== "reliquary" ? <p>A back is recorded only when you choose it. It is not inferred from the picture, the filename, or the order. The current importer was not verified to use that designation.</p> : null}
        <label>{policy.package === "reliquary" ? "Deck name" : "Archive name"}<input className="ss-filename" aria-label={policy.package === "reliquary" ? "Deck name" : "Archive name"} value={policy.filename} onChange={(event) => setPolicy({ filename: event.target.value })} /></label>
        {policy.package === "reliquary" ? <p>The zip file uses this name. The Reliquary reads the initial deck name from that filename. Creating the file does not install the deck.</p> : null}
        <button type="button" className="ss-secondary" onClick={() => void chooseDestination()}>Choose where to save</button>
        <small>{destination ? `Selected file: ${destination}. It is written only after verification.` : "If no location is chosen, the browser downloads the archive and chooses the folder. This app cannot see that folder."}</small>
      </div>
    </details>
  );
}

function dimensionCopy(policy: OutputPolicy): string {
  const base = policy.dimensions === "uniform"
    ? "Similar proportions share one size by reducing to the smallest. Different proportions are not stretched."
    : policy.dimensions === "grouped"
      ? "Each compatible proportion group shares one size. Groups are not stretched onto each other."
      : "Each photograph keeps the size of its own measured object.";
  if (policy.dimensions === "individual") return base;
  return `${base} Padding, when needed, is not photographed content.`;
}

function fidelityLine(policy: OutputPolicy): string {
  if (policy.fidelity === "threshold") return `Threshold Edition, ${thresholdProfile(policy.thresholdProfile).label}.`;
  return policy.fidelity === "original" ? "Original Fidelity." : `${detailLabel(policy.strength, "optimized")} at strength ${policy.strength}.`;
}

function dimensionLine(policy: OutputPolicy): string {
  if (policy.dimensions === "uniform") return "Uniform dimensions.";
  if (policy.dimensions === "grouped") return "Uniform within each proportion group.";
  return "Individual dimensions.";
}

function formatLine(policy: OutputPolicy): string {
  if (policy.fidelity !== "threshold") return "Lossless PNG, relative to the final sampled raster. JPEG and WebP are not offered.";
  const profile = thresholdProfile(policy.thresholdProfile);
  if (profile.encoding === "png") return "Archival stays lossless PNG at the measured size. WebP is not offered.";
  if (policy.package === "reliquary") {
    const padding = policy.thresholdPadding === "preserve"
      ? "Artificial padding stays transparent, so those images remain PNG."
      : policy.thresholdPadding === "color"
        ? `Artificial padding may be filled with ${policy.thresholdPaddingColor} before JPEG.`
        : "Artificial padding may be filled with neutral white before JPEG.";
    return `The Reliquary deck uses JPEG after the single resample. PNG is kept when the photograph needs it. ${padding} WebP is not offered. The deck is not installed by this export.`;
  }
  if (policy.package !== "studio") {
    const padding = policy.thresholdPadding === "preserve"
      ? "Artificial padding stays transparent, so those images remain PNG."
      : policy.thresholdPadding === "color"
        ? `Artificial padding may be filled with ${policy.thresholdPaddingColor} before JPEG.`
        : "Artificial padding may be filled with neutral white before JPEG.";
    return `Image collection uses JPEG after the single resample. ${padding} Transparency inside the photograph stays PNG. WebP is not offered.`;
  }
  return `Threshold Edition sizes the master first. The Scriptorium archive keeps a verified PNG. ${FUTURE_KEEP_NOTE}`;
}

function masterLine(count: number, policy: OutputPolicy): string {
  const noun = count === 1 ? "" : "s";
  if (policy.package === "reliquary") return "One corrected image per included photograph. Originals and extra layers are not included. A designated back is not a playable card.";
  if (policy.package !== "studio") return `${count} collection image${noun}. Originals, duplicate masters, and extra layers are not included.`;
  return `${count} corrected PNG master${noun}. No extra layer is added.`;
}

function readyHeading(phase: string, packageName: OutputPolicy["package"]): string {
  if (packageName === "reliquary") return phase === "completed" ? "Your deck is ready for the Reliquary." : "Your deck is ready to export";
  return phase === "completed" ? "Export finished" : "Your collection is ready";
}

function readyCopy(phase: string, packageName: OutputPolicy["package"]): string {
  if (packageName === "reliquary") {
    return phase === "completed"
      ? "Create deck export wrote the zip. The deck was not installed. Current TToS may resize the artwork after you import it."
      : "The strict plan is prepared. Card images do not exist until you create the deck export. This does not install the deck.";
  }
  return phase === "completed"
    ? "The archive was created because Create export was used. Corrected images did not exist before that."
    : "The strict plan is prepared. Corrected images do not exist until you create the export.";
}

function packageCopy(policy: OutputPolicy): string {
  if (policy.package === "reliquary") return "Reliquary deck is the native zip: cards.csv, deck.json, one image per card face, and a shared back only when you choose one. Placeholder names wait for you inside the Reliquary. The file is still saved if it is over 200 card faces or 160 MB. Quality is not reduced to fit, and the deck is not installed.";
  if (policy.package === "future") return "Future-ready keeps one image per photograph, in order, at the selected resolution. The current importer's 200-card and 160 MB limits are not applied, so today's TToS may not import the file. Originals and extra layers are left out. Quality is not reduced to fit.";
  if (policy.package === "current") return "Current TToS uses the same selected images, then checks the 200-card and 160 MB importer limits. If the encoded collection is larger, the file is still kept and the limit is disclosed. Choosing a smaller profile is explicit and is the only way the resolution changes.";
  return "The Scriptorium archive keeps the verified PNG masters, the frozen plan, and the quality report.";
}

function exportIds(batch: ReturnType<typeof useScriptorium.getState>["batch"]): string[] {
  if (batch.frozen?.sources.length) return batch.frozen.sources.map((source) => source.sourceId);
  return batch.sources.filter((source) => !batch.exclusions.includes(source.id)).map((source) => source.id);
}

function ReliquarySummary() {
  const policy = useScriptorium((state) => state.outputPolicy);
  const batch = useScriptorium((state) => state.batch);
  const ids = exportIds(batch);
  const layout = partitionCollection(ids, policy.cardOrder, policy.sharedBackSourceId);
  const back = batch.sources.find((source) => source.id === layout.backId);
  const planned = plannedCanvases(batch, policy);
  return (
    <>
      <p>Deck name: {deckTitleFromFilename(policy.filename)}. File: {policy.filename}.</p>
      <p>{layout.faces.length} card face{layout.faces.length === 1 ? "" : "s"}. {back ? `Shared back: ${back.filename}.` : "No shared back."}</p>
      <p>Fidelity: {fidelityLine(policy)} Planned resolution: {planned?.count ? planned.range : "after measurement"}.</p>
    </>
  );
}

function ReliquaryBack() {
  const policy = useScriptorium((state) => state.outputPolicy);
  const setPolicy = useScriptorium((state) => state.setOutputPolicy);
  const batch = useScriptorium((state) => state.batch);
  const ids = exportIds(batch);
  const layout = partitionCollection(ids, policy.cardOrder, policy.sharedBackSourceId);
  const names = new Map(batch.sources.map((source) => [source.id, source.filename]));
  const first = layout.order[0] ?? "";
  const last = layout.order.at(-1) ?? "";
  const canBack = layout.order.length > 1;
  const backName = layout.backId ? names.get(layout.backId) ?? "Chosen photograph" : "";
  return (
    <div className="ss-policy" role="group" aria-label="Shared card back">
      <p>The shared back stays in the collection, is encoded once, and is not a playable card. Nothing here guesses which photograph is the back.</p>
      {!canBack ? <p>A single photograph stays a card face. Add another photograph before choosing a shared back.</p> : null}
      <div className="ss-policy-row">
        <button type="button" className="ss-secondary" aria-pressed={!layout.backId} onClick={() => setPolicy({ sharedBackSourceId: null })}>No custom back</button>
        <button type="button" className="ss-secondary" aria-pressed={canBack && !!first && layout.backId === first} disabled={!canBack} onClick={() => setPolicy({ sharedBackSourceId: first })}>First photograph</button>
        <button type="button" className="ss-secondary" aria-pressed={canBack && !!last && last !== first && layout.backId === last} disabled={!canBack || last === first} onClick={() => setPolicy({ sharedBackSourceId: last })}>Last photograph</button>
      </div>
      <label>Choose another photograph
        <select className="ss-filename" aria-label="Choose another photograph" disabled={!canBack} value={canBack ? layout.backId ?? "" : ""} onChange={(event) => setPolicy({ sharedBackSourceId: event.target.value || null })}>
          <option value="">No custom back</option>
          {layout.order.map((id) => <option key={id} value={id}>{names.get(id) ?? id}</option>)}
        </select>
      </label>
      {layout.backId ? (
        <div className="ss-back-preview">
          <PhotoThumb id={layout.backId} label={`Shared back ${backName}`} />
          <p>{backName} is the shared back. It will not appear in the card list.</p>
        </div>
      ) : <p>No custom back. Every included photograph stays a card face.</p>}
    </div>
  );
}

function ReliquaryOrder() {
  const policy = useScriptorium((state) => state.outputPolicy);
  const setPolicy = useScriptorium((state) => state.setOutputPolicy);
  const batch = useScriptorium((state) => state.batch);
  const ids = exportIds(batch);
  const layout = partitionCollection(ids, policy.cardOrder, policy.sharedBackSourceId);
  const names = new Map(batch.sources.map((source) => [source.id, source.filename]));
  const faceNumber = new Map(layout.faces.map((id, index) => [id, index + 1]));
  const move = (id: string, delta: number) => {
    const index = layout.order.indexOf(id);
    const next = index + delta;
    if (index < 0 || next < 0 || next >= layout.order.length) return;
    const copy = layout.order.slice();
    const [item] = copy.splice(index, 1);
    copy.splice(next, 0, item);
    setPolicy({ cardOrder: copy });
  };
  return (
    <div className="ss-policy">
      <p>Card order follows the collection unless you move a photograph. Moving a card does not measure it again. Placeholder names follow the card faces, after the shared back is left out.</p>
      <div className="ss-order" aria-label="Card order">
        {layout.order.map((id, index) => {
          const face = faceNumber.get(id);
          const label = face ? `Card ${String(face).padStart(3, "0")}` : "Shared back";
          const filename = names.get(id) ?? id;
          return (
            <div className="ss-order-row" key={id}>
              <PhotoThumb id={id} label={filename} />
              <span><strong>{label}</strong><small>{filename}</small></span>
              <button type="button" className="ss-step" aria-label={`Move ${filename} earlier`} disabled={index === 0} onClick={() => move(id, -1)}>Up</button>
              <button type="button" className="ss-step" aria-label={`Move ${filename} later`} disabled={index === layout.order.length - 1} onClick={() => move(id, 1)}>Down</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PhotoThumb({ id, label }: { id: string; label: string }) {
  const epoch = useScriptorium((state) => state.previewEpoch);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => { requestSourcePreview(id); }, [id]);
  useEffect(() => {
    const canvas = canvasRef.current;
    const preview: StridePreview | null = getSourcePreview(id);
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!preview || !ctx) {
      canvas.width = 28;
      canvas.height = 40;
      if (ctx) {
        ctx.fillStyle = "#121416";
        ctx.fillRect(0, 0, 28, 40);
      }
      return;
    }
    canvas.width = preview.width;
    canvas.height = preview.height;
    const image = ctx.createImageData(preview.width, preview.height);
    image.data.set(preview.data);
    ctx.putImageData(image, 0, 0);
  }, [id, epoch]);
  return <canvas ref={canvasRef} className="ss-thumb" aria-label={label} />;
}

function ThresholdEstimate({ batch, policy }: { batch: ReturnType<typeof useScriptorium.getState>["batch"]; policy: OutputPolicy }) {
  const profile = thresholdProfile(policy.thresholdProfile);
  const frozen = batch.frozen?.sources ?? [];
  const natives = batch.sources.flatMap((source) => {
    const canvas = latestCandidate(batch, source.id)?.canvas;
    return canvas ? [{ sourceId: source.id, width: canvas.width, height: canvas.height }] : [];
  });
  let dims = frozen.map((source) => ({ width: source.canvas.width, height: source.canvas.height }));
  let plannedNote = "";
  if (!dims.length && natives.length) {
    const planned = planOutputs(natives, policy);
    if (planned.ok) {
      dims = planned.outputs.map((item) => item.canvas);
      plannedNote = planned.note;
    } else plannedNote = `${planned.reason} ${planned.alternative}`;
  }
  const budget = profile.budget ? `${Math.round(profile.budget[0] / 1000)}–${Math.round(profile.budget[1] / 1000)} KB` : "no byte target";
  const estimate = dims.length ? estimateCollectionSize(dims, profile.id) : null;
  return (
    <>
      <p>{profile.summary} Preferred per image: {budget}. Ceiling {profile.longEdge ? `${profile.longEdge} px` : "measured size"}. Current importer: ordinary faces {TTOS_CURRENT.ordinaryCardLongEdge} px, backs {TTOS_CURRENT.cardBackLongEdge} px, table backgrounds {TTOS_CURRENT.tableBackgroundLongEdge} px, JPEG, {TTOS_CURRENT.maxCards} cards, {formatBytes(TTOS_CURRENT.maxUnpackedBytes)}. Backs and table backgrounds were not modified. A future-ready collection is not stopped by those limits.</p>
      <p>{compatibilityNote(profile.id)}</p>
      {estimate ? <p>{estimate.observed ? "Measured encoded size" : "Estimated collection size"} about {formatBytes(estimate.bytes)} for {dims.length} image{dims.length === 1 ? "" : "s"}. {estimate.note} {plannedNote} {estimate.observed ? "Those bytes were already encoded." : "Actual encoded sizes appear after Create export."}</p> : <p>Estimated collection size appears after a photograph is imported. It will be labeled as an estimate, not a measured file. {plannedNote}</p>}
    </>
  );
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1000) return `${Math.round(bytes / 1000)} KB`;
  return `${bytes} bytes`;
}

function DeckMark() {
  return (
    <svg className="ss-deck-mark" viewBox="0 0 24 32" width="16" height="22" aria-hidden="true">
      <rect x="3" y="2" width="18" height="28" rx="2" />
      <path d="M12 9.5 L16 16 L12 22.5 L8 16 Z" />
    </svg>
  );
}

function sizeLine(batch: ReturnType<typeof useScriptorium.getState>["batch"], policy: OutputPolicy): string {
  const planned = plannedCanvases(batch, policy);
  if (!planned) return "Planned output size appears after the object is measured. Nothing is capped at 2048 or 4096.";
  if (!planned.count) return planned.range;
  const range = planned.range;
  const count = planned.count;
  if (policy.fidelity === "threshold") {
    const profile = thresholdProfile(policy.thresholdProfile);
    if (!profile.budget || profile.encoding === "png") return `Planned output ${range}. ${count} archival image${count === 1 ? "" : "s"} at the measured size. Lossless PNG. No byte-target reduction. The encoded size is known only after export.`;
    const low = profile.budget[0] * count;
    const high = profile.budget[1] * count;
    const unit = policy.package === "studio" ? "prepared" : "JPEG";
    const observed = profile.id === "standard"
      ? " One inspected 20-image Standard set was about 12.7 MB of JPEG after artificial padding was made opaque, and 37.8 MB when five thin transparent edges stayed PNG."
      : "";
    return `Planned output ${range}. ${count} ${unit} image${count === 1 ? "" : "s"}. Preferred ${Math.round(profile.budget[0] / 1000)}–${Math.round(profile.budget[1] / 1000)} KB each is a target, not a limit, about ${formatBytes(low)}–${formatBytes(high)} if every image lands in that band. Detailed photographs may be kept larger.${observed} This collection is measured after export.`;
  }
  return `Planned output ${range}. ${count} verified PNG master${count === 1 ? "" : "s"}. The encoded size is known after export.`;
}

function diagnosticLine(batch: ReturnType<typeof useScriptorium.getState>["batch"], policy: OutputPolicy): string {
  const planned = plannedCanvases(batch, policy);
  if (!planned?.canvases.length) return "Uncompressed raster size is not known until the object is measured. It is an intermediate RGBA workload, not the encoded archive.";
  return `${uncompressedRasterNote(planned.canvases)} This is the intermediate straight-alpha workload, not the encoded JPEG or PNG archive size.`;
}

function plannedCanvases(batch: ReturnType<typeof useScriptorium.getState>["batch"], policy: OutputPolicy): { range: string; count: number; canvases: Array<{ canvas: { width: number; height: number } }> } | null {
  const frozen = batch.frozen?.sources ?? [];
  let refusal = "";
  const canvases = frozen.length
    ? frozen.map((source) => ({ canvas: source.canvas }))
    : (() => {
        const natives = batch.sources.flatMap((source) => {
          const canvas = latestCandidate(batch, source.id)?.canvas;
          return canvas ? [{ sourceId: source.id, width: canvas.width, height: canvas.height }] : [];
        });
        if (!natives.length) return [];
        const planned = planOutputs(natives, policy);
        if (!planned.ok) {
          refusal = `${planned.reason} ${planned.alternative}`;
          return [];
        }
        return planned.outputs;
      })();
  if (!canvases.length) return refusal ? { range: refusal, count: 0, canvases: [] } : null;
  const widths = canvases.map((item) => item.canvas.width);
  const heights = canvases.map((item) => item.canvas.height);
  const same = widths.every((width) => width === widths[0]) && heights.every((height) => height === heights[0]);
  const range = same ? `${widths[0]}×${heights[0]}` : `${Math.min(...widths)}×${Math.min(...heights)} to ${Math.max(...widths)}×${Math.max(...heights)}`;
  return { range, count: canvases.length, canvases };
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
