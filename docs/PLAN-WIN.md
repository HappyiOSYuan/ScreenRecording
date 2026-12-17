# ScreenRecording Windows 版方案（草案，待用户确认）

2026-12-17。用户：「先给 Intel Mac 补一个安装包，然后做 Windows 版」；「有 Windows 电脑，先做 Windows 再做 M2」。

## 0. 待确认的决定

| # | 问题 | 建议 |
|---|---|---|
| 1 | Windows 录制程序用什么写 | **C#（.NET 8）**，可以在这台 Mac 上编译出 Windows 程序，不需要在 Windows 上装开发环境。另一个选项是 C++，必须在 Windows 上装 Visual Studio 才能编译 |
| 2 | 怎么在 Windows 上测试 | **在你的 Windows 电脑上打开系统自带的「OpenSSH 服务器」**，让我从 Mac 远程装包、跑测试、看日志，像现在测 Mac 版一样。需要你看画面的时候再叫你。另一个选项是每次由你手动安装、照步骤点、把结果告诉我，会慢很多 |
| 3 | 最低支持哪个 Windows | **Windows 10 2004 及以上**，Windows 11 体验最好。Windows 10 录屏时，系统会在被录的屏幕或窗口外面画一圈黄框，录出来的画面里也会有，这是系统行为，关不掉，和 Mac 录窗口时出现的标记一样。只支持 Windows 11 就没有这个问题 |
| 4 | 支持哪种处理器 | **先只做 x64**，Intel 和 AMD 都算。ARM 版 Windows 的电脑很少，以后需要再加 |

另外需要你告诉我：你那台 Windows 电脑装的是 Windows 10 还是 11，是 Intel/AMD 还是 ARM 处理器。

## 1. 要达到的效果

和 Mac 版 M1 的 8 条验收标准一样，只是换成 Windows 的习惯：

- 控制条在任务栏上方居中，⌘ 换成 Ctrl，全局快捷键改为 Ctrl+Shift+2。
- 菜单栏图标改成右下角托盘图标，Dock 菜单改成托盘右键菜单。
- 录制文件存在「视频\ScreenRecording\<日期-时间>\」，文件格式和 Mac 版完全一样。
- 安装方式：一个 `.exe` 安装程序。没有签名，第一次运行时 Windows 会拦截，弹出「Windows 已保护你的电脑」，点「更多信息 → 仍要运行」即可。

## 2. 架构

```
Electron（界面、编辑器、导出：两个平台共用）
   │ 标准输入输出，一行一条 JSON（协议与 sck-recorder 相同）
   ├─ macOS：sck-recorder（Swift，ScreenCaptureKit）   ← 已有
   └─ Windows：wgc-recorder.exe（C#，Windows.Graphics.Capture）  ← 新增，放在 native/recorder-win/
```

Windows 录制程序要做到的事，和 Mac 版一一对应：

| 功能 | Mac 版的做法 | Windows 版的做法 |
|---|---|---|
| 录屏幕或窗口，画面里不带鼠标 | ScreenCaptureKit | Windows.Graphics.Capture，关闭鼠标捕获（Windows 10 2004 及以上支持） |
| 编码 H.264 MP4（可变帧率） | AVAssetWriter | 系统自带的 Media Foundation 编码器，帧时间戳按实际取帧时间记录 |
| 系统声音和麦克风，分两条音轨 | SCK 音频 + AVCapture | WASAPI 回环录系统声音 + WASAPI 录麦克风 |
| 120Hz 鼠标位置、点击 | CGEventTap | 定时读取鼠标位置 + 低级鼠标钩子 |
| 按键事件（只记录时间，不记录按了哪个键） | CGEventTap | 低级键盘钩子 |
| 打字位置（镜头跟随文字） | 辅助功能接口 + 输入法候选框 | UI Automation 读输入框的文字位置，读不到时用系统的插入点位置和输入法候选框位置 |
| 不录进自己的控制条 | `--exclude-pid` | 对自己的窗口调用 `setContentProtection(true)`，系统录屏时会跳过这些窗口 |

**坐标：**Windows 上每块屏幕的缩放比例可能不同。录制程序要设置为「按显示器分别感知 DPI」，统一输出物理像素，和 Mac 版「源视频像素」的约定一致。

## 3. Electron 这边要改的地方

- 按平台选择录制程序：Mac 用 sck-recorder，Windows 用 wgc-recorder.exe。
- 快捷键统一写成 `CommandOrControl`。
- Mac 特有的功能在 Windows 上换掉：
  - Dock 菜单改成托盘菜单。
  - 编辑器窗口的红绿灯标题栏改成 Windows 标准标题栏。
  - 字体从苹方换成微软雅黑。
- 权限引导：Windows 不需要单独开录屏权限，只检查麦克风的隐私开关。辅助功能相关的引导在 Windows 上隐藏。
- 录制目录改用系统的「视频」文件夹（`app.getPath('videos')`）。

## 4. 测试

- **单元测试**：核心逻辑都是纯 TS，两个平台通用，不用改。
- **GitHub 自动测试**：新增 Windows 测试机（`windows-latest`），每次提交都在上面编译录制程序、跑单元测试，再用「假录制程序」跑端到端测试。
- **真机测试**：在你的 Windows 电脑上，用和 Mac 版一样的方法测：真实录制、打字跟随、导出画面和预览逐帧对比。

## 5. 任务拆分

| # | 任务 | 依赖 | 验收 |
|---|---|---|---|
| W0 | **技术验证**：C# 小样，在你的电脑上验证四件事：录屏时不带鼠标、取帧时间戳正确、系统声音和麦克风都能录、自己的窗口能被排除 | 决定 1、2 | 自测报告全部通过 |
| W1 | **wgc-recorder 正式版**：list、permissions、record 三个命令，加上点击、按键、打字位置记录，协议和 sck-recorder 一致 | W0 | 自测通过；本机录 10 秒，生成的文件夹和 Mac 版格式一致 |
| W2 ∥ | **Electron 适配 Windows**：第 3 节列的所有改动，Mac 版原有行为不变 | — | Mac 版所有测试照常通过；Windows 上用假录制程序跑通端到端测试 |
| W3 | **打包和自动测试**：生成 .exe 安装程序和 .ico 图标；GitHub 上加 Windows 自动测试 | W1、W2 | 自动测试通过；在你的电脑上安装、打开都正常 |
| W4 | **整体验收**：在 Windows 真机上把 8 条验收标准跑一遍，修问题；发布 v1.1.0，带上三个安装包（Mac Apple 芯片、Mac Intel、Windows） | 全部 | 8 条全部通过 |

顺序：W0 →（W1 ∥ W2）→ W3 → W4。之后开始 M2。

## 6. 风险

- **Windows 10 的黄框**：系统强制显示，录出来的画面里也会有，Windows 11 可以关掉，见决定 3。
- **打字位置读不到**：微信、部分游戏、一些自己画界面的软件不提供文字位置，镜头会退回「跟随鼠标」。Mac 版遇到 Warp 也是这样。
- **杀毒软件误报**：键盘和鼠标钩子加上程序没有签名，可能被杀毒软件拦截。W0 会在你的电脑上实际测一次。
- **不同屏幕缩放比例不同**：坐标容易错位，W0 和 W1 要在两块缩放比例不同的屏幕上测。这一项需要你那台电脑接两块屏幕，没有条件的话就跳过。
