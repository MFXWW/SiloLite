'use strict';

/**
 * SiloLite 主进程（浏览器模式，Win7 免解压版专用）
 *
 * 不创建任何 Electron 窗口：
 *   1. 启动本地 HTTP 服务（默认 http://127.0.0.1:18770）；
 *   2. 用系统默认浏览器打开界面；
 *   3. 页面关闭后失联超过一定时间 → 关服务并退出进程。
 *
 * 打包时 tools/build-fast.js 把 package.json 的 main 指向本文件（Win10/11 版仍用 main.js）。
 * 开发时可直接运行：npm run start:browser
 */

const path = require('path');
const fs = require('fs');
const { app, shell, dialog } = require('electron');

const APP_DIR = __dirname;

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const IDLE_MS = positiveNumber(process.env.SILOLITE_BROWSER_IDLE_MS, 60 * 1000);
const START_GRACE_MS = positiveNumber(process.env.SILOLITE_BROWSER_START_GRACE_MS, 180 * 1000);

/**
 * 数据目录：
 * - 便携/解压目录版：exe 同级的 data/（可写时，整个文件夹可移动）
 * - 不可写时回退 %APPDATA%\SiloLite\data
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
  if (portableDir) candidates.push(path.join(portableDir, 'data'));
  else candidates.push(path.join(path.dirname(process.execPath), 'data'));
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

// 固定应用名，保证单实例锁路径稳定（%APPDATA%\SiloLite）
app.setName('SiloLite');

// 与 Win10/11 版隔离：单实例锁、Chromium 缓存放到独立目录。
// 否则 Win7 浏览器版常驻后台时，再双击 Win10/11 版会抢不到同一把锁直接退出，
// 反倒由浏览器版响应 second-instance 又打开一次浏览器（表现为「Win10 版也开浏览器」）。
try {
  app.setPath('userData', path.join(app.getPath('appData'), 'SiloLite-Browser'));
} catch {}

// 没有窗口，用不上 GPU，关掉还能避开老机器/远程桌面的花屏问题
app.disableHardwareAcceleration();

process.env.SILOLITE_DATA = resolveDataDir();
const DATA_DIR = process.env.SILOLITE_DATA;

const { runBrowserApp } = require('./server/lifecycle.js');

let browserRun = null;
let pendingBrowserOpen = false;

if (!app.requestSingleInstanceLock()) {
  // 已有实例在跑：让旧实例把浏览器叫起来（见下方 second-instance）
  app.quit();
} else {
  app.on('second-instance', () => {
    if (browserRun) openInBrowser(browserRun.url);
    else pendingBrowserOpen = true;
  });
  app.whenReady().then(start).catch((e) => {
    dialog.showErrorBox('SiloLite 启动失败', String((e && e.stack) || e));
    app.quit();
  });
}

// 打包后是 GUI 子系统，console 输出看不到，同时写一份 data\app.log 方便排查
let logReady = false;
function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try {
    const file = path.join(DATA_DIR, 'app.log');
    if (!logReady) {
      logReady = true;
      try {
        if (fs.statSync(file).size > 512 * 1024) fs.writeFileSync(file, '', 'utf8');
      } catch {}
    }
    fs.appendFileSync(file, line + '\n', 'utf8');
  } catch {}
}

function openInBrowser(url) {
  if (!url) return;
  // 自测/无人值守时不想弹出浏览器：SILOLITE_BROWSER_OPEN=0
  if (process.env.SILOLITE_BROWSER_OPEN === '0') {
    log('[SiloLite] 已跳过自动打开浏览器（SILOLITE_BROWSER_OPEN=0）');
    return;
  }
  const fallback = () => {
    try {
      const { execFile } = require('child_process');
      execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true }, () => {});
    } catch {}
  };
  try {
    const ret = shell.openExternal(url);
    if (ret && typeof ret.then === 'function') ret.then(undefined, fallback);
  } catch {
    fallback();
  }
}

async function start() {
  browserRun = await runBrowserApp({
    port: 18770,
    idleMs: IDLE_MS,
    startGraceMs: START_GRACE_MS,
    openBrowser: openInBrowser,
    log,
    onIdle: () => app.quit(),
  });
  if (pendingBrowserOpen) {
    pendingBrowserOpen = false;
    openInBrowser(browserRun.url);
  }
}

app.on('will-quit', () => {
  if (browserRun) browserRun.stop();
});

// 浏览器版没有窗口；这里显式占位，避免 Electron 默认的「无窗口就退出」行为干扰
app.on('window-all-closed', () => {});
