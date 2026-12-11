import type { Raster } from "./types.ts";

/** Disclosed neutral fill. White, not a sampled photograph color. */
export const NEUTRAL_PADDING_HEX = "#ffffff";
export const NEUTRAL_PADDING = { r: 255, g: 255, b: 255 } as const;

/**
 * First inspected Threshold Standard deck. Figures are that export, not a promise
 * for the next collection. Decimal megabytes, as reported.
 */
export const INSPECTED_STANDARD_EXPORT = {
  images: 20,
  width: 1474,
  height: 2560,
  placement: { x: 0, y: 1, width: 1474, height: 2558 },
  transparentPixelsEach: 2948,
  archiveMegabytes: 37.76,
  jpegImages: 15,
  jpegMegabytes: 9.57,
  pngImages: 5,
  pngMegabytes: 28.17,
  experimentalJpegMegabytes: 3.12,
  experimentalCollectionMegabytes: 12.69,
} as const;

export type ThresholdCanvasPadding = "neutral" | "color" | "preserve";

export type PaddingColor = { r: number; g: number; b: number };

export type ContentPlacement = { x: number; y: number; width: number; height: number };

export type TransparencyCensus = {
  artificialPadding: number;
  blockedPadding: number;
  contentTransparency: number;
  contour: number;
  layers: number;
  missingCoverage: number;
};

export type PaddingPreparation = {
  raster: Raster;
  encode: "jpeg" | "png";
  note: string;
  census: TransparencyCensus;
};

export function parsePaddingColor(value: string | null | undefined): PaddingColor | null {
  const match = /^#([0-9a-fA-F]{6})$/.exec((value ?? "").trim());
  if (!match) return null;
  const packed = Number.parseInt(match[1], 16);
  return { r: (packed >> 16) & 255, g: (packed >> 8) & 255, b: packed & 255 };
}

export function paddingHex(color: PaddingColor): string {
  const channel = (value: number) => value.toString(16).padStart(2, "0");
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

export function inspectedStandardNote(): string {
  const observed = INSPECTED_STANDARD_EXPORT;
  return `An inspected ${observed.images}-image Threshold Standard export at ${observed.width}×${observed.height} was ${observed.archiveMegabytes} MB: ${observed.jpegImages} JPEG files totaling ${observed.jpegMegabytes} MB and ${observed.pngImages} PNG files totaling ${observed.pngMegabytes} MB. Each PNG had ${observed.transparentPixelsEach} transparent pixels, only in the first and last rows. A separate encoder filled that pad with white and those five became about ${observed.experimentalJpegMegabytes} MB, for about ${observed.experimentalCollectionMegabytes} MB of images. That observation is not this collection's size. Preferred ranges stay targets. Detail is not crushed to meet them.`;
}

/** Same center test as the resampler. A pixel is padding only when its center is outside the placed photograph. */
export function outsidePlacement(x: number, y: number, placement: ContentPlacement): boolean {
  const cx = x + 0.5;
  const cy = y + 0.5;
  return cx < placement.x || cy < placement.y || cx >= placement.x + placement.width || cy >= placement.y + placement.height;
}

function activePlacement(placement: ContentPlacement | null | undefined): ContentPlacement | null {
  if (!placement) return null;
  if (![placement.x, placement.y, placement.width, placement.height].every((value) => Number.isFinite(value))) return null;
  if (placement.width <= 0 || placement.height <= 0) return null;
  return placement;
}

function emptyCensus(): TransparencyCensus {
  return { artificialPadding: 0, blockedPadding: 0, contentTransparency: 0, contour: 0, layers: 0, missingCoverage: 0 };
}

/** Classifies transparency. It does not change pixels. */
export function censusTransparency(
  raster: Raster,
  placement: ContentPlacement | null | undefined,
  context: { contourPolicy?: string | null; layerCount?: number } = {},
): TransparencyCensus {
  const census = emptyCensus();
  const region = activePlacement(placement);
  const layers = (context.layerCount ?? 0) > 0;
  const contour = context.contourPolicy === "preserve-contour";
  const data = raster.data;
  const width = raster.width;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    if (alpha === 255) continue;
    const pixel = index / 4;
    const x = pixel % width;
    const y = (pixel - x) / width;
    if (region && outsidePlacement(x, y, region)) {
      if (alpha === 0 && data[index] === 0 && data[index + 1] === 0 && data[index + 2] === 0) census.artificialPadding += 1;
      else census.blockedPadding += 1;
      continue;
    }
    if (layers) census.layers += 1;
    else if (contour) census.contour += 1;
    else if (alpha === 0) census.missingCoverage += 1;
    else census.contentTransparency += 1;
  }
  return census;
}

