'use strict';

/**
 * 浏览器在线检测
 *
 * Win7 免解压版用系统浏览器当界面，后端需要知道「页面还在不在」：
 *   - GET /api/presence  SSE 长连接：页面一打开就挂上，关闭/崩溃时 socket 立即断开；
 *   - POST /api/ping    心跳兜底：后台标签页定时器被节流、或 SSE 被中间件掐掉时仍能保活。
 *
 * 只有「一个页面都联系不上」并且持续超过阈值，浏览器模式入口（editions/win7/entry.js）的看门狗才会关闭服务并退出。
 */

const KEEPALIVE_MS = 15000;

function createPresence({ keepAliveMs = KEEPALIVE_MS } = {}) {
  const clients = new Set();
  let lastSeen = 0;

  const mark = () => {
    lastSeen = Date.now();
  };

  function handle(req, res) {
    mark();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (req.method === 'HEAD') return res.end();
    try {
      res.write('retry: 2000\n\n');
    } catch {}
    clients.add(res);

    const timer = setInterval(() => {
      try {
        res.write(': ka\n\n');
      } catch {}
    }, keepAliveMs);
    if (typeof timer.unref === 'function') timer.unref();

    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      clearInterval(timer);
      clients.delete(res);
    };
    req.on('close', cleanup);
    req.on('aborted', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  return {
    handle,
    mark,
    get size() {
      return clients.size;
    },
    get lastSeen() {
      return lastSeen;
    },
    /** 退出前主动结束所有在线连接，避免 server.close() 被挂住 */
    closeAll() {
      for (const res of clients) {
        try {
          res.end();
        } catch {}
      }
      clients.clear();
    },
  };
}

module.exports = { createPresence };
