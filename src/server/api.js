'use strict';

/**
 * DeepSeek API 代理：会话流式转发 / 联网检索编排 / 标题生成 / 模型列表。
 * Key 只在主进程使用，渲染进程永远接触不到。
 */

const { getConfig } = require('./config');
const { searchWeb, pageText, hostOf } = require('./search');
const { readChats, writeChats, readImageDataUrl, saveImageDataUrl } = require('./store');

// Electron 22 / Node 16 兼容补丁（新内核无需）
require('./compat');

const MOCK = process.env.SILOLITE_MOCK === '1';
const FAST_MODEL = 'deepseek-flash';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 辅助任务（检索规划 / 标题）用快速模型，避免 reasoner 拖慢或输出非 JSON */
function helperModel(cfg) {
  return cfg.model === 'deepseek-reasoner' ? FAST_MODEL : cfg.model;
}

/* ---------------- 图片理解（多模态） ---------------- */

const MAX_IMAGES = 6;
// 单张 data URL 上限约 4MB（浏览器端会先压缩到 1024px，正常远小于此；6 张也不会撑破 32MB 请求体上限）
const MAX_IMAGE_CHARS = 4 * 1024 * 1024;

/** 只接受内嵌的 base64 图片，禁止 http(s) 外链，避免服务端被当成代理 */
function sanitizeImage(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (v.length > MAX_IMAGE_CHARS) return '';
  if (!/^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(v)) return '';
  return v;
}

/** 把带图片的消息转换成 OpenAI 兼容的多模态 content 数组 */
function toApiMessage(m) {
  if (!m.images || !m.images.length) return { role: m.role, content: m.content };
  const parts = [];
  if (m.content) parts.push({ type: 'text', text: m.content });
  for (const url of m.images) parts.push({ type: 'image_url', image_url: { url } });
  return { role: m.role, content: parts };
}

/** 图片引用可以是内嵌 data URL（旧数据），也可以是磁盘上的文件 id */
function resolveImageRef(ref) {
  const inline = sanitizeImage(ref);
  if (inline) return inline;
  if (typeof ref === 'string') return readImageDataUrl(ref.trim());
  return '';
}

