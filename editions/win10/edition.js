'use strict';

/**
 * Win10/11 发行版清单
 *
 * 两个发行版「部署上的差异」全部写在这里（打包工具 tools/build-edition.js 读取），
 * 界面、服务端、主进程通用逻辑等相同功能都在 src/ 里共用。
 */
module.exports = {
  id: 'win10',
  label: 'Win10/11',
  // 发行目录/zip 用（不能带斜杠）
  folderLabel: 'Win10-Win11',
  // 部署形态：window = Electron 内置窗口；browser = 系统浏览器（见 editions/win7）
  mode: 'window',
  entry: 'editions/win10/entry.js',
  // null = 使用 package.json 里 electron 依赖的版本（当前 45.x）
  electronVersion: process.env.WIN10_ELECTRON || null,
  outputDir: 'release',
  // 不把另一个版本的入口打进本版安装包
  exclude: ['editions/win7/**'],
  readme: {
    startup: `【启动】
  双击本目录下的 SiloLite.exe 即可，秒开。
  - 无需安装、无需 Node 运行时；
  - 这是展开目录版，不像单文件 exe 那样每次启动先自解压到临时目录；
  - 整个文件夹可以随意移动（含 U 盘），目录内文件请勿单独删除或挪动。`,
    dataFiles: [
      '    chats.json    对话记录',
      '    images\\       聊天图片',
      '    window.json   窗口位置大小',
      '    app.log       启动日志（排查问题用）',
    ],
    extra: '',
  },
};
