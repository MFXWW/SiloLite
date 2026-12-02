'use strict';

/**
 * 本地假 DeepSeek 服务（仅用于离线联调，不参与正式运行）
 * 启动：node tools/dev-mock-api.js   然后在设置里把 API 地址填 http://127.0.0.1:18799/v1
 * 覆盖：非流式（查询规划/标题）、流式（正文 + reasoning + usage）、/models
 */

const http = require('http');

const PORT = Number(process.env.MOCK_PORT || 18799);

function json(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length });
  res.end(buf);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function nonStreamReply(body) {
  const sys = (body.messages?.[0]?.content || '').toString();
  if (sys.includes('搜索关键词生成器')) {
    return JSON.stringify({ queries: ['DeepSeek V4.1 Flash 发布', 'DeepSeek 新模型 性能'] });
  }
  if (sys.includes('标题')) return '关于 DeepSeek 的讨论';
  return '（非流式回复）已收到消息。';
}

async function streamReply(res, body) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  const hasSearch = body.messages.some((m) => m.role === 'system' && String(m.content).includes('联网搜索结果'));

  const reasoning = hasSearch ? '我先看看搜索资料…\n资料里有 [1][2] 两条相关链接，整理一下要点。' : '';
  for (const ch of reasoning) {
    send({ choices: [{ delta: { reasoning_content: ch } }] });
    await sleep(8);
  }

  const text =
    `这是本地假服务返回的流式内容。\n\n` +
    `### 收到的请求\n\n` +
    `- 消息条数：**${body.messages.length}**\n` +
    `- 联网资料：${hasSearch ? '已注入 ✅' : '无'}\n` +
    `- 模型：\`${body.model}\`\n\n` +
    `| 字段 | 值 |\n| --- | --- |\n| stream | true |\n| temperature | ${body.temperature ?? '-'} |\n\n` +
    '```js\nconsole.log("streaming ok");\n```\n\n' +
    '> 以上内容由 tools/dev-mock-api.js 生成，仅用于离线联调。\n';

  for (let i = 0; i < text.length; i += 3) {
    send({ choices: [{ delta: { content: text.slice(i, i + 3) } }] });
    await sleep(10);
  }
  send({ choices: [{ delta: {}, finish_reason: 'stop' }] });
  send({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 88, total_tokens: 208 } });
  res.write('data: [DONE]\n\n');
  res.end();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname.endsWith('/models')) {
    return json(res, 200, { data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }, { id: 'deepseek-flash' }] });
  }
  if (url.pathname.endsWith('/chat/completions') && req.method === 'POST') {
    const body = await readBody(req);
    if (!req.headers.authorization) return json(res, 401, { error: { message: 'missing key' } });
    if (body.stream) return streamReply(res, body);
    return json(res, 200, {
      choices: [{ message: { role: 'assistant', content: nonStreamReply(body) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    });
  }
  json(res, 404, { error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => console.log(`[mock-api] http://127.0.0.1:${PORT}/v1`));
