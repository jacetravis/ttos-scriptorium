import { detectReporting, type DetectParams } from "./detect.ts";
import type { Raster } from "./types.ts";

const port = self as unknown as { postMessage: (message: unknown) => void; onmessage: ((event: MessageEvent) => void) | null };

port.onmessage = (event) => {
  if (event.data?.kind !== "detect") return;
  const { raster, params, id } = event.data as { raster: Raster; params: DetectParams; id: number };
  void detectReporting(raster, params, (fraction) => port.postMessage({ kind: "progress", id, fraction })).then(
    (result) => port.postMessage({ kind: "done", id, result }),
    (error) => port.postMessage({ kind: "error", id, message: error instanceof Error ? error.message : String(error) }),
  );
};
