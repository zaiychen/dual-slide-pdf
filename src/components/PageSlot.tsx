import { setLayerDimensions, TextLayer } from 'pdfjs-dist';
import { useEffect, useRef, useState } from 'react';
import type { PdfDocumentEngine } from '../core/pdfEngine';
import {
  buildNormalizedPageText,
  filterTextItems,
  findMatchesInPageText,
  type SearchableTextItem,
} from '../core/searchText';
import type { PageLinkItem, PageSlotLayout } from '../types/reader';

interface HighlightRect {
  left: number;
  top: number;
  width: number;
  height: number;
  isActive: boolean;
}

interface PageSlotProps {
  engine: PdfDocumentEngine;
  layout: PageSlotLayout;
  searchQuery: string;
  searchCaseSensitive: boolean;
  activeMatchInPage: number | null;
  onInternalLink: (dest: string | unknown[]) => void;
  onExternalLink: (url: string) => void;
}

export function PageSlot({
  engine,
  layout,
  searchQuery,
  searchCaseSensitive,
  activeMatchInPage,
  onInternalLink,
  onExternalLink,
}: PageSlotProps) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const textDivsRef = useRef<HTMLElement[]>([]);
  const textItemsRef = useRef<SearchableTextItem[]>([]);

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [textLayerVersion, setTextLayerVersion] = useState(0);
  const [highlights, setHighlights] = useState<HighlightRect[]>([]);
  const [links, setLinks] = useState<PageLinkItem[]>([]);
  const [isSelecting, setIsSelecting] = useState(false);

  // 1) Rasterized Canvas layer (shared LRU cache across left & right panes)
  useEffect(() => {
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;

    const blit = (source: HTMLCanvasElement, pixelWidth: number, pixelHeight: number) => {
      canvasEl.width = pixelWidth;
      canvasEl.height = pixelHeight;
      const ctx = canvasEl.getContext('2d', { alpha: false });
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, pixelWidth, pixelHeight);
      ctx.drawImage(source, 0, 0, pixelWidth, pixelHeight);
    };

    const cached = engine.getCachedPage(layout.pageNumber, layout.scale, dpr);
    if (cached) {
      blit(cached.canvas, cached.pixelWidth, cached.pixelHeight);
      setStatus('ready');
      return;
    }

    setStatus('loading');
    let active = true;
    const handle = engine.acquirePageBitmap(layout.pageNumber, layout.scale, dpr);

    handle.promise
      .then((entry) => {
        if (!active || !canvasRef.current) return;
        blit(entry.canvas, entry.pixelWidth, entry.pixelHeight);
        setStatus('ready');
      })
      .catch((err) => {
        if (!active) return;
        if (err && (err.name === 'AbortError' || err.name === 'RenderingCancelledException')) {
          return;
        }
        setStatus('error');
      });

    return () => {
      active = false;
      handle.release();
    };
  }, [engine, layout.pageNumber, layout.scale]);

  // 2) Selectable TextLayer (PDF.js v4 API)
  useEffect(() => {
    const container = textLayerRef.current;
    if (!container) return;

    let active = true;
    let instance: TextLayer | null = null;
    container.replaceChildren();
    textDivsRef.current = [];
    textItemsRef.current = [];

    Promise.all([
      engine.getTextContent(layout.pageNumber),
      engine.getPageViewport(layout.pageNumber, layout.scale),
    ])
      .then(([textContent, viewport]) => {
        if (!active || !textLayerRef.current) return;
        container.replaceChildren();
        container.style.setProperty('--scale-factor', String(viewport.scale));
        setLayerDimensions(container, viewport);

        instance = new TextLayer({
          textContentSource: textContent,
          container,
          viewport,
        });
        return instance.render().then(() => {
          if (!active || !instance) return;
          textDivsRef.current = instance.textDivs;
          textItemsRef.current = filterTextItems(textContent.items);
          setTextLayerVersion((v) => v + 1);
        });
      })
      .catch((err) => {
        if (!active) return;
        if (err && (err.name === 'AbortError' || err.name === 'RenderingCancelledException')) {
          return;
        }
        // Silently ignore malformed text layers on scanned/image-only PDFs
      });

    return () => {
      active = false;
      instance?.cancel();
      textDivsRef.current = [];
      textItemsRef.current = [];
      container.replaceChildren();
    };
  }, [engine, layout.pageNumber, layout.scale]);

  // 3) Compute search highlight rectangles from rendered TextLayer spans (zero DOM mutation)
  useEffect(() => {
    if (!searchQuery || textLayerVersion === 0 || !slotRef.current) {
      setHighlights([]);
      return;
    }

    const items = textItemsRef.current;
    const divs = textDivsRef.current;
    if (items.length === 0 || divs.length === 0) {
      setHighlights([]);
      return;
    }

    const normalized = buildNormalizedPageText(items);
    const matches = findMatchesInPageText(normalized, searchQuery, searchCaseSensitive, 200);
    if (matches.length === 0) {
      setHighlights([]);
      return;
    }

    const slotRect = slotRef.current.getBoundingClientRect();
    const rects: HighlightRect[] = [];

    for (const m of matches) {
      const isActive = activeMatchInPage === m.matchIndexInPage;
      for (const slice of m.slices) {
        const span = divs[slice.itemIndex];
        if (!span) continue;
        const textNode = span.firstChild;
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) continue;
        const nodeLen = textNode.textContent?.length ?? 0;
        const start = Math.max(0, Math.min(slice.localStart, nodeLen));
        const end = Math.max(start, Math.min(slice.localEnd, nodeLen));
        if (end <= start) continue;

        try {
          const range = document.createRange();
          range.setStart(textNode, start);
          range.setEnd(textNode, end);
          const clientRects = range.getClientRects();
          for (let i = 0; i < clientRects.length; i++) {
            const cr = clientRects[i];
            if (cr.width <= 0 || cr.height <= 0) continue;
            rects.push({
              left: cr.left - slotRect.left - 1,
              top: cr.top - slotRect.top - 1,
              width: cr.width + 2,
              height: cr.height + 2,
              isActive,
            });
          }
        } catch {
          // Guard against unexpected font/node range edge cases
        }
      }
    }

    setHighlights(rects);
  }, [activeMatchInPage, searchCaseSensitive, searchQuery, textLayerVersion]);

  // 4) Internal & External PDF Link annotations
  useEffect(() => {
    let active = true;
    setLinks([]);

    engine
      .getPageLinks(layout.pageNumber, layout.scale)
      .then((items) => {
        if (!active) return;
        setLinks(items);
      })
      .catch(() => {
        if (!active) return;
        setLinks([]);
      });

    return () => {
      active = false;
    };
  }, [engine, layout.pageNumber, layout.scale]);

  // Disable link pointer events while dragging a text selection across the page
  useEffect(() => {
    if (!isSelecting) return;
    const stopSelecting = () => setIsSelecting(false);
    window.addEventListener('pointerup', stopSelecting);
    window.addEventListener('pointercancel', stopSelecting);
    return () => {
      window.removeEventListener('pointerup', stopSelecting);
      window.removeEventListener('pointercancel', stopSelecting);
    };
  }, [isSelecting]);

  return (
    <div
      ref={slotRef}
      className={`page-slot ${isSelecting ? 'is-selecting' : ''}`}
      style={{
        top: `${layout.top}px`,
        width: `${layout.width}px`,
        height: `${layout.height}px`,
      }}
      data-page={layout.pageNumber}
    >
      <canvas ref={canvasRef} className={`page-canvas ${status === 'ready' ? 'is-ready' : ''}`} />

      {highlights.length > 0 && (
        <div className="search-highlight-layer" aria-hidden="true">
          {highlights.map((r, idx) => (
            <div
              key={idx}
              className={`search-hl ${r.isActive ? 'is-active' : ''}`}
              style={{
                left: `${r.left}px`,
                top: `${r.top}px`,
                width: `${r.width}px`,
                height: `${r.height}px`,
              }}
            />
          ))}
        </div>
      )}

      <div
        ref={textLayerRef}
        className="textLayer"
        onPointerDown={(e) => {
          if (e.button === 0) setIsSelecting(true);
        }}
      />

      {links.length > 0 && (
        <div className="link-layer">
          {links.map((link) => (
            <a
              key={link.id}
              className="pdf-link"
              href={link.url ?? '#'}
              style={{
                left: `${link.left}px`,
                top: `${link.top}px`,
                width: `${link.width}px`,
                height: `${link.height}px`,
              }}
              title={link.title}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (link.url) {
                  onExternalLink(link.url);
                } else if (link.dest) {
                  onInternalLink(link.dest);
                }
              }}
            />
          ))}
        </div>
      )}

      {status === 'loading' && (
        <div className="page-skeleton">
          <span>第 {layout.pageNumber} 页</span>
        </div>
      )}
      {status === 'error' && (
        <div className="page-skeleton is-error">
          <span>渲染失败（第 {layout.pageNumber} 页）</span>
        </div>
      )}
      <div className="page-badge">{layout.pageNumber}</div>
    </div>
  );
}
