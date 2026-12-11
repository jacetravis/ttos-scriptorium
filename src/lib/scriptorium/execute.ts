import { outputFilename, sha256Hex } from "./io.ts";
import { carveMask, exactPartition, tightCrop } from "./layers.ts";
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
  const usedNames = new Set<string>();
  const uniqueName = (name: string) => {
    if (!usedNames.has(name)) {
      usedNames.add(name);
      return name;
    }
    const dot = name.lastIndexOf(".");
    const stem = dot >= 0 ? name.slice(0, dot) : name;
    const ext = dot >= 0 ? name.slice(dot) : "";
    let index = 2;
    while (usedNames.has(`${stem}-${index}${ext}`)) index += 1;
    const next = `${stem}-${index}${ext}`;
    usedNames.add(next);
    return next;
  };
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
    const scale = item.outputScale ?? 1;
    const raster = resampleMaster({
      source: original.raster,
      inverseHomography: item.inverseHomography,
      canvas: item.canvas,
      mode: "final",
      contour: item.contourPolicy === "preserve-contour" ? item.contour : null,
      content: item.outputPlacement ?? null,
      kernel: scale > 0 && scale < 1 / 1.75 ? "area" : "bilinear",
    });
    const pngBytes = await encodePng(raster);
    const sha = await sha256Hex(pngBytes);
    const filename = uniqueName(outputFilename(original.filename, item.sourceId, "corrected-master"));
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
        item.aspectProvenance === "estimated" ? "Object proportions were estimated, not supplied as a known measurement." : "",
        item.uncertain && plan.decision === "strict" ? "A review condition was waived. The file is not labeled fully validated." : "",
        item.outputPlacement && (item.outputPlacement.x > 0 || item.outputPlacement.y > 0 || item.outputPlacement.width < item.canvas.width || item.outputPlacement.height < item.canvas.height)
          ? "Transparent padding is not photographed content."
          : "",
      ].filter(Boolean),
      originX: 0,
      originY: 0,
      pngBytes,
      raster,
    });
    for (const layer of item.layers ?? []) {
      if (layer.polygon.length < 3) continue;
      const carved = carveMask(raster, layer.polygon, layer.subtract ?? null);
      const placed = layer.tight ? tightCrop(carved) : { raster: carved, originX: 0, originY: 0 };
      const layerBytes = await encodePng(placed.raster);
      const layerName = uniqueName(`${layer.role}/${outputFilename(original.filename, item.sourceId, layer.role)}`);
      outputs.push({
        planId: plan.id,
        sourceId: item.sourceId,
        role: layer.role,
        filename: layerName,
        width: placed.raster.width,
        height: placed.raster.height,
        sha256: await sha256Hex(layerBytes),
        status: "verified",
        uncertain: item.uncertain || plan.decision === "best-effort",
        warnings: [
          layer.tight
            ? `Tight crop of the corrected master. Place it back at ${placed.originX}, ${placed.originY}. It was not resampled again.`
            : "Registered to the corrected master. The original was not resampled again.",
        ],
        originX: placed.originX,
        originY: placed.originY,
        pngBytes: layerBytes,
        raster: placed.raster,
      });
    }
    const partition = (item.layers ?? []).filter((layer) => layer.mode === "partition");
    if (partition.length > 0) {
      const registered = outputs.filter(
        (output) =>
          output.sourceId === item.sourceId &&
          partition.some((layer) => layer.role === output.role) &&
          (output.originX ?? 0) === 0 &&
          (output.originY ?? 0) === 0 &&
          output.raster.width === raster.width &&
          output.raster.height === raster.height,
      );
      if (registered.length !== partition.length) {
        throw new Error(
          `${original.filename} declares a complementary partition, but ${registered.length} of ${partition.length} layers are full-canvas registered masks. A tight crop cannot complete a partition. The archive was not released.`,
        );
      }
      const verdict = exactPartition(
        raster,
        registered.map((output) => output.raster),
      );
      if (!verdict.exact) {
        throw new Error(
          `${original.filename} is a complementary partition, but ${verdict.overlap} pixels overlap, ${verdict.missing} are missing, and ${verdict.outside} sit outside the master. The archive was not released. An independent mask is not checked this way.`,
        );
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
