# sck-recorder 协议

macOS 命令行程序（ScreenCaptureKit）。Electron 主进程启动它，**标准输出一行一个 JSON 事件**，标准输入收命令，日志与警告文本走标准错误。
构建：`npm run build:recorder` → `resources/bin/sck-recorder`（ad-hoc 签名，identifier `com.screenrecording.recorder`）。

## 时间与坐标
- 所有时间是**主机时钟**（`CMClockGetHostTimeClock`，mach 时间，不含睡眠）的秒数。视频 PTS、`NSEvent.timestamp`、`CGEvent.timestamp / 1e9` 都在这个时基上。
- cursor.jsonl 和 meta 里的 `t` = 主机时间 − `meta.firstFramePTS`，即「相对首帧的秒数」。
- 坐标单位是**录制画面的像素**，左上角为原点：显示器模式相对该显示器；窗口模式相对该窗口。

## 命令

### `sck-recorder selftest-cursor`
不弹窗、不动鼠标、不录制的自测：逐个核对系统光标的 `kind`、样式变化 / 隐藏 / 64 种上限、滚轮合并和符号、事件监听启用失败的处理、丢帧分段和待写帧，最后只读系统当前光标 3 秒。结果写 stderr，有未通过项时退出码 1。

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
- `warning`：`{"event":"warning","message":"no accessibility permission: clicks not recorded"}`（点击监听创建失败或启用不了，照常录制）
- `level`（仅 `--mic`，约每 100ms）：`{"event":"level","mic":<dBFS，最低 -120>}`
- `error`：`{"event":"error","message":...}`
- `stopped`：`{"event":"stopped","reason":"stdin|stdin-eof|duration|signal|window-closed|error:...","files":{"screen","cursor","meta"}}`

## 输出文件（`--out` 目录）
- `screen.mp4`：H.264 High，无 B 帧，**可变帧率**（屏幕静止时不出帧；取帧按时间戳）。`--system-audio` 加一条 AAC 立体声轨，`--mic` 再加一条 AAC 单声道轨（系统声音在前）。画面不含光标。结束时若最后写入的帧距停止时刻 > 2 帧，会在停止时刻前用最后收到的画面补一帧，让视频轨覆盖整个录制时长（停止时视频输入一直未就绪则补不上，见「丢帧与丢音频记录」）。
- `cursor.jsonl`：每行一个 JSON，按 `t` 排序：
  - 位置（约 120Hz）：`{"t","x","y","buttons"}`，`buttons` 为按下的鼠标键位掩码。
  - 点击：`{"t","type":"down|up","button":"left|right","x","y","buttons"}`。
  - 按键：`{"t","type":"key","caret":{"x","y","w","h"}}`。**只表示「此刻有按键」，不记录按了哪个键**；带 ⌘ 的组合键和单独的修饰键不算。`caret` 是文字插入点（录制画面像素，窗口模式已减窗口原点），拿不到（应用不支持辅助功能、无权限、超时 200ms）则省略（按键后约 30ms 在独立队列查询，同一时段的按键共用一次查询，失败重试一次；消费端对没有插入点的按键借用打字段内最近的插入点）。
  - 窗口位置（仅窗口模式，每 100ms 一行，开始时立即一行）：`{"t","type":"window","x","y","w","h"}`，窗口在屏幕上的位置和大小，单位点、全局左上角原点。位置/点击坐标已按当时窗口位置换算成窗口像素，此行仅供参考。
  - 光标图像定义：`{"t","type":"cursorImage","id","kind","w","h","hx","hy","png"?}`，每种图像只写一次，排在首次使用它的 `shape` 行之前。见下节。
  - 光标样式：`{"t","type":"shape","id"}`，隐藏时为 `{"t","type":"shape","hidden":true}`。只在变化时写；开始录制时立即写一次当前状态（`t` 可能略小于 0）。
  - 滚轮：`{"t","type":"scroll","x","y","dx","dy"}`。见「滚轮」。
- `meta.json`：`displayID`、`sizePoints{w,h}`、`sizePixels{w,h}`、`scale`、`fps`、`showsCursor`、`codec`、`mode`、`windowID?`、`excludePid?`、`excludedApp`、`windowClosed`、`clickTap`（点击监听是否生效）、`clickEvents`、`keyEvents`（按键次数）、`caretSamples`（带插入点的按键次数）、`caretSources`（插入点来源计数 `{ax,marked,ime}`）、`cursorShapes`（`cursorImage` 行数，即图像种数）、`shapeChanges`（`shape` 行数，含开头那一行）、`scrollEvents`（合并后的 `scroll` 行数）、`firstFramePTS`（首帧主机时间，秒）、**`durationSec`**（= 视频轨结束时刻 − `firstFramePTS`；结束时刻 = 停止时刻，若更早则取最后一帧 PTS，与 `screen.mp4` 实际时长一致，自测误差 < 0.1s）、`clockOffsetHostMinusUptime`、`wallClockStart/Stop`、`cursorSamples`、`frames`、`droppedBackpressure`、`dropRuns`、`dropRunsTruncated?`、`systemAudioDropped`、`micAudioDropped`、`frameStatusCounts`、`systemAudioSamples`、`micAudioSamples`、`audioDroppedBeforeFirstFrame`、`firstAudioPTS`。

