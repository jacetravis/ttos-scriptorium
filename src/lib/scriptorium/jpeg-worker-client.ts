import { encodeJpegForBudget, type JpegEncoding } from "./jpeg-baseline.ts";
import { startObservation } from "./stall-trace.ts";
import type { Raster } from "./types.ts";

let jpegGeneration = 0;

/** Encodes off the interface thread when a browser Worker exists. Node tests use the same encoder directly. A slow flag is recorded and does not cancel the job. */
export function encodeJpegOffThread(raster: Raster, budget: { min: number; max: number } | null, signal?: AbortSignal): Promise<JpegEncoding> {
  signal?.throwIfAborted();
  const generation = ++jpegGeneration;
  const watch = startObservation("jpeg", generation);
  const inline = () => {
    watch.markStarted();
    try {
      const encoded = encodeJpegForBudget(raster, budget, (_setting, _progress) => watch.markProgress());
      encoded.worker = watch.finish({ bytes: encoded.bytes.byteLength, attempt: encoded.setting, cancelled: false });
      return encoded;
    } catch (error) {
      watch.finish({ bytes: 0, attempt: null, cancelled: signal?.aborted === true });
      throw error;
    }
  };
  if (typeof window === "undefined" || typeof Worker === "undefined") return Promise.resolve(inline());
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./jpeg-worker.ts", import.meta.url), { type: "module" });
    } catch {
      resolve(inline());
      return;
    }
    let settled = false;
    const finish = (error: Error | null, value?: JpegEncoding) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", cancel);
      worker.terminate();
      if (error) reject(error);
      else resolve(value!);
    };
    const cancel = () => {
      const observation = watch.finish({ bytes: 0, attempt: null, cancelled: true });
      const error = new DOMException("JPEG encoding cancelled.", "AbortError") as DOMException & { observation?: typeof observation };
      error.observation = observation;
      finish(error);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    worker.onerror = () => finish(new Error("JPEG encoding failed in the worker."));
    worker.onmessage = (event: MessageEvent) => {
      const message = event.data as { kind?: string; generation?: number; ok?: boolean; message?: string; bytes?: Uint8Array; setting?: number; withinPreferredBudget?: boolean; meanAbs?: number; note?: string; forwardMs?: number; attempts?: JpegEncoding["attempts"] };
      if (message?.generation !== generation || settled) return;
      if (message.kind === "started") {
        watch.markStarted();
        return;
      }
      if (message.kind === "progress") {
        watch.markProgress();
        return;
      }
      if (!message?.ok || !message.bytes) {
        watch.finish({ bytes: 0, attempt: null, cancelled: false });
        finish(new Error(message?.message || "JPEG encoding failed."));
        return;
      }
      const observation = watch.finish({ bytes: message.bytes.byteLength, attempt: message.setting ?? null, cancelled: false });
      finish(null, {
        bytes: message.bytes,
        setting: message.setting ?? 0,
        chroma: "4:4:4",
        withinPreferredBudget: message.withinPreferredBudget === true,
        meanAbs: message.meanAbs ?? 0,
        note: message.note ?? "",
        forwardMs: message.forwardMs ?? 0,
        attempts: message.attempts ?? [],
        worker: observation,
      });
    };
    const copy = raster.data.slice();
    try {
      worker.postMessage({ raster: { width: raster.width, height: raster.height, data: copy }, budget, generation }, [copy.buffer]);
    } catch (error) {
      watch.finish({ bytes: 0, attempt: null, cancelled: false });
      finish(error instanceof Error ? error : new Error("JPEG encoding could not be started."));
    }
  });
}
