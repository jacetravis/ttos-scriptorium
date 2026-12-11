import { outputFilename, sha256Hex } from "./io.ts";
import { carveLayers } from "./layers.ts";
import { quadIssues } from "./geometry.ts";
import { resampleMaster, telemetry } from "./resample.ts";
import type { BatchState, ExportResult, FrozenPlan, Raster } from "./types.ts";

export type ExecutedOutput = ExportResult & { pngBytes: Uint8Array; raster: Raster };

/**
 * The only path that turns a frozen plan into corrected pixels.
 * One color resampling per source, from the immutable original.
 */
export async function executeFrozenPlan(
  plan: FrozenPlan,
  originals: Map<string, { raster: Raster; filename: string; sha256: string }>,
  encodePng: (raster: Raster) => Promise<Uint8Array> | Uint8Array,
): Promise<{ outputs: ExecutedOutput[]; finalResamples: number }> {
  const before = telemetry.finalResamples;
  const outputs: ExecutedOutput[] = [];
  for (const item of plan.sources) {
    const issues = quadIssues(item.corners);
    if (issues.length) {
      throw new Error(`Refusing to execute invalid geometry for ${item.sourceId}: ${issues.join(" ")}`);
    }
    if (item.inverseHomography.some((n) => !Number.isFinite(n))) {
      throw new Error(`Refusing to execute a non-finite mapping for ${item.sourceId}.`);
    }
    const original = originals.get(item.sourceId);
    if (!original) throw new Error(`Missing original for ${item.sourceId}.`);
    if (original.sha256 !== item.sha256) {
      throw new Error(`Source hash mismatch for ${item.sourceId}. The plan does not match the original bytes.`);
    }
    const raster = resampleMaster({
      source: original.raster,
      inverseHomography: item.inverseHomography,
      canvas: item.canvas,
      mode: "final",
      contour: item.contourPolicy === "preserve-contour" ? item.contour : null,
    });
    const pngBytes = await encodePng(raster);
    const decodedNote = item.uncertain ? "best-effort or estimated" : "strict";
    const sha = await sha256Hex(pngBytes);
    const filename = outputFilename(original.filename, item.sourceId, "corrected-master");
    outputs.push({
      planId: plan.id,
      sourceId: item.sourceId,
      role: "corrected-master",
      filename,
      width: raster.width,
      height: raster.height,
      sha256: sha,
      status: "verified",
      uncertain: item.uncertain || plan.decision === "best-effort",
      warnings: [
        ...item.warnings,
        plan.decision === "best-effort" ? "Best-effort release. Not fully validated." : "Frozen strict plan.",
        decodedNote === "best-effort or estimated" && plan.decision === "strict" && item.uncertain
          ? "Aspect ratio is an estimate, or a review note remains. The file is not labeled fully validated."
          : "",
      ].filter(Boolean),
      pngBytes,
      raster,
    });
    const regions = (item.layers ?? []).filter((layer) => layer.polygon.length >= 3);
    if (regions.length) {
      const carved = carveLayers(raster, regions.map((layer) => layer.polygon));
      for (let index = 0; index < regions.length; index++) {
        const layerRaster = carved[index];
        const layerBytes = await encodePng(layerRaster);
        const layerName = outputFilename(original.filename, item.sourceId, regions[index].role);
        outputs.push({
          planId: plan.id,
          sourceId: item.sourceId,
          role: regions[index].role,
          filename: `${regions[index].role}/${layerName}`,
          width: layerRaster.width,
          height: layerRaster.height,
          sha256: await sha256Hex(layerBytes),
          status: "verified",
          uncertain: item.uncertain || plan.decision === "best-effort",
          warnings: ["Cut from the corrected master by mask. The original was not resampled again."],
          pngBytes: layerBytes,
          raster: layerRaster,
        });
      }
    }
  }
  return { outputs, finalResamples: telemetry.finalResamples - before };
}

export function attachExports(batch: BatchState, outputs: ExportResult[]): BatchState {
  return {
    ...batch,
    exports: outputs,
    phase: "exported",
    instrumentation: {
      ...batch.instrumentation,
      finalResamples: batch.instrumentation.finalResamples + outputs.filter((item) => item.role === "corrected-master").length,
      outputFilesWritten: batch.instrumentation.outputFilesWritten + outputs.length,
    },
  };
}
