import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type {
  OutlineNode,
  PageLinkItem,
  PageMeta,
  PdfDestinationTarget,
  SearchMatch,
} from '../types/reader';
import { makePageCacheKey, PageRenderCache, type CachedPageBitmap } from './pageCache';
import {
  buildNormalizedPageText,
  filterTextItems,
  findMatchesInPageText,
} from './searchText';
import { clamp } from './syncMath';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const MAX_CANVAS_PIXELS = 16_000_000;
const MAX_CANVAS_DIM = 8192;
const MAX_TEXT_CACHE_PAGES = 24;
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

interface InFlightRender {
  key: string;
  pageNumber: number;
  promise: Promise<CachedPageBitmap>;
  cancel: () => void;
  refCount: number;
}

type TextContentResult = Awaited<ReturnType<pdfjsLib.PDFPageProxy['getTextContent']>>;

interface RawLinkAnnotation {
  id: string;
  rect: [number, number, number, number];
  url?: string;
  dest?: string | unknown[];
}

export function getSafeExternalUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.trim().length === 0) return undefined;
  try {
    const parsed = new URL(raw);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export class PdfDocumentEngine {
  private readonly doc: pdfjsLib.PDFDocumentProxy;
  private readonly cache = new PageRenderCache(14);
  private readonly inFlight = new Map<string, InFlightRender>();
  private readonly textCache = new Map<number, TextContentResult>();
  private readonly textInFlight = new Map<number, Promise<TextContentResult>>();
  private readonly rawLinksCache = new Map<number, RawLinkAnnotation[]>();
  private readonly rawLinksInFlight = new Map<number, Promise<RawLinkAnnotation[]>>();
  private readonly plainTextCache = new Map<number, { full: string; lower: string }>();
  private outlineCache: OutlineNode[] | null = null;
  private destroyed = false;

  readonly pageCount: number;
  readonly pages: PageMeta[];
  readonly docKey: string;

  private constructor(doc: pdfjsLib.PDFDocumentProxy, pages: PageMeta[], docKey: string) {
    this.doc = doc;
    this.pageCount = doc.numPages;
    this.pages = pages;
    this.docKey = docKey;
  }

  static async load(bytes: Uint8Array, fallbackName = 'document.pdf'): Promise<PdfDocumentEngine> {
    const loadingTask = pdfjsLib.getDocument({
      data: bytes.slice(),
      useSystemFonts: true,
    });
    const doc = await loadingTask.promise;

    const pages: PageMeta[] = new Array(doc.numPages);
    const batchSize = 32;
    for (let start = 1; start <= doc.numPages; start += batchSize) {
      const end = Math.min(doc.numPages, start + batchSize - 1);
      const tasks: Promise<void>[] = [];
      for (let pageNumber = start; pageNumber <= end; pageNumber++) {
        tasks.push(
          doc.getPage(pageNumber).then((page) => {
            const vp = page.getViewport({ scale: 1 });
            pages[pageNumber - 1] = {
              pageNumber,
              width: vp.width,
              height: vp.height,
            };
          })
        );
      }
      await Promise.all(tasks);
    }

    const fp = doc.fingerprints?.find((v): v is string => typeof v === 'string' && v.length > 0);
    const docKey = fp ? `fp:${fp}` : `name:${fallbackName}:${doc.numPages}:${bytes.byteLength}`;

    return new PdfDocumentEngine(doc, pages, docKey);
  }

  getCachedPage(pageNumber: number, scale: number, dpr: number): CachedPageBitmap | undefined {
    const clampedDpr = Math.min(Math.max(dpr || 1, 1), 2);
    const key = makePageCacheKey(pageNumber, scale, clampedDpr);
    return this.cache.get(key);
  }

  acquirePageBitmap(
    pageNumber: number,
    scale: number,
    dpr: number
  ): { key: string; promise: Promise<CachedPageBitmap>; release: () => void } {
    const clampedDpr = Math.min(Math.max(dpr || 1, 1), 2);
    const key = makePageCacheKey(pageNumber, scale, clampedDpr);

    const cached = this.cache.get(key);
    if (cached) {
      return {
        key,
        promise: Promise.resolve(cached),
        release: () => undefined,
      };
    }

    let flight = this.inFlight.get(key);
    if (!flight) {
      flight = this.startRender(key, pageNumber, scale, clampedDpr);
      this.inFlight.set(key, flight);
    }
    flight.refCount += 1;

    let released = false;
    const activeFlight = flight;
    return {
      key,
      promise: activeFlight.promise,
      release: () => {
        if (released) return;
        released = true;
        activeFlight.refCount -= 1;
        if (activeFlight.refCount <= 0) {
          activeFlight.cancel();
        }
      },
    };
  }

  /**
   * Fetch and cache reusable TextContent for a page (safe to share across left/right panes).
   */
  async getTextContent(pageNumber: number) {
    const hit = this.textCache.get(pageNumber);
    if (hit) {
      // Refresh LRU order
      this.textCache.delete(pageNumber);
      this.textCache.set(pageNumber, hit);
      return hit;
    }

    const existing = this.textInFlight.get(pageNumber);
    if (existing) return existing;

    const promise = (async () => {
      const page = await this.doc.getPage(pageNumber);
      const content = await page.getTextContent();
      if (!this.destroyed) {
        this.textCache.set(pageNumber, content);
        while (this.textCache.size > MAX_TEXT_CACHE_PAGES) {
          const oldest = this.textCache.keys().next().value;
          if (oldest === undefined) break;
          this.textCache.delete(oldest);
        }
      }
      return content;
    })().finally(() => {
      this.textInFlight.delete(pageNumber);
    });

    this.textInFlight.set(pageNumber, promise);
    return promise;
  }

  /**
   * Create a PDF.js PageViewport for TextLayer / LinkLayer layout calculations.
   */
  async getPageViewport(pageNumber: number, scale: number): Promise<pdfjsLib.PageViewport> {
    const page = await this.doc.getPage(pageNumber);
    return page.getViewport({ scale });
  }

  /**
   * Read and project internal/external Link annotations onto CSS pixels at `scale`.
   */
  async getPageLinks(pageNumber: number, scale: number): Promise<PageLinkItem[]> {
    let rawLinks = this.rawLinksCache.get(pageNumber);
    if (!rawLinks) {
      let pending = this.rawLinksInFlight.get(pageNumber);
      if (!pending) {
        pending = (async () => {
          const page = await this.doc.getPage(pageNumber);
          const annotations = await page.getAnnotations({ intent: 'display' });
          const extracted: RawLinkAnnotation[] = [];
          for (const annot of annotations) {
            if (!annot || annot.subtype !== 'Link' || !Array.isArray(annot.rect) || annot.rect.length < 4) {
              continue;
            }
            const url = getSafeExternalUrl(annot.url ?? annot.unsafeUrl);
            const dest =
              typeof annot.dest === 'string' || Array.isArray(annot.dest) ? annot.dest : undefined;
            if (!url && !dest) continue;
            extracted.push({
              id: String(annot.id ?? `${pageNumber}-${extracted.length}`),
              rect: [annot.rect[0], annot.rect[1], annot.rect[2], annot.rect[3]],
              url,
              dest,
            });
          }
          if (!this.destroyed) {
            this.rawLinksCache.set(pageNumber, extracted);
          }
          return extracted;
        })().finally(() => {
          this.rawLinksInFlight.delete(pageNumber);
        });
        this.rawLinksInFlight.set(pageNumber, pending);
      }
      rawLinks = await pending;
    }

    if (rawLinks.length === 0) return [];

    const page = await this.doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale });

    return rawLinks.map((link) => {
      const rect = viewport.convertToViewportRectangle(link.rect);
      const left = Math.min(rect[0], rect[2]);
      const top = Math.min(rect[1], rect[3]);
      const width = Math.abs(rect[2] - rect[0]);
      const height = Math.abs(rect[3] - rect[1]);
      return {
        id: link.id,
        left,
        top,
        width,
        height,
        url: link.url,
        dest: link.dest,
        title: link.url ? link.url : '跳转到文档内位置',
      };
    });
  }

  /**
   * Resolve a PDF named or explicit destination array into a 0-based page index and normalized vertical ratio.
   */
  async resolveDestination(
    rawDest: string | unknown[] | null | undefined
  ): Promise<PdfDestinationTarget | null> {
    if (!rawDest || this.destroyed) return null;

    try {
      const explicit = typeof rawDest === 'string' ? await this.doc.getDestination(rawDest) : rawDest;
      if (!Array.isArray(explicit) || explicit.length === 0 || !explicit[0]) {
        return null;
      }

      let pageIndex: number;
      if (typeof explicit[0] === 'number' && Number.isFinite(explicit[0])) {
        pageIndex = Math.floor(explicit[0]);
      } else {
        pageIndex = await this.doc.getPageIndex(explicit[0] as Parameters<pdfjsLib.PDFDocumentProxy['getPageIndex']>[0]);
      }

      if (pageIndex < 0 || pageIndex >= this.pageCount) {
        return null;
      }

      const mode = explicit[1] as { name?: string } | undefined;
      const modeName = mode && typeof mode === 'object' ? mode.name : undefined;
      let pdfX = 0;
      let pdfY: number | null = null;

      if (modeName === 'XYZ') {
        pdfX = typeof explicit[2] === 'number' ? explicit[2] : 0;
        pdfY = typeof explicit[3] === 'number' ? explicit[3] : null;
      } else if (modeName === 'FitH' || modeName === 'FitBH') {
        pdfY = typeof explicit[2] === 'number' ? explicit[2] : null;
      } else if (modeName === 'FitR') {
        pdfX = typeof explicit[2] === 'number' ? explicit[2] : 0;
        pdfY = typeof explicit[5] === 'number' ? explicit[5] : null;
      }

      let ratio = 0;
      if (pdfY !== null && Number.isFinite(pdfY)) {
        const page = await this.doc.getPage(pageIndex + 1);
        const vp = page.getViewport({ scale: 1 });
        const [, vy] = vp.convertToViewportPoint(pdfX, pdfY);
        if (vp.height > 0 && Number.isFinite(vy)) {
          ratio = clamp(vy / vp.height, 0, 1);
        }
      }

      return { pageIndex, ratio };
    } catch {
      return null;
    }
  }

  /**
   * Read the document outline tree and eagerly resolve destination page numbers for chapter highlighting.
   */
  async getOutline(): Promise<OutlineNode[]> {
    if (this.outlineCache !== null) return this.outlineCache;

    const raw = await this.doc.getOutline();
    if (!raw || raw.length === 0) {
      this.outlineCache = [];
      return this.outlineCache;
    }

    let counter = 0;
    const flatNodes: OutlineNode[] = [];

    const convert = (items: typeof raw): OutlineNode[] =>
      items.map((item) => {
        const rawDest =
          typeof item.dest === 'string' || Array.isArray(item.dest) ? item.dest : null;
        const node: OutlineNode = {
          id: `toc-${counter++}`,
          title: (item.title || '无标题').trim(),
          pageNumber: null,
          ratio: 0,
          rawDest,
          items: [],
        };
        flatNodes.push(node);
        if (Array.isArray(item.items) && item.items.length > 0) {
          node.items = convert(item.items);
        }
        return node;
      });

    const tree = convert(raw);

    // Resolve destinations in small batches to keep UI responsive on large books
    const batchSize = 24;
    for (let i = 0; i < flatNodes.length; i += batchSize) {
      if (this.destroyed) break;
      const chunk = flatNodes.slice(i, i + batchSize);
      await Promise.all(
        chunk.map(async (node) => {
          if (!node.rawDest) return;
          const target = await this.resolveDestination(node.rawDest);
          if (target) {
            node.pageNumber = target.pageIndex + 1;
            node.ratio = target.ratio;
          }
        })
      );
    }

    this.outlineCache = tree;
    return tree;
  }

  private startRender(
    key: string,
    pageNumber: number,
    scale: number,
    dpr: number
  ): InFlightRender {
    let canceled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const cancel = () => {
      if (canceled) return;
      canceled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // Ignore cancellation races
        }
      }
      this.inFlight.delete(key);
    };

    const promise = (async () => {
      if (this.destroyed || canceled) {
        throw new DOMException('Render canceled', 'AbortError');
      }

      const page = await this.doc.getPage(pageNumber);
      if (this.destroyed || canceled) {
        throw new DOMException('Render canceled', 'AbortError');
      }

      const cssViewport = page.getViewport({ scale });
      let effectiveDpr = dpr;

      const rawW = cssViewport.width * effectiveDpr;
      const rawH = cssViewport.height * effectiveDpr;
      if (rawW > MAX_CANVAS_DIM || rawH > MAX_CANVAS_DIM) {
        effectiveDpr *= Math.min(MAX_CANVAS_DIM / rawW, MAX_CANVAS_DIM / rawH);
      }
      const pixels = cssViewport.width * effectiveDpr * (cssViewport.height * effectiveDpr);
      if (pixels > MAX_CANVAS_PIXELS) {
        effectiveDpr *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
      }

      const renderViewport = page.getViewport({ scale: scale * effectiveDpr });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(renderViewport.width));
      canvas.height = Math.max(1, Math.floor(renderViewport.height));

      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new Error('无法创建 Canvas 2D 上下文');
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      renderTask = page.render({
        canvasContext: ctx,
        viewport: renderViewport,
      });

      try {
        await renderTask.promise;
      } catch (err) {
        canvas.width = 0;
        canvas.height = 0;
        throw err;
      }

      if (this.destroyed || canceled) {
        canvas.width = 0;
        canvas.height = 0;
        throw new DOMException('Render canceled', 'AbortError');
      }

      const entry: CachedPageBitmap = {
        key,
        pageNumber,
        canvas,
        cssWidth: cssViewport.width,
        cssHeight: cssViewport.height,
        pixelWidth: canvas.width,
        pixelHeight: canvas.height,
      };
      this.cache.set(entry);
      return entry;
    })().finally(() => {
      if (this.inFlight.get(key)?.promise === promise) {
        this.inFlight.delete(key);
      }
    });

    return {
      key,
      pageNumber,
      promise,
      cancel,
      refCount: 0,
    };
  }

  /**
   * Incrementally search the entire PDF for `query`, yielding between batches so UI stays responsive.
   * Uses a compact per-page plain-text cache so repeat searches skip non-matching pages instantly.
   */
  async searchDocument(
    query: string,
    caseSensitive: boolean,
    signal: AbortSignal,
    onProgress: (payload: {
      matches: SearchMatch[];
      scannedPages: number;
      totalPages: number;
      truncated: boolean;
      done: boolean;
    }) => void,
    maxTotalMatches = 1000
  ): Promise<void> {
    const trimmed = query;
    if (!trimmed) {
      onProgress({
        matches: [],
        scannedPages: this.pageCount,
        totalPages: this.pageCount,
        truncated: false,
        done: true,
      });
      return;
    }

    const needle = caseSensitive ? trimmed : trimmed.toLowerCase();
    const matches: SearchMatch[] = [];
    let truncated = false;
    const batchSize = 8;

    for (let startPage = 1; startPage <= this.pageCount; startPage += batchSize) {
      if (signal.aborted || this.destroyed) return;

      const endPage = Math.min(this.pageCount, startPage + batchSize - 1);
      for (let pageNumber = startPage; pageNumber <= endPage; pageNumber++) {
        if (signal.aborted || this.destroyed) return;

        let summary = this.plainTextCache.get(pageNumber);
        let textContent: TextContentResult | null = null;

        if (!summary) {
          textContent = await this.getTextContent(pageNumber);
          if (signal.aborted || this.destroyed) return;
          const normalized = buildNormalizedPageText(filterTextItems(textContent.items));
          summary = { full: normalized.fullText, lower: normalized.fullText.toLowerCase() };
          this.plainTextCache.set(pageNumber, summary);
        }

        const haystack = caseSensitive ? summary.full : summary.lower;
        if (!haystack.includes(needle)) continue;

        if (!textContent) {
          textContent = await this.getTextContent(pageNumber);
          if (signal.aborted || this.destroyed) return;
        }

        const normalized = buildNormalizedPageText(filterTextItems(textContent.items));
        const remaining = maxTotalMatches - matches.length;
        const pageMatches = findMatchesInPageText(normalized, trimmed, caseSensitive, remaining);
        if (pageMatches.length === 0) continue;

        const page = await this.doc.getPage(pageNumber);
        if (signal.aborted || this.destroyed) return;
        const vp = page.getViewport({ scale: 1 });

        for (const m of pageMatches) {
          let ratio = 0;
          if (m.firstTransform && m.firstTransform.length >= 6 && vp.height > 0) {
            const [, vy] = vp.convertToViewportPoint(m.firstTransform[4], m.firstTransform[5]);
            if (Number.isFinite(vy)) {
              ratio = clamp(vy / vp.height, 0, 1);
            }
          }
          matches.push({
            globalIndex: matches.length,
            pageNumber,
            matchIndexInPage: m.matchIndexInPage,
            ratio,
          });
        }

        if (matches.length >= maxTotalMatches) {
          truncated = true;
          onProgress({
            matches: [...matches],
            scannedPages: pageNumber,
            totalPages: this.pageCount,
            truncated: true,
            done: true,
          });
          return;
        }
      }

      const isDone = endPage === this.pageCount;
      onProgress({
        matches: [...matches],
        scannedPages: endPage,
        totalPages: this.pageCount,
        truncated,
        done: isDone,
      });

      if (!isDone) {
        // Yield briefly to keep scrolling/typing responsive
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  }

  pruneInFlight(keepPages: Set<number>): void {
    for (const flight of Array.from(this.inFlight.values())) {
      if (!keepPages.has(flight.pageNumber)) {
        flight.cancel();
      }
    }
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    for (const flight of Array.from(this.inFlight.values())) {
      flight.cancel();
    }
    this.inFlight.clear();
    this.textCache.clear();
    this.textInFlight.clear();
    this.rawLinksCache.clear();
    this.rawLinksInFlight.clear();
    this.plainTextCache.clear();
    this.cache.clear();
    await this.doc.destroy();
  }
}
