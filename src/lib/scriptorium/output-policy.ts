import type { FrozenSource, Quad } from "./types.ts";
import { resolveNamedBack, type BackStatus } from "./automatic-deck-role.ts";
import { capToLongEdge, FUTURE_KEEP_NOTE, isThresholdProfile, thresholdProfile, webpSupport, type ThresholdProfileId } from "./threshold.ts";
import { NEUTRAL_PADDING_HEX, parsePaddingColor, type ThresholdCanvasPadding } from "./canvas-padding.ts";

/** Masters above this edge are refused. They are not silently clamped to 1024, 2048, or 4096. */
export const OUTPUT_EDGE_LIMIT = 8192;

export type Fidelity = "original" | "optimized" | "threshold";
export type DimensionPolicy = "individual" | "uniform" | "grouped";
export type OutputFormat = "png" | "jpeg";
export type ArchivePackage = "studio" | "future" | "current" | "reliquary";

export type OutputPolicy = {
  version: 1;
  fidelity: Fidelity;
  dimensions: DimensionPolicy;
  /** 0 keeps more detail. 100 prefers smaller files. Ignored unless fidelity is optimized. */
  strength: number;
  /** Deck-import encoding. The Scriptorium archive's verified master stays PNG. */
  format: OutputFormat;
  includeOriginals: boolean;
  /** Geometric masters stay transparent. This is not the deck fill. */
  padding: "transparent";
  filename: string;
  thresholdProfile: ThresholdProfileId | null;
  package: ArchivePackage;
  /** Deck-import fill for artificial canvas padding. Does not resample. */
  thresholdPadding: ThresholdCanvasPadding;
  /** #rrggbb. Used only when thresholdPadding is color. */
  thresholdPaddingColor: string;
  /** Exact original filename `back`, or null. Never inferred from the picture or the order. */
  sharedBackSourceId: string | null;
  /** Empty keeps source collection order. Not a pixel change. */
  cardOrder: string[];
  /** Filename-exact shared-back status. Legacy plans without it are absent, not guessed. */
  backStatus: BackStatus;
  /** Every successfully imported photograph whose original name was exactly back. */
  reservedSourceIds: string[];
};

export type PlannedOutput = {
  sourceId: string;
  native: { width: number; height: number };
  content: { x: number; y: number; width: number; height: number };
  canvas: { width: number; height: number };
  /** Linear scale from the native master to the content box. Never above the fidelity scale. */
  scale: number;
  padded: boolean;
  group: string;
};

const KNOTS: Array<[number, number]> = [
  [0, 1],
  [25, 0.83],
  [50, 0.67],
  [75, 0.5],
  [100, 0.33],
];

export function defaultOutputPolicy(): OutputPolicy {
  return {
    version: 1,
    fidelity: "original",
    dimensions: "individual",
    strength: 0,
    format: "png",
    includeOriginals: false,
    padding: "transparent",
    filename: "scriptorium-collection.zip",
    thresholdProfile: null,
    package: "studio",
    thresholdPadding: "neutral",
    thresholdPaddingColor: NEUTRAL_PADDING_HEX,
    sharedBackSourceId: null,
    cardOrder: [],
    backStatus: "absent",
    reservedSourceIds: [],
  };
}

/** Empty workspace default. A real upload replaces the name and the back role. Originals are not copied into the archive. */
export function diagnosticOutputPolicy(): OutputPolicy {
  return normalizeOutputPolicy({
    fidelity: "threshold",
    thresholdProfile: "standard",
    dimensions: "grouped",
    package: "reliquary",
    includeOriginals: false,
    filename: "scriptorium-diagnostic.zip",
    thresholdPadding: "neutral",
  });
}

