using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace WgcRecorder
{
    internal static class Commands
    {
        // ---------- list ----------
        public static int List(string[] args)
        {
            string thumbDir = Args.Value(args, "--thumbnails");
            if (thumbDir != null) { thumbDir = Path.GetFullPath(thumbDir); Directory.CreateDirectory(thumbDir); }

            var displays = new List<object>();
            foreach (var d in Screens.Displays())
            {
                displays.Add(new Dictionary<string, object>
                {
                    { "id", d.Id }, { "main", d.Main },
                    { "width", d.W }, { "height", d.H },          // Windows 没有「点」，这里和像素相同
                    { "pixelWidth", d.W }, { "pixelHeight", d.H },
                    { "scale", Math.Round(d.Scale, 4) }
                });
            }

            var wins = Screens.Windows();
            D3DDevice dev = null;
            if (thumbDir != null && wins.Count > 0)
            {
                try { dev = new D3DDevice(); }
                catch (Exception ex) { Out.Log("缩略图：创建 D3D 设备失败 " + Err.Describe(ex)); }
            }
            var windows = new List<object>();
            foreach (var w in wins)
            {
                var o = new Dictionary<string, object>
                {
                    { "id", w.Id }, { "pid", w.Pid }, { "bundleId", w.BundleId }, { "appName", w.AppName }, { "title", w.Title },
                    { "frame", new Dictionary<string, object> { { "x", w.X }, { "y", w.Y }, { "w", w.W }, { "h", w.H } } },
                    { "onScreen", true }
                };
                if (dev != null)
                {
                    string path = Path.Combine(thumbDir, w.Id + ".png");
                    try
                    {
                        var item = CaptureItems.ForWindow(w.Hwnd);
                        using (var bmp = ScreenCapture.Snapshot(dev, item, 1500))
                        {
                            if (bmp == null) Out.Log("缩略图：窗口 " + w.Id + " 没有取到帧");
                            else { SavePng(bmp, path, 320); o["thumbnail"] = path; }
                        }
                    }
                    catch (Exception ex) { Out.Log("缩略图：窗口 " + w.Id + " 失败 " + Err.Describe(ex)); }
                }
                windows.Add(o);
            }
            Out.Event(new Dictionary<string, object> { { "event", "list" }, { "displays", displays }, { "windows", windows } });
            return 0;
        }

        private static void SavePng(SoftwareBitmap src, string path, int maxEdge)
        {
            SoftwareBitmap bmp = src;
            bool converted = false;
            if (src.BitmapPixelFormat != BitmapPixelFormat.Bgra8 || src.BitmapAlphaMode != BitmapAlphaMode.Premultiplied)
            {
                bmp = SoftwareBitmap.Convert(src, BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);
                converted = true;
            }
            try
            {
                double s = Math.Min(1.0, maxEdge / (double)Math.Max(bmp.PixelWidth, bmp.PixelHeight));
                using (var ms = new InMemoryRandomAccessStream())
                {
                    var enc = BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, ms).AsTask().GetAwaiter().GetResult();
                    enc.SetSoftwareBitmap(bmp);
                    if (s < 1.0)
                    {
                        enc.BitmapTransform.ScaledWidth = (uint)Math.Max(1, Math.Round(bmp.PixelWidth * s));
                        enc.BitmapTransform.ScaledHeight = (uint)Math.Max(1, Math.Round(bmp.PixelHeight * s));
                        enc.BitmapTransform.InterpolationMode = BitmapInterpolationMode.Fant;
                    }
                    enc.FlushAsync().AsTask().GetAwaiter().GetResult();
                    var bytes = new byte[ms.Size];
                    using (var reader = new DataReader(ms.GetInputStreamAt(0)))
                    {
                        reader.LoadAsync((uint)ms.Size).AsTask().GetAwaiter().GetResult();
                        reader.ReadBytes(bytes);
                    }
                    File.WriteAllBytes(path, bytes);
                }
            }
            finally { if (converted) bmp.Dispose(); }
        }

        // ---------- permissions ----------
        public static int Permissions(string[] args)
        {
            // Windows 没有屏幕录制和辅助功能权限；--request 对桌面应用没有系统弹窗，只返回当前状态
            string name = AudioDevices.DefaultMicName();
            string mic = name != null && !AudioDevices.MicBlockedByPrivacy() ? "granted" : "denied";
            var o = new Dictionary<string, object> { { "event", "permissions" }, { "screen", true }, { "accessibility", true }, { "microphone", mic } };
            if (name != null) o["micName"] = name;
            Out.Event(o);
            return 0;
        }

        // ---------- record ----------
        public static int Record(string[] args)
        {
            var o = new RecordOptions();
            o.OutDir = Args.Value(args, "--out");
            if (o.OutDir == null) { Out.ErrorEvent("--out is required"); return 2; }
            string v;
            if ((v = Args.Value(args, "--display")) != null)
            {
                int id;
                if (!int.TryParse(v, out id)) { Out.ErrorEvent("bad --display"); return 2; }
                o.DisplayId = id;
            }
            if ((v = Args.Value(args, "--window")) != null)
            {
                long id;
                if (!long.TryParse(v, out id)) { Out.ErrorEvent("bad --window"); return 2; }
                o.WindowId = id;
            }
            if (o.DisplayId.HasValue && o.WindowId.HasValue) { Out.ErrorEvent("--display and --window are mutually exclusive"); return 2; }
            int ai = Array.IndexOf(args, "--exclude-pid");
            if (ai >= 0)
            {
                int pid;
                if (ai + 1 < args.Length && !args[ai + 1].StartsWith("--") && int.TryParse(args[ai + 1], out pid)) o.ExcludePid = pid;
                else o.ExcludePid = 0;
            }
            if ((v = Args.Value(args, "--fps")) != null)
            {
                int f;
                if (int.TryParse(v, out f)) o.Fps = f;
            }
            o.SystemAudio = Args.Has(args, "--system-audio");
            o.Mic = Args.Has(args, "--mic");
            if ((v = Args.Value(args, "--duration")) != null)
            {
                double d;
                if (double.TryParse(v, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out d) && d > 0) o.Duration = d;
            }
            var r = new Recorder(o).Run();
            return r.ExitCode;
        }
    }
}
