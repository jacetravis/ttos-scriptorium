/** Native Reliquary deck documents. These do not resample, invent meanings, or install a deck. */

export const CARDS_CSV_HEADER = "name,suit,rank,keywords,upright,reversed,image,sort_order,image_scale,image_scale_x,image_x,image_y,image_radius,learn_url";
export const PLACEHOLDER_MEANING = "Meaning not yet assigned.";

export type ReliquaryCard = {
  name: string;
  suit: string;
  rank: string;
  keywords: string;
  upright: string;
  reversed: string;
  image: string;
  sortOrder: number;
  imageScale: number;
  imageScaleX: number | null;
  imageX: number;
  imageY: number;
  imageRadius: number;
  learnUrl: string;
};

export type ReliquaryLayout = {
  order: string[];
  faces: string[];
  backId: string | null;
};

export type StridePreview = { width: number; height: number; data: Uint8ClampedArray };

/** Collection order, then any explicit permutation. Unknown ids are ignored. Missing ids stay at the end. */
export function partitionCollection(sourceIds: readonly string[], cardOrder: readonly string[] | null | undefined, sharedBackSourceId: string | null | undefined): ReliquaryLayout {
  const known = new Set(sourceIds);
  const seen = new Set<string>();
  const order: string[] = [];
  for (const id of cardOrder ?? []) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  for (const id of sourceIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  const backId = sharedBackSourceId && known.has(sharedBackSourceId) ? sharedBackSourceId : null;
  return { order, faces: backId ? order.filter((id) => id !== backId) : order.slice(), backId };
}

export function encodedExtension(format: "jpeg" | "png"): "jpg" | "png" {
  return format === "png" ? "png" : "jpg";
}

export function faceFilename(index: number, extension: "jpg" | "png"): string {
  return `card-${String(index).padStart(3, "0")}.${extension}`;
}

export function backFilename(extension: "jpg" | "png"): string {
  return `card-back.${extension}`;
}

export function facePath(index: number, extension: "jpg" | "png"): string {
  return `images/${faceFilename(index, extension)}`;
}

export function backPath(extension: "jpg" | "png"): string {
  return `back/${backFilename(extension)}`;
}

export function reliquaryEntryName(layout: ReliquaryLayout, sourceId: string, extension: "jpg" | "png"): { path: string; filename: string; role: "card-face" | "shared-back"; faceNumber: number | null } {
  if (sourceId === layout.backId) {
    const filename = backFilename(extension);
    return { path: `back/${filename}`, filename, role: "shared-back", faceNumber: null };
  }
  const faceNumber = layout.faces.indexOf(sourceId) + 1;
  if (faceNumber < 1) throw new Error("That photograph is not in the deck order.");
  const filename = faceFilename(faceNumber, extension);
  return { path: `images/${filename}`, filename, role: "card-face", faceNumber };
}

/** Names a Reliquary zip must contain before it can be offered. Does not invent a file. */
export function reliquaryStructureIssues(names: readonly string[]): string[] {
  const has = (suffix: string) => names.some((name) => name === suffix || name.endsWith(`/${suffix}`));
  const issues: string[] = [];
  if (!has("deck.json")) issues.push("deck.json is missing.");
  if (!has("cards.csv")) issues.push("cards.csv is missing.");
  const hasImages = names.some((name) => name === "images" || name.startsWith("images/"));
  if (!hasImages) issues.push("images/ is missing.");
  return issues;
}

export function reliquaryCardRow(faceNumber: number, image: string): ReliquaryCard {
  return {
    name: `Card ${String(faceNumber).padStart(3, "0")}`,
    suit: "custom",
    rank: "",
    keywords: "",
    upright: PLACEHOLDER_MEANING,
    reversed: PLACEHOLDER_MEANING,
    image,
    sortOrder: faceNumber,
    imageScale: 100,
    imageScaleX: null,
    imageX: 0,
    imageY: 0,
    imageRadius: 2,
    learnUrl: "",
  };
}

/** Same quoting rules as the Reliquary writer: comma, quote, and newline are wrapped. */
export function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export function cardsCsv(cards: readonly ReliquaryCard[]): string {
  const lines = [CARDS_CSV_HEADER];
  for (const card of cards) {
    lines.push([
      csvCell(card.name),
      csvCell(card.suit),
      csvCell(card.rank),
      csvCell(card.keywords),
      csvCell(card.upright),
      csvCell(card.reversed),
      csvCell(card.image),
      String(card.sortOrder),
      String(card.imageScale),
      card.imageScaleX == null ? "" : String(card.imageScaleX),
      String(card.imageX),
      String(card.imageY),
      String(card.imageRadius),
      csvCell(card.learnUrl),
    ].join(","));
  }
  return `${lines.join("\n")}\n`;
}

/** Neutral appearance. Matches the Reliquary settingsFrom fallbacks. No table preferences are invented. */
export function neutralDeckSettings(cardBack: string | null) {
  return {
    edge: 100,
    edgeColor: 0,
    edgeSat: 0,
    edgeLight: 26,
    cardThickness: 75,
    cardRadius: 5,
    cardWidth: 55,
    cardLength: 55,
    cardLocked: true,
    cardTemplate: null as null,
    backX: 0,
    backY: 0,
    backScale: 100,
    backRotate: 0,
    cardBack,
    customSuits: [] as string[],
    tableImage: null as null,
    tableX: 0,
    tableY: 0,
    tableScale: 100,
    tableRotate: 0,
    tableColor: 0,
    tableSat: 100,
    tableLight: 100,
    tableContrast: 100,
    tableVignette: 18,
    deckScale: 100,
    stockBack: null as null,
    stockBackPath: null as null,
  };
}

export function deckTitleFromFilename(filename: string): string {
  return filename.replace(/\.zip$/i, "").trim() || "Deck";
}

/** Confirmation thumbnail. Samples on a stride. It does not allocate a full-size canvas and it is not the export resample. */
export function stridePreview(raster: { width: number; height: number; data: ArrayLike<number> }, maxSide = 72): StridePreview | null {
  const width = raster.width | 0;
  const height = raster.height | 0;
  if (width < 1 || height < 1 || raster.data.length < width * height * 4) return null;
  const side = Math.max(8, Math.min(128, maxSide | 0));
  const stride = Math.max(1, Math.ceil(Math.max(width, height) / side));
  const outW = Math.ceil(width / stride);
  const outH = Math.ceil(height / stride);
  const data = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y++) {
    const sy = Math.min(height - 1, y * stride);
    const row = sy * width;
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(width - 1, x * stride);
      const src = (row + sx) * 4;
      const dst = (y * outW + x) * 4;
      data[dst] = raster.data[src];
      data[dst + 1] = raster.data[src + 1];
      data[dst + 2] = raster.data[src + 2];
      data[dst + 3] = raster.data[src + 3];
    }
  }
  return { width: outW, height: outH, data };
}
