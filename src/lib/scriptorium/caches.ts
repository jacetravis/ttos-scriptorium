let clearBitmaps = () => {};

export function registerBitmapClear(clear: () => void): void {
  clearBitmaps = clear;
}

export function clearBitmapCache(): void {
  clearBitmaps();
}
