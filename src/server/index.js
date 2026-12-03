'use strict';

/**
 * SiloLite 本地服务器
 * - 静态资源（public/）
 * - /api/chat    SSE 流式对话代理
 * - /api/chats   对话读写（data/chats.json）
 * - /api/images  图片上传（data/images/）与读取
 * - /api/config  只读配置（Key 脱敏；修改需用终端工具 tools/silolite-config.js）
 * - /api/title   对话标题生成
 * - /api/models  模型列表
 * - /api/search  联网搜索自测
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { publicConfig } = require('./config');
const { createPresence } = require('./presence');
const {
  handleChat,
  handleTitle,
  handleModels,
  handleSearch,
  handleGetChats,
  handleSaveChats,
  handleUploadImage,
  json,
} = require('./api');
const { imagePath } = require('./store');

const PUBLIC_DIR = path.join(__dirname, '..', 'public'); // src/public
const DEFAULT_PORT = 18770;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON 解析失败'));
      }
    });
    req.on('error', reject);
  });
}

function serveImage(req, res, id) {
  const filePath = imagePath(id);
  if (!filePath) return json(res, 404, { error: 'Not Found' });
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) return json(res, 404, { error: 'Not Found' });
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
}

function serveStatic(req, res, pathname) {
  let rel = pathname;
  try {
    rel = decodeURIComponent(pathname);
  } catch {}
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const isVendor = rel.startsWith('/vendor/');
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': isVendor ? 'public, max-age=86400' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
}

async function route(req, res, presence) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;

  // 任何来自页面的请求都算「浏览器还活着」（本地服务，请求只可能来自本机）
  if (presence) presence.mark();

  if (!p.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Method Not Allowed');
    }
    return serveStatic(req, res, p);
  }

  if (p === '/api/health') return json(res, 200, { ok: true, name: 'SiloLite', time: Date.now() });

  // 页面在线检测：SSE 长连接 + 心跳（Win7 浏览器版据此判断是否该退出）
  if (p === '/api/presence' && (req.method === 'GET' || req.method === 'HEAD')) {
    if (!presence) return json(res, 404, { error: 'Not Found' });
    return presence.handle(req, res);
  }

  if (p === '/api/ping') {
    return json(res, 200, { ok: true, time: Date.now() });
  }

  if (p === '/api/config') {
    if (req.method === 'GET') return json(res, 200, publicConfig());
    return json(res, 403, {
      error: '设置已锁定为本地配置文件，请在终端运行 node tools/silolite-config.js 修改',
    });
  }

  if (p === '/api/chat' && req.method === 'POST') {
    const body = await readBody(req);
    return handleChat(req, res, body);
  }

  if (p === '/api/chats') {
    if (req.method === 'GET') return handleGetChats(req, res);
    if (req.method === 'POST') return handleSaveChats(req, res, await readBody(req));
    return json(res, 405, { error: 'Method Not Allowed' });
  }

  if (p === '/api/images' && req.method === 'POST') {
    return handleUploadImage(req, res, await readBody(req));
  }

  if (p.startsWith('/api/images/') && (req.method === 'GET' || req.method === 'HEAD')) {
    let id = '';
    try {
      id = decodeURIComponent(p.slice('/api/images/'.length));
    } catch {}
    return serveImage(req, res, id);
  }

  if (p === '/api/title' && req.method === 'POST') {
    return handleTitle(req, res, await readBody(req));
  }

  if (p === '/api/models' && req.method === 'GET') {
    return handleModels(req, res);
  }

  if (p === '/api/search' && req.method === 'POST') {
    return handleSearch(req, res, await readBody(req));
  }

  return json(res, 404, { error: 'Not Found' });
}

function createServer({ presence = null } = {}) {
  return http.createServer((req, res) => {
    route(req, res, presence).catch((e) => {
      if (!res.headersSent) json(res, 500, { error: e.message || '服务器内部错误' });
      else if (!res.writableEnded) res.end();
    });
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => {
      server.off('listening', onListening);
      reject(e);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

/** 启动服务器：优先固定端口，占用则退化为随机端口 */
async function startServer({ port = DEFAULT_PORT, presence = null } = {}) {
  const presenceRegistry = presence || createPresence();
  const server = createServer({ presence: presenceRegistry });
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  let actual;
  try {
    actual = await listen(server, port);
  } catch {
    actual = await listen(server, 0);
  }

  // 退出时用：先断开在线页面/长连接，再强制释放剩余 socket，保证进程能干净退出
  function close() {
    return new Promise((resolve) => {
      try {
        presenceRegistry.closeAll();
      } catch {}
      for (const socket of sockets) {
        try {
          socket.destroy();
        } catch {}
      }
      const timer = setTimeout(resolve, 1500);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  return { server, presence: presenceRegistry, port: actual, url: `http://127.0.0.1:${actual}/`, close };
}

module.exports = { startServer, createServer, DEFAULT_PORT };

if (require.main === module) {
  startServer({ port: DEFAULT_PORT })
    .then(({ url }) => {
      console.log(`[SiloLite] 本地服务器已启动: ${url}`);
      console.log('[SiloLite] 可直接用浏览器访问（设置 SILOLITE_MOCK=1 可离线联调界面）');
    })
    .catch((e) => {
      console.error('[SiloLite] 启动失败:', e);
      process.exit(1);
    });
}
