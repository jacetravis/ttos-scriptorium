import { encodeJpegForBudget, type JpegEncoding } from "./jpeg-baseline.ts";
import type { Raster } from "./types.ts";

/** Encodes off the interface thread when a browser Worker exists. Node tests use the same encoder directly. */
export function encodeJpegOffThread(raster: Raster, budget: { min: number; max: number } | null, signal?: AbortSignal): Promise<JpegEncoding> {
  signal?.throwIfAborted();
  if (typeof window === "undefined" || typeof Worker === "undefined") return Promise.resolve(encodeJpegForBudget(raster, budget));
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./jpeg-worker.ts", import.meta.url), { type: "module" });
    } catch {
      resolve(encodeJpegForBudget(raster, budget));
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
    const cancel = () => finish(new DOMException("JPEG encoding cancelled.", "AbortError"));
    signal?.addEventListener("abort", cancel, { once: true });
    worker.onerror = () => finish(new Error("JPEG encoding failed in the worker."));
    worker.onmessage = (event: MessageEvent) => {
      const message = event.data as { ok?: boolean; message?: string; bytes?: Uint8Array; setting?: number; chroma?: "4:4:4"; withinPreferredBudget?: boolean; meanAbs?: number; note?: string; forwardMs?: number; attempts?: JpegEncoding["attempts"] };
      if (!message?.ok || !message.bytes) {
        finish(new Error(message?.message || "JPEG encoding failed."));
        return;
      }
      finish(null, {
        bytes: message.bytes,
        setting: message.setting ?? 0,
        chroma: "4:4:4",
        withinPreferredBudget: message.withinPreferredBudget === true,
        meanAbs: message.meanAbs ?? 0,
        note: message.note ?? "",
        forwardMs: message.forwardMs ?? 0,
        attempts: message.attempts ?? [],
      });
    };
    const copy = raster.data.slice();
    try {
      worker.postMessage({ raster: { width: raster.width, height: raster.height, data: copy }, budget }, [copy.buffer]);
    } catch (error) {
      finish(error instanceof Error ? error : new Error("JPEG encoding could not be started."));
    }
  });
}