## 丢帧与丢音频记录（仅 macOS 录制程序写）
- 视频输入未就绪时，最新一帧留作待写帧（最多 1 帧）：之后任意回调（画面含 idle、系统声音、麦克风）先尝试写出它，保留原时间戳，且先于新帧写入；仍未就绪时又来了新帧，旧帧才算丢弃。
- 停止时若有待写帧或结尾帧要补而输入未就绪，最多等 2 秒（约 20ms 查一次，就绪时不等）。超时则放弃：待写帧计入丢帧，stderr 写一行 `warning: video input still not ready 2s after stop, …`，照常收尾输出 `stopped`。
- `droppedBackpressure`：没能写入视频轨的帧数（不分原因）。
- `dropRuns`：上述丢帧合并成的段，`[{"t","end","frames","reason"}]`。`t`、`end` 是段内第一个、最后一个丢帧相对首帧的秒数，`frames` 是丢帧数。`reason`：`notReady`（视频输入未就绪，被更新的帧顶替或停止时放弃）、`appendFailed`（写入返回失败）、`writerStatus`（写入器已不在写入状态）。原因相同且距上一次丢帧 < 1 秒的并入同一段。没有丢帧时为空数组。
- 最多 200 段；之后不再新增段（仍可并入最后一段），并写 `dropRunsTruncated: true`（未超出时没有此字段）。超出后 `dropRuns` 的 `frames` 之和小于 `droppedBackpressure`。
- 每段开始时向 stderr 写一行 `warning: dropping video frames at t=…s (原因)`，任意 60 秒内最多 6 行。stdout 协议不增加事件。
- `systemAudioDropped`、`micAudioDropped`：首帧之后没能写入的音频 sample 数（输入未就绪、写入器状态异常或写入失败），单位与 `systemAudioSamples` / `micAudioSamples` 相同。首帧之前丢弃的仍记在 `audioDroppedBeforeFirstFrame`。

## 光标样式与隐藏
- 独立队列 30Hz 读取，和位置采样分开（一次约 1ms，偶尔超过 20ms）。
- 读法：`NSCursor.currentSystem`（图像、热点）；是否隐藏用 `CGCursorIsVisible`（已弃用，`dlsym` 取）。图像全透明也记为隐藏。
- `kind` 取值固定：`arrow`、`ibeam`、`pointer`、`openHand`、`closedHand`、`crosshair`、`notAllowed`、`resizeEW`、`resizeNS`、`resizeNWSE`、`resizeNESW`，其余一律 `custom`。启动时按系统光标的图像内容建对照表；单向的调整箭头、`columnResize` / `rowResize`、窗口边缘的 `frameResize` 归到对应的双向样式。
- `w`、`h`、`hx`、`hy` 单位是**点**（乘 `meta.scale` 得画面像素）。`png`（base64）只有 `custom` 才有：取最高分辨率的表示，最长边不超过 256 像素。
- `id` 从 0 递增。一次录制最多 64 种图像，超出的按箭头写（为箭头留一个名额）。
- 读不到图像、图像为空、PNG 编码失败：记为箭头；取不到 `CGCursorIsVisible`：视为可见。每种情况只在 stderr 记一次，录制不受影响。

## 滚轮
- 同一个 CGEventTap 增加 `scrollWheel`。`x`、`y` 是指针位置（录制画面像素）。
- `dx`、`dy` 单位是录制画面像素，与 `x`、`y` 相同：系统给出的像素增量（`scrollWheelEventPointDeltaAxis2` / `Axis1`）× `meta.scale`。
- **符号（Windows 同一约定）**：`dy > 0` = 内容向下移动（即向上滚），`dx > 0` = 内容向右移动。系统的「自然滚动」设置已经体现在数值里。
- 同方向的事件 50ms 内合并成一行（从该行第一个事件起算）：`t`、`x`、`y` 取第一个，`dx`、`dy` 累加。「方向」= 绝对值较大的那个轴及其正负号。`dx`、`dy` 都为 0 的事件（手势起止）忽略。

