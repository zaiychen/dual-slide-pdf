import type { PageMeta, PageSlotLayout, ZoomMode } from '../types/reader';

export const PAGE_GAP = 16;
export const TOP_PAD = 12;
export const BOTTOM_PAD = 12;
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4.0;

export interface LayoutMetrics {
  slots: PageSlotLayout[];
  gap: number;
  topPad: number;
  bottomPad: number;
  totalContentHeight: number;
  /** Maximum scrollable offset of the master (left-pane) scroll container */
  maxScrollTop: number;
  /** Total height of the outer spacer element inside the scroll container */
  spacerHeight: number;
}

export interface NormalizedPosition {
  /** 0-based page index in left pane */
  index: number;
  /** 0..1 progress within page body (when inGap is false) or within gap (when inGap is true) */
  ratio: number;
  /** Whether the offset currently sits in the vertical gap after `index` */
  inGap: boolean;
}

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Compute per-page display scale based on zoom mode and current pane/viewport dimensions.
 * - `fit-height`: fits each page vertically inside viewport height (default), while also
 *   preventing horizontal clipping if the pane is narrower than the scaled page.
 * - `fit-width`: fits each page horizontally inside the pane width independently.
 * - `custom`: applies a single uniform scale across all pages.
 */
export function computePageScale(
  meta: PageMeta,
  zoomMode: ZoomMode,
  customScale: number,
  paneWidth: number,
  viewportHeight: number,
  topPad = TOP_PAD,
  bottomPad = TOP_PAD,
  sidePad = 16
): number {
  const safeW = Math.max(120, paneWidth - sidePad * 2);
  const safeH = Math.max(120, viewportHeight - topPad - bottomPad);
  const pageW = Math.max(1, meta.width);
  const pageH = Math.max(1, meta.height);

  if (zoomMode === 'fit-height') {
    const heightScale = safeH / pageH;
    const widthScale = safeW / pageW;
    return clamp(Math.min(heightScale, widthScale), MIN_SCALE, MAX_SCALE);
  }

  if (zoomMode === 'fit-width') {
    return clamp(safeW / pageW, MIN_SCALE, MAX_SCALE);
  }

  return clamp(customScale, MIN_SCALE, MAX_SCALE);
}

/**
 * Build vertical slot geometry for all PDF pages in a column.
 * Notice `top` starts at 0 inside the inner transformed strip; visual top padding is applied
 * uniformly by `paddingTop: topPad` on both left and right pane strips.
 */
export function buildLayoutMetrics(
  pages: PageMeta[],
  zoomMode: ZoomMode,
  customScale: number,
  paneWidth: number,
  viewportHeight: number,
  gap = PAGE_GAP,
  topPad = TOP_PAD,
  bottomPad = BOTTOM_PAD
): LayoutMetrics {
  const slots: PageSlotLayout[] = [];
  let cursor = 0;

  for (let i = 0; i < pages.length; i++) {
    const meta = pages[i];
    const scale = computePageScale(meta, zoomMode, customScale, paneWidth, viewportHeight, topPad, bottomPad);
    const width = Math.round(meta.width * scale * 100) / 100;
    const height = Math.round(meta.height * scale * 100) / 100;

    slots.push({
      pageNumber: meta.pageNumber,
      index: i,
      top: cursor,
      width,
      height,
      scale,
    });

    cursor += height + (i < pages.length - 1 ? gap : 0);
  }

  const totalContentHeight = cursor;

  if (slots.length === 0) {
    return {
      slots,
      gap,
      topPad,
      bottomPad,
      totalContentHeight: 0,
      maxScrollTop: 0,
      spacerHeight: Math.max(0, viewportHeight),
    };
  }

  const lastSlot = slots[slots.length - 1];
  // Allow scrolling either until the bottom of the last page meets the bottom of the viewport,
  // OR at minimum until the top of the last page aligns with the top of the left pane
  // (so the right pane can always scroll completely into blank space).
  const scrollToShowLastBottom = totalContentHeight + topPad + bottomPad - viewportHeight;
  const maxScrollTop = Math.max(lastSlot.top, scrollToShowLastBottom, 0);

  return {
    slots,
    gap,
    topPad,
    bottomPad,
    totalContentHeight,
    maxScrollTop,
    spacerHeight: Math.max(viewportHeight, viewportHeight + maxScrollTop),
  };
}

/**
 * Binary-search the slot index whose region [top, nextTop) contains `offset`.
 */
