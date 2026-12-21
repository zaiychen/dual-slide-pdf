import type { SavedReadingPosition } from '../types/reader';

const BROWSER_STORAGE_KEY = 'dualslide-pdf-positions-v1';

function readBrowserMap(): Record<string, SavedReadingPosition> {
  try {
    const raw = window.localStorage.getItem(BROWSER_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, SavedReadingPosition>;
  } catch {
    return {};
  }
}

export async function loadReadingPosition(docKey: string): Promise<SavedReadingPosition | null> {
  if (window.electronAPI) {
    try {
      return await window.electronAPI.getReadingPosition(docKey);
    } catch {
      return null;
    }
  }
  return readBrowserMap()[docKey] ?? null;
}

export async function persistReadingPosition(
  docKey: string,
  position: SavedReadingPosition
): Promise<void> {
  if (window.electronAPI) {
    try {
      await window.electronAPI.saveReadingPosition(docKey, position);
    } catch {
      // Ignore persistence failures
    }
    return;
  }
  try {
    const map = readBrowserMap();
    map[docKey] = position;
    window.localStorage.setItem(BROWSER_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}
