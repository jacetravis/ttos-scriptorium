import { encodeStraightPng } from "./png-straight.ts";
import { contrastEnergy, decodeBaselineJpeg, encodeJpegForBudget, jpegFrameSize, jpegSignature, meanAbsRgb } from "./jpeg-baseline.ts";
import { sha256Hex } from "./io.ts";
import type { Raster } from "./types.ts";

/** Declarative Threshold Edition profiles. These are output settings, not a second extractor. */
export type ThresholdProfileId = "legacy" | "compact" | "standard" | "collector" | "archival";

export type ThresholdProfile = {
  id: ThresholdProfileId;
  version: 1;
  label: string;
  /** Null keeps the measured object edge. Never a reason to enlarge. */
  longEdge: number | null;
  /** Preferred encoded size per image, in bytes. Not a hard cap and not a reason to shrink the grid. */
  budget: [number, number] | null;
  encoding: "jpeg" | "png";
  application: "The Threshold of Solace";
  compatibility: "current-importer" | "future-asset";
  recommended: boolean;
  summary: string;
};

export const THRESHOLD_PROFILES: Record<ThresholdProfileId, ThresholdProfile> = {
  legacy: {
    id: "legacy",
    version: 1,
    label: "Legacy",
    longEdge: 640,
    budget: [60_000, 130_000],
    encoding: "jpeg",
    application: "The Threshold of Solace",
    compatibility: "current-importer",
    recommended: false,
    summary: "Fits the current ordinary card-face long edge. Detail beyond that edge is not the goal of this profile.",
  },
  compact: {
    id: "compact",
    version: 1,
    label: "Compact",
    longEdge: 1600,
    budget: [120_000, 250_000],
    encoding: "jpeg",
    application: "The Threshold of Solace",
    compatibility: "future-asset",
    recommended: false,
    summary: "A lighter collection that still keeps more detail than the current importer displays.",
  },
  standard: {
    id: "standard",
    version: 1,
    label: "Threshold Standard",
    longEdge: 2560,
    budget: [250_000, 500_000],
    encoding: "jpeg",
    application: "The Threshold of Solace",
    compatibility: "future-asset",
    recommended: true,
    summary: "The proposed future standard for card imagery: inspection, dense screens, and a file that still travels.",
  },
  collector: {
    id: "collector",
    version: 1,
    label: "Collector",
    longEdge: 3840,
    budget: [500_000, 1_000_000],
    encoding: "jpeg",
    application: "The Threshold of Solace",
    compatibility: "future-asset",
    recommended: false,
    summary: "More of the photograph for later magnification. It is not enlarged past the measured object.",
  },
  archival: {
    id: "archival",
    version: 1,
    label: "Archival",
    longEdge: null,
    budget: null,
    encoding: "png",
    application: "The Threshold of Solace",
    compatibility: "future-asset",
    recommended: false,
    summary: "Lossless PNG at the measured object resolution. Photographic detail is not reduced to hit a byte target.",
  },
};

export const TTOS_CURRENT = {
  ordinaryCardLongEdge: 640,
  cardBackLongEdge: 480,
  tableBackgroundLongEdge: 1280,
  rasterEncoding: "jpeg" as const,
  dataUrlCharacterBudget: 180_000,
  maxCards: 200,
  maxUnpackedBytes: 160_000_000,
};

export const THRESHOLD_TAGLINE = "Crafted for the Reliquary. Beautiful deck imagery, optimized for today and prepared for tomorrow.";

export const FUTURE_KEEP_NOTE = "Current TToS versions may reduce imported image resolution. Keep this export to retain the full prepared image quality for future versions.";

const IDS: ThresholdProfileId[] = ["legacy", "compact", "standard", "collector", "archival"];

export function isThresholdProfile(value: unknown): value is ThresholdProfileId {
  return typeof value === "string" && IDS.includes(value as ThresholdProfileId);
}

