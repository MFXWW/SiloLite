'use strict';

/**
 * 构建「免解压快速启动版」（展开目录版）
 *
 * 与单文件便携版（portable / NSIS 自解压）的区别：
 *   - 便携版每次启动都要先把本体解压到 %TEMP%，首启 2~3 秒
 *   - 本版本直接输出展开目录 + zip，解压一次后双击 SiloLite.exe 秒开
 *
 * 流程：electron-builder 的 dir 目标 → 重命名为可分发文件夹
 *       → 写入 README.txt → 用 7za 打成 zip
 *
 * 用法：
 *   node tools/build-fast.js         → Win10/11（Electron 45）
 *   node tools/build-fast.js win7    → Win7 SP1+（Electron 22.3.27）
 */

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const builder = require('electron-builder');
const { Arch } = require('builder-util');
const pkg = require('../package.json');

const ROOT = path.resolve(__dirname, '..');
const isWin7 = process.argv[2] === 'win7';

const edition = isWin7 ? 'Win7' : 'Win10-Win11';
const outDirName = isWin7 ? 'release-win7' : 'release';
const electronVersion = isWin7 ? process.env.WIN7_ELECTRON || '22.3.27' : null;
const folderName = `SiloLite-${pkg.version}-${edition}-quickstart`;

const windowStartup = `【启动】
  双击本目录下的 SiloLite.exe 即可，秒开。
  - 无需安装、无需 Node 运行时；
  - 这是展开目录版，不像单文件 exe 那样每次启动先自解压到临时目录；
  - 整个文件夹可以随意移动（含 U 盘），目录内文件请勿单独删除或挪动。`;

const browserStartup = `【启动】
  双击本目录下的 SiloLite.exe：程序在后台启动本地服务，并自动用系统默认浏览器打开界面。
  - 界面就是一个普通网页：http://127.0.0.1:18770/ ，可以收藏到浏览器书签；
  - 需要 Chrome / Edge / Firefox 等现代浏览器（IE 不支持）；
  - 想再次打开界面，再双击一次 SiloLite.exe 即可（会唤起浏览器，不会重复启动服务）；
  - 关闭所有 SiloLite 页面后约 1 分钟，后台服务会自动退出，不会残留进程；
  - 无需安装、无需 Node 运行时；整个文件夹可以随意移动（含 U 盘）。`;

const commonNotes = `SiloLite 免解压快速启动版（${edition}）
============================================

${isWin7 ? browserStartup : windowStartup}

【数据位置】
  本目录已附带 data\\config.json（默认设置），首次启动后还会生成：
    chats.json    对话记录
    images\\       聊天图片
${isWin7 ? '    app.log       启动/退出日志（排查问题用）' : '    window.json   窗口位置大小'}
  若本目录不可写，会自动回退到 %APPDATA%\\SiloLite\\data。

【修改设置】
  浏览器界面里只读。双击本目录下的「configure-silolite.bat」即可按菜单修改
  模型 / 温度 / Key 等（无需另装 Node，脚本借用包内自带的 Node）；
  也可在命令行中查看/修改：
    "configure-silolite.bat" show
    "configure-silolite.bat" set model deepseek-flash
    "configure-silolite.bat" key
  设置保存在 data\\config.json，API Key 加密存储，改完重启应用生效。

【提示】
  首次运行若被 Windows SmartScreen 拦截，点「更多信息 → 仍要运行」。
`;

const win7Notes = `
【Win7 兼容说明】
  适用于 Windows 7 SP1 / 8 / 8.1（Electron 22 / Node 16）。
  界面在你自己的浏览器里渲染，请使用 Chrome / Edge / Firefox 的较新版本；
  系统自带的 IE 不支持本页面（流式响应、长连接都依赖现代 Web API）。
`;

