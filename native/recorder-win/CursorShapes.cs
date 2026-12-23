using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;

namespace WgcRecorder
{
    /// <summary>cursor.jsonl 里的一种光标图像。宽高和热点单位是点（像素 / scale）。</summary>
    internal sealed class CursorImage
    {
        public int Id;
        public string Kind;
        public double W, H, HotX, HotY;
        public string Png;   // base64；有矢量图的样式不写（null）
    }

    /// <summary>一个光标的像素：BGRA，直通透明度，自上而下。</summary>
    internal sealed class CursorBitmap
    {
        public int W, H, HotX, HotY;
        public byte[] Bgra;

        public bool Transparent
        {
            get
            {
                for (int i = 3; i < Bgra.Length; i += 4) if (Bgra[i] != 0) return false;
                return true;
            }
        }
    }

    /// <summary>HCURSOR → 像素 → PNG。失败抛异常。</summary>
    internal static class CursorImaging
    {
        public static CursorBitmap Read(IntPtr cursor)
        {
            IntPtr copy = Native.CopyIcon(cursor);
            if (copy == IntPtr.Zero) throw new InvalidOperationException("CopyIcon 失败 " + Marshal.GetLastWin32Error());
            try
            {
                Native.ICONINFO info;
                if (!Native.GetIconInfo(copy, out info)) throw new InvalidOperationException("GetIconInfo 失败 " + Marshal.GetLastWin32Error());
                try { return Compose(info); }
                finally
                {
                    // GetIconInfo 返回的两张位图归调用方
                    if (info.hbmMask != IntPtr.Zero) Native.DeleteObject(info.hbmMask);
                    if (info.hbmColor != IntPtr.Zero) Native.DeleteObject(info.hbmColor);
                }
            }
            finally { Native.DestroyIcon(copy); }
        }

        private static Native.BITMAP Describe(IntPtr bitmap)
        {
            Native.BITMAP bm;
            if (Native.GetObject(bitmap, Marshal.SizeOf<Native.BITMAP>(), out bm) == 0) throw new InvalidOperationException("GetObject 失败");
            if (bm.bmWidth <= 0 || bm.bmHeight <= 0 || bm.bmWidth > 1024 || bm.bmHeight > 2048) throw new InvalidOperationException("光标位图尺寸异常 " + bm.bmWidth + "x" + bm.bmHeight);
            return bm;
        }

        // 任何格式的位图都按 32 位自上而下取出（单色位图取出后 0 = 黑，1 = 白）
        private static unsafe byte[] Pixels(IntPtr bitmap, int w, int h)
        {
            var data = new byte[w * h * 4];
            IntPtr dc = Native.CreateCompatibleDC(IntPtr.Zero);
            if (dc == IntPtr.Zero) throw new InvalidOperationException("CreateCompatibleDC 失败");
            try
            {
                // BITMAPINFOHEADER（10 个 DWORD）+ 最多 256 项颜色表的空间
                uint* bmi = stackalloc uint[10 + 256];
                for (int i = 0; i < 10 + 256; i++) bmi[i] = 0;
                bmi[0] = 40;
                bmi[1] = (uint)w;
                bmi[2] = unchecked((uint)(-h));
                bmi[3] = 1u | (32u << 16);   // biPlanes = 1, biBitCount = 32
                fixed (byte* p = data)
                {
                    if (Native.GetDIBits(dc, bitmap, 0, (uint)h, p, bmi, 0) != h) throw new InvalidOperationException("GetDIBits 失败");
                }
            }
            finally { Native.DeleteDC(dc); }
            return data;
        }

        private static CursorBitmap Compose(Native.ICONINFO info)
        {
            bool mono = info.hbmColor == IntPtr.Zero;
            var bm = Describe(mono ? info.hbmMask : info.hbmColor);
            int w = bm.bmWidth, h = mono ? bm.bmHeight / 2 : bm.bmHeight;   // 单色光标：掩码上半 AND、下半 XOR
            if (h <= 0) throw new InvalidOperationException("单色光标高度异常");
            byte[] color = mono ? null : Pixels(info.hbmColor, w, h);
            byte[] mask = info.hbmMask == IntPtr.Zero ? null : Pixels(info.hbmMask, w, mono ? h * 2 : h);

            bool hasAlpha = false;
            if (!mono && bm.bmBitsPixel == 32)
                for (int i = 3; i < color.Length; i += 4) if (color[i] != 0) { hasAlpha = true; break; }

            var px = new byte[w * h * 4];
            var inverted = new bool[w * h];
            bool anyInverted = false;
            for (int i = 0; i < w * h; i++)
            {
                int o = i * 4;
                if (hasAlpha)
                {
                    if (color[o + 3] != 0) Buffer.BlockCopy(color, o, px, o, 4);
                    continue;
                }
                bool and = mask != null && mask[o] != 0;
                if (mono)
                {
                    bool xor = mask[(i + w * h) * 4] != 0;
                    if (!and) { byte v = xor ? (byte)255 : (byte)0; Set(px, o, v, v, v); }
                    else if (xor) inverted[i] = true;
                }
                else
                {
                    if (!and) Set(px, o, color[o], color[o + 1], color[o + 2]);
                    else if ((color[o] | color[o + 1] | color[o + 2]) != 0) inverted[i] = true;
                }
                if (inverted[i]) { Set(px, o, 0, 0, 0); anyInverted = true; }
            }

            var result = new CursorBitmap { W = w, H = h, HotX = info.xHotspot, HotY = info.yHotspot, Bgra = px };
            return anyInverted ? Outline(result, inverted) : result;
        }