export function thresholdProfile(id: ThresholdProfileId | null | undefined): ThresholdProfile {
  return THRESHOLD_PROFILES[isThresholdProfile(id) ? id : "standard"];
}

export function capToLongEdge(width: number, height: number, longEdge: number | null): { width: number; height: number } {
  if (!longEdge || longEdge < 1) return { width, height };
  const long = Math.max(width, height);
  if (long <= longEdge) return { width, height };
  const scale = longEdge / long;
  let nextW = Math.max(1, Math.round(width * scale));
  let nextH = Math.max(1, Math.round(height * scale));
  if (Math.max(nextW, nextH) > longEdge) {
    if (nextW >= nextH) {
      nextW = longEdge;
      nextH = Math.max(1, Math.min(longEdge, Math.round(height * (longEdge / width))));
    } else {
      nextH = longEdge;
      nextW = Math.max(1, Math.min(longEdge, Math.round(width * (longEdge / height))));
    }
  }
  return { width: nextW, height: nextH };
}

export function compatibilityNote(id: ThresholdProfileId): string {
  const profile = THRESHOLD_PROFILES[id];
  if (profile.compatibility === "current-importer") {
    return `Legacy follows the current ordinary card face of ${TTOS_CURRENT.ordinaryCardLongEdge} pixels. Current TToS still encodes ordinary rasters as JPEG and may apply its own data-URL budget. This does not promise that the importer keeps every prepared byte. Card backs are a separate ${TTOS_CURRENT.cardBackLongEdge}-pixel path and table backgrounds a ${TTOS_CURRENT.tableBackgroundLongEdge}-pixel path. Those were not modified.`;
  }
  return `${FUTURE_KEEP_NOTE} This profile is larger than today's ordinary ${TTOS_CURRENT.ordinaryCardLongEdge}-pixel card face. Do not expect the current importer to preserve it.`;
}

export function estimateCollectionSize(items: Array<{ width: number; height: number }>, id: ThresholdProfileId): { bytes: number; perImage: number[]; estimate: true; note: string } {
  const profile = THRESHOLD_PROFILES[id];
  const perImage = items.map((item) => {
    if (!profile.budget || !profile.longEdge) {
      return Math.max(1, Math.round(item.width * item.height * 0.35));
    }
    const [low, high] = profile.budget;
    const mid = (low + high) / 2;
    const ceilingArea = profile.longEdge * profile.longEdge * 0.67;
    const factor = Math.min(1, (item.width * item.height) / ceilingArea);
    return Math.max(1, Math.round(mid * Math.sqrt(Math.max(factor, 0.02))));
  });
  const bytes = perImage.reduce((sum, value) => sum + value, 0);
  return {
    bytes,
    perImage,
    estimate: true,
    note: profile.budget
      ? `Estimate only, from the preferred ${Math.round(profile.budget[0] / 1000)}–${Math.round(profile.budget[1] / 1000)} KB range and the planned pixel count. It is not a measured file size and not a quality percentage.`
      : "Estimate only. Archival PNG size is not known until the lossless file is encoded.",
  };
}

export function deckLimitDecision(count: number, unpackedBytes: number | null): { blocked: boolean; reason: string; alternative: string } {
  if (count > TTOS_CURRENT.maxCards) {
    return {
      blocked: true,
      reason: `This collection has ${count} images. The current importer stops at ${TTOS_CURRENT.maxCards} cards.`,
      alternative: "Use the Scriptorium archive to keep the whole collection. Image quality was not reduced, and cards were not dropped automatically.",
    };
  }
  if (unpackedBytes != null && unpackedBytes > TTOS_CURRENT.maxUnpackedBytes) {
    return {
      blocked: true,
      reason: `The unpacked deck images are ${unpackedBytes} bytes. The current importer stops at ${TTOS_CURRENT.maxUnpackedBytes} bytes.`,
      alternative: "Keep the Scriptorium archive. The selected resolution was not reduced to squeeze under that limit.",
    };
  }
  return { blocked: false, reason: "", alternative: "" };
}

