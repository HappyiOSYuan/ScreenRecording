using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace WgcProbe
{
    internal sealed class ColorForm : Form
    {
        public ColorForm(Color color, Rectangle bounds)
        {
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            BackColor = color;
            TopMost = true;
            ShowInTaskbar = false;
            Cursor = Cursors.Arrow;
            Location = bounds.Location;
            Size = bounds.Size;
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x08000000 | 0x00000080; // NOACTIVATE | TOOLWINDOW
                return cp;
            }
        }
    }

    internal static class Err
    {
        public static string Describe(Exception ex)
        {
            string loc = "";
            try
            {
                var st = new System.Diagnostics.StackTrace(ex, true);
                var parts = new List<string>();
                foreach (var f in st.GetFrames())
                {
                    string file = f.GetFileName();
                    if (parts.Count >= 3) break;
                    var m = f.GetMethod();
                    string mn = m != null ? (m.DeclaringType != null ? m.DeclaringType.Name + "." : "") + m.Name : "?";
                    if (file != null) parts.Add(Path.GetFileName(file) + ":" + f.GetFileLineNumber() + " " + mn);
                    else parts.Add(mn + " IL" + f.GetILOffset());
                }
                if (parts.Count == 0 && st.FrameCount > 0)
                {
                    var f0 = st.GetFrame(0);
                    parts.Add((f0.GetMethod() != null ? f0.GetMethod().DeclaringType + "." + f0.GetMethod().Name : "?") + " IL" + f0.GetILOffset());
                }
                loc = " @ " + string.Join(" < ", parts);
            }
            catch (Exception) { }
            return ex.GetType().Name + ": " + ex.Message + loc;
        }
    }

    internal sealed class Report
    {
        private readonly List<string> _lines = new List<string>();
        public void Line(string s) { lock (_lines) _lines.Add(s); }
        public void Item(string name, string status, string detail)
        {
            Line("[" + status + "] " + name + (string.IsNullOrEmpty(detail) ? "" : " - " + detail));
        }
        public string[] Snapshot() { lock (_lines) return _lines.ToArray(); }
    }

    internal static class Program
    {
        private static Control _host;
        private static readonly Report R = new Report();
        private static string _outDir;
        private static bool _ci;

        [STAThread]
        private static int Main(string[] args)
        {
            try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
            try { Console.OutputEncoding = new UTF8Encoding(false); } catch (Exception) { }
            _ci = args.Contains("--ci");
            string baseDir = Path.GetDirectoryName(Environment.ProcessPath) ?? ".";
            for (int i = 0; i + 1 < args.Length; i++)
                if (args[i] == "--out") baseDir = args[i + 1];
            string stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
            _outDir = Path.GetFullPath(_ci && args.Contains("--out") ? baseDir : Path.Combine(baseDir, "结果-" + stamp)); // 统一成反斜杠绝对路径，WinRT 不接受 '/' 
            try { Directory.CreateDirectory(_outDir); } catch (Exception ex) { Console.WriteLine("无法创建结果文件夹: " + ex.Message); return 2; }

            AppDomain.CurrentDomain.UnhandledException += (s, e) =>
            {
                R.Item("未处理的异常", "失败", (e.ExceptionObject is Exception ee ? Err.Describe(ee) : e.ExceptionObject.ToString()));
                WriteReport();
            };

            _host = new Control();
            var h = _host.Handle; // 创建句柄，供工作线程 Invoke
            var worker = new Thread(WorkerMain) { IsBackground = false, Name = "probe" };
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
            Application.Run();
            worker.Join();
            return 0;
        }

        private static void Say(string s)
        {
            try { Console.WriteLine(s); } catch (Exception) { }
        }

        private static void WriteReport()
        {
            try
            {
                var lines = R.Snapshot();
                if (lines.Length > 60)
                    lines = lines.Take(59).Concat(new[] { "...（报告超过 60 行，已截断）" }).ToArray();
                File.WriteAllLines(Path.Combine(_outDir, "report.txt"), lines, new UTF8Encoding(true));
            }
            catch (Exception ex) { Say("写报告失败: " + ex.Message); }
        }

        private static void WorkerMain()
        {
            try
            {
                try { new ProbeRun(_host, R, _outDir, _ci).Run(); }
                catch (Exception ex) { R.Item("主流程", "失败", Err.Describe(ex)); }
            }
            finally
            {
                WriteReport();
                Say("");
                Say("========== 报告 ==========");
                foreach (var l in R.Snapshot()) Say(l);
                Say("结果文件夹: " + _outDir);
                try { _host.BeginInvoke(new Action(Application.ExitThread)); } catch (Exception) { Application.ExitThread(); }
            }
        }
    }

    internal sealed class ProbeRun
    {
        private readonly Control _host;
        private readonly Report R;
        private readonly string _dir;
        private readonly bool _ci;

        // 输入记录
        private readonly object _evLock = new object();
        private readonly List<string> _events = new List<string>();
        private int _clicks, _keys;
        private IntPtr _mouseHook = IntPtr.Zero, _keyHook = IntPtr.Zero;
        private Native.HookProc _mouseProc, _keyProc;
        private readonly BlockingCollection<double> _keyQueue = new BlockingCollection<double>();
        private int _caretUia, _caretGui, _caretFail;
        private volatile bool _stopAll;

        public ProbeRun(Control host, Report report, string dir, bool ci)
        {
            _host = host; R = report; _dir = dir; _ci = ci;
        }

        private static void Say(string s) { try { Console.WriteLine(s); } catch (Exception) { } }
        private static string F(double v, int d = 3) { return v.ToString("F" + d, CultureInfo.InvariantCulture); }

        public void Run()
        {
            Say("=== 屏幕录制 Windows 技术验证小样 (W0) ===");
            Say("整个测试约 30 秒。录制期间请：移动鼠标、点几下、在任意输入框里打几个字。");
            Say("提示：请先打开记事本等输入框，放在屏幕左上角，不要放在屏幕正中央（中央会出现一个品红色方块）。");
            if (!_ci)
            {
                Say("准备好后按回车键开始……");
                try { Console.ReadLine(); } catch (Exception) { }
            }

            R.Line("ScreenRecording Windows W0 报告 " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture) + (_ci ? " (CI 模式)" : ""));

            Safe("系统信息", SysInfo);
            Safe("屏幕与窗口列表", ListThings);

            Native.timeBeginPeriod(1);
            try { Safe("录制与输入采集", RecordMain); }
            finally { Native.timeEndPeriod(1); }

            Safe("鼠标不在画面里", CursorNotInFrame);
        }

        private void Safe(string name, Action a)
        {
            try { a(); }
            catch (Exception ex) { R.Item(name, "失败", Err.Describe(ex)); }
        }

        // ---------- 1. 系统信息 ----------
        private void SysInfo()
        {
            var v = Environment.OSVersion.Version;
            R.Item("系统信息", "通过", "Windows " + v + (v.Build >= 22000 ? " (Win11)" : " (Win10)") + " CPU=" + RuntimeInformation.OSArchitecture + " 进程=" + RuntimeInformation.ProcessArchitecture);
            foreach (var sc in Screen.AllScreens)
            {
                string dpiText = "?";
                try
                {
                    var c = new Native.POINT { X = sc.Bounds.X + sc.Bounds.Width / 2, Y = sc.Bounds.Y + sc.Bounds.Height / 2 };
                    var hm = Native.MonitorFromPoint(c, 2);
                    uint dx, dy;
                    if (Native.GetDpiForMonitor(hm, 0, out dx, out dy) == 0) dpiText = (dx * 100 / 96) + "%";
                }
                catch (Exception) { }
                R.Line("  屏幕 " + sc.DeviceName.TrimStart('\\', '.') + " " + sc.Bounds.Width + "x" + sc.Bounds.Height + " 缩放" + dpiText + (sc.Primary ? " 主屏" : ""));
            }
        }

        // ---------- 2. 列表 ----------
        private void ListThings()
        {
            var sb = new StringBuilder();
            int count = 0;
            Native.EnumWindows((hwnd, lp) =>
            {
                try
                {
                    if (!Native.IsWindowVisible(hwnd)) return true;
                    int len = Native.GetWindowTextLength(hwnd);
                    if (len <= 0) return true;
                    int cloaked;
                    if (Native.DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
                    if ((Native.GetWindowLong(hwnd, -20) & 0x80) != 0) return true; // TOOLWINDOW
                    Native.RECT r;
                    if (!Native.GetWindowRect(hwnd, out r) || r.Right - r.Left <= 1 || r.Bottom - r.Top <= 1) return true;
                    var buf = new char[len + 1];
                    int n = Native.GetWindowText(hwnd, buf, buf.Length);
                    string t = new string(buf, 0, n);
                    if (t.Length > 20) t = t.Substring(0, 20);
                    count++;
                    sb.AppendLine(t + "  (" + (r.Right - r.Left) + "x" + (r.Bottom - r.Top) + ")");
                }
                catch (Exception) { }
                return true;
            }, IntPtr.Zero);
            File.WriteAllText(Path.Combine(_dir, "windows.txt"), sb.ToString(), new UTF8Encoding(true));
            R.Item("窗口列表", count > 0 ? "通过" : "失败", "屏幕 " + Screen.AllScreens.Length + " 块，可录制窗口 " + count + " 个（详见 windows.txt，标题只留前 20 字）");
        }

        // ---------- 3-5. 录制 ----------
        private void RecordMain()
        {
            const int seconds = 8;
            var primary = Screen.PrimaryScreen;
            var pb = primary.Bounds;
            var magRect = new Rectangle(pb.X + (pb.Width - 300) / 2, pb.Y + (pb.Height - 200) / 2, 300, 200);

            var cap = new ScreenCapture(Native.MonitorFromPoint(new Native.POINT { X = pb.X + 1, Y = pb.Y + 1 }, 1), Path.Combine(_dir, "screen.mp4"));
            var sys = new AudioRecorder(true, Path.Combine(_dir, "system.wav"));
            var mic = new AudioRecorder(false, Path.Combine(_dir, "mic.wav"));
            var cursorLog = new List<string>(1100);
            int cursorSamples = 0;
            double cursorFirst = 0, cursorLast = 0;
            ColorForm mag = null;
            Form inputForm = null;
            bool affinityOk = false;
            string affinityErr = "";
            System.Media.SoundPlayer tone = null;
            Thread cursorThread = null, caretThread = null, simThread = null;
            bool captureStarted = false;
            string captureErr = null;

            try
            {
                // 输入钩子（在 UI 线程安装，需要消息循环）
                Safe("输入钩子", () => _host.Invoke(new Action(InstallHooks)));

                _host.Invoke(new Action(() =>
                {
                    try
                    {
                        mag = new ColorForm(Color.FromArgb(255, 0, 255), magRect);
                        mag.Show();
                        affinityOk = Native.SetWindowDisplayAffinity(mag.Handle, Native.WDA_EXCLUDEFROMCAPTURE);
                        if (!affinityOk) affinityErr = "Win32 错误 " + Marshal.GetLastWin32Error();
                    }
                    catch (Exception ex) { affinityErr = ex.Message; }
                }));

                Safe("系统声音录制启动", sys.Start);
                Safe("麦克风录制启动", mic.Start);

                try { cap.Start(); captureStarted = true; }
                catch (Exception ex) { captureErr = Err.Describe(ex); }

                try { tone = SineTone.Create(seconds + 1); tone.Play(); } catch (Exception ex) { R.Line("  播放正弦波失败: " + ex.Message); }

                caretThread = new Thread(CaretLoop) { IsBackground = true };
                caretThread.SetApartmentState(ApartmentState.MTA);
                caretThread.Start();

                cursorThread = new Thread(() =>
                {
                    double next = Native.QpcSeconds();
                    while (!_stopAll)
                    {
                        double now = Native.QpcSeconds();
                        if (now >= next)
                        {
                            Native.POINT p;
                            if (Native.GetCursorPos(out p))
                            {
                                if (cursorSamples == 0) cursorFirst = now;
                                cursorLast = now;
                                cursorSamples++;
                                cursorLog.Add("{\"t\":" + F(now, 6) + ",\"x\":" + p.X + ",\"y\":" + p.Y + "}");
                            }
                            next += 0.008;
                            if (next < now - 0.1) next = now + 0.008;
                        }
                        else Thread.Sleep(1);
                    }
                }) { IsBackground = true };
                cursorThread.Start();

                Say("");
                Say(">>> 现在开始录制 " + seconds + " 秒：请移动鼠标、点几下、在任意输入框里打几个字 <<<");
                if (_ci)
                {
                    _host.Invoke(new Action(() =>
                    {
                        try
                        {
                            inputForm = new Form { Text = "probe-input", StartPosition = FormStartPosition.Manual, Location = new Point(pb.X + 20, pb.Y + 20), Size = new Size(360, 90), TopMost = true };
                            var tb = new TextBox { Dock = DockStyle.Fill };
                            inputForm.Controls.Add(tb);
                            inputForm.Show();
                            inputForm.Activate();
                            Native.SetForegroundWindow(inputForm.Handle);
                            tb.Focus();
                        }
                        catch (Exception ex) { R.Line("  CI 输入窗口创建失败: " + Err.Describe(ex)); }
                    }));
                    Thread.Sleep(300);
                    simThread = new Thread(() => Simulate(pb)) { IsBackground = true };
                    simThread.Start();
                }

                Thread.Sleep(seconds * 500);
                cap.RequestSnapshot();
                for (int i = 0; i < 40 && cap.SnapPixels == null && cap.SnapError == null; i++) Thread.Sleep(50);
                Thread.Sleep(seconds * 500 - 100);
            }
            finally
            {
                _stopAll = true;
                Say("录制结束，正在收尾……");
                Safe("停止屏幕捕获", cap.Stop);
                Safe("停止系统声音", sys.Stop);
                Safe("停止麦克风", mic.Stop);
                try { tone?.Stop(); } catch (Exception) { }
                try { cursorThread?.Join(2000); } catch (Exception) { }
                try { _keyQueue.CompleteAdding(); caretThread?.Join(3000); } catch (Exception) { }
                try { simThread?.Join(3000); } catch (Exception) { }
                try { _host.Invoke(new Action(RemoveHooks)); } catch (Exception) { }
                try { _host.Invoke(new Action(() => { if (mag != null) { mag.Close(); mag.Dispose(); } if (inputForm != null) { inputForm.Close(); inputForm.Dispose(); } })); } catch (Exception) { }
            }

            // ---- 写文件 ----
            try { File.WriteAllLines(Path.Combine(_dir, "cursor.jsonl"), cursorLog, new UTF8Encoding(false)); } catch (Exception) { }
            try { lock (_evLock) File.WriteAllLines(Path.Combine(_dir, "events.jsonl"), _events, new UTF8Encoding(false)); } catch (Exception) { }

            // ---- 屏幕 ----
            if (!captureStarted)
            {
                R.Item("屏幕录制", "失败", captureErr);
            }
            else
            {
                double[] t;
                lock (cap) t = cap.FrameTimes.ToArray();
                long size = 0;
                try { size = new FileInfo(Path.Combine(_dir, "screen.mp4")).Length; } catch (Exception) { }
                if (t.Length >= 2)
                {
                    double first = t[0], last = t[t.Length - 1], maxGap = 0;
                    for (int i = 1; i < t.Length; i++) maxGap = Math.Max(maxGap, t[i] - t[i - 1]);
                    double fps = (t.Length - 1) / Math.Max(0.001, last - first);
                    bool ok = cap.TranscodeError == null && size > 1000;
                    R.Item("屏幕录制", ok ? "通过" : "失败", cap.Width + "x" + cap.Height + " 帧数=" + t.Length + " 平均" + F(fps, 1) + "fps 最大帧间隔" + F(maxGap * 1000, 0) + "ms mp4=" + (size / 1024) + "KB" + (cap.Dropped > 0 ? " 编码队列丢帧=" + cap.Dropped : "") + (cap.TranscodeError != null ? " 编码错误:" + cap.TranscodeError : ""));
                    R.Line("  帧时间戳(SystemRelativeTime 秒) 首=" + F(first) + " 末=" + F(last));
                }
                else
                {
                    R.Item("屏幕录制", "失败", "只收到 " + t.Length + " 帧" + (cap.TranscodeError != null ? " 编码错误:" + cap.TranscodeError : "") + (cap.SnapError != null ? " " + cap.SnapError : ""));
                }
                R.Item("鼠标不录进画面(设置)", cap.CursorCaptureDisabled ? "通过" : "失败", "IsCursorCaptureEnabled=false" + (cap.CursorCaptureDisabled ? " 已设置" : " 设置失败"));
                R.Item("黄框", cap.BorderInfo.Contains("无黄框") ? "通过" : "失败", cap.BorderInfo);
                if (t.Length > 0 && cursorSamples > 0)
                    R.Line("  时钟对比(QPC 秒) 视频首帧=" + F(t[0]) + " 光标首样本=" + F(cursorFirst));
            }

            // ---- 声音 ----
            ReportAudio("系统声音(WASAPI loopback)", sys, true);
            ReportAudio("麦克风(WASAPI capture)", mic, false);

            // ---- 光标采样 ----
            double dur = cursorLast - cursorFirst;
            R.Item("鼠标位置采样", cursorSamples > 300 ? "通过" : "失败", cursorSamples + " 次，平均间隔 " + (cursorSamples > 1 ? F(dur * 1000 / (cursorSamples - 1), 1) : "?") + "ms（目标 8ms）");

            // ---- 钩子 ----
            R.Item("鼠标点击钩子", _mouseHook != IntPtr.Zero ? (_clicks > 0 ? "通过" : "失败") : "失败", "记录点击 " + _clicks + " 次" + (_mouseHook == IntPtr.Zero ? "（钩子安装失败）" : (_clicks == 0 ? "（若你没点击，则不算问题）" : "")));
            R.Item("键盘钩子", _keyHook != IntPtr.Zero ? (_keys > 0 ? "通过" : "失败") : "失败", "记录按键 " + _keys + " 次，仅记时间" + (_keyHook == IntPtr.Zero ? "（钩子安装失败）" : (_keys == 0 ? "（若你没按键，则不算问题）" : "")));
            R.Item("打字位置", _caretUia + _caretGui > 0 ? "通过" : (_keys > 0 ? "失败" : "跳过"), "UIAutomation 成功 " + _caretUia + " 次；GetGUIThreadInfo 成功 " + _caretGui + " 次；都没取到 " + _caretFail + " 次");

            // ---- 自己的窗口不被录进去 ----
            if (!affinityOk)
            {
                R.Item("自身窗口排除", "失败", "SetWindowDisplayAffinity 失败 " + affinityErr);
            }
            else if (cap.SnapPixels == null)
            {
                R.Item("自身窗口排除", "跳过", "没有取到快照帧 " + cap.SnapError);
            }
            else
            {
                int w = cap.SnapWidth, hgt = cap.SnapHeight;
                int rx = magRect.X - pb.X, ry = magRect.Y - pb.Y;
                int mc = 0, total = 0, nonBlack = 0;
                var px = cap.SnapPixels;
                for (int y = Math.Max(0, ry); y < Math.Min(hgt, ry + magRect.Height); y++)
                    for (int x = Math.Max(0, rx); x < Math.Min(w, rx + magRect.Width); x++)
                    {
                        int i = (y * w + x) * 4;
                        total++;
                        if (px[i + 2] > 230 && px[i + 1] < 40 && px[i] > 230) mc++;
                    }
                for (int i = 0; i + 3 < px.Length; i += 4 * 97) if (px[i] + px[i + 1] + px[i + 2] > 30) nonBlack++;
                double frac = total > 0 ? (double)mc / total : 1;
                string blackNote = nonBlack == 0 ? "；注意整帧几乎全黑" : "";
                R.Item("自身窗口排除", frac < 0.01 ? "通过" : "失败", "品红区域 " + total + " 像素中品红占 " + F(frac * 100, 2) + "%" + blackNote);
            }
        }

        private void ReportAudio(string name, AudioRecorder a, bool loopback)
        {
            if (!a.Ok)
            {
                if (!loopback) R.Item(name, "失败", "原因: " + (a.Error.Contains("没有找到") ? "没有麦克风" : a.Error.Contains("拦截") ? "被隐私设置挡住" : "其他") + " | " + a.Error);
                else R.Item(name, "失败", a.Error);
                return;
            }
            bool has = a.Peak > 0.01;
            R.Item(name, has ? "通过" : "失败", a.Format + " 采样帧=" + a.Frames + " 峰值电平=" + F(a.Peak) + (has ? "" : (loopback ? "（可能系统静音，或没有声音输出设备）" : "（麦克风是静音的，若你没出声则不算问题）")));
        }

        // ---------- 钩子 ----------
        private void InstallHooks()
        {
            _mouseProc = MouseProc;
            _keyProc = KeyProc;
            IntPtr hMod = Native.GetModuleHandle(null);
            _mouseHook = Native.SetWindowsHookEx(Native.WH_MOUSE_LL, _mouseProc, hMod, 0);
            _keyHook = Native.SetWindowsHookEx(Native.WH_KEYBOARD_LL, _keyProc, hMod, 0);
        }

        private void RemoveHooks()
        {
            if (_mouseHook != IntPtr.Zero) Native.UnhookWindowsHookEx(_mouseHook);
            if (_keyHook != IntPtr.Zero) Native.UnhookWindowsHookEx(_keyHook);
        }

        private IntPtr MouseProc(int nCode, IntPtr wParam, IntPtr lParam)
        {
            try
            {
                if (nCode >= 0)
                {
                    int msg = wParam.ToInt32();
                    if (msg == 0x201 || msg == 0x204 || msg == 0x207)
                    {
                        var info = Marshal.PtrToStructure<Native.MSLLHOOKSTRUCT>(lParam);
                        string b = msg == 0x201 ? "left" : msg == 0x204 ? "right" : "middle";
                        lock (_evLock)
                        {
                            _clicks++;
                            if (_events.Count < 5000) _events.Add("{\"t\":" + F(Native.QpcSeconds(), 6) + ",\"type\":\"click\",\"button\":\"" + b + "\",\"x\":" + info.pt.X + ",\"y\":" + info.pt.Y + "}");
                        }
                    }
                }
            }
            catch (Exception) { }
            return Native.CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        private IntPtr KeyProc(int nCode, IntPtr wParam, IntPtr lParam)
        {
            try
            {
                if (nCode >= 0)
                {
                    int msg = wParam.ToInt32();
                    if (msg == 0x100 || msg == 0x104)
                    {
                        double t = Native.QpcSeconds();
                        lock (_evLock)
                        {
                            _keys++;
                            if (_events.Count < 5000) _events.Add("{\"t\":" + F(t, 6) + ",\"type\":\"key\"}");
                        }
                        if (!_keyQueue.IsAddingCompleted) _keyQueue.TryAdd(t);
                    }
                }
            }
            catch (Exception) { }
            return Native.CallNextHookEx(_keyHook, nCode, wParam, lParam);
        }

        // ---------- 打字位置 ----------
        private void CaretLoop()
        {
            IntPtr uia = IntPtr.Zero;
            bool uiaTried = false;
            foreach (double t in _keyQueue.GetConsumingEnumerable())
            {
                Thread.Sleep(30);
                bool got = false;
                try
                {
                    if (!uiaTried)
                    {
                        uiaTried = true;
                        try { uia = CreateUia(); } catch (Exception) { uia = IntPtr.Zero; }
                    }
                    if (uia != IntPtr.Zero)
                    {
                        double x, y, w, h;
                        if (TryUiaCaret(uia, out x, out y, out w, out h))
                        {
                            got = true;
                            Interlocked.Increment(ref _caretUia);
                            AddEvent("{\"t\":" + F(t, 6) + ",\"type\":\"caret\",\"src\":\"uia\",\"x\":" + F(x, 0) + ",\"y\":" + F(y, 0) + ",\"w\":" + F(w, 0) + ",\"h\":" + F(h, 0) + "}");
                        }
                    }
                }
                catch (Exception) { }
                try
                {
                    var hwnd = Native.GetForegroundWindow();
                    uint pid;
                    uint tid = Native.GetWindowThreadProcessId(hwnd, out pid);
                    var gi = new Native.GUITHREADINFO { cbSize = Marshal.SizeOf<Native.GUITHREADINFO>() };
                    if (Native.GetGUIThreadInfo(tid, ref gi) && gi.hwndCaret != IntPtr.Zero && (gi.rcCaret.Right > gi.rcCaret.Left || gi.rcCaret.Bottom > gi.rcCaret.Top))
                    {
                        var pt = new Native.POINT { X = gi.rcCaret.Left, Y = gi.rcCaret.Top };
                        Native.ClientToScreen(gi.hwndCaret, ref pt);
                        if (!got)
                        {
                            got = true;
                            Interlocked.Increment(ref _caretGui);
                            AddEvent("{\"t\":" + F(t, 6) + ",\"type\":\"caret\",\"src\":\"guithread\",\"x\":" + pt.X + ",\"y\":" + pt.Y + ",\"w\":" + (gi.rcCaret.Right - gi.rcCaret.Left) + ",\"h\":" + (gi.rcCaret.Bottom - gi.rcCaret.Top) + "}");
                        }
                    }
                }
                catch (Exception) { }
                if (!got) Interlocked.Increment(ref _caretFail);
            }
        }

        private void AddEvent(string s)
        {
            lock (_evLock) if (_events.Count < 5000) _events.Add(s);
        }

        private static IntPtr CreateUia()
        {
            Native.CoInitializeEx(IntPtr.Zero, 0);
            Guid clsid = new Guid("ff48dba4-60ef-4201-aa87-54103eef594e");
            Guid iid = new Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee");
            IntPtr obj;
            int hr = Native.CoCreateInstance(ref clsid, IntPtr.Zero, 1, ref iid, out obj);
            return hr >= 0 ? obj : IntPtr.Zero;
        }

        private static unsafe void Release(IntPtr o)
        {
            if (o == IntPtr.Zero) return;
            ((delegate* unmanaged[Stdcall]<IntPtr, uint>)Native.VTable(o, 2))(o);
        }

        // 依据 UIAutomationClient.h，四个接口都继承 IUnknown（槽 0-2），已在 CI 真机验证通过。
        // IUIAutomation.GetFocusedElement(slot 8) -> IUIAutomationElement.GetCurrentPattern(slot 16, TextPattern=10014)
        // -> IUIAutomationTextPattern.GetSelection(slot 5) -> TextRangeArray.get_Length(3)/GetElement(4)
        // -> TextRange.GetBoundingRectangles(slot 10)
        private static unsafe bool TryUiaCaret(IntPtr uia, out double x, out double y, out double w, out double h)
        {
            x = y = w = h = 0;
            IntPtr elem = IntPtr.Zero, pat = IntPtr.Zero, arr = IntPtr.Zero, range = IntPtr.Zero, sa = IntPtr.Zero;
            try
            {
                if (((delegate* unmanaged[Stdcall]<IntPtr, IntPtr*, int>)Native.VTable(uia, 8))(uia, &elem) < 0 || elem == IntPtr.Zero) return false;
                if (((delegate* unmanaged[Stdcall]<IntPtr, int, IntPtr*, int>)Native.VTable(elem, 16))(elem, 10014, &pat) < 0 || pat == IntPtr.Zero) return false;
                if (((delegate* unmanaged[Stdcall]<IntPtr, IntPtr*, int>)Native.VTable(pat, 5))(pat, &arr) < 0 || arr == IntPtr.Zero) return false;
                int len = 0;
                if (((delegate* unmanaged[Stdcall]<IntPtr, int*, int>)Native.VTable(arr, 3))(arr, &len) < 0 || len < 1) return false;
                if (((delegate* unmanaged[Stdcall]<IntPtr, int, IntPtr*, int>)Native.VTable(arr, 4))(arr, 0, &range) < 0 || range == IntPtr.Zero) return false;
                if (((delegate* unmanaged[Stdcall]<IntPtr, IntPtr*, int>)Native.VTable(range, 10))(range, &sa) < 0 || sa == IntPtr.Zero) return false;
                int lb, ub;
                Native.SafeArrayGetLBound(sa, 1, out lb);
                Native.SafeArrayGetUBound(sa, 1, out ub);
                int count = ub - lb + 1;
                if (count < 4) return false;
                IntPtr data;
                if (Native.SafeArrayAccessData(sa, out data) < 0) return false;
                var d = new double[4];
                Marshal.Copy(data, d, 0, 4);
                Native.SafeArrayUnaccessData(sa);
                x = d[0]; y = d[1]; w = d[2]; h = d[3];
                return true;
            }
            finally
            {
                if (sa != IntPtr.Zero) Native.SafeArrayDestroy(sa);
                Release(range); Release(arr); Release(pat); Release(elem);
            }
        }

        // ---------- CI 模式：程序自己动鼠标、点击、按键 ----------
        private void Simulate(Rectangle pb)
        {
            try
            {
                double t0 = Native.QpcSeconds();
                int clicks = 0, keys = 0;
                while (Native.QpcSeconds() - t0 < 6.5)
                {
                    double e = Native.QpcSeconds() - t0;
                    int x = pb.X + (int)(pb.Width * (0.2 + 0.15 * Math.Sin(e * 2)));
                    int y = pb.Y + (int)(pb.Height * (0.25 + 0.15 * Math.Cos(e * 2)));
                    Native.SetCursorPos(x, y);
                    if (clicks < 3 && e > 1 + clicks * 1.5)
                    {
                        Native.SetCursorPos(pb.X + 200, pb.Y + 55); // 点在输入框上，保持焦点
                        Native.mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
                        Native.mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
                        clicks++;
                    }
                    if (keys < 3 && e > 2 + keys * 1.5)
                    {
                        Native.SendKey((ushort)(0x41 + keys));
                        keys++;
                    }
                    Thread.Sleep(15);
                }
            }
            catch (Exception) { }
        }

        // ---------- 6. 鼠标不在画面里 ----------
        private void CursorNotInFrame()
        {
            var pb = Screen.PrimaryScreen.Bounds;
            var rect = new Rectangle(pb.X + (pb.Width - 500) / 2, pb.Y + (pb.Height - 400) / 2, 500, 400);
            ColorForm white = null;
            ScreenCapture cap = null;
            try
            {
                _host.Invoke(new Action(() => { white = new ColorForm(Color.White, rect); white.Show(); }));
                Thread.Sleep(300);
                int cx = rect.X + rect.Width / 2, cy = rect.Y + rect.Height / 2;
                Native.SetCursorPos(cx, cy);
                cap = new ScreenCapture(Native.MonitorFromPoint(new Native.POINT { X = pb.X + 1, Y = pb.Y + 1 }, 1), null);
                try { cap.Start(); }
                catch (Exception ex) { R.Item("鼠标不在画面里", "失败", Err.Describe(ex)); cap = null; return; }
                for (int i = 0; i < 10; i++) { Native.SetCursorPos(cx, cy); Thread.Sleep(80); }
                cap.RequestSnapshot();
                for (int i = 0; i < 40 && cap.SnapPixels == null && cap.SnapError == null; i++) Thread.Sleep(50);
                cap.Stop();
                if (cap.SnapPixels == null)
                {
                    R.Item("鼠标不在画面里", "跳过", "没有取到帧 " + cap.SnapError);
                    return;
                }
                int w = cap.SnapWidth, hgt = cap.SnapHeight;
                int rx = cx - pb.X, ry = cy - pb.Y;
                int nonWhite = 0, total = 0;
                var px = cap.SnapPixels;
                for (int y = Math.Max(0, ry - 4); y < Math.Min(hgt, ry + 64); y++)
                    for (int x = Math.Max(0, rx - 4); x < Math.Min(w, rx + 48); x++)
                    {
                        int i = (y * w + x) * 4;
                        total++;
                        if (px[i] < 235 || px[i + 1] < 235 || px[i + 2] < 235) nonWhite++;
                    }
                R.Item("鼠标不在画面里", nonWhite == 0 ? "通过" : "失败", "光标附近 " + total + " 像素中非白色 " + nonWhite + " 个" + (nonWhite == 0 ? "" : "（可能鼠标被录进去了，或白窗口没盖住）"));
            }
            finally
            {
                try { cap?.Stop(); } catch (Exception) { }
                try { _host.Invoke(new Action(() => { if (white != null) { white.Close(); white.Dispose(); } })); } catch (Exception) { }
            }
        }
    }
}
