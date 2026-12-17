# sck-recorder 协议

macOS 命令行程序（ScreenCaptureKit）。Electron 主进程启动它，**标准输出一行一个 JSON 事件**，标准输入收命令，日志与警告文本走标准错误。
构建：`npm run build:recorder` → `resources/bin/sck-recorder`（ad-hoc 签名，identifier `com.screenrecording.recorder`）。

## 时间与坐标
- 所有时间是**主机时钟**（`CMClockGetHostTimeClock`，mach 时间，不含睡眠）的秒数。视频 PTS、`NSEvent.timestamp`、`CGEvent.timestamp / 1e9` 都在这个时基上。
- cursor.jsonl 和 meta 里的 `t` = 主机时间 − `meta.firstFramePTS`，即「相对首帧的秒数」。
- 坐标单位是**录制画面的像素**，左上角为原点：显示器模式相对该显示器；窗口模式相对该窗口。

## 命令

### `sck-recorder list [--thumbnails <dir>]`
输出一行：
`{"event":"list","displays":[{"id","main","width","height","pixelWidth","pixelHeight","scale"}],"windows":[{"id","pid","bundleId","appName","title","frame":{"x","y","w","h"},"onScreen","thumbnail"?}]}`
- `frame` 单位为点，全局坐标，左上角原点。
- 窗口过滤：在屏幕上、面积 ≥ 100×100 点、`windowLayer == 0`、不是本进程。
- 带 `--thumbnails`：每个窗口存 `<dir>/<id>.png`（最长边 320px），路径写入 `thumbnail`；失败的窗口没有该字段，stderr 有警告。

### `sck-recorder permissions [--request screen|accessibility|microphone]`
输出 `{"event":"permissions","screen":bool,"accessibility":bool,"microphone":"granted|denied|notDetermined|restricted","micName"?:string}`。`micName` 是系统默认麦克风的名称（`AVCaptureDevice.default(for: .audio)?.localizedName`），没有输入设备时不输出该字段。
带 `--request` 时先触发对应系统授权，再输出最新状态。

### `sck-recorder record --out <dir> (--display <id> | --window <id>) [--exclude-pid <pid>] [--fps 60] [--system-audio] [--mic] [--duration <sec>]`
- 默认主显示器。`--display` 与 `--window` 互斥。
- `--window`：只录该窗口（`desktopIndependentWindow`，不含阴影，画面尺寸 = 窗口点尺寸 × scale，取偶数）。**限制：窗口尺寸变化 M1 不处理**（画面尺寸以开始时为准；窗口移动会处理）。
- `--exclude-pid`：显示器模式下排除该进程的所有窗口（HUD、倒计时）。找不到该 pid 时 stderr 警告，照常录制（meta 里 `excludedApp=false`）。窗口模式忽略。
- 停止：stdin 收到一行 `stop`；**stdin EOF 等同 `stop`**（父进程退出）；`--duration` 到时；SIGINT/SIGTERM。都会正常写完文件。
- 窗口被关闭：输出 `{"event":"error","message":"window closed"}`，随后正常收尾并输出 `stopped`（reason `window-closed`）。

stdout 事件：
- `started`：`{"event":"started","out","fps","systemAudio","mic","pixelWidth","pixelHeight","scale","mode":"display|window","windowID"?}`
- `warning`：`{"event":"warning","message":"no accessibility permission: clicks not recorded"}`（点击监听创建失败，照常录制）
- `level`（仅 `--mic`，约每 100ms）：`{"event":"level","mic":<dBFS，最低 -120>}`
- `error`：`{"event":"error","message":...}`
- `stopped`：`{"event":"stopped","reason":"stdin|stdin-eof|duration|signal|window-closed|error:...","files":{"screen","cursor","meta"}}`

## 输出文件（`--out` 目录）
- `screen.mp4`：H.264 High，无 B 帧，**可变帧率**（屏幕静止时不出帧；取帧按时间戳）。`--system-audio` 加一条 AAC 立体声轨，`--mic` 再加一条 AAC 单声道轨（系统声音在前）。画面不含光标。结束时若最后一帧距停止时刻 > 2 帧，会在停止时刻前补一帧重复帧，让视频轨覆盖整个录制时长。
- `cursor.jsonl`：每行一个 JSON，按 `t` 排序：
  - 位置（约 120Hz）：`{"t","x","y","buttons"}`，`buttons` 为按下的鼠标键位掩码。
  - 点击：`{"t","type":"down|up","button":"left|right","x","y","buttons"}`。
  - 按键：`{"t","type":"key","caret":{"x","y","w","h"}}`。**只表示「此刻有按键」，不记录按了哪个键**；带 ⌘ 的组合键和单独的修饰键不算。`caret` 是文字插入点（录制画面像素，窗口模式已减窗口原点），拿不到（应用不支持辅助功能、无权限、超时 200ms）则省略（按键后约 30ms 在独立队列查询，同一时段的按键共用一次查询，失败重试一次；消费端对没有插入点的按键借用打字段内最近的插入点）。
  - 窗口位置（仅窗口模式，每 100ms 一行，开始时立即一行）：`{"t","type":"window","x","y","w","h"}`，窗口在屏幕上的位置和大小，单位点、全局左上角原点。位置/点击坐标已按当时窗口位置换算成窗口像素，此行仅供参考。
