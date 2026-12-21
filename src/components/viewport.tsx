import { useEffect, useRef, useState, type ReactNode } from "react";
import { applyH, canonicalToView, fitView, screenToSource, sourceToScreen, viewDimensions, viewToCanonical, type View } from "@/lib/scriptorium/geometry.ts";
import { getOriginal, getPreviewRaster, useScriptorium } from "@/lib/scriptorium/store.ts";
import { anchorFor, evidenceForCandidate, latestCandidate, observationKind, primaryBoundary } from "@/lib/scriptorium/plan.ts";
import { registerBitmapClear } from "@/lib/scriptorium/caches.ts";
import type { BoundaryDef, EdgeId, Point, Quad } from "@/lib/scriptorium/types.ts";
import { EDGE_IDS } from "@/lib/scriptorium/types.ts";
import { findingModel, loupeGeometry, readMeter, stepLoupe } from "@/lib/scriptorium/present.ts";

const NO_BOUNDARIES: BoundaryDef[] = [];

export function WorkMeter({ busy }: { busy: string }) {
  const meter = readMeter(busy);
  const ratio = meter.done != null && meter.total ? Math.max(0, Math.min(1, meter.done / meter.total)) : null;
  return (
    <div className="meter px-3 py-2" role="status" aria-live="polite">
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-display text-base leading-none">{meter.label}</p>
        {ratio != null ? <p className="text-xs text-muted">{Math.round(ratio * 100)}%</p> : null}
      </div>
      <div
        className="meter-track mt-2"
        role="progressbar"
        aria-label={meter.label}
        aria-valuemin={0}
        aria-valuemax={meter.total ?? undefined}
        aria-valuenow={meter.done ?? undefined}
      >
        <div className={ratio == null ? "meter-fill meter-fill-indet" : "meter-fill"} style={ratio == null ? undefined : { width: `${ratio * 100}%` }} />
      </div>
    </div>
  );
}

function cssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export function Viewport({ leading, trailing }: { leading?: ReactNode; trailing?: ReactNode } = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<View>({ scale: 1, tx: 0, ty: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ kind: "pan" | "corner"; index: number; lx: number; ly: number } | null>(null);
  const userNavigated = useRef(false);
  const loupe = useRef({
    zoom: 0,
    opacity: 0,
    holding: false,
    lastMoveAt: 0,
    lastX: 0,
    lastY: 0,
    raf: 0,
    lastFrame: 0,
    index: -1,
  });
  const drawRef = useRef<() => void>(() => {});
  const [showDiagnostics,setShowDiagnostics]=useState(false);
  const activeId = useScriptorium((s) => s.activeId);
  const decodedEpoch = useScriptorium((s) => s.decodedEpoch);
  const viewTurns = useScriptorium((s) => s.batch.sources.find((source) => source.id === s.activeId)?.viewTurns ?? 0);
  const opacity = useScriptorium((s) => s.opacity);
  const tool = useScriptorium((s) => s.tool);
  const liveQuad = useScriptorium((s) => s.liveQuad);
  const batch = useScriptorium((s) => s.batch);
  const draft = useScriptorium((s) => s.draft);
  const boundaries = useScriptorium((s) => s.draft?.boundaries ?? NO_BOUNDARIES);
  const activeBoundaryId = useScriptorium((s) => s.activeBoundaryId);
  const expectation = useScriptorium((s) => s.draft?.expectation ?? null);
  const busy = useScriptorium((s) => s.busy);
  const moveCorner = useScriptorium((s) => s.moveCorner);
  const addSample = useScriptorium((s) => s.addSample);
  const setTool = useScriptorium((s) => s.setTool);

  useEffect(() => {
    registerBitmapClear(() => bitmaps.clear());
    const motion = loupe.current;
    return () => {
      if (motion.raf) cancelAnimationFrame(motion.raf);
    };
  }, []);

  useEffect(() => {
    userNavigated.current = false;
    drag.current = null;
    loupe.current.holding = false;
    const wrap = canvasRef.current?.parentElement;
    if (!wrap) return;
    const fit = () => {
      const original = activeId ? getOriginal(activeId) : undefined;
      if (!original?.raster || userNavigated.current) return;
      const size = viewDimensions(original.raster.width, original.raster.height, viewTurns);
      viewRef.current = fitView(size.width, size.height, wrap.clientWidth, wrap.clientHeight);
      draw();
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(wrap);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, viewTurns, decodedEpoch]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
      const state = useScriptorium.getState();
      if (document.activeElement !== canvasRef.current) return;
      if (state.busy || !state.liveQuad || state.selectedCorner < 0) return;
      const step = event.shiftKey ? 10 : 1;
      const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const delta = move[event.key];
      if (!delta) return;
      event.preventDefault();
      const point = state.liveQuad[state.selectedCorner];
      state.moveCorner(state.selectedCorner, { x: point.x + delta[0], y: point.y + delta[1] }, true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    draw();
  });

  function draw() {
    const canvas = canvasRef.current;
    const wrap = canvas?.parentElement;
    if (!canvas || !wrap) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = wrap.clientWidth;
    const height = wrap.clientHeight;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = cssVar("--color-bg", "#12110e");
    ctx.fillRect(0, 0, width, height);
    const original = activeId ? getOriginal(activeId) : undefined;
    if (!original?.raster) {
      ctx.fillStyle = cssVar("--color-muted", "#9c9384");
      ctx.font = "16px Figtree, sans-serif";
      ctx.fillText(original ? "Opening the photograph." : "Import a photograph to begin.", 24, 40);
      return;
    }
    const photo = original.raster;
    const view = viewRef.current;
    const bitmap = bitmapFor(activeId!, photo);
    ctx.imageSmoothingEnabled = view.scale < 1.2;
    drawPhotograph(ctx, bitmap, view, viewTurns, photo.width, photo.height);
    const evidence = shownEvidence;
    const quad = useScriptorium.getState().liveQuad;
    const brass = cssVar("--color-brass", "#d4a574");
    const paper = cssVar("--color-fg", "#ebe4d6");
    const muted = cssVar("--color-muted", "#9c9384");
    const toScreen = (point: Point) => sourceToScreen(canonicalToView(point, photo.width, photo.height, viewTurns), view);
    if (quad) {
      ctx.save();
      ctx.fillStyle = "#12110e";
      ctx.globalAlpha = 0.4 * opacity;
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      quad.forEach((point, index) => {
        const s = toScreen(point);
        if (index === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.fill("evenodd");
      ctx.restore();
    }
    ctx.save();
    ctx.globalAlpha = opacity * 0.45;
    // Rejected search rectangles and raw ridge samples stay in the record.
    // Painting them reads as a second boundary. The outline on screen is the selected measurement.
    for (const boundary of boundaries) {
      const draft = useScriptorium.getState().draft;
      const primaryId = draft ? primaryBoundary(draft).id : boundary.id;
      const observedCandidate = activeId ? latestCandidate(batch, activeId, boundary.id) : null;
      const observed =
        (activeId && draft ? anchorFor(batch.anchors, activeId, boundary.id, primaryId)?.quad : undefined) ??
        observedCandidate?.corners ??
        null;
      if (!observed || !boundary.enabled || boundary.visible === false) continue;
      const anchorAdjusted = !!(activeId && draft && anchorFor(batch.anchors, activeId, boundary.id, primaryId)?.userAdjusted);
      const observedKind = observationKind(observedCandidate, observedCandidate ? evidenceForCandidate(batch, observedCandidate) : null, anchorAdjusted || !!observedCandidate?.userAdjusted);
      const same = quad && observed.every((point, index) => Math.abs(point.x - quad[index].x) < 0.5 && Math.abs(point.y - quad[index].y) < 0.5);
      if (same) continue;
      ctx.setLineDash(observedKind === "guide" ? [2, 6] : observedKind === "uncertain" ? [6, 4] : observedKind === "manual" ? [12, 4, 2, 4] : []);
      strokeQuadScreen(ctx, observed, toScreen, observedKind === "guide" ? muted : observedKind === "manual" ? paper : observedKind === "uncertain" ? "#e3aa81" : boundary.overlayColor || brass, 1.75);
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = opacity;
    if (quad) {
      const weak = new Set<EdgeId>(
        measured && shownEvidence
          ? EDGE_IDS.filter((edge) => (shownEvidence.support[edge] ?? 1) < (useScriptorium.getState().draft?.acceptance?.minEdgeSupport ?? 0.34))
          : [],
      );
      const screen = quad.map((point) => toScreen(point));
      const stroke = kind === "manual" ? paper : kind === "guide" ? muted : kind === "uncertain" ? "#e3aa81" : brass;
      const dash = kind === "guide" ? [2, 6] : kind === "uncertain" ? [6, 4] : kind === "manual" ? [12, 4, 2, 4] : [];
      ctx.beginPath();
      screen.forEach((point, index) => (index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
      ctx.closePath();
      ctx.fillStyle = brass;
      ctx.globalAlpha = 0.12 * opacity;
      ctx.fill();
      ctx.globalAlpha = opacity;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.lineWidth = 5;
      ctx.strokeStyle = "rgba(18, 17, 14, 0.9)";
      ctx.stroke();
      ctx.lineWidth = 2.25;
      ctx.strokeStyle = stroke;
      for (let index = 0; index < 4; index++) {
        const a = screen[index];
        const b = screen[(index + 1) % 4];
        ctx.setLineDash(weak.has(EDGE_IDS[index]) ? [7, 5] : dash);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      const candidate = latestCandidate(batch, activeId!);
      if (candidate?.inverseHomography && candidate.canvas) {
        const crop = cropQuad(candidate.inverseHomography, candidate.canvas);
        if (crop) strokeQuadScreen(ctx, crop, toScreen, paper, 1);
      }
      for (let index = 0; showDiagnostics && index < 4; index++) {
        const a = screen[index];
        const b = screen[(index + 1) % 4];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 42) continue;
        const support = !measured || shownEvidence?.score.components.edgeSupport == null ? undefined : shownEvidence.support[EDGE_IDS[index]];
        const weakEdge = weak.has(EDGE_IDS[index]);
        const text = support == null ? EDGE_IDS[index] : `${EDGE_IDS[index]} ${support.toFixed(2)}`;
        drawEdgeTag(ctx, text, tagPoint(a, b, screen), weakEdge ? brass : paper, brass);
      }
      quad.forEach((point, index) => {
        const s = toScreen(point);
        ctx.beginPath();
        ctx.arc(s.x, s.y, index === useScriptorium.getState().selectedCorner ? 9 : 7, 0, Math.PI * 2);
        ctx.fillStyle = paper;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = brass;
        ctx.stroke();
      });
    }
    ctx.restore();
    const motion = loupe.current;
    if (motion.opacity > 0.01 && quad && motion.index >= 0 && motion.index < quad.length) {
      drawLoupe(ctx, bitmap, quad[motion.index], width, height, view.scale, original.raster.width, original.raster.height, motion.zoom, motion.opacity);
    }
  }

  drawRef.current = draw;

  function armLoupe(point: Point, index: number) {
    const motion = loupe.current;
    motion.holding = true;
    motion.index = index;
    motion.lastMoveAt = performance.now();
    motion.lastX = point.x;
    motion.lastY = point.y;
    pumpLoupe();
  }

  function noteLoupeMove(point: Point) {
    const motion = loupe.current;
    if (Math.hypot(point.x - motion.lastX, point.y - motion.lastY) <= 10) return;
    motion.lastMoveAt = performance.now();
    motion.lastX = point.x;
    motion.lastY = point.y;
  }

  function pumpLoupe() {
    const motion = loupe.current;
    if (motion.raf) return;
    motion.lastFrame = performance.now();
    const step = (now: number) => {
      const dt = Math.min(40, now - motion.lastFrame);
      motion.lastFrame = now;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const next = stepLoupe(motion, {
        holding: motion.holding,
        stillFor: now - motion.lastMoveAt,
        dt,
        reduceMotion: reduce,
      });
      motion.zoom = next.zoom;
      motion.opacity = next.opacity;
      drawRef.current();
      if (next.done) motion.raf = 0;
      else motion.raf = requestAnimationFrame(step);
    };
    motion.raf = requestAnimationFrame(step);
  }

  function localPoint(event: { clientX: number; clientY: number }): Point {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  const boundaryId = activeBoundaryId ?? (draft ? primaryBoundary(draft).id : null);
  const selectedCandidate = activeId && boundaryId ? latestCandidate(batch, activeId, boundaryId) : null;
  const shownEvidence = selectedCandidate ? evidenceForCandidate(batch, selectedCandidate) : null;
  const manual = !!(activeId && draft && boundaryId && anchorFor(batch.anchors, activeId, boundaryId, primaryBoundary(draft).id)?.userAdjusted);
  const kind = observationKind(selectedCandidate, shownEvidence, manual || !!selectedCandidate?.userAdjusted);
  const measured = kind === "measured" || kind === "uncertain" || kind === "manual";
  const title = kind === "none" ? "No outline measured" : kind === "guide" ? "Positioning guide · not measured" : kind === "manual" ? "Adjusted by hand" : kind === "uncertain" ? "Measured · needs attention" : "Measured boundary";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg">
      <div className="relative flex min-h-0 min-w-0 flex-1 items-center">
      {activeId ? (
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full touch-none"
        tabIndex={0}
        aria-label="Photograph with boundary anchors"
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
        onPointerDown={(event) => {
          const canvas = canvasRef.current;
          if (!canvas || !activeId || useScriptorium.getState().busy) return;
          try {
            canvas.setPointerCapture(event.pointerId);
          } catch {
            /* synthetic or already-released pointers still drag */
          }
          const point = localPoint(event);
          pointers.current.set(event.pointerId, point);
          const original = getOriginal(activeId);
          const quad = useScriptorium.getState().liveQuad;
          if (tool === "inside" || tool === "outside") {
            if (!original) return;
            addSample(tool, pointerCanonical(point, viewRef.current));
            return;
          }
          if (quad && tool === "corners") {
            const hit = quad.findIndex((corner) => {
              const screen = canonicalScreen(corner, viewRef.current);
              return Math.hypot(screen.x - point.x, screen.y - point.y) < 28;
            });
            if (hit >= 0) {
              drag.current = { kind: "corner", index: hit, lx: point.x, ly: point.y };
              armLoupe(point, hit);
              return;
            }
          }
          drag.current = { kind: "pan", index: -1, lx: point.x, ly: point.y };
        }}
        onPointerMove={(event) => {
          const point = localPoint(event);
          pointers.current.set(event.pointerId, point);
          if (pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            const dist = Math.hypot(a.x - b.x, a.y - b.y);
            const prev = (canvasRef.current as HTMLCanvasElement & { pinch?: number }).pinch ?? dist;
            const factor = dist / (prev || dist);
            (canvasRef.current as HTMLCanvasElement & { pinch?: number }).pinch = dist;
            zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, factor);
            userNavigated.current = true;
            draw();
            return;
          }
          const current = drag.current;
          if (!current) return;
          if (current.kind === "pan" || tool === "pan") {
            userNavigated.current = true;
            viewRef.current = {
              ...viewRef.current,
              tx: viewRef.current.tx + point.x - current.lx,
              ty: viewRef.current.ty + point.y - current.ly,
            };
            drag.current = { ...current, lx: point.x, ly: point.y };
            draw();
            return;
          }
          const source = pointerCanonical(point, viewRef.current);
          noteLoupeMove(point);
          moveCorner(current.index, source, false);
          drag.current = { ...current, lx: point.x, ly: point.y };
        }}
        onPointerUp={(event) => {
          const current = drag.current;
          pointers.current.delete(event.pointerId);
          if (pointers.current.size < 2 && canvasRef.current) {
            (canvasRef.current as HTMLCanvasElement & { pinch?: number }).pinch = undefined;
          }
          if (current?.kind === "corner") {
            const source = pointerCanonical(localPoint(event), viewRef.current);
            moveCorner(current.index, source, true);
            loupe.current.holding = false;
            pumpLoupe();
          }
          drag.current = null;
          draw();
        }}
        onWheel={(event) => {
          event.preventDefault();
          const point = localPoint(event);
          zoomAt(point.x, point.y, event.deltaY < 0 ? 1.08 : 0.92);
          userNavigated.current = true;
          draw();
        }}
      />
      ) : (
        <p className="max-w-sm px-6 pb-6 text-base text-muted sm:pb-0">
          Import a photograph. Corners, samples, and scores stay numerical until you execute.
        </p>
      )}
      </div>
      {(leading || trailing || activeId) ? (
      <div className="ss-optical-tools">
        <div className="ss-tool-row">
          {leading}
          {activeId ? <span className="ss-measure">{title}</span> : null}
          {activeId ? <button type="button" className="ss-secondary" aria-pressed={showDiagnostics} onClick={()=>setShowDiagnostics(v=>!v)}>Evidence</button> : null}
        </div>
        {activeId && showDiagnostics ? <div className="ss-evidence">{EDGE_IDS.map(edge=>{const value=measured?shownEvidence?.support?.[edge]:null;return <span key={edge} className="edge-chip">{edge} {value==null||!Number.isFinite(value)?"not measured":value.toFixed(2)}</span>;})}<span>Scores belong to the solid outline.</span></div> : null}
        {(activeId || trailing) ? <div className="ss-tool-row">
        {activeId ? <button type="button" className="work-button" onClick={() => setTool(tool === "pan" ? "corners" : "pan")}>
          {tool === "pan" ? "Corners" : "Pan"}
        </button> : null}
        {activeId ? <button
          type="button"
          className="work-button"
          onClick={() => {
            const wrap = canvasRef.current?.parentElement;
            const original = activeId ? getOriginal(activeId) : undefined;
            if (!wrap || !original?.raster) return;
            const size = viewDimensions(original.raster.width, original.raster.height, useScriptorium.getState().batch.sources.find((source) => source.id === activeId)?.viewTurns ?? 0);
            userNavigated.current = false;
            viewRef.current = fitView(size.width, size.height, wrap.clientWidth, wrap.clientHeight);
            draw();
          }}
        >
          Fit
        </button> : null}
        {trailing}
        </div> : null}
      </div>
      ) : null}
    </div>
  );

  function zoomAt(x: number, y: number, factor: number) {
    const view = viewRef.current;
    const next = Math.min(12, Math.max(0.08, view.scale * factor));
    const source = screenToSource(x, y, view);
    viewRef.current = { scale: next, tx: x - source.x * next, ty: y - source.y * next };
  }
}

const bitmaps = new Map<string, CanvasImageSource>();

function bitmapFor(id: string, raster: { width: number; height: number; data: Uint8ClampedArray }): CanvasImageSource {
  const existing = bitmaps.get(id);
  if (existing) return existing;
  const canvas = document.createElement("canvas");
  canvas.width = raster.width;
  canvas.height = raster.height;
  canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height), 0, 0);
  bitmaps.clear(); // retain only the active display bitmap
  bitmaps.set(id, canvas);
  return canvas;
}

function canonicalScreen(point: Point, view: View): Point {
  const state = useScriptorium.getState();
  const original = state.activeId ? getOriginal(state.activeId) : undefined;
  const turns = state.batch.sources.find((source) => source.id === state.activeId)?.viewTurns ?? 0;
  const viewPoint = original?.raster ? canonicalToView(point, original.raster.width, original.raster.height, turns) : point;
  return sourceToScreen(viewPoint, view);
}

function pointerCanonical(point: Point, view: View): Point {
  const state = useScriptorium.getState();
  const original = state.activeId ? getOriginal(state.activeId) : undefined;
  const viewPoint = screenToSource(point.x, point.y, view);
  const turns = state.batch.sources.find((source) => source.id === state.activeId)?.viewTurns ?? 0;
  if (!original?.raster) return viewPoint;
  return viewToCanonical(viewPoint, original.raster.width, original.raster.height, turns);
}

function drawPhotograph(
  ctx: CanvasRenderingContext2D,
  bitmap: CanvasImageSource,
  view: View,
  turns: 0 | 1 | 2 | 3,
  width: number,
  height: number,
) {
  ctx.save();
  ctx.translate(view.tx, view.ty);
  ctx.scale(view.scale, view.scale);
  if (turns === 1) ctx.transform(0, 1, -1, 0, height, 0);
  else if (turns === 2) ctx.transform(-1, 0, 0, -1, width, height);
  else if (turns === 3) ctx.transform(0, -1, 1, 0, 0, width);
  ctx.drawImage(bitmap, 0, 0);
  ctx.restore();
}

function strokeQuadScreen(
  ctx: CanvasRenderingContext2D,
  quad: Quad,
  toScreen: (point: Point) => Point,
  color: string,
  width: number,
) {
  ctx.beginPath();
  quad.forEach((point, index) => {
    const s = toScreen(point);
    if (index === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.closePath();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function cropQuad(inverse: number[], canvas: { width: number; height: number; x0: number; y0: number }): Quad | null {
  const corners = [
    { x: canvas.x0, y: canvas.y0 },
    { x: canvas.x0 + canvas.width, y: canvas.y0 },
    { x: canvas.x0 + canvas.width, y: canvas.y0 + canvas.height },
    { x: canvas.x0, y: canvas.y0 + canvas.height },
  ].map((point) => applyH(inverse, point));
  if (corners.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;
  return corners as Quad;
}

function tagPoint(a: Point, b: Point, corners: Point[]): Point {
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const normal = { x: -dy / len, y: dx / len };
  const cx = corners.reduce((sum, point) => sum + point.x, 0) / corners.length;
  const cy = corners.reduce((sum, point) => sum + point.y, 0) / corners.length;
  const sign = (mid.x - cx) * normal.x + (mid.y - cy) * normal.y >= 0 ? 1 : -1;
  return { x: mid.x + normal.x * sign * 28, y: mid.y + normal.y * sign * 28 };
}

function drawEdgeTag(ctx: CanvasRenderingContext2D, text: string, point: Point, color: string, border: string) {
  ctx.save();
  ctx.font = "600 11px Figtree, sans-serif";
  const width = ctx.measureText(text).width + 12;
  const height = 18;
  const x = point.x - width / 2;
  const y = point.y - height / 2;
  ctx.fillStyle = "rgba(18, 17, 14, 0.88)";
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, point.x, point.y + 0.5);
  ctx.restore();
}

function drawLoupe(
  ctx: CanvasRenderingContext2D,
  bitmap: CanvasImageSource,
  point: Point,
  width: number,
  height: number,
  viewScale: number,
  bitmapWidth: number,
  bitmapHeight: number,
  zoom: number,
  opacity: number,
) {
  const { size: ideal, sourceSpan } = loupeGeometry(zoom, viewScale, Math.min(bitmapWidth, bitmapHeight));
  const margin = 14;
  const size = Math.min(ideal, Math.max(96, Math.min(width, height) - margin * 2));
  const x = Math.max(margin, width - size - margin);
  const y = margin;
  const half = sourceSpan / 2;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.fillStyle = "#12110e";
  ctx.fill();
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const blit = clipBlit(point.x - half, point.y - half, sourceSpan, sourceSpan, x, y, size, size, bitmapWidth, bitmapHeight);
  if (blit) ctx.drawImage(bitmap, blit.sx, blit.sy, blit.sw, blit.sh, blit.dx, blit.dy, blit.dw, blit.dh);
  ctx.restore();
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(18, 17, 14, 0.85)";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2 - 1.5, 0, Math.PI * 2);
  ctx.strokeStyle = cssVar("--color-brass", "#d4a574");
  ctx.lineWidth = 1.5;
  ctx.stroke();
  const arm = 8 + zoom * 4;
  ctx.beginPath();
  ctx.moveTo(x + size / 2 - arm, y + size / 2);
  ctx.lineTo(x + size / 2 + arm, y + size / 2);
  ctx.moveTo(x + size / 2, y + size / 2 - arm);
  ctx.lineTo(x + size / 2, y + size / 2 + arm);
  ctx.strokeStyle = cssVar("--color-fg", "#ebe4d6");
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();
}

function clipBlit(
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  bitmapWidth: number,
  bitmapHeight: number,
) {
  if (sw <= 0 || sh <= 0) return null;
  let x0 = sx;
  let y0 = sy;
  let x1 = sx + sw;
  let y1 = sy + sh;
  const left = Math.max(0, x0);
  const top = Math.max(0, y0);
  const right = Math.min(bitmapWidth, x1);
  const bottom = Math.min(bitmapHeight, y1);
  if (right <= left || bottom <= top) return null;
  const scaleX = dw / sw;
  const scaleY = dh / sh;
  return {
    sx: left,
    sy: top,
    sw: right - left,
    sh: bottom - top,
    dx: dx + (left - x0) * scaleX,
    dy: dy + (top - y0) * scaleY,
    dw: (right - left) * scaleX,
    dh: (bottom - top) * scaleY,
  };
}

export function PreviewPlate() {
  const ref = useRef<HTMLCanvasElement>(null);
  const note = useScriptorium((s) => s.note);
  const batch = useScriptorium((s) => s.batch);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const raster = getPreviewRaster();
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (!raster) {
      canvas.width = 4;
      canvas.height = 4;
      return;
    }
    const max = 280;
    const scale = Math.min(1, max / Math.max(raster.width, raster.height));
    canvas.width = Math.max(1, Math.round(raster.width * scale));
    canvas.height = Math.max(1, Math.round(raster.height * scale));
    ctx.fillStyle = "#2a261f";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y += 8) {
      for (let x = 0; x < canvas.width; x += 8) {
        if (((x + y) / 8) % 2 < 1) {
          ctx.fillStyle = "#3a342c";
          ctx.fillRect(x, y, 8, 8);
        }
      }
    }
    const plate = document.createElement("canvas");
    plate.width = raster.width;
    plate.height = raster.height;
    plate.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height), 0, 0);
    ctx.drawImage(plate, 0, 0, canvas.width, canvas.height);
  }, [note, batch.instrumentation.previewResamples, batch.phase]);
  return <canvas ref={ref} className="max-w-full border border-line" />;
}