/** One policy for the photographs that were actually imported. Role comes only from the original archive name. */
export function forgeOutputPolicy(input: {
  sources: ReadonlyArray<{ id: string; originalPath?: string | null; entryId?: string | null }>;
  stem?: string | null;
}): OutputPolicy {
  const resolved = resolveNamedBack(input.sources.map((source) => ({
    entryId: source.entryId || source.id,
    originalPath: source.originalPath || "",
    sourceId: source.id,
  })));
  const stem = (input.stem || "").replace(/\.zip$/i, "").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, "-").replace(/^\.+/, "").slice(0, 60);
  return normalizeOutputPolicy({
    fidelity: "threshold",
    thresholdProfile: "standard",
    dimensions: "grouped",
    package: "reliquary",
    includeOriginals: false,
    filename: stem ? `${stem}-TToS.zip` : "scriptorium-deck-TToS.zip",
    thresholdPadding: "neutral",
    sharedBackSourceId: resolved.sharedBackSourceId,
    cardOrder: input.sources.map((source) => source.id),
    backStatus: resolved.status,
    reservedSourceIds: resolved.reservedSourceIds,
  });
}

export function normalizeOutputPolicy(value: (Partial<Omit<OutputPolicy, "package">> & { package?: ArchivePackage | "deck" }) | null | undefined): OutputPolicy {
  const base = defaultOutputPolicy();
  if (!value) return base;
  const fidelity = value.fidelity === "optimized" || value.fidelity === "threshold" ? value.fidelity : "original";
  const dimensions = value.dimensions === "uniform" || value.dimensions === "grouped" ? value.dimensions : "individual";
  const strength = Math.min(100, Math.max(0, Math.round(Number(value.strength) || 0)));
  const filename = safeArchiveName(value.filename || base.filename);
  const profile = fidelity === "threshold" ? (isThresholdProfile(value.thresholdProfile) ? value.thresholdProfile : "standard") : null;
  const format = fidelity === "threshold" && profile !== "archival" ? "jpeg" : "png";
  const thresholdPadding: ThresholdCanvasPadding = value.thresholdPadding === "color" || value.thresholdPadding === "preserve" ? value.thresholdPadding : "neutral";
  const parsedColor = parsePaddingColor(value.thresholdPaddingColor);
  const colorMode = thresholdPadding === "color" && parsedColor ? "color" : thresholdPadding === "color" ? "neutral" : thresholdPadding;
  const back = typeof value.sharedBackSourceId === "string" && value.sharedBackSourceId.trim() ? value.sharedBackSourceId.trim() : null;
  const requested = value.package === "deck" ? "future" : value.package;
  const packageName: ArchivePackage = requested === "future" || requested === "current" || requested === "reliquary" ? requested : "studio";
  const seen = new Set<string>();
  const cardOrder: string[] = [];
  if (Array.isArray(value.cardOrder)) {
    for (const item of value.cardOrder) {
      if (typeof item !== "string") continue;
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      cardOrder.push(id);
      if (cardOrder.length >= 500) break;
    }
  }
  return {
    version: 1,
    fidelity,
    dimensions,
    strength,
    format,
    includeOriginals: value.includeOriginals === true,
    padding: "transparent",
    filename,
    thresholdProfile: profile,
    package: packageName,
    thresholdPadding: colorMode,
    thresholdPaddingColor: parsedColor ? value.thresholdPaddingColor!.trim().toLowerCase() : NEUTRAL_PADDING_HEX,
    sharedBackSourceId: back,
    cardOrder,
    backStatus: value.backStatus === "designated" || value.backStatus === "ambiguous" || value.backStatus === "unavailable" ? value.backStatus : back ? "designated" : "absent",
    reservedSourceIds: Array.isArray(value.reservedSourceIds) ? value.reservedSourceIds.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 500) : [],
  };
}

/** Fields that change pixels. A new filename does not. */
export function pixelPolicyKey(policy: OutputPolicy): string {
  return JSON.stringify({
    fidelity: policy.fidelity,
    dimensions: policy.dimensions,
    strength: policy.fidelity === "optimized" ? policy.strength : 0,
    thresholdProfile: policy.fidelity === "threshold" ? policy.thresholdProfile : null,
    padding: policy.padding,
  });
}

export function isIdentityOutput(policy: OutputPolicy | null | undefined): boolean {
  if (!policy) return true;
  if (policy.fidelity === "optimized") return false;
  if (policy.fidelity === "threshold") {
    const ceiling = thresholdProfile(policy.thresholdProfile).longEdge;
    return ceiling == null && policy.dimensions === "individual";
  }
  return policy.dimensions === "individual" && policy.format === "png";
}

