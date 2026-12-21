import { useCallback, useEffect, useRef, useState } from 'react';
import { DualReader, type DualReaderController } from './components/DualReader';
import { EmptyState } from './components/EmptyState';
import { OutlineSidebar } from './components/OutlineSidebar';
import { SearchBar } from './components/SearchBar';
import { Toolbar } from './components/Toolbar';
import { PdfDocumentEngine } from './core/pdfEngine';
import { loadReadingPosition, persistReadingPosition } from './core/readingState';
import { clamp, MAX_SCALE, MIN_SCALE, type NormalizedPosition } from './core/syncMath';
import { useShortcuts } from './hooks/useShortcuts';
import type {
  OutlineNode,
  RecentFile,
  SavedReadingPosition,
  SearchMatch,
  StepSize,
  ToolbarMode,
  ZoomMode,
} from './types/reader';

const SETTINGS_STORAGE_KEY = 'dualslide-pdf-settings-v1';

interface PersistedPrefs {
  zoomMode: ZoomMode;
  toolbarMode: ToolbarMode;
  stepSize: StepSize;
}

function loadPrefs(): PersistedPrefs {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { zoomMode: 'fit-height', toolbarMode: 'pinned', stepSize: 1 };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedPrefs>;
    return {
      zoomMode: parsed.zoomMode === 'fit-width' ? 'fit-width' : 'fit-height',
      toolbarMode: parsed.toolbarMode === 'auto-hide' ? 'auto-hide' : 'pinned',
      stepSize: parsed.stepSize === 2 ? 2 : 1,
    };
  } catch {
    return { zoomMode: 'fit-height', toolbarMode: 'pinned', stepSize: 1 };
  }
}

