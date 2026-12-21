import type { PageMeta, PageSlotLayout, ZoomMode } from '../types/reader';

export const PAGE_GAP = 16;
export const TOP_PAD = 12;
export const BOTTOM_PAD = 12;
export const FULLSCREEN_PAD = 10;
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4.0;
export const MAX_AUTO_FIT_SCALE = 8.0;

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
  sidePad = 16,
  maxAutoFitScale = MAX_SCALE
): number {
  const safeW = Math.max(120, paneWidth - sidePad * 2);
  const safeH = Math.max(120, viewportHeight - topPad - bottomPad);
  const pageW = Math.max(1, meta.width);
  const pageH = Math.max(1, meta.height);

  if (zoomMode === 'fit-height') {
    const heightScale = safeH / pageH;
    const widthScale = safeW / pageW;
    return clamp(Math.min(heightScale, widthScale), MIN_SCALE, maxAutoFitScale);
  }

  if (zoomMode === 'fit-width') {
    return clamp(safeW / pageW, MIN_SCALE, maxAutoFitScale);
  }

  return clamp(customScale, MIN_SCALE, MAX_SCALE);
}

export interface LayoutOptions {
  /**
   * Presentation / fullscreen mode:
   * - Forces each page to occupy at least one full viewport height (`frameHeight >= viewportHeight`),
   *   centered vertically inside its frame, so strictly 2 pages (left & right) appear on screen at once.
   * - Auto-fits each slide tightly to the pane boundaries (allowing scale > 4x for small Beamer slides).
   */
  presentationMode?: boolean;
}

/**
 * Build vertical slot geometry for all PDF pages in a column.
 * Notice `top` / `frameTop` start at 0 inside the inner transformed strip; visual top padding is applied
 * uniformly by `paddingTop: topPad` on both left and right pane strips (`0` in presentation mode).
 */
export function buildLayoutMetrics(
  pages: PageMeta[],
  zoomMode: ZoomMode,
  customScale: number,
  paneWidth: number,
  viewportHeight: number,
  gap = PAGE_GAP,
  topPad = TOP_PAD,
  bottomPad = BOTTOM_PAD,
  options: LayoutOptions = {}
): LayoutMetrics {
  const presentationMode = Boolean(options.presentationMode);
  const effectiveGap = presentationMode ? 0 : gap;
  const effectiveTopPad = presentationMode ? 0 : topPad;
  const effectiveBottomPad = presentationMode ? 0 : bottomPad;
  const fitPadX = presentationMode ? FULLSCREEN_PAD : 16;
  const fitPadY = presentationMode ? FULLSCREEN_PAD : topPad;
  const fitBottomPad = presentationMode ? FULLSCREEN_PAD : bottomPad;
  const effectiveZoomMode: ZoomMode = presentationMode && zoomMode !== 'custom' ? 'fit-height' : zoomMode;
  const maxFitScale = presentationMode ? MAX_AUTO_FIT_SCALE : MAX_SCALE;

  const slots: PageSlotLayout[] = [];
  let cursor = 0;

  for (let i = 0; i < pages.length; i++) {
    const meta = pages[i];
    const scale = computePageScale(
      meta,
      effectiveZoomMode,
      customScale,
      paneWidth,
      viewportHeight,
      fitPadY,
      fitBottomPad,
      fitPadX,
      maxFitScale
    );
    const width = Math.round(meta.width * scale * 100) / 100;
    const height = Math.round(meta.height * scale * 100) / 100;

    const frameTop = cursor;
    const frameHeight = presentationMode
      ? Math.max(viewportHeight, height + fitPadY + fitBottomPad)
      : height;
    const paperOffsetY = presentationMode ? Math.max(0, (frameHeight - height) / 2) : 0;

    slots.push({
      pageNumber: meta.pageNumber,
      index: i,
      top: frameTop + paperOffsetY,
      width,
      height,
      scale,
      frameTop,
      frameHeight,
    });

    cursor += frameHeight + (i < pages.length - 1 ? effectiveGap : 0);
  }

  const totalContentHeight = cursor;

  if (slots.length === 0) {
    return {
      slots,
      gap: effectiveGap,
      topPad: effectiveTopPad,
      bottomPad: effectiveBottomPad,
      totalContentHeight: 0,
      maxScrollTop: 0,
      spacerHeight: Math.max(0, viewportHeight),
    };
  }

  const lastSlot = slots[slots.length - 1];
  // Allow scrolling either until the bottom of the last page meets the bottom of the viewport,
  // OR at minimum until the top of the last page's frame aligns with the top of the left pane
  // (so the right pane can always scroll completely into blank space).
  const scrollToShowLastBottom =
    totalContentHeight + effectiveTopPad + effectiveBottomPad - viewportHeight;
  const maxScrollTop = Math.max(lastSlot.frameTop, scrollToShowLastBottom, 0);

  return {
    slots,
    gap: effectiveGap,
    topPad: effectiveTopPad,
    bottomPad: effectiveBottomPad,
    totalContentHeight,
    maxScrollTop,
    spacerHeight: Math.max(viewportHeight, viewportHeight + maxScrollTop),
  };
}

