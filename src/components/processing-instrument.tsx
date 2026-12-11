import { useEffect, useId, useState } from "react";
import { presentationMode, type PrepStage } from "@/lib/scriptorium/output-policy.ts";

export type InstrumentScene = PrepStage | "export";

type Pt = [number, number];

const CARD: Pt[] = [
  [104, 74],
  [250, 66],
  [266, 140],
  [88, 148],
];

const SCENE_WORD: Record<InstrumentScene, string> = {
  discover: "ACQUIRE",
  measure: "MEASURE",
  collective: "CORRESPOND",
  recover: "RECOVER",
  validate: "VALIDATE",
  finished: "VALIDATE",
  export: "ARCHIVE",
};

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
  const rawId = useId().replace(/:/g, "");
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
  const well = `ss-well-${rawId}`;
  const vig = `ss-vig-${rawId}`;
  const scan = `ss-scan-${rawId}`;
  const sheen = `ss-sheen-${rawId}`;
  const glow = `ss-glow-${rawId}`;
  const plot = `ss-plot-${rawId}`;
  return (
    <figure className="ss-instrument" data-motion={motion} data-scene={scene} data-verified={verified ? "true" : "false"} aria-label={label || "Preparing the collection"}>
      <div className="ss-chamber" aria-hidden="true">
        <svg viewBox="0 0 360 250" role="img">
          <defs>
            <linearGradient id={well} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#221c10" />
              <stop offset="0.42" stopColor="#0c0b08" />
              <stop offset="1" stopColor="#070605" />
            </linearGradient>
            <radialGradient id={vig} cx="50%" cy="40%" r="68%">
              <stop offset="0" stopColor="#000" stopOpacity="0" />
              <stop offset="0.7" stopColor="#000" stopOpacity="0.08" />
              <stop offset="1" stopColor="#000" stopOpacity="0.78" />
            </radialGradient>
            <pattern id={scan} width="3" height="3" patternUnits="userSpaceOnUse">
              <rect className="ss-scan-bit" width="3" height="1" />
            </pattern>
            <linearGradient id={sheen} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#fff6c8" stopOpacity="0.16" />
              <stop offset="1" stopColor="#fff6c8" stopOpacity="0" />
            </linearGradient>
            <filter id={glow} x="-8%" y="-8%" width="116%" height="116%">
              <feGaussianBlur stdDeviation="0.65" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <clipPath id={plot}>
              <rect x="34" y="48" width="292" height="108" rx="8" />
            </clipPath>
          </defs>
          <rect className="ss-plate" x="2" y="2" width="356" height="246" rx="26" />
          <Screw x={13} y={12} />
          <Screw x={347} y={12} />
          <Screw x={13} y={238} />
          <Screw x={347} y={238} />
          <rect className="ss-lip" x="20" y="16" width="320" height="218" rx="16" />
          <rect className="ss-glass" x="28" y="24" width="304" height="202" rx="12" style={{ fill: `url(#${well})` }} />
          <rect className="ss-vignette" x="28" y="24" width="304" height="202" rx="12" style={{ fill: `url(#${vig})` }} />
          <rect className="ss-scan" x="28" y="24" width="304" height="202" rx="12" style={{ fill: `url(#${scan})` }} />
          <ellipse className="ss-sheen" cx="180" cy="36" rx="100" ry="12" style={{ fill: `url(#${sheen})` }} />
          <text className="ss-mode" x="40" y="42">{SCENE_WORD[scene]}</text>
          <rect className="ss-frame" x="34" y="48" width="292" height="108" rx="8" />
          <g clipPath={`url(#${plot})`} filter={`url(#${glow})`}>
            {scene === "discover" && <Discover fraction={fraction} />}
            {scene === "measure" && <Measure fraction={fraction} />}
            {scene === "collective" && <Collective fraction={fraction} />}
            {scene === "recover" && <Recover recovered={recovered} fraction={fraction} />}
            {scene === "validate" && <Validate verified={verified} fraction={fraction} />}
            {scene === "export" && <Archive fraction={fraction} verified={verified} />}
          </g>
          <Capsule sourceIndex={sourceIndex} sourceTotal={sourceTotal} percent={percent} indeterminate={indeterminate} />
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
  return String(Math.min(999, safe)).padStart(3, "0");
}