        private static void Set(byte[] px, int o, byte b, byte g, byte r)
        {
            px[o] = b; px[o + 1] = g; px[o + 2] = r; px[o + 3] = 255;
        }

        // 反色像素画成黑色后加 1 像素白边（四周各扩 1 像素，热点随之后移），深浅底色都看得见
        private static CursorBitmap Outline(CursorBitmap src, bool[] inverted)
        {
            int w = src.W + 2, h = src.H + 2;
            var px = new byte[w * h * 4];
            for (int y = 0; y < src.H; y++) Buffer.BlockCopy(src.Bgra, y * src.W * 4, px, ((y + 1) * w + 1) * 4, src.W * 4);
            for (int y = 0; y < src.H; y++)
                for (int x = 0; x < src.W; x++)
                {
                    if (!inverted[y * src.W + x]) continue;
                    for (int dy = 0; dy <= 2; dy++)
                        for (int dx = 0; dx <= 2; dx++)
                        {
                            int o = ((y + dy) * w + x + dx) * 4;
                            if (px[o + 3] == 0) Set(px, o, 255, 255, 255);
                        }
                }
            return new CursorBitmap { W = w, H = h, HotX = src.HotX + 1, HotY = src.HotY + 1, Bgra = px };
        }

        public static byte[] Png(CursorBitmap c)
        {
            using (var bmp = new Bitmap(c.W, c.H, PixelFormat.Format32bppArgb))
            {
                var d = bmp.LockBits(new Rectangle(0, 0, c.W, c.H), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                try
                {
                    for (int y = 0; y < c.H; y++) Marshal.Copy(c.Bgra, y * c.W * 4, d.Scan0 + y * d.Stride, c.W * 4);
                }
                finally { bmp.UnlockBits(d); }
                using (var ms = new MemoryStream())
                {
                    bmp.Save(ms, ImageFormat.Png);
                    return ms.ToArray();
                }
            }
        }
    }

    /// <summary>独立线程约 30Hz 读当前光标，样式变化时产出 shape 事件（图像首次使用前先产出 cursorImage）。
    /// 任何一步失败都按可见箭头处理，只记一次日志。</summary>
    internal sealed class CursorShapeRecorder
    {
        private const int MaxImages = 64, MaxSide = 256, Hidden = -1;

        private readonly double _scale;
        private readonly Action<InputEvent> _add;
        private readonly Dictionary<IntPtr, string> _system = new Dictionary<IntPtr, string>();
        private readonly Dictionary<string, int> _ids = new Dictionary<string, int>();
        private readonly ManualResetEventSlim _stop = new ManualResetEventSlim(false);
        private readonly IntPtr _arrow;
        private Thread _thread;
        private IntPtr _lastHandle = IntPtr.Zero;
        private int _lastId = Hidden;
        private int _emitted = int.MinValue;
        private bool _logged;

        public CursorShapeRecorder(double scale, Action<InputEvent> add)
        {
            _scale = scale > 0 ? scale : 1.0;
            _add = add;
            _arrow = Map(32512, "arrow");
            Map(32513, "ibeam");
            Map(32515, "crosshair");
            Map(32642, "resizeNWSE");
            Map(32643, "resizeNESW");
            Map(32644, "resizeEW");
            Map(32645, "resizeNS");
            Map(32648, "notAllowed");
            Map(32649, "pointer");
        }

        private IntPtr Map(int resource, string kind)
        {
            IntPtr h = Native.LoadCursor(IntPtr.Zero, new IntPtr(resource));
            if (h != IntPtr.Zero) _system[h] = kind;
            return h;
        }

