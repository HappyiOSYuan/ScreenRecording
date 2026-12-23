using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace WgcRecorder
{
    internal sealed class InputEvent
    {
        public double T;        // QPC 秒（绝对）
        public string Kind;     // pos | click | key | window | cursorImage | shape | scroll
        public int X, Y, W, H;  // 位置/点击/滚轮：已减原点；window：全局
        public int Buttons;
        public string Type;     // down | up
        public string Button;   // left | right
        public bool HasCaret;
        public int CX, CY, CW, CH;
        public CursorImage Image;   // cursorImage
        public int ShapeId;         // shape：图像 id，-1 = 隐藏
        public double DX, DY;       // scroll：像素，dy 正 = 内容向下，dx 正 = 内容向右
    }

    internal struct CaretResult
    {
        public bool Ok;
        public string Source;
        public int X, Y, W, H;  // 屏幕物理像素
    }

    /// <summary>取打字位置：先 UIA TextPattern，再 GetGUIThreadInfo。在独立线程里做，主调用方带超时。</summary>
    internal sealed class CaretWorker
    {
        private sealed class Req { public ManualResetEventSlim Done = new ManualResetEventSlim(false); public CaretResult Res; }

        private BlockingCollection<Req> _q;

        private void Spawn()
        {
            var q = new BlockingCollection<Req>();
            _q = q;
            var t = new Thread(() =>
            {
                IntPtr uia = IntPtr.Zero;
                bool tried = false;
                foreach (var r in q.GetConsumingEnumerable())
                {
                    if (!tried)
                    {
                        tried = true;
                        try { uia = CreateUia(); } catch (Exception) { uia = IntPtr.Zero; }
                    }
                    try { r.Res = QueryOnce(uia); } catch (Exception) { r.Res = default(CaretResult); }
                    r.Done.Set();
                }
            }) { IsBackground = true, Name = "caret" };
            t.SetApartmentState(ApartmentState.MTA);
            t.Start();
        }

        public CaretResult Query(int timeoutMs)
        {
            if (_q == null) Spawn();
            var r = new Req();
            _q.Add(r);
            if (!r.Done.Wait(timeoutMs))
            {
                // 工作线程卡住了：丢掉它，下次重建
                try { _q.CompleteAdding(); } catch (Exception) { }
                _q = null;
                return default(CaretResult);
            }
            return r.Res;
        }

        public void Close()
        {
            try { _q?.CompleteAdding(); } catch (Exception) { }
            _q = null;
        }

        private static CaretResult QueryOnce(IntPtr uia)
        {
            double x, y, w, h;
            if (uia != IntPtr.Zero && TryUiaCaret(uia, out x, out y, out w, out h))
                return new CaretResult { Ok = true, Source = "uia", X = (int)Math.Round(x), Y = (int)Math.Round(y), W = (int)Math.Round(w), H = (int)Math.Round(h) };
            var hwnd = Native.GetForegroundWindow();
            uint pid;
            uint tid = Native.GetWindowThreadProcessId(hwnd, out pid);
            var gi = new Native.GUITHREADINFO { cbSize = Marshal.SizeOf<Native.GUITHREADINFO>() };
            if (Native.GetGUIThreadInfo(tid, ref gi) && gi.hwndCaret != IntPtr.Zero && (gi.rcCaret.Right > gi.rcCaret.Left || gi.rcCaret.Bottom > gi.rcCaret.Top))
            {
                var pt = new Native.POINT { X = gi.rcCaret.Left, Y = gi.rcCaret.Top };
                Native.ClientToScreen(gi.hwndCaret, ref pt);
                return new CaretResult { Ok = true, Source = "guithread", X = pt.X, Y = pt.Y, W = gi.rcCaret.Right - gi.rcCaret.Left, H = gi.rcCaret.Bottom - gi.rcCaret.Top };
            }
            return default(CaretResult);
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

        // 依据 UIAutomationClient.h，四个接口都继承 IUnknown（槽 0-2），W0 已在真机验证：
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
                if (ub - lb + 1 < 4) return false;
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
                Native.Release(range); Native.Release(arr); Native.Release(pat); Native.Release(elem);
            }
        }
    }

    /// <summary>鼠标位置（约 120Hz）、点击、滚轮、光标样式（约 30Hz）、按键（只记时间）、打字位置、窗口位置。时间用 QPC 绝对秒，写文件时再换成相对首帧。</summary>
    internal sealed class InputTracker
    {
        private readonly bool _windowMode;
        private readonly IntPtr _hwnd;
        private volatile int _ox, _oy;
        private readonly List<InputEvent> _events = new List<InputEvent>(8192);
        private readonly object _lock = new object();
        private readonly BlockingCollection<InputEvent> _keyQueue = new BlockingCollection<InputEvent>();
        private Thread _hookThread, _sampler, _caretThread;
        private uint _hookThreadId;
        private volatile bool _stop;
        private IntPtr _mouseHook = IntPtr.Zero, _keyHook = IntPtr.Zero;
        private Native.HookProc _mouseProc, _keyProc;
        private int _buttons;
        private readonly CaretWorker _caretWorker = new CaretWorker();
        private readonly double _scale;
        private CursorShapeRecorder _shapes;

        public bool ClickTap, KeyTap;
        public int ClickEvents, KeyEvents, CaretSamples, CursorSamples, CaretUia, CaretGui;
        public int WindowLastX, WindowLastY, WindowLastW, WindowLastH;
        public int CursorImageLines, ShapeLines, ScrollLines;   // WriteJsonl 之后有效

        public InputTracker(bool windowMode, IntPtr hwnd, int originX, int originY, double scale)
        {
            _scale = scale > 0 ? scale : 1.0;
            _windowMode = windowMode;
            _hwnd = hwnd;
            _ox = originX;
            _oy = originY;
        }

        public void Start()
        {
            var ready = new ManualResetEventSlim(false);
            _hookThread = new Thread(() => HookLoop(ready)) { IsBackground = true, Name = "hooks" };
            _hookThread.SetApartmentState(ApartmentState.STA);
            _hookThread.Start();
            ready.Wait(3000);
            _sampler = new Thread(SampleLoop) { IsBackground = true, Name = "cursor", Priority = ThreadPriority.AboveNormal };
            _sampler.Start();
            _caretThread = new Thread(CaretLoop) { IsBackground = true, Name = "caret-queue" };
            _caretThread.Start();
            // 读光标样式失败不能影响录制
            try
            {
                _shapes = new CursorShapeRecorder(_scale, Add);
                _shapes.Start();
            }
            catch (Exception ex) { Out.Log("cursor shape: " + Err.Describe(ex)); }
        }

        public void Stop()
        {
            _stop = true;
            try { _shapes?.Stop(); } catch (Exception) { }
            try { _sampler?.Join(2000); } catch (Exception) { }
            if (_hookThreadId != 0) Native.PostThreadMessage(_hookThreadId, Native.WM_QUIT, UIntPtr.Zero, IntPtr.Zero);
            try { _hookThread?.Join(2000); } catch (Exception) { }
            try { _keyQueue.CompleteAdding(); _caretThread?.Join(1500); } catch (Exception) { }
            _caretWorker.Close();
        }

        // ---------- 钩子（独立线程 + 消息循环；回调里只入队，不做耗时操作） ----------
        private void HookLoop(ManualResetEventSlim ready)
        {
            try
            {
                _hookThreadId = Native.GetCurrentThreadId();
                _mouseProc = MouseProc;
                _keyProc = KeyProc;
                IntPtr hMod = Native.GetModuleHandle(null);
                _mouseHook = Native.SetWindowsHookEx(Native.WH_MOUSE_LL, _mouseProc, hMod, 0);
                _keyHook = Native.SetWindowsHookEx(Native.WH_KEYBOARD_LL, _keyProc, hMod, 0);
                ClickTap = _mouseHook != IntPtr.Zero;
                KeyTap = _keyHook != IntPtr.Zero;
                if (!ClickTap) Out.Warning("mouse hook failed: clicks not recorded");
                if (!KeyTap) Out.Log("keyboard hook failed: keys not recorded");
            }
            finally { ready.Set(); }
            Native.MSG msg;
            while (Native.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                Native.TranslateMessage(ref msg);
                Native.DispatchMessage(ref msg);
            }
            if (_mouseHook != IntPtr.Zero) Native.UnhookWindowsHookEx(_mouseHook);
            if (_keyHook != IntPtr.Zero) Native.UnhookWindowsHookEx(_keyHook);
        }

        private void Add(InputEvent e) { lock (_lock) _events.Add(e); }

        private IntPtr MouseProc(int nCode, IntPtr wParam, IntPtr lParam)
        {
            try
            {
                if (nCode >= 0)
                {
                    int msg = wParam.ToInt32();
                    int bit = 0; string btn = null; string type = null;
                    switch (msg)
                    {
                        case 0x201: bit = 1; btn = "left"; type = "down"; break;
                        case 0x202: bit = 1; btn = "left"; type = "up"; break;
                        case 0x204: bit = 2; btn = "right"; type = "down"; break;
                        case 0x205: bit = 2; btn = "right"; type = "up"; break;
                    }
                    if (btn != null)
                    {
                        var info = Marshal.PtrToStructure<Native.MSLLHOOKSTRUCT>(lParam);
                        _buttons = type == "down" ? (_buttons | bit) : (_buttons & ~bit);
                        Add(new InputEvent { T = Native.QpcSeconds(), Kind = "click", Type = type, Button = btn, X = info.pt.X - _ox, Y = info.pt.Y - _oy, Buttons = _buttons });
                        Interlocked.Increment(ref ClickEvents);
                    }
                    else if (msg == 0x20A || msg == 0x20E) // WM_MOUSEWHEEL / WM_MOUSEHWHEEL
                    {
                        var info = Marshal.PtrToStructure<Native.MSLLHOOKSTRUCT>(lParam);
                        short delta = unchecked((short)(info.mouseData >> 16));
                        if (delta != 0)
                        {
                            double px = delta / 120.0 * 100.0 * _scale; // 一格 = 100 × scale 像素
                            // 垂直：正 = 向上滚 = 内容向下。水平：系统的正值是向右滚（内容向左），所以取反。
                            Add(new InputEvent
                            {
                                T = Native.QpcSeconds(), Kind = "scroll", X = info.pt.X - _ox, Y = info.pt.Y - _oy,
                                DX = msg == 0x20E ? -px : 0, DY = msg == 0x20A ? px : 0
                            });
                        }
                    }
                }
            }
            catch (Exception) { }
            return Native.CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        private static bool Down(int vk) { return (Native.GetAsyncKeyState(vk) & 0x8000) != 0; }

        private IntPtr KeyProc(int nCode, IntPtr wParam, IntPtr lParam)
        {
            try
            {
                if (nCode >= 0)
                {
                    int msg = wParam.ToInt32();
                    if (msg == 0x100 || msg == 0x104)
                    {
                        var info = Marshal.PtrToStructure<Native.KBDLLHOOKSTRUCT>(lParam);
                        uint vk = info.vkCode;
                        bool modifierKey = (vk >= 0x10 && vk <= 0x12) || vk == 0x14 || vk == 0x5B || vk == 0x5C || (vk >= 0xA0 && vk <= 0xA5) || vk == 0x90 || vk == 0x91;
                        bool combo = Down(0x11) || Down(0x12) || Down(0x5B) || Down(0x5C); // Ctrl / Alt / Win 组合键不算
                        if (!modifierKey && !combo)
                        {
                            var e = new InputEvent { T = Native.QpcSeconds(), Kind = "key" };
                            Add(e);
                            Interlocked.Increment(ref KeyEvents);
                            if (!_keyQueue.IsAddingCompleted) _keyQueue.TryAdd(e);
                        }
                    }
                }
            }
            catch (Exception) { }
            return Native.CallNextHookEx(_keyHook, nCode, wParam, lParam);
        }

        // ---------- 鼠标位置与窗口位置 ----------
        private void SampleLoop()
        {
            const double interval = 1.0 / 120;
            double next = Native.QpcSeconds();
            double nextWindow = next;
            while (!_stop)
            {
                double now = Native.QpcSeconds();
                if (now < next) { Thread.Sleep(1); continue; }
                next += interval;
                if (next < now - 0.1) next = now + interval;
                if (_windowMode)
                {
                    int x, y, w, h;
                    if (Screens.WindowFrame(_hwnd, out x, out y, out w, out h))
                    {
                        _ox = x; _oy = y;
                        WindowLastX = x; WindowLastY = y; WindowLastW = w; WindowLastH = h;
                        if (now >= nextWindow)
                        {
                            nextWindow = now + 0.1;
                            Add(new InputEvent { T = now, Kind = "window", X = x, Y = y, W = w, H = h });
                        }
                    }
                }
                Native.POINT p;
                if (Native.GetCursorPos(out p))
                {
                    int b = (Down(1) ? 1 : 0) | (Down(2) ? 2 : 0) | (Down(4) ? 4 : 0);
                    Add(new InputEvent { T = now, Kind = "pos", X = p.X - _ox, Y = p.Y - _oy, Buttons = b });
                    Interlocked.Increment(ref CursorSamples);
                }
            }
        }

        // ---------- 打字位置：按键后约 30ms 查询，同一时段的按键共用一次结果 ----------
        private void CaretLoop()
        {
            var batch = new List<InputEvent>();
            try
            {
                foreach (var first in _keyQueue.GetConsumingEnumerable())
                {
                    Thread.Sleep(30);
                    batch.Clear();
                    batch.Add(first);
                    InputEvent more;
                    while (_keyQueue.TryTake(out more)) batch.Add(more);
                    var r = _caretWorker.Query(200);
                    if (!r.Ok) r = _caretWorker.Query(200); // 失败重试一次
                    if (!r.Ok) continue;
                    lock (_lock)
                    {
                        foreach (var e in batch)
                        {
                            e.HasCaret = true;
                            e.CX = r.X - _ox; e.CY = r.Y - _oy; e.CW = r.W; e.CH = r.H;
                        }
                    }
                    CaretSamples += batch.Count;
                    if (r.Source == "uia") CaretUia += batch.Count; else CaretGui += batch.Count;
                }
            }
            catch (Exception ex) { Out.Log("caret loop: " + Err.Describe(ex)); }
        }

        // ---------- 写 cursor.jsonl ----------
        private static string F(double v) { return v.ToString("0.######", CultureInfo.InvariantCulture); }

        /// <summary>同一方向、距该组第一个事件 50ms 内的滚轮合并成一行（t、x、y 取第一个）。</summary>
        private static List<InputEvent> MergeScrolls(InputEvent[] sorted)
        {
            var merged = new List<InputEvent>(sorted.Length);
            InputEvent lastV = null, lastH = null;
            foreach (var e in sorted)
            {
                if (e.Kind != "scroll") { merged.Add(e); continue; }
                bool horizontal = e.DX != 0;
                var g = horizontal ? lastH : lastV;
                if (g != null && e.T - g.T < 0.05 && Math.Sign(horizontal ? g.DX : g.DY) == Math.Sign(horizontal ? e.DX : e.DY))
                {
                    g.DX += e.DX;
                    g.DY += e.DY;
                    continue;
                }
                g = new InputEvent { T = e.T, Kind = e.Kind, X = e.X, Y = e.Y, DX = e.DX, DY = e.DY };
                merged.Add(g);
                if (horizontal) lastH = g; else lastV = g;
            }
            return merged;
        }

        public void WriteJsonl(string path, double firstFrameQpc)
        {
            InputEvent[] all;
            lock (_lock) all = _events.OrderBy(e => e.T).ToArray();
            var sb = new StringBuilder(all.Length * 60);
            int images = 0, shapes = 0, scrolls = 0;
            foreach (var e in MergeScrolls(all))
            {
                string t = F(e.T - firstFrameQpc);
                switch (e.Kind)
                {
                    case "pos":
                        sb.Append("{\"t\":").Append(t).Append(",\"x\":").Append(e.X).Append(",\"y\":").Append(e.Y).Append(",\"buttons\":").Append(e.Buttons).Append("}\n");
                        break;
                    case "click":
                        sb.Append("{\"t\":").Append(t).Append(",\"type\":\"").Append(e.Type).Append("\",\"button\":\"").Append(e.Button)
                          .Append("\",\"x\":").Append(e.X).Append(",\"y\":").Append(e.Y).Append(",\"buttons\":").Append(e.Buttons).Append("}\n");
                        break;
                    case "key":
                        sb.Append("{\"t\":").Append(t).Append(",\"type\":\"key\"");
                        if (e.HasCaret) sb.Append(",\"caret\":{\"x\":").Append(e.CX).Append(",\"y\":").Append(e.CY).Append(",\"w\":").Append(e.CW).Append(",\"h\":").Append(e.CH).Append("}");
                        sb.Append("}\n");
                        break;
                    case "window":
                        sb.Append("{\"t\":").Append(t).Append(",\"type\":\"window\",\"x\":").Append(e.X).Append(",\"y\":").Append(e.Y).Append(",\"w\":").Append(e.W).Append(",\"h\":").Append(e.H).Append("}\n");
                        break;
                    case "cursorImage":
                        var img = e.Image;
                        sb.Append("{\"t\":").Append(t).Append(",\"type\":\"cursorImage\",\"id\":").Append(img.Id).Append(",\"kind\":\"").Append(img.Kind)
                          .Append("\",\"w\":").Append(F(img.W)).Append(",\"h\":").Append(F(img.H)).Append(",\"hx\":").Append(F(img.HotX)).Append(",\"hy\":").Append(F(img.HotY));
                        if (img.Png != null) sb.Append(",\"png\":\"").Append(img.Png).Append('"');
                        sb.Append("}\n");
                        images++;
                        break;
                    case "shape":
                        sb.Append("{\"t\":").Append(t).Append(",\"type\":\"shape\"");
                        if (e.ShapeId < 0) sb.Append(",\"hidden\":true}\n");
                        else sb.Append(",\"id\":").Append(e.ShapeId).Append("}\n");
                        shapes++;
                        break;
                    case "scroll":
                        sb.Append("{\"t\":").Append(t).Append(",\"type\":\"scroll\",\"x\":").Append(e.X).Append(",\"y\":").Append(e.Y)
                          .Append(",\"dx\":").Append(F(e.DX)).Append(",\"dy\":").Append(F(e.DY)).Append("}\n");
                        scrolls++;
                        break;
                }
            }
            File.WriteAllText(path, sb.ToString(), new UTF8Encoding(false));
            CursorImageLines = images;
            ShapeLines = shapes;
            ScrollLines = scrolls;
        }
    }
}