async function main() {
  const config = {
    ...pkg.build,
    ...(electronVersion ? { electronVersion } : {}),
    // Win7 版用独立的浏览器模式入口（不建窗口，起服务后用系统浏览器），见 browser-main.js
    // 包里也不带窗口模式的 main.js，确保 Win7 只剩浏览器模式（files 会与 package.json 合并，用否定规则排除）
    ...(isWin7 ? { extraMetadata: { main: 'browser-main.js' }, files: [...pkg.build.files, '!main.js'] } : {}),
    directories: { ...pkg.build.directories, output: outDirName },
  };

  console.log(`[fast] 构建 ${edition} 展开目录版（Electron ${electronVersion || '默认'}${isWin7 ? '，浏览器模式' : ''}）…`);
  await builder.build({
    targets: builder.Platform.WINDOWS.createTarget(['dir'], Arch.x64),
    config,
  });

  const outRoot = path.join(ROOT, outDirName);
  const unpacked = path.join(outRoot, 'win-unpacked');
  const dest = path.join(outRoot, folderName);
  if (!fs.existsSync(unpacked)) throw new Error(`构建后未找到 ${unpacked}`);

  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(unpacked, dest);

  // 发行目录自带配置工具 + 默认配置（无需另装 Node）
  addConfigTool(dest);

  // 说明文件写 UTF-8 BOM，避免老版记事本乱码（文件名用英文，内容中文）
  const notes = commonNotes + (isWin7 ? win7Notes : '');
  fs.writeFileSync(path.join(dest, 'README.txt'), '\ufeff' + notes.replace(/\n/g, '\r\n'), 'utf8');

  const zipPath = path.join(outRoot, `${folderName}.zip`);
  fs.rmSync(zipPath, { force: true });
  zipFolder(outRoot, folderName, zipPath);

  const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';
  console.log('[fast] 完成：');
  console.log('  目录  ' + dest);
  console.log('  压缩包 ' + zipPath + '（' + mb(fs.statSync(zipPath).size) + '）');
}

/** 把配置工具、依赖模块、默认配置和启动脚本放进发行目录 */
function addConfigTool(dest) {
  const toolsDir = path.join(dest, 'tools');
  const serverDir = path.join(dest, 'server');
  fs.mkdirSync(toolsDir, { recursive: true });
  fs.mkdirSync(serverDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools', 'silolite-config.js'), path.join(toolsDir, 'silolite-config.js'));
  // PowerShell 5.1 需要 UTF-8 BOM 才能正确解析中文
  const ps1 = fs.readFileSync(path.join(ROOT, 'tools', 'config-menu.ps1'), 'utf8').replace(/^\uFEFF/, '');
  fs.writeFileSync(path.join(toolsDir, 'config-menu.ps1'), '\uFEFF' + ps1, 'utf8');
  for (const f of ['config.js', 'secret.js']) {
    fs.copyFileSync(path.join(ROOT, 'server', f), path.join(serverDir, f));
  }

  // 默认 config.json 放在 exe 同级 data\，可在首次启动前直接用配置工具修改
  const { DEFAULTS } = require('../server/config');
  const dataDir = path.join(dest, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const cfg = { ...DEFAULTS };
  delete cfg.apiKey;
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify(cfg, null, 2), 'utf8');

  // 交互交给 PowerShell（run-as-node 读不到控制台 stdin），读写仍由 Node 工具完成
  const bat = [
    '@echo off',
    'chcp 65001 >nul',
    'title SiloLite Config',
    'setlocal',
    'cd /d "%~dp0"',
    'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\\config-menu.ps1" -AppDir "%~dp0." %*',
    'set "CODE=%ERRORLEVEL%"',
    'if not "%CODE%"=="0" pause',
    'endlocal & exit /b %CODE%',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(dest, 'configure-silolite.bat'), bat, 'utf8');
}

function zipFolder(cwd, name, zipPath) {  const sevenZip = find7za();
  if (sevenZip) {
    execFileSync(sevenZip, ['a', '-tzip', '-mx=5', '-y', zipPath, name], { cwd, stdio: 'inherit' });
    return;
  }
  // 兜底：用 PowerShell 自带 Compress-Archive
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -LiteralPath '${path.join(cwd, name)}' -DestinationPath '${zipPath}' -CompressionLevel Optimal -Force`,
    ],
    { stdio: 'inherit' }
  );
}

function find7za() {
  const base = process.env.LOCALAPPDATA;
  if (!base) return null;
  const cacheRoot = path.join(base, 'electron-builder', 'Cache');
  if (!fs.existsSync(cacheRoot)) return null;
  const stack = [cacheRoot];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.name.toLowerCase() === '7za.exe') return p;
    }
  }
  return null;
}

main().catch((e) => {
  console.error('[fast] 构建失败:', (e && e.stack) || e);
  process.exit(1);
});