        public void Start()
        {
            _thread = new Thread(Loop) { IsBackground = true, Name = "cursor-shape" };
            _thread.Start();
        }

        public void Stop()
        {
            _stop.Set();
            _thread?.Join(2000);
        }

        private void Loop()
        {
            const double interval = 1.0 / 30;
            double next = Native.QpcSeconds();
            int wait;
            do
            {
                Poll(Native.QpcSeconds());
                next += interval;
                double left = next - Native.QpcSeconds();
                if (left < 0) { next = Native.QpcSeconds(); left = 0; }
                wait = (int)Math.Ceiling(left * 1000);
            }
            while (!_stop.Wait(wait));
        }

        private void Poll(double now)
        {
            try
            {
                var ci = new Native.CURSORINFO { cbSize = Marshal.SizeOf<Native.CURSORINFO>() };
                if (!Native.GetCursorInfo(ref ci))
                {
                    LogOnce("GetCursorInfo 失败 " + Marshal.GetLastWin32Error());
                    Emit(now, ArrowId(now));
                    return;
                }
                // 应用用 SetCursor(NULL) 隐藏时 flags 仍是 SHOWING，只有句柄为空
                if ((ci.flags & Native.CURSOR_SHOWING) == 0 || (ci.flags & Native.CURSOR_SUPPRESSED) != 0 || ci.hCursor == IntPtr.Zero)
                {
                    Emit(now, Hidden);
                    return;
                }
                if (ci.hCursor != _lastHandle)
                {
                    _lastId = Resolve(now, ci.hCursor);
                    _lastHandle = ci.hCursor;
                }
                Emit(now, _lastId);
            }
            catch (Exception ex)
            {
                LogOnce(Err.Describe(ex));
                try { Emit(now, ArrowId(now)); } catch (Exception) { }
            }
        }

        private void LogOnce(string message)
        {
            if (_logged) return;
            _logged = true;
            Out.Log("cursor shape: " + message);
        }

        private void Emit(double now, int id)
        {
            if (id == _emitted) return;
            _add(new InputEvent { T = now, Kind = "shape", ShapeId = id });
            _emitted = id;
        }

        private int Resolve(double now, IntPtr handle)
        {
            string kind;
            if (_system.TryGetValue(handle, out kind)) return SystemId(now, kind, handle);
            try
            {
                var c = CursorImaging.Read(handle);
                if (c.Transparent) return Hidden;
                if (c.W > MaxSide || c.H > MaxSide) return ArrowId(now);
                string hash;
                using (var sha = SHA256.Create()) hash = Convert.ToBase64String(sha.ComputeHash(c.Bgra));
                string key = c.W + "x" + c.H + "," + c.HotX + "," + c.HotY + "," + hash;
                int id;
                if (_ids.TryGetValue(key, out id)) return id;
                if (!HasRoom()) return ArrowId(now);
                return Define(now, key, "custom", c.W, c.H, c.HotX, c.HotY, Convert.ToBase64String(CursorImaging.Png(c)));
            }
            catch (Exception ex)
            {
                LogOnce(Err.Describe(ex));
                return ArrowId(now);
            }
        }

        private int ArrowId(double now) { return SystemId(now, "arrow", _arrow); }

        // 系统样式有矢量图，不写 png；尺寸读不到时用 32×32
        private int SystemId(double now, string kind, IntPtr handle)
        {
            int id;
            if (_ids.TryGetValue(kind, out id)) return id;
            if (kind != "arrow" && !HasRoom()) return ArrowId(now);
            int w = 32, h = 32, hx = 0, hy = 0;
            try
            {
                var c = CursorImaging.Read(handle);
                w = c.W; h = c.H; hx = c.HotX; hy = c.HotY;
            }
            catch (Exception ex) { LogOnce(Err.Describe(ex)); }
            return Define(now, kind, kind, w, h, hx, hy, null);
        }

        // 箭头还没定义时给它留一个名额，保证总数不超过上限
        private bool HasRoom() { return _ids.Count < (_ids.ContainsKey("arrow") ? MaxImages : MaxImages - 1); }

        private int Define(double now, string key, string kind, int w, int h, int hx, int hy, string png)
        {
            var img = new CursorImage
            {
                Id = _ids.Count,
                Kind = kind,
                W = Points(w), H = Points(h), HotX = Points(hx), HotY = Points(hy),
                Png = png
            };
            _add(new InputEvent { T = now, Kind = "cursorImage", Image = img });
            _ids[key] = img.Id;
            return img.Id;
        }

        private double Points(int pixels) { return Math.Round(pixels / _scale, 4); }
    }
}
