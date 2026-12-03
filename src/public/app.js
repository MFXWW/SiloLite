'use strict';

/* =========================================================
 * SiloLite 渲染进程
 * 纯原生 DOM，无框架、无构建步骤 —— 首屏与流式渲染都走最短路径
 * ========================================================= */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const K_CHATS = 'silolite.chats.v1';
  const K_ACTIVE = 'silolite.active.v1';
  const K_UI = 'silolite.ui.v1';

  const MODEL_FAST = 'deepseek-flash';

  const state = {
    chats: [],
    activeId: null,
    config: null,
    stream: null,
    attachments: [],
    images: [],
    sending: false,
    filter: '',
    webSearch: false,
  };

  /* ---------------- 持久化（对话/图片落盘，由本地服务负责） ---------------- */

  let saveTimer = 0;
  let chatsSaving = false;
  let chatsPending = false;

  async function pushChats() {
    if (chatsSaving) {
      chatsPending = true;
      return;
    }
    chatsSaving = true;
    try {
      const res = await fetch('/api/chats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chats: state.chats }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      toast('对话保存失败（本地服务未响应）', 'error');
    } finally {
      chatsSaving = false;
      if (chatsPending) {
        chatsPending = false;
        pushChats();
      }
    }
  }

  function persistChats(immediate = false) {
    clearTimeout(saveTimer);
    try {
      localStorage.setItem(K_ACTIVE, state.activeId || '');
    } catch {}
    if (immediate) pushChats();
    else saveTimer = setTimeout(pushChats, 320);
  }

  function persistUi() {
    try {
      localStorage.setItem(
        K_UI,
        JSON.stringify({
          theme: document.documentElement.dataset.theme,
          sidebar: !$('#app').classList.contains('sidebar-hidden'),
          webSearch: state.webSearch,
        })
      );
    } catch {}
  }

  function loadUi() {
    let ui = {};
    try {
      ui = JSON.parse(localStorage.getItem(K_UI) || '{}');
    } catch {}
    const theme = ui.theme || (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.dataset.theme = theme;
    if (ui.sidebar === false || window.innerWidth < 760) $('#app').classList.add('sidebar-hidden');
    state.webSearch = !!ui.webSearch;
  }

  function normalizeChats(chats) {
    const list = Array.isArray(chats) ? chats.filter((c) => c && Array.isArray(c.messages)) : [];
    // 上次异常退出可能留下“流式中”消息，这里归一化，避免界面一直显示“正在思考…”
    for (const c of list) {
      for (const m of c.messages) {
        if (!m || m.role !== 'assistant') continue;
        if (m.status === 'streaming') m.status = 'stopped';
        // 兼容旧数据：单个 reasoning 字符串迁移为一条思考步骤
        if (!Array.isArray(m.steps)) {
          m.steps = m.reasoning
            ? [{ id: 'legacy', kind: 'think', state: 'done', title: '思考过程', text: m.reasoning }]
            : [];
        }
        for (const s of m.steps) {
          if (s && s.state === 'running') s.state = 'stopped';
        }
        if (m.phase === 'prepare') m.phase = 'done';
      }
    }
    return list;
  }

  async function loadChats() {
    let local = [];
    try {
      local = JSON.parse(localStorage.getItem(K_CHATS) || '[]');
      if (!Array.isArray(local)) local = [];
    } catch {
      local = [];
    }

    let chats = [];
    let serverOk = false;
    try {
      const res = await fetch('/api/chats');
      if (res.ok) {
        const j = await res.json();
        chats = Array.isArray(j?.chats) ? j.chats : [];
        serverOk = true;
      }
    } catch {}

    // 旧版本把对话存在 localStorage：首次启动时迁移到磁盘，之后不再使用 localStorage
    if (serverOk && !chats.length && local.length) {
      try {
        const res = await fetch('/api/chats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chats: local }),
        });
        const j = await res.json();
        if (Array.isArray(j?.chats)) chats = j.chats;
      } catch {}
      if (chats.length) toast(`已迁移 ${chats.length} 段对话到本地磁盘`, 'ok');
    }
    if (serverOk) {
      try {
        localStorage.removeItem(K_CHATS);
      } catch {}
    } else if (!chats.length) {
      chats = local; // 服务未启动时退化为内存副本，避免白屏
    }

    state.chats = normalizeChats(chats);
    state.activeId = localStorage.getItem(K_ACTIVE) || null;
    if (!state.chats.some((c) => c.id === state.activeId)) state.activeId = state.chats[0]?.id || null;
  }

  /* ---------------- Markdown ---------------- */

  if (window.marked) {
    try {
      marked.setOptions({ gfm: true, breaks: true });
    } catch {}
  }

  function basicMd(text) {
    // 兜底渲染（vendor 缺失时）
    return esc(text).replace(/```([\s\S]*?)```/g, (m) => `<pre><code>${m}</code></pre>`).replace(/\n/g, '<br>');
  }

  /* ---------------- 数学公式（KaTeX） ----------------
   * `\[...\]` / `\(...\)` 会被 Markdown 当转义字符吃掉，所以先在解析前
   * 把公式换成占位符（代码块/行内代码内不动），解析完再替换成 KaTeX HTML。
   */
  const CODE_SPLIT = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|https?:\/\/[^\s<>()]+)/g;
  const MATH_RE = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
  const MATH_HINT = /[\\^_{}=<>+\-*/|]/;

  function looksInlineMath(body) {
    if (!body || /[\u4e00-\u9fa5]/.test(body)) return false;
    if (/^\s|\s$/.test(body)) return false;
    return MATH_HINT.test(body) || !/\s/.test(body);
  }

  function maskMath(text, store) {
    const maskSegment = (seg) =>
      seg.replace(MATH_RE, (m, bracket, paren, displayDollar, inlineDollar) => {
        if (inlineDollar !== undefined && !looksInlineMath(inlineDollar)) return m;
        const expr = bracket ?? paren ?? displayDollar ?? inlineDollar ?? '';
        if (!expr.trim()) return m;
        store.push({ expr, display: bracket !== undefined || displayDollar !== undefined });
        return `@@KATEX_${store.length - 1}@@`;
      });
    return String(text)
      .split(CODE_SPLIT)
      .map((part, i) => (i % 2 ? part : maskSegment(part)))
      .join('');
  }

  function restoreMath(html, store) {
    if (!store.length) return html;
    const hasKatex = window.katex && typeof window.katex.renderToString === 'function';
    return html.replace(/@@KATEX_(\d+)@@/g, (m, i) => {
      const item = store[Number(i)];
      if (!item) return '';
      if (!hasKatex) return item.display ? `$$${esc(item.expr)}$$` : `$${esc(item.expr)}$`;
      try {
        return window.katex.renderToString(item.expr, {
          displayMode: item.display,
          throwOnError: false,
          strict: false,
          trust: false,
        });
      } catch {
        return m;
      }
    });
  }

  function mdHtml(text) {
    if (!text) return '';
    const math = [];
    const prepared = maskMath(text, math);
    let html;
    try {
      html = window.marked ? marked.parse(prepared) : basicMd(prepared);
    } catch {
      html = basicMd(prepared);
    }
    try {
      html = window.DOMPurify ? DOMPurify.sanitize(html, { ADD_ATTR: ['target', 'rel'] }) : html;
    } catch {}
    return restoreMath(html, math);
  }

  // 首屏会一次性构建很多消息：代码高亮放空闲帧分批做，思考文本等展开再渲染，
  // 避免几十个代码块/长思考同步处理把首批画面拖后。
  const hlQueue = [];
  let hlScheduled = false;

  function highlightNow(code) {
    try {
      hljs.highlightElement(code);
      code.dataset.hl = '1';
    } catch {}
  }

  function scheduleHighlight() {
    if (hlScheduled) return;
    hlScheduled = true;
    const run = () => {
      hlScheduled = false;
      const started = performance.now();
      while (hlQueue.length) {
        const code = hlQueue.shift();
        if (!code || !code.isConnected || code.dataset.hl) continue;
        highlightNow(code);
        if (performance.now() - started > 8) break; // 每帧最多 8ms，保证滚动/输入流畅
      }
      if (hlQueue.length) scheduleHighlight();
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 600 });
    else setTimeout(run, 0);
  }

  function enhanceCode(root, deferHighlight = false) {
    $$('pre', root).forEach((pre) => {
      if (pre.closest('.code-card')) return;
      const code = pre.querySelector('code');
      let lang = '';
      if (code) {
        const cls = Array.from(code.classList).find((c) => c.startsWith('language-'));
        if (cls) lang = cls.slice(9);
        if (window.hljs && !code.dataset.hl) {
          if (deferHighlight) {
            hlQueue.push(code);
            scheduleHighlight();
          } else {
            highlightNow(code);
          }
        }
      }
      const card = document.createElement('div');
      card.className = 'code-card';
      pre.parentNode.insertBefore(card, pre);
      const head = document.createElement('div');
      head.className = 'code-head';
      head.innerHTML = `<span>${esc(lang || 'code')}</span><button type="button" class="copy-code">复制</button>`;
      card.appendChild(head);
      card.appendChild(pre);
    });
  }

  /* ---------------- 渲染 ---------------- */

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  function activeChat() {
    return state.chats.find((c) => c.id === state.activeId) || null;
  }

  function createChat() {
    const chat = {
      id: uid(),
      title: '新对话',
      autoTitle: true,
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.chats.unshift(chat);
    state.activeId = chat.id;
    persistChats(true);
    return chat;
  }

  function titleFrom(text) {
    const t = String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[📎*#>`]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return (t || '新对话').slice(0, 24);
  }

  function renderChatList() {
    const box = $('#chatList');
    const q = state.filter.trim().toLowerCase();
    const list = state.chats
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .filter((c) => {
        if (!q) return true;
        if ((c.title || '').toLowerCase().includes(q)) return true;
        return c.messages.some((m) => (m.content || '').toLowerCase().includes(q));
      });
    box.innerHTML = '';
    if (!list.length) {
      const d = document.createElement('div');
      d.className = 'chat-empty';
      d.textContent = q ? '无匹配' : '暂无对话';
      box.appendChild(d);
      return;
    }
    for (const c of list) {
      const item = document.createElement('div');
      item.className = 'chat-item' + (c.id === state.activeId ? ' active' : '');
      item.dataset.id = c.id;
      item.innerHTML = `<span class="t">${esc(c.title || '新对话')}</span><button class="del" title="删除">✕</button>`;
      item.addEventListener('click', (e) => {
        if (e.target.closest('.del')) {
          deleteChat(c.id);
          return;
        }
        if (state.stream) return toast('当前回答未结束');
        state.activeId = c.id;
        persistChats(true);
        renderChatList();
        renderMessages();
        updateHeader();
        scrollToBottom(false);
      });
      box.appendChild(item);
    }
  }

  function deleteChat(id) {
    const idx = state.chats.findIndex((c) => c.id === id);
    if (idx < 0) return;
    if (state.stream && state.stream.chat.id === id) stopStream();
    state.chats.splice(idx, 1);
    if (state.activeId === id) state.activeId = state.chats[0]?.id || null;
    persistChats(true);
    renderChatList();
    renderMessages();
    updateHeader();
  }

  function updateHeader() {
    const chat = activeChat();
    const title = chat?.title || '新对话';
    $('#chatTitle').textContent = title;
    const n = chat?.messages.length || 0;
    $('#chatSub').textContent = n ? `${n} 条消息` : '';
    document.title = title === '新对话' ? 'SiloLite' : `${title} · SiloLite`;
  }

  function renderModelInfo() {
    const cur = state.config?.model || MODEL_FAST;
    const label = $('#modelLabel');
    if (label) label.textContent = cur;
    updateHeader();
  }

  /* ---------------- 思考步骤 / 来源 ---------------- */

  function sourcesHtml(sources) {
    return (
      `<div class="sources-title">来源</div>` +
      sources
        .map(
          (s) =>
            `<a class="src" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(
              s.title
            )}"><span class="idx">${s.id}</span><span class="src-title">${esc(s.title)}</span><span class="src-host">${esc(
              s.host || hostOf(s.url)
            )}</span></a>`
        )
        .join('')
    );
  }

  function visibleSteps(steps) {
    return (steps || []).filter((s) => s.kind === 'tool' || (s.text && String(s.text).trim()));
  }

  function stepsHtml(steps) {
    return visibleSteps(steps)
      .map((s) => {
        if (s.kind === 'tool') {
          const stateText = s.state === 'running' ? '进行中…' : s.ok === false || s.state === 'error' ? '失败' : '完成';
          return `<div class="think-step tool ${esc(s.state || '')}">
            <div class="tool-line">
              <span class="tool-dot"></span>
              <span class="tool-title">${esc(s.title || s.name || '工具调用')}</span>
              <span class="tool-state">${stateText}</span>
            </div>
            ${s.summary ? `<div class="tool-summary">${esc(s.summary)}</div>` : ''}
          </div>`;
        }
        const text = s.text || '';
        return `<div class="think-step think ${esc(s.state || '')}">
          <div class="think-text md">${mdHtml(text)}</div>
        </div>`;
      })
      .join('');
  }

  function thinkMetaText(steps, phase) {
    return phase === 'prepare' && visibleSteps(steps).length ? '准备中…' : '';
  }

  function upsertStep(asst, patch) {
    if (!Array.isArray(asst.steps)) asst.steps = [];
    const idx = asst.steps.findIndex((s) => s.id === patch.id);
    if (idx >= 0) asst.steps[idx] = { ...asst.steps[idx], ...patch };
    else asst.steps.push({ ...patch });
  }

  function buildMessageEl(m, opts = {}) {
    const el = document.createElement('div');
    el.dataset.id = m.id;

    if (m.role === 'user') {
      el.className = 'msg msg-user';
      el.innerHTML = `<div class="body">
          <div class="bubble"></div>
          <div class="acts">
            <button data-act="edit">编辑</button>
            <button data-act="copy">复制</button>
            <button data-act="del">删除</button>
          </div>
        </div>`;
      const bubble = el.querySelector('.bubble');
      if (m.content) {
        const t = document.createElement('div');
        t.className = 'bubble-text';
        t.textContent = m.content;
        bubble.appendChild(t);
      }
      if (m.images?.length) {
        const grid = document.createElement('div');
        grid.className = 'bubble-imgs';
        m.images.forEach((src, i) => {
          const im = document.createElement('img');
          im.src = imageSrc(src);
          im.alt = `图片 ${i + 1}`;
          im.loading = 'lazy';
          im.addEventListener('click', () => openImageViewer(imageSrc(src)));
          grid.appendChild(im);
        });
        bubble.appendChild(grid);
      }
      return el;
    }

    const steps = Array.isArray(m.steps) ? m.steps : [];
    const hasSteps = visibleSteps(steps).length > 0;
    const preparing = m.status === 'streaming' && m.phase === 'prepare';
    el.className = 'msg msg-assistant' + (m.status === 'streaming' ? ' streaming' : '') + (preparing ? ' preparing' : '');
    el.innerHTML = `<div class="avatar">◆</div>
      <div class="body">
        <div class="head">
          <span class="who">SiloLite</span>
          <span class="model-tag">${esc(m.model || '')}</span>
          <span class="time">${esc(fmtTime(m.ts))}</span>
        </div>
        <details class="think" ${hasSteps ? '' : 'hidden'} ${preparing ? 'open' : ''}>
          <summary><span class="think-label">思考过程</span><span class="think-meta"></span></summary>
          <div class="think-body"></div>
        </details>
        <div class="content md"></div>
        <div class="sources" hidden></div>
        <div class="msg-error" hidden></div>
        <div class="foot">
          <span class="meta"></span>
          <div class="acts">
            <button data-act="copy">复制</button>
            <button data-act="regen">重新生成</button>
            <button data-act="del">删除</button>
          </div>
        </div>
      </div>`;

    const content = el.querySelector('.content');
    content.innerHTML = mdHtml(m.content || '');
    if (m.status !== 'streaming') enhanceCode(content, !!opts.deferHeavy);

    if (hasSteps) {
      const box = el.querySelector('.think');
      box.hidden = false;
      box.querySelector('.think-meta').textContent = thinkMetaText(steps, m.phase);
      const body = box.querySelector('.think-body');
      if (m.status === 'streaming') {
        body.innerHTML = stepsHtml(steps);
      } else {
        // 折叠状态不渲染思考正文（往往很长），首次展开时再填
        body.dataset.lazy = '1';
        box.addEventListener('toggle', () => {
          if (!box.open || !body.dataset.lazy) return;
          body.dataset.lazy = '';
          body.innerHTML = stepsHtml(steps);
        });
      }
    }
    if (m.sources?.length) {
      const sbox = el.querySelector('.sources');
      sbox.hidden = false;
      sbox.innerHTML = sourcesHtml(m.sources);
    }
    if (m.status === 'error') {
      const err = el.querySelector('.msg-error');
      err.hidden = false;
      err.textContent = m.error || '回答失败';
    }
    const meta = el.querySelector('.meta');
    const bits = [];
    if (m.usage?.total_tokens) bits.push(`${m.usage.total_tokens} tokens`);
    if (m.elapsed) bits.push(`${m.elapsed.toFixed(1)}s`);
    if (m.status === 'stopped') bits.push('已停止');
    meta.textContent = bits.join(' · ');
    return el;
  }

  function emptyStateEl() {
    const wrap = document.createElement('div');
    wrap.className = 'empty';
    wrap.innerHTML = `
      <div class="hero-logo">◆</div>
      <h1>SiloLite</h1>
      <p>输入消息开始对话</p>`;
    return wrap;
  }

  // 首屏只渲染最新 N 条，更早的历史等滚到顶部附近再按块补（一次补齐会阻塞首屏）
  const FIRST_RENDER = 10;
  const HISTORY_CHUNK = 10;
  let renderedFrom = 0;
  let renderedChatId = null;

  function renderMessages() {
    const box = $('#messages');
    const chat = activeChat();
    box.innerHTML = '';
    renderedChatId = chat?.id || null;
    if (!chat || !chat.messages.length) {
      renderedFrom = 0;
      box.appendChild(emptyStateEl());
      return;
    }
    const msgs = chat.messages;
    renderedFrom = Math.max(0, msgs.length - FIRST_RENDER);
    const frag = document.createDocumentFragment();
    for (let i = renderedFrom; i < msgs.length; i++) frag.appendChild(buildMessageEl(msgs[i], { deferHeavy: true }));
    box.appendChild(frag);
    fillViewport();
    // 有未渲染的旧消息时先定位到最新，向上滚时才补历史（否则滚不到顶、也没滚动事件）
    if (renderedFrom > 0) scrollToBottom(false);
  }

  function extendHistory() {
    const chat = activeChat();
    if (!chat || chat.id !== renderedChatId || renderedFrom <= 0) return;
    const box = $('#messages');
    const from = Math.max(0, renderedFrom - HISTORY_CHUNK);
    const frag = document.createDocumentFragment();
    for (let i = from; i < renderedFrom; i++) frag.appendChild(buildMessageEl(chat.messages[i], { deferHeavy: true }));
    const prevHeight = box.scrollHeight;
    box.insertBefore(frag, box.firstChild);
    box.scrollTop += box.scrollHeight - prevHeight; // 上方插入时保持视觉位置不动
    renderedFrom = from;
  }

  /** 内容不足一屏时继续补历史，避免“明明有历史却滚不动” */
  function fillViewport() {
    const box = $('#messages');
    let guard = 0;
    while (renderedFrom > 0 && box.scrollHeight <= box.clientHeight + 8 && guard++ < 8) extendHistory();
  }

  function onMessagesScroll() {
    updateScrollBtn();
    if ($('#messages').scrollTop < 200) extendHistory();
  }

  function refreshMessageEl(m) {
    const el = document.querySelector(`.msg[data-id="${m.id}"]`);
    if (!el) return renderMessages();
    el.replaceWith(buildMessageEl(m));
  }

  /* ---------------- 滚动 ---------------- */

  function nearBottom() {
    const box = $('#messages');
    return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  }

  function scrollToBottom(smooth = false) {
    const box = $('#messages');
    if (smooth) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
    else box.scrollTop = box.scrollHeight;
  }

  function updateScrollBtn() {
    $('#scrollBottom').hidden = nearBottom();
  }

  /* ---------------- 流式对话 ---------------- */

  let rafPending = false;
  function scheduleStreamUpdate() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      applyStreamUpdate();
    });
  }

  function applyStreamUpdate() {
    const s = state.stream;
    if (!s) return;
    const el = document.querySelector(`.msg[data-id="${s.asst.id}"]`);
    if (!el) return;
    const stick = nearBottom();
    el.classList.toggle('preparing', s.asst.phase === 'prepare');
    el.querySelector('.content').innerHTML = mdHtml(s.asst.content);
    const steps = s.asst.steps || [];
    const hasSteps = visibleSteps(steps).length > 0;
    const box = el.querySelector('.think');
    box.hidden = !hasSteps;
    if (hasSteps) {
      const body = box.querySelector('.think-body');
      const stickThink = body.scrollHeight - body.scrollTop - body.clientHeight < 48;
      const prevTop = body.scrollTop;
      body.innerHTML = stepsHtml(steps);
      box.querySelector('.think-meta').textContent = thinkMetaText(steps, s.asst.phase);
      body.scrollTop = stickThink ? body.scrollHeight : prevTop;
    }
    if (s.asst.sources?.length) {
      const sbox = el.querySelector('.sources');
      sbox.hidden = false;
      sbox.innerHTML = sourcesHtml(s.asst.sources);
    }
    if (stick) scrollToBottom(false);
  }

  function setHint(text) {
    $('#hint').textContent = text || '';
  }

  function setBusy(busy) {
    $('#btnSend').hidden = busy;
    $('#btnStop').hidden = !busy;
    $('#input').disabled = false;
    updateSendState();
  }

  function updateSendState() {
    const has =
      $('#input').value.trim().length > 0 || state.attachments.length > 0 || state.images.length > 0;
    $('#btnSend').disabled = !has;
  }

  async function runStream(chat, asst, opts = {}) {
    const ctrl = new AbortController();
    state.stream = { ctrl, chat, asst };
    setBusy(true);
    setHint(opts.webSearch ? '准备中…' : '');

    const history = chat.messages
      .filter(
        (m) =>
          m.id !== asst.id &&
          (m.role === 'user' || m.role === 'assistant') &&
          ((m.content && m.content.trim()) || m.images?.length)
      )
      .map((m) => ({
        role: m.role,
        content: m.content || '',
        ...(m.role === 'user' && m.images?.length ? { images: m.images } : {}),
      }));

    const startedAt = performance.now();
    let errorCode = '';

    const onEvent = (ev) => {
      if (!ev || typeof ev !== 'object') return;
      switch (ev.type) {
        case 'status':
          setHint(ev.text || '');
          break;
        case 'model':
          if (ev.model) asst.model = ev.model;
          break;
        case 'phase':
          asst.phase = ev.phase === 'answer' ? 'answer' : 'prepare';
          if (asst.phase === 'answer') {
            setHint('');
            // 准备完毕：思考段自动收起，之后用户可自行展开
            const box = document.querySelector(`.msg[data-id="${asst.id}"] .think`);
            if (box) box.open = false;
          }
          scheduleStreamUpdate();
          break;
        case 'step':
          if (ev.step?.id) upsertStep(asst, ev.step);
          scheduleStreamUpdate();
          break;
        case 'step-delta': {
          const step = (asst.steps || []).find((x) => x.id === ev.id);
          if (step) step.text = (step.text || '') + (ev.text || '');
          scheduleStreamUpdate();
          break;
        }
        case 'tool-result': {
          const step = (asst.steps || []).find((x) => x.id === ev.id);
          if (step) Object.assign(step, { state: ev.state || 'done', ok: ev.ok, summary: ev.summary });
          scheduleStreamUpdate();
          break;
        }
        case 'sources':
          asst.sources = Array.isArray(ev.sources) ? ev.sources : [];
          break;
        case 'reasoning': {
          // 兼容旧版单一思考事件
          let step = (asst.steps || []).find((x) => x.id === 'legacy');
          if (!step) {
            step = { id: 'legacy', kind: 'think', state: 'running', title: '思考过程', text: '' };
            upsertStep(asst, step);
          }
          step.text = (step.text || '') + (ev.text || '');
          scheduleStreamUpdate();
          break;
        }
        case 'delta':
          if (!asst.content && ev.text) setHint('');
          asst.content += ev.text || '';
          scheduleStreamUpdate();
          break;
        case 'usage':
          asst.usage = ev.usage;
          break;
        case 'error': {
          errorCode = ev.code || '';
          const err = new Error(ev.message || '请求失败');
          err.code = ev.code;
          throw err;
        }
        default:
          break;
      }
    };

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: history,
          webSearch: !!opts.webSearch,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) throw new Error(`本地服务异常（HTTP ${res.status}）`);

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of raw.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (!data) continue;
            onEvent(JSON.parse(data));
          }
        }
      }
      asst.status = asst.content ? 'done' : 'stopped';
    } catch (e) {
      if (e?.name === 'AbortError' || ctrl.signal.aborted) {
        asst.status = 'stopped';
      } else {
        asst.status = 'error';
        asst.error = e.message || '请求失败';
        toast(asst.error, 'error');
        if (errorCode === 'NO_KEY') openSettingsInfo();
      }
    } finally {
      asst.elapsed = (performance.now() - startedAt) / 1000;
      asst.phase = asst.status;
      for (const step of asst.steps || []) {
        if (step.state === 'running') step.state = asst.status === 'done' ? 'done' : 'stopped';
      }
      const stick = nearBottom();
      state.stream = null;
      setBusy(false);
      setHint('');
      if (asst.usage?.completion_tokens) asst.tokens = asst.usage.completion_tokens;
      chat.updatedAt = Date.now();
      persistChats(true);
      refreshMessageEl(asst);
      renderChatList();
      updateHeader();
      if (stick) scrollToBottom(false);
      updateSendState();
      if (asst.status === 'done') maybeTitle(chat);
      $('#input').focus();
    }
  }

  async function maybeTitle(chat) {
    if (!chat.autoTitle) return;
    chat.autoTitle = false;
    try {
      const msgs = chat.messages.filter((m) => m.content || m.images?.length).slice(-2);
      const res = await fetch('/api/title', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: msgs.map((m) => ({
            role: m.role,
            content: m.content || (m.images?.length ? `（${m.images.length} 张图片）` : ''),
          })),
        }),
      });
      const j = await res.json();
      if (j?.title) {
        chat.title = j.title;
        chat.updatedAt = Date.now();
        persistChats(true);
        renderChatList();
        if (state.activeId === chat.id) updateHeader();
      }
    } catch {}
  }

  /* ---------------- 发送 ---------------- */

  function langOf(name) {
    const ext = String(name).split('.').pop().toLowerCase();
    const map = {
      js: 'js', mjs: 'js', cjs: 'js', ts: 'ts', tsx: 'tsx', jsx: 'jsx', py: 'python', rb: 'ruby',
      go: 'go', rs: 'rust', java: 'java', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp',
      php: 'php', sh: 'bash', ps1: 'powershell', sql: 'sql', html: 'html', css: 'css', scss: 'scss',
      json: 'json', yml: 'yaml', yaml: 'yaml', md: 'markdown', txt: 'text', csv: 'text', log: 'text',
      xml: 'xml', toml: 'ini', ini: 'ini',
    };
    return map[ext] || 'text';
  }

  async function sendMessage(rawText, opts = {}) {
    if (state.stream) return;
    if (!state.config?.hasApiKey && !opts.force) {
      toast('请先在终端配置 API Key（node tools/silolite-config.js）', 'error');
      openSettingsInfo();
      return;
    }

    const ta = $('#input');
    let text = String(rawText ?? ta.value).trim();
    const atts = state.attachments.slice();
    const pendingImgs = state.images.slice();
    if (!text && !atts.length && !pendingImgs.length) return;
    if (state.sending) return;
    state.sending = true;

    // 图片先上传到本地服务，消息里只保存磁盘文件 id
    let imgs = [];
    try {
      if (pendingImgs.length) {
        setHint('上传图片…');
        for (const img of pendingImgs) imgs.push(await uploadImage(img.dataUrl));
        setHint('');
      }
    } catch (e) {
      setHint('');
      toast(`图片上传失败：${e.message || e}`, 'error');
      return;
    } finally {
      state.sending = false;
    }

    let chat = activeChat();
    if (!chat) chat = createChat();

    let content = text;
    if (atts.length) {
      const blocks = atts.map((a) => `📎 附件：${a.name}\n\`\`\`${langOf(a.name)}\n${a.content}\n\`\`\``);
      content += (content ? '\n\n' : '') + blocks.join('\n\n');
    }

    const userMsg = { id: uid(), role: 'user', content, ts: Date.now(), ...(imgs.length ? { images: imgs } : {}) };
    chat.messages.push(userMsg);
    if (chat.autoTitle) chat.title = titleFrom(text || state.images[0]?.name || atts[0]?.name || '新对话');
    chat.updatedAt = Date.now();

    const asst = {
      id: uid(),
      role: 'assistant',
      content: '',
      steps: [],
      phase: 'prepare',
      sources: [],
      status: 'streaming',
      model: state.config?.model || MODEL_FAST,
      ts: Date.now(),
    };
    chat.messages.push(asst);

    ta.value = '';
    state.attachments = [];
    state.images = [];
    renderAttachments();
    autosize();
    persistChats(true);

    if (state.chats[0] !== chat) {
      state.chats = [chat, ...state.chats.filter((c) => c.id !== chat.id)];
    }
    renderChatList();
    renderMessages();
    updateHeader();
    scrollToBottom(true);

    await runStream(chat, asst, { webSearch: !!opts.webSearch });
  }

  function stopStream() {
    if (state.stream) state.stream.ctrl.abort();
  }

  /* ---------------- 消息操作 ---------------- */

  function copyText(text, btn) {
    const done = () => {
      if (btn) {
        const old = btn.textContent;
        btn.textContent = '已复制';
        setTimeout(() => (btn.textContent = old), 1200);
      } else toast('已复制', 'ok');
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done, () => toast('复制失败', 'error'));
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      done();
    }
  }

  function regenerate(msgId) {
    const chat = activeChat();
    if (!chat || state.stream) return;
    const idx = chat.messages.findIndex((m) => m.id === msgId);
    if (idx < 0) return;
    chat.messages.splice(idx);
    let last = chat.messages[chat.messages.length - 1];
    if (!last || last.role !== 'user') {
      renderMessages();
      return;
    }
    const asst = {
      id: uid(),
      role: 'assistant',
      content: '',
      steps: [],
      phase: 'prepare',
      sources: [],
      status: 'streaming',
      model: state.config?.model || MODEL_FAST,
      ts: Date.now(),
    };
    chat.messages.push(asst);
    chat.updatedAt = Date.now();
    persistChats(true);
    renderMessages();
    scrollToBottom(false);
    runStream(chat, asst, { webSearch: state.webSearch });
  }

  async function editMessage(msgId) {
    const chat = activeChat();
    if (!chat || state.stream) return;
    const idx = chat.messages.findIndex((m) => m.id === msgId);
    if (idx < 0 || chat.messages[idx].role !== 'user') return;
    const m = chat.messages[idx];
    // 先把图片取回内存，再截断该消息之后的上下文（保存时服务端会回收不再引用的图片）
    const imgs = [];
    for (const ref of m.images || []) {
      const dataUrl = await fetchImageDataUrl(ref);
      if (dataUrl) imgs.push({ name: '图片', dataUrl });
    }
    chat.messages.splice(idx);
    chat.updatedAt = Date.now();
    persistChats(true);
    renderMessages();
    const ta = $('#input');
    ta.value = m.content;
    if (imgs.length) {
      state.images = imgs;
      renderAttachments();
    }
    ta.focus();
    autosize();
    updateSendState();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function deleteMessage(msgId) {
    const chat = activeChat();
    if (!chat || state.stream) return;
    const idx = chat.messages.findIndex((m) => m.id === msgId);
    if (idx < 0) return;
    chat.messages.splice(idx, 1);
    chat.updatedAt = Date.now();
    persistChats(true);
    renderMessages();
    renderChatList();
  }

  /* ---------------- 附件 / 图片 ---------------- */

  const MAX_ATTACH = 6;
  const MAX_ATTACH_BYTES = 300 * 1024;
  const MAX_IMAGES = 6;
  const IMG_MAX_EDGE = 1024; // 长边上限，控制体积与 token 消耗
  const IMG_QUALITY = 0.82;
  const IMG_KEEP_BYTES = 700 * 1024;

  function readDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(r.error || new Error('读取失败'));
      r.readAsDataURL(file);
    });
  }

  /** 大图缩放到长边 1024 并转 JPEG，减少上传体积、磁盘占用与 token 消耗 */
  function shrinkImage(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const scale = Math.min(1, IMG_MAX_EDGE / Math.max(w, h));
        if (scale >= 1 && dataUrl.length <= IMG_KEEP_BYTES) return resolve(dataUrl);
        const cw = Math.max(1, Math.round(w * scale));
        const ch = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        // JPEG 没有透明通道，先铺白底，避免透明区域变黑
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        try {
          resolve(canvas.toDataURL('image/jpeg', IMG_QUALITY));
        } catch {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  /** 图片引用既可能是磁盘文件名，也可能是旧数据里的 data URL */
  function imageSrc(ref) {
    return /^data:/i.test(ref) ? ref : `/api/images/${encodeURIComponent(ref)}`;
  }

  async function uploadImage(dataUrl) {
    const res = await fetch('/api/images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.id) throw new Error(j.error || '上传失败');
    return j.id;
  }

  /** 把磁盘图片取回成 data URL（编辑消息重新发送、导出备份时用） */
  async function fetchImageDataUrl(ref) {
    if (/^data:/i.test(ref)) return ref;
    try {
      const res = await fetch(imageSrc(ref));
      if (!res.ok) return '';
      const blob = await res.blob();
      return await new Promise((resolve) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || ''));
        r.onerror = () => resolve('');
        r.readAsDataURL(blob);
      });
    } catch {
      return '';
    }
  }

  async function addImages(fileList) {
    const files = Array.from(fileList || []).filter((f) => /^image\//i.test(f.type || ''));
    if (!files.length) return;
    for (const f of files) {
      if (state.images.length >= MAX_IMAGES) {
        toast(`最多 ${MAX_IMAGES} 张图片`, 'error');
        break;
      }
      try {
        const raw = await readDataUrl(f);
        const dataUrl = await shrinkImage(raw);
        state.images.push({ name: f.name || '粘贴的图片', dataUrl });
      } catch {
        toast(`${f.name || '图片'} 读取失败`, 'error');
      }
    }
    renderAttachments();
  }

  async function addFiles(fileList) {
    const all = Array.from(fileList || []);
    const imgs = all.filter((f) => /^image\//i.test(f.type || ''));
    if (imgs.length) await addImages(imgs);
    const files = all.filter((f) => !/^image\//i.test(f.type || '')).slice(0, MAX_ATTACH);
    for (const f of files) {
      if (state.attachments.length >= MAX_ATTACH) {
        toast(`最多 ${MAX_ATTACH} 个附件`, 'error');
        break;
      }
      if (f.size > MAX_ATTACH_BYTES) {
        toast(`${f.name} 超过 300KB`, 'error');
        continue;
      }
      try {
        const content = await f.text();
        state.attachments.push({ name: f.name, content: content.slice(0, MAX_ATTACH_BYTES) });
      } catch {
        toast(`${f.name} 读取失败`, 'error');
      }
    }
    renderAttachments();
  }

  function renderAttachments() {
    const box = $('#attachments');
    if (!state.images.length && !state.attachments.length) {
      box.hidden = true;
      box.innerHTML = '';
      updateSendState();
      return;
    }
    box.hidden = false;
    box.innerHTML = '';
    state.images.forEach((img, i) => {
      const el = document.createElement('span');
      el.className = 'att att-img';
      el.title = img.name;
      const im = document.createElement('img');
      im.src = img.dataUrl;
      im.alt = img.name;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.title = '移除';
      rm.textContent = '✕';
      rm.addEventListener('click', () => {
        state.images.splice(i, 1);
        renderAttachments();
      });
      el.append(im, rm);
      box.appendChild(el);
    });
    state.attachments.forEach((a, i) => {
      const el = document.createElement('span');
      el.className = 'att';
      const name = document.createElement('span');
      name.textContent = `📄 ${a.name}`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.title = '移除';
      rm.textContent = '✕';
      rm.addEventListener('click', () => {
        state.attachments.splice(i, 1);
        renderAttachments();
      });
      el.append(name, rm);
      box.appendChild(el);
    });
    updateSendState();
  }

  /* ---------------- 图片放大查看 ---------------- */

  function openImageViewer(src) {
    const v = $('#imgViewer');
    if (!v) return;
    v.querySelector('img').src = src;
    v.hidden = false;
  }

  function closeImageViewer() {
    const v = $('#imgViewer');
    if (!v || v.hidden) return;
    v.hidden = true;
    v.querySelector('img').removeAttribute('src');
  }

  /* ---------------- 输入区 ---------------- */

  function autosize() {
    const ta = $('#input');
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.4) + 'px';
  }

  function toggleWeb(force) {
    state.webSearch = force === undefined ? !state.webSearch : !!force;
    $('#btnWeb').classList.toggle('on', state.webSearch);
    persistUi();
  }

  /* ---------------- 设置（只读） ---------------- */

  async function refreshConfig() {
    try {
      const res = await fetch('/api/config');
      state.config = await res.json();
    } catch (e) {
      toast('本地服务未响应', 'error');
    }
    renderModelInfo();
    $('#btnWeb').classList.toggle('on', state.webSearch);
  }

  async function openSettingsInfo() {
    await refreshConfig();
    const c = state.config || {};
    $('#cfgKeyView').textContent = c.hasApiKey ? `已加密保存（${c.keyHint}）` : '未设置';
    $('#cfgBaseView').textContent = c.baseUrl || '—';
    $('#cfgModelView').textContent = c.model || MODEL_FAST;
    $('#cfgVisionModelView').textContent = c.visionModel || '（跟随主模型）';
    $('#cfgVisionBaseView').textContent = c.visionBaseUrl || '（跟随主 API 地址）';
    $('#cfgTempView').textContent = String(c.temperature ?? 1);
    $('#cfgMaxView').textContent = String(c.maxTokens ?? 8192);
    $('#cfgSystemView').textContent = String(c.systemPrompt || '').trim() || '（空）';
    $('#cfgPathView').textContent = c.configPath || 'data/config.json';
    $('#cfgResultsView').textContent = String(c.searchResults ?? 6);
    $('#cfgPagesView').textContent = String(c.searchPages ?? 3);
    $('#searchTestOut').hidden = true;
    $('#settingsDialog').showModal();
  }

  async function testSearch() {
    const out = $('#searchTestOut');
    out.hidden = false;
    out.textContent = '正在搜索…';
    try {
      const res = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'DeepSeek 最新模型 发布' }),
      });
      const j = await res.json();
      if (j.error) {
        out.textContent = '搜索失败：' + j.error;
        return;
      }
      const lines = [`共 ${j.sources.length} 条结果（查询词：${(j.queries || []).join(' / ')}）`];
      j.sources.slice(0, 8).forEach((s) => lines.push(`[${s.id}] ${s.title}\n    ${s.url}`));
      out.textContent = lines.join('\n');
    } catch (e) {
      out.textContent = '搜索失败：' + e.message;
    }
  }

  /* ---------------- 导入导出 ---------------- */

  function download(name, text, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([text], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 2000);
  }

  function exportChat() {
    const chat = activeChat();
    if (!chat || !chat.messages.length) return toast('没有可导出的内容', 'error');
    const lines = [`# ${chat.title || '对话'}\n`, `> 导出时间：${new Date().toLocaleString('zh-CN')}\n`];
    for (const m of chat.messages) {
      lines.push(`## ${m.role === 'user' ? '我' : 'SiloLite'}${m.model ? ` (${m.model})` : ''}\n`);
      if (m.steps?.length) {
        lines.push('<details><summary>思考过程</summary>\n');
        for (const s of m.steps) {
          if (s.kind === 'tool') lines.push(`\n> 工具：${s.title || s.name}${s.summary ? `（${s.summary}）` : ''}\n`);
          else if (s.text) lines.push(`\n${s.text}\n`);
        }
        lines.push('\n</details>\n');
      } else if (m.reasoning) {
        lines.push(`<details><summary>思考过程</summary>\n\n${m.reasoning}\n\n</details>\n`);
      }
      lines.push(`${m.content}\n`);
      if (m.images?.length) lines.push(`（含 ${m.images.length} 张图片）\n`);
      if (m.sources?.length) {
        lines.push('**来源**\n');
        m.sources.forEach((s) => lines.push(`${s.id}. [${s.title}](${s.url})`));
        lines.push('');
      }
    }
    download(`${(chat.title || 'chat').replace(/[\\/:*?"<>|]/g, '_')}.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
  }

  async function exportAll() {
    if (!state.chats.length) return toast('没有可导出的内容', 'error');
    // 图片在磁盘上只有文件名，导出时取回 data URL，保证备份可独立恢复
    toast('正在打包图片…');
    const out = [];
    for (const c of state.chats) {
      const msgs = [];
      for (const m of c.messages) {
        if (m.images?.length) {
          const imgs = [];
          for (const ref of m.images) imgs.push((await fetchImageDataUrl(ref)) || ref);
          msgs.push({ ...m, images: imgs });
        } else {
          msgs.push(m);
        }
      }
      out.push({ ...c, messages: msgs });
    }
    download(
      `silolite-backup-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(out, null, 2),
      'application/json'
    );
  }

  async function importAll(file) {
    try {
      const data = JSON.parse(await file.text());
      const arr = Array.isArray(data) ? data : [];
      let n = 0;
      for (const c of arr) {
        if (!c || !Array.isArray(c.messages)) continue;
        const id = c.id && !state.chats.some((x) => x.id === c.id) ? c.id : uid();
        state.chats.push({ ...c, id, updatedAt: c.updatedAt || Date.now() });
        n++;
      }
      persistChats(true);
      renderChatList();
      renderMessages();
      toast(`已导入 ${n} 段`, 'ok');
    } catch (e) {
      toast('导入失败', 'error');
    }
  }

  /* ---------------- Toast ---------------- */

  function toast(msg, type = '') {
    const box = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .2s';
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  /* ---------------- 事件绑定 ---------------- */

  function bindEvents() {
    // 侧栏
    $('#btnSidebar').addEventListener('click', () => {
      $('#app').classList.toggle('sidebar-hidden');
      persistUi();
    });
    $('#btnNew').addEventListener('click', () => {
      if (state.stream) return toast('请先等待当前回答结束或点击停止');
      const chat = createChat();
      renderChatList();
      renderMessages();
      updateHeader();
      $('#input').focus();
    });
    $('#chatSearch').addEventListener('input', (e) => {
      state.filter = e.target.value;
      renderChatList();
    });
    $('#btnTheme').addEventListener('click', () => {
      const cur = document.documentElement.dataset.theme;
      document.documentElement.dataset.theme = cur === 'dark' ? 'light' : 'dark';
      persistUi();
    });

    // 顶栏
    $('#btnExport').addEventListener('click', exportChat);

    // 输入
    const ta = $('#input');
    ta.addEventListener('input', () => {
      autosize();
      updateSendState();
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!state.stream) sendMessage(undefined, { webSearch: state.webSearch });
      }
    });
    $('#btnSend').addEventListener('click', () => sendMessage(undefined, { webSearch: state.webSearch }));
    $('#btnStop').addEventListener('click', stopStream);
    $('#btnWeb').addEventListener('click', () => toggleWeb());
    $('#fileInput').addEventListener('change', (e) => {
      addFiles(e.target.files);
      e.target.value = '';
    });
    $('#imageInput').addEventListener('change', (e) => {
      addImages(e.target.files);
      e.target.value = '';
    });
    $('#imgViewer').addEventListener('click', closeImageViewer);

    // 粘贴图片（Ctrl+V）
    document.addEventListener('paste', (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const files = [];
      for (const it of items) {
        if (it.kind === 'file' && /^image\//i.test(it.type || '')) {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length) {
        e.preventDefault();
        addImages(files);
      }
    });

    // 拖放附件
    ['dragover', 'drop'].forEach((t) =>
      document.addEventListener(t, (e) => {
        if (!e.dataTransfer) return;
        e.preventDefault();
        if (t === 'drop' && e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
      })
    );

    // 消息区交互
    const messages = $('#messages');
    messages.addEventListener('click', (e) => {
      const codeBtn = e.target.closest('.copy-code');
      if (codeBtn) {
        const pre = codeBtn.closest('.code-card')?.querySelector('pre');
        copyText(pre ? pre.innerText : '', codeBtn);
        return;
      }
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const id = btn.closest('.msg')?.dataset.id;
      const chat = activeChat();
      const m = chat?.messages.find((x) => x.id === id);
      if (!m) return;
      const act = btn.dataset.act;
      if (act === 'copy') copyText(m.content || '');
      else if (act === 'regen') regenerate(id);
      else if (act === 'del') deleteMessage(id);
      else if (act === 'edit') editMessage(id);
    });

    messages.addEventListener('scroll', onMessagesScroll, { passive: true });
    // 内容不足一屏时没有滚动条，用滚轮兜底触发历史补齐
    messages.addEventListener(
      'wheel',
      (e) => {
        if (e.deltaY < 0 && messages.scrollTop < 200) extendHistory();
      },
      { passive: true }
    );
    $('#scrollBottom').addEventListener('click', () => scrollToBottom(true));

    // 设置
    $('#btnSettings').addEventListener('click', openSettingsInfo);
    $('#btnCloseSettings').addEventListener('click', () => $('#settingsDialog').close());
    $('#btnCancel').addEventListener('click', () => $('#settingsDialog').close());
    $('#btnTestSearch').addEventListener('click', testSearch);
    $('#btnExportAll').addEventListener('click', exportAll);
    $('#importFile').addEventListener('change', (e) => {
      if (e.target.files?.[0]) importAll(e.target.files[0]);
      e.target.value = '';
    });
    let clearArm = 0;
    $('#btnClearAll').addEventListener('click', (e) => {
      const btn = e.target;
      if (!clearArm) {
        clearArm = setTimeout(() => {
          clearArm = 0;
          btn.textContent = '清空对话';
        }, 3000);
        btn.textContent = '再点一次确认清空';
        return;
      }
      clearTimeout(clearArm);
      clearArm = 0;
      btn.textContent = '清空对话';
      state.chats = [];
      state.activeId = null;
      persistChats(true);
      renderChatList();
      renderMessages();
      updateHeader();
      toast('已清除', 'ok');
    });

    // 全局快捷键
    document.addEventListener('keydown', (e) => {
      const inDialog = $('#settingsDialog').open;
      if (e.key === 'Escape') {
        if (!$('#imgViewer').hidden) {
          closeImageViewer();
          return;
        }
        if (state.stream) stopStream();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        if (!inDialog) {
          const chat = createChat();
          renderChatList();
          renderMessages();
          updateHeader();
          $('#input').focus();
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !inDialog) {
        e.preventDefault();
        $('#chatSearch').focus();
      }
    });

    window.addEventListener('beforeunload', () => {
      // 页面关闭时用 sendBeacon 尽量把最新对话刷到磁盘
      try {
        const blob = new Blob([JSON.stringify({ chats: state.chats })], { type: 'application/json' });
        if (navigator.sendBeacon) navigator.sendBeacon('/api/chats', blob);
      } catch {}
    });
  }

  /* ---------------- 页面在线心跳 ---------------- */

  // Win7 浏览器版的后端在页面全部关闭一段时候后会自动退出：
  // 这里用 SSE 长连接保持在线（关闭 tab 立即断），再用定时 ping 兜底（后台 tab 节流/断线重连期间）。
  function startPresence() {
    try {
      if (typeof EventSource === 'function') {
        const es = new EventSource('/api/presence');
        es.onerror = () => {}; // 断线由浏览器自动重连
      }
    } catch {}
    const ping = () => {
      try {
        const p = fetch('/api/ping', { method: 'POST', keepalive: true });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch {}
    };
    ping();
    setInterval(ping, 20000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) ping();
    });
  }

  /* ---------------- 启动 ---------------- */

  async function init() {
    startPresence();
    loadUi();
    // 对话与配置互不依赖，并行拉取少一个往返
    await Promise.all([loadChats(), refreshConfig()]);
    bindEvents();
    renderAttachments();
    renderChatList();
    renderMessages();
    scrollToBottom(false); // 打开应用时和点侧栏切换对话一样，定位到最新消息
    updateHeader();
    updateSendState();
    autosize();
    $('#input').focus();
    if (state.config && !state.config.hasApiKey) {
      setTimeout(openSettingsInfo, 350);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
