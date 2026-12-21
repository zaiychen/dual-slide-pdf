import { useEffect, useRef, useState } from 'react';
import type { StepSize, ToolbarMode, ZoomMode } from '../types/reader';

interface ToolbarProps {
  fileName: string | null;
  leftPage: number;
  rightPage: number | null;
  pageCount: number;
  zoomMode: ZoomMode;
  effectiveScale: number;
  stepSize: StepSize;
  toolbarMode: ToolbarMode;
  isFullscreen: boolean;
  outlineOpen: boolean;
  hasOutline: boolean;
  searchOpen: boolean;
  onOpen: () => void;
  onToggleOutline: () => void;
  onToggleSearch: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onJumpToPage: (pageNumber: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomModeChange: (mode: ZoomMode) => void;
  onStepSizeChange: (step: StepSize) => void;
  onToggleToolbarMode: () => void;
  onToggleFullscreen: () => void;
}

export function Toolbar({
  fileName,
  leftPage,
  rightPage,
  pageCount,
  zoomMode,
  effectiveScale,
  stepSize,
  toolbarMode,
  isFullscreen,
  outlineOpen,
  hasOutline,
  searchOpen,
  onOpen,
  onToggleOutline,
  onToggleSearch,
  onPrevPage,
  onNextPage,
  onJumpToPage,
  onZoomIn,
  onZoomOut,
  onZoomModeChange,
  onStepSizeChange,
  onToggleToolbarMode,
  onToggleFullscreen,
}: ToolbarProps) {
  const [pageInput, setPageInput] = useState(String(leftPage));
  const [isEditingPage, setIsEditingPage] = useState(false);
  const [hoverVisible, setHoverVisible] = useState(false);
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isEditingPage) {
      setPageInput(String(leftPage));
    }
  }, [isEditingPage, leftPage]);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  // In fullscreen presentation mode, auto-hide toolbar so slides occupy 100% screen
  const effectiveMode: ToolbarMode = isFullscreen ? 'auto-hide' : toolbarMode;
  const isPinned = effectiveMode === 'pinned';

  useEffect(() => {
    if (effectiveMode === 'auto-hide') {
      setHoverVisible(false);
    }
  }, [effectiveMode]);

  const reveal = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    setHoverVisible(true);
  };

  const scheduleHide = () => {
    if (effectiveMode !== 'auto-hide') return;
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      setHoverVisible(false);
    }, 280);
  };

  const submitPage = () => {
    setIsEditingPage(false);
    const num = Number.parseInt(pageInput.trim(), 10);
    if (!Number.isNaN(num) && num >= 1 && num <= pageCount) {
      onJumpToPage(num);
    } else {
      setPageInput(String(leftPage));
    }
  };

  const isShown = isPinned || hoverVisible;
  const hasDoc = pageCount > 0;
  const zoomPercent = Math.round(effectiveScale * 100);

  return (
    <>
      {!isPinned && (
        <div
          className="toolbar-hover-zone"
          onMouseEnter={reveal}
          aria-hidden="true"
        />
      )}

      <header
        className={`toolbar ${isPinned ? 'is-pinned' : 'is-floating'} ${isShown ? 'is-visible' : 'is-hidden'} ${isFullscreen ? 'is-dark' : ''}`}
        onMouseEnter={reveal}
        onMouseLeave={scheduleHide}
      >
        <div className="toolbar-group toolbar-left">
          <button
            type="button"
            className="tb-btn tb-btn-primary"
            onClick={onOpen}
            title="打开 PDF (Cmd/Ctrl+O)"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
            <span>打开</span>
          </button>

          <button
            type="button"
            className={`tb-btn tb-icon ${outlineOpen ? 'is-active' : ''}`}
            onClick={onToggleOutline}
            disabled={!hasDoc}
            title={hasOutline ? '目录大纲 (Cmd/Ctrl+B)' : '目录大纲（若文档含目录则显示）'}
            aria-label="目录大纲"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <line x1="8" y1="6" x2="21" y2="6" />
              <line x1="8" y1="12" x2="21" y2="12" />
              <line x1="8" y1="18" x2="21" y2="18" />
              <circle cx="4" cy="6" r="1" fill="currentColor" />
              <circle cx="4" cy="12" r="1" fill="currentColor" />
              <circle cx="4" cy="18" r="1" fill="currentColor" />
            </svg>
          </button>

          {fileName && (
            <span className="tb-filename" title={fileName}>
              {fileName}
            </span>
          )}
        </div>

        <div className="toolbar-group toolbar-center">
          <button
            type="button"
            className="tb-btn tb-icon"
            onClick={onPrevPage}
            disabled={!hasDoc || leftPage <= 1}
            title={`向前翻 ${stepSize} 页 (← / PageUp)`}
            aria-label="上一页"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>

          <div className="tb-page-box" title="输入左栏页码并按回车跳转">
            <input
              type="text"
              inputMode="numeric"
              className="tb-page-input"
              value={pageInput}
              disabled={!hasDoc}
              onFocus={(e) => {
                setIsEditingPage(true);
                e.currentTarget.select();
              }}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={submitPage}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  submitPage();
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  setIsEditingPage(false);
                  setPageInput(String(leftPage));
                  e.currentTarget.blur();
                }
              }}
            />
            <span className="tb-page-sep">
              {hasDoc ? `| ${rightPage ?? '空白'} / ${pageCount}` : '/ 0'}
            </span>
          </div>

          <button
            type="button"
            className="tb-btn tb-icon"
            onClick={onNextPage}
            disabled={!hasDoc || leftPage >= pageCount}
            title={`向后翻 ${stepSize} 页 (→ / PageDown)`}
            aria-label="下一页"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>

          <div className="tb-divider" />

          <button
            type="button"
            className="tb-btn tb-step-btn"
            onClick={() => onStepSizeChange(stepSize === 1 ? 2 : 1)}
            disabled={!hasDoc}
            title="点击切换键盘/按钮翻页步长（1 页滑动 vs 2 页对翻）"
          >
            翻页步长 {stepSize}P
          </button>

          <button
            type="button"
            className={`tb-btn tb-icon ${searchOpen ? 'is-active' : ''}`}
            onClick={onToggleSearch}
            disabled={!hasDoc}
            title="页内搜索 (Cmd/Ctrl+F)"
            aria-label="页内搜索"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <circle cx="11" cy="11" r="7" />
              <line x1="16.5" y1="16.5" x2="21" y2="21" />
            </svg>
          </button>
        </div>

        <div className="toolbar-group toolbar-right">
          <div className="tb-segmented" role="group" aria-label="缩放模式">
            <button
              type="button"
              className={`tb-seg-btn ${zoomMode === 'fit-height' ? 'is-active' : ''}`}
              onClick={() => onZoomModeChange('fit-height')}
              disabled={!hasDoc}
              title="适应窗口高度 (Cmd/Ctrl+0)"
            >
              适高
            </button>
            <button
              type="button"
              className={`tb-seg-btn ${zoomMode === 'fit-width' ? 'is-active' : ''}`}
              onClick={() => onZoomModeChange('fit-width')}
              disabled={!hasDoc}
              title="按页适应栏宽"
            >
              适宽
            </button>
          </div>

          <button
            type="button"
            className="tb-btn tb-icon"
            onClick={onZoomOut}
            disabled={!hasDoc}
            title="缩小 (Cmd/Ctrl+-)"
            aria-label="缩小"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
          <span className="tb-zoom-label" title="当前缩放比例">
            {hasDoc ? `${zoomPercent}%` : '--'}
          </span>
          <button
            type="button"
            className="tb-btn tb-icon"
            onClick={onZoomIn}
            disabled={!hasDoc}
            title="放大 (Cmd/Ctrl++)"
            aria-label="放大"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>

          <div className="tb-divider" />

          <button
            type="button"
            className={`tb-btn tb-icon ${isFullscreen ? 'is-active' : ''}`}
            onClick={onToggleFullscreen}
            disabled={!hasDoc}
            title={isFullscreen ? '退出全屏演示 (F / Esc)' : '全屏演示 Slides (F)'}
            aria-label={isFullscreen ? '退出全屏' : '全屏演示'}
          >
            {isFullscreen ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            )}
          </button>

          {!isFullscreen && (
            <button
              type="button"
              className={`tb-btn tb-icon ${toolbarMode === 'auto-hide' ? 'is-active' : ''}`}
              onClick={onToggleToolbarMode}
              title={toolbarMode === 'pinned' ? '切换为自动隐藏（鼠标移到顶部时显示）' : '固定显示顶部工具栏'}
              aria-label={toolbarMode === 'pinned' ? '自动隐藏工具栏' : '固定工具栏'}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill={toolbarMode === 'pinned' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
                <path d="M12 17v5" />
                <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76z" />
              </svg>
            </button>
          )}
        </div>
      </header>
    </>
  );
}