export function findSlotIndexAtOffset(slots: PageSlotLayout[], offset: number): number {
  if (slots.length === 0) return 0;
  if (offset <= 0) return 0;

  let lo = 0;
  let hi = slots.length - 1;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (slots[mid].top <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

/**
 * Convert a pixel scroll offset into a normalized (pageIndex, intraPageRatio) position.
 */
export function offsetToNormalizedPosition(
  offset: number,
  slots: PageSlotLayout[],
  gap = PAGE_GAP
): NormalizedPosition {
  if (slots.length === 0) {
    return { index: 0, ratio: 0, inGap: false };
  }

  const clampedOffset = Math.max(0, offset);
  const index = findSlotIndexAtOffset(slots, clampedOffset);
  const slot = slots[index];
  const localY = clampedOffset - slot.top;

  if (localY <= slot.height || index === slots.length - 1) {
    const ratio = slot.height > 0 ? clamp(localY / slot.height, 0, 1) : 0;
    return { index, ratio, inGap: false };
  }

  const gapY = localY - slot.height;
  const ratio = gap > 0 ? clamp(gapY / gap, 0, 1) : 0;
  return { index, ratio, inGap: true };
}

/**
 * Convert a normalized position back into a pixel scroll offset.
 */
export function normalizedPositionToOffset(
  pos: NormalizedPosition,
  slots: PageSlotLayout[],
  gap = PAGE_GAP
): number {
  if (slots.length === 0) return 0;
  const idx = clamp(pos.index, 0, slots.length - 1);
  const slot = slots[idx];
  const r = clamp(pos.ratio, 0, 1);

  if (pos.inGap && idx < slots.length - 1) {
    return slot.top + slot.height + r * gap;
  }
  return slot.top + r * slot.height;
}

/**
 * Map a master (left-pane) scroll offset to the synchronized right-pane offset with +1 page shift.
 *
 * Guarantees:
 * - C0 continuity across page bodies, gaps, and into the trailing blank region.
 * - For uniform-height pages, right moves strictly 1:1 with left (`right = left + h + gap`).
 * - For mixed-height pages, page tops and bottoms stay strictly aligned with zero cumulative drift.
 * - When left scrolls past the top of the last page (page N), right smoothly leaves page N above
 *   the viewport and remains blank.
 */
export function mapLeftToRightOffset(
  leftOffset: number,
  slots: PageSlotLayout[],
  gap = PAGE_GAP
): number {
  if (slots.length <= 1) {
    // Only 0 or 1 page: right pane has nothing to show
    return slots.length === 1 ? slots[0].top + slots[0].height + gap + Math.max(0, leftOffset) : 0;
  }

  const clampedLeft = Math.max(0, leftOffset);
  const index = findSlotIndexAtOffset(slots, clampedLeft);
  const leftSlot = slots[index];
  const localY = clampedLeft - leftSlot.top;

  // Left is inside the last page -> right pane is past the document end (blank space)
  if (index >= slots.length - 1) {
    const lastSlot = slots[slots.length - 1];
    return lastSlot.top + lastSlot.height + gap + Math.max(0, localY);
  }

  const rightSlot = slots[index + 1];

  // Left is within page body -> interpolate across right page body
  if (localY <= leftSlot.height) {
    const ratio = leftSlot.height > 0 ? clamp(localY / leftSlot.height, 0, 1) : 0;
    return rightSlot.top + ratio * rightSlot.height;
  }

  // Left is within the gap after `leftSlot` -> interpolate across gap after `rightSlot`
  const gapRatio = gap > 0 ? clamp((localY - leftSlot.height) / gap, 0, 1) : 0;
  return rightSlot.top + rightSlot.height + gapRatio * gap;
}

/**
 * Find the contiguous slice [start, end] (inclusive, 0-based) of slots intersecting
 * `[scrollOffset - topPad, scrollOffset + viewportHeight]`, expanded by `overscan` pages.
 * Returns null if no slots intersect (e.g., blank trailing region in right pane).
 */
export function findVisibleRange(
  slots: PageSlotLayout[],
  scrollOffset: number,
  viewportHeight: number,
  topPad = TOP_PAD,
  overscan = 2
): { start: number; end: number } | null {
  if (slots.length === 0 || viewportHeight <= 0) return null;

  const viewTop = scrollOffset - topPad;
  const viewBottom = scrollOffset + viewportHeight;

  // First slot whose bottom > viewTop
  let lo = 0;
  let hi = slots.length - 1;
  let firstVisible = slots.length;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const slotBottom = slots[mid].top + slots[mid].height;
    if (slotBottom > viewTop) {
      firstVisible = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  if (firstVisible >= slots.length || slots[firstVisible].top >= viewBottom) {
    return null;
  }

  // Last slot whose top < viewBottom
  lo = firstVisible;
  hi = slots.length - 1;
  let lastVisible = firstVisible;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (slots[mid].top < viewBottom) {
      lastVisible = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return {
    start: Math.max(0, firstVisible - overscan),
    end: Math.min(slots.length - 1, lastVisible + overscan),
  };
}

/**
 * Compute target master scroll offset when stepping forward/backward by `deltaPages` discrete pages.
 */
export function stepPageScrollOffset(
  currentOffset: number,
  deltaPages: number,
  slots: PageSlotLayout[],
  maxScrollTop: number
): number {
  if (slots.length === 0) return 0;

  const pos = offsetToNormalizedPosition(currentOffset, slots);
  // If scrolling backward from partway down a page (e.g. page 2.4 -> snap to page 2.0 first when |delta|===1),
  // wait: for crisp 1-page reading steps like (1.5, 2.5) -> (0.5, 1.5)? Better to snap to clean page tops
  // when stepping with PageUp/PageDown/Arrow keys so (1,2) -> (2,3) -> (3,4) feels exact.
  let targetIndex: number;
  if (deltaPages > 0) {
    const base = pos.inGap ? pos.index + 1 : pos.index;
    targetIndex = base + deltaPages;
  } else {
    targetIndex = pos.ratio > 0.08 && Math.abs(deltaPages) === 1 ? pos.index : pos.index + deltaPages;
  }

  const clampedIdx = clamp(targetIndex, 0, slots.length - 1);
  return clamp(slots[clampedIdx].top, 0, maxScrollTop);
}
