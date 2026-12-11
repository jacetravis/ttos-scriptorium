import { useEffect, useState } from "react";
import { presentationMode, type PrepStage } from "@/lib/scriptorium/output-policy.ts";

export type InstrumentScene = PrepStage | "export";

export function ProcessingInstrument({
  stage,
  fraction,
  overall,
  label,
  verified,
  recovered,
  exporting,
}: {
  stage: PrepStage;
  fraction: number;
  overall: number;
  label: string;
  verified: boolean;
  recovered: boolean;
  exporting: boolean;
}) {
  const [motion, setMotion] = useState<"static" | "animated">("animated");
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setMotion(presentationMode({ reduced: media.matches, hidden: document.hidden }));
    update();
    media.addEventListener("change", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      media.removeEventListener("change", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  const scene: InstrumentScene = exporting ? "export" : stage === "finished" ? "validate" : stage;
  const percent = Math.round(Math.min(1, Math.max(0, overall)) * 100);
  return (
    <figure className="ss-instrument" data-motion={motion} data-scene={scene} aria-label={label || "Preparing the collection"}>
      <div className="ss-chamber" aria-hidden="true">
        <svg viewBox="0 0 320 180" role="img">
          <rect className="ss-chamber-well" x="8" y="8" width="304" height="164" rx="18" />
          <g className="ss-grid">
            {Array.from({ length: 7 }, (_, index) => (
              <line key={`v${index}`} x1={40 + index * 40} y1="22" x2={40 + index * 40} y2="158" />
            ))}
            {Array.from({ length: 4 }, (_, index) => (
              <line key={`h${index}`} x1="24" y1={36 + index * 36} x2="296" y2={36 + index * 36} />
            ))}
          </g>
          {scene === "discover" && <Discover />}
          {scene === "measure" && <Measure />}
          {scene === "collective" && <Collective />}
          {scene === "recover" && <Recover recovered={recovered} />}
          {scene === "validate" && <Validate verified={verified} />}
          {scene === "export" && <Archive />}
        </svg>
      </div>
      <figcaption>
        <div className="ss-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={label}>
          <span style={{ width: `${percent}%` }} />
        </div>
        <strong>{label || "Working"}</strong>
        <small>{exporting ? "Export progress is separate from preparation." : verified ? "Preparation can reach complete only when the collection is actually ready." : "This picture is a measurement instrument. It is not your photograph."}</small>
      </figcaption>
      <small className="ss-stage-fraction">{scene} · {Math.round(Math.min(1, Math.max(0, fraction)) * 100)}% of this stage</small>
    </figure>
  );
}

function Discover() {
  return (
    <g className="ss-move ss-sweep">
      <path d="M78 48 H150 L168 132 H96 Z" />
      <line x1="70" y1="40" x2="250" y2="40" />
      <circle cx="78" cy="48" r="3.2" />
      <circle cx="150" cy="48" r="3.2" />
      <circle cx="168" cy="132" r="3.2" />
      <circle cx="96" cy="132" r="3.2" />
    </g>
  );
}

function Measure() {
  return (
    <g className="ss-move ss-lattice">
      <path d="M86 44 H236 V136 H86 Z" />
      <line x1="86" y1="44" x2="236" y2="44" />
      <line x1="236" y1="44" x2="236" y2="136" />
      <line x1="70" y1="90" x2="250" y2="90" />
      <line x1="160" y1="28" x2="160" y2="152" />
      <circle cx="86" cy="44" r="3" />
      <circle cx="236" cy="44" r="3" />
      <circle cx="236" cy="136" r="3" />
      <circle cx="86" cy="136" r="3" />
    </g>
  );
}

function Collective() {
  return (
    <g className="ss-move ss-constellation">
      <path d="M46 58 H96 L104 112 H54 Z" />
      <path d="M132 46 H196 L208 120 H144 Z" />
      <path d="M214 70 H286 L276 128 H224 Z" />
      <line x1="100" y1="84" x2="140" y2="82" />
      <line x1="196" y1="84" x2="220" y2="96" />
    </g>
  );
}

function Recover({ recovered }: { recovered: boolean }) {
  return (
    <g className="ss-move ss-recover">
      <path className="ss-dashed" d="M92 40 H228 L240 140 H80 Z" />
      <path className={recovered ? "ss-solid" : "ss-proposal"} d="M98 52 H220 L228 132 H90 Z" />
    </g>
  );
}

function Validate({ verified }: { verified: boolean }) {
  return (
    <g className="ss-move ss-validate">
      <path d="M90 50 H230 L238 132 H98 Z" />
      {verified && (
        <g className="ss-checks">
          <path d="M118 78 l6 6 l12 -14" />
          <path d="M168 78 l6 6 l12 -14" />
        </g>
      )}
    </g>
  );
}

function Archive() {
  return (
    <g className="ss-move ss-archive">
      <rect x="108" y="58" width="78" height="64" rx="4" />
      <rect x="122" y="46" width="78" height="64" rx="4" />
      <rect x="136" y="34" width="78" height="64" rx="4" />
      <path d="M78 146 H242" />
    </g>
  );
}