export function protectedTransparency(census: TransparencyCensus): boolean {
  return census.blockedPadding + census.contentTransparency + census.contour + census.layers + census.missingCoverage > 0;
}

function protectionNote(census: TransparencyCensus): string {
  const parts: string[] = [];
  if (census.contentTransparency) parts.push("Transparency inside the extracted photograph was kept. It was not filled, and a JPEG background was not invented.");
  if (census.contour) parts.push("Contour preservation left transparent pixels in the photograph. Those pixels were not filled.");
  if (census.layers) parts.push("Advanced transparent layers are not lossy-encoded. Interior transparency was not filled.");
  if (census.missingCoverage) parts.push("Some pixels inside the photograph have no source sample. They were not invented, and the image stayed lossless PNG.");
  if (census.blockedPadding) parts.push("A pixel outside the placed photograph was not empty padding, so nothing was filled and the image stayed lossless PNG.");
  if (census.artificialPadding) parts.push("Artificial padding was left transparent because other transparency is present.");
  return parts.join(" ");
}

/**
 * Copies the raster and paints only canonical transparent pixels outside the placement.
 * Content pixels, contours, holes, and layers are not written.
 */
export function fillAuthorizedPadding(raster: Raster, placement: ContentPlacement, color: PaddingColor): Raster {
  const data = new Uint8ClampedArray(raster.data);
  const width = raster.width;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] !== 0 || data[index] !== 0 || data[index + 1] !== 0 || data[index + 2] !== 0) continue;
    const pixel = index / 4;
    const x = pixel % width;
    const y = (pixel - x) / width;
    if (!outsidePlacement(x, y, placement)) continue;
    data[index] = color.r;
    data[index + 1] = color.g;
    data[index + 2] = color.b;
    data[index + 3] = 255;
  }
  return { width: raster.width, height: raster.height, data };
}

function fillNote(policy: ThresholdCanvasPadding, color: PaddingColor): string {
  const label = policy === "neutral" ? `neutral white (${NEUTRAL_PADDING_HEX})` : `the selected color (${paddingHex(color)})`;
  return `Artificial canvas padding was filled with ${label}. Only fully transparent pixels outside the placed photograph were changed. The photograph was not resampled, cropped, or recolored. The fidelity check is against that filled raster.`;
}

/**
 * Decides whether a deck raster may become JPEG. Without an explicit request, any
 * transparency stays PNG and nothing is filled. That is the unauthorized path.
 */
export function prepareOpaquePadding(raster: Raster, request?: {
  policy?: ThresholdCanvasPadding | null;
  color?: string | null;
  placement?: ContentPlacement | null;
  contourPolicy?: string | null;
  layerCount?: number;
} | null): PaddingPreparation {
  const census = request
    ? censusTransparency(raster, request.placement, { contourPolicy: request.contourPolicy, layerCount: request.layerCount })
    : censusTransparency(raster, null);
  const transparent = census.artificialPadding + census.blockedPadding + census.contentTransparency + census.contour + census.layers + census.missingCoverage;
  if (!request) {
    return {
      raster,
      encode: transparent ? "png" : "jpeg",
      note: transparent ? "Transparent pixels are present, so this image stayed lossless PNG. A JPEG background was not invented. Complementary layers are not lossy-encoded." : "",
      census,
    };
  }
  const policy = request.policy === "color" || request.policy === "preserve" ? request.policy : "neutral";
  if (!transparent) return { raster, encode: "jpeg", note: "", census };
  if (protectedTransparency(census) || policy === "preserve") {
    const preserved = policy === "preserve" && census.artificialPadding && !protectedTransparency(census)
      ? "Artificial canvas padding stayed transparent, so this image remained lossless PNG. A background was not invented."
      : protectionNote(census);
    return { raster, encode: "png", note: preserved, census };
  }
  const region = activePlacement(request.placement);
  const color = policy === "color" ? parsePaddingColor(request.color) : NEUTRAL_PADDING;
  if (policy === "color" && !color) {
    return {
      raster,
      encode: "png",
      note: "The selected padding color was not a 6-digit hex color, so nothing was filled and this image stayed lossless PNG.",
      census,
    };
  }
  if (!region || !color || census.artificialPadding === 0) {
    return {
      raster,
      encode: "png",
      note: "Transparent pixels are present, so this image stayed lossless PNG. A JPEG background was not invented.",
      census,
    };
  }
  return {
    raster: fillAuthorizedPadding(raster, region, color),
    encode: "jpeg",
    note: fillNote(policy, color),
    census,
  };
}
