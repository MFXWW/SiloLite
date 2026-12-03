'use strict';

/**
 * Win10/11 发行版入口：内置 Chromium 窗口
 * 1. 启动本地 HTTP 服务（默认 http://127.0.0.1:18770）
 * 2. 用 BrowserWindow 打开页面
 *
 * 与 Win7 版的差异只在部署形态（窗口 vs 系统浏览器），共用逻辑见 src/main/shared.js。
 */

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, Menu, shell, nativeTheme } = require('electron');

const shared = require('../../src/main/shared');

const DATA_DIR = shared.initApp();
const log = shared.createLogger(DATA_DIR);

const { startServer } = require('../../src/server/index.js');

let mainWindow = null;
let serverInfo = null;

// 单实例：重复双击时聚焦已有窗口
shared.runSingleInstance({
  onSecond: () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  },
  bootstrap,
});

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
    icon: shared.iconPath(),
    autoHideMenuBar: true,
    backgroundColor: dark ? '#0e1013' : '#f6f7f9',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
      // 首次加载即生成 V8 代码缓存，之后启动省掉 vendor 脚本的编译时间
      v8CacheOptions: 'bypassHeatCheck',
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
  log(`[SiloLite] 本地服务已启动: ${serverInfo.url}`);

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