/** Piecewise linear through the published knots. This is linear resolution, not a quality percentage. */
export function linearRetention(strength: number): number {
  const s = Math.min(100, Math.max(0, strength));
  for (let index = 1; index < KNOTS.length; index++) {
    const [x0, y0] = KNOTS[index - 1];
    const [x1, y1] = KNOTS[index];
    if (s <= x1) return y0 + ((y1 - y0) * (s - x0)) / (x1 - x0);
  }
  return 0.33;
}

export function detailLabel(strength: number, fidelity: Fidelity = "optimized"): string {
  if (fidelity === "original") return "Maximum detail";
  if (strength <= 10) return "Maximum detail";
  if (strength <= 35) return "High detail";
  if (strength <= 60) return "Balanced";
  if (strength <= 80) return "Compact";
  return "Strong reduction";
}

export function preCropEstimate(width: number, height: number, strength: number) {
  const linear = linearRetention(strength);
  return {
    width: Math.max(1, Math.round(width * linear)),
    height: Math.max(1, Math.round(height * linear)),
    linear,
    pixelRetention: linear * linear,
    label: detailLabel(strength, "optimized"),
    preCrop: true as const,
    note: "This is a pre-crop estimate from the photograph itself. The extracted object is only as large as its measured extent. An 8K photograph does not contain an 8K object unless the object fills the frame. Perspective correction resamples the original; it is not a bit-identical copy.",
  };
}

export function uncompressedRasterNote(outputs: Array<{ canvas: { width: number; height: number } }>): string {
  const pixels = outputs.reduce((sum, item) => sum + item.canvas.width * item.canvas.height, 0);
  const megabytes = (pixels * 4) / (1024 * 1024);
  if (!Number.isFinite(megabytes) || megabytes <= 0) return "The archive size is not known until the PNG files are encoded.";
  return `Uncompressed corrected rasters are about ${megabytes.toFixed(1)} MB before PNG compression. The zip will be smaller. This is not a promised file size.`;
}

export type NativeMaster = { sourceId: string; width: number; height: number };

function fittedMaster(width: number, height: number, policy: OutputPolicy): { width: number; height: number } {
  if (policy.fidelity === "optimized") {
    const retention = linearRetention(policy.strength);
    return { width: Math.max(1, Math.round(width * retention)), height: Math.max(1, Math.round(height * retention)) };
  }
  if (policy.fidelity === "threshold") return capToLongEdge(width, height, thresholdProfile(policy.thresholdProfile).longEdge);
  return { width, height };
}

function thresholdNote(policy: OutputPolicy): string {
  const profile = thresholdProfile(policy.thresholdProfile);
  if (!profile.longEdge) return "Archival keeps the measured object resolution. Nothing is enlarged, and detail is not reduced to meet a byte target. Detection was not rerun.";
  return `${profile.label} limits the long edge to ${profile.longEdge} pixels and does not enlarge a smaller object. Proportions stay as measured. Detection was not rerun.`;
}

/** Written onto a frozen plan. It does not resample. */
export function thresholdPlanNote(policy: OutputPolicy): string | null {
  if (policy.fidelity !== "threshold") return null;
  const profile = thresholdProfile(policy.thresholdProfile);
  if (!profile.longEdge) return "Archival keeps the measured object resolution as lossless PNG. Nothing is enlarged, and detail is not reduced to meet a byte target. Detection was not rerun.";
  const compat = profile.compatibility === "current-importer"
    ? "This follows today's ordinary card-face size. It does not promise the current importer keeps every prepared byte."
    : FUTURE_KEEP_NOTE;
  return `${profile.label} version ${profile.version} limits the long edge to ${profile.longEdge} pixels for ${profile.application}. A smaller object is not enlarged. ${compat} Detection was not rerun.`;
}

