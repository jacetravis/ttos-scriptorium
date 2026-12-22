import { encodeJpegForBudget } from "./jpeg-baseline.ts";
import type { Raster } from "./types.ts";

const port = self as unknown as { postMessage: (message: unknown, transfer?: Transferable[]) => void; onmessage: ((event: MessageEvent) => void) | null };

port.onmessage = (event) => {
  const data = event.data as { raster?: Raster; budget?: { min: number; max: number } | null; generation?: number };
  const generation = data?.generation ?? 0;
  try {
    if (!data?.raster) throw new Error("JPEG worker received no raster.");
    port.postMessage({ kind: "started", generation });
    const encoded = encodeJpegForBudget(data.raster, data.budget ?? null, (setting, progress) => {
      port.postMessage({ kind: "progress", generation, setting, ...progress });
    });
    const bytes = encoded.bytes;
    port.postMessage({
      kind: "done",
      ok: true,
      generation,
      setting: encoded.setting,
      chroma: encoded.chroma,
      withinPreferredBudget: encoded.withinPreferredBudget,
      meanAbs: encoded.meanAbs,
      note: encoded.note,
      forwardMs: encoded.forwardMs,
      attempts: encoded.attempts,
      bytes,
    }, [bytes.buffer]);
  } catch (error) {
    port.postMessage({ kind: "done", ok: false, generation, message: error instanceof Error ? error.message : "JPEG encoding failed." });
  }
};