class ApiError extends Error {
  constructor(status, body) {
    super(extractMessage(body) || `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

function extractMessage(body) {
  if (!body) return '';
  try {
    const j = typeof body === 'string' ? JSON.parse(body) : body;
    return j?.error?.message || j?.message || '';
  } catch {
    return typeof body === 'string' ? body.slice(0, 300) : '';
  }
}

function apiUrl(baseUrl, p) {
  let b = String(baseUrl || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(b)) b = b.replace(/\/chat\/completions$/i, '');
  return b + p;
}

function friendlyError(err) {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'API Key 无效';
    if (err.status === 402) return '账户余额不足';
    if (err.status === 429) return '请求过于频繁（429）';
    if (err.status === 400) return `请求被拒：${err.message}`;
    if (err.status >= 500) return `DeepSeek 服务异常（${err.status}）`;
    return `请求失败（${err.status}）：${err.message}`;
  }
  if (err?.name === 'TimeoutError') return '请求超时';
  if (/fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT/i.test(String(err?.message))) {
    return '无法连接 API，请检查网络或地址';
  }
  return err?.message || '未知错误';
}

async function requestChat(cfg, payload, { signal, timeout = 120000 } = {}) {
  const signals = [];
  if (signal) signals.push(signal);
  if (timeout) signals.push(AbortSignal.timeout(timeout));
  const res = await fetch(apiUrl(cfg.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify(payload),
    signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
  });
  if (!res.ok) throw new ApiError(res.status, await res.text().catch(() => ''));
  return res;
}

/** 读取上游 SSE 流，逐条回调 */
async function streamCompletion(cfg, payload, signal, onEvent) {
  let attempt = 0;
  for (;;) {
    let received = false;
    try {
      const res = await requestChat(cfg, payload, { signal, timeout: 0 });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (!data) continue;
            if (data === '[DONE]') return;
            try {
              onEvent(JSON.parse(data));
              received = true;
            } catch {
              /* 忽略无法解析的片段 */
            }
          }
        }
      }
      return;
    } catch (e) {
      if (e?.name === 'AbortError' || signal?.aborted) throw e;
      attempt += 1;
      // 429 / 5xx / 网络抖动：还没吐字时自动重试一次，避免重复输出
      const retriable = !(e instanceof ApiError) || e.status === 429 || e.status >= 500;
      if (attempt > 1 || !retriable || received) throw e;
      await sleep(800);
    }
  }
}

function buildSystemPrompt(cfg) {
  const today = new Date().toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });
  return [cfg.systemPrompt.trim(), `当前日期：${today}。`].filter(Boolean).join('\n');
}

async function planQueries(cfg, history, signal) {
  const recent = history
    .slice(-4)
    .map((m) => `${m.role === 'user' ? '用户' : '助手'}：${String(m.content).slice(0, 300)}`)
    .join('\n');
  const lastUser = [...history].reverse().find((m) => m.role === 'user')?.content || '';

  try {
    const res = await requestChat(
      cfg,
      {
        model: helperModel(cfg),
        stream: false,
        temperature: 0,
        max_tokens: 220,
        messages: [
          {
            role: 'system',
            content:
              '你是搜索关键词生成器。根据对话最后一条用户消息，生成 1-3 条最适合搜索引擎的查询词：' +
              '中文优先，关键词具体（含主体、时间、限定词），不要整句复制，不要解释。' +
              '只输出 JSON，格式：{"queries":["...","..."]}',
          },
          { role: 'user', content: `对话上下文：\n${recent}\n\n请为最后一条用户消息生成查询词。` },
        ],
      },
      { signal, timeout: 30000 }
    );
    const json = await res.json();
    const text = json?.choices?.[0]?.message?.content || '';
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      const obj = JSON.parse(m[0]);
      const qs = (Array.isArray(obj.queries) ? obj.queries : [])
        .filter((q) => typeof q === 'string' && q.trim())
        .map((q) => q.trim())
        .slice(0, 3);
      if (qs.length) return qs;
    }
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
  }
  const fallback = String(lastUser).replace(/\s+/g, ' ').trim().slice(0, 60);
  return fallback ? [fallback] : [];
}

function sseHead(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
}

/* ---------------- 两阶段生成：准备（思考 / 工具）→ 回答 ---------------- */

const MAX_PREPARE_ROUNDS = 5;

const PREPARE_PROMPT = [
  '【准备阶段】',
  '你在正式回答前先做准备工作，最终答复会在下一阶段展示给用户。',
  '需要最新信息、事实核验或外部资料时，调用 web_search；需要深入阅读某个页面时，调用 fetch_page。',
  '可以多轮检索和思考，并自行判断资料是否足够；资料足够后直接给出最终答复，不要在答复里复述工具调用细节。',
].join('\n');

const ANSWER_PROMPT = [
  '【回答阶段】',
  '准备结束。请基于以上思考与工具结果，直接给用户最终答复。',
  '不要提及准备阶段、内部思考或工具调用；引用联网资料时在句末标注 [编号]。',
].join('\n');

const WEB_SEARCH_TOOL = {
  type: 'function',
  function: {
    name: 'web_search',
    description: '联网搜索。返回带编号的来源、摘要与正文摘录；需要最新信息、事实核验或外部资料时使用。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索引擎查询词，尽量具体' },
      },
      required: ['query'],
    },
  },
};

const FETCH_PAGE_TOOL = {
  type: 'function',
  function: {
    name: 'fetch_page',
    description: '读取指定网页的正文，用于深入阅读 web_search 返回的来源。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要读取的网页地址（http/https）' },
      },
      required: ['url'],
    },
  },
};

function parseToolArgs(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function toolTitle(name, args) {
  if (name === 'web_search') {
    const q = String(args?.query || '').trim().slice(0, 80);
    return `联网搜索：${q || '…'}`;
  }
  if (name === 'fetch_page') return `读取网页：${hostOf(args?.url) || args?.url || '…'}`;
  return `工具：${name || '未知'}`;
}

/** 执行一次流式补全，收集正文 / 推理 / 工具调用 */
async function runRound(chatCfg, payload, signal, handlers = {}) {
  const contentParts = [];
  const reasoningParts = [];
  const slots = [];
  let usage = null;

  await streamCompletion(chatCfg, payload, signal, (evt) => {
    const delta = evt?.choices?.[0]?.delta || {};
    if (delta.reasoning_content) {
      reasoningParts.push(delta.reasoning_content);
      handlers.onReasoning?.(delta.reasoning_content);
    }
    if (delta.content) {
      contentParts.push(delta.content);
      handlers.onContent?.(delta.content);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const part of delta.tool_calls) {
        const index = Number.isInteger(part.index) ? part.index : slots.length;
        const slot = slots[index] || (slots[index] = { id: '', name: '', arguments: '' });
        if (part.id) slot.id = part.id;
        const fn = part.function || {};
        if (fn.name) slot.name = fn.name;
        if (typeof fn.arguments === 'string') slot.arguments += fn.arguments;
        else if (fn.arguments && typeof fn.arguments === 'object') slot.arguments = JSON.stringify(fn.arguments);
      }
    }
    if (evt?.usage) usage = evt.usage;
  });

  const toolCalls = slots
    .filter(Boolean)
    .map((slot, i) => ({
      id: slot.id || `call_${Date.now().toString(36)}_${i}`,
      name: slot.name,
      args: parseToolArgs(slot.arguments),
      raw: slot.arguments,
    }))
    .filter((c) => c.name);

  return { content: contentParts.join(''), reasoning: reasoningParts.join(''), toolCalls, usage };
}

/** 合并来源并按全局顺序重新编号 */
function mergeSourceRefs(all, incoming) {
  const byUrl = new Map(all.map((s) => [s.url, s]));
  const added = [];
  for (const src of incoming || []) {
    if (!src?.url) continue;
    const exist = byUrl.get(src.url);
    if (exist) {
      if (!exist.text && src.text) exist.text = src.text;
      continue;
    }
    const item = { ...src, id: all.length + 1 };
    all.push(item);
    byUrl.set(item.url, item);
    added.push(item);
  }
  return added;
}

function buildSearchContext(label, added) {
  if (!added.length) return `【联网搜索】关键词：${label}\n没有新的结果（与已有资料重复）。`;
  const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
  let budget = 12000;
  const blocks = [`【联网搜索结果】关键词：${label}；检索时间：${stamp}`];
  for (const s of added) {
    if (budget <= 0) break;
    let block = `\n[${s.id}] ${s.title}\n链接：${s.url}\n`;
    if (s.snippet) block += `摘要：${s.snippet}\n`;
    if (s.text) {
      const room = Math.max(0, Math.min(4000, budget));
      const excerpt = s.text.slice(0, room);
      block += `正文摘录：${excerpt}\n`;
      budget -= excerpt.length;
    }
    budget -= 150;
    blocks.push(block);
  }
  blocks.push('\n引用以上资料时请在句末标注对应编号，如 [1][2]。');
  return blocks.join('');
}

async function executeTool(call, { cfg, signal, allSources }) {
  const args = call.args || {};
  if (call.name === 'web_search') {
    const query = String(args.query || args.q || '').trim();
    if (!query) return { ok: false, summary: '缺少搜索关键词', content: '错误：缺少 query 参数。' };
    const bundle = await searchWeb([query], {
      results: cfg.searchResults,
      pages: cfg.searchPages,
      signal,
    });
    if (!bundle.sources.length) {
      return { ok: false, summary: '没有找到结果', content: `【联网搜索】关键词：${query}\n没有找到结果。` };
    }
    const added = mergeSourceRefs(allSources, bundle.sources);
    return {
      ok: true,
      summary: `找到 ${bundle.sources.length} 条来源${added.length < bundle.sources.length ? '（部分与已有资料重复）' : ''}`,
      content: buildSearchContext(query, added),
      sources: allSources.slice(),
    };
  }
  if (call.name === 'fetch_page') {
    const url = String(args.url || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, summary: 'URL 无效', content: '错误：需要 http/https 网页地址。' };
    }
    const page = await pageText(url, { signal, timeout: 12000 });
    const text = String(page.text || '').slice(0, 6000);
    if (!text) return { ok: false, summary: '没有可读取的正文', content: '错误：页面没有可读取的正文。' };
    return {
      ok: true,
      summary: `已读取 ${text.length} 字`,
      content: `【网页内容】\n标题：${page.title || hostOf(url)}\n链接：${url}\n\n${text}`,
    };
  }
  return { ok: false, summary: '未知工具', content: `错误：未知工具 ${call.name}` };
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const e = new Error('aborted');
    e.name = 'AbortError';
    throw e;
  }
}

/**
 * 两阶段生成：
 * 1. 准备阶段：多轮「思考 + 工具调用」，推理内容按真实时序逐条推送到思考段，正文不展示；
 * 2. 回答阶段：把最终正文推送到正文段。
 */
async function runAgent({ cfg, history, webSearch, send, signal }) {
  const hasImages = history.some((m) => m.images && m.images.length);
  const model = hasImages ? cfg.visionModel || cfg.model : cfg.model;
  const chatCfg = hasImages && cfg.visionBaseUrl ? { ...cfg, baseUrl: cfg.visionBaseUrl } : cfg;

  const system = buildSystemPrompt(cfg);
  const baseMessages = [];
  if (system) baseMessages.push({ role: 'system', content: system });
  baseMessages.push(...history.map(toApiMessage));

  const messages = baseMessages.slice();
  const extras = [];
  const pushExtra = (m) => {
    messages.push(m);
    extras.push(m);
  };
  const allSources = [];
  let stepSeq = 0;

  const emitStep = (step) => send({ type: 'step', step: { ...step } });
  const makeStep = (kind, extra = {}) => {
    const step = { id: `st${++stepSeq}`, kind, state: 'running', ...extra };
    emitStep(step);
    return step;
  };
  const updateStep = (step, patch = {}) => {
    Object.assign(step, patch);
    emitStep(step);
  };

  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const addUsage = (u) => {
    if (!u) return;
    usage.prompt_tokens += Number(u.prompt_tokens) || 0;
    usage.completion_tokens += Number(u.completion_tokens) || 0;
    usage.total_tokens += Number(u.total_tokens) || 0;
  };

  send({ type: 'model', model });
  send({ type: 'phase', phase: 'prepare' });
  send({ type: 'status', text: '准备中…' });

  const supportsTools = !/reasoner/i.test(String(model));
  let tools = webSearch && supportsTools ? [WEB_SEARCH_TOOL, FETCH_PAGE_TOOL] : [];
  if (tools.length) {
    messages.splice(system ? 1 : 0, 0, { role: 'system', content: PREPARE_PROMPT });
  }

  /** 模型不支持工具调用时，用内置检索兜底 */
  const builtinSearch = async () => {
    send({ type: 'status', text: '分析搜索关键词…' });
    let queries = [];
    try {
      queries = await planQueries(cfg, history, signal);
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
    }
    if (!queries.length) return;
    const step = makeStep('tool', {
      name: 'web_search',
      title: `联网搜索：${queries.join(' · ')}`,
      args: { query: queries.join(' · ') },
    });
    try {
      const bundle = await searchWeb(queries, {
        results: cfg.searchResults,
        pages: cfg.searchPages,
        signal,
      });
      const added = mergeSourceRefs(allSources, bundle.sources);
      if (allSources.length) send({ type: 'sources', sources: allSources.slice() });
      updateStep(step, {
        state: bundle.sources.length ? 'done' : 'error',
        ok: bundle.sources.length > 0,
        summary: bundle.sources.length ? `找到 ${bundle.sources.length} 条来源` : '没有找到结果',
      });
      const ctx = { role: 'system', content: buildSearchContext(queries.join(' · '), added) };
      pushExtra(ctx);
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      updateStep(step, { state: 'error', ok: false, summary: '搜索失败' });
      pushExtra({ role: 'system', content: `【联网搜索】搜索失败：${e.message || e}` });
    }
  };

  if (webSearch && !tools.length) await builtinSearch();

  let answered = false;
  const flushAnswer = async (text) => {
    if (!text) return;
    send({ type: 'phase', phase: 'answer' });
    send({ type: 'status', text: '' });
    for (let i = 0; i < text.length; i += 160) {
      throwIfAborted(signal);
      send({ type: 'delta', text: text.slice(i, i + 160) });
      if (text.length > 400) await sleep(6);
    }
    answered = true;
  };

  for (let round = 1; round <= MAX_PREPARE_ROUNDS; round++) {
    const think = makeStep('think', { text: '' });
    const payload = {
      model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      temperature: cfg.temperature,
      max_tokens: cfg.maxTokens,
    };
    if (tools.length) {
      payload.tools = tools;
      payload.tool_choice = 'auto';
    }

    let result;
    try {
      result = await runRound(chatCfg, payload, signal, {
        onReasoning: (t) => {
          think.text = (think.text || '') + t;
          send({ type: 'step-delta', id: think.id, text: t });
        },
      });
    } catch (e) {
      // 部分模型 / 兼容接口不支持 tools：降级为内置检索后重试
      const unsupported =
        tools.length && e instanceof ApiError && (e.status === 400 || /tool|function/i.test(e.message || ''));
      if (unsupported) {
        updateStep(think, {
          state: 'error',
          text: `${think.text || ''}${think.text ? '\n\n' : ''}（当前模型不支持工具调用，已切换为内置检索）`,
        });
        tools = [];
        const prepIdx = messages.findIndex((m) => m.role === 'system' && m.content === PREPARE_PROMPT);
        if (prepIdx >= 0) messages.splice(prepIdx, 1);
        if (webSearch) await builtinSearch();
        continue;
      }
      throw e;
    }

    addUsage(result.usage);

    if (result.content && result.toolCalls.length) {
      // 与工具调用同一轮的正文属于过程性说明，归入思考段
      think.text = `${think.text || ''}${think.text ? '\n\n' : ''}${result.content}`;
    }
    updateStep(think, { state: 'done' });

    if (!result.toolCalls.length) {
      // 最后一轮：正文先缓存，等准备阶段结束再进入回答段
      await flushAnswer(result.content || '');
      break;
    }

    pushExtra({
      role: 'assistant',
      content: result.content || '',
      tool_calls: result.toolCalls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: c.raw || JSON.stringify(c.args) },
      })),
    });

    for (const call of result.toolCalls) {
      const step = makeStep('tool', {
        name: call.name,
        title: toolTitle(call.name, call.args),
        args: call.args,
      });
      let out;
      try {
        out = await executeTool(call, { cfg, signal, allSources });
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
        out = { ok: false, summary: '执行失败', content: `工具执行失败：${e.message || e}` };
      }
      if (out.sources) send({ type: 'sources', sources: out.sources });
      updateStep(step, { state: out.ok ? 'done' : 'error', ok: out.ok, summary: out.summary });
      pushExtra({ role: 'tool', tool_call_id: call.id, content: out.content });
    }
  }

  if (!answered) {
    // 准备轮次用尽或最终轮没有正文：单独调用一次回答阶段
    const answerMessages = baseMessages.slice();
    answerMessages.splice(system ? 1 : 0, 0, { role: 'system', content: ANSWER_PROMPT });
    answerMessages.push(...extras);

    const think = makeStep('think', { text: '' });
    send({ type: 'status', text: '整理答案…' });
    let switched = false;
    const payload = {
      model,
      messages: answerMessages,
      stream: true,
      stream_options: { include_usage: true },
      temperature: cfg.temperature,
      max_tokens: cfg.maxTokens,
    };

    const result = await runRound(chatCfg, payload, signal, {
      onReasoning: (t) => {
        think.text = (think.text || '') + t;
        send({ type: 'step-delta', id: think.id, text: t });
      },
      onContent: (t) => {
        if (!switched) {
          switched = true;
          send({ type: 'phase', phase: 'answer' });
          send({ type: 'status', text: '' });
          updateStep(think, { state: 'done' });
        }
        send({ type: 'delta', text: t });
      },
    });
    addUsage(result.usage);
    if (!switched) {
      updateStep(think, { state: 'done' });
      await flushAnswer(result.content || '');
    } else {
      answered = true;
    }
  }

  send({ type: 'usage', usage });
  send({ type: 'done' });
}

async function mockRun(send) {
  const sleepStep = async (ms) => sleep(ms);
  send({ type: 'model', model: 'mock-model' });
  send({ type: 'phase', phase: 'prepare' });
  send({ type: 'status', text: '准备中…' });

  const think1 = { id: 'mock-1', kind: 'think', state: 'running', text: '' };
  send({ type: 'step', step: think1 });
  for (const chunk of ['先判断问题类型，', '这是一个演示请求，', '需要一次联网检索来说明工具调用。']) {
    think1.text += chunk;
    send({ type: 'step-delta', id: think1.id, text: chunk });
    await sleepStep(140);
  }
  send({ type: 'step', step: { ...think1, state: 'done' } });

  const tool = {
    id: 'mock-2',
    kind: 'tool',
    name: 'web_search',
    title: '联网搜索：SiloLite 演示',
    state: 'running',
    args: { query: 'SiloLite 演示' },
  };
  send({ type: 'step', step: tool });
  await sleepStep(500);
  const sources = [
    {
      id: 1,
      title: 'SiloLite 示例资料',
      url: 'https://example.com/silolite',
      host: 'example.com',
      snippet: '这是模拟模式返回的示例来源。',
    },
  ];
  send({ type: 'sources', sources });
  send({ type: 'step', step: { ...tool, state: 'done', ok: true, summary: '找到 1 条来源' } });

  const think2 = { id: 'mock-3', kind: 'think', state: 'running', text: '' };
  send({ type: 'step', step: think2 });
  for (const chunk of ['资料已经足够，', '接下来组织最终回答。']) {
    think2.text += chunk;
    send({ type: 'step-delta', id: think2.id, text: chunk });
    await sleepStep(120);
  }
  send({ type: 'step', step: { ...think2, state: 'done' } });

  send({ type: 'phase', phase: 'answer' });
  send({ type: 'status', text: '' });
  const parts = [
    '（模拟模式：未调用真实 API）\n\n你好！我是 **SiloLite**。\n\n',
    '- 准备阶段的思考与工具调用会按真实时序显示在思考段\n',
    '- 正文只在回答阶段流式输出\n\n',
    '```python\ndef hello(name: str) -> str:\n    return f"你好，{name}！"\n\nprint(hello("SiloLite"))\n```\n\n',
    '| 功能 | 状态 |\n| --- | --- |\n| 多轮思考 | ✓ |\n| 工具调用 | ✓ |\n| 流式回答 | ✓ |\n',
  ];
  for (const p of parts) {
    send({ type: 'delta', text: p });
    await sleep(70);
  }
  send({ type: 'usage', usage: { prompt_tokens: 120, completion_tokens: 88, total_tokens: 208 } });
  send({ type: 'done' });
}

/** POST /api/chat —— SSE 流 */
async function handleChat(req, res, body) {
  const cfg = getConfig();
  const controller = new AbortController();
  const onClose = () => controller.abort();
  res.on('close', onClose);
  res.on('error', () => {});
  sseHead(res);

  const send = (obj) => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
    } catch {}
  };
  const end = () => {
    if (!res.writableEnded) {
      try {
        res.end();
      } catch {}
    }
  };

  try {
    if (MOCK) {
      await mockRun(send);
      return end();
    }
    if (!cfg.apiKey) {
      send({ type: 'error', code: 'NO_KEY', message: '未配置 API Key' });
      return end();
    }

    const raw = Array.isArray(body?.messages) ? body.messages : [];
    const history = [];
    for (const m of raw) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
      const text = typeof m.content === 'string' ? m.content : '';
      const images =
        m.role === 'user' && Array.isArray(m.images)
          ? m.images.map(resolveImageRef).filter(Boolean).slice(0, MAX_IMAGES)
          : [];
      if (!text.trim() && !images.length) continue;
      history.push({ role: m.role, content: text, images });
    }
    if (!history.length || history[history.length - 1].role !== 'user') {
      send({ type: 'error', message: '请求格式有误' });
      return end();
    }

    await runAgent({
      cfg,
      history,
      webSearch: !!body?.webSearch,
      send,
      signal: controller.signal,
    });
  } catch (e) {
    if (e?.name === 'AbortError') {
      send({ type: 'done', aborted: true });
    } else {
      console.error('[chat]', e?.message || e);
      send({ type: 'error', message: friendlyError(e) });
    }
  } finally {
    res.off('close', onClose);
    end();
  }
}

/** POST /api/title */
async function handleTitle(req, res, body) {
  const cfg = getConfig();
  if (!cfg.apiKey) return json(res, 200, { title: '' });
  try {
    const turns = (Array.isArray(body?.messages) ? body.messages : []).slice(-2);
    const res2 = await requestChat(
      cfg,
      {
        model: helperModel(cfg),
        stream: false,
        temperature: 0.3,
        max_tokens: 40,
        messages: [
          {
            role: 'system',
            content: '用不超过 14 个汉字给这段对话起一个标题，直接输出标题，不要引号、标点和解释。',
          },
          ...turns.map((m) => ({ role: m.role, content: String(m.content).slice(0, 800) })),
        ],
      },
      { timeout: 25000 }
    );
    const j = await res2.json();
    let title = (j?.choices?.[0]?.message?.content || '').trim().replace(/^["'「『]|["'」』]$/g, '');
    title = title.replace(/\s+/g, ' ').slice(0, 20);
    json(res, 200, { title });
  } catch (e) {
    json(res, 200, { title: '' });
  }
}

/** GET /api/chats */
function handleGetChats(req, res) {
  json(res, 200, { chats: readChats() });
}

/** POST /api/chats —— 整体保存对话（图片 data URL 会自动落盘并替换成文件 id） */
function handleSaveChats(req, res, body) {
  try {
    const chats = Array.isArray(body?.chats) ? body.chats : [];
    json(res, 200, { ok: true, chats: writeChats(chats) });
  } catch (e) {
    json(res, 500, { error: `保存失败：${e.message || e}` });
  }
}

/** POST /api/images —— 上传一张内嵌图片，返回磁盘文件名 */
function handleUploadImage(req, res, body) {
  const id = saveImageDataUrl(body?.dataUrl);
  if (!id) return json(res, 400, { error: '图片格式无效或体积过大' });
  json(res, 200, { id });
}

/** GET /api/models */
async function handleModels(req, res) {
  const cfg = getConfig();
  if (!cfg.apiKey) return json(res, 400, { error: '请先配置 API Key' });
  try {
    const r = await fetch(apiUrl(cfg.baseUrl, '/models'), {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new ApiError(r.status, await r.text());
    const j = await r.json();
    const models = (j?.data || []).map((m) => m.id).filter(Boolean);
    json(res, 200, { models });
  } catch (e) {
    json(res, 500, { error: friendlyError(e) });
  }
}

/** POST /api/search —— 设置里的搜索自测 */
async function handleSearch(req, res, body) {
  const cfg = getConfig();
  const query = String(body?.query || '').trim();
  if (!query) return json(res, 400, { error: '缺少 query' });
  try {
    const bundle = await searchWeb([query], {
      results: cfg.searchResults,
      pages: Math.min(1, cfg.searchPages),
    });
    json(res, 200, { queries: bundle.queries, sources: bundle.sources, context: bundle.context.slice(0, 2000) });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
}

function json(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length });
  res.end(buf);
}

module.exports = {
  handleChat,
  handleTitle,
  handleModels,
  handleSearch,
  handleGetChats,
  handleSaveChats,
  handleUploadImage,
  json,
  friendlyError,
};
