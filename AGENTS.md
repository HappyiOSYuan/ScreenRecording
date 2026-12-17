# AGENTS.md — ScreenRecording 协作约定

ScreenRecording（工作名）：macOS 录屏工具，录完自动加缩放、重画光标、背景，一键导出。
Electron + Vue 3 + TypeScript；录制由独立的 Swift 命令行程序 `sck-recorder`（ScreenCaptureKit）完成，Electron 主进程通过标准输入输出（一行一个 JSON）调用。
功能清单：`docs/FEATURES.md`；当前里程碑方案与已确认决策：`docs/PLAN-M1.md`（第 0 节为准）。本文件给所有代理读，只做索引和协作约定。

## 分工
| 角色 | 谁 | 负责 | 不做 |
|---|---|---|---|
| 主控 | Claude Opus | 摸底、写任务书、审设计稿与 diff、跑测试把关、截图验收、与用户沟通 | 不直接改业务代码；不替设计出点子 |
| 编码 | Claude Sonnet（`claude -p`） | 按任务书改代码、构建、跑测试、写简短报告 | 不做设计决策；不改范围外文件；不提交 git |
| 设计 | Gemini（agy，gemini-4-neon-high） | HTML 设计稿、交付说明 handoff.md | 不改工程代码；只写 `DesignMockups/<任务>/`（git 已忽略） |

运行方式：`~/Desktop/agent-sop/lead-coder-designer/scripts/run_role.sh coder|designer -f <任务书>`，配置在 `.sop/config.sh`，任务书在 `.sop/tasks/`。

## 参考
- Recordly（AGPL-3.0）只借鉴思路，**不复制、不改写它的代码**。
- `spike/`：技术验证代码。`spike/sck-recorder` 在 T1 转正到 `native/recorder/`；其余 spike 不被正式代码引用。

## 设计约束
- 平台：只做 macOS；遵循 macOS 桌面习惯（菜单栏图标、悬浮控制条、标准窗口）。
- 浅色 + 深色两套主题；界面文字简体中文。
- 编辑器基准窗口 1440×900，最小 1100×700。
- 内容以 `docs/PLAN-M1.md` 第 1 节为准：不编造功能、徽标和说明文案。
- 动效：进出场 ease-out，常规 UI ≤ 300ms，不用 ease-in，不从 scale 0 起。
- 方向门：新视觉第一轮只出 2–3 个方向，停下等用户选；选定后主控写 `direction-approved.md`。
- 交稿自检：`python3 -I ~/Desktop/agent-sop/lead-coder-designer/scripts/design_lint.py DesignMockups/<目录>`，error 为 0。

## 编码约定
- **预览和导出共用同一个合成器**；镜头/光标动画是时间的纯函数（预计算时间线），不依赖播放历史。
- 源视频是可变帧率：取帧一律按时间戳（时刻 t 取时间戳 ≤ t 的最后一帧）。
- 时间统一用「相对首帧的秒数」；坐标用源视频像素。
- 纯逻辑（轨迹、自动缩放、时间线、工程文件）放 `src/core/`，不依赖 DOM / Electron，必须有单元测试。
- 原始录制文件只读，编辑状态只写 `project.json`。
- 渲染进程不直接访问 Node；通过 preload 暴露的类型化 API。

## 每个任务的收尾清单（编码）
1. 只改任务范围内的文件；新文件列出来。
2. `npm run typecheck`、`npm test` 通过；涉及 Swift 时 `swift build -c release` 无 warning。
3. `npm run build` 通过。
4. 不留调试输出（`console.log` / `print`），日志走统一 logger。
5. 不提交 git；报告第一行写状态：完成 / 部分完成 / 受阻。

## 项目记忆
`.agents/MEMORY.md`（一条一行，开头 `[标签]`，≤150 行）。
