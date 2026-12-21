import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from 'electron';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

interface RecentFile {
  path: string;
  name: string;
  lastOpenedAt: number;
}

interface SavedReadingPosition {
  index: number;
  ratio: number;
  inGap: boolean;
  zoomMode: 'fit-height' | 'fit-width' | 'custom';
  customScale: number;
  stepSize: 1 | 2;
  updatedAt: number;
}

const APP_SCHEME = 'app';
const APP_HOST = 'bundle';
const MAX_RECENT_FILES = 10;
const MAX_SAVED_POSITIONS = 200;
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

// Must be called before app.whenReady()
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let mainWindow: BrowserWindow | null = null;
const allowedPdfPaths = new Set<string>();

function getRecentFilesPath(): string {
  return path.join(app.getPath('userData'), 'recent-files.json');
}

function getReadingStatePath(): string {
  return path.join(app.getPath('userData'), 'reading-state.json');
}

async function readRecentFiles(): Promise<RecentFile[]> {
  try {
    const raw = await fs.readFile(getRecentFilesPath(), 'utf-8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: RecentFile[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item.path === 'string' &&
        typeof item.name === 'string' &&
        typeof item.lastOpenedAt === 'number'
      ) {
        valid.push(item);
        allowedPdfPaths.add(path.resolve(item.path));
      }
    }
    return valid.slice(0, MAX_RECENT_FILES);
  } catch {
    return [];
  }
}