## 点击事件（CGEventTap）
- `CGEvent.tapCreate(.cgSessionEventTap, .headInsertEventTap, .listenOnly)` 监听 left/right mouseDown/Up，挂在主 run loop。
- **时间戳换算（实测）**：`CGEvent.timestamp` 是**纳秒**，与 `mach_absolute_time` 同源（Apple 芯片 timebase 125/3，已换算为 ns），所以 `主机秒 = CGEvent.timestamp / 1e9`，再减 `firstFramePTS`。实测：事件时间戳 / 1e9 与 `CMClockGetHostTimeClock` 同时基；自测里 6 个合成点击与发送时刻差 ≤ 15ms（多数 < 3ms）。
- 合成事件在 `CGEvent.post` 之前 `timestamp` 为 0；空闲一段时间后的第一个合成事件偶有约 30ms 延迟（HID 唤醒），自测里先发一个 mouseMoved 唤醒。真实点击不受影响。
- 创建并 `tapEnable` 之后必须再查 `CGEvent.tapIsEnabled`。应用换签名后原来的辅助功能授权会失效（`AXIsProcessTrusted()` 为 false），实测这时 `.listenOnly` 的 `tapCreate` 仍返回非空，但 tap 处于未启用状态，收不到任何事件。创建失败和未启用都按失败处理：清理 tap、`meta.clickTap=false`、输出 `warning` 事件，位置轨迹照常记录。

## 按键与插入点
- 同一个 CGEventTap 增加 `keyDown`；收不到按键（例如缺少输入监控权限）时只写 stderr 日志，不报错。
- 每次按键后在独立串行队列上用辅助功能 API 查插入点：`AXFocusedUIElement` → `AXSelectedTextRange` → `AXBoundsForRange`（取插入点前一个字符的右边缘；失败再试后一字符、零长度范围），`AXUIElementSetMessagingTimeout` 0.2s。按键后约 30ms 查询，同一时段的按键共用一次结果。查询不阻塞事件回调。
- **输入法组字（拼音等）期间的来源**（`caretSources`）：
  - `ax`：`AXSelectedTextRange` 末尾的字符边界（组字时插入点在组字文本末尾，TextEdit/Safari 实测可用）。
  - `marked`：选区取不到边界时，用 `AXTextInputMarkedRange`（组字区间）末尾字符的右边缘。
  - `ime`：以上都失败（或焦点元素都取不到）时，用输入法候选窗口位置近似：`CGWindowListCopyWindowInfo` 里属于输入法进程（`TISCopyCurrentKeyboardInputSource` 的 bundle id）或前台应用（系统拼音的候选条由前台应用进程托管）、layer>0、高 10–160 点、宽 ≤ 900 点、与焦点输入框（扩 40 点）相交的窗口；插入点取窗口左缘右移 16 点、窗口上缘上方一行。只有行位置准，水平位置是组字起点而非末尾（近似）。
  - 三者都没有时省略 `caret`，由消费端借用段内最近的插入点。
  - 诊断：`SCK_DEBUG_CARET=1` 输出每步耗时和错误码；`SCK_DEBUG_CARET_SKIP=ax,marked,ime` 禁用指定来源（用来测试后备）。

## Windows（wgc-recorder）差异
Windows 版是 C# 程序 `native/recorder-win/`（Windows.Graphics.Capture + Media Foundation + WASAPI），产出 `resources/bin/win32-x64/wgc-recorder.exe`。命令、事件、文件名和上面一致，下面只写不同的地方。除此之外多一个自测命令：`wgc-recorder selftest --out <dir>`（显示器、窗口各录 6 秒并逐项检查，退出码 0 = 通过）。