export function planOutputs(
  items: NativeMaster[],
  policy: OutputPolicy,
): { ok: true; outputs: PlannedOutput[]; note: string } | { ok: false; reason: string; alternative: string } {
  const scaled = items.map((item) => {
    const fitted = fittedMaster(item.width, item.height, policy);
    return { ...item, aspect: item.width / Math.max(1, item.height), width: fitted.width, height: fitted.height };
  });
  let outputs: PlannedOutput[];
  let note: string;
  if (policy.dimensions === "individual" || scaled.length < 2) {
    outputs = scaled.map((item) => box(item, item.width, item.height, item.width, item.height, 0, 0, false, "each"));
    note = policy.fidelity === "original"
      ? "Each photograph keeps the pixel size of its measured object. Nothing is enlarged to the uncropped photograph, and nothing is capped at 2048 or 4096."
      : policy.fidelity === "threshold"
        ? thresholdNote(policy)
        : `Optimized output keeps about ${Math.round(linearRetention(policy.strength) * 100)}% of the linear resolution. Proportions are unchanged. Detection was not rerun.`;
  } else if (policy.dimensions === "grouped") {
    const groups = clusterAspects(scaled);
    outputs = [];
    for (const group of groups) {
      const tight = standardDeck(policy) ? tightDeckSize(group) : null;
      outputs.push(...fitGroup(group, `group-${group[0] ? Math.round(group[0].aspect * 1000) : 0}`, tight));
    }
    const reduced = outputs.some((item) => item.group.startsWith("group-") && !item.padded && itemsWereReduced(scaled, item));
    note = reduced
      ? "Each group shares one canvas. Closely matched Standard deck images can be reduced together to avoid artificial margins. Check the recorded dimensions for each card."
      : "Each compatible proportion group shares one size. Different proportions are not stretched onto one shape.";
  } else if (compatible(scaled.map((item) => item.aspect))) {
    outputs = fitGroup(scaled, "collection").map((item) => ({ ...item, group: "collection" }));
    note = "These objects are close in proportion, so they share one pixel size. Larger photographs are reduced to the smallest. None are enlarged.";
  } else {
    const canvasW = Math.max(...scaled.map((item) => item.width));
    const canvasH = Math.max(...scaled.map((item) => item.height));
    outputs = scaled.map((item) => {
      const x = Math.round((canvasW - item.width) / 2);
      const y = Math.round((canvasH - item.height) / 2);
      return box(item, item.width, item.height, canvasW, canvasH, x, y, item.width !== canvasW || item.height !== canvasH, "padded");
    });
    note = `The photographs do not share a proportion, so they are not stretched. Each keeps its own shape on a shared ${canvasW}×${canvasH} canvas. Empty padding is transparent and is not photographed content.`;
  }
  const tooBig = outputs.find((item) => item.canvas.width > OUTPUT_EDGE_LIMIT || item.canvas.height > OUTPUT_EDGE_LIMIT || item.content.width > OUTPUT_EDGE_LIMIT || item.content.height > OUTPUT_EDGE_LIMIT);
  if (tooBig) {
    return {
      ok: false,
      reason: `The planned master is ${tooBig.canvas.width}×${tooBig.canvas.height}. This session will not sample a side longer than ${OUTPUT_EDGE_LIMIT} pixels.`,
      alternative: "Choose Optimized and a higher strength until the long edge fits, or leave that photograph out. The size was not reduced silently.",
    };
  }
  return { ok: true, outputs, note };
}

export function retargetSource(source: FrozenSource, planned: PlannedOutput): FrozenSource {
  const nativeW = Math.max(1, source.canvas.width);
  const nativeH = Math.max(1, source.canvas.height);
  const sx = planned.content.width / nativeW;
  const sy = planned.content.height / nativeH;
  const scale = (sx + sy) / 2;
  if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6 && planned.content.x === 0 && planned.content.y === 0 && planned.canvas.width === nativeW && planned.canvas.height === nativeH) {
    return source;
  }
  const bx = source.canvas.x0 - planned.content.x / sx;
  const by = source.canvas.y0 - planned.content.y / sy;
  const affine = [1 / sx, 0, bx, 0, 1 / sy, by, 0, 0, 1];
  const inverse = multiply(source.inverseHomography, affine);
  const forward = multiply(invertAffine(sx, sy, bx, by), source.homography);
  const mapPoint = (point: { x: number; y: number }) => ({
    x: planned.content.x + point.x * sx,
    y: planned.content.y + point.y * sy,
  });
  return {
    ...source,
    homography: forward,
    inverseHomography: inverse,
    canvas: { width: planned.canvas.width, height: planned.canvas.height, x0: 0, y0: 0 },
    outputPlacement: { x: planned.content.x, y: planned.content.y, width: planned.content.width, height: planned.content.height },
    outputScale: scale,
    layers: (source.layers ?? []).map((layer) => ({
      ...layer,
      polygon: layer.polygon.map(mapPoint),
      subtract: layer.subtract?.map(mapPoint) ?? null,
    })),
  };
}

