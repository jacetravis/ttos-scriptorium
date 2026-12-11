import { useEffect, useRef } from "react";
import { applyH, fitView, screenToSource, sourceToScreen, type View } from "@/lib/scriptorium/geometry.ts";
import { getOriginal, getPreviewRaster, useScriptorium } from "@/lib/scriptorium/store.ts";
import { latestCandidate } from "@/lib/scriptorium/plan.ts";
import type { Point, Quad } from "@/lib/scriptorium/types.ts";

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
  const opacity = useScriptorium((s) => s.opacity);
  const tool = useScriptorium((s) => s.tool);
  const liveQuad = useScriptorium((s) => s.liveQuad);
  const batch = useScriptorium((s) => s.batch);
  const moveCorner = useScriptorium((s) => s.moveCorner);
  const addSample = useScriptorium((s) => s.addSample);
  const setTool = useScriptorium((s) => s.setTool);

  useEffect(() => {
    userNavigated.current = false;
    const wrap = canvasRef.current?.parentElement;
    if (!wrap) return;
    const fit = () => {
      const original = activeId ? getOriginal(activeId) : undefined;
      if (!original || userNavigated.current) return;
      viewRef.current = fitView(original.raster.width, original.raster.height, wrap.clientWidth, wrap.clientHeight);
      draw();
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(wrap);
    return () => observer.disconnect();
    // Fit when the source or the plate size changes, not on every corner nudge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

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
    ctx.drawImage(bitmap, view.tx, view.ty, original.raster.width * view.scale, original.raster.height * view.scale);
    const evidence = batch.evidence.filter((item) => item.sourceId === activeId).at(-1);
    const quad = liveQuad ?? evidence?.corners ?? null;
    const brass = cssVar("--color-brass", "#d4a574");
    const paper = cssVar("--color-fg", "#ebe4d6");
    ctx.save();
    ctx.globalAlpha = opacity;
    if (evidence) {
      ctx.fillStyle = paper;
      for (const point of evidence.overlayPoints) {
        const s = sourceToScreen(point, view);
        ctx.fillRect(s.x - 1, s.y - 1, 2, 2);
      }
    }
    if (quad) {
      strokeQuad(ctx, quad, view, brass, 1.5);
      const candidate = latestCandidate(batch, activeId!);
      if (candidate?.inverseHomography && candidate.canvas) {
        const crop = cropQuad(candidate.inverseHomography, candidate.canvas);
        if (crop) strokeQuad(ctx, crop, view, paper, 1);
      }
      quad.forEach((point, index) => {
        const s = sourceToScreen(point, view);
        ctx.beginPath();
        ctx.arc(s.x, s.y, index === useScriptorium.getState().selectedCorner ? 8 : 6, 0, Math.PI * 2);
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
            const source = screenToSource(point.x, point.y, viewRef.current);
            addSample(tool, source);
            return;
          }
          if (quad && tool === "corners") {
            const hit = quad.findIndex((corner) => {
              const screen = sourceToScreen(corner, viewRef.current);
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
          const source = screenToSource(point.x, point.y, viewRef.current);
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
            const source = screenToSource(localPoint(event).x, localPoint(event).y, viewRef.current);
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
            userNavigated.current = false;
            viewRef.current = fitView(original.raster.width, original.raster.height, wrap.clientWidth, wrap.clientHeight);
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

function strokeQuad(ctx: CanvasRenderingContext2D, quad: Quad, view: View, color: string, width: number) {
  ctx.beginPath();
  quad.forEach((point, index) => {
    const s = sourceToScreen(point, view);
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
