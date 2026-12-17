using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Windows.Foundation.Metadata;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Media.Core;
using Windows.Media.MediaProperties;
using Windows.Media.Transcoding;
using Windows.Storage;
using Windows.Storage.Streams;

namespace WgcProbe
{
    /// <summary>一次屏幕捕获。可选编码成 MP4；可选抓取单帧像素。</summary>
    internal sealed class ScreenCapture
    {
        private readonly IntPtr _hmon;
        private readonly string _mp4Path;
        private IDirect3DDevice _device;
        private GraphicsCaptureItem _item;
        private Direct3D11CaptureFramePool _pool;
        private GraphicsCaptureSession _session;
        private BlockingCollection<MediaStreamSample> _queue;
        private Task _transcodeTask;
        private TimeSpan? _first;
        private readonly object _lock = new object();
        private int _snapRequested;

        public int Width;
        public int Height;
        public string BorderInfo = "";
        public readonly List<double> FrameTimes = new List<double>(); // SystemRelativeTime，秒
        public int Dropped;
        public string TranscodeError;
        public byte[] SnapPixels;   // BGRA
        public int SnapWidth;
        public int SnapHeight;
        public string SnapError;
        public bool CursorCaptureDisabled;

        public ScreenCapture(IntPtr hmon, string mp4Path)
        {
            _hmon = hmon;
            _mp4Path = mp4Path == null ? null : System.IO.Path.GetFullPath(mp4Path);
        }

        public void RequestSnapshot() { Interlocked.Exchange(ref _snapRequested, 1); SnapPixels = null; }

        private static unsafe IDirect3DDevice CreateDevice()
        {
            IntPtr dev;
            int level;
            IntPtr ctx;
            int hr = Native.D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out dev, out level, out ctx);
            if (hr < 0)
                hr = Native.D3D11CreateDevice(IntPtr.Zero, 5, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out dev, out level, out ctx); // WARP
            if (hr < 0) throw new InvalidOperationException("D3D11CreateDevice 失败 0x" + hr.ToString("X8"));
            Guid iidDxgi = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
            IntPtr dxgi;
            hr = System.Runtime.InteropServices.Marshal.QueryInterface(dev, ref iidDxgi, out dxgi);
            if (hr < 0) throw new InvalidOperationException("QueryInterface(IDXGIDevice) 失败 0x" + hr.ToString("X8"));
            IntPtr inspectable;
            hr = Native.CreateDirect3D11DeviceFromDXGIDevice(dxgi, out inspectable);
            if (hr < 0) throw new InvalidOperationException("CreateDirect3D11DeviceFromDXGIDevice 失败 0x" + hr.ToString("X8"));
            var d = WinRT.MarshalInterface<IDirect3DDevice>.FromAbi(inspectable);
            if (d == null) throw new InvalidOperationException("IDirect3DDevice 封送结果为空");
            return d;
        }

        private const string ClassName = "Windows.Graphics.Capture.GraphicsCaptureItem";

