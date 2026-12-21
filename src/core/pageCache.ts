export interface CachedPageBitmap {
  key: string;
  pageNumber: number;
  canvas: HTMLCanvasElement;
  cssWidth: number;
  cssHeight: number;
  pixelWidth: number;
  pixelHeight: number;
}

/**
 * Build a deterministic cache key for a page at a quantized visual scale and device pixel ratio.
 */
export function makePageCacheKey(pageNumber: number, scale: number, dpr: number): string {
  const qScale = Math.round(scale * 1000);
  const qDpr = Math.round(dpr * 100);
  return `${pageNumber}@${qScale}@${qDpr}`;
}

/**
 * Bounded LRU cache holding offscreen rendered PDF page canvases.
 *
 * Because page `i+1` is frequently visible simultaneously in the bottom of the left pane
 * and the top of the right pane, sharing a single rasterized canvas avoids doubling PDF.js
 * CPU work and memory usage.
 */
export class PageRenderCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, CachedPageBitmap>();

  constructor(maxEntries = 16) {
    this.maxEntries = maxEntries;
  }

  get(key: string): CachedPageBitmap | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  set(entry: CachedPageBitmap): void {
    if (this.map.has(entry.key)) {
      const prev = this.map.get(entry.key)!;
      if (prev.canvas !== entry.canvas) {
        this.disposeCanvas(prev.canvas);
      }
      this.map.delete(entry.key);
    }

    this.map.set(entry.key, entry);
    this.evictIfNeeded();
  }

  clear(): void {
    for (const entry of this.map.values()) {
      this.disposeCanvas(entry.canvas);
    }
    this.map.clear();
  }

  private evictIfNeeded(): void {
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey);
      if (oldest) {
        this.disposeCanvas(oldest.canvas);
      }
      this.map.delete(oldestKey);
    }
  }

  private disposeCanvas(canvas: HTMLCanvasElement): void {
    // Setting dimensions to 0 immediately releases Chromium's GPU/backing memory
    canvas.width = 0;
    canvas.height = 0;
  }
}
