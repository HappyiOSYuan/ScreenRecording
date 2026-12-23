using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Windows.Forms;

namespace WgcRecorder
{
    /// <summary>MP4 的轨道和时长（读 moov/trak/tkhd/hdlr，不依赖任何编解码库）。</summary>
    internal static class Mp4Info
    {
        public sealed class Track { public string Handler; public double Seconds; }

        public static List<Track> Read(string path, out double movieSeconds)
        {
            var b = File.ReadAllBytes(path);
            var tracks = new List<Track>();
            double[] ts = { 0 };
            double movie = 0;
            Walk(b, 0, b.Length, tracks, ref ts[0], ref movie, null);
            movieSeconds = movie;
            return tracks;
        }

        private static uint U32(byte[] b, int o) { return (uint)(b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]); }
        private static ulong U64(byte[] b, int o) { return ((ulong)U32(b, o) << 32) | U32(b, o + 4); }
        private static string Type(byte[] b, int o) { return Encoding.ASCII.GetString(b, o, 4); }

        private static void Walk(byte[] b, int start, int end, List<Track> tracks, ref double timescale, ref double movie, Track cur)
        {
            int p = start;
            while (p + 8 <= end)
            {
                long size = U32(b, p);
                string type = Type(b, p + 4);
                int hdr = 8;
                if (size == 1) { size = (long)U64(b, p + 8); hdr = 16; }
                else if (size == 0) size = end - p;
                if (size < hdr || p + size > end) break;
                int body = p + hdr, bodyEnd = (int)(p + size);
                switch (type)
                {
                    case "moov":
                    case "mdia":
                        Walk(b, body, bodyEnd, tracks, ref timescale, ref movie, cur);
                        break;
                    case "trak":
                        {
                            var t = new Track { Handler = "", Seconds = 0 };
                            tracks.Add(t);
                            Walk(b, body, bodyEnd, tracks, ref timescale, ref movie, t);
                            break;
                        }
                    case "mvhd":
                        {
                            int v = b[body];
                            if (v == 1) { timescale = U32(b, body + 20); movie = (double)U64(b, body + 24) / timescale; }
                            else { timescale = U32(b, body + 12); movie = (double)U32(b, body + 16) / timescale; }
                            break;
                        }
                    case "tkhd":
                        if (cur != null && timescale > 0)
                        {
                            int v = b[body];
                            double d = v == 1 ? U64(b, body + 28) : U32(b, body + 20);
                            cur.Seconds = d / timescale;
                        }
                        break;
                    case "hdlr":
                        if (cur != null) cur.Handler = Type(b, body + 8);
                        break;
                }
                p = bodyEnd;
            }
        }
    }

    internal static partial class SelfTest
    {
        private sealed class Item { public string Name, Status, Detail; }

        private static readonly List<Item> Items = new List<Item>();
        private static void Add(string name, string status, string detail) { lock (Items) Items.Add(new Item { Name = name, Status = status, Detail = detail }); Out.Log("[" + status + "] " + name + (detail.Length > 0 ? " - " + detail : "")); }
        private static string F(double v, int d = 3) { return v.ToString("F" + d, CultureInfo.InvariantCulture); }

        public static int Run(string[] args)
        {
            string outDir = Args.Value(args, "--out");
            if (outDir == null) { Out.ErrorEvent("--out is required"); return 2; }
            outDir = Path.GetFullPath(outDir);
            Directory.CreateDirectory(outDir);

            RunCursorImaging();

            Form form = null;
            TextBox box = null;
            var formReady = new ManualResetEventSlim(false);
            var ui = new Thread(() =>
            {
                form = new Form
                {
                    Text = "wgc-recorder-selftest",
                    AutoScaleMode = AutoScaleMode.None,
                    StartPosition = FormStartPosition.Manual,
                    Location = new Point(60, 60),
                    Size = new Size(720, 320),
                    TopMost = true
                };
                box = new TextBox { Dock = DockStyle.Top, Font = new Font("Segoe UI", 20f) };
                form.Controls.Add(box);
                form.Shown += (s, e) => { form.Activate(); Native.SetForegroundWindow(form.Handle); box.Focus(); formReady.Set(); };
                Application.Run(form);
            }) { IsBackground = true, Name = "selftest-ui" };
            ui.SetApartmentState(ApartmentState.STA);
            ui.Start();
            if (!formReady.Wait(10000)) { Add("输入窗口", "失败", "输入窗口没有显示出来"); return Finish(outDir); }
            Thread.Sleep(500);

            try
            {
                RunMode(outDir, "display", form, box);
                RunMode(outDir, "window", form, box);
            }
            catch (Exception ex) { Add("自测流程", "失败", Err.Describe(ex)); }
            RunCursorShapes(form);
            try { form.Invoke(new Action(() => form.Close())); } catch (Exception) { }
            return Finish(outDir);
        }

        private static int Finish(string outDir)
        {
            Item[] items;
            lock (Items) items = Items.ToArray();
            var lines = new List<string> { "wgc-recorder selftest " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture) };
            foreach (var i in items) lines.Add("[" + i.Status + "] " + i.Name + (i.Detail.Length > 0 ? " - " + i.Detail : ""));
            File.WriteAllLines(Path.Combine(outDir, "report.txt"), lines, new UTF8Encoding(true));
            int failed = items.Count(i => i.Status == "失败");
            var json = new Dictionary<string, object>
            {
                { "failed", failed },
                { "items", items.Select(i => new Dictionary<string, object> { { "name", i.Name }, { "status", i.Status }, { "detail", i.Detail } }).ToList() }
            };
            File.WriteAllText(Path.Combine(outDir, "selftest.json"), Out.Json(json), new UTF8Encoding(false));
            Out.Log(failed == 0 ? "自测通过" : "自测失败 " + failed + " 项");
            return failed == 0 ? 0 : 1;
        }

        private static void RunMode(string outDir, string mode, Form form, TextBox box)
        {
            string dir = Path.Combine(outDir, mode);
            var o = new RecordOptions
            {
                OutDir = dir, Fps = 60, SystemAudio = true, Mic = true, Duration = 6,
                ReadStdin = false, HandleSignals = false
            };
            if (mode == "window") o.WindowId = (long)form.Handle;
            // 把输入窗口里的内容清空，避免上一轮的字影响
            form.Invoke(new Action(() => { box.Text = ""; box.Focus(); }));

            _wheelSent = 0;
            _wheelError = 0;
            var sim = new Thread(() => Simulate(form)) { IsBackground = true };
            sim.Start();
            var rec = new Recorder(o).Run();
            sim.Join(5000);
            Verify(mode, dir, rec, mode == "window");
        }

        private static volatile int _wheelSent, _wheelError;

        // 依次：向上滚一格、向右滚一格、向下滚一格
        private static void SendWheel(int step)
        {
            var a = new Native.INPUT[1];
            a[0].type = 0;
            a[0].mi.dwFlags = step == 1 ? 0x1000u : 0x0800u;   // MOUSEEVENTF_HWHEEL / WHEEL
            a[0].mi.mouseData = unchecked((uint)(step == 2 ? -120 : 120));
            if (Native.SendInput(1, a, System.Runtime.InteropServices.Marshal.SizeOf<Native.INPUT>()) == 1) _wheelSent++;
            else _wheelError = System.Runtime.InteropServices.Marshal.GetLastWin32Error();
        }

        // 程序自己动鼠标、点击、滚轮、按键
        private static void Simulate(Form form)
        {
            try
            {
                Thread.Sleep(600);
                Rectangle r = Rectangle.Empty;
                form.Invoke(new Action(() => { r = form.Bounds; form.Activate(); }));
                Native.SetForegroundWindow(form.Handle);
                double t0 = Native.QpcSeconds();
                int clicks = 0, keys = 0, wheels = 0;
                Native.SetCursorPos(r.X + 100, r.Y + 120); // 先动一下，唤醒输入
                while (Native.QpcSeconds() - t0 < 4.8)
                {
                    double e = Native.QpcSeconds() - t0;
                    int x = r.X + (int)(r.Width * (0.3 + 0.2 * Math.Sin(e * 2)));
                    int y = r.Y + (int)(r.Height * (0.5 + 0.2 * Math.Cos(e * 2)));
                    Native.SetCursorPos(x, y);
                    if (clicks < 3 && e > 0.8 + clicks * 1.2)
                    {
                        Native.SetCursorPos(r.X + 200, r.Y + 60); // 点在输入框上
                        Native.mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
                        Native.mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
                        clicks++;
                    }
                    if (wheels < 3 && e > 2.0 + wheels * 0.6)
                    {
                        SendWheel(wheels);
                        wheels++;
                    }
                    if (keys < 4 && e > 1.5 + keys * 0.9)
                    {
                        SendKey((ushort)(0x41 + keys));
                        keys++;
                    }
                    Thread.Sleep(15);
                }
            }
            catch (Exception ex) { Out.Log("模拟输入失败: " + Err.Describe(ex)); }
        }

        private static void SendKey(ushort vk)
        {
            var a = new Native.INPUT[2];
            a[0].type = 1; a[0].ki.wVk = vk;
            a[1].type = 1; a[1].ki.wVk = vk; a[1].ki.dwFlags = 2;
            Native.SendInput(2, a, System.Runtime.InteropServices.Marshal.SizeOf<Native.INPUT>());
        }

        private static void Verify(string mode, string dir, RecordResult rec, bool windowMode)
        {
            string p = mode + "：";
            if (rec.ExitCode != 0 || rec.Meta == null) { Add(p + "录制", "失败", "录制失败 " + rec.Reason); return; }
            Add(p + "录制", "通过", "原因=" + rec.Reason + " 系统声音=" + rec.SystemAudioActive + " 麦克风=" + rec.MicActive + " 钩子=" + rec.InputHooksOk);

            // 文件
            foreach (var f in new[] { "screen.mp4", "cursor.jsonl", "meta.json" })
            {
                var fi = new FileInfo(Path.Combine(dir, f));
                Add(p + f, fi.Exists && fi.Length > 0 ? "通过" : "失败", fi.Exists ? fi.Length + " 字节" : "不存在");
            }

            // MP4 轨道与时长
            double dur = Convert.ToDouble(rec.Meta["durationSec"], CultureInfo.InvariantCulture);
            try
            {
                double movie;
                var tracks = Mp4Info.Read(rec.ScreenPath, out movie);
                var video = tracks.FirstOrDefault(t => t.Handler == "vide");
                int audio = tracks.Count(t => t.Handler == "soun");
                Add(p + "视频轨", video != null ? "通过" : "失败", video != null ? "时长 " + F(video.Seconds) + "s" : "没有视频轨");
                int expectAudio = (rec.SystemAudioActive ? 1 : 0) + (rec.MicActive ? 1 : 0);
                if (expectAudio == 0) Add(p + "音频轨", "跳过", "没有可用的声卡/麦克风");
                else Add(p + "音频轨", audio == expectAudio ? "通过" : "失败", "期望 " + expectAudio + " 条，实际 " + audio + " 条");
                if (video != null)
                {
                    double diff = Math.Abs(video.Seconds - dur);
                    Add(p + "时长一致", diff < 0.1 ? "通过" : "失败", "meta.durationSec=" + F(dur) + " 视频=" + F(video.Seconds) + " 相差 " + F(diff));
                }
            }
            catch (Exception ex) { Add(p + "读取 mp4", "失败", Err.Describe(ex)); }

            // cursor.jsonl
            try
            {
                int bad = 0, pos = 0, down = 0, up = 0, key = 0, caret = 0, win = 0;
                double last = double.NegativeInfinity;
                bool sorted = true;
                int outOfRange = 0;
                int images = 0, shapes = 0, scrolls = 0, badShape = 0;
                bool up100 = false, down100 = false, right100 = false;
                double step = 100 * Convert.ToDouble(rec.Meta["scale"], CultureInfo.InvariantCulture);
                int w = Convert.ToInt32(((Dictionary<string, object>)rec.Meta["sizePixels"])["w"]);
                int h = Convert.ToInt32(((Dictionary<string, object>)rec.Meta["sizePixels"])["h"]);
                foreach (var line in File.ReadAllLines(rec.CursorPath, Encoding.UTF8))
                {
                    if (line.Trim().Length == 0) continue;
                    try
                    {
                        using (var d = JsonDocument.Parse(line))
                        {
                            var root = d.RootElement;
                            double t = root.GetProperty("t").GetDouble();
                            if (t < last) sorted = false;
                            last = t;
                            string type = root.TryGetProperty("type", out var tp) ? tp.GetString() : null;
                            if (type == null) { pos++; root.GetProperty("x").GetDouble(); root.GetProperty("buttons").GetInt32(); }
                            else if (type == "down") { down++; CheckXY(root, w, h, ref outOfRange); }
                            else if (type == "up") { up++; }
                            else if (type == "key") { key++; if (root.TryGetProperty("caret", out var c)) { caret++; c.GetProperty("w").GetDouble(); } if (root.TryGetProperty("keyCode", out var _)) bad++; }
                            else if (type == "window") { win++; root.GetProperty("w").GetDouble(); }
                            else if (type == "cursorImage")
                            {
                                string kind = root.GetProperty("kind").GetString();
                                bool png = root.TryGetProperty("png", out var _);
                                if (root.GetProperty("id").GetInt32() != images || png != (kind == "custom")
                                    || root.GetProperty("w").GetDouble() <= 0 || root.GetProperty("h").GetDouble() <= 0) badShape++;
                                root.GetProperty("hx").GetDouble(); root.GetProperty("hy").GetDouble();
                                images++;
                            }
                            else if (type == "shape")
                            {
                                shapes++;
                                if (!root.TryGetProperty("hidden", out var _))
                                {
                                    int id = root.GetProperty("id").GetInt32();
                                    if (id < 0 || id >= images) badShape++;
                                }
                            }
                            else if (type == "scroll")
                            {
                                scrolls++;
                                root.GetProperty("x").GetDouble(); root.GetProperty("y").GetDouble();
                                double dx = root.GetProperty("dx").GetDouble(), dy = root.GetProperty("dy").GetDouble();
                                if (dx == 0 && Math.Abs(dy - step) < 0.5) up100 = true;
                                if (dx == 0 && Math.Abs(dy + step) < 0.5) down100 = true;
                                if (dy == 0 && Math.Abs(dx + step) < 0.5) right100 = true;
                            }
                            else bad++;
                        }
                    }
                    catch (Exception) { bad++; }
                }
                Add(p + "cursor 格式", bad == 0 && sorted ? "通过" : "失败", "坏行 " + bad + "，按 t 排序=" + sorted);
                Add(p + "鼠标采样", pos > 300 ? "通过" : "失败", pos + " 行（6 秒约 720）");
                if (rec.InputHooksOk) Add(p + "点击", down > 0 && up > 0 ? "通过" : "失败", "down=" + down + " up=" + up + " 越界=" + outOfRange);
                else Add(p + "点击", "跳过", "钩子安装失败");
                Add(p + "按键", rec.InputHooksOk ? (key > 0 ? "通过" : "失败") : "跳过", key + " 次，其中带插入点 " + caret);
                if (windowMode) Add(p + "窗口位置", win >= 10 ? "通过" : "失败", win + " 行");
                Add(p + "光标样式行", shapes >= 1 && badShape == 0 ? "通过" : "失败", "图像 " + images + "，变化 " + shapes + "，错误 " + badShape);
                bool counts = Convert.ToInt32(rec.Meta["cursorShapes"]) == images && Convert.ToInt32(rec.Meta["shapeChanges"]) == shapes && Convert.ToInt32(rec.Meta["scrollEvents"]) == scrolls;
                Add(p + "光标与滚轮计数", counts ? "通过" : "失败", "cursorShapes=" + rec.Meta["cursorShapes"] + " shapeChanges=" + rec.Meta["shapeChanges"] + " scrollEvents=" + rec.Meta["scrollEvents"]);
                if (!rec.InputHooksOk) Add(p + "滚轮方向", "跳过", "钩子安装失败");
                else if (_wheelSent < 3) Add(p + "滚轮方向", "跳过", "SendInput 滚轮只发出 " + _wheelSent + " 次，错误码 " + _wheelError);
                else Add(p + "滚轮方向", up100 && down100 && right100 ? "通过" : "失败",
                    "向上滚 dy=+" + F(step, 0) + "：" + up100 + "，向下滚 dy=-" + F(step, 0) + "：" + down100 + "，向右滚 dx=-" + F(step, 0) + "：" + right100);
                Add(p + "帧数", Convert.ToInt64(rec.Meta["frames"]) >= 2 ? "通过" : "失败", "frames=" + rec.Meta["frames"]);
            }
            catch (Exception ex) { Add(p + "读取 cursor.jsonl", "失败", Err.Describe(ex)); }

            // meta 字段
            string[] required = { "durationSec", "firstFramePTS", "sizePixels", "sizePoints", "scale", "fps", "frames", "codec", "mode", "cursorSamples", "clockOffsetHostMinusUptime", "platform", "caretSources", "excludedApp", "windowClosed", "cursorShapes", "shapeChanges", "scrollEvents" };
            var missing = required.Where(k => !rec.Meta.ContainsKey(k)).ToArray();
            Add(p + "meta 字段", missing.Length == 0 ? "通过" : "失败", missing.Length == 0 ? "" : "缺少 " + string.Join(",", missing));
        }

        private static void CheckXY(JsonElement root, int w, int h, ref int outOfRange)
        {
            double x = root.GetProperty("x").GetDouble(), y = root.GetProperty("y").GetDouble();
            if (x < 0 || y < 0 || x > w || y > h) outOfRange++;
        }
    }
}