- `meta.json`：`displayID`、`sizePoints{w,h}`、`sizePixels{w,h}`、`scale`、`fps`、`showsCursor`、`codec`、`mode`、`windowID?`、`excludePid?`、`excludedApp`、`windowClosed`、`clickTap`（点击监听是否生效）、`clickEvents`、`keyEvents`（按键次数）、`caretSamples`（带插入点的按键次数）、`caretSources`（插入点来源计数 `{ax,marked,ime}`）、`firstFramePTS`（首帧主机时间，秒）、**`durationSec`**（= 视频轨结束时刻 − `firstFramePTS`；结束时刻 = 停止时刻，若更早则取最后一帧 PTS，与 `screen.mp4` 实际时长一致，自测误差 < 0.1s）、`clockOffsetHostMinusUptime`、`wallClockStart/Stop`、`cursorSamples`、`frames`、`droppedBackpressure`、`frameStatusCounts`、`systemAudioSamples`、`micAudioSamples`、`audioDroppedBeforeFirstFrame`、`firstAudioPTS`。

## 点击事件（CGEventTap）
- `CGEvent.tapCreate(.cgSessionEventTap, .headInsertEventTap, .listenOnly)` 监听 left/right mouseDown/Up，挂在主 run loop。
- **时间戳换算（实测）**：`CGEvent.timestamp` 是**纳秒**，与 `mach_absolute_time` 同源（Apple 芯片 timebase 125/3，已换算为 ns），所以 `主机秒 = CGEvent.timestamp / 1e9`，再减 `firstFramePTS`。实测：事件时间戳 / 1e9 与 `CMClockGetHostTimeClock` 同时基；自测里 6 个合成点击与发送时刻差 ≤ 15ms（多数 < 3ms）。
- 合成事件在 `CGEvent.post` 之前 `timestamp` 为 0；空闲一段时间后的第一个合成事件偶有约 30ms 延迟（HID 唤醒），自测里先发一个 mouseMoved 唤醒。真实点击不受影响。
- 没有辅助功能权限时 tap 创建失败：输出 `warning` 事件，位置轨迹照常记录。

## 按键与插入点
- 同一个 CGEventTap 增加 `keyDown`；收不到按键（例如缺少输入监控权限）时只写 stderr 日志，不报错。
- 每次按键后在独立串行队列上用辅助功能 API 查插入点：`AXFocusedUIElement` → `AXSelectedTextRange` → `AXBoundsForRange`（取插入点前一个字符的右边缘；失败再试后一字符、零长度范围），`AXUIElementSetMessagingTimeout` 0.2s。按键后约 30ms 查询，同一时段的按键共用一次结果。查询不阻塞事件回调。
- **输入法组字（拼音等）期间的来源**（`caretSources`）：
  - `ax`：`AXSelectedTextRange` 末尾的字符边界（组字时插入点在组字文本末尾，TextEdit/Safari 实测可用）。
  - `marked`：选区取不到边界时，用 `AXTextInputMarkedRange`（组字区间）末尾字符的右边缘。
  - `ime`：以上都失败（或焦点元素都取不到）时，用输入法候选窗口位置近似：`CGWindowListCopyWindowInfo` 里属于输入法进程（`TISCopyCurrentKeyboardInputSource` 的 bundle id）或前台应用（系统拼音的候选条由前台应用进程托管）、layer>0、高 10–160 点、宽 ≤ 900 点、与焦点输入框（扩 40 点）相交的窗口；插入点取窗口左缘右移 16 点、窗口上缘上方一行。只有行位置准，水平位置是组字起点而非末尾（近似）。
  - 三者都没有时省略 `caret`，由消费端借用段内最近的插入点。
  - 诊断：`SCK_DEBUG_CARET=1` 输出每步耗时和错误码；`SCK_DEBUG_CARET_SKIP=ax,marked,ime` 禁用指定来源（用来测试后备）。
