'use strict';

/**
 * SiloLite 主进程
 * 1. 启动本地 HTTP 服务（默认 http://127.0.0.1:18770）
 * 2. 用内置 Chromium 内核（Electron）打开页面
 */

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, Menu, shell, nativeTheme, dialog } = require('electron');

const APP_DIR = __dirname;

/**
 * 数据目录：
 * - 开发：项目内 data/
 * - 打包后：优先放在 exe 同级的 data/（可写时，方便便携使用）
 *   · 单文件便携版：PORTABLE_EXECUTABLE_DIR 指向 exe 实际所在目录
 *   · 解压目录版（win-unpacked / 免解压版）：process.execPath 所在目录
 *   都不可写时回退 %APPDATA%\SiloLite\data
 */
function resolveDataDir() {
  if (process.env.SILOLITE_DATA) {
    try {
      fs.mkdirSync(process.env.SILOLITE_DATA, { recursive: true });
    } catch {}
    return process.env.SILOLITE_DATA;
  }
  if (!app.isPackaged) return path.join(APP_DIR, 'data');
  const candidates = [];
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    // 便携版：临时解压目录里的 exe 不能用来存数据，只能用 PORTABLE_EXECUTABLE_DIR
    candidates.push(path.join(portableDir, 'data'));
  } else {
    // 解压目录版：数据就放在 exe 旁边，整个文件夹可移动/放 U 盘
    candidates.push(path.join(path.dirname(process.execPath), 'data'));
  }
  candidates.push(path.join(app.getPath('userData'), 'data'));
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch {}
  }
  return path.join(app.getPath('userData'), 'data');
}

process.env.SILOLITE_DATA = resolveDataDir();
const DATA_DIR = process.env.SILOLITE_DATA;

// 固定应用名，保证 localStorage / 单实例锁路径稳定（%APPDATA%\SiloLite）
app.setName('SiloLite');

const { startServer } = require('./server/index.js');

let mainWindow = null;
let serverInfo = null;

// 单实例：重复双击时聚焦已有窗口
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  app.whenReady().then(bootstrap).catch((e) => {
    dialog.showErrorBox('SiloLite 启动失败', String((e && e.stack) || e));
    app.quit();
  });
}

function readWindowState() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'window.json'), 'utf8'));
    if (j && Number.isFinite(j.width) && Number.isFinite(j.height)) return j;
  } catch {}
  return null;
}

function writeWindowState(win) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const b = win.getNormalBounds();
    fs.writeFileSync(path.join(DATA_DIR, 'window.json'), JSON.stringify(b), 'utf8');
  } catch {}
}

function iconPath() {
  const p = path.join(APP_DIR, 'build', 'icon.ico');
  return fs.existsSync(p) ? p : undefined;
}

function createWindow(url) {
  const saved = readWindowState() || {};
  const dark = nativeTheme.shouldUseDarkColors;
  const win = new BrowserWindow({
    x: Number.isFinite(saved.x) ? saved.x : undefined,
    y: Number.isFinite(saved.y) ? saved.y : undefined,
    width: saved.width || 1220,
    height: saved.height || 820,
    minWidth: 880,
    minHeight: 560,
    show: false,
    title: 'SiloLite',
    icon: iconPath(),
    autoHideMenuBar: true,
    backgroundColor: dark ? '#0e1013' : '#f6f7f9',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });

  // 外链走系统浏览器，应用内不跳走
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => {
    if (!target.startsWith(url)) {
      e.preventDefault();
      if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    }
  });

  // 快捷键：F12 / Ctrl+Shift+I 开发者工具，Ctrl+R 刷新
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const k = (input.key || '').toLowerCase();
    if (k === 'f12' || (input.control && input.shift && k === 'i')) {
      win.webContents.toggleDevTools();
      e.preventDefault();
    } else if (input.control && !input.shift && k === 'r') {
      win.webContents.reload();
      e.preventDefault();
    }
  });

  win.on('close', () => writeWindowState(win));
  win.on('closed', () => {
    mainWindow = null;
  });

  win.loadURL(url);
  return win;
}

async function bootstrap() {
  Menu.setApplicationMenu(null);
  app.setAppUserModelId('com.silolite.app');

  serverInfo = await startServer({ port: 18770 });
  console.log(`[SiloLite] 本地服务已启动: ${serverInfo.url}`);

  mainWindow = createWindow(serverInfo.url);
}

app.on('window-all-closed', () => {
  if (serverInfo?.server) {
    try {
      serverInfo.server.close();
    } catch {}
  }
  app.quit();
});

app.on('activate', () => {
  if (!mainWindow && serverInfo) mainWindow = createWindow(serverInfo.url);
});
