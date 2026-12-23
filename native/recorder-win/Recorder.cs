using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Windows.Graphics.Capture;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace WgcRecorder
{
    internal sealed class RecordOptions
    {
        public string OutDir;
        public int? DisplayId;
        public long? WindowId;
        public int? ExcludePid;
        public int Fps = 60;
        public bool SystemAudio;
        public bool Mic;
        public double? Duration;
        public bool ReadStdin = true;       // 自测时不读标准输入
        public bool HandleSignals = true;
    }

    internal sealed class RecordResult
    {
        public int ExitCode;
        public string Reason;
        public string ScreenPath, CursorPath, MetaPath;
        public Dictionary<string, object> Meta;
        public bool SystemAudioActive, MicActive;
        public bool InputHooksOk;
    }

    internal sealed class AudioTrackState
    {
        public string Name;
        public AudioCapture Cap;
        public int Index;
        public int Rate, Channels;
        public double Expected;              // 下一段写入的时间线位置（相对首帧，秒）
        public long Written;                 // 已写帧数
        public long DroppedBefore;           // 首帧之前丢掉的帧数
        public double FirstAbs = double.NaN; // 第一段真实音频的 QPC 秒
        public readonly List<Tuple<double, short[], int>> Pending = new List<Tuple<double, short[], int>>();
    }

    internal sealed class Recorder
    {
        private readonly RecordOptions _o;
        private readonly ManualResetEventSlim _stopEvt = new ManualResetEventSlim(false);
        private string _stopReason;
        private readonly object _wl = new object();

        private D3DDevice _dev;
        private ScreenCapture _cap;
        private Mp4Writer _writer;
        private InputTracker _input;
        private readonly List<AudioTrackState> _tracks = new List<AudioTrackState>();
        private AudioTrackState _sys, _mic;

        private bool _ready, _stopping, _windowClosed;
        private double _firstQpc, _lastRel = -1;
        private long _frames;
        private IntPtr _lastBuffer = IntPtr.Zero;
        private int _w, _h, _fps;
        private long _lastVideoDur;

        public Recorder(RecordOptions o) { _o = o; }

        public void RequestStop(string reason)
        {
            lock (_stopEvt)
            {
                if (_stopReason != null) return;
                _stopReason = reason;
            }
            _stopEvt.Set();
        }

        public RecordResult Run()
        {
            var res = new RecordResult { ExitCode = 0 };
            string dir = Path.GetFullPath(_o.OutDir);
            Directory.CreateDirectory(dir);
            string screen = Path.Combine(dir, "screen.mp4"), cursor = Path.Combine(dir, "cursor.jsonl"), metaPath = Path.Combine(dir, "meta.json");
            res.ScreenPath = screen; res.CursorPath = cursor; res.MetaPath = metaPath;
            _fps = Math.Max(1, Math.Min(120, _o.Fps));
            bool windowMode = _o.WindowId.HasValue;
            string wallStart = DateTime.Now.ToString("yyyy-MM-dd'T'HH:mm:ss.fffzzz", CultureInfo.InvariantCulture);

            Native.timeBeginPeriod(1);
            try
            {
                // ---- 目标 ----
                GraphicsCaptureItem item;
                DisplayInfo disp;
                IntPtr hwnd = IntPtr.Zero;
                int ox, oy;
                if (windowMode)
                {
                    hwnd = new IntPtr(_o.WindowId.Value);
                    if (!Native.IsWindow(hwnd)) return Fail(res, "window not found: " + _o.WindowId.Value);
                    int wx, wy, ww, wh;
                    if (!Screens.WindowFrame(hwnd, out wx, out wy, out ww, out wh)) return Fail(res, "cannot read window frame");
                    ox = wx; oy = wy;
                    disp = Screens.DisplayAt(wx + ww / 2, wy + wh / 2);
                    item = CaptureItems.ForWindow(hwnd);
                }
                else
                {
                    disp = _o.DisplayId.HasValue ? Screens.FindDisplay(_o.DisplayId.Value) : Screens.MainDisplay();
                    if (disp == null) return Fail(res, _o.DisplayId.HasValue ? "display not found: " + _o.DisplayId.Value : "no display");
                    ox = disp.X; oy = disp.Y;
                    item = CaptureItems.ForMonitor(disp.Hmon);
                }
                double scale = disp != null ? disp.Scale : 1.0;

                _dev = new D3DDevice();
                _cap = new ScreenCapture(_dev, item, OnFrame);
                _w = _cap.Width; _h = _cap.Height;
                _cap.Closed += () => { if (windowMode) { Out.ErrorEvent("window closed"); _windowClosed = true; RequestStop("window-closed"); } };

                // ---- 音频（打不开就没有这条音轨，给警告） ----
                if (_o.SystemAudio) _sys = OpenAudio("system", true);
                if (_o.Mic) _mic = OpenAudio("mic", false);
                res.SystemAudioActive = _sys != null;
                res.MicActive = _mic != null;
                if (_sys != null) _tracks.Add(_sys);
                if (_mic != null) _tracks.Add(_mic);
                for (int i = 0; i < _tracks.Count; i++) _tracks[i].Index = i;
                if (_mic != null) _mic.Cap.OnLevel = db => Out.Event("level", "mic", Math.Round(db, 1));

                // ---- 编码器：硬件优先，失败退回软件 ----
                var specs = new Mp4Writer.AudioSpec[_tracks.Count];
                for (int i = 0; i < specs.Length; i++) specs[i] = new Mp4Writer.AudioSpec { Rate = _tracks[i].Rate, Channels = _tracks[i].Channels };
                string encoder = "hardware";
                try
                {
                    if (_dev.IsWarp) throw new InvalidOperationException("没有硬件 D3D 设备");
                    _writer = new Mp4Writer(screen, _w, _h, _fps, _dev, true, specs);
                }
                catch (Exception ex)
                {
                    Out.Log("硬件编码不可用，改用软件编码: " + Err.Describe(ex));
                    encoder = "software";
                    _writer = new Mp4Writer(screen, _w, _h, _fps, _dev, false, specs);
                }

                // ---- 输入采集 ----
                _input = new InputTracker(windowMode, hwnd, ox, oy, scale);
                _input.Start();
                res.InputHooksOk = _input.ClickTap;

                foreach (var t in _tracks)
                {
                    var tr = t;
                    tr.Cap.OnPcm = (q, pcm, n) => OnAudio(tr, q, pcm, n);
                }

                foreach (var t in _tracks) t.Cap.Start();
                _cap.Start();
                string startedWarn = null;
                if (!_cap.CursorCaptureDisabled) startedWarn = "cursor capture could not be disabled: " + _cap.BorderInfo;
                if (startedWarn != null) Out.Warning(startedWarn);
                if (!_cap.BorderlessOk && _cap.BorderInfo.Length > 0) Out.Log("border: " + _cap.BorderInfo);

                var started = new Dictionary<string, object>
                {
                    { "event", "started" }, { "out", dir }, { "fps", _fps },
                    { "systemAudio", _sys != null }, { "mic", _mic != null },
                    { "pixelWidth", _w }, { "pixelHeight", _h }, { "scale", scale },
                    { "mode", windowMode ? "window" : "display" }
                };
                if (windowMode) started["windowID"] = _o.WindowId.Value;
                Out.Event(started);

                if (_o.ReadStdin) StartStdin();
                if (_o.HandleSignals) HookSignals();
                Timer durTimer = null;
                if (_o.Duration.HasValue) durTimer = new Timer(_ => RequestStop("duration"), null, (int)(_o.Duration.Value * 1000), Timeout.Infinite);
                var tick = new Thread(MaintenanceLoop) { IsBackground = true, Name = "audio-tick" };
                tick.Start();

                while (!_stopEvt.Wait(100))
                {
                    if (windowMode && !Native.IsWindow(hwnd) && !_windowClosed)
                    {
                        _windowClosed = true;
                        Out.ErrorEvent("window closed");
                        RequestStop("window-closed");
                    }
                }
                if (durTimer != null) durTimer.Dispose();

                // ---- 收尾 ----
                double stopQpc = Native.QpcSeconds();
                string wallStop = DateTime.Now.ToString("yyyy-MM-dd'T'HH:mm:ss.fffzzz", CultureInfo.InvariantCulture);
                try { _cap.Stop(); } catch (Exception) { }
                foreach (var t in _tracks) { try { t.Cap.Stop(); } catch (Exception) { } }
                double duration = 0;
                string finalErr = null;
                lock (_wl)
                {
                    _stopping = true;
                    try { duration = FinishVideo(stopQpc); }
                    catch (Exception ex) { finalErr = Err.Describe(ex); }
                }
                try { _input.Stop(); } catch (Exception) { }
                if (finalErr != null)
                {
                    Out.ErrorEvent(finalErr);
                    res.ExitCode = 1;
                    res.Reason = "error:" + finalErr;
                }
                else
                {
                    try { _input.WriteJsonl(cursor, _firstQpc); }
                    catch (Exception ex) { Out.ErrorEvent("write cursor.jsonl failed: " + ex.Message); res.ExitCode = 1; }

                    var meta = BuildMeta(disp, scale, windowMode, hwnd, duration, wallStart, wallStop, encoder);
                    File.WriteAllText(metaPath, Out.Json(meta), new UTF8Encoding(false));
                    res.Meta = meta;
                    res.Reason = _stopReason;
                }
                if (res.Reason == null) res.Reason = _stopReason ?? "error";
                Out.Event(new Dictionary<string, object>
                {
                    { "event", "stopped" }, { "reason", res.Reason },
                    { "files", new Dictionary<string, object> { { "screen", screen }, { "cursor", cursor }, { "meta", metaPath } } }
                });
                return res;
            }
            catch (Exception ex)
            {
                string m = Err.Describe(ex);
                Out.ErrorEvent(m);
                CleanupAfterError();
                Out.Event("stopped", "reason", "error:" + m, "files", new Dictionary<string, object>());
                res.ExitCode = 1;
                res.Reason = "error:" + m;
                return res;
            }
            finally { Native.timeEndPeriod(1); }
        }

        private RecordResult Fail(RecordResult r, string msg)
        {
            Out.ErrorEvent(msg);
            Out.Event("stopped", "reason", "error:" + msg, "files", new Dictionary<string, object>());
            r.ExitCode = 1;
            r.Reason = "error:" + msg;
            return r;
        }

        private void CleanupAfterError()
        {
            try { _cap?.Stop(); } catch (Exception) { }
            foreach (var t in _tracks) { try { t.Cap.Stop(); } catch (Exception) { } }
            try { _input?.Stop(); } catch (Exception) { }
            try { _writer?.Dispose(); } catch (Exception) { }
        }

        private AudioTrackState OpenAudio(string name, bool loopback)
        {
            try
            {
                var c = new AudioCapture(loopback);
                c.Open();
                Out.Log(name + " audio: " + c.Format);
                return new AudioTrackState { Name = name, Cap = c, Rate = c.OutRate, Channels = c.OutChannels };
            }
            catch (Exception ex)
            {
                Out.Warning(name + " audio unavailable: " + AudioCapture.Describe(ex));
                return null;
            }
        }

        // ---------- 停止来源 ----------
        private void StartStdin()
        {
            var t = new Thread(() =>
            {
                try
                {
                    var r = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
                    string line;
                    while ((line = r.ReadLine()) != null)
                    {
                        if (line.Trim() == "stop") { RequestStop("stdin"); return; }
                    }
                    RequestStop("stdin-eof");
                }
                catch (Exception) { RequestStop("stdin-eof"); }
            }) { IsBackground = true, Name = "stdin" };
            t.Start();
        }

        private PosixSignalRegistration _sigTerm;

        private void HookSignals()
        {
            Console.CancelKeyPress += (s, e) => { e.Cancel = true; RequestStop("signal"); };
            try { _sigTerm = PosixSignalRegistration.Create(PosixSignal.SIGTERM, ctx => { ctx.Cancel = true; RequestStop("signal"); }); }
            catch (Exception) { }
        }

        // ---------- 视频帧 ----------
        private IntPtr MakeBuffer(Direct3D11CaptureFrame frame, bool gpu)
        {
            if (gpu)
            {
                IntPtr tex = _dev.CopySurface(frame.Surface, _w, _h);
                try { return Mf.CreateDxgiBuffer(tex, _w * _h * 4); }
                finally { Native.Release(tex); }
            }
            using (var bmp = SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface).AsTask().GetAwaiter().GetResult())
            {
                int len = bmp.PixelWidth * bmp.PixelHeight * 4;
                if (bmp.PixelWidth != _w || bmp.PixelHeight != _h) throw new InvalidOperationException("帧尺寸 " + bmp.PixelWidth + "x" + bmp.PixelHeight + " 与录制尺寸 " + _w + "x" + _h + " 不一致");
                var buf = new Windows.Storage.Streams.Buffer((uint)len);
                bmp.CopyToBuffer(buf);
                var data = new byte[len];
                using (var reader = DataReader.FromBuffer(buf)) reader.ReadBytes(data);
                unsafe { fixed (byte* p = data) return Mf.CreateMemoryBuffer(p, len); }
            }
        }

        private void OnFrame(Direct3D11CaptureFrame frame)
        {
            try
            {
                double srt = frame.SystemRelativeTime.TotalSeconds;
                lock (_wl)
                {
                    if (_stopping || _writer == null) return;
                    bool first = !_ready && _frames == 0;
                    double firstQpc = first ? srt : _firstQpc;
                    double rel = srt - firstQpc;
                    if (!first && rel <= _lastRel) return; // 重复或乱序
                    long dur = (long)(1e7 / _fps);
                    IntPtr buf = MakeBuffer(frame, _writer.Gpu);
                    try
                    {
                        _writer.WriteVideo(buf, (long)(rel * 1e7), dur);
                    }
                    catch (Exception ex)
                    {
                        if (!first || !_writer.Gpu) { Native.Release(buf); throw; }
                        // 第一帧就失败：硬件编码路径不通，换软件编码重来（此时还没写过任何音频）
                        Out.Log("硬件编码写入失败，改用软件编码: " + Err.Describe(ex));
                        Native.Release(buf);
                        var specs = new Mp4Writer.AudioSpec[_tracks.Count];
                        for (int i = 0; i < specs.Length; i++) specs[i] = new Mp4Writer.AudioSpec { Rate = _tracks[i].Rate, Channels = _tracks[i].Channels };
                        string path = Path.Combine(Path.GetFullPath(_o.OutDir), "screen.mp4");
                        _writer.Dispose();
                        _writer = new Mp4Writer(path, _w, _h, _fps, _dev, false, specs);
                        buf = MakeBuffer(frame, false);
                        _writer.WriteVideo(buf, 0, dur);
                    }
                    if (first) { _firstQpc = srt; }
                    Native.Release(_lastBuffer);
                    _lastBuffer = buf;
                    _lastRel = rel;
                    _lastVideoDur = dur;
                    _frames++;
                    if (first)
                    {
                        _ready = true;
                        foreach (var t in _tracks)
                        {
                            foreach (var p in t.Pending) ProcessAudio(t, p.Item1, p.Item2, p.Item3);
                            t.Pending.Clear();
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Out.Log("frame: " + Err.Describe(ex));
                RequestStop("error:" + ex.Message);
            }
            finally { frame.Dispose(); }
        }

        // ---------- 音频 ----------
        private void OnAudio(AudioTrackState tr, double qpc, short[] pcm, int frames)
        {
            try
            {
                lock (_wl)
                {
                    if (_stopping) return;
                    if (!_ready)
                    {
                        if (tr.Pending.Count < 3000) tr.Pending.Add(Tuple.Create(qpc, pcm, frames));
                        return;
                    }
                    ProcessAudio(tr, qpc, pcm, frames);
                }
            }
            catch (Exception ex) { Out.Log("audio: " + Err.Describe(ex)); }
        }

        // 调用时已持有 _wl，且首帧已写入
        private void ProcessAudio(AudioTrackState tr, double qpc, short[] pcm, int frames)
        {
            double t = qpc - _firstQpc;
            double dur = (double)frames / tr.Rate;
            if (t + dur <= 0) { tr.DroppedBefore += frames; return; }
            int skip = 0;
            if (t < 0)
            {
                skip = (int)Math.Ceiling(-t * tr.Rate);
                tr.DroppedBefore += Math.Min(skip, frames);
                if (skip >= frames) return;
                t += (double)skip / tr.Rate;
            }
            if (double.IsNaN(tr.FirstAbs)) tr.FirstAbs = _firstQpc + t;
            if (t > tr.Expected + 0.02) PadSilence(tr, t);
            else if (t < tr.Expected - 0.05)
            {
                skip += (int)((tr.Expected - t) * tr.Rate);
                if (skip >= frames) return;
            }
            WriteAudioChunk(tr, pcm, skip, frames - skip);
        }

        private void WriteAudioChunk(AudioTrackState tr, short[] pcm, int skipFrames, int frames)
        {
            short[] data = pcm;
            int count = frames * tr.Channels;
            if (skipFrames > 0)
            {
                data = new short[count];
                Array.Copy(pcm, skipFrames * tr.Channels, data, 0, count);
            }
            _writer.WriteAudio(tr.Index, data, count, (long)(tr.Expected * 1e7), (long)(frames * 1e7 / tr.Rate));
            tr.Expected += (double)frames / tr.Rate;
            tr.Written += frames;
        }

        // 用静音补到 untilT（相对首帧的秒）
        private void PadSilence(AudioTrackState tr, double untilT)
        {
            long total = (long)((untilT - tr.Expected) * tr.Rate);
            while (total > 0)
            {
                int n = (int)Math.Min(total, tr.Rate / 2);
                _writer.WriteAudio(tr.Index, new short[n * tr.Channels], n * tr.Channels, (long)(tr.Expected * 1e7), (long)(n * 1e7 / tr.Rate));
                tr.Expected += (double)n / tr.Rate;
                tr.Written += n;
                total -= n;
            }
        }

        // 系统声音在静音时没有数据包，定时补静音，避免音轨出现空洞、视频数据在写入器里越积越多
        private void MaintenanceLoop()
        {
            while (!_stopEvt.Wait(100))
            {
                try
                {
                    lock (_wl)
                    {
                        if (!_ready || _stopping) continue;
                        double target = Native.QpcSeconds() - _firstQpc - 0.25;
                        foreach (var t in _tracks) if (target > t.Expected + 0.05) PadSilence(t, target);
                    }
                }
                catch (Exception ex) { Out.Log("audio tick: " + Err.Describe(ex)); }
            }
        }

        // ---------- 收尾（已持有 _wl） ----------
        private double FinishVideo(double stopQpc)
        {
            if (!_ready || _frames == 0 || _writer == null) throw new InvalidOperationException("no frames captured");
            double frameDur = 1.0 / _fps;
            double endT = stopQpc - _firstQpc;
            if (endT - _lastRel > 2 * frameDur)
            {
                double t = Math.Max(endT - frameDur, _lastRel + frameDur / 2);
                _writer.WriteVideo(_lastBuffer, (long)(t * 1e7), _lastVideoDur);
                _lastRel = t;
                _frames++;
            }
            double videoEnd = _lastRel + frameDur;
            foreach (var t in _tracks) if (videoEnd > t.Expected) PadSilence(t, videoEnd);
            _writer.Finish();
            _writer.Dispose();
            _writer = null;
            Native.Release(_lastBuffer);
            _lastBuffer = IntPtr.Zero;
            return videoEnd;
        }

        private Dictionary<string, object> BuildMeta(DisplayInfo disp, double scale, bool windowMode, IntPtr hwnd, double duration, string wallStart, string wallStop, string encoder)
        {
            var m = new Dictionary<string, object>
            {
                { "platform", "win32" },
                { "displayID", disp != null ? disp.Id : 0 },
                { "sizePoints", new Dictionary<string, object> { { "w", (int)Math.Round(_w / scale) }, { "h", (int)Math.Round(_h / scale) } } },
                { "sizePixels", new Dictionary<string, object> { { "w", _w }, { "h", _h } } },
                { "scale", scale },
                { "fps", _fps },
                { "showsCursor", false },
                { "codec", "h264" },
                { "encoder", encoder },
                { "mode", windowMode ? "window" : "display" }
            };
            if (windowMode) m["windowID"] = hwnd.ToInt64();
            bool excluded = _o.ExcludePid.HasValue && !windowMode;
            if (_o.ExcludePid.HasValue) m["excludePid"] = _o.ExcludePid.Value;
            m["excludedApp"] = excluded;
            if (excluded) m["excludeMethod"] = "content-protection";
            m["windowClosed"] = _windowClosed;
            m["clickTap"] = _input.ClickTap;
            m["clickEvents"] = _input.ClickEvents;
            m["keyEvents"] = _input.KeyEvents;
            m["caretSamples"] = _input.CaretSamples;
            m["caretSources"] = new Dictionary<string, object> { { "uia", _input.CaretUia }, { "guithread", _input.CaretGui } };
            m["firstFramePTS"] = _firstQpc;
            m["durationSec"] = Math.Round(duration, 4);
            m["clockOffsetHostMinusUptime"] = 0;
            m["wallClockStart"] = wallStart;
            m["wallClockStop"] = wallStop;
            m["cursorSamples"] = _input.CursorSamples;
            m["cursorShapes"] = _input.CursorImageLines;
            m["shapeChanges"] = _input.ShapeLines;
            m["scrollEvents"] = _input.ScrollLines;
            m["frames"] = _frames;
            m["droppedBackpressure"] = 0;
            m["frameStatusCounts"] = new Dictionary<string, object> { { "complete", _frames } };
            m["systemAudioSamples"] = _sys != null ? _sys.Written : 0;
            m["micAudioSamples"] = _mic != null ? _mic.Written : 0;
            long dropped = 0;
            var firstAudio = new Dictionary<string, object>();
            foreach (var t in _tracks)
            {
                dropped += t.DroppedBefore;
                if (!double.IsNaN(t.FirstAbs)) firstAudio[t.Name] = t.FirstAbs;
            }
            m["audioDroppedBeforeFirstFrame"] = dropped;
            m["firstAudioPTS"] = firstAudio;
            return m;
        }
    }
}
