export type ZoomMode = 'fit-height' | 'fit-width' | 'custom';
export type ToolbarMode = 'pinned' | 'auto-hide';
export type StepSize = 1 | 2;

export interface PageMeta {
  /** 1-based page number */
  pageNumber: number;
  /** Natural PDF width at scale 1.0 (72 DPI CSS points) */
  width: number;
  /** Natural PDF height at scale 1.0 (72 DPI CSS points) */
  height: number;
}

export interface PageSlotLayout {
  pageNumber: number;
  /** 0-based index */
  index: number;
  /** Paper rectangle top offset inside the column strip */
  top: number;
  width: number;
  height: number;
  scale: number;
  /** Outer scroll frame top offset (equals `top` in normal mode; full-viewport frame in fullscreen) */
  frameTop: number;
  /** Outer scroll frame height (equals `height` in normal mode; >= viewportHeight in fullscreen) */
  frameHeight: number;
}

export interface RecentFile {
  path: string;
  name: string;
  lastOpenedAt: number;
}

export interface OpenedPdfPayload {
  path: string;
  name: string;
  bytes: Uint8Array;
  recentFiles: RecentFile[];
}

export interface SavedReadingPosition {
  index: number;
  ratio: number;
  inGap: boolean;
  zoomMode: ZoomMode;
  customScale: number;
  stepSize: StepSize;
  updatedAt: number;
}

export interface PdfDestinationTarget {
  /** 0-based page index */
  pageIndex: number;
  /** 0..1 normalized vertical position within the page */
  ratio: number;
}

export interface OutlineNode {
  id: string;
  title: string;
  /** Resolved 1-based page number, or null if not yet resolved / broken */
  pageNumber: number | null;
  /** 0..1 normalized vertical target inside that page */
  ratio: number;
  /** Raw PDF destination kept as fallback if lazy resolution is needed */
  rawDest: string | unknown[] | null;
  items: OutlineNode[];
}

export interface PageLinkItem {
  id: string;
  /** Bounding box in CSS px relative to page slot */
  left: number;
  top: number;
  width: number;
  height: number;
  /** External URL (strictly http/https/mailto) */
  url?: string;
  /** Internal PDF destination (string name or explicit array) */
  dest?: string | unknown[];
  /** Human-readable tooltip */
  title: string;
}

export interface SearchMatch {
  /** Global 0-based index in the document search results */
  globalIndex: number;
  /** 1-based page number */
  pageNumber: number;
  /** 0-based match index within that page */
  matchIndexInPage: number;
  /** Normalized 0..1 vertical position on that page */
  ratio: number;
}

export interface ReaderSettings {
  zoomMode: ZoomMode;
  customScale: number;
  toolbarMode: ToolbarMode;
  stepSize: StepSize;
}
