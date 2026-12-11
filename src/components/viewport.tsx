import { useEffect, useRef } from "react";
import { applyH, canonicalToView, fitView, screenToSource, sourceToScreen, viewDimensions, viewToCanonical, type View } from "@/lib/scriptorium/geometry.ts";
import { getOriginal, getPreviewRaster, useScriptorium } from "@/lib/scriptorium/store.ts";
import { latestCandidate } from "@/lib/scriptorium/plan.ts";
import { registerBitmapClear } from "@/lib/scriptorium/caches.ts";
import type { BoundaryDef, EdgeId, Point, Quad } from "@/lib/scriptorium/types.ts";
import { EDGE_IDS } from "@/lib/scriptorium/types.ts";
import { findingModel, readMeter } from "@/lib/scriptorium/present.ts";

const NO_BOUNDARIES: BoundaryDef[] = [];

export function WorkMeter({ busy }: { busy: string }) {
  const meter = readMeter(busy);
  const ratio = meter.done != null && meter.total ? Math.max(0, Math.min(1, meter.done / meter.total)) : null;
  return (
    <div className="meter px-3 py-2" role="status" aria-live="polite">
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-display text-base leading-none">{meter.label}</p>
        {ratio != null ? (
          <p className="text-xs text-muted">
            {meter.done} of {meter.total}
          </p>
        ) : null}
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

export function Viewport() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<View>({ scale: 1, tx: 0, ty: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ kind: "pan" | "corner"; index: number; lx: number; ly: number } | null>(null);
  const userNavigated = useRef(false);
  const activeId = useScriptorium((s) => s.activeId);
  const viewTurns = useScriptorium((s) => s.batch.sources.find((source) => source.id === s.activeId)?.viewTurns ?? 0);
  const opacity = useScriptorium((s) => s.opacity);
  const tool = useScriptorium((s) => s.tool);
  const liveQuad = useScriptorium((s) => s.liveQuad);
  const batch = useScriptorium((s) => s.batch);
  const boundaries = useScriptorium((s) => s.draft?.boundaries ?? NO_BOUNDARIES);
  const activeBoundaryId = useScriptorium((s) => s.activeBoundaryId);
  const expectation = useScriptorium((s) => s.draft?.expectation ?? null);
  const busy = useScriptorium((s) => s.busy);
  const moveCorner = useScriptorium((s) => s.moveCorner);
  const addSample = useScriptorium((s) => s.addSample);
  const setTool = useScriptorium((s) => s.setTool);

  useEffect(() => {
    registerBitmapClear(() => bitmaps.clear());
  }, []);

  useEffect(() => {
    userNavigated.current = false;
    const wrap = canvasRef.current?.parentElement;
    if (!wrap) return;
    const fit = () => {
      const original = activeId ? getOriginal(activeId) : undefined;
      if (!original || userNavigated.current) return;
      const size = viewDimensions(original.raster.width, original.raster.height, viewTurns);
      viewRef.current = fitView(size.width, size.height, wrap.clientWidth, wrap.clientHeight);
      draw();
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(wrap);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, viewTurns]);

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
    if (!original) {
      ctx.fillStyle = cssVar("--color-muted", "#9c9384");
      ctx.font = "16px Figtree, sans-serif";
      ctx.fillText("Import a photograph to begin.", 24, 40);
      return;
    }
    const view = viewRef.current;
    const bitmap = bitmapFor(activeId!, original.raster);
    ctx.imageSmoothingEnabled = view.scale < 1.2;
    drawPhotograph(ctx, bitmap, view, viewTurns, original.raster.width, original.raster.height);
    const evidence = batch.evidence.filter((item) => item.sourceId === activeId).at(-1);
    const quad = liveQuad ?? evidence?.corners ?? null;
    const brass = cssVar("--color-brass", "#d4a574");
    const paper = cssVar("--color-fg", "#ebe4d6");
    const muted = cssVar("--color-muted", "#9c9384");
    const toScreen = (point: Point) => sourceToScreen(canonicalToView(point, original.raster.width, original.raster.height, viewTurns), view);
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
    if (evidence) {
      ctx.fillStyle = muted;
      for (const point of evidence.overlayPoints) {
        const s = toScreen(point);
        ctx.fillRect(s.x - 1, s.y - 1, 2, 2);
      }
      ctx.globalAlpha = opacity * 0.45;
      ctx.setLineDash([3, 5]);
      for (const alternate of evidence.alternateQuads ?? []) strokeQuadScreen(ctx, alternate, toScreen, muted, 1);
      ctx.setLineDash([]);
    }
    for (const boundary of boundaries) {
      if (!boundary.corners || !boundary.enabled) continue;
      const same = quad && boundary.corners.every((point, index) => Math.abs(point.x - quad[index].x) < 0.5 && Math.abs(point.y - quad[index].y) < 0.5);
      if (same) continue;
      ctx.setLineDash(boundary.cornerStatus === "extra" || boundary.cornerStatus === "uncertain" ? [4, 4] : []);
      strokeQuadScreen(ctx, boundary.corners, toScreen, boundary.cornerStatus === "unresolved" ? muted : brass, 1);
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = opacity;
    if (quad) {
      const weak = new Set<EdgeId>(
        evidence
          ? EDGE_IDS.filter((edge) => (evidence.support[edge] ?? 1) < 0.34)
          : [],
      );
      const screen = quad.map((point) => toScreen(point));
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
      ctx.strokeStyle = brass;
      for (let index = 0; index < 4; index++) {
        const a = screen[index];
        const b = screen[(index + 1) % 4];
        ctx.setLineDash(weak.has(EDGE_IDS[index]) ? [7, 5] : []);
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
      for (let index = 0; index < 4; index++) {
        const a = screen[index];
        const b = screen[(index + 1) % 4];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 42) continue;
        const support = evidence?.support[EDGE_IDS[index]];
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
    if (drag.current?.kind === "corner" && quad) {
      drawLoupe(ctx, bitmap, quad[drag.current.index], width);
    }
  }

  function localPoint(event: { clientX: number; clientY: number }): Point {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  const shownEvidence = activeId ? (batch.evidence.filter((item) => item.sourceId === activeId).at(-1) ?? null) : null;
  const finding = activeId
    ? findingModel({
        boundaries,
        activeBoundaryId,
        expectation,
        confirmed: batch.anchors[activeId]?.confirmed ?? false,
        evidence: shownEvidence,
        hasQuad: Boolean(liveQuad ?? shownEvidence?.corners),
      })
    : null;

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 items-center bg-bg">
      {activeId ? (
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full touch-none"
        aria-label="Photograph with boundary anchors"
        onPointerDown={(event) => {
          const canvas = canvasRef.current;
          if (!canvas || !activeId) return;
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
      {activeId && busy ? (
        <div className="pointer-events-none absolute inset-x-3 top-3 z-10">
          <WorkMeter busy={busy} />
        </div>
      ) : null}
      {finding ? (
        <div className="finding-plate pointer-events-none absolute inset-x-3 bottom-16 z-10 max-h-[40%] overflow-hidden px-3 py-2">
          <p className="font-display text-lg leading-none">{finding.title}</p>
          {finding.edges.length ? (
            <div className="mt-2 flex flex-wrap gap-1">
              {finding.edges.map((edge) => (
                <span key={edge.id} className={edge.weak ? "edge-chip edge-chip-weak" : "edge-chip"}>
                  {edge.label}
                </span>
              ))}
            </div>
          ) : null}
          <p className="mt-1 text-xs leading-snug text-muted">{finding.note}</p>
        </div>
      ) : null}
      {activeId ? (
      <div className="absolute right-3 bottom-3 flex gap-2">
        <button type="button" className="work-button" onClick={() => setTool(tool === "pan" ? "corners" : "pan")}>
          {tool === "pan" ? "Corners" : "Pan"}
        </button>
        <button
          type="button"
          className="work-button"
          onClick={() => {
            const wrap = canvasRef.current?.parentElement;
            const original = activeId ? getOriginal(activeId) : undefined;
            if (!wrap || !original) return;
            const size = viewDimensions(original.raster.width, original.raster.height, useScriptorium.getState().batch.sources.find((source) => source.id === activeId)?.viewTurns ?? 0);
            userNavigated.current = false;
            viewRef.current = fitView(size.width, size.height, wrap.clientWidth, wrap.clientHeight);
            draw();
          }}
        >
          Fit
        </button>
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
  bitmaps.set(id, canvas);
  return canvas;
}

function canonicalScreen(point: Point, view: View): Point {
  const state = useScriptorium.getState();
  const original = state.activeId ? getOriginal(state.activeId) : undefined;
  const turns = state.batch.sources.find((source) => source.id === state.activeId)?.viewTurns ?? 0;
  const viewPoint = original ? canonicalToView(point, original.raster.width, original.raster.height, turns) : point;
  return sourceToScreen(viewPoint, view);
}

function pointerCanonical(point: Point, view: View): Point {
  const state = useScriptorium.getState();
  const original = state.activeId ? getOriginal(state.activeId) : undefined;
  const viewPoint = screenToSource(point.x, point.y, view);
  const turns = state.batch.sources.find((source) => source.id === state.activeId)?.viewTurns ?? 0;
  if (!original) return viewPoint;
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
  return { x: mid.x + normal.x * sign * 16, y: mid.y + normal.y * sign * 16 };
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

function drawLoupe(ctx: CanvasRenderingContext2D, bitmap: CanvasImageSource, point: Point, width: number) {
  const size = 112;
  const x = width - size - 16;
  const y = 16;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(bitmap, point.x - 18, point.y - 18, 36, 36, x, y, size, size);
  ctx.restore();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.strokeStyle = cssVar("--color-brass", "#d4a574");
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + size / 2 - 10, y + size / 2);
  ctx.lineTo(x + size / 2 + 10, y + size / 2);
  ctx.moveTo(x + size / 2, y + size / 2 - 10);
  ctx.lineTo(x + size / 2, y + size / 2 + 10);
  ctx.stroke();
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
