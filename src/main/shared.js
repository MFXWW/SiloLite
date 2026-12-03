'use strict';

/**
 * 主进程共用逻辑（Win10/11 与 Win7 完全相同的那部分）
 *
 * 版本差异只在部署形态上，放在 editions/<id>/：
 *   - editions/win10/entry.js  内置窗口（Electron BrowserWindow）
 *   - editions/win7/entry.js   浏览器模式（起服务 → 系统浏览器 → 失联退出）
 *
 * 这里只保留两边通用的能力：数据目录解析、单实例、日志、打开浏览器、致命错误提示。
 */

const path = require('path');
const fs = require('fs');
const { app, dialog, shell } = require('electron');

/** 项目根目录：src/main → src → 根 */
const APP_ROOT = path.resolve(__dirname, '..', '..');

/**
 * 数据目录：
 * - 开发：项目根 data/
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
  if (!app.isPackaged) return path.join(APP_ROOT, 'data');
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

/**
 * 初始化应用级路径（必须在 require server/config 之前调用）。
 * @param {{ appDataFolder?: string }} [options] 传入则在 %APPDATA% 下用独立目录（隔离单实例锁）
 * @returns {string} 数据目录
 */
function initApp(options = {}) {
  // 固定应用名，保证 localStorage / 单实例锁路径稳定（%APPDATA%\SiloLite）
  app.setName('SiloLite');
  if (options.appDataFolder) {
    try {
      app.setPath('userData', path.join(app.getPath('appData'), options.appDataFolder));
    } catch {}
  }
  process.env.SILOLITE_DATA = resolveDataDir();
  return process.env.SILOLITE_DATA;
}

/** 应用图标（开发/打包都在 build/icon.ico） */
function iconPath() {
  const p = path.join(APP_ROOT, 'build', 'icon.ico');
  return fs.existsSync(p) ? p : undefined;
}

/**
 * 单实例 + 启动流程封装。
 * @param {{ onSecond: Function, bootstrap: Function, fatalTitle?: string }} options
 * @returns {boolean} 是否拿到单实例锁（拿不到会直接退出）
 */
function runSingleInstance({ onSecond, bootstrap, fatalTitle = 'SiloLite 启动失败' }) {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return false;
  }
  if (typeof onSecond === 'function') app.on('second-instance', onSecond);
  app.whenReady()
    .then(bootstrap)
    .catch((e) => {
      dialog.showErrorBox(fatalTitle, String((e && e.stack) || e));
      app.quit();
    });
  return true;
}

/**
 * 写 data/app.log 的日志（打包后是 GUI 子系统，console 输出看不到）。
 * 首次写入时若超过 512KB 则清空。
 */
function createLogger(dataDir) {
  let logReady = false;
  return function log(msg) {
    const line = `${new Date().toISOString()} ${msg}`;
    console.log(line);
    try {
      const file = path.join(dataDir, 'app.log');
      if (!logReady) {
        logReady = true;
        try {
          if (fs.statSync(file).size > 512 * 1024) fs.writeFileSync(file, '', 'utf8');
        } catch {}
      }
      fs.appendFileSync(file, line + '\n', 'utf8');
    } catch {}
  };
}

/**
 * 用系统默认浏览器打开本地页面；shell 失败时退回 cmd start。
 * @param {string} url
 * @param {(msg: string) => void} [log]
 */
function openInBrowser(url, log = () => {}) {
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

module.exports = {
  APP_ROOT,
  resolveDataDir,
  initApp,
  iconPath,
  runSingleInstance,
  createLogger,
  openInBrowser,
};
