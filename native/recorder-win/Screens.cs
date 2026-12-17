using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;

namespace WgcRecorder
{
    internal sealed class DisplayInfo
    {
        public int Id;
        public IntPtr Hmon;
        public bool Main;
        public int X, Y, W, H;   // 物理像素，全局坐标
        public double Scale;     // DPI / 96
    }

    internal sealed class WindowInfo
    {
        public long Id;          // HWND 数值
        public IntPtr Hwnd;
        public int Pid;
        public string BundleId;  // exe 文件名
        public string AppName;
        public string Title;
        public int X, Y, W, H;   // 物理像素，全局坐标（可见边框，不含阴影）
    }

    internal static class Screens
    {
        public static List<DisplayInfo> Displays()
        {
            var list = new List<DisplayInfo>();
            Native.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hmon, IntPtr hdc, ref Native.RECT r, IntPtr data) =>
            {
                var mi = new Native.MONITORINFOEX { cbSize = System.Runtime.InteropServices.Marshal.SizeOf<Native.MONITORINFOEX>() };
                if (!Native.GetMonitorInfo(hmon, ref mi)) return true;
                uint dx = 96, dy = 96;
                try { if (Native.GetDpiForMonitor(hmon, 0, out dx, out dy) != 0) dx = 96; } catch (Exception) { dx = 96; }
                if (dx == 0) dx = 96;
                list.Add(new DisplayInfo
                {
                    Hmon = hmon,
                    Main = (mi.dwFlags & 1) != 0,
                    X = mi.rcMonitor.Left,
                    Y = mi.rcMonitor.Top,
                    W = mi.rcMonitor.Right - mi.rcMonitor.Left,
                    H = mi.rcMonitor.Bottom - mi.rcMonitor.Top,
                    Scale = dx / 96.0,
                    Id = DeviceNumber(mi.szDevice)
                });
                return true;
            }, IntPtr.Zero);
            // 主屏在前，其余按位置排序；id 取设备名 \\.\DISPLAYn 的 n（稳定），取不到或重复时顺延编号
            list.Sort((a, b) => a.Main != b.Main ? (a.Main ? -1 : 1) : a.X != b.X ? a.X.CompareTo(b.X) : a.Y.CompareTo(b.Y));
            var used = new HashSet<int>();
            int next = 100;
            foreach (var d in list)
            {
                if (d.Id <= 0 || used.Contains(d.Id)) d.Id = next++;
                used.Add(d.Id);
            }
            return list;
        }

        private static int DeviceNumber(string dev)
        {
            if (string.IsNullOrEmpty(dev)) return 0;
            int i = dev.Length;
            while (i > 0 && char.IsDigit(dev[i - 1])) i--;
            int n;
            return i < dev.Length && int.TryParse(dev.Substring(i), NumberStyles.None, CultureInfo.InvariantCulture, out n) ? n : 0;
        }

        public static DisplayInfo FindDisplay(int id)
        {
            foreach (var d in Displays()) if (d.Id == id) return d;
            return null;
        }

        public static DisplayInfo MainDisplay()
        {
            var l = Displays();
            return l.Count > 0 ? l[0] : null;
        }

        public static DisplayInfo DisplayAt(int x, int y)
        {
            var hmon = Native.MonitorFromPoint(new Native.POINT { X = x, Y = y }, 2);
            foreach (var d in Displays()) if (d.Hmon == hmon) return d;
            return MainDisplay();
        }

        /// <summary>窗口的可见边框（不含阴影），物理像素。</summary>
        public static bool WindowFrame(IntPtr hwnd, out int x, out int y, out int w, out int h)
        {
            x = y = w = h = 0;
            Native.RECT r;
            if (Native.DwmGetWindowAttribute(hwnd, 9, out r, System.Runtime.InteropServices.Marshal.SizeOf<Native.RECT>()) != 0)
            {
                if (!Native.GetWindowRect(hwnd, out r)) return false;
            }
            x = r.Left; y = r.Top; w = r.Right - r.Left; h = r.Bottom - r.Top;
            return w > 0 && h > 0;
        }

        private static readonly Dictionary<uint, string[]> ProcCache = new Dictionary<uint, string[]>();

        private static string[] ProcessNames(uint pid)
        {
            string[] r;
            if (ProcCache.TryGetValue(pid, out r)) return r;
            string exe = "", app = "";
            IntPtr h = Native.OpenProcess(0x1000, false, pid);
            if (h != IntPtr.Zero)
            {
                try
                {
                    var sb = new StringBuilder(1024);
                    uint n = (uint)sb.Capacity;
                    if (Native.QueryFullProcessImageName(h, 0, sb, ref n))
                    {
                        string path = sb.ToString();
                        exe = Path.GetFileName(path);
                        try { app = FileVersionInfo.GetVersionInfo(path).FileDescription ?? ""; } catch (Exception) { }
                    }
                }
                finally { Native.CloseHandle(h); }
            }
            if (string.IsNullOrWhiteSpace(app))
            {
                try { app = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { app = Path.GetFileNameWithoutExtension(exe); }
            }
            if (string.IsNullOrEmpty(exe)) exe = app;
            r = new[] { exe, app.Trim() };
            ProcCache[pid] = r;
            return r;
        }

        public static string Title(IntPtr hwnd)
        {
            int len = Native.GetWindowTextLength(hwnd);
            if (len <= 0) return "";
            var buf = new char[len + 1];
            int n = Native.GetWindowText(hwnd, buf, buf.Length);
            return new string(buf, 0, n);
        }

        private static string ClassName(IntPtr hwnd)
        {
            var buf = new char[256];
            int n = Native.GetClassName(hwnd, buf, buf.Length);
            return new string(buf, 0, Math.Max(0, n));
        }

        /// <summary>可录制窗口：可见、未最小化、未被系统隐藏、非工具窗口、有标题、不小于 100×100 物理像素、不是本进程。</summary>
        public static List<WindowInfo> Windows()
        {
            var list = new List<WindowInfo>();
            uint self = (uint)Environment.ProcessId;
            Native.EnumWindows((hwnd, lp) =>
            {
                try
                {
                    if (!Native.IsWindowVisible(hwnd) || Native.IsIconic(hwnd)) return true;
                    string title = Title(hwnd);
                    if (title.Length == 0) return true;
                    int cloaked;
                    if (Native.DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
                    int ex = Native.GetWindowLong(hwnd, -20);
                    if ((ex & 0x80) != 0 && (ex & 0x40000) == 0) return true; // TOOLWINDOW 且不是 APPWINDOW
                    string cls = ClassName(hwnd);
                    if (cls == "Progman" || cls == "WorkerW") return true;
                    uint pid;
                    Native.GetWindowThreadProcessId(hwnd, out pid);
                    if (pid == self) return true;
                    int x, y, w, h;
                    if (!WindowFrame(hwnd, out x, out y, out w, out h) || w < 100 || h < 100) return true;
                    var names = ProcessNames(pid);
                    list.Add(new WindowInfo { Id = hwnd.ToInt64(), Hwnd = hwnd, Pid = (int)pid, BundleId = names[0], AppName = names[1], Title = title, X = x, Y = y, W = w, H = h });
                }
                catch (Exception) { }
                return true;
            }, IntPtr.Zero);
            return list;
        }
    }
}
