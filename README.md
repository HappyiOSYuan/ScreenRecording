# ScreenRecording

<p align="center"><img src="docs/assets/logo.gif" width="720" alt="ScreenRecording"></p>

macOS 录屏工具。录屏结束后自动在你的操作位置加上缩放，重画平滑的光标，加上背景、留白、圆角和阴影，然后一键导出 MP4。

## 功能

- **录制**
  - 可以录整个屏幕或单个窗口。
  - 可以同时录系统声音和麦克风，两者分成两条音轨。
  - 开始前有 3 秒倒计时。
  - 控制条和倒计时不会被录进画面。
  - 全局快捷键 ⌘⇧2 显示或隐藏控制条；录制中按它会停止录制。
- **自动缩放**
  - 镜头会在点击和打字的位置放大。
  - 打字时镜头会跟着文字走，用中文输入法打字时也一样。
- **编辑**
  - 可以拖动和拉长缩放片段、修改放大倍数，可以裁掉开头和结尾。
  - 可以换背景、调整光标大小。
  - 成片里的光标跟随实际样式（箭头、竖线、小手、抓手、调整大小、应用自定义等），应用隐藏光标时一起隐藏；可以开启「静止时隐藏光标」。旧录像没有样式记录，仍显示箭头。
  - 用 ⌘S 保存；有未保存的改动时，关闭前会询问。
- **导出**：导出 1080p 或原始分辨率的 MP4，画面和预览逐帧一致。
- **应用更新**：自动检查、下载并安装新版本，也可以改成只提醒。1.1.3 及以前的版本需要手动装一次 1.2。
- **系统通知**：导出完成或失败、发现新版本、录制意外中断时提醒，可以分别关闭。
- **中英文界面**：跟随系统，也可以在设置里指定，切换后立即生效。

## 系统要求

- macOS 15 或更高版本，支持 Apple 芯片和 Intel 芯片，下载时选对应的 dmg（arm64 或 x64）。
- Intel 版没有在真机上测过，只用 Rosetta 验证过能启动。
- 需要以下三项权限：
  - **屏幕录制**：录制画面。
  - **辅助功能**：记录点击和输入位置。不会记录按下了哪些键。
  - **麦克风**：可选。

## 安装

1. 从 Releases 下载 `.dmg`，或者自己按下面的步骤打包。
2. 把 ScreenRecording 拖进「应用程序」文件夹。
3. 这个 App 没有签名，第一次打开时 macOS 会拦截。请在「应用程序」里右键点 ScreenRecording，选「打开」。
4. 在「系统设置 → 隐私与安全性」里，给 ScreenRecording 打开上面列出的权限。

## 开发

技术栈：

- 界面：Electron + Vue 3 + TypeScript。
- 录制：独立的 Swift 命令行程序 `sck-recorder`，基于 ScreenCaptureKit，源码在 `native/recorder/`。主进程通过标准输入输出调用它，每行一条 JSON。

开发环境需要 Node 20 或更高版本，以及 Xcode 命令行工具（Swift 6 或更高版本）。

```bash
npm install
npm run build:recorder   # 编译 sck-recorder
npm run dev              # 开发模式运行
npm test                 # 单元测试
npm run test:e2e         # 端到端测试（Playwright）
npm run dist             # 打包，产物在 dist/
```

项目文档：

- 功能清单：`docs/FEATURES.md`
- 架构与数据格式：`docs/PLAN-M1.md`
- 录制程序协议：`native/recorder/PROTOCOL.md`

## 许可证

[GNU Affero General Public License v3.0](LICENSE)，即 AGPL-3.0-only。

这个项目参考了 [Recordly](https://github.com/webadderallorg/Recordly) 的产品思路，但代码全部重新编写，没有复制或改写 Recordly 的代码。
