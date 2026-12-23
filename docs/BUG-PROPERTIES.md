# 修过的 bug 与属性测试

属性测试用固定种子（`src/core/__fixtures__/random.ts`），失败信息带种子和输入。
提交号为本仓库历史；`fixN` 指任务 `code-m1-t8-fixN`，其修复包含在首个提交 83a886d 里。

## bug 对照

| bug | 提交或任务 | 对应的属性测试 |
|---|---|---|
| 打字时鼠标不动被当成发呆，不放大 | fix2 | `src/core/autoZoom.property.test.ts`「打字时被当成发呆不放大」 |
| 相邻片段只按时间合并，远处点击并成大框，看起来没放大 | fix2 | 同上「只按时间合并」 |
| 点「停止」的那次点击触发缩放 | fix2 | 同上「点「停止」也触发放大」 |
| 点击分散的组倍数掉到 1.25 | fix2 | 同上「点击分散时倍数掉到 1.25」 |
| 最短时长补长后缩放片段重叠 | fix9 | 同上「片段重叠」 |
| 打字时镜头跟鼠标不跟插入点 | fix2 | `src/core/cameraTrack.property.test.ts`「与逐步从段首扫描的参考实现逐位相等」（参考实现跟插入点，镜头改回跟鼠标即不相等） |
| 部分按键拿不到插入点，镜头退回鼠标（核心层补点） | fix5 | `src/core/telemetry.property.test.ts`「拿不到插入点时镜头退回鼠标」 |
| 经应用录制时辅助功能查询大量失败 | fix5 | 无：Swift 录制程序 |
| 中文输入法组字时拿不到插入点 | fix6 | 无：Swift 录制程序 |
| 插入点查询用的前台应用是过期值 | fix7 | 无：Swift 录制程序 |
| 右键点击被解析成左键 | a52cd44 | `src/core/telemetry.property.test.ts`「右键被解析成左键」 |
| 平滑后光标在点击处对不上 | a52cd44 | `src/core/cursorTrack.property.test.ts`「平滑后点击位置对不上」 |
| 录制中跑 list 打断录制（-3805） | fix9 之前，见项目记忆；83a886d | `src/main/recorder/RecorderService.property.test.ts`「录制中跑 list…」 |
| 超时或应用退出后留下录制子进程 | a309345 | 同上 |
| 并发读列表时前一个 list 子进程没人管，打断录制或成为孤儿 | 任务 code-15 | `src/main/recorder/RecorderService.property.test.ts`「并发读列表漏管 list」 |
| 麦克风授权框在录制中弹出打断录制 | fix1 | `src/main/recorder/ipc.property.test.ts` |
| 录制出错却直接打开编辑器 | fix1 | `src/main/recorder/RecorderService.property.test.ts`「录制出错却当作正常结束」 |
| 辅助功能授权失效没有任何提示（应用侧提醒一次） | b0dd6f3 | `src/main/recorder/ipc.property.test.ts` |
| 授权失效时事件监听仍被当作成功 | b0dd6f3 | 无：Swift 录制程序 |
| Windows 上按 `:` 切分目录列表（media:// 与导出） | a309345 | `src/main/media/protocol.property.test.ts`、`src/main/export/ipc.property.test.ts` |
| export:open 接受任意路径 | 项目记忆 T6 待办 | `src/main/export/ipc.property.test.ts`（只验证列表外路径被拒） |
| Windows 上编辑器标题取到整条路径 | a309345 | 无：写在 EditorView.vue 里，没有组件测试环境 |
| 「停止」偏离「开始录制」1.35px（长条宽度取整） | 项目记忆；83a886d | 无：修复在 HudView.reportLayout（依赖 DOM）。主进程侧对小数宽度的保证见 `src/main/hudPlacement.property.test.ts`「「停止」偏离「开始录制」」，它守不住渲染进程那处取整 |
| 靠边拖动后录制态被夹取，「停止」被推离 | ebd5f14 | `src/main/windows.property.test.ts`「拖到靠边后开始录制」 |
| 窄屏拖到最左被吸回中间 | c76549f | `src/main/windows.property.test.ts`「窄屏拖到最左被吸回中间」 |
| 布局未上报就拖动，贴边判定全错 | 32aea41 | `src/main/windows.property.test.ts`「布局还没上报就拖动」 |
| Windows 跨缩放比例显示器时窗口尺寸错 | 32aea41 | 无：取决于 Electron 在 Windows 上的 setBounds 行为 |
| 竖排短标签折行 | 32aea41 | 无：CSS |
| 菜单栏图标被挤掉后没有入口 | fix1 | 无：Dock 与全局快捷键，系统行为 |
| 倒计时期间 Esc 不生效 | fix9 | 无：窗口键盘焦点 |
| 麦克风只显示「麦克风」 | fix9 | 无：设备名来自 Swift 程序和系统 |
| 偶发失败的 e2e | fix9 | 无：测试自身问题 |
| 透明窗口白底 | 项目记忆 | 无：CSS |
| scoped 样式 `:global(.a) .b` 编译错 | 项目记忆 | 无：CSS |
| 预览在静止画面不刷新、视频跨域、壁纸画黑 | 项目记忆、fix1 | 无：浏览器渲染行为 |
| Windows 上编辑器和权限窗口截图变黑、窗口等待、隐式发布 | a309345 | 无：Electron 窗口配置 |
| 启动流程抛错时没有日志 | 6f6b03a | 无：应用启动入口 |
| 缺编解码器时一直停在「导出中」 | 6f6b03a | 无：依赖 WebCodecs |
| mac 更新后录屏权限反复询问 | f2690bd | 无：代码签名与打包脚本 |
| Windows 安装包和程序图标不显示（图标需 BMP） | 21ca673 | 无：图标资源与生成脚本 |
| Windows CI：无 GPU、日志与 userData 串用、超时断言 | 446f2bb、db6d946、98bee19、c95c9d4 | 无：CI 与测试配置 |
| WGC 验证程序的空引用、vtable 槽、路径 | 5408e2f、375bf47、7517169 | 无：C# 验证代码 |

## 不对应某个历史 bug 的不变量

| 不变量 | 属性测试 |
|---|---|
| cursor.jsonl 坏行不抛错、计数正确；行序无关 | `src/core/telemetry.property.test.ts` |
| 光标轨迹取样顺序无关；样式切换与隐藏 | `src/core/cursorTrack.property.test.ts` |
| 控制条窗口不出工作区；横竖排 64 / 120 滞回 | `src/main/hudPlacement.property.test.ts`、`src/main/windows.property.test.ts` |
