/// <reference types="vite/client" />

import type { OpenedPdfPayload, RecentFile, SavedReadingPosition } from './types/reader';

type MenuCommand =
  | 'menu:open-pdf'
  | 'menu:zoom-in'
  | 'menu:zoom-out'
  | 'menu:zoom-fit-height'
  | 'menu:toggle-outline'
  | 'menu:find';

declare global {
  interface Window {
    electronAPI?: {
      openPdfDialog: () => Promise<OpenedPdfPayload | null>;
      readPdfFile: (filePath: string, allowAnyLocal?: boolean) => Promise<OpenedPdfPayload>;
      getRecentFiles: () => Promise<RecentFile[]>;
      removeRecentFile: (filePath: string) => Promise<RecentFile[]>;
      getPathForFile: (file: File) => string;
      getReadingPosition: (docKey: string) => Promise<SavedReadingPosition | null>;
      saveReadingPosition: (docKey: string, position: SavedReadingPosition) => Promise<void>;
      toggleFullscreen: () => Promise<boolean>;
      exitFullscreen: () => Promise<void>;
      isFullscreen: () => Promise<boolean>;
      onFullscreenChange: (callback: (isFullscreen: boolean) => void) => () => void;
      openExternalUrl: (url: string) => Promise<boolean>;
      onMenuCommand: (channel: MenuCommand, callback: () => void) => () => void;
    };
  }
}

export {};
