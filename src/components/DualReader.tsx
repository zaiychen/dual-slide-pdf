import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PdfDocumentEngine } from '../core/pdfEngine';
import {
  buildLayoutMetrics,
  findVisibleRange,
  mapLeftToRightOffset,
  normalizedPositionToOffset,
  offsetToNormalizedPosition,
  stepPageScrollOffset,
  type NormalizedPosition,
} from '../core/syncMath';
import type { PageSlotLayout, StepSize, ZoomMode } from '../types/reader';
import { PageSlot } from './PageSlot';

export interface DualReaderController {
  jumpToPage: (pageNumber: number) => void;
  jumpToPosition: (pageIndex: number, ratio: number, viewportOffsetFraction?: number) => void;
  stepPages: (deltaPages: number) => void;
  jumpStart: () => void;
  jumpEnd: () => void;
  getCurrentScale: () => number;
  getAnchor: () => NormalizedPosition;
}

interface DualReaderProps {
  engine: PdfDocumentEngine;
  initialPosition: NormalizedPosition | null;
  zoomMode: ZoomMode;
  customScale: number;
  stepSize: StepSize;
  toolbarPinned: boolean;
  isFullscreen: boolean;
  searchQuery: string;
  searchCaseSensitive: boolean;
  activeSearchPage: number | null;
  activeSearchMatchInPage: number | null;
  onStatusChange: (leftPage: number, rightPage: number | null, effectiveScale: number) => void;
  onAnchorChange: (pos: NormalizedPosition) => void;
  onInternalLink: (dest: string | unknown[]) => void;
  onExternalLink: (url: string) => void;
  onControllerReady: (controller: DualReaderController | null) => void;
}

const DIVIDER_WIDTH = 1;
const OVERSCAN_PAGES = 2;