/** Blocks a clean deck archive. It does not shrink pixels or drop cards. */
export function refuseDeckPackage(count: number, layerCount: number, unpackedBytes: number | null): { ok: true } | { ok: false; reason: string; alternative: string } {
  const limit = deckLimitDecision(count, unpackedBytes);
  if (limit.blocked) return { ok: false, reason: limit.reason, alternative: limit.alternative };
  if (layerCount > 0) {
    return {
      ok: false,
      reason: "Complementary layers are present. A clean deck archive must not include them as extra cards, and they are not lossy-encoded.",
      alternative: "Use the Scriptorium archive. Image quality was not reduced and no card was dropped.",
    };
  }
  return { ok: true };
}

export function webpSupport(): { available: false; reason: string } {
  return {
    available: false,
    reason: "WebP is not offered. The current importer's ordinary raster path is JPEG, and WebP was not verified for it. Nothing was encoded as WebP.",
  };
}

export function rasterHasTransparency(raster: Raster): boolean {
  for (let index = 3; index < raster.data.length; index += 4) if (raster.data[index] !== 255) return true;
  return false;
}

export function deckFilename(order: number, sourceFilename: string, extension: "jpg" | "png"): string {
  const base = sourceFilename.split(/[/\\]/).pop() ?? "card";
  const stem = base.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "card";
  return `${String(order).padStart(3, "0")}-${stem.slice(0, 54)}.${extension}`;
}

export type DeckDelivery = {
  filename: string;
  bytes: Uint8Array;
  format: "jpeg" | "png";
  width: number;
  height: number;
  sha256: string;
  encoderSetting: number | null;
  chroma: "4:4:4" | null;
  withinPreferredBudget: boolean | null;
  meanAbs: number | null;
  note: string;
};

/** Encodes the already resampled raster. It does not scale, sharpen, or resample again. */
export async function encodeDeckRaster(raster: Raster, profile: ThresholdProfile, filename: string): Promise<DeckDelivery> {
  const transparent = rasterHasTransparency(raster);
  if (profile.encoding === "png" || transparent) {
    const bytes = await encodeStraightPng(raster);
    return {
      filename,
      bytes,
      format: "png",
      width: raster.width,
      height: raster.height,
      sha256: await sha256Hex(bytes),
      encoderSetting: null,
      chroma: null,
      withinPreferredBudget: null,
      meanAbs: 0,
      note: transparent
        ? "Transparent pixels are present, so this image stayed lossless PNG. A JPEG background was not invented. Complementary layers are not lossy-encoded."
        : "Archival PNG. The corrected raster was not reduced to meet a byte target.",
    };
  }
  const encoded = encodeJpegForBudget(raster, profile.budget ? { min: profile.budget[0], max: profile.budget[1] } : null);
  const frame = jpegFrameSize(encoded.bytes);
  if (!jpegSignature(encoded.bytes) || frame.width !== raster.width || frame.height !== raster.height) {
    throw new Error("JPEG verification failed. The file was not packaged.");
  }
  const decoded = decodeBaselineJpeg(encoded.bytes);
  const meanAbs = meanAbsRgb(raster, decoded);
  if (meanAbs > 8) throw new Error("JPEG moved too far from the corrected raster. It was not packaged.");
  const sourceEnergy = contrastEnergy(raster);
  if (sourceEnergy >= 24 && contrastEnergy(decoded) < sourceEnergy * 0.7) {
    throw new Error("JPEG lost the contrast of the corrected raster. It was not packaged.");
  }
  return {
    filename,
    bytes: encoded.bytes,
    format: "jpeg",
    width: frame.width,
    height: frame.height,
    sha256: await sha256Hex(encoded.bytes),
    encoderSetting: encoded.setting,
    chroma: encoded.chroma,
    withinPreferredBudget: encoded.withinPreferredBudget,
    meanAbs,
    note: encoded.note,
  };
}