function Screw({ x, y }: { x: number; y: number }) {
  return (
    <g className="ss-screw">
      <circle cx={x} cy={y} r="3.1" />
      <line x1={x - 1.7} y1={y} x2={x + 1.7} y2={y} />
    </g>
  );
}

function mix(a: Pt, b: Pt, t: number): Pt {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function centerOf(corners: Pt[]): Pt {
  return [
    corners.reduce((sum, point) => sum + point[0], 0) / corners.length,
    corners.reduce((sum, point) => sum + point[1], 0) / corners.length,
  ];
}

function expand(corners: Pt[], amount: number): Pt[] {
  const [cx, cy] = centerOf(corners);
  return corners.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    const length = Math.hypot(dx, dy) || 1;
    return [x + (dx / length) * amount, y + (dy / length) * amount];
  });
}

function WireCard({ corners, cols = 6, rows = 4, grid = true, className = "" }: { corners: Pt[]; cols?: number; rows?: number; grid?: boolean; className?: string }) {
  const [tl, tr, br, bl] = corners;
  const lines = [];
  if (grid) {
    for (let index = 1; index < cols; index += 1) {
      const t = index / cols;
      const top = mix(tl, tr, t);
      const bottom = mix(bl, br, t);
      lines.push(<line key={`v${index}`} x1={top[0]} y1={top[1]} x2={bottom[0]} y2={bottom[1]} />);
    }
    for (let index = 1; index < rows; index += 1) {
      const t = index / rows;
      const left = mix(tl, bl, t);
      const right = mix(tr, br, t);
      lines.push(<line key={`h${index}`} x1={left[0]} y1={left[1]} x2={right[0]} y2={right[1]} />);
    }
  }
  return (
    <g className={className}>
      <polygon points={corners.map((point) => point.join(",")).join(" ")} />
      {grid ? <g className="ss-grid">{lines}</g> : null}
    </g>
  );
}