export function DualReader({
  engine,
  initialPosition,
  zoomMode,
  customScale,
  stepSize,
  toolbarPinned,
  isFullscreen,
  searchQuery,
  searchCaseSensitive,
  activeSearchPage,
  activeSearchMatchInPage,
  onStatusChange,
  onAnchorChange,
  onInternalLink,
  onExternalLink,
  onControllerReady,
}: DualReaderProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const leftStripRef = useRef<HTMLDivElement | null>(null);
  const rightStripRef = useRef<HTMLDivElement | null>(null);

  const [viewport, setViewport] = useState({ width: 1200, height: 800 });

  const anchorRef = useRef<NormalizedPosition>(
    initialPosition ?? { index: 0, ratio: 0, inGap: false }
  );
  const prevEngineRef = useRef<PdfDocumentEngine | null>(null);
  const prevFullscreenRef = useRef(isFullscreen);
  const prevLayoutKeyRef = useRef<string>('');
  const pendingScrollRestoreRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  const [leftRange, setLeftRange] = useState<{ start: number; end: number } | null>({
    start: 0,
    end: Math.min(engine.pageCount - 1, 3),
  });
  const [rightRange, setRightRange] = useState<{ start: number; end: number } | null>(
    engine.pageCount > 1 ? { start: 1, end: Math.min(engine.pageCount - 1, 4) } : null
  );

  // Measure outer container dimensions reactively (including sidebar open/close & fullscreen)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      setViewport((prev) => {
        const w = Math.max(320, Math.floor(rect.width));
        const h = Math.max(240, Math.floor(rect.height));
        if (prev.width === w && prev.height === h) return prev;
        return { width: w, height: h };
      });
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [toolbarPinned, isFullscreen]);

  const halfWidth = Math.max(200, Math.floor((viewport.width - DIVIDER_WIDTH) / 2));

  const metrics = useMemo(
    () =>
      buildLayoutMetrics(
        engine.pages,
        zoomMode,
        customScale,
        halfWidth,
        viewport.height,
        undefined,
        undefined,
        undefined,
        { presentationMode: isFullscreen }
      ),
    [engine.pages, zoomMode, customScale, halfWidth, viewport.height, isFullscreen]
  );

  // Widen stage only in custom zoom when pages exceed pane width so horizontal scrolling works cleanly
  const paneWidth = useMemo(() => {
    if (zoomMode !== 'custom') return halfWidth;
    let maxPageW = 0;
    for (const slot of metrics.slots) {
      if (slot.width > maxPageW) maxPageW = slot.width;
    }
    return Math.max(halfWidth, Math.ceil(maxPageW + 32));
  }, [zoomMode, halfWidth, metrics.slots]);

  const syncVisualTransforms = useCallback(
    (leftOffset: number, shouldPrune = false, notifyAnchor = false) => {
      const rightOffset = mapLeftToRightOffset(leftOffset, metrics.slots, metrics.gap);

      if (leftStripRef.current) {
        leftStripRef.current.style.transform = `translate3d(0, ${-leftOffset}px, 0)`;
      }
      if (rightStripRef.current) {
        rightStripRef.current.style.transform = `translate3d(0, ${-rightOffset}px, 0)`;
      }

      const nextLeft = findVisibleRange(
        metrics.slots,
        leftOffset,
        viewport.height,
        metrics.topPad,
        OVERSCAN_PAGES
      );
      const nextRight =
        metrics.slots.length > 1
          ? findVisibleRange(
              metrics.slots,
              rightOffset,
              viewport.height,
              metrics.topPad,
              OVERSCAN_PAGES
            )
          : null;

      setLeftRange((prev) => {
        if (prev?.start === nextLeft?.start && prev?.end === nextLeft?.end) return prev;
        return nextLeft;
      });
      setRightRange((prev) => {
        if (prev?.start === nextRight?.start && prev?.end === nextRight?.end) return prev;
        return nextRight;
      });

      const pos = offsetToNormalizedPosition(leftOffset, metrics.slots, metrics.gap);
      anchorRef.current = pos;

      if (notifyAnchor) {
        onAnchorChange(pos);
      }

      const leftPageNum = Math.min(engine.pageCount, pos.index + 1);
      const rightPageNum = pos.index + 2 <= engine.pageCount ? pos.index + 2 : null;
      const effectiveScale = metrics.slots[pos.index]?.scale ?? 1;
      onStatusChange(leftPageNum, rightPageNum, effectiveScale);

      if (shouldPrune) {
        const keep = new Set<number>();
        if (nextLeft) {
          for (let i = nextLeft.start; i <= nextLeft.end; i++) {
            keep.add(metrics.slots[i].pageNumber);
          }
        }
        if (nextRight) {
          for (let i = nextRight.start; i <= nextRight.end; i++) {
            keep.add(metrics.slots[i].pageNumber);
          }
        }
        engine.pruneInFlight(keep);
      }
    },
    [engine, metrics, onAnchorChange, onStatusChange, viewport.height]
  );

  // Restore scroll anchor whenever layout geometry changes (zoom / resize / sidebar / fullscreen / new doc)
  const layoutKey = `${zoomMode}|${customScale}|${halfWidth}|${viewport.height}|${engine.pageCount}|${isFullscreen ? 1 : 0}`;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const isNewDoc = prevEngineRef.current !== engine;
    const enteredFullscreen = !prevFullscreenRef.current && isFullscreen;
    prevEngineRef.current = engine;
    prevFullscreenRef.current = isFullscreen;

    if (isNewDoc) {
      const startAnchor: NormalizedPosition = initialPosition
        ? {
            index: Math.min(Math.max(0, initialPosition.index), Math.max(0, engine.pageCount - 1)),
            ratio: Math.min(Math.max(0, initialPosition.ratio), 1),
            inGap: Boolean(initialPosition.inGap),
          }
        : { index: 0, ratio: 0, inGap: false };
      anchorRef.current = startAnchor;
      prevLayoutKeyRef.current = layoutKey;

      const target = normalizedPositionToOffset(startAnchor, metrics.slots, metrics.gap);
      const clamped = Math.min(Math.max(0, target), metrics.maxScrollTop);

      pendingScrollRestoreRef.current = true;
      el.scrollTop = clamped;
      el.scrollLeft = 0;
      syncVisualTransforms(clamped, true, false);
      pendingScrollRestoreRef.current = false;
      return;
    }

    const isNewLayout = prevLayoutKeyRef.current !== layoutKey;
    prevLayoutKeyRef.current = layoutKey;

    if (isNewLayout) {
      if (enteredFullscreen) {
        const slot = metrics.slots[Math.min(anchorRef.current.index, metrics.slots.length - 1)];
        if (slot && slot.frameHeight <= viewport.height + 1) {
          anchorRef.current = { index: slot.index, ratio: 0, inGap: false };
        }
      }
      const target = normalizedPositionToOffset(anchorRef.current, metrics.slots, metrics.gap);
      const clamped = Math.min(Math.max(0, target), metrics.maxScrollTop);
      pendingScrollRestoreRef.current = Math.abs(el.scrollTop - clamped) > 0.5;
      el.scrollTop = clamped;
      syncVisualTransforms(clamped, true, false);
      pendingScrollRestoreRef.current = false;
    } else {
      syncVisualTransforms(el.scrollTop, false, false);
    }
  }, [engine, initialPosition, layoutKey, metrics, syncVisualTransforms]);

  const handleScroll = useCallback(() => {
    if (pendingScrollRestoreRef.current) return;
    if (rafRef.current !== null) return;

    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      syncVisualTransforms(el.scrollTop, true, true);
    });
  }, [syncVisualTransforms]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  // Expose imperative controls for Toolbar, Outline, Links, and keyboard shortcuts
  useEffect(() => {
    const controller: DualReaderController = {
      jumpToPage: (pageNumber: number) => {
        const el = scrollRef.current;
        if (!el || metrics.slots.length === 0) return;
        const idx = Math.min(Math.max(0, Math.round(pageNumber) - 1), metrics.slots.length - 1);
        const target = Math.min(metrics.slots[idx].frameTop, metrics.maxScrollTop);
        el.scrollTo({ top: target, behavior: 'auto' });
        syncVisualTransforms(target, true, true);
      },
      jumpToPosition: (pageIndex: number, ratio: number, viewportOffsetFraction = 0) => {
        const el = scrollRef.current;
        if (!el || metrics.slots.length === 0) return;
        const clampedIdx = Math.min(Math.max(0, pageIndex), metrics.slots.length - 1);
        const slot = metrics.slots[clampedIdx];
        // When an entire slide fits inside one presentation frame, snap cleanly to that frame
        // so search/outline/link jumps keep the whole slide centered rather than half-scrolled.
        if (isFullscreen && slot.frameHeight <= viewport.height + 1) {
          const target = Math.min(Math.max(0, slot.frameTop), metrics.maxScrollTop);
          el.scrollTo({ top: target, behavior: 'auto' });
          syncVisualTransforms(target, true, true);
          return;
        }
        const clampedRatio = Math.min(Math.max(0, ratio), 1);
        const rawTarget = normalizedPositionToOffset(
          { index: clampedIdx, ratio: clampedRatio, inGap: false },
          metrics.slots,
          metrics.gap
        );
        const offsetPx = viewportOffsetFraction > 0 ? viewport.height * viewportOffsetFraction : 0;
        const target = Math.min(Math.max(0, rawTarget - offsetPx), metrics.maxScrollTop);
        el.scrollTo({ top: target, behavior: 'auto' });
        syncVisualTransforms(target, true, true);
      },
      stepPages: (deltaPages: number) => {
        const el = scrollRef.current;
        if (!el || metrics.slots.length === 0) return;
        const actualDelta = deltaPages === 0 ? stepSize : deltaPages;
        const target = stepPageScrollOffset(el.scrollTop, actualDelta, metrics.slots, metrics.maxScrollTop);
        el.scrollTo({ top: target, behavior: 'smooth' });
      },
      jumpStart: () => {
        const el = scrollRef.current;
        if (!el) return;
        el.scrollTo({ top: 0, behavior: 'smooth' });
      },
      jumpEnd: () => {
        const el = scrollRef.current;
        if (!el) return;
        el.scrollTo({ top: metrics.maxScrollTop, behavior: 'smooth' });
      },
      getCurrentScale: () => {
        const idx = Math.min(anchorRef.current.index, Math.max(0, metrics.slots.length - 1));
        return metrics.slots[idx]?.scale ?? 1;
      },
      getAnchor: () => anchorRef.current,
    };
    onControllerReady(controller);
    return () => onControllerReady(null);
  }, [isFullscreen, metrics, onControllerReady, stepSize, syncVisualTransforms, viewport.height]);

  const leftSlots: PageSlotLayout[] = useMemo(() => {
    if (!leftRange) return [];
    return metrics.slots.slice(leftRange.start, leftRange.end + 1);
  }, [leftRange, metrics.slots]);

  const rightSlots: PageSlotLayout[] = useMemo(() => {
    if (!rightRange || metrics.slots.length <= 1) return [];
    return metrics.slots.slice(rightRange.start, rightRange.end + 1);
  }, [metrics.slots, rightRange]);

  const totalStageWidth = paneWidth * 2 + DIVIDER_WIDTH;

  return (
    <div
      ref={scrollRef}
      className={`reader-scroll ${toolbarPinned ? 'has-pinned-toolbar' : 'is-fullscreen'} ${isFullscreen ? 'is-dark' : ''}`}
      onScroll={handleScroll}
      aria-label="双栏错位同步 PDF 阅读区"
    >
      <div
        className="reader-grid"
        style={{
          height: `${metrics.spacerHeight}px`,
          width: `${Math.max(viewport.width, totalStageWidth)}px`,
        }}
      >
        <div
          className="reader-sticky"
          style={{
            height: `${viewport.height}px`,
            width: `${Math.max(viewport.width, totalStageWidth)}px`,
          }}
        >
          <div className="pane pane-left" style={{ width: `${paneWidth}px` }}>
            <div
              ref={leftStripRef}
              className="pane-strip"
              style={{ paddingTop: `${metrics.topPad}px` }}
            >
              <div className="pane-strip-inner">
                {leftSlots.map((slot) => (
                  <PageSlot
                    key={`L-${slot.pageNumber}`}
                    engine={engine}
                    layout={slot}
                    searchQuery={searchQuery}
                    searchCaseSensitive={searchCaseSensitive}
                    activeMatchInPage={
                      activeSearchPage === slot.pageNumber ? activeSearchMatchInPage : null
                    }
                    onInternalLink={onInternalLink}
                    onExternalLink={onExternalLink}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="pane-divider" />

          <div className="pane pane-right" style={{ width: `${paneWidth}px` }}>
            <div
              ref={rightStripRef}
              className="pane-strip"
              style={{ paddingTop: `${metrics.topPad}px` }}
            >
              <div className="pane-strip-inner">
                {rightSlots.map((slot) => (
                  <PageSlot
                    key={`R-${slot.pageNumber}`}
                    engine={engine}
                    layout={slot}
                    searchQuery={searchQuery}
                    searchCaseSensitive={searchCaseSensitive}
                    activeMatchInPage={
                      activeSearchPage === slot.pageNumber ? activeSearchMatchInPage : null
                    }
                    onInternalLink={onInternalLink}
                    onExternalLink={onExternalLink}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
