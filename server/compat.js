'use strict';

/**
 * 旧内核兼容层（Electron 22 / Node 16）
 * 新版本运行时自带 fetch / AbortSignal.timeout / AbortSignal.any，这里只在缺失时补丁，
 * 因此同一份代码既能跑 Electron 45（Win10/11），也能跑 Electron 22（Win7）。
 */

if (typeof globalThis.fetch !== 'function') {
  const undici = require('undici');
  globalThis.fetch = undici.fetch;
  globalThis.Headers = globalThis.Headers || undici.Headers;
  globalThis.Request = globalThis.Request || undici.Request;
  globalThis.Response = globalThis.Response || undici.Response;
  globalThis.FormData = globalThis.FormData || undici.FormData;
}

if (typeof AbortSignal.timeout !== 'function') {
  AbortSignal.timeout = function timeout(ms) {
    const ctrl = new AbortController();
    const err = new Error(`The operation timed out after ${ms} ms.`);
    err.name = 'TimeoutError';
    const timer = setTimeout(() => ctrl.abort(err), ms);
    if (typeof timer.unref === 'function') timer.unref();
    return ctrl.signal;
  };
}

if (typeof AbortSignal.any !== 'function') {
  AbortSignal.any = function any(signals) {
    const list = Array.from(signals || []);
    const ctrl = new AbortController();
    for (const s of list) {
      if (!s) continue;
      if (s.aborted) {
        ctrl.abort(s.reason);
        break;
      }
      s.addEventListener('abort', () => ctrl.abort(s.reason), { once: true });
    }
    return ctrl.signal;
  };
}

module.exports = {};