export function assertEncodableFormat(format: string): { ok: true; format: "png" | "jpeg" } | { ok: false; reason: string } {
  if (format === "png") return { ok: true, format: "png" };
  if (format === "jpeg") return { ok: true, format: "jpeg" };
  if (format === "webp") return { ok: false, reason: webpSupport().reason };
  return { ok: false, reason: `${format || "That format"} is not available. Nothing was encoded.` };
}

export function safeArchiveName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, "-").replace(/^\.+/, "").slice(0, 80);
  const base = cleaned.replace(/\.zip$/i, "") || "scriptorium-collection";
  return `${base}.zip`;
}

export function uncompressedNoteFor(width: number, height: number): string {
  return uncompressedRasterNote([{ canvas: { width, height } }]);
}

export type PrepStage = "discover" | "measure" | "collective" | "recover" | "validate" | "finished";

const STAGE_WEIGHT = { discover: 0.2, measure: 0.2, collective: 0.3, recover: 0.2, validate: 0.1 };

/** Overall preparation fraction. Ready is the only 1. Skipped recovery gives its weight back to the stages that ran. */
export function preparationFraction(stage: PrepStage, stageFraction: number, ready: boolean, skipRecover = false): number {
  if (ready) return 1;
  const weights = skipRecover
    ? { discover: 0.25, measure: 0.25, collective: 0.4, recover: 0, validate: 0.1 }
    : STAGE_WEIGHT;
  const order = ["discover", "measure", "collective", "recover", "validate"] as const;
  if (stage === "finished") return 0.99;
  const index = order.indexOf(stage);
  let overall = 0;
  for (let cursor = 0; cursor < index; cursor++) overall += weights[order[cursor]];
  overall += weights[stage] * Math.min(1, Math.max(0, stageFraction));
  return Math.min(0.99, overall);
}

export function presentationMode(input: { reduced: boolean; hidden: boolean }): "static" | "animated" {
  return input.reduced || input.hidden ? "static" : "animated";
}

export function savePickerSupported(host: { isSecureContext?: boolean; showSaveFilePicker?: unknown } | null | undefined): boolean {
  return !!host?.isSecureContext && typeof host.showSaveFilePicker === "function";
}

export async function interpretSavePicker<T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: "cancelled" | "failed"; detail: string }> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "AbortError") return { ok: false, reason: "cancelled", detail: "The save location was cancelled. Export did not start." };
    return { ok: false, reason: "failed", detail: error instanceof Error ? error.message : "The save location could not be opened." };
  }
}

export type WritableTarget = {
  createWritable: () => Promise<WritableStream & { write?: (data: Blob) => Promise<void>; close?: () => Promise<void> }>;
};

export async function writeVerifiedBlob(blob: Blob, handle: WritableTarget): Promise<{ ok: true } | { ok: false; detail: string }> {
  try {
    const writable = await handle.createWritable();
    if (typeof blob.stream === "function" && typeof writable.getWriter === "function") {
      await blob.stream().pipeTo(writable);
      return { ok: true };
    }
    if (writable.write) {
      await writable.write(blob);
      await writable.close?.();
      return { ok: true };
    }
    return { ok: false, detail: "The chosen file could not be written." };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : "The save failed. Extraction was not repeated." };
  }
}

/** A retained archive is written again. Extraction is not part of this step. */
export function retrySavePlan(staged: boolean): "reuse-staged" | "needs-export" {
  return staged ? "reuse-staged" : "needs-export";
}

function box(item: { sourceId: string; width: number; height: number }, contentW: number, contentH: number, canvasW: number, canvasH: number, x: number, y: number, padded: boolean, group: string): PlannedOutput {
  const nativeW = item.width;
  const nativeH = item.height;
  return {
    sourceId: item.sourceId,
    native: { width: nativeW, height: nativeH },
    content: { x, y, width: contentW, height: contentH },
    canvas: { width: canvasW, height: canvasH },
    scale: contentW / Math.max(1, nativeW),
    padded,
    group,
  };
}

