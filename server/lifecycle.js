'use strict';

/**
 * 浏览器版运行时（Win7 免解压版使用）
 *
 * 流程：
 *   1. 启动本地 HTTP 服务；
 *   2. 用系统默认浏览器打开 http://127.0.0.1:<port>/；
 *   3. 页面通过 /api/presence（SSE 长连接）与 /api/ping（心跳）报活；
 *   4. 一个页面都联系不上、并持续超过 idleMs → 关闭服务，回调 onIdle（由调用方退出进程）。
 *
 * 启动后 startGraceMs 内也没有任何页面连上来时同样退出，避免浏览器打不开时
 * 留下一个看不见的后台进程。
 */

const { startServer, DEFAULT_PORT } = require('./index');

async function runBrowserApp({
  openBrowser,
  onIdle,
  idleMs = 60000,
  startGraceMs = 180000,
  port = DEFAULT_PORT,
  pollMs = 2000,
  log = () => {},
} = {}) {
  const info = await startServer({ port });
  const presence = info.presence;
  log(`[SiloLite] 本地服务已启动: ${info.url}`);

  if (typeof openBrowser === 'function') {
    try {
      await openBrowser(info.url);
    } catch (e) {
      log(`[SiloLite] 打开浏览器失败: ${(e && e.message) || e}`);
    }
  }

  const startedAt = Date.now();
  let closed = false;
  let timer = null;

  async function stop() {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    await info.close();
    log('[SiloLite] 本地服务已关闭');
  }

  function check() {
    if (closed) return;
    const now = Date.now();
    if (presence.size > 0) return;
    if (presence.lastSeen && now - presence.lastSeen < idleMs) return;
    if (!presence.lastSeen && now - startedAt < startGraceMs) return;

    if (presence.lastSeen) {
      log(`[SiloLite] 浏览器已失联 ${Math.round((now - presence.lastSeen) / 1000)} 秒，准备退出`);
    } else {
      log('[SiloLite] 没有检测到浏览器访问，准备退出');
    }
    closed = true;
    if (timer) clearInterval(timer);
    info.close().then(() => {
      if (typeof onIdle === 'function') onIdle();
    });
  }

  timer = setInterval(check, pollMs);

  return {
    info,
    url: info.url,
    presence,
    stop,
    check,
    get closed() {
      return closed;
    },
  };
}

module.exports = { runBrowserApp };
