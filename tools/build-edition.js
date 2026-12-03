'use strict';

/**
 * 通用打包器：构建「免解压快速启动版」（展开目录版）
 *
 * 与单文件便携版（portable / NSIS 自解压）的区别：
 *   - 便携版每次启动都要先把本体解压到 %TEMP%，首启 2~3 秒
 *   - 本版本直接输出展开目录 + zip，解压一次后双击 SiloLite.exe 秒开
 *
 * 两个发行版的差异全部来自 editions/<id>/edition.js（入口、Electron 版本、
 * 输出目录、README 文案），共用代码在 src/，本脚本不含任何版本判断。
 *
 * 用法：
 *   node tools/build-edition.js win10   → Win10/11（Electron 45，内置窗口）
 *   node tools/build-edition.js win7    → Win7 SP1+（Electron 22.3.27，系统浏览器）
 *   node tools/build-edition.js all     → 依次构建两个版本
 */

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const builder = require('electron-builder');
const { Arch } = require('builder-util');
const pkg = require('../package.json');

const ROOT = path.resolve(__dirname, '..');
const EDITION_IDS = ['win10', 'win7'];

/** 读取 editions/<id>/edition.js 里的部署清单 */
function loadEdition(id) {
  const file = path.join(ROOT, 'editions', id, 'edition.js');
  if (!fs.existsSync(file)) throw new Error(`未找到版本清单：${file}`);
  return require(file);
}

/** 组装发行目录里的 README.txt 内容（各版本差异由 edition.readme 提供） */
function buildReadme(edition) {
  const r = edition.readme;
  return `SiloLite 免解压快速启动版（${edition.label}）
============================================

${r.startup}

【数据位置】
  本目录已附带 data\\config.json（默认设置），首次启动后还会生成：
${r.dataFiles.join('\n')}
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
${r.extra || ''}`;
}

async function buildEdition(edition) {
  const folderName = `SiloLite-${pkg.version}-${edition.folderLabel || edition.label}-quickstart`;

  const config = {
    ...pkg.build,
    ...(edition.electronVersion ? { electronVersion: edition.electronVersion } : {}),
    // 每个版本用自己的入口（窗口模式 / 浏览器模式）
    extraMetadata: { ...(pkg.build.extraMetadata || {}), main: edition.entry },
    // electron-builder 会合并 files 数组而不是覆盖，排除另一个版本只能用否定规则
    files: [...pkg.build.files, ...(edition.exclude || []).map((p) => `!${p}`)],
    directories: { ...pkg.build.directories, output: edition.outputDir },
  };

  console.log(
    `[fast] 构建 ${edition.label} 展开目录版（Electron ${edition.electronVersion || '默认'}，${edition.mode} 模式）…`
  );
  await builder.build({
    projectDir: ROOT,
    targets: builder.Platform.WINDOWS.createTarget(['dir'], Arch.x64),
    config,
  });

  const outRoot = path.join(ROOT, edition.outputDir);
  const unpacked = path.join(outRoot, 'win-unpacked');
  const dest = path.join(outRoot, folderName);
  if (!fs.existsSync(unpacked)) throw new Error(`构建后未找到 ${unpacked}`);

  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(unpacked, dest);

  // 发行目录自带配置工具 + 默认配置（无需另装 Node）
  addConfigTool(dest);

  // 说明文件写 UTF-8 BOM，避免老版记事本乱码（文件名用英文，内容中文）
  fs.writeFileSync(
    path.join(dest, 'README.txt'),
    '\ufeff' + buildReadme(edition).replace(/\n/g, '\r\n'),
    'utf8'
  );

  const zipPath = path.join(outRoot, `${folderName}.zip`);
  fs.rmSync(zipPath, { force: true });
  zipFolder(outRoot, folderName, zipPath);

  const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';
  console.log(`[fast] ${edition.label} 完成：`);
  console.log('  目录  ' + dest);
  console.log('  压缩包 ' + zipPath + '（' + mb(fs.statSync(zipPath).size) + '）');
  return { dest, zipPath };
}

/** 把配置工具、依赖模块、默认配置和启动脚本放进发行目录 */
function addConfigTool(dest) {
  const toolsDir = path.join(dest, 'tools');
  // 发行目录保持与源码相同的相对位置（tools/ 与 src/server/ 平级），
  // 这样 tools/silolite-config.js 里的 require('../src/server/config') 无需特判。
  const serverDir = path.join(dest, 'src', 'server');
  fs.mkdirSync(toolsDir, { recursive: true });
  fs.mkdirSync(serverDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools', 'silolite-config.js'), path.join(toolsDir, 'silolite-config.js'));
  // PowerShell 5.1 需要 UTF-8 BOM 才能正确解析中文
  const ps1 = fs.readFileSync(path.join(ROOT, 'tools', 'config-menu.ps1'), 'utf8').replace(/^\uFEFF/, '');
  fs.writeFileSync(path.join(toolsDir, 'config-menu.ps1'), '\uFEFF' + ps1, 'utf8');
  for (const f of ['config.js', 'secret.js']) {
    fs.copyFileSync(path.join(ROOT, 'src', 'server', f), path.join(serverDir, f));
  }

  // 默认 config.json 放在 exe 同级 data\，可在首次启动前直接用配置工具修改
  const { DEFAULTS } = require('../src/server/config');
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

function zipFolder(cwd, name, zipPath) {
  const sevenZip = find7za();
  if (sevenZip) {
    // -mx=9 会把压缩时间拉长数倍，-mx=7 + 多线程在体积/耗时之间折中
    execFileSync(sevenZip, ['a', '-tzip', '-mx=7', '-mmt=on', '-y', zipPath, name], { cwd, stdio: 'inherit' });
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

async function main() {
  const arg = String(process.argv[2] || 'all').toLowerCase();
  let ids;
  if (arg === 'all') ids = EDITION_IDS;
  else if (EDITION_IDS.includes(arg)) ids = [arg];
  else throw new Error(`未知版本：${arg}（可选 ${EDITION_IDS.join(' / ')} / all）`);

  const results = [];
  for (const id of ids) results.push(await buildEdition(loadEdition(id)));

  if (results.length > 1) {
    console.log('[fast] 全部完成：');
    for (const r of results) console.log('  ' + r.zipPath);
  }
}

main().catch((e) => {
  console.error('[fast] 构建失败:', (e && e.stack) || e);
  process.exit(1);
});