- **时钟**：QPC（`QueryPerformanceCounter`）秒，不含「主机时间」概念。视频 PTS 用 WGC 帧的 `SystemRelativeTime`（和 QPC 同一个时基），音频用 WASAPI 数据包的 QPC 位置，输入事件在回调里取 QPC。`meta.firstFramePTS` = 首帧的 QPC 秒；`clockOffsetHostMinusUptime` 写 0；`meta.platform` = `"win32"`。cursor.jsonl 的 `t` 仍是「相对首帧的秒数」（首帧之前的位置采样 `t` 为负）。
- **坐标**：Windows 没有「点」，一律是**物理像素**（程序是 PerMonitorV2 DPI 感知）。`list` 里显示器的 `width/height` 与 `pixelWidth/pixelHeight` 相同，`scale` = 显示器有效 DPI / 96；窗口 `frame` 是 DWM 可见边框（不含阴影）的物理像素、全局坐标。`meta.sizePixels` 是画面像素，`sizePoints` = 像素 / `scale`（四舍五入），`scale` 同上。cursor.jsonl 坐标 = 屏幕物理像素减去显示器原点（窗口模式减去窗口可见边框原点）。
- **id**：显示器 id = 设备名 `\\.\DISPLAYn` 里的 n（稳定；取不到或重复时从 100 起顺延）；窗口 id = HWND 数值（64 位整数）。`bundleId` = exe 文件名，`appName` = exe 的文件说明（取不到用进程名）。窗口过滤：可见、未最小化、未被系统隐藏、非工具窗口、有标题、不小于 100×100 物理像素、不是本进程。
- **`--exclude-pid`**：接受（带不带值都行）但录制程序自己不处理。显示器模式下由 Electron 给自己的窗口设置 `setContentProtection(true)` 来排除，所以 `meta.excludedApp` 在传了该参数的显示器模式下为 `true`，并多一个字段 `excludeMethod: "content-protection"`；窗口模式忽略（`excludedApp=false`）。
- **`permissions`**：`screen`、`accessibility` 永远是 `true`（Windows 没有这两项权限）。`microphone` 读系统隐私设置：有默认录音设备且没被关 → `granted`；在「设置 → 隐私 → 麦克风」被关，或没有输入设备 → `denied`（不会出现 `notDetermined/restricted`）。`micName` 是默认录音设备名，没有设备时不输出。`--request` 对桌面应用没有系统弹窗，只返回当前状态。
- **`caretSources`**：键是 `{uia, guithread}`（UIA TextPattern 优先，取不到再用 `GetGUIThreadInfo`），不是 mac 的 `{ax, marked, ime}`。`src/core` 不读这个字段。
- **按键**：低级键盘钩子，只记时间；带 Ctrl / Alt / Win 的组合键和单独按 Shift、Ctrl、Alt、Win、CapsLock 不算。点击：低级鼠标钩子，只记左、右键，`buttons` 位掩码 1=左 2=右 4=中。安装失败时输出 `warning`（`mouse hook failed: clicks not recorded`），`meta.clickTap=false`。
- **音频**：系统声音是 WASAPI loopback（AAC 立体声），麦克风是 WASAPI 捕获（AAC 单声道）。设备打不开时输出 `warning`（`system audio unavailable: ...` / `mic audio unavailable: ...`）并照常录，`started` 里 `systemAudio`/`mic` 是实际生效的。loopback 在系统静音时没有数据，程序用静音补齐时间线。`level` 的 dBFS 是该 100ms 窗口内的 RMS。
- **编码**：Media Foundation Sink Writer，优先硬件 H.264（High，无 B 帧），不可用或第一帧写入失败时退回软件编码，`meta.encoder` = `hardware|software`。画面不含光标，Win11 上去掉黄框（`IsBorderRequired=false`），Win10 有黄框。窗口尺寸变化同样不处理。
- **光标样式**：独立线程约 30Hz 调 `GetCursorInfo`。以下情况算隐藏：没有 `CURSOR_SHOWING`、带 `CURSOR_SUPPRESSED`（触摸或笔输入）、光标句柄为空（应用 `SetCursor(NULL)`）、图像全透明。系统光标按 `LoadCursor` 句柄对照：ARROW=`arrow`、IBEAM=`ibeam`、HAND=`pointer`、CROSS=`crosshair`、NO=`notAllowed`、SIZEWE=`resizeEW`、SIZENS=`resizeNS`、SIZENWSE=`resizeNWSE`、SIZENESW=`resizeNESW`。其余一律 `custom`；Windows 没有系统抓手，不会出现 `openHand`、`closedHand`。
- **自定义光标图像**：支持 32 位带透明度、无透明度（按 AND 掩码）和单色光标。反色像素画成黑色并加 1 像素白边，此时图像四周各扩 1 像素，热点随之加 1。`w/h/hx/hy` = 像素 ÷ `meta.scale`（录制目标显示器的缩放，窗口移到别的显示器也不变），保留 4 位小数。最长边超过 256 像素（含白边）或超过 64 种时按 `arrow`。动画光标只取第一帧。读取或转换失败时按可见的 `arrow`，stderr 只记一次。
- **滚轮**：低级鼠标钩子的 `WM_MOUSEWHEEL` / `WM_MOUSEHWHEEL`，一格（120）= 100 × `scale` 像素，触控板的小步长按比例换算，可能是小数。水平方向对系统值取反，使 `dx` 正 = 内容向右。两个轴是分开的消息，各自合并。鼠标钩子安装失败时没有滚轮行。
- **自测**：另外检查光标图像转换、自建窗口切换光标和滚轮方向；会话做不到的项目记为「跳过」并写原因。
- **meta 额外字段**：`platform`、`encoder`、`excludeMethod`（见上）。
