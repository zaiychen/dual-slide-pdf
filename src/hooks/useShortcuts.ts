import { useEffect } from 'react';

interface ShortcutHandlers {
  hasDocument: boolean;
  isFullscreen: boolean;
  onOpen: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onJumpStart: () => void;
  onJumpEnd: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onToggleFullscreen: () => void;
  onExitFullscreen: () => void;
  onToggleOutline: () => void;
  onOpenSearch: () => void;
  onSearchNext: () => void;
  onSearchPrev: () => void;
}

export function useShortcuts(handlers: ShortcutHandlers): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;

      const mod = event.metaKey || event.ctrlKey;

      if (mod && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        handlers.onOpen();
        return;
      }

      if (event.key === 'Escape' && !isEditing && handlers.isFullscreen) {
        event.preventDefault();
        handlers.onExitFullscreen();
        return;
      }

      if (!handlers.hasDocument || isEditing) return;

      if (mod && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        handlers.onOpenSearch();
        return;
      }

      if (mod && event.key.toLowerCase() === 'g') {
        event.preventDefault();
        if (event.shiftKey) handlers.onSearchPrev();
        else handlers.onSearchNext();
        return;
      }

      if (mod && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        handlers.onToggleOutline();
        return;
      }

      if (mod && (event.key === '=' || event.key === '+')) {
        event.preventDefault();
        handlers.onZoomIn();
        return;
      }
      if (mod && event.key === '-') {
        event.preventDefault();
        handlers.onZoomOut();
        return;
      }
      if (mod && event.key === '0') {
        event.preventDefault();
        handlers.onZoomReset();
        return;
      }

      if (mod || event.altKey) return;

      switch (event.key) {
        case 'f':
        case 'F':
          event.preventDefault();
          handlers.onToggleFullscreen();
          break;
        case 'ArrowRight':
        case 'PageDown':
          event.preventDefault();
          handlers.onNextPage();
          break;
        case 'ArrowLeft':
        case 'PageUp':
          event.preventDefault();
          handlers.onPrevPage();
          break;
        case 'Home':
          event.preventDefault();
          handlers.onJumpStart();
          break;
        case 'End':
          event.preventDefault();
          handlers.onJumpEnd();
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlers]);
}
