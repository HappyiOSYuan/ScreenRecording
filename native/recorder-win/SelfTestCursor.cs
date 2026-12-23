using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace WgcRecorder
{
    // 自测的光标部分：图像转换（不依赖会话里有没有鼠标指针）和自建窗口切换光标
    internal static partial class SelfTest
    {
        // ---------- 图像转换 ----------
        private const int Side = 32;

        // 直通透明度 BGRA 彩色光标；maskOne 为 true 的像素 AND = 1
        private static unsafe IntPtr ColorCursor(byte[] bgra, Func<int, int, bool> maskOne, int hx, int hy)
        {
            uint* bmi = stackalloc uint[10];
            for (int i = 0; i < 10; i++) bmi[i] = 0;
            bmi[0] = 40;
            bmi[1] = Side;
            bmi[2] = unchecked((uint)(-Side));
            bmi[3] = 1u | (32u << 16);
            IntPtr bits;
            IntPtr color = Native.CreateDIBSection(IntPtr.Zero, bmi, 0, out bits, IntPtr.Zero, 0);
            if (color == IntPtr.Zero) throw new InvalidOperationException("CreateDIBSection 失败 " + Marshal.GetLastWin32Error());
            Marshal.Copy(bgra, 0, bits, bgra.Length);
            IntPtr mask = Native.CreateBitmap(Side, Side, 1, 1, MaskBits(Side, maskOne));
            return MakeCursor(mask, color, hx, hy);
        }

        private static IntPtr MonoCursor(Func<int, int, bool> and, Func<int, int, bool> xor, int hx, int hy)
        {
            var bits = MaskBits(Side * 2, (x, y) => y < Side ? and(x, y) : xor(x, y - Side));
            return MakeCursor(Native.CreateBitmap(Side, Side * 2, 1, 1, bits), IntPtr.Zero, hx, hy);
        }

        // 单色位图：每行按 WORD 对齐，高位在左
        private static byte[] MaskBits(int rows, Func<int, int, bool> one)
        {
            int stride = (Side + 15) / 16 * 2;
            var bits = new byte[stride * rows];
            for (int y = 0; y < rows; y++)
                for (int x = 0; x < Side; x++)
                    if (one(x, y)) bits[y * stride + x / 8] |= (byte)(0x80 >> (x % 8));
            return bits;
        }

        private static IntPtr MakeCursor(IntPtr mask, IntPtr color, int hx, int hy)
        {
            var info = new Native.ICONINFO { fIcon = 0, xHotspot = hx, yHotspot = hy, hbmMask = mask, hbmColor = color };
            IntPtr cursor = Native.CreateIconIndirect(ref info);
            int err = Marshal.GetLastWin32Error();
            if (mask != IntPtr.Zero) Native.DeleteObject(mask);
            if (color != IntPtr.Zero) Native.DeleteObject(color);
            if (cursor == IntPtr.Zero) throw new InvalidOperationException("CreateIconIndirect 失败 " + err);
            return cursor;
        }

        private static bool In(int x, int y, int left, int top, int right, int bottom) { return x >= left && x < right && y >= top && y < bottom; }

        private static void Put(byte[] bgra, int x, int y, byte b, byte g, byte r, byte a)
        {
            int o = (y * Side + x) * 4;
            bgra[o] = b; bgra[o + 1] = g; bgra[o + 2] = r; bgra[o + 3] = a;
        }

        // 带透明度：不透明红块 + 半透明蓝块，热点 (5,7)
        private static IntPtr AlphaCursor()
        {
            var px = new byte[Side * Side * 4];
            for (int y = 8; y < 16; y++)
            {
                for (int x = 8; x < 16; x++) Put(px, x, y, 0, 0, 255, 255);
                for (int x = 16; x < 24; x++) Put(px, x, y, 255, 0, 0, 128);
            }
            return ColorCursor(px, (x, y) => false, 5, 7);
        }

        // 单色反色：x=16 的反色竖线 + 黑点 (4,4) + 白点 (28,4)，热点 (16,16)
        private static IntPtr InvertCursor()
        {
            return MonoCursor(
                (x, y) => !((x == 4 || x == 28) && y == 4),
                (x, y) => (x == 16 && y >= 8 && y < 24) || (x == 28 && y == 4),
                16, 16);
        }

        // 像素与期望的 ARGB 一致；期望透明时只看透明度
        private static bool Is(CursorBitmap c, int x, int y, byte a, byte r, byte g, byte b)
        {
            int o = (y * c.W + x) * 4;
            if (a == 0) return c.Bgra[o + 3] == 0;
            return c.Bgra[o] == b && c.Bgra[o + 1] == g && c.Bgra[o + 2] == r && c.Bgra[o + 3] == a;
        }

        private static void CheckImage(string name, Func<IntPtr> make, Func<CursorBitmap, bool> ok)
        {
            IntPtr cursor = IntPtr.Zero;
            try
            {
                cursor = make();
                var c = CursorImaging.Read(cursor);
                Add("光标图像：" + name, ok(c) ? "通过" : "失败", c.W + "x" + c.H + " 热点 " + c.HotX + "," + c.HotY);
            }
            catch (Exception ex) { Add("光标图像：" + name, "失败", Err.Describe(ex)); }
            finally { if (cursor != IntPtr.Zero) Native.DestroyIcon(cursor); }
        }

        private static void RunCursorImaging()
        {
            CheckImage("32 位带透明度", AlphaCursor, c =>
            {
                int half = c.Bgra[(10 * c.W + 18) * 4 + 3];
                return c.W == Side && c.H == Side && c.HotX == 5 && c.HotY == 7 && !c.Transparent
                    && Is(c, 10, 10, 255, 255, 0, 0) && Is(c, 0, 0, 0, 0, 0, 0) && half >= 126 && half <= 130;
            });
            CheckImage("32 位无透明度", () =>
            {
                var px = new byte[Side * Side * 4];
                for (int y = 8; y < 16; y++)
                    for (int x = 8; x < 16; x++) Put(px, x, y, 0, 255, 0, 0);
                return ColorCursor(px, (x, y) => !In(x, y, 8, 8, 16, 16), 1, 2);
            }, c => c.W == Side && c.H == Side && c.HotX == 1 && c.HotY == 2 && Is(c, 10, 10, 255, 0, 255, 0) && Is(c, 0, 0, 0, 0, 0, 0));
            CheckImage("单色反色（黑色 + 白边）", InvertCursor, c =>
                c.W == Side + 2 && c.H == Side + 2 && c.HotX == 17 && c.HotY == 17
                && Is(c, 17, 12, 255, 0, 0, 0) && Is(c, 16, 12, 255, 255, 255, 255) && Is(c, 18, 12, 255, 255, 255, 255) && Is(c, 17, 8, 255, 255, 255, 255)
                && Is(c, 5, 5, 255, 0, 0, 0) && Is(c, 29, 5, 255, 255, 255, 255) && Is(c, 10, 10, 0, 0, 0, 0));
            CheckImage("全透明", () => MonoCursor((x, y) => true, (x, y) => false, 0, 0), c => c.Transparent);

            // PNG 编码（单文件发布下确认能用）
            IntPtr alpha = IntPtr.Zero;
            try
            {
                alpha = AlphaCursor();
                var png = CursorImaging.Png(CursorImaging.Read(alpha));
                using (var ms = new MemoryStream(png))
                using (var bmp = new Bitmap(ms))
                {
                    Color red = bmp.GetPixel(10, 10), empty = bmp.GetPixel(0, 0);
                    bool ok = bmp.Width == Side && bmp.Height == Side && red.ToArgb() == Color.FromArgb(255, 255, 0, 0).ToArgb() && empty.A == 0;
                    Add("光标图像：PNG 编码", ok ? "通过" : "失败", png.Length + " 字节");
                }
            }
            catch (Exception ex) { Add("光标图像：PNG 编码", "失败", Err.Describe(ex)); }
            finally { if (alpha != IntPtr.Zero) Native.DestroyIcon(alpha); }
        }

        // ---------- 自建窗口切换光标 ----------
        private sealed class CursorForm : Form
        {
            public IntPtr Shape;

            protected override void WndProc(ref Message m)
            {
                if (m.Msg == 0x20) // WM_SETCURSOR
                {
                    Native.SetCursor(Shape);
                    m.Result = (IntPtr)1;
                    return;
                }
                base.WndProc(ref m);
            }
        }

        private sealed class Step
        {
            public string Name, Expect;
            public IntPtr Cursor;
            public bool Hide;          // 用 ShowCursor(false) 隐藏
        }

        private static IntPtr SystemCursor(int resource) { return Native.LoadCursor(IntPtr.Zero, new IntPtr(resource)); }

        private static void RunCursorShapes(Form owner)
        {
            const string title = "光标样式（自建窗口切换）";
            IntPtr alpha = IntPtr.Zero, invert = IntPtr.Zero, arrow = SystemCursor(32512);
            CursorForm win = null;
            CursorShapeRecorder recorder = null;
            var events = new List<InputEvent>();
            try
            {
                alpha = AlphaCursor();
                invert = InvertCursor();
                Point at = Point.Empty;
                IntPtr handle = IntPtr.Zero;
                owner.Invoke(new Action(() =>
                {
                    win = new CursorForm
                    {
                        Text = "wgc-recorder-selftest-cursor",
                        AutoScaleMode = AutoScaleMode.None,
                        StartPosition = FormStartPosition.Manual,
                        Location = new Point(100, 100),
                        Size = new Size(400, 260),
                        TopMost = true,
                        Shape = arrow
                    };
                    win.Show();
                    win.Activate();
                    win.BringToFront();
                    Native.SetForegroundWindow(win.Handle);
                    handle = win.Handle;
                    at = win.PointToScreen(new Point(win.ClientSize.Width / 2, win.ClientSize.Height / 2));
                }));

                int nudge = 0;
                Action<IntPtr> apply = cursor =>
                {
                    owner.Invoke(new Action(() => { win.Shape = cursor; Native.SetCursor(cursor); }));
                    nudge ^= 1;
                    Native.SetCursorPos(at.X + nudge, at.Y); // 移动一下触发 WM_SETCURSOR
                    Thread.Sleep(250);
                };

                Thread.Sleep(300);
                apply(arrow);
                var ci = new Native.CURSORINFO { cbSize = Marshal.SizeOf<Native.CURSORINFO>() };
                if (!Native.GetCursorInfo(ref ci)) { Add(title, "跳过", "GetCursorInfo 失败 " + Marshal.GetLastWin32Error()); return; }
                if ((ci.flags & Native.CURSOR_SHOWING) == 0 || (ci.flags & Native.CURSOR_SUPPRESSED) != 0)
                {
                    Add(title, "跳过", "当前会话不显示鼠标指针，flags=" + ci.flags);
                    return;
                }
                IntPtr under = Native.WindowFromPoint(new Native.POINT { X = at.X, Y = at.Y });
                if (under == IntPtr.Zero || Native.GetAncestor(under, 2) != handle) { Add(title, "跳过", "测试窗口不在指针下面，无法控制光标"); return; }

                recorder = new CursorShapeRecorder(1.0, e => { lock (events) events.Add(e); });
                recorder.Start();

                var steps = new List<Step>();
                Action<string, string, IntPtr> add = (name, expect, cursor) => steps.Add(new Step { Name = name, Expect = expect, Cursor = cursor });
                add("箭头", "arrow", arrow);
                add("竖线", "ibeam", SystemCursor(32513));
                add("小手", "pointer", SystemCursor(32649));
                add("十字", "crosshair", SystemCursor(32515));
                add("禁止", "notAllowed", SystemCursor(32648));
                add("左右调整", "resizeEW", SystemCursor(32644));
                add("上下调整", "resizeNS", SystemCursor(32645));
                add("左上右下调整", "resizeNWSE", SystemCursor(32642));
                add("右上左下调整", "resizeNESW", SystemCursor(32643));
                add("自定义带透明度", "custom", alpha);
                add("自定义单色反色", "custom", invert);
                add("隐藏 SetCursor(NULL)", "hidden", IntPtr.Zero);
                add("恢复箭头", "arrow", arrow);
                steps.Add(new Step { Name = "隐藏 ShowCursor(false)", Expect = "hidden", Cursor = arrow, Hide = true });
                add("再次恢复箭头", "arrow", arrow);

                foreach (var s in steps)
                {
                    if (s.Hide) owner.Invoke(new Action(() => Native.ShowCursor(false)));
                    CursorImage image = null;
                    string got = "没有记录";
                    try
                    {
                        apply(s.Cursor);
                        lock (events)
                        {
                            InputEvent last = events.FindLast(e => e.Kind == "shape");
                            if (last != null && last.ShapeId < 0) got = "hidden";
                            else if (last != null)
                            {
                                var def = events.Find(e => e.Kind == "cursorImage" && e.Image.Id == last.ShapeId);
                                if (def != null) { image = def.Image; got = image.Kind; }
                            }
                        }
                    }
                    finally { if (s.Hide) owner.Invoke(new Action(() => Native.ShowCursor(true))); }
                    bool ok = got == s.Expect;
                    if (ok && s.Cursor == alpha) ok = image.Png != null && image.W == Side && image.H == Side && image.HotX == 5 && image.HotY == 7;
                    if (ok && s.Cursor == invert) ok = image.Png != null && image.W == Side + 2 && image.H == Side + 2 && image.HotX == 17 && image.HotY == 17;
                    string detail = "读到 " + got + (image != null ? " " + image.W + "x" + image.H + " 热点 " + image.HotX + "," + image.HotY : "");
                    Add("光标样式：" + s.Name, ok ? "通过" : "失败", detail);
                }

                recorder.Stop();
                lock (events)
                {
                    var images = events.FindAll(e => e.Kind == "cursorImage");
                    var vector = images.FindAll(e => e.Image.Kind != "custom");
                    var kinds = new HashSet<string>();
                    foreach (var e in vector) kinds.Add(e.Image.Kind);
                    int custom = images.Count - vector.Count;
                    // 切回用过的样式时不应重复定义
                    Add("光标样式：图像只定义一次", vector.Count == 9 && kinds.Count == 9 && custom == 2 ? "通过" : "失败",
                        "系统样式 " + vector.Count + " 条（" + kinds.Count + " 种），自定义 " + custom + " 条（应为 9、9、2）");
                }
            }
            catch (Exception ex) { Add(title, "失败", Err.Describe(ex)); }
            finally
            {
                try { recorder?.Stop(); } catch (Exception) { }
                try { owner.Invoke(new Action(() => { Native.SetCursor(arrow); win?.Close(); })); } catch (Exception) { }
                if (alpha != IntPtr.Zero) Native.DestroyIcon(alpha);
                if (invert != IntPtr.Zero) Native.DestroyIcon(invert);
            }
        }
    }
}
