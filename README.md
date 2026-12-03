# SiloLite

轻量级 AI 聊天桌面客户端：**双击即启动本地服务器 + 内置 Chromium 内核打开界面**，外接 DeepSeek API，支持流式对话、联网搜索、深度思考、Markdown / 代码高亮、多会话管理等。

> 无框架、无构建步骤，Electron + 原生 HTML/CSS/JS，冷启动约 1 秒，流式输出逐字上屏不卡顿。

![SiloLite 界面](docs/screenshot.png)

---

## 快速开始

1. **安装依赖**（仅首次，需已安装 [Node.js](https://nodejs.org/) 18+）
   双击 `install-dependencies.bat`（已配好 npmmirror 镜像，Electron 走国内源下载）

2. **启动**
   双击 `start-silolite.vbs` —— 不弹黑框，直接打开应用窗口

3. **配置 API Key（终端一次性配置）**
   双击 `configure-silolite.bat`（或运行 `npm run config`），按菜单填入 [platform.deepseek.com](https://platform.deepseek.com) 创建的 `sk-...`。Key 加密后写入 `data/config.json`，改完重启应用即可聊天

> 也可以双击 `install-dependencies.bat` 后直接运行 `npm start`，方便在终端里看日志。

### 已有打包好的 exe

**免解压快速启动版**（唯一分发形态：解压一次后双击 `SiloLite.exe` 秒开，不再每次启动自解压）

| 产物 | 适用系统 | 运行方式 |
| --- | --- | --- |
| `release\SiloLite-1.0.0-Win10-Win11-quickstart\`（同名 `.zip`） | Windows 10 / 11 | Electron 45 内置窗口 |
| `release-win7\SiloLite-1.0.0-Win7-quickstart\`（同名 `.zip`） | Windows 7 SP1 / 8 / 8.1 / 10 / 11 | Electron 22.3.27（Node 16）+ 系统浏览器 |

发行包免安装、不需要装 Node：

- 把 zip 解压到任意目录（含 U 盘），双击其中的 `SiloLite.exe` 即可；目录里附 `README.txt` 与 `configure-silolite.bat`，同目录程序文件请勿单独增删挪动
- **Win7 版不再开 Electron 窗口**：双击 exe 后只在后台启动本地服务，并自动用系统默认浏览器打开 `http://127.0.0.1:18770/`；关闭所有 SiloLite 页面约 1 分钟后服务自动退出（`data\app.log` 有启动/退出记录）。再双击 exe 会唤起浏览器而不是重复起服务；需要 Chrome / Edge / Firefox（IE 不支持）
- 配置、窗口状态存在 exe 同级的 `data\`（目录不可写时落到 `%APPDATA%\SiloLite\data`）；发行包已附带默认 `data\config.json`
- 设置只读：改模型 / 温度 / Key 请在发行目录双击自带的 `configure-silolite.bat`（脚本借用包内 Electron 的 Node 运行，无需另装 Node），改完重启应用生效
- 重新打包：`npm run dist:win10`（Win10/11）/ `npm run dist:win7`（Win7）/ `npm run dist:all`（两个都打），也可以双击 `build-both-editions.bat` 选菜单
- **两个版本相同的功能**（`src/server` + `src/public` + `src/main/shared.js`）统一放 `src/`；**部署差异**（入口、Electron 版本、输出目录、README 文案）只写在 `editions/win10/edition.js` 与 `editions/win7/edition.js`，打包工具 `tools/build-edition.js` 不含任何版本判断
- 两个版本入口：`editions/win10/entry.js`（Electron 内置窗口）、`editions/win7/entry.js`（浏览器模式，不建窗口）
- 开发时体验 Win7 的浏览器模式：`npm run start:win7`（`SILOLITE_BROWSER_OPEN=0` 则不弹浏览器，便于自测；`SILOLITE_BROWSER_IDLE_MS` / `SILOLITE_BROWSER_START_GRACE_MS` 可调失联超时与启动宽限期，默认 60s / 180s）

---

## 功能

| 分类 | 能力 |
| --- | --- |
| 对话 | SSE 流式输出、随时停止、重新生成、编辑/删除消息、多会话、会话搜索、自动起标题 |
| 模型 | `deepseek-flash`（默认）/ `deepseek-reasoner` / 自定义模型名；**由本地配置文件决定**，浏览器内只读
| 深度思考 | 将模型设为 `deepseek-reasoner` 后，思考过程折叠展示 |
| 联网搜索 | 用 DeepSeek 规划检索词 → Bing RSS / DuckDuckGo 检索 → 抓取正文 → 注入上下文 → 答案带 `[1][2]` 引用与来源列表 |
| 图片理解 | 选择 / 拖入 / `Ctrl+V` 粘贴图片（自动缩放到 1024px，最多 6 张），以 OpenAI 兼容的多模态格式发给视觉模型；气泡内缩略图点击可放大 |
| 渲染 | Markdown（表格、列表、引用、任务列表）、**LaTeX 公式（KaTeX，本地离线）**、代码高亮 + 一键复制、DOMPurify 消毒防 XSS |
| 输入 | Enter 发送 / Shift+Enter 换行、自动增高、拖拽或多选文本附件（≤300KB/个） |
| 数据 | 对话与图片存本机磁盘（`data/chats.json` + `data/images/`，由本地服务读写）；支持单会话导出 Markdown、全量导出/导入 JSON；旧版 localStorage 对话首次启动自动迁移 |
| 外观 | 深/浅色主题（跟随系统，可手动切换）、侧栏折叠、快捷键 `Ctrl+N` 新建、`Ctrl+K` 搜索、`Esc` 停止 |

---

## 目录结构

```
SiloLite/
├─ start-silolite.vbs       双击启动（隐藏控制台，直接跑 electron.exe）
├─ install-dependencies.bat 首次安装依赖
├─ configure-silolite.bat   终端修改模型/温度/Key 等设置
├─ build-both-editions.bat  打包入口（菜单选择打哪个版本）
├─ editions/                ★ 两个版本的部署差异（只放这里）
│  ├─ win10/
│  │  ├─ edition.js         版本清单：入口 / Electron 版本 / 输出目录 / README 文案
│  │  └─ entry.js           启动：起服务 → 建窗口
│  └─ win7/
│     ├─ edition.js
│     └─ entry.js           启动：起服务 → 系统浏览器 → 失联退出
├─ src/                     ★ 两个版本共用的代码
│  ├─ main/shared.js        主进程共用：数据目录 / 单实例 / 日志 / 打开浏览器
│  ├─ server/
│  │  ├─ index.js           本地 HTTP 服务：静态资源 + /api/* 路由（默认 127.0.0.1:18770）
│  │  ├─ api.js             DeepSeek 代理：流式转发、检索编排、标题、模型列表
│  │  ├─ search.js          联网搜索：Bing RSS → DuckDuckGo → 正文抽取
│  │  ├─ config.js          配置读取（只读，修改用 tools/silolite-config.js）
│  │  └─ secret.js          Key 加密：safeStorage（DPAPI）/ AES-256-GCM
│  └─ public/
│     ├─ index.html         界面骨架
│     ├─ styles.css         主题与布局
│     ├─ app.js             渲染进程逻辑（原生 DOM）
│     └─ vendor/            marked / DOMPurify / highlight.js / KaTeX（本地文件，无外网依赖）
├─ tools/                   开发辅助：设置终端工具、假 API、截图、图标生成、打包脚本
│  ├─ build-edition.js      通用打包器（读 editions/<id>/edition.js）
│  └─ silolite-config.js    设置管理 CLI（唯一修改入口，Key 加密存储）
├─ build/icon.ico           应用图标
└─ data/                    运行时生成：config.json（Key 密文）、.keyring、window.json、chats.json、images/、app.log
```

---

## 实现要点

### 启动链路

```
双击 vbs → electron.exe（package.json main = editions/win10/entry.js）
   → 起本地 http 服务（优先 18770，被占用自动换随机端口）
   → BrowserWindow 加载 http://127.0.0.1:PORT/
   → ready-to-show 后显示窗口（预填深色底，避免白闪）
```

Win7 免解压版打包时把 `package.json`（`extraMetadata.main`）指向 `editions/win7/entry.js`，链路变成：

```
双击 SiloLite.exe → 起本地 http 服务（不创建窗口）
   → shell.openExternal 用系统默认浏览器打开 http://127.0.0.1:PORT/
   → 页面挂 GET /api/presence（SSE）并每 20s POST /api/ping 报活
   → 一个页面都没有 → 宽限期 / 失联超时（默认 3 分钟 / 1 分钟）后关服务退出
```

主进程与页面之间**不使用 IPC**，全部走本地 HTTP：页面只依赖 Web 标准 API，调试时用浏览器直接打开同一地址即可。

### 流式对话

`POST /api/chat` 返回 SSE：

```
{type:'status'}      → 正在搜索 / 正在生成
{type:'model'}       → 实际使用的模型（带图片时为视觉模型）
{type:'sources'}     → 来源列表
{type:'reasoning'}   → 思考过程增量
{type:'delta'}       → 正文增量
{type:'usage'}       → token 统计
{type:'done'|'error'}
```

页面用 `fetch` + `ReadableStream` 逐块解析，`requestAnimationFrame` 节流渲染；停止按钮直接 `AbortController.abort()`，主进程感知连接关闭后同步中断上游请求。

### 联网搜索（用 DeepSeek 驱动）

1. 用小模型请求生成 1–3 条中文检索词（温度 0，只输出 JSON）
2. 服务端检索：**Bing RSS**（`format=rss`，稳定、无需 Key）→ 失败降级 DuckDuckGo HTML
3. 抓取前若干网页正文（最多 5 篇，去脚本/样式/标签，单页 ≤6KB）
4. 把资料按 `[编号] 标题 + 链接 + 摘要 + 正文摘录` 注入到最后一条用户消息之前
5. 正式回答里要求模型标注 `[1][2]`，页面下方渲染可点击来源

### 图片理解

1. 页面端把选中的图片缩放到长边 1024px、转 JPEG（最多 6 张/条）
2. 发送前先 `POST /api/images` 落盘到 `data/images/`，消息里只保存文件名
3. `/api/chat` 按文件名读回图片，把带图消息转换为 OpenAI 兼容的 `content: [{type:'text'}, {type:'image_url'}]` 多模态格式
4. 带图请求优先使用 `visionModel` / `visionBaseUrl`；两者留空则沿用主模型与主地址（主模型本身支持视觉时可直接用）
5. 只接受本地图片文件或内嵌 base64（旧数据/备份导入），外链图片一律丢弃

配置视觉模型（例如 SiliconFlow 的 `Qwen/Qwen2.5-VL-72B-Instruct`）：

```bash
node tools/silolite-config.js set vision-model Qwen/Qwen2.5-VL-72B-Instruct
node tools/silolite-config.js set vision-url https://api.siliconflow.cn/v1
```

> 图片类接口沿用同一个 API Key；若视觉服务需要另一把 Key，可将主地址与 Key 整体指向该服务，或单独部署一个兼容网关。

### 对话存储

| 接口 | 说明 |
| --- | --- |
| `GET /api/chats` | 读出全部对话（图片字段为磁盘文件名） |
| `POST /api/chats` | 整体保存；data URL 图片会自动落盘并替换成文件名，未被引用的旧图会被清理 |
| `POST /api/images` | 上传单张内嵌图片，返回文件名 |
| `GET /api/images/<name>` | 读取图片（长缓存，供气泡缩略图/放大查看） |

文件位置：`data/chats.json`、`data/images/`。页面关闭时用 `sendBeacon` 兜底刷盘；旧版 localStorage 对话在首次启动时自动迁移到磁盘并删除本地副本。

### 安全

- **对话/图片落盘**：全部保存在 `data/chats.json` 与 `data/images/`，浏览器端已不再用 localStorage 存对话（仅保留主题/侧栏等界面偏好）；保存时后端会把内嵌图片拆成文件并清理不再引用的旧图
- **设置只读**：模型、温度、系统提示词、API Key 等全部保存在 `data/config.json`，页面只能读取（`/api/config` 只接受 GET），无法在浏览器里修改；唯一修改入口是终端工具 `tools/silolite-config.js`
- API Key **不落明文**：Electron 下用 `safeStorage`（Windows DPAPI，密文绑定当前系统账户）加密，纯 Node 调试降级为 AES-256-GCM（密钥存 `data/.keyring`）
- `data/config.json` 里只有 `apiKeyEnc` 密文，页面只拿得到 `sk-…abcd` 掩码；旧版明文配置读取时自动迁移为密文
- 页面 CSP：`default-src 'self'`，不允许远程脚本；模型输出经 DOMPurify 消毒，公式由 KaTeX 本地渲染
- 外部链接一律交给系统浏览器打开，应用内不会跳走

---

## 开发与调试

```bash
npm start                                  # 正常启动
npm run config                             # 终端修改设置（交互式菜单）
npm run serve                              # 只起本地服务器，用浏览器访问 http://127.0.0.1:18770/
SILOLITE_MOCK=1 npm run serve              # 服务端返回假流式内容，不需要 Key
node tools/silolite-config.js show         # 查看当前设置
node tools/silolite-config.js set model deepseek-reasoner
node tools/silolite-config.js set temperature 0.7
node tools/silolite-config.js key          # 隐藏输入设置/更换 API Key
node tools/dev-mock-api.js                 # 本地假 DeepSeek API（127.0.0.1:18799/v1）
node tools/make-icon.js                    # 重新生成 build/icon.ico
node_modules\electron\dist\electron.exe tools\shot.js out.png --demo   # 真实窗口截图
```

`tools/dev-mock-api.js` 让你在没有 Key、没有网络时也能把整条链路（检索规划 → 联网 → 流式渲染）跑通：先用 `node tools/silolite-config.js set base-url http://127.0.0.1:18799/v1` 指向假 API，再用 `node tools/silolite-config.js key test` 随便写个 Key 即可。

---

## 常见问题

**Q：双击没反应？**
先确认已执行过 `install-dependencies.bat`（需要 `node_modules\electron\dist\electron.exe`）。

**Q：提示 API Key 无效 / 余额不足？**
分别在 401 / 402 时出现，去 platform.deepseek.com 检查 Key 与余额。

**Q：搜不到结果？**
公司网络可能拦截 Bing RSS，可换网络重试；搜索使用的是搜索结果页，不是某个搜索 API，无需额外 Key。
**Q：默认模型为什么是 `deepseek-flash`？**
DeepSeek 官方 API 的默认模型 id 已切到 `deepseek-flash`（快且便宜），需要深度推理时用 `deepseek-reasoner`。旧版配置里的 `deepseek-chat` 在读取时会自动迁移为 `deepseek-flash`（仅限 `api.deepseek.com`；自定义 OpenAI 兼容地址保持原模型名）。
**Q：怎么修改模型、温度、系统提示词或 API Key？**
浏览器里改不了（设置窗口只读）。双击 `configure-silolite.bat` 或运行 `npm run config`，按菜单修改；也可以直接用子命令，例如 `node tools/silolite-config.js set model deepseek-reasoner`。改完重启应用生效。

**Q：想换端口？**
改 `editions/win10/entry.js` 与 `editions/win7/entry.js` 里的 `startServer({ port: 18770 })`（默认端口常量在 `src/server/index.js` 的 `DEFAULT_PORT`）；端口被占用时会自动改用随机端口，不影响使用。