export function App() {
  const initialPrefs = useRef<PersistedPrefs>(loadPrefs()).current;

  const [engine, setEngine] = useState<PdfDocumentEngine | null>(null);
  const [initialPosition, setInitialPosition] = useState<NormalizedPosition | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [zoomMode, setZoomMode] = useState<ZoomMode>(initialPrefs.zoomMode);
  const [customScale, setCustomScale] = useState(1.25);
  const [toolbarMode, setToolbarMode] = useState<ToolbarMode>(initialPrefs.toolbarMode);
  const [stepSize, setStepSize] = useState<StepSize>(initialPrefs.stepSize);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [outlineLoading, setOutlineLoading] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [restoredPage, setRestoredPage] = useState<number | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [searchActiveIndex, setSearchActiveIndex] = useState(-1);
  const [searchMeta, setSearchMeta] = useState({
    isSearching: false,
    scannedPages: 0,
    totalPages: 0,
    truncated: false,
  });

  const [status, setStatus] = useState<{
    leftPage: number;
    rightPage: number | null;
    effectiveScale: number;
  }>({ leftPage: 1, rightPage: null, effectiveScale: 1 });

  const controllerRef = useRef<DualReaderController | null>(null);
  const engineRef = useRef<PdfDocumentEngine | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragCounterRef = useRef(0);

  const latestAnchorRef = useRef<NormalizedPosition>({ index: 0, ratio: 0, inGap: false });
  const prefsRef = useRef({ zoomMode, customScale, stepSize });
  prefsRef.current = { zoomMode, customScale, stepSize };
  const saveTimerRef = useRef<number | null>(null);
  const restoreToastTimerRef = useRef<number | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchAutoJumpedRef = useRef(false);
  const currentLeftPageRef = useRef(1);
  currentLeftPageRef.current = status.leftPage;
  const preFullscreenZoomRef = useRef<{ zoomMode: ZoomMode; customScale: number } | null>(null);

  // Persist UI preferences
  useEffect(() => {
    try {
      const toSave: PersistedPrefs = {
        zoomMode: zoomMode === 'custom' ? 'fit-height' : zoomMode,
        toolbarMode,
        stepSize,
      };
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(toSave));
    } catch {
      // Ignore storage quota issues
    }
  }, [zoomMode, toolbarMode, stepSize]);

  // Flush current document reading position immediately
  const flushReadingPosition = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const activeEngine = engineRef.current;
    if (!activeEngine) return;
    const anchor = controllerRef.current?.getAnchor() ?? latestAnchorRef.current;
    const payload: SavedReadingPosition = {
      index: anchor.index,
      ratio: anchor.ratio,
      inGap: anchor.inGap,
      zoomMode: prefsRef.current.zoomMode,
      customScale: prefsRef.current.customScale,
      stepSize: prefsRef.current.stepSize,
      updatedAt: Date.now(),
    };
    void persistReadingPosition(activeEngine.docKey, payload);
  }, []);

  const scheduleSaveReadingPosition = useCallback(() => {
    if (!engineRef.current) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      flushReadingPosition();
    }, 400);
  }, [flushReadingPosition]);

  // Persist when zoom or step changes too
  useEffect(() => {
    if (!engine) return;
    scheduleSaveReadingPosition();
  }, [customScale, engine, scheduleSaveReadingPosition, stepSize, zoomMode]);

  // Flush on window close / hide
  useEffect(() => {
    const onBeforeUnload = () => flushReadingPosition();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushReadingPosition();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushReadingPosition]);

  // Fetch recent files & fullscreen state on mount
  useEffect(() => {
    if (window.electronAPI) {
      window.electronAPI
        .getRecentFiles()
        .then((list) => setRecentFiles(list))
        .catch(() => undefined);
      window.electronAPI
        .isFullscreen()
        .then((fs) => setIsFullscreen(Boolean(fs)))
        .catch(() => undefined);
      return window.electronAPI.onFullscreenChange((fs) => {
        setIsFullscreen(fs);
        if (fs) {
          setOutlineOpen(false);
          preFullscreenZoomRef.current = {
            zoomMode: prefsRef.current.zoomMode,
            customScale: prefsRef.current.customScale,
          };
          setZoomMode('fit-height');
        } else if (preFullscreenZoomRef.current) {
          setZoomMode(preFullscreenZoomRef.current.zoomMode);
          setCustomScale(preFullscreenZoomRef.current.customScale);
          preFullscreenZoomRef.current = null;
        }
      });
    }

    const onDomFullscreen = () => {
      const fs = Boolean(document.fullscreenElement);
      setIsFullscreen(fs);
      if (fs) {
        setOutlineOpen(false);
        preFullscreenZoomRef.current = {
          zoomMode: prefsRef.current.zoomMode,
          customScale: prefsRef.current.customScale,
        };
        setZoomMode('fit-height');
      } else if (preFullscreenZoomRef.current) {
        setZoomMode(preFullscreenZoomRef.current.zoomMode);
        setCustomScale(preFullscreenZoomRef.current.customScale);
        preFullscreenZoomRef.current = null;
      }
    };
    document.addEventListener('fullscreenchange', onDomFullscreen);
    return () => document.removeEventListener('fullscreenchange', onDomFullscreen);
  }, []);

  // Debounce search query changes
  useEffect(() => {
    if (!searchOpen) return;
    if (searchQuery.length === 0) {
      setDebouncedQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [searchOpen, searchQuery]);

  // Execute incremental PDF-wide search when active query or document changes
  useEffect(() => {
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;

    if (!engine || !searchOpen || debouncedQuery.length === 0) {
      setSearchMatches([]);
      setSearchActiveIndex(-1);
      setSearchMeta({
        isSearching: false,
        scannedPages: 0,
        totalPages: engine?.pageCount ?? 0,
        truncated: false,
      });
      return;
    }

    const abortController = new AbortController();
    searchAbortRef.current = abortController;
    searchAutoJumpedRef.current = false;
    setSearchMatches([]);
    setSearchActiveIndex(-1);
    setSearchMeta({
      isSearching: true,
      scannedPages: 0,
      totalPages: engine.pageCount,
      truncated: false,
    });

    const startPage = currentLeftPageRef.current;

    void engine.searchDocument(
      debouncedQuery,
      searchCaseSensitive,
      abortController.signal,
      ({ matches, scannedPages, totalPages, truncated, done }) => {
        if (abortController.signal.aborted) return;

        setSearchMatches(matches);
        setSearchMeta({
          isSearching: !done,
          scannedPages,
          totalPages,
          truncated,
        });

        if (!searchAutoJumpedRef.current && matches.length > 0) {
          const fromCurrentIdx = matches.findIndex((m) => m.pageNumber >= startPage);
          if (fromCurrentIdx !== -1) {
            searchAutoJumpedRef.current = true;
            const target = matches[fromCurrentIdx];
            setSearchActiveIndex(fromCurrentIdx);
            controllerRef.current?.jumpToPosition(target.pageNumber - 1, target.ratio, 0.28);
          } else if (done) {
            searchAutoJumpedRef.current = true;
            const target = matches[0];
            setSearchActiveIndex(0);
            controllerRef.current?.jumpToPosition(target.pageNumber - 1, target.ratio, 0.28);
          }
        }
      }
    );

    return () => {
      abortController.abort();
    };
  }, [debouncedQuery, engine, searchCaseSensitive, searchOpen]);

  const jumpToSearchMatch = useCallback(
    (index: number) => {
      const target = searchMatches[index];
      if (!target) return;
      searchAutoJumpedRef.current = true;
      setSearchActiveIndex(index);
      controllerRef.current?.jumpToPosition(target.pageNumber - 1, target.ratio, 0.28);
    },
    [searchMatches]
  );

  const handleOpenSearch = useCallback(() => {
    if (!engineRef.current) return;
    setSearchOpen(true);
    setSearchFocusToken((t) => t + 1);
  }, []);

  const handleToggleSearch = useCallback(() => {
    if (!engineRef.current) return;
    setSearchOpen((prev) => {
      const next = !prev;
      if (next) {
        setSearchFocusToken((t) => t + 1);
      }
      return next;
    });
  }, []);

  const handleCloseSearch = useCallback(() => {
    searchAbortRef.current?.abort();
    setSearchOpen(false);
  }, []);

  const handleSearchNext = useCallback(() => {
    if (searchMatches.length === 0) return;
    const nextIdx =
      searchActiveIndex < 0 ? 0 : (searchActiveIndex + 1) % searchMatches.length;
    jumpToSearchMatch(nextIdx);
  }, [jumpToSearchMatch, searchActiveIndex, searchMatches.length]);

  const handleSearchPrev = useCallback(() => {
    if (searchMatches.length === 0) return;
    const prevIdx =
      searchActiveIndex < 0
        ? searchMatches.length - 1
        : (searchActiveIndex - 1 + searchMatches.length) % searchMatches.length;
    jumpToSearchMatch(prevIdx);
  }, [jumpToSearchMatch, searchActiveIndex, searchMatches.length]);

  // Dispose document engine on unmount
  useEffect(() => {
    return () => {
      flushReadingPosition();
      if (restoreToastTimerRef.current !== null) {
        window.clearTimeout(restoreToastTimerRef.current);
      }
      if (engineRef.current) {
        void engineRef.current.destroy();
        engineRef.current = null;
      }
    };
  }, [flushReadingPosition]);

  const loadBytes = useCallback(
    async (bytes: Uint8Array, name: string) => {
      setIsLoading(true);
      setError(null);
      flushReadingPosition();

      try {
        const nextEngine = await PdfDocumentEngine.load(bytes, name);
        const saved = await loadReadingPosition(nextEngine.docKey);

        const nextPos: NormalizedPosition | null =
          saved && saved.index < nextEngine.pageCount
            ? { index: saved.index, ratio: saved.ratio, inGap: saved.inGap }
            : null;

        if (saved) {
          setZoomMode(saved.zoomMode);
          setCustomScale(saved.customScale);
          setStepSize(saved.stepSize);
        } else {
          setZoomMode(initialPrefs.zoomMode);
          setStepSize(initialPrefs.stepSize);
        }

        const prevEngine = engineRef.current;
        engineRef.current = nextEngine;
        latestAnchorRef.current = nextPos ?? { index: 0, ratio: 0, inGap: false };

        setInitialPosition(nextPos);
        setEngine(nextEngine);
        setFileName(name);
        setOutline([]);
        setOutlineLoading(true);
        searchAbortRef.current?.abort();
        setSearchOpen(false);
        setSearchMatches([]);
        setSearchActiveIndex(-1);

        const startLeft = (nextPos?.index ?? 0) + 1;
        setStatus({
          leftPage: startLeft,
          rightPage: startLeft + 1 <= nextEngine.pageCount ? startLeft + 1 : null,
          effectiveScale: 1,
        });
        document.title = `${name} — DualSlide PDF`;

        if (restoreToastTimerRef.current !== null) {
          window.clearTimeout(restoreToastTimerRef.current);
        }
        if (nextPos && (nextPos.index > 0 || nextPos.ratio > 0.05)) {
          setRestoredPage(nextPos.index + 1);
          restoreToastTimerRef.current = window.setTimeout(() => {
            setRestoredPage(null);
          }, 4500);
        } else {
          setRestoredPage(null);
        }

        if (prevEngine) {
          void prevEngine.destroy();
        }

        // Load document outline asynchronously without blocking first paint
        nextEngine
          .getOutline()
          .then((tree) => {
            if (engineRef.current === nextEngine) {
              setOutline(tree);
            }
          })
          .catch(() => {
            if (engineRef.current === nextEngine) {
              setOutline([]);
            }
          })
          .finally(() => {
            if (engineRef.current === nextEngine) {
              setOutlineLoading(false);
            }
          });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'PDF 文件解析失败';
        setError(`打开失败：${message}`);
      } finally {
        setIsLoading(false);
      }
    },
    [flushReadingPosition, initialPrefs.stepSize, initialPrefs.zoomMode]
  );

  const handleOpenDialog = useCallback(async () => {
    setError(null);
    if (window.electronAPI) {
      try {
        const result = await window.electronAPI.openPdfDialog();
        if (!result) return;
        setRecentFiles(result.recentFiles);
        await loadBytes(result.bytes, result.name);
      } catch (err) {
        const message = err instanceof Error ? err.message : '读取文件失败';
        setError(message);
      }
      return;
    }
    fileInputRef.current?.click();
  }, [loadBytes]);

  const handleOpenRecent = useCallback(
    async (filePath: string) => {
      if (!window.electronAPI) return;
      setIsLoading(true);
      setError(null);
      try {
        const result = await window.electronAPI.readPdfFile(filePath, false);
        setRecentFiles(result.recentFiles);
        await loadBytes(result.bytes, result.name);
      } catch (err) {
        const message = err instanceof Error ? err.message : '无法打开该文件';
        setError(message);
        const refreshed = await window.electronAPI.getRecentFiles().catch(() => []);
        setRecentFiles(refreshed);
        setIsLoading(false);
      }
    },
    [loadBytes]
  );

  const handleRemoveRecent = useCallback(async (filePath: string) => {
    if (!window.electronAPI) return;
    const next = await window.electronAPI.removeRecentFile(filePath).catch(() => null);
    if (next) setRecentFiles(next);
  }, []);

  const handleBrowserFileChange = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      const buf = new Uint8Array(await file.arrayBuffer());
      await loadBytes(buf, file.name);
    },
    [loadBytes]
  );

  // Drag-and-drop support across the entire window
  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      dragCounterRef.current += 1;
      setIsDragging(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
    };

    const onDragLeave = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
      if (dragCounterRef.current === 0) {
        setIsDragging(false);
      }
    };

    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      dragCounterRef.current = 0;
      setIsDragging(false);

      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
        setError('请拖入 .pdf 格式的文件');
        return;
      }

      if (window.electronAPI) {
        const localPath = window.electronAPI.getPathForFile(file);
        if (localPath) {
          try {
            const result = await window.electronAPI.readPdfFile(localPath, true);
            setRecentFiles(result.recentFiles);
            await loadBytes(result.bytes, result.name);
            return;
          } catch {
            // Fall through to reading directly from the File object
          }
        }
      }

      const buf = new Uint8Array(await file.arrayBuffer());
      await loadBytes(buf, file.name);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [loadBytes]);

  const handleZoomByFactor = useCallback(
    (factor: number) => {
      const base = controllerRef.current?.getCurrentScale() ?? status.effectiveScale ?? 1;
      const next = clamp(Math.round(base * factor * 100) / 100, MIN_SCALE, MAX_SCALE);
      setCustomScale(next);
      setZoomMode('custom');
    },
    [status.effectiveScale]
  );

  const handleZoomIn = useCallback(() => handleZoomByFactor(1.15), [handleZoomByFactor]);
  const handleZoomOut = useCallback(() => handleZoomByFactor(1 / 1.15), [handleZoomByFactor]);
  const handleZoomReset = useCallback(() => setZoomMode('fit-height'), []);

  const handleToggleFullscreen = useCallback(() => {
    if (window.electronAPI) {
      void window.electronAPI.toggleFullscreen();
      return;
    }
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.();
    } else {
      void document.exitFullscreen?.();
    }
  }, []);

  const handleExitFullscreen = useCallback(() => {
    if (window.electronAPI) {
      void window.electronAPI.exitFullscreen();
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen?.();
    }
  }, []);

  const handleToggleOutline = useCallback(() => {
    setOutlineOpen((prev) => !prev);
  }, []);

  const handlePrevPage = useCallback(() => {
    controllerRef.current?.stepPages(-stepSize);
  }, [stepSize]);

  const handleNextPage = useCallback(() => {
    controllerRef.current?.stepPages(stepSize);
  }, [stepSize]);

  const handleJumpToPage = useCallback((pageNumber: number) => {
    controllerRef.current?.jumpToPage(pageNumber);
  }, []);

  const handleJumpStart = useCallback(() => {
    controllerRef.current?.jumpStart();
  }, []);

  const handleJumpEnd = useCallback(() => {
    controllerRef.current?.jumpEnd();
  }, []);

  const handleInternalLink = useCallback(async (dest: string | unknown[]) => {
    const activeEngine = engineRef.current;
    if (!activeEngine) return;
    const target = await activeEngine.resolveDestination(dest);
    if (target) {
      controllerRef.current?.jumpToPosition(target.pageIndex, target.ratio);
    }
  }, []);

  const handleExternalLink = useCallback((url: string) => {
    if (window.electronAPI) {
      void window.electronAPI.openExternalUrl(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }, []);

  const handleOutlineSelect = useCallback(async (node: OutlineNode) => {
    if (node.pageNumber !== null) {
      controllerRef.current?.jumpToPosition(node.pageNumber - 1, node.ratio);
      return;
    }
    if (node.rawDest && engineRef.current) {
      const target = await engineRef.current.resolveDestination(node.rawDest);
      if (target) {
        controllerRef.current?.jumpToPosition(target.pageIndex, target.ratio);
      }
    }
  }, []);

  const handleStatusChange = useCallback(
    (leftPage: number, rightPage: number | null, effectiveScale: number) => {
      setStatus((prev) => {
        if (
          prev.leftPage === leftPage &&
          prev.rightPage === rightPage &&
          Math.abs(prev.effectiveScale - effectiveScale) < 0.005
        ) {
          return prev;
        }
        return { leftPage, rightPage, effectiveScale };
      });
    },
    []
  );

  const handleAnchorChange = useCallback(
    (pos: NormalizedPosition) => {
      latestAnchorRef.current = pos;
      scheduleSaveReadingPosition();
    },
    [scheduleSaveReadingPosition]
  );

  const handleControllerReady = useCallback((controller: DualReaderController | null) => {
    controllerRef.current = controller;
  }, []);

  // Wire native Electron menu commands
  useEffect(() => {
    const api = window.electronAPI;
    if (!api) return;
    const unsubs = [
      api.onMenuCommand('menu:open-pdf', () => void handleOpenDialog()),
      api.onMenuCommand('menu:zoom-in', () => handleZoomIn()),
      api.onMenuCommand('menu:zoom-out', () => handleZoomOut()),
      api.onMenuCommand('menu:zoom-fit-height', () => handleZoomReset()),
      api.onMenuCommand('menu:toggle-outline', () => handleToggleOutline()),
      api.onMenuCommand('menu:find', () => handleOpenSearch()),
    ];
    return () => unsubs.forEach((fn) => fn());
  }, [handleOpenDialog, handleOpenSearch, handleToggleOutline, handleZoomIn, handleZoomOut, handleZoomReset]);

  useShortcuts({
    hasDocument: engine !== null,
    isFullscreen,
    onOpen: () => void handleOpenDialog(),
    onPrevPage: handlePrevPage,
    onNextPage: handleNextPage,
    onJumpStart: handleJumpStart,
    onJumpEnd: handleJumpEnd,
    onZoomIn: handleZoomIn,
    onZoomOut: handleZoomOut,
    onZoomReset: handleZoomReset,
    onToggleFullscreen: handleToggleFullscreen,
    onExitFullscreen: handleExitFullscreen,
    onToggleOutline: handleToggleOutline,
    onOpenSearch: handleOpenSearch,
    onSearchNext: handleSearchNext,
    onSearchPrev: handleSearchPrev,
  });

  // In fullscreen slides mode, always treat toolbar as auto-hidden so slides fill 100% height
  const effectiveToolbarPinned = !isFullscreen && toolbarMode === 'pinned';
  const activeSearchQuery = searchOpen ? debouncedQuery : '';
  const activeMatch =
    searchOpen && searchActiveIndex >= 0 ? searchMatches[searchActiveIndex] ?? null : null;

  return (
    <div className={`app-shell ${isFullscreen ? 'is-presentation' : ''}`}>
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={handleBrowserFileChange}
      />

      <Toolbar
        fileName={fileName}
        leftPage={status.leftPage}
        rightPage={status.rightPage}
        pageCount={engine?.pageCount ?? 0}
        zoomMode={zoomMode}
        effectiveScale={status.effectiveScale}
        stepSize={stepSize}
        toolbarMode={toolbarMode}
        isFullscreen={isFullscreen}
        outlineOpen={outlineOpen}
        hasOutline={outline.length > 0}
        searchOpen={searchOpen}
        onOpen={() => void handleOpenDialog()}
        onToggleOutline={handleToggleOutline}
        onToggleSearch={handleToggleSearch}
        onPrevPage={handlePrevPage}
        onNextPage={handleNextPage}
        onJumpToPage={handleJumpToPage}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        onZoomModeChange={setZoomMode}
        onStepSizeChange={setStepSize}
        onToggleToolbarMode={() =>
          setToolbarMode((prev) => (prev === 'pinned' ? 'auto-hide' : 'pinned'))
        }
        onToggleFullscreen={handleToggleFullscreen}
      />

      {engine ? (
        <div className="workspace-row">
          <OutlineSidebar
            open={outlineOpen}
            isLoading={outlineLoading}
            outline={outline}
            currentPage={status.leftPage}
            toolbarPinned={effectiveToolbarPinned}
            onSelect={(node) => void handleOutlineSelect(node)}
            onClose={() => setOutlineOpen(false)}
          />
          <div className="workspace-main">
            <SearchBar
              open={searchOpen}
              query={searchQuery}
              caseSensitive={searchCaseSensitive}
              isSearching={searchMeta.isSearching}
              scannedPages={searchMeta.scannedPages}
              totalPages={searchMeta.totalPages}
              matchCount={searchMatches.length}
              truncated={searchMeta.truncated}
              activeIndex={searchActiveIndex}
              isFullscreen={isFullscreen}
              focusToken={searchFocusToken}
              onQueryChange={setSearchQuery}
              onToggleCaseSensitive={() => setSearchCaseSensitive((prev) => !prev)}
              onNext={handleSearchNext}
              onPrev={handleSearchPrev}
              onClose={handleCloseSearch}
            />
            <DualReader
              engine={engine}
              initialPosition={initialPosition}
              zoomMode={zoomMode}
              customScale={customScale}
              stepSize={stepSize}
              toolbarPinned={effectiveToolbarPinned}
              isFullscreen={isFullscreen}
              searchQuery={activeSearchQuery}
              searchCaseSensitive={searchCaseSensitive}
              activeSearchPage={activeMatch?.pageNumber ?? null}
              activeSearchMatchInPage={activeMatch?.matchIndexInPage ?? null}
              onStatusChange={handleStatusChange}
              onAnchorChange={handleAnchorChange}
              onInternalLink={(dest) => void handleInternalLink(dest)}
              onExternalLink={handleExternalLink}
              onControllerReady={handleControllerReady}
            />
          </div>
        </div>
      ) : (
        <EmptyState
          recentFiles={recentFiles}
          isDragging={isDragging}
          isLoading={isLoading}
          error={error}
          toolbarPinned={effectiveToolbarPinned}
          onOpenDialog={() => void handleOpenDialog()}
          onOpenRecent={(path) => void handleOpenRecent(path)}
          onRemoveRecent={(path) => void handleRemoveRecent(path)}
        />
      )}

      {engine && isDragging && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay-box">松开以打开新的 PDF 文件</div>
        </div>
      )}

      {engine && restoredPage !== null && !isFullscreen && (
        <div className="toast-restore" role="status">
          <span>已恢复至上次阅读位置（第 {restoredPage} 页）</span>
          <button
            type="button"
            className="toast-action"
            onClick={() => {
              controllerRef.current?.jumpToPosition(0, 0);
              setRestoredPage(null);
            }}
          >
            回到开头
          </button>
          <button
            type="button"
            className="toast-dismiss"
            onClick={() => setRestoredPage(null)}
            aria-label="关闭提示"
          >
            ×
          </button>
        </div>
      )}

      {engine && error && (
        <div className="toast-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="关闭提示">
            ×
          </button>
        </div>
      )}
    </div>
  );
}
