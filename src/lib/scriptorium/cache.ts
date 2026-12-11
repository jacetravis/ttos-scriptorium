import type { Raster } from "./types.ts";

/** Decoded RGBA budget. One 12-megapixel photograph is about 48 MB, so the default keeps a working image and little else. */
export const DECODED_BUDGET_BYTES = 32 * 1024 * 1024;

export function rasterBytes(raster: Raster | null | undefined): number {
  return raster?.data.byteLength ?? 0;
}

export function retainedRasterBytes(items: Iterable<{ raster: Raster | null }>): number {
  let total = 0;
  for (const item of items) total += rasterBytes(item.raster);
  return total;
}

/**
 * Drop the oldest decoded rasters until the byte total is within budget.
 * Ids in `keep` stay, even if that leaves the total over budget.
 * Returns the ids that still hold pixels, oldest first.
 */
export function evictRasters<T extends { raster: Raster | null }>(
  order: string[],
  items: Map<string, T>,
  budgetBytes: number,
  keep: Set<string>,
): string[] {
  const next = order.filter((id) => items.get(id)?.raster);
  let used = 0;
  for (const id of next) used += rasterBytes(items.get(id)?.raster);
  while (used > budgetBytes) {
    const index = next.findIndex((id) => !keep.has(id));
    if (index < 0) break;
    const id = next.splice(index, 1)[0];
    const item = items.get(id);
    if (!item?.raster) continue;
    used -= rasterBytes(item.raster);
    item.raster = null;
  }
  return next;
}
