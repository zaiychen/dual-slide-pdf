import { useEffect, useRef } from 'react';

interface SearchBarProps {
  open: boolean;
  query: string;
  caseSensitive: boolean;
  isSearching: boolean;
  scannedPages: number;
  totalPages: number;
  matchCount: number;
  truncated: boolean;
  activeIndex: number;
  isFullscreen: boolean;
  focusToken: number;
  onQueryChange: (value: string) => void;
  onToggleCaseSensitive: () => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

export function SearchBar({
  open,
  query,
  caseSensitive,
  isSearching,
  scannedPages,
  totalPages,
  matchCount,
  truncated,
  activeIndex,
  isFullscreen,
  focusToken,
  onQueryChange,
  onToggleCaseSensitive,
  onNext,
  onPrev,
  onClose,
}: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [open, focusToken]);

  if (!open) return null;

  let statusText = '';
  if (query.length > 0) {
    if (isSearching && matchCount === 0) {
      statusText = `搜索中 ${scannedPages}/${totalPages}`;
    } else if (matchCount === 0) {
      statusText = '无结果';
    } else {
      const displayIdx = activeIndex >= 0 ? activeIndex + 1 : 0;
      statusText = `${displayIdx} / ${matchCount}${truncated ? '+' : ''}`;
    }
  }

  return (
    <div
      className={`search-bar ${isFullscreen ? 'is-dark is-floating-fs' : ''}`}
      role="search"
      aria-label="页内搜索"
    >
      <div className="search-input-wrap">
        <svg
          className="search-icon"
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <line x1="16.5" y1="16.5" x2="21" y2="21" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          className="search-input"
          placeholder="搜索文档文字…"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onNext();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
      </div>

      {statusText && <span className="search-count">{statusText}</span>}

      <button
        type="button"
        className={`search-btn search-case-btn ${caseSensitive ? 'is-active' : ''}`}
        onClick={onToggleCaseSensitive}
        title="区分大小写"
        aria-pressed={caseSensitive}
      >
        Aa
      </button>

      <div className="search-sep" />

      <button
        type="button"
        className="search-btn"
        onClick={onPrev}
        disabled={matchCount === 0}
        title="上一个匹配 (Shift+Enter)"
        aria-label="上一个匹配"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
          <polyline points="18 15 12 9 6 15" />
        </svg>
      </button>
      <button
        type="button"
        className="search-btn"
        onClick={onNext}
        disabled={matchCount === 0}
        title="下一个匹配 (Enter)"
        aria-label="下一个匹配"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      <button
        type="button"
        className="search-btn"
        onClick={onClose}
        title="关闭搜索 (Esc)"
        aria-label="关闭搜索"
      >
        ×
      </button>
    </div>
  );
}
