'use strict';

/**
 * 开发辅助：用真实窗口尺寸渲染界面并截图（顺手验证 Electron 内核可用）
 * 用法：
 *   node_modules\electron\dist\electron.exe tools\shot.js out.png
 *   node_modules\electron\dist\electron.exe tools\shot.js out.png --demo
 */

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
process.env.SILOLITE_DATA = process.env.SILOLITE_DATA || path.join(ROOT, 'data');

const { startServer } = require('../src/server/index.js');

const demo = process.argv.includes('--demo');
const out = process.argv.slice(2).find((a) => !a.startsWith('--')) || path.join(ROOT, 'shot.png');
const logPath = path.join(ROOT, 'tmp-shot.log');
const log = (msg) => fs.appendFileSync(logPath, `${new Date().toISOString()} ${msg}\n`);

// 独立 profile，避免与正式运行实例抢锁
const PROFILE = path.join(ROOT, 'tmp-profile');
app.setPath('userData', PROFILE);

app.whenReady().then(async () => {
  try {
    log('boot');
    const { url } = await startServer({ port: 18771 });
    log('server ' + url);
    const win = new BrowserWindow({
      width: 1220,
      height: 820,
      show: false,
      backgroundColor: '#f3f3f3',
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    win.webContents.on('did-fail-load', (e, code, desc) => log('fail-load ' + code + ' ' + desc));
    win.webContents.on('render-process-gone', (e, d) => log('render-gone ' + JSON.stringify(d)));
    win.webContents.on('console-message', (e) => log('console ' + (e && e.message)));
    await win.loadURL(url);
    log('loaded');
    if (demo) {
      // 走真实交互：联网提问 -> 等待流式结束（需本地假 API + 联网）
      await win.webContents.executeJavaScript(
        `localStorage.setItem('silolite.ui.v1', '{"theme":"dark","sidebar":true}'); location.reload();`
      );
      await new Promise((r) => setTimeout(r, 1200));
      const diag = await win.webContents.executeJavaScript(`
        (async () => {
          const cfg = await (await fetch('/api/config')).json();
          return { hasKey: cfg.hasApiKey, base: cfg.baseUrl, dialog: document.querySelector('#settingsDialog').open };
        })()
      `);
      log('diag ' + JSON.stringify(diag));
      await win.webContents.executeJavaScript(`
        document.querySelector('#btnWeb').click();
        const ta = document.querySelector('#input');
        ta.value = '帮我查一下 DeepSeek 最新发布了什么模型，并总结要点';
        ta.dispatchEvent(new Event('input'));
        document.querySelector('#btnSend').click();
      `);
      log('sent');
      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const busy = await win.webContents.executeJavaScript(
          `(() => { const all = document.querySelectorAll('.msg-assistant'); const a = all[all.length - 1]; return !a || a.classList.contains('streaming') || !a.querySelector('.content').textContent.trim(); })()`
        );
        if (!busy) {
          log('idle after ' + i * 0.5 + 's');
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    // 隐藏窗口不会持续出帧，capturePage 可能拿到旧画面：截前短暂显示窗口
    win.showInactive();
    await new Promise((r) => setTimeout(r, 1000));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(out, img.toPNG());
    log('captured');
    console.log('saved:', out);
  } catch (e) {
    fs.writeFileSync(path.join(ROOT, 'tmp-shot-error.log'), String((e && e.stack) || e));
  }
  app.quit();
});
