'use strict';

/**
 * Win7 发行版清单
 *
 * 与 Win10/11 版的差异只有部署形态：不建 Electron 窗口，起服务后用系统浏览器打开。
 * 其余功能代码都在 src/ 里共用。
 */
module.exports = {
  id: 'win7',
  label: 'Win7',
  folderLabel: 'Win7',
  mode: 'browser',
  entry: 'editions/win7/entry.js',
  // Win7 最后可用的 Electron 22（Node 16）
  electronVersion: process.env.WIN7_ELECTRON || '22.3.27',
  outputDir: 'release-win7',
  exclude: ['editions/win10/**'],
  readme: {
    startup: `【启动】
  双击本目录下的 SiloLite.exe：程序在后台启动本地服务，并自动用系统默认浏览器打开界面。
  - 界面就是一个普通网页：http://127.0.0.1:18770/ ，可以收藏到浏览器书签；
  - 需要 Chrome / Edge / Firefox 等现代浏览器（IE 不支持）；
  - 想再次打开界面，再双击一次 SiloLite.exe 即可（会唤起浏览器，不会重复启动服务）；
  - 关闭所有 SiloLite 页面后约 1 分钟，后台服务会自动退出，不会残留进程；
  - 无需安装、无需 Node 运行时；整个文件夹可以随意移动（含 U 盘）。`,
    dataFiles: [
      '    chats.json    对话记录',
      '    images\\       聊天图片',
      '    app.log       启动/退出日志（排查问题用）',
    ],
    extra: `
【Win7 兼容说明】
  适用于 Windows 7 SP1 / 8 / 8.1（Electron 22 / Node 16）。
  界面在你自己的浏览器里渲染，请使用 Chrome / Edge / Firefox 的较新版本；
  系统自带的 IE 不支持本页面（流式响应、长连接都依赖现代 Web API）。
`,
  },
};