/**
 * Binary-search the slot index whose frame region [frameTop, nextFrameTop) contains `offset`.
 */
export function findSlotIndexAtOffset(slots: PageSlotLayout[], offset: number): number {
  if (slots.length === 0) return 0;
  if (offset <= 0) return 0;

  let lo = 0;
  let hi = slots.length - 1;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (slots[mid].frameTop <= offset) {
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
  const localY = clampedOffset - slot.frameTop;

  if (localY <= slot.frameHeight || index === slots.length - 1) {
    const ratio = slot.frameHeight > 0 ? clamp(localY / slot.frameHeight, 0, 1) : 0;
    return { index, ratio, inGap: false };
  }

  const gapY = localY - slot.frameHeight;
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
    return slot.frameTop + slot.frameHeight + r * gap;
  }
  return slot.frameTop + r * slot.frameHeight;
}

/**
 * Map a master (left-pane) scroll offset to the synchronized right-pane offset with +1 page shift.
 *
 * Guarantees:
 * - C0 continuity across page frames, gaps, and into the trailing blank region.
 * - For uniform-height pages, right moves strictly 1:1 with left (`right = left + frameHeight + gap`).
 * - For mixed-height pages, frame tops and bottoms stay strictly aligned with zero cumulative drift.
 * - When left scrolls past the top of the last page (page N), right smoothly leaves page N above
 *   the viewport and remains blank.
 */
export function mapLeftToRightOffset(
  leftOffset: number,
  slots: PageSlotLayout[],
  gap = PAGE_GAP
): number {
  if (slots.length <= 1) {
    return slots.length === 1
      ? slots[0].frameTop + slots[0].frameHeight + gap + Math.max(0, leftOffset)
      : 0;
  }

  const clampedLeft = Math.max(0, leftOffset);
  const index = findSlotIndexAtOffset(slots, clampedLeft);
  const leftSlot = slots[index];
  const localY = clampedLeft - leftSlot.frameTop;

  // Left is inside the last page -> right pane is past the document end (blank space)
  if (index >= slots.length - 1) {
    const lastSlot = slots[slots.length - 1];
    return lastSlot.frameTop + lastSlot.frameHeight + gap + Math.max(0, localY);
  }

  const rightSlot = slots[index + 1];

  // Left is within frame body -> interpolate across right frame body
  if (localY <= leftSlot.frameHeight) {
    const ratio = leftSlot.frameHeight > 0 ? clamp(localY / leftSlot.frameHeight, 0, 1) : 0;
    return rightSlot.frameTop + ratio * rightSlot.frameHeight;
  }

  // Left is within the gap after `leftSlot` -> interpolate across gap after `rightSlot`
  const gapRatio = gap > 0 ? clamp((localY - leftSlot.frameHeight) / gap, 0, 1) : 0;
  return rightSlot.frameTop + rightSlot.frameHeight + gapRatio * gap;
}

/**
 * Find the contiguous slice [start, end] (inclusive, 0-based) of slots whose frame intersects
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

  // First slot whose frame bottom > viewTop
  let lo = 0;
  let hi = slots.length - 1;
  let firstVisible = slots.length;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const slotBottom = slots[mid].frameTop + slots[mid].frameHeight;
    if (slotBottom > viewTop) {
      firstVisible = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  if (firstVisible >= slots.length || slots[firstVisible].frameTop >= viewBottom) {
    return null;
  }

  // Last slot whose frame top < viewBottom
  lo = firstVisible;
  hi = slots.length - 1;
  let lastVisible = firstVisible;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (slots[mid].frameTop < viewBottom) {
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
  let targetIndex: number;
  if (deltaPages > 0) {
    const base = pos.inGap ? pos.index + 1 : pos.index;
    targetIndex = base + deltaPages;
  } else {
    targetIndex = pos.ratio > 0.08 && Math.abs(deltaPages) === 1 ? pos.index : pos.index + deltaPages;
  }

  const clampedIdx = clamp(targetIndex, 0, slots.length - 1);
  return clamp(slots[clampedIdx].frameTop, 0, maxScrollTop);
}
