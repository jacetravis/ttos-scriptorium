import { encodeJpegForBudget } from "./jpeg-baseline.ts";
import type { Raster } from "./types.ts";

const port = self as unknown as { postMessage: (message: unknown, transfer?: Transferable[]) => void; onmessage: ((event: MessageEvent) => void) | null };

port.onmessage = (event) => {
  const data = event.data as { raster?: Raster; budget?: { min: number; max: number } | null };
  try {
    if (!data?.raster) throw new Error("JPEG worker received no raster.");
    const encoded = encodeJpegForBudget(data.raster, data.budget ?? null);
    const bytes = encoded.bytes;
    port.postMessage({
      ok: true,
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
    port.postMessage({ ok: false, message: error instanceof Error ? error.message : "JPEG encoding failed." });
  }
};