async function addRecentFile(filePath: string): Promise<RecentFile[]> {
  const resolved = path.resolve(filePath);
  allowedPdfPaths.add(resolved);
  const existing = await readRecentFiles();
  const next: RecentFile[] = [
    {
      path: resolved,
      name: path.basename(resolved),
      lastOpenedAt: Date.now(),
    },
    ...existing.filter((item) => path.resolve(item.path) !== resolved),
  ].slice(0, MAX_RECENT_FILES);

  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await fs.writeFile(getRecentFilesPath(), JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

async function removeRecentFile(filePath: string): Promise<RecentFile[]> {
  const resolved = path.resolve(filePath);
  const existing = await readRecentFiles();
  const next = existing.filter((item) => path.resolve(item.path) !== resolved);
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await fs.writeFile(getRecentFilesPath(), JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

async function readReadingStateMap(): Promise<Record<string, SavedReadingPosition>> {
  try {
    const raw = await fs.readFile(getReadingStatePath(), 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, SavedReadingPosition>;
  } catch {
    return {};
  }
}

function sanitizeReadingPosition(raw: unknown): SavedReadingPosition | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.index !== 'number' || !Number.isFinite(r.index) || r.index < 0) return null;
  if (typeof r.ratio !== 'number' || !Number.isFinite(r.ratio)) return null;
  const zoomMode =
    r.zoomMode === 'fit-width' || r.zoomMode === 'custom' ? r.zoomMode : 'fit-height';
  const customScale =
    typeof r.customScale === 'number' && Number.isFinite(r.customScale)
      ? Math.min(Math.max(r.customScale, 0.25), 4)
      : 1.25;
  const stepSize = r.stepSize === 2 ? 2 : 1;
  return {
    index: Math.floor(r.index),
    ratio: Math.min(Math.max(r.ratio, 0), 1),
    inGap: Boolean(r.inGap),
    zoomMode,
    customScale,
    stepSize,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
  };
}

let readingStateWriteQueue: Promise<void> = Promise.resolve();

function saveReadingPosition(docKey: string, pos: SavedReadingPosition): Promise<void> {
  readingStateWriteQueue = readingStateWriteQueue.then(async () => {
    const map = await readReadingStateMap();
    map[docKey] = pos;

    // Keep only the most recent entries
    const entries = Object.entries(map);
    if (entries.length > MAX_SAVED_POSITIONS) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
      const trimmed = Object.fromEntries(entries.slice(0, MAX_SAVED_POSITIONS));
      await fs.mkdir(app.getPath('userData'), { recursive: true });
      await fs.writeFile(getReadingStatePath(), JSON.stringify(trimmed, null, 2), 'utf-8');
      return;
    }

    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(getReadingStatePath(), JSON.stringify(map, null, 2), 'utf-8');
  });
  return readingStateWriteQueue;
}

function registerBundleProtocol(): void {
  const distRoot = path.resolve(__dirname, '..', 'dist');

  protocol.handle(APP_SCHEME, async (request) => {
    const reqUrl = new URL(request.url);
    if (reqUrl.hostname !== APP_HOST) {
      return new Response('Forbidden', { status: 403 });
    }

    const decodedPath = decodeURIComponent(reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname);
    const normalizedRel = decodedPath.replace(/^\/+/, '');
    const targetPath = path.resolve(distRoot, normalizedRel);

    if (targetPath !== distRoot && !targetPath.startsWith(distRoot + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }

    try {
      const response = await net.fetch(pathToFileURL(targetPath).toString());
      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext];
      if (!contentType) return response;

      const headers = new Headers(response.headers);
      headers.set('Content-Type', contentType);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  });
}

function buildAppMenu(): void {
  const isMac = process.platform === 'darwin';
  const sendAction = (channel: string) => {
    mainWindow?.webContents.send(channel);
  };

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '打开 PDF…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendAction('menu:open-pdf'),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'copy', label: '复制' },
        { role: 'selectAll', label: '全选' },
        { type: 'separator' },
        {
          label: '页内搜索…',
          accelerator: 'CmdOrCtrl+F',
          click: () => sendAction('menu:find'),
        },
      ],
    },
    {
      label: '视图',
      submenu: [
        {
          label: '显示/隐藏目录大纲',
          accelerator: 'CmdOrCtrl+B',
          click: () => sendAction('menu:toggle-outline'),
        },
        { type: 'separator' },
        {
          label: '放大',
          accelerator: 'CmdOrCtrl+=',
          click: () => sendAction('menu:zoom-in'),
        },
        {
          label: '缩小',
          accelerator: 'CmdOrCtrl+-',
          click: () => sendAction('menu:zoom-out'),
        },
        {
          label: '适应窗口高度',
          accelerator: 'CmdOrCtrl+0',
          click: () => sendAction('menu:zoom-fit-height'),
        },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏演示' },
        ...(process.env.VITE_DEV_SERVER_URL
          ? [{ type: 'separator' as const }, { role: 'toggleDevTools' as const, label: '开发者工具' }]
          : []),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 760,
    minHeight: 500,
    backgroundColor: '#e6e3dd',
    title: 'DualSlide PDF',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (!isDev) {
    mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self' app: blob: data:; script-src 'self' app: blob:; worker-src 'self' app: blob:; style-src 'self' 'unsafe-inline' app:; img-src 'self' app: blob: data:; connect-src 'self' app: blob: data:;",
          ],
        },
      });
    });
  }

  mainWindow.on('enter-full-screen', () => {
    mainWindow?.webContents.send('window:fullscreen-change', true);
  });

  mainWindow.on('leave-full-screen', () => {
    mainWindow?.webContents.send('window:fullscreen-change', false);
  });

  // Prevent unintended external navigations or popups
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedPrefix = isDev ? process.env.VITE_DEV_SERVER_URL! : `${APP_SCHEME}://${APP_HOST}/`;
    if (!targetUrl.startsWith(allowedPrefix)) {
      event.preventDefault();
    }
  });

  if (isDev) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL!);
  } else {
    void mainWindow.loadURL(`${APP_SCHEME}://${APP_HOST}/index.html`);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('pdf:open-dialog', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: '选择 PDF 文件',
      properties: ['openFile'],
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const filePath = path.resolve(result.filePaths[0]);
    const buffer = await fs.readFile(filePath);
    const recentFiles = await addRecentFile(filePath);
    return {
      path: filePath,
      name: path.basename(filePath),
      bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
      recentFiles,
    };
  });

  ipcMain.handle('pdf:read-file', async (_event, filePath: string, allowAnyLocal = false) => {
    if (typeof filePath !== 'string' || !filePath.toLowerCase().endsWith('.pdf')) {
      throw new Error('仅支持打开 PDF 文件');
    }
    const resolved = path.resolve(filePath);
    if (!allowAnyLocal && !allowedPdfPaths.has(resolved)) {
      throw new Error('未授权的文件路径');
    }
    try {
      const buffer = await fs.readFile(resolved);
      const recentFiles = await addRecentFile(resolved);
      return {
        path: resolved,
        name: path.basename(resolved),
        bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
        recentFiles,
      };
    } catch {
      await removeRecentFile(resolved);
      throw new Error('无法读取该文件，可能已被移动或删除');
    }
  });

  ipcMain.handle('pdf:get-recent', async () => {
    return readRecentFiles();
  });

  ipcMain.handle('pdf:remove-recent', async (_event, filePath: string) => {
    if (typeof filePath !== 'string') return readRecentFiles();
    return removeRecentFile(filePath);
  });

  ipcMain.handle('state:get-reading-position', async (_event, docKey: string) => {
    if (typeof docKey !== 'string' || docKey.length === 0) return null;
    const map = await readReadingStateMap();
    return sanitizeReadingPosition(map[docKey]);
  });

  ipcMain.handle('state:save-reading-position', async (_event, docKey: string, position: unknown) => {
    if (typeof docKey !== 'string' || docKey.length === 0 || docKey.length > 512) return;
    const sanitized = sanitizeReadingPosition(position);
    if (!sanitized) return;
    await saveReadingPosition(docKey, sanitized).catch(() => undefined);
  });

  ipcMain.handle('window:toggle-fullscreen', () => {
    if (!mainWindow) return false;
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return next;
  });

  ipcMain.handle('window:exit-fullscreen', () => {
    if (mainWindow && mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(false);
    }
  });

  ipcMain.handle('window:is-fullscreen', () => {
    return mainWindow?.isFullScreen() ?? false;
  });

  ipcMain.handle('shell:open-external', async (_event, rawUrl: string) => {
    if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
    try {
      const parsed = new URL(rawUrl);
      if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
        return false;
      }
      await shell.openExternal(parsed.toString());
      return true;
    } catch {
      return false;
    }
  });
}

app.whenReady().then(() => {
  registerBundleProtocol();
  registerIpcHandlers();
  buildAppMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