        private static unsafe GraphicsCaptureItem CreateItemForMonitor(IntPtr hmon)
        {
            IntPtr hs;
            int hr = Native.WindowsCreateString(ClassName, ClassName.Length, out hs);
            if (hr < 0) throw new InvalidOperationException("WindowsCreateString 失败");
            try
            {
                Guid iidInterop = new Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356");
                IntPtr factory;
                hr = Native.RoGetActivationFactory(hs, ref iidInterop, out factory);
                if (hr < 0) throw new InvalidOperationException("RoGetActivationFactory 失败 0x" + hr.ToString("X8"));
                Guid iidItem = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
                IntPtr itemPtr;
                // IGraphicsCaptureItemInterop 继承 IUnknown（windows.graphics.capture.interop.h）：0-2 IUnknown, 3 CreateForWindow, 4 CreateForMonitor
                var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, Guid*, IntPtr*, int>)Native.VTable(factory, 4);
                hr = fn(factory, hmon, &iidItem, &itemPtr);
                if (hr < 0) throw new InvalidOperationException("CreateForMonitor 失败 0x" + hr.ToString("X8"));
                if (itemPtr == IntPtr.Zero) throw new InvalidOperationException("CreateForMonitor 返回空指针 hmon=" + hmon);
                var item = WinRT.MarshalInterface<GraphicsCaptureItem>.FromAbi(itemPtr);
                if (item == null) throw new InvalidOperationException("GraphicsCaptureItem 封送结果为空");
                return item;
            }
            finally
            {
                Native.WindowsDeleteString(hs);
            }
        }

        public void Start()
        {
            if (!GraphicsCaptureSession.IsSupported()) throw new InvalidOperationException("系统不支持 Windows.Graphics.Capture");
            _device = CreateDevice();
            if (_hmon == IntPtr.Zero) throw new InvalidOperationException("找不到主显示器句柄");
            _item = CreateItemForMonitor(_hmon);
            Width = _item.Size.Width & ~1;
            Height = _item.Size.Height & ~1;
            if (Width <= 0 || Height <= 0) throw new InvalidOperationException("捕获尺寸无效");

            if (_mp4Path != null) StartEncoder();

            _pool = Direct3D11CaptureFramePool.CreateFreeThreaded(_device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 8,
                new Windows.Graphics.SizeInt32 { Width = Width, Height = Height });
            _pool.FrameArrived += OnFrameArrived;
            _session = _pool.CreateCaptureSession(_item);

            try { _session.IsCursorCaptureEnabled = false; CursorCaptureDisabled = true; }
            catch (Exception ex) { BorderInfo += "关闭鼠标捕获失败: " + ex.Message + "; "; }

            ConfigureBorder();
            _session.StartCapture();
        }

        private void ConfigureBorder()
        {
            bool present = false;
            try { present = ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsBorderRequired"); }
            catch (Exception) { }
            if (!present) { BorderInfo += "系统不支持去黄框（有黄框）"; return; }
            try
            {
                var st = GraphicsCaptureAccess.RequestAccessAsync(GraphicsCaptureAccessKind.Borderless).AsTask().GetAwaiter().GetResult();
                BorderInfo += "RequestAccess(Borderless)=" + st + "; ";
            }
            catch (Exception ex) { BorderInfo += "RequestAccess 失败: " + ex.Message + "; "; }
            try
            {
                _session.IsBorderRequired = false;
                BorderInfo += "已设置 IsBorderRequired=false（无黄框，需肉眼确认）";
            }
            catch (Exception ex) { BorderInfo += "设置 IsBorderRequired 失败: " + ex.Message + "（可能有黄框）"; }
        }

        private void StartEncoder()
        {
            _queue = new BlockingCollection<MediaStreamSample>(new ConcurrentQueue<MediaStreamSample>(), 4);
            var profile = MediaEncodingProfile.CreateMp4(VideoEncodingQuality.HD1080p);
            profile.Audio = null;
            profile.Video.Width = (uint)Width;
            profile.Video.Height = (uint)Height;
            profile.Video.Bitrate = 8000000;
            profile.Video.FrameRate.Numerator = 60;
            profile.Video.FrameRate.Denominator = 1;

            var props = VideoEncodingProperties.CreateUncompressed(MediaEncodingSubtypes.Bgra8, (uint)Width, (uint)Height);
            props.FrameRate.Numerator = 60;
            props.FrameRate.Denominator = 1;
            var source = new MediaStreamSource(new VideoStreamDescriptor(props));
            source.BufferTime = TimeSpan.Zero;
            source.Starting += (s, a) => a.Request.SetActualStartPosition(TimeSpan.Zero);
            source.SampleRequested += (s, a) =>
            {
                MediaStreamSample sample;
                if (_queue.TryTake(out sample, -1)) a.Request.Sample = sample;
                else a.Request.Sample = null;
            };

            File.WriteAllBytes(_mp4Path, new byte[0]);
            var file = StorageFile.GetFileFromPathAsync(_mp4Path).AsTask().GetAwaiter().GetResult();
            var stream = file.OpenAsync(FileAccessMode.ReadWrite).AsTask().GetAwaiter().GetResult();
            var transcoder = new MediaTranscoder { HardwareAccelerationEnabled = true };
            var prepared = transcoder.PrepareMediaStreamSourceTranscodeAsync(source, stream, profile).AsTask().GetAwaiter().GetResult();
            if (prepared == null) throw new InvalidOperationException("PrepareMediaStreamSourceTranscodeAsync 返回空");
            if (!prepared.CanTranscode) throw new InvalidOperationException("编码器无法转码: " + prepared.FailureReason);
            _transcodeTask = Task.Run(async () =>
            {
                try { await prepared.TranscodeAsync().AsTask(); }
                catch (Exception ex) { TranscodeError = Err.Describe(ex); }
                finally { stream.Dispose(); }
            });
        }

        private void OnFrameArrived(Direct3D11CaptureFramePool sender, object args)
        {
            try
            {
                var frame = sender.TryGetNextFrame();
                if (frame == null) return;
                TimeSpan t = frame.SystemRelativeTime;
                bool keep = false;
                lock (_lock)
                {
                    FrameTimes.Add(t.TotalSeconds);
                    if (_first == null) _first = t;
                }

                if (Interlocked.CompareExchange(ref _snapRequested, 0, 1) == 1)
                {
                    try
                    {
                        var bmp = SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface).AsTask().GetAwaiter().GetResult();
                        var buf = new Windows.Storage.Streams.Buffer((uint)(bmp.PixelWidth * bmp.PixelHeight * 4));
                        bmp.CopyToBuffer(buf);
                        var data = new byte[buf.Length];
                        using (var reader = DataReader.FromBuffer(buf)) reader.ReadBytes(data);
                        SnapWidth = bmp.PixelWidth;
                        SnapHeight = bmp.PixelHeight;
                        SnapPixels = data;
                        bmp.Dispose();
                    }
                    catch (Exception ex) { SnapError = Err.Describe(ex); }
                }

                if (_queue != null && !_queue.IsAddingCompleted)
                {
                    var sample = MediaStreamSample.CreateFromDirect3D11Surface(frame.Surface, t - _first.Value);
                    sample.Duration = TimeSpan.FromTicks(166667);
                    sample.Processed += (s, o) => frame.Dispose();
                    try
                    {
                        if (_queue.TryAdd(sample)) keep = true;
                        else Interlocked.Increment(ref Dropped);
                    }
                    catch (InvalidOperationException) { }
                }
                if (!keep) frame.Dispose();
            }
            catch (Exception ex)
            {
                if (SnapError == null) SnapError = "FrameArrived: " + Err.Describe(ex);
            }
        }

        /// <summary>停止捕获并等待编码结束。</summary>
        public void Stop()
        {
            try { _session?.Dispose(); } catch (Exception) { }
            try { if (_pool != null) _pool.FrameArrived -= OnFrameArrived; _pool?.Dispose(); } catch (Exception) { }
            try { _queue?.CompleteAdding(); } catch (Exception) { }
            try
            {
                if (_transcodeTask != null && !_transcodeTask.Wait(20000)) TranscodeError = "编码收尾超过 20 秒未完成";
            }
            catch (Exception ex) { TranscodeError = ex.Message; }
        }
    }
}
