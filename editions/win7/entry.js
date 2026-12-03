'use strict';

/**
 * Win7 发行版入口：浏览器模式
 *
 * 不创建任何 Electron 窗口：
 *   1. 启动本地 HTTP 服务（默认 http://127.0.0.1:18770）；
 *   2. 用系统默认浏览器打开界面；
 *   3. 页面关闭后失联超过一定时间 → 关服务并退出进程。
 *
 * 与 Win10/11 版的差异只在部署形态（系统浏览器 vs 内置窗口），共用逻辑见 src/main/shared.js。
 * 打包时 tools/build-edition.js 把 package.json 的 main 指向本文件。
 * 开发时可直接运行：npm run start:win7
 */

const { app } = require('electron');

const shared = require('../../src/main/shared');

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const IDLE_MS = positiveNumber(process.env.SILOLITE_BROWSER_IDLE_MS, 60 * 1000);
const START_GRACE_MS = positiveNumber(process.env.SILOLITE_BROWSER_START_GRACE_MS, 180 * 1000);

// 与 Win10/11 版隔离：单实例锁、Chromium 缓存放到独立目录。
// 否则 Win7 浏览器版常驻后台时，再双击 Win10/11 版会抢不到同一把锁直接退出，
// 反倒由浏览器版响应 second-instance 又打开一次浏览器（表现为「Win10 版也开浏览器」）。
const DATA_DIR = shared.initApp({ appDataFolder: 'SiloLite-Browser' });

// 没有窗口，用不上 GPU，关掉还能避开老机器/远程桌面的花屏问题
app.disableHardwareAcceleration();

const { runBrowserApp } = require('../../src/server/lifecycle.js');

let browserRun = null;
let pendingBrowserOpen = false;

// 打包后是 GUI 子系统，console 输出看不到，同时写一份 data\app.log 方便排查
const log = shared.createLogger(DATA_DIR);

shared.runSingleInstance({
  // 已有实例在跑：让旧实例把浏览器叫起来
  onSecond: () => {
    if (browserRun) shared.openInBrowser(browserRun.url, log);
    else pendingBrowserOpen = true;
  },
  bootstrap: start,
});

async function start() {
  browserRun = await runBrowserApp({
    port: 18770,
    idleMs: IDLE_MS,
    startGraceMs: START_GRACE_MS,
    openBrowser: (url) => shared.openInBrowser(url, log),
    log,
    onIdle: () => app.quit(),
  });
  if (pendingBrowserOpen) {
    pendingBrowserOpen = false;
    shared.openInBrowser(browserRun.url, log);
  }
}

app.on('will-quit', () => {
  if (browserRun) browserRun.stop();
});

// 浏览器版没有窗口；这里显式占位，避免 Electron 默认的「无窗口就退出」行为干扰
app.on('window-all-closed', () => {});
