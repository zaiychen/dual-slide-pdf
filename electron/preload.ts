import { contextBridge, ipcRenderer, webUtils } from 'electron';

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
  zoomMode: 'fit-height' | 'fit-width' | 'custom';
  customScale: number;
  stepSize: 1 | 2;
  updatedAt: number;
}

export type MenuCommand =
  | 'menu:open-pdf'
  | 'menu:zoom-in'
  | 'menu:zoom-out'
  | 'menu:zoom-fit-height'
  | 'menu:toggle-outline'
  | 'menu:find';

const api = {
  openPdfDialog: (): Promise<OpenedPdfPayload | null> => ipcRenderer.invoke('pdf:open-dialog'),
  readPdfFile: (filePath: string, allowAnyLocal = false): Promise<OpenedPdfPayload> =>
    ipcRenderer.invoke('pdf:read-file', filePath, allowAnyLocal),
  getRecentFiles: (): Promise<RecentFile[]> => ipcRenderer.invoke('pdf:get-recent'),
  removeRecentFile: (filePath: string): Promise<RecentFile[]> =>
    ipcRenderer.invoke('pdf:remove-recent', filePath),
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  getReadingPosition: (docKey: string): Promise<SavedReadingPosition | null> =>
    ipcRenderer.invoke('state:get-reading-position', docKey),
  saveReadingPosition: (docKey: string, position: SavedReadingPosition): Promise<void> =>
    ipcRenderer.invoke('state:save-reading-position', docKey, position),
  toggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke('window:toggle-fullscreen'),
  exitFullscreen: (): Promise<void> => ipcRenderer.invoke('window:exit-fullscreen'),
  isFullscreen: (): Promise<boolean> => ipcRenderer.invoke('window:is-fullscreen'),
  onFullscreenChange: (callback: (isFullscreen: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: boolean) => callback(Boolean(value));
    ipcRenderer.on('window:fullscreen-change', listener);
    return () => ipcRenderer.removeListener('window:fullscreen-change', listener);
  },
  openExternalUrl: (url: string): Promise<boolean> =>
    ipcRenderer.invoke('shell:open-external', url),
  onMenuCommand: (channel: MenuCommand, callback: () => void): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
};

contextBridge.exposeInMainWorld('electronAPI', api);
