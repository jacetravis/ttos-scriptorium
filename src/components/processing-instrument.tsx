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
  examined = 0,
  resolved = 0,
  recovery = 0,
  pass = 0,
  sourceIndex = 0,
  sourceTotal = 0,
  attempts = 0,
}: {
  stage: PrepStage;
  fraction: number;
  overall: number;
  label: string;
  verified: boolean;
  recovered: boolean;
  exporting: boolean;
  examined?: number;
  resolved?: number;
  recovery?: number;
  pass?: number;
  sourceIndex?: number;
  sourceTotal?: number;
  attempts?: number;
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
  const indeterminate = !verified && overall <= 0 && fraction <= 0;
  const stagePercent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <figure className="ss-instrument" data-motion={motion} data-scene={scene} data-verified={verified ? "true" : "false"} aria-label={label || "Preparing the collection"}>
      <div className="ss-chamber" aria-hidden="true">
        <svg viewBox="0 0 360 220" role="img">
          <defs>
            <linearGradient id="ss-glass" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#141a1a" />
              <stop offset="1" stopColor="#090c0c" />
            </linearGradient>
          </defs>
          <rect className="ss-chamber-well" x="6" y="6" width="348" height="208" rx="16" />
          <rect x="14" y="14" width="332" height="192" rx="10" fill="url(#ss-glass)" stroke="#76A9AC" strokeOpacity="0.35" />
          <PerspectiveGrid />
          {scene === "discover" && <Discover fraction={fraction} />}
          {scene === "measure" && <Measure fraction={fraction} />}
          {scene === "collective" && <Collective fraction={fraction} />}
          {scene === "recover" && <Recover recovered={recovered} fraction={fraction} />}
          {(scene === "validate") && <Validate verified={verified} fraction={fraction} />}
          {scene === "export" && <Archive fraction={fraction} verified={verified} />}
        </svg>
      </div>
      <div className="ss-readout" aria-label="Preparation telemetry">
        <span>SOURCE {pad(sourceIndex)} / {pad(sourceTotal)}</span>
        <span>PASS {pad(pass)}</span>
        <span>EXAMINED {pad(examined)}</span>
        <span>RESOLVED {pad(resolved)}</span>
        <span>RECOVERY {pad(recovery)}</span>
        <span>ATTEMPTS {pad(attempts)}</span>
        <span>OVERALL {indeterminate ? "—" : `${String(percent).padStart(3, "0")}%`}</span>
      </div>
      <figcaption>
        <div className={`ss-progress ${indeterminate ? "ss-indeterminate" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={indeterminate ? undefined : percent} aria-valuetext={label}>
          <span style={indeterminate ? undefined : { width: `${percent}%` }} />
        </div>
        <strong>{label || "Working"}</strong>
        <small className="ss-stage-fraction">{scene} · {indeterminate ? "measuring" : `${stagePercent}% of this stage`}</small>
      </figcaption>
    </figure>
  );
}

function pad(value: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return String(safe).padStart(3, "0");
}

function PerspectiveGrid() {
  const lines = [];
  for (let index = 0; index < 7; index++) {
    const x = 40 + index * 46;
    lines.push(<line key={`v${index}`} x1={x} y1="168" x2={180 + (x - 180) * 0.28} y2="42" />);
  }
  for (let index = 0; index < 5; index++) {
    const y = 58 + index * 28;
    const inset = index * 10;
    lines.push(<line key={`h${index}`} x1={28 + inset} y1={y} x2={332 - inset} y2={y - index * 2} />);
  }
  return <g className="ss-grid">{lines}</g>;
}

function Discover({ fraction }: { fraction: number }) {
  const sweep = 48 + Math.min(1, Math.max(0, fraction)) * 120;
  return (
    <g className="ss-move ss-sweep">
      <path className="ss-dashed" d="M92 78 H250 L268 156 H108 Z" />
      <path d="M104 86 H236 L250 148 H118 Z" />
      <line className="ss-cyan" x1="36" y1={sweep} x2="324" y2={sweep - 8} />
      <circle cx="104" cy="86" r="2.4" />
      <circle cx="236" cy="86" r="2.4" />
      <circle cx="250" cy="148" r="2.4" />
      <circle cx="118" cy="148" r="2.4" />
    </g>
  );
}

function Measure({ fraction }: { fraction: number }) {
  const active = Math.ceil(Math.min(1, Math.max(0, fraction)) * 4);
  return (
    <g className="ss-move ss-lattice">
      <circle cx="180" cy="112" r="62" />
      <circle cx="180" cy="112" r="46" className="ss-cyan" />
      {Array.from({ length: 24 }, (_, index) => {
        const angle = (index / 24) * Math.PI * 2;
        const inner = index % 2 ? 66 : 70;
        return <line key={index} x1={180 + Math.cos(angle) * inner} y1={112 + Math.sin(angle) * inner} x2={180 + Math.cos(angle) * 76} y2={112 + Math.sin(angle) * 76} />;
      })}
      <path d="M128 84 H214 L232 146 H146 Z" />
      <line x1="128" y1="84" x2="96" y2="58" />
      <line x1="214" y1="84" x2="262" y2="52" />
      <line x1="232" y1="146" x2="286" y2="168" />
      <line x1="146" y1="146" x2="92" y2="164" />
      <circle cx="128" cy="84" r="3" className={active >= 1 ? "ss-lit" : ""} />
      <circle cx="214" cy="84" r="3" className={active >= 2 ? "ss-lit" : ""} />
      <circle cx="232" cy="146" r="3" className={active >= 3 ? "ss-lit" : ""} />
      <circle cx="146" cy="146" r="3" className={active >= 4 ? "ss-lit" : ""} />
    </g>
  );
}

function Collective({ fraction }: { fraction: number }) {
  const shown = Math.min(1, Math.max(0, fraction));
  return (
    <g className="ss-move ss-constellation" style={{ opacity: 0.45 + shown * 0.55 }}>
      <path d="M48 92 H108 L116 150 H56 Z" />
      <path d="M138 70 H214 L226 142 H150 Z" />
      <path d="M236 96 H314 L304 154 H246 Z" />
      <line className="ss-cyan" x1="112" y1="118" x2="146" y2="104" />
      <line className="ss-cyan" x1="214" y1="108" x2="242" y2="122" />
      <line className="ss-cyan" x1="116" y1="150" x2="150" y2="142" />
    </g>
  );
}

function Recover({ recovered, fraction }: { recovered: boolean; fraction: number }) {
  const pull = Math.min(1, Math.max(0, fraction)) * 6;
  return (
    <g className="ss-move ss-recover">
      <path className="ss-dashed" d={`M${98 - pull} 64 H${248 + pull} L${262 + pull} 160 H${84 - pull} Z`} />
      <path className="ss-dashed" d="M110 78 H232 L240 146 H122 Z" />
      <path className={recovered ? "ss-solid" : "ss-proposal"} d="M118 88 H222 L228 138 H128 Z" />
      {!recovered && <circle className="ss-warn" cx="228" cy="138" r="3" />}
    </g>
  );
}

function Validate({ verified }: { verified: boolean; fraction: number }) {
  return (
    <g className="ss-move ss-validate">
      <circle cx="180" cy="112" r="74" className="ss-cyan" />
      <path d="M112 78 H232 L246 150 H126 Z" />
      <circle cx="112" cy="78" r="3.2" className={verified ? "ss-ok" : "ss-lit"} />
      <circle cx="232" cy="78" r="3.2" className={verified ? "ss-ok" : "ss-lit"} />
      <circle cx="246" cy="150" r="3.2" className={verified ? "ss-ok" : "ss-lit"} />
      <circle cx="126" cy="150" r="3.2" className={verified ? "ss-ok" : "ss-lit"} />
      {verified && <path className="ss-checks" d="M164 112 l8 8 l16 -18" />}
    </g>
  );
}

function Archive({ fraction, verified }: { fraction: number; verified: boolean }) {
  const step = Math.min(1, Math.max(0, fraction));
  return (
    <g className="ss-move ss-archive">
      <rect x="118" y="118" width="92" height="40" rx="3" className={step > 0.15 ? "ss-solid" : "ss-dashed"} />
      <rect x="132" y="96" width="92" height="40" rx="3" className={step > 0.4 ? "ss-solid" : "ss-dashed"} />
      <rect x="146" y="74" width="92" height="40" rx="3" className={step > 0.7 ? "ss-solid" : "ss-dashed"} />
      <path d="M78 168 H286" />
      {verified && step >= 1 && <circle className="ss-ok" cx="286" cy="168" r="3.4" />}
    </g>
  );
}
