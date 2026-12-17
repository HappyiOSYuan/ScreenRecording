using System;
using System.Runtime.InteropServices;
using System.Threading;
using Windows.Foundation.Metadata;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace WgcRecorder
{
    /// <summary>D3D11 设备（硬件优先，不行退回 WARP）。</summary>
    internal sealed unsafe class D3DDevice
    {
        public IntPtr Device;            // ID3D11Device*
        public IntPtr Context;           // ID3D11DeviceContext*
        public IDirect3DDevice WinRt;
        public bool IsWarp;

        public D3DDevice()
        {
            IntPtr dev, ctx;
            int level;
            // D3D11_CREATE_DEVICE_BGRA_SUPPORT(0x20) | VIDEO_SUPPORT(0x800)
            int hr = Native.D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20 | 0x800, IntPtr.Zero, 0, 7, out dev, out level, out ctx);
            if (hr < 0) hr = Native.D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out dev, out level, out ctx);
            if (hr < 0)
            {
                IsWarp = true;
                hr = Native.D3D11CreateDevice(IntPtr.Zero, 5, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out dev, out level, out ctx);
            }
            Native.Check(hr, "D3D11CreateDevice");
            Device = dev;
            Context = ctx;

            // 编码线程和捕获线程会同时用这个设备
            Guid iidMt = new Guid("9B7E4E00-342C-4106-A19F-4F2704F689F0");
            IntPtr mt;
            if (Marshal.QueryInterface(dev, ref iidMt, out mt) >= 0 && mt != IntPtr.Zero)
            {
                // ID3D10Multithread: 3 Enter, 4 Leave, 5 SetMultithreadProtected
                ((delegate* unmanaged[Stdcall]<IntPtr, int, int>)Native.VTable(mt, 5))(mt, 1);
                Native.Release(mt);
            }

            Guid iidDxgi = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
            IntPtr dxgi;
            Native.Check(Marshal.QueryInterface(dev, ref iidDxgi, out dxgi), "QueryInterface(IDXGIDevice)");
            IntPtr inspectable;
            hr = Native.CreateDirect3D11DeviceFromDXGIDevice(dxgi, out inspectable);
            Native.Release(dxgi);
            Native.Check(hr, "CreateDirect3D11DeviceFromDXGIDevice");
            WinRt = WinRT.MarshalInterface<IDirect3DDevice>.FromAbi(inspectable);
            if (WinRt == null) throw new InvalidOperationException("IDirect3DDevice 封送结果为空");
        }

        /// <summary>把 WGC 的帧表面复制成一张新纹理（调用方负责 Release）。帧池会复用表面，所以必须复制。</summary>
        public IntPtr CopySurface(IDirect3DSurface surface, int width, int height)
        {
            IntPtr abi = WinRT.MarshalInterface<IDirect3DSurface>.FromManaged(surface);
            IntPtr access = IntPtr.Zero, src = IntPtr.Zero, dst = IntPtr.Zero;
            try
            {
                Guid iidAccess = new Guid("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1");
                Native.Check(Marshal.QueryInterface(abi, ref iidAccess, out access), "QueryInterface(IDirect3DDxgiInterfaceAccess)");
                Guid iidTex = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
                // IDirect3DDxgiInterfaceAccess : IUnknown，3 GetInterface
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, IntPtr*, int>)Native.VTable(access, 3))(access, &iidTex, &src), "GetInterface(ID3D11Texture2D)");
                uint* desc = stackalloc uint[11];
                desc[0] = (uint)width; desc[1] = (uint)height; desc[2] = 1; desc[3] = 1;
                desc[4] = 87;            // DXGI_FORMAT_B8G8R8A8_UNORM
                desc[5] = 1; desc[6] = 0; // SampleDesc
                desc[7] = 0;             // USAGE_DEFAULT
                desc[8] = 0x28;          // BIND_SHADER_RESOURCE | BIND_RENDER_TARGET
                desc[9] = 0; desc[10] = 0;
                IntPtr tex;
                // ID3D11Device: 3 CreateBuffer, 4 CreateTexture1D, 5 CreateTexture2D
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, void*, void*, IntPtr*, int>)Native.VTable(Device, 5))(Device, desc, null, &tex), "CreateTexture2D");
                dst = tex;
                // ID3D11DeviceContext: 47 CopyResource（ID3D11DeviceChild 占 3-6，随后按头文件顺序）
                ((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, IntPtr, void>)Native.VTable(Context, 47))(Context, dst, src);
                IntPtr r = dst;
                dst = IntPtr.Zero;
                return r;
            }
            finally
            {
                Native.Release(dst);
                Native.Release(src);
                Native.Release(access);
                Native.Release(abi);
            }
        }
    }

    internal static class CaptureItems
    {
        private const string ClassName = "Windows.Graphics.Capture.GraphicsCaptureItem";

        // IGraphicsCaptureItemInterop 继承 IUnknown（windows.graphics.capture.interop.h）：0-2 IUnknown, 3 CreateForWindow, 4 CreateForMonitor
        private static unsafe GraphicsCaptureItem Create(int slot, IntPtr handle)
        {
            IntPtr hs;
            Native.Check(Native.WindowsCreateString(ClassName, ClassName.Length, out hs), "WindowsCreateString");
            try
            {
                Guid iidInterop = new Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356");
                IntPtr factory;
                Native.Check(Native.RoGetActivationFactory(hs, ref iidInterop, out factory), "RoGetActivationFactory");
                Guid iidItem = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
                IntPtr itemPtr = IntPtr.Zero;
                var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, Guid*, IntPtr*, int>)Native.VTable(factory, slot);
                int hr = fn(factory, handle, &iidItem, &itemPtr);
                Native.Release(factory);
                Native.Check(hr, slot == 3 ? "CreateForWindow" : "CreateForMonitor");
                if (itemPtr == IntPtr.Zero) throw new InvalidOperationException("创建捕获项返回空指针");
                var item = WinRT.MarshalInterface<GraphicsCaptureItem>.FromAbi(itemPtr);
                if (item == null) throw new InvalidOperationException("GraphicsCaptureItem 封送结果为空");
                return item;
            }
            finally { Native.WindowsDeleteString(hs); }
        }

        public static GraphicsCaptureItem ForMonitor(IntPtr hmon) { return Create(4, hmon); }
        public static GraphicsCaptureItem ForWindow(IntPtr hwnd) { return Create(3, hwnd); }
    }

    /// <summary>一次屏幕/窗口捕获：帧到达时回调（回调负责 Dispose 帧）。</summary>
    internal sealed class ScreenCapture
    {
        private readonly D3DDevice _dev;
        private readonly GraphicsCaptureItem _item;
        private Direct3D11CaptureFramePool _pool;
        private GraphicsCaptureSession _session;
        private readonly Action<Direct3D11CaptureFrame> _onFrame;
        private volatile bool _stopped;

        public int Width;
        public int Height;
        public string BorderInfo = "";
        public bool CursorCaptureDisabled;
        public bool BorderlessOk;
        public event Action Closed;

        public ScreenCapture(D3DDevice dev, GraphicsCaptureItem item, Action<Direct3D11CaptureFrame> onFrame)
        {
            _dev = dev;
            _item = item;
            _onFrame = onFrame;
            Width = item.Size.Width & ~1;
            Height = item.Size.Height & ~1;
        }

        public void Start()
        {
            if (!GraphicsCaptureSession.IsSupported()) throw new InvalidOperationException("系统不支持 Windows.Graphics.Capture");
            if (Width <= 0 || Height <= 0) throw new InvalidOperationException("捕获尺寸无效");
            _item.Closed += (s, a) => { var h = Closed; if (h != null) h(); };
            _pool = Direct3D11CaptureFramePool.CreateFreeThreaded(_dev.WinRt, DirectXPixelFormat.B8G8R8A8UIntNormalized, 8,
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
            if (!present) { BorderInfo += "系统不支持去黄框"; return; }
            try
            {
                var st = GraphicsCaptureAccess.RequestAccessAsync(GraphicsCaptureAccessKind.Borderless).AsTask().GetAwaiter().GetResult();
                BorderInfo += "RequestAccess(Borderless)=" + st + "; ";
            }
            catch (Exception ex) { BorderInfo += "RequestAccess 失败: " + ex.Message + "; "; }
            try { _session.IsBorderRequired = false; BorderlessOk = true; }
            catch (Exception ex) { BorderInfo += "设置 IsBorderRequired 失败: " + ex.Message; }
        }

        private void OnFrameArrived(Direct3D11CaptureFramePool sender, object args)
        {
            if (_stopped) return;
            try
            {
                var frame = sender.TryGetNextFrame();
                if (frame == null) return;
                _onFrame(frame);
            }
            catch (Exception ex) { Out.Log("FrameArrived: " + Err.Describe(ex)); }
        }

        public void Stop()
        {
            _stopped = true;
            try { _session?.Dispose(); } catch (Exception) { }
            try { if (_pool != null) _pool.FrameArrived -= OnFrameArrived; _pool?.Dispose(); } catch (Exception) { }
        }

        /// <summary>抓一帧（缩略图用）。拿不到返回 null。</summary>
        public static SoftwareBitmap Snapshot(D3DDevice dev, GraphicsCaptureItem item, int timeoutMs)
        {
            int w = Math.Max(2, item.Size.Width & ~1), h = Math.Max(2, item.Size.Height & ~1);
            SoftwareBitmap result = null;
            using (var done = new ManualResetEventSlim(false))
            {
                var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(dev.WinRt, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, new Windows.Graphics.SizeInt32 { Width = w, Height = h });
                GraphicsCaptureSession session = null;
                try
                {
                    int taken = 0;
                    pool.FrameArrived += (s, a) =>
                    {
                        if (Interlocked.Exchange(ref taken, 1) == 1) return;
                        try
                        {
                            using (var f = s.TryGetNextFrame())
                            {
                                if (f != null) result = SoftwareBitmap.CreateCopyFromSurfaceAsync(f.Surface).AsTask().GetAwaiter().GetResult();
                            }
                        }
                        catch (Exception ex) { Out.Log("缩略图取帧失败: " + Err.Describe(ex)); }
                        done.Set();
                    };
                    session = pool.CreateCaptureSession(item);
                    try { session.IsCursorCaptureEnabled = false; } catch (Exception) { }
                    try { if (ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsBorderRequired")) session.IsBorderRequired = false; } catch (Exception) { }
                    session.StartCapture();
                    done.Wait(timeoutMs);
                }
                finally
                {
                    try { session?.Dispose(); } catch (Exception) { }
                    try { pool.Dispose(); } catch (Exception) { }
                }
            }
            return result;
        }
    }
}