function Reticle({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  const ticks = [];
  for (let index = 0; index < 32; index += 1) {
    const angle = (index / 32) * Math.PI * 2 - Math.PI / 2;
    const inner = index % 4 === 0 ? r + 1 : r + 4;
    const outer = r + 9;
    ticks.push(
      <line key={index} x1={cx + Math.cos(angle) * inner} y1={cy + Math.sin(angle) * inner} x2={cx + Math.cos(angle) * outer} y2={cy + Math.sin(angle) * outer} />,
    );
  }
  return (
    <g className="ss-reticle">
      <circle cx={cx} cy={cy} r={r} />
      <circle cx={cx} cy={cy} r={r * 0.34} />
      {ticks}
      <line x1={cx - r - 8} y1={cy} x2={cx - r + 1} y2={cy} />
      <line x1={cx + r - 1} y1={cy} x2={cx + r + 8} y2={cy} />
      <line x1={cx} y1={cy - r - 8} x2={cx} y2={cy - r + 1} />
      <line x1={cx} y1={cy + r - 1} x2={cx} y2={cy + r + 8} />
    </g>
  );
}

function Brackets({ inset }: { inset: number }) {
  const x0 = 62 + inset;
  const y0 = 62 + inset * 0.4;
  const x1 = 298 - inset;
  const y1 = 146 - inset * 0.3;
  const arm = 14;
  return (
    <g className="ss-brackets">
      <path d={`M ${x0} ${y0 + arm} V ${y0} H ${x0 + arm}`} />
      <path d={`M ${x1 - arm} ${y0} H ${x1} V ${y0 + arm}`} />
      <path d={`M ${x1} ${y1 - arm} V ${y1} H ${x1 - arm}`} />
      <path d={`M ${x0 + arm} ${y1} H ${x0} V ${y1 - arm}`} />
    </g>
  );
}

function Discover({ fraction }: { fraction: number }) {
  const tighten = (1 - Math.min(1, Math.max(0, fraction))) * 12;
  const y = 74 + Math.min(1, Math.max(0, fraction)) * 60;
  return (
    <g className="ss-move ss-sweep">
      <Brackets inset={tighten} />
      <WireCard corners={expand(CARD, tighten)} grid={false} className="ss-dim ss-dashed" />
      <line className="ss-beam" x1="46" y1={y} x2="314" y2={y - 5} />
    </g>
  );
}

function Measure({ fraction }: { fraction: number }) {
  const active = Math.ceil(Math.min(1, Math.max(0, fraction)) * 4);
  const [cx, cy] = centerOf(CARD);
  return (
    <g className="ss-move ss-lattice">
      <WireCard corners={CARD} />
      <Reticle cx={cx} cy={cy} r={22} />
      {CARD.map((point, index) => (
        <circle key={index} className={index < active ? "ss-lamp" : "ss-lamp ss-dim-lamp"} cx={point[0]} cy={point[1]} r="2.7" />
      ))}
    </g>
  );
}

function Collective({ fraction }: { fraction: number }) {
  const shown = Math.min(1, Math.max(0, fraction));
  const cards: Pt[][] = [
    [[52, 88], [120, 80], [128, 142], [46, 148]],
    [[146, 66], [224, 62], [234, 128], [138, 134]],
    [[244, 86], [314, 80], [308, 142], [238, 148]],
  ];
  const centers = cards.map(centerOf);
  return (
    <g className="ss-move ss-constellation" style={{ opacity: 0.4 + shown * 0.6 }}>
      {cards.map((corners, index) => <WireCard key={index} corners={corners} cols={4} rows={3} />)}
      <line className="ss-link" x1={centers[0][0]} y1={centers[0][1]} x2={centers[1][0]} y2={centers[1][1]} />
      <line className="ss-link" x1={centers[1][0]} y1={centers[1][1]} x2={centers[2][0]} y2={centers[2][1]} />
    </g>
  );
}

function Recover({ recovered, fraction }: { recovered: boolean; fraction: number }) {
  const pull = Math.min(1, Math.max(0, fraction)) * 14;
  return (
    <g className="ss-move ss-recover">
      <WireCard corners={expand(CARD, 16 - pull)} grid={false} className="ss-proposal ss-dashed" />
      <WireCard corners={CARD} grid={recovered} className={recovered ? "ss-solid" : ""} />
      {!recovered && <circle className="ss-warn" cx={CARD[2][0]} cy={CARD[2][1]} r="3.1" />}
    </g>
  );
}

function Validate({ verified, fraction }: { verified: boolean; fraction: number }) {
  const active = verified ? 4 : Math.ceil(Math.min(1, Math.max(0, fraction)) * 4);
  const [cx, cy] = centerOf(CARD);
  return (
    <g className="ss-move ss-validate">
      <WireCard corners={CARD} className={verified ? "ss-solid" : "ss-dim"} />
      <Reticle cx={cx} cy={cy} r={verified ? 16 : 24} />
      {CARD.map((point, index) => (
        <circle key={index} className={index < active ? (verified ? "ss-lamp ss-ok" : "ss-lamp") : "ss-lamp ss-dim-lamp"} cx={point[0]} cy={point[1]} r="3" />
      ))}
      {verified && <path className="ss-ok-stroke" d={`M ${cx - 8} ${cy + 1} l 6 6 l 12 -14`} />}
    </g>
  );
}

function Archive({ fraction, verified }: { fraction: number; verified: boolean }) {
  const step = Math.min(1, Math.max(0, fraction));
  const plates = [0, 1, 2].map((index) => {
    const rise = index * 14;
    const inset = index * 7;
    return [
      [112 + inset, 118 - rise],
      [248 - inset, 112 - rise],
      [260 - inset, 138 - rise],
      [100 + inset, 144 - rise],
    ] as Pt[];
  });
  const seal = centerOf(plates[2]);
  return (
    <g className="ss-move ss-archive">
      <line className="ss-dim" x1="52" y1="150" x2="308" y2="150" />
      {plates.map((corners, index) => (
        <WireCard key={index} corners={corners} grid={false} className={step > index * 0.28 ? "ss-solid" : "ss-dashed"} />
      ))}
      {verified && step >= 1 && <circle className="ss-lamp ss-ok" cx={seal[0]} cy={seal[1]} r="3.2" />}
    </g>
  );
}

const SEGMENT_MASK: Record<string, number> = {
  "0": 0b1111110,
  "1": 0b0110000,
  "2": 0b1101101,
  "3": 0b1111001,
  "4": 0b0110011,
  "5": 0b1011011,
  "6": 0b1011111,
  "7": 0b1110000,
  "8": 0b1111111,
  "9": 0b1111011,
  "-": 0b0000001,
};

function Digit({ char, x, y, w, h }: { char: string; x: number; y: number; w: number; h: number }) {
  const mask = SEGMENT_MASK[char] ?? 0;
  const t = Math.max(1.7, w * 0.2);
  const mid = h / 2;
  const horiz = (yy: number) => {
    const inset = t * 0.65;
    return `M ${x + inset} ${yy} L ${x + w - inset} ${yy} L ${x + w} ${yy + t / 2} L ${x + w - inset} ${yy + t} L ${x + inset} ${yy + t} L ${x} ${yy + t / 2} Z`;
  };
  const vert = (xx: number, yy: number, len: number) => {
    const inset = t * 0.55;
    return `M ${xx + t / 2} ${yy} L ${xx + t} ${yy + inset} L ${xx + t} ${yy + len - inset} L ${xx + t / 2} ${yy + len} L ${xx} ${yy + len - inset} L ${xx} ${yy + inset} Z`;
  };
  const shapes = [
    horiz(y),
    vert(x + w - t, y + t * 0.15, mid - t * 0.2),
    vert(x + w - t, y + mid + t * 0.15, mid - t * 0.35),
    horiz(y + h - t),
    vert(x, y + mid + t * 0.15, mid - t * 0.35),
    vert(x, y + t * 0.15, mid - t * 0.2),
    horiz(y + mid - t / 2),
  ];
  return (
    <g>
      {shapes.map((d, index) => (
        <path key={index} d={d} className={(mask & (1 << (6 - index))) !== 0 ? "ss-seg" : "ss-seg-off"} />
      ))}
    </g>
  );
}

function Segments({ text, x, y }: { text: string; x: number; y: number }) {
  const w = 11;
  const h = 20;
  const advance = 15;
  return (
    <g>
      {text.split("").map((char, index) => <Digit key={index} char={char} x={x + index * advance} y={y} w={w} h={h} />)}
    </g>
  );
}

function Capsule({ sourceIndex, sourceTotal, percent, indeterminate }: { sourceIndex: number; sourceTotal: number; percent: number; indeterminate: boolean }) {
  const y = 186;
  const group = 15 * 2 + 11;
  const srcX = 54;
  const totalX = srcX + group + 18;
  const ovrX = totalX + group + 26;
  const colonX = srcX + group + 9;
  return (
    <g className="ss-capsule-wrap">
      <rect className="ss-capsule" x="40" y="164" width="280" height="52" rx="12" />
      <text className="ss-cap-label" x={srcX} y="178">SOURCE</text>
      <Segments text={pad(sourceIndex)} x={srcX} y={y} />
      <circle className="ss-seg" cx={colonX} cy={y + 6} r="1.15" />
      <circle className="ss-seg" cx={colonX} cy={y + 14} r="1.15" />
      <Segments text={pad(sourceTotal)} x={totalX} y={y} />
      <text className="ss-cap-label" x={ovrX} y="178">OVERALL</text>
      <Segments text={indeterminate ? "---" : String(percent).padStart(3, "0")} x={ovrX} y={y} />
      {!indeterminate && <text className="ss-cap-unit" x={ovrX + group + 5} y="204">%</text>}
    </g>
  );
}