function standardDeck(policy: OutputPolicy): boolean {
  return policy.package === "reliquary" && policy.fidelity === "threshold" && policy.thresholdProfile === "standard" && policy.thresholdPadding === "neutral";
}

function itemsWereReduced(scaled: Array<{ sourceId: string; width: number; height: number }>, item: PlannedOutput): boolean {
  const native = scaled.find((entry) => entry.sourceId === item.sourceId);
  return !!native && (item.canvas.width < native.width || item.canvas.height < native.height);
}

/** A shared frame only when every card rounds to the same short edge. An outlier keeps the older median canvas. */
function tightDeckSize(items: Array<{ width: number; height: number; aspect: number }>): { width: number; height: number } | null {
  if (items.length < 2) return null;
  const width = Math.min(...items.map((item) => item.width));
  const height = Math.min(...items.map((item) => item.height));
  if (width < 0.9 * median(items.map((item) => item.width)) || height < 0.9 * median(items.map((item) => item.height))) return null;
  if (height < width || width < 64) return null;
  for (let edge = height; edge >= Math.max(height - 8, Math.ceil(height * 0.995)); edge--) {
    const across = Math.round(items[0].aspect * edge);
    if (across <= width && items.every((item) => Math.round(item.aspect * edge) === across)) return { width: across, height: edge };
  }
  return null;
}

function fitGroup(items: Array<{ sourceId: string; width: number; height: number; aspect: number }>, group: string, tight: { width: number; height: number } | null = null): PlannedOutput[] {
  if (tight) return items.map((item) => box(item, tight.width, tight.height, tight.width, tight.height, 0, 0, false, group));
  const commonW = Math.max(1, Math.round(median(items.map((item) => item.width))));
  const commonH = Math.max(1, Math.round(median(items.map((item) => item.height))));
  return items.map((item) => {
    const fit = Math.min(1, commonW / item.width, commonH / item.height);
    const contentW = Math.max(1, Math.round(item.width * fit));
    const contentH = Math.max(1, Math.round(item.height * fit));
    const padded = Math.abs(contentW - commonW) > 1 || Math.abs(contentH - commonH) > 1;
    if (!padded) return box({ sourceId: item.sourceId, width: item.width, height: item.height }, commonW, commonH, commonW, commonH, 0, 0, false, group);
    const x = Math.max(0, Math.round((commonW - contentW) / 2));
    const y = Math.max(0, Math.round((commonH - contentH) / 2));
    return box({ sourceId: item.sourceId, width: item.width, height: item.height }, contentW, contentH, commonW, commonH, x, y, true, group);
  });
}

function compatible(aspects: number[]): boolean {
  if (aspects.length < 2) return true;
  const mid = median(aspects);
  return aspects.every((aspect) => Math.abs(aspect - mid) / Math.max(aspect, mid, 1e-6) <= 0.08);
}

function clusterAspects(items: Array<{ sourceId: string; width: number; height: number; aspect: number }>): Array<typeof items> {
  const sorted = items.slice().sort((a, b) => a.aspect - b.aspect || a.sourceId.localeCompare(b.sourceId));
  const groups: Array<typeof items> = [];
  for (const item of sorted) {
    const last = groups.at(-1);
    const ref = last?.[0]?.aspect ?? item.aspect;
    if (!last || Math.abs(item.aspect - ref) / Math.max(item.aspect, ref) > 0.08) groups.push([item]);
    else last.push(item);
  }
  return groups;
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function multiply(a: number[], b: number[]): number[] {
  const out = new Array<number>(9).fill(0);
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      out[row * 3 + col] = a[row * 3] * b[col] + a[row * 3 + 1] * b[3 + col] + a[row * 3 + 2] * b[6 + col];
    }
  }
  return out;
}

function invertAffine(sx: number, sy: number, bx: number, by: number): number[] {
  return [sx, 0, -sx * bx, 0, sy, -sy * by, 0, 0, 1];
}

export function photographedSpan(quad: Quad): { width: number; height: number } {
  const width = (Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y) + Math.hypot(quad[2].x - quad[3].x, quad[2].y - quad[3].y)) / 2;
  const height = (Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y) + Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y)) / 2;
  return { width: Math.round(width), height: Math.round(height) };
}
