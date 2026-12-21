import { acceptSearchedDetection, detectReporting, downscaleRaster, SEARCH_LONG_EDGE, type DetectParams, type Detection } from "./detect.ts";
import type { Raster } from "./types.ts";

const POOL_SIZE = 2;

type Slot = { worker: Worker };

let pool: Slot[] | null = null;
let seq = 1;
const waiters: Array<(slot: Slot) => void> = [];
const busy = new Set<Worker>();

function spawn(): Worker {
  return new Worker(new URL("./detect-worker.ts", import.meta.url), { type: "module" });
}

function ensurePool(): Slot[] | null {
  if (typeof Worker === "undefined") return null;
  if (pool) return pool;
  try {
    pool = Array.from({ length: POOL_SIZE }, () => ({ worker: spawn() }));
    return pool;
  } catch {
    pool = null;
    return null;
  }
}

function claim(): Promise<Slot | null> {
  const slots = ensurePool();
  if (!slots) return Promise.resolve(null);
  const free = slots.find((slot) => !busy.has(slot.worker));
  if (free) {
    busy.add(free.worker);
    return Promise.resolve(free);
  }
  return new Promise((resolve) => {
    waiters.push((slot) => {
      busy.add(slot.worker);
      resolve(slot);
    });
  });
}

function release(slot: Slot) {
  busy.delete(slot.worker);
  const next = waiters.shift();
  if (next) next(slot);
}

function replace(slot: Slot) {
  busy.delete(slot.worker);
  try {
    slot.worker.terminate();
  } catch {
    /* The worker is already gone. */
  }
  try {
    slot.worker = spawn();
  } catch {
    pool = pool?.filter((item) => item !== slot) ?? null;
    return;
  }
  const next = waiters.shift();
  if (next) next(slot);
}

function searchInSlot(
  slot: Slot,
  raster: Raster,
  params: DetectParams,
  onProgress: (fraction: number) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<Detection> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    let ended = false;
    const finish = (error: unknown, result?: Detection) => {
      if (ended) return;
      ended = true;
      slot.worker.removeEventListener("message", onMessage);
      slot.worker.removeEventListener("error", onError);
      signal?.removeEventListener("abort", cancel);
      if (error !== null && error !== undefined) reject(error);
      else if (result) resolve(result);
      else reject(new Error("Missing detection result."));
    };
    const onMessage = (event: MessageEvent) => {
      const message = event.data;
      if (!message || message.id !== id) return;
      if (message.kind === "progress") {
        void Promise.resolve(onProgress(message.fraction)).catch((error) => finish(error));
      } else if (message.kind === "done") finish(null, message.result as Detection);
      else if (message.kind === "error") finish(new Error(message.message));
      else finish(new Error("Unknown detection worker message."));
    };
    const onError = (event: ErrorEvent) => finish(new Error(event.message || "Detection worker failed."));
    const cancel = () => finish(signal?.reason ?? new DOMException("Cancelled", "AbortError"));
    slot.worker.addEventListener("message", onMessage);
    slot.worker.addEventListener("error", onError);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) {
      cancel();
      return;
    }
    try {
      const copy = raster.data.slice();
      slot.worker.postMessage({ kind: "detect", id, raster: { ...raster, data: copy }, params }, [copy.buffer]);
    } catch (error) {
      finish(error);
    }
  });
}

export async function detectInWorker(
  raster: Raster,
  params: DetectParams,
  onProgress: (fraction: number) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<Detection> {
  signal?.throwIfAborted();
  const progress = async (fraction: number) => {
    signal?.throwIfAborted();
    await onProgress(fraction);
    signal?.throwIfAborted();
  };
  const slot = await claim();
  if (!slot) return detectReporting(raster, params, progress);
  const long = Math.max(raster.width, raster.height);
  const working = long <= SEARCH_LONG_EDGE ? raster : downscaleRaster(raster, SEARCH_LONG_EDGE);
  let released = false;
  const giveBack = (error: unknown) => {
    if (released) return;
    released = true;
    const dead = error instanceof Error && /Detection worker failed|Invalid detection worker message|postMessage/i.test(error.message);
    if (dead) replace(slot);
    else release(slot);
  };
  try {
    const found = await searchInSlot(slot, working, params, progress, signal);
    giveBack(null);
    return acceptSearchedDetection(raster, found, params, raster.width / working.width, raster.height / working.height);
  } catch (error) {
    giveBack(error);
    if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
    return detectReporting(raster, params, progress);
  }
}
