using System;
using System.Runtime.InteropServices;

namespace WgcRecorder
{
    /// <summary>Media Foundation 的原始 COM 调用（不用 NuGet，直接按虚表槽号调用，槽号依据 mfobjects.h / mfreadwrite.h）。</summary>
    internal static unsafe class Mf
    {
        [DllImport("mfplat.dll")] private static extern int MFStartup(uint version, uint flags);
        [DllImport("mfplat.dll")] private static extern int MFShutdown();
        [DllImport("mfplat.dll")] public static extern int MFCreateAttributes(out IntPtr attrs, uint size);
        [DllImport("mfplat.dll")] public static extern int MFCreateMediaType(out IntPtr type);
        [DllImport("mfplat.dll")] public static extern int MFCreateSample(out IntPtr sample);
        [DllImport("mfplat.dll")] public static extern int MFCreateMemoryBuffer(uint max, out IntPtr buffer);
        [DllImport("mfplat.dll")] public static extern int MFCreateDXGIDeviceManager(out uint token, out IntPtr mgr);
        [DllImport("mfplat.dll")] public static extern int MFCreateDXGISurfaceBuffer(ref Guid iid, IntPtr surface, uint subresource, int bottomUp, out IntPtr buffer);
        [DllImport("mfreadwrite.dll", CharSet = CharSet.Unicode)] public static extern int MFCreateSinkWriterFromURL(string url, IntPtr byteStream, IntPtr attrs, out IntPtr writer);

        private static int _started;
        public static void Startup()
        {
            if (System.Threading.Interlocked.Exchange(ref _started, 1) == 1) return;
            Native.Check(MFStartup(0x00020070, 0), "MFStartup");
        }

        // 属性键
        public static readonly Guid MajorType = new Guid("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
        public static readonly Guid Subtype = new Guid("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
        public static readonly Guid AvgBitrate = new Guid("20332624-fb0d-4d9e-bd0d-cbf6786c102e");
        public static readonly Guid InterlaceMode = new Guid("e2724bb8-e676-4806-b4b2-a8d6efb44ccd");
        public static readonly Guid FrameSize = new Guid("1652c33d-d6b2-4012-b834-72030849a37d");
        public static readonly Guid FrameRate = new Guid("c459a2e8-3d2c-4e44-b132-fee5156c7bb0");
        public static readonly Guid PixelAspect = new Guid("c6376a1e-8d0a-4027-be45-6d9a0ad39bb6");
        public static readonly Guid Mpeg2Profile = new Guid("ad76a80b-2d5c-4e0b-b375-64e520137036");
        public static readonly Guid DefaultStride = new Guid("644b4e48-1e02-4516-b0eb-c01ca9d49ac6");
        public static readonly Guid AllSamplesIndependent = new Guid("c9173739-5e56-461c-b713-46fb995cb95f");
        public static readonly Guid AudioChannels = new Guid("37e48bf5-645e-4c5b-89de-ada9e29b696a");
        public static readonly Guid AudioRate = new Guid("5faeeae7-0290-4c31-9e8a-c534f68d9dba");
        public static readonly Guid AudioBits = new Guid("f2deb57f-40fa-4764-aa33-ed4f2d1ff669");
        public static readonly Guid AudioBytesPerSec = new Guid("1aab75c8-cfef-451c-ab95-ac034b8e1731");
        public static readonly Guid AudioBlockAlign = new Guid("322de230-9eeb-43bd-ab7a-ff412251541d");
        public static readonly Guid AacPayload = new Guid("bfbabe79-7434-4d1c-94f0-72a3b9e17188");
        public static readonly Guid AacProfileLevel = new Guid("7632f0e6-9538-4d61-acda-ea29c8c14456");
        public static readonly Guid EnableHardware = new Guid("a634a91c-822b-41b9-a494-4de4643612b0");
        public static readonly Guid DisableThrottling = new Guid("08b845d8-2b74-4afe-9d53-be16d2d5ae4f");
        public static readonly Guid D3DManager = new Guid("ec822da2-e1e9-4b29-a0d8-563c719f4613");
        public static readonly Guid ContainerType = new Guid("150ff23f-4abc-478b-ac4f-e1916fba1ca5");
        public static readonly Guid ContainerMpeg4 = new Guid("dc6cd05d-b9d0-40ef-bd35-fa622c1ab28a");
        public static readonly Guid CodecBFrames = new Guid("8d390aac-dc5c-4200-b57f-814d04babab2");

        public static readonly Guid TypeVideo = new Guid("73646976-0000-0010-8000-00AA00389B71");
        public static readonly Guid TypeAudio = new Guid("73647561-0000-0010-8000-00AA00389B71");
        public static readonly Guid FmtH264 = new Guid("34363248-0000-0010-8000-00AA00389B71");
        public static readonly Guid FmtRgb32 = new Guid("00000016-0000-0010-8000-00AA00389B71");
        public static readonly Guid FmtAac = new Guid("00001610-0000-0010-8000-00AA00389B71");
        public static readonly Guid FmtPcm = new Guid("00000001-0000-0010-8000-00AA00389B71");

        // IMFAttributes 共 30 个方法占槽 3-32：SetUINT32 21, SetUINT64 22, SetGUID 24, SetUnknown 27
        public static void SetU32(IntPtr a, Guid key, uint v)
        {
            Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, uint, int>)Native.VTable(a, 21))(a, &key, v), "SetUINT32");
        }

        public static void SetU64(IntPtr a, Guid key, ulong v)
        {
            Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, ulong, int>)Native.VTable(a, 22))(a, &key, v), "SetUINT64");
        }

        public static void SetGuid(IntPtr a, Guid key, Guid v)
        {
            Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, Guid*, int>)Native.VTable(a, 24))(a, &key, &v), "SetGUID");
        }

        public static void SetUnknown(IntPtr a, Guid key, IntPtr unk)
        {
            Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, IntPtr, int>)Native.VTable(a, 27))(a, &key, unk), "SetUnknown");
        }

        public static ulong Pack(uint hi, uint lo) { return ((ulong)hi << 32) | lo; }

        // IMFSample（继承 IMFAttributes）：SetSampleTime 36, SetSampleDuration 38, AddBuffer 42
        public static IntPtr CreateSample(IntPtr buffer, long time100ns, long duration100ns)
        {
            IntPtr s;
            Native.Check(MFCreateSample(out s), "MFCreateSample");
            try
            {
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, int>)Native.VTable(s, 42))(s, buffer), "AddBuffer");
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, long, int>)Native.VTable(s, 36))(s, time100ns), "SetSampleTime");
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, long, int>)Native.VTable(s, 38))(s, duration100ns), "SetSampleDuration");
                return s;
            }
            catch (Exception)
            {
                Native.Release(s);
                throw;
            }
        }

        // IMFMediaBuffer：3 Lock, 4 Unlock, 6 SetCurrentLength
        public static IntPtr CreateMemoryBuffer(byte* data, int length)
        {
            IntPtr b;
            Native.Check(MFCreateMemoryBuffer((uint)length, out b), "MFCreateMemoryBuffer");
            try
            {
                byte* dst;
                uint max, cur;
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, byte**, uint*, uint*, int>)Native.VTable(b, 3))(b, &dst, &max, &cur), "Lock");
                Buffer.MemoryCopy(data, dst, max, length);
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, int>)Native.VTable(b, 4))(b), "Unlock");
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, uint, int>)Native.VTable(b, 6))(b, (uint)length), "SetCurrentLength");
                return b;
            }
            catch (Exception)
            {
                Native.Release(b);
                throw;
            }
        }

        public static IntPtr CreateDxgiBuffer(IntPtr texture, int length)
        {
            Guid iid = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
            IntPtr b;
            Native.Check(MFCreateDXGISurfaceBuffer(ref iid, texture, 0, 0, out b), "MFCreateDXGISurfaceBuffer");
            try
            {
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, uint, int>)Native.VTable(b, 6))(b, (uint)length), "SetCurrentLength");
                return b;
            }
            catch (Exception)
            {
                Native.Release(b);
                throw;
            }
        }
    }

    /// <summary>用 Sink Writer 写 MP4：一条 H.264 视频，可选 AAC 立体声（系统声音）和 AAC 单声道（麦克风）。</summary>
    internal sealed unsafe class Mp4Writer
    {
        public struct AudioSpec { public int Rate; public int Channels; }

        private IntPtr _writer;
        private IntPtr _devMgr;
        private readonly int _videoIdx;
        private readonly int[] _audioIdx;
        public readonly bool Gpu;
        public readonly int Width, Height;

        public Mp4Writer(string path, int w, int h, int fps, D3DDevice dev, bool gpu, AudioSpec[] audio)
        {
            Mf.Startup();
            Gpu = gpu;
            Width = w;
            Height = h;
            IntPtr attrs = IntPtr.Zero, outType = IntPtr.Zero, inType = IntPtr.Zero;
            try
            {
                Native.Check(Mf.MFCreateAttributes(out attrs, 4), "MFCreateAttributes");
                Mf.SetU32(attrs, Mf.EnableHardware, gpu ? 1u : 0u);
                Mf.SetU32(attrs, Mf.DisableThrottling, 1);
                Mf.SetGuid(attrs, Mf.ContainerType, Mf.ContainerMpeg4);
                if (gpu)
                {
                    uint token;
                    Native.Check(Mf.MFCreateDXGIDeviceManager(out token, out _devMgr), "MFCreateDXGIDeviceManager");
                    // IMFDXGIDeviceManager: 7 ResetDevice
                    Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, uint, int>)Native.VTable(_devMgr, 7))(_devMgr, dev.Device, token), "ResetDevice");
                    Mf.SetUnknown(attrs, Mf.D3DManager, _devMgr);
                }
                Native.Check(Mf.MFCreateSinkWriterFromURL(System.IO.Path.GetFullPath(path), IntPtr.Zero, attrs, out _writer), "MFCreateSinkWriterFromURL");

                // 视频输出：H.264 High；码率按像素数估算
                double bps = (double)w * h * fps * 0.07;
                uint bitrate = (uint)Math.Max(4000000, Math.Min(40000000, bps));
                Native.Check(Mf.MFCreateMediaType(out outType), "MFCreateMediaType");
                Mf.SetGuid(outType, Mf.MajorType, Mf.TypeVideo);
                Mf.SetGuid(outType, Mf.Subtype, Mf.FmtH264);
                Mf.SetU32(outType, Mf.AvgBitrate, bitrate);
                Mf.SetU32(outType, Mf.InterlaceMode, 2);
                Mf.SetU64(outType, Mf.FrameSize, Mf.Pack((uint)w, (uint)h));
                Mf.SetU64(outType, Mf.FrameRate, Mf.Pack((uint)fps, 1));
                Mf.SetU64(outType, Mf.PixelAspect, Mf.Pack(1, 1));
                Mf.SetU32(outType, Mf.Mpeg2Profile, 100);
                uint vi;
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, uint*, int>)Native.VTable(_writer, 3))(_writer, outType, &vi), "AddStream(视频)");
                _videoIdx = (int)vi;

                Native.Check(Mf.MFCreateMediaType(out inType), "MFCreateMediaType");
                Mf.SetGuid(inType, Mf.MajorType, Mf.TypeVideo);
                Mf.SetGuid(inType, Mf.Subtype, Mf.FmtRgb32);
                Mf.SetU32(inType, Mf.InterlaceMode, 2);
                Mf.SetU64(inType, Mf.FrameSize, Mf.Pack((uint)w, (uint)h));
                Mf.SetU64(inType, Mf.FrameRate, Mf.Pack((uint)fps, 1));
                Mf.SetU64(inType, Mf.PixelAspect, Mf.Pack(1, 1));
                Mf.SetU32(inType, Mf.DefaultStride, (uint)(w * 4)); // 正数 = 自上而下，否则 RGB 默认是自下而上
                Mf.SetU32(inType, Mf.AllSamplesIndependent, 1);
                IntPtr enc = IntPtr.Zero;
                try
                {
                    Mf.MFCreateAttributes(out enc, 2);
                    if (enc != IntPtr.Zero) Mf.SetU32(enc, Mf.CodecBFrames, 0); // 无 B 帧
                    Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, IntPtr, int>)Native.VTable(_writer, 4))(_writer, vi, inType, enc), "SetInputMediaType(视频)");
                }
                finally { Native.Release(enc); }

                _audioIdx = new int[audio.Length];
                for (int i = 0; i < audio.Length; i++) _audioIdx[i] = AddAudio(audio[i]);

                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, int>)Native.VTable(_writer, 5))(_writer), "BeginWriting");
            }
            catch (Exception)
            {
                Dispose();
                throw;
            }
            finally
            {
                Native.Release(attrs);
                Native.Release(outType);
                Native.Release(inType);
            }
        }

        private int AddAudio(AudioSpec a)
        {
            IntPtr o = IntPtr.Zero, i = IntPtr.Zero;
            try
            {
                Native.Check(Mf.MFCreateMediaType(out o), "MFCreateMediaType");
                Mf.SetGuid(o, Mf.MajorType, Mf.TypeAudio);
                Mf.SetGuid(o, Mf.Subtype, Mf.FmtAac);
                Mf.SetU32(o, Mf.AudioBits, 16);
                Mf.SetU32(o, Mf.AudioRate, (uint)a.Rate);
                Mf.SetU32(o, Mf.AudioChannels, (uint)a.Channels);
                Mf.SetU32(o, Mf.AudioBytesPerSec, a.Channels == 1 ? 16000u : 24000u); // AAC 编码器只接受 12000/16000/20000/24000
                Mf.SetU32(o, Mf.AacPayload, 0);
                Mf.SetU32(o, Mf.AacProfileLevel, 0x29);
                uint idx;
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, uint*, int>)Native.VTable(_writer, 3))(_writer, o, &idx), "AddStream(音频)");

                Native.Check(Mf.MFCreateMediaType(out i), "MFCreateMediaType");
                Mf.SetGuid(i, Mf.MajorType, Mf.TypeAudio);
                Mf.SetGuid(i, Mf.Subtype, Mf.FmtPcm);
                Mf.SetU32(i, Mf.AudioBits, 16);
                Mf.SetU32(i, Mf.AudioRate, (uint)a.Rate);
                Mf.SetU32(i, Mf.AudioChannels, (uint)a.Channels);
                Mf.SetU32(i, Mf.AudioBlockAlign, (uint)(a.Channels * 2));
                Mf.SetU32(i, Mf.AudioBytesPerSec, (uint)(a.Rate * a.Channels * 2));
                Mf.SetU32(i, Mf.AllSamplesIndependent, 1);
                Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, IntPtr, int>)Native.VTable(_writer, 4))(_writer, idx, i, IntPtr.Zero), "SetInputMediaType(音频)");
                return (int)idx;
            }
            finally
            {
                Native.Release(o);
                Native.Release(i);
            }
        }

        /// <summary>写一帧视频。buffer 由调用方创建并保留所有权（本方法不释放）。</summary>
        public void WriteVideo(IntPtr buffer, long time100ns, long duration100ns)
        {
            WriteSample(_videoIdx, buffer, time100ns, duration100ns, "WriteSample(视频)");
        }

        public void WriteAudio(int track, short[] pcm, int count, long time100ns, long duration100ns)
        {
            IntPtr b;
            fixed (short* p = pcm) b = Mf.CreateMemoryBuffer((byte*)p, count * 2);
            try { WriteSample(_audioIdx[track], b, time100ns, duration100ns, "WriteSample(音频)"); }
            finally { Native.Release(b); }
        }

        private void WriteSample(int idx, IntPtr buffer, long t, long d, string what)
        {
            IntPtr s = Mf.CreateSample(buffer, t, d);
            try { Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, int>)Native.VTable(_writer, 6))(_writer, (uint)idx, s), what); }
            finally { Native.Release(s); }
        }

        public void Finish()
        {
            if (_writer == IntPtr.Zero) return;
            Native.Check(((delegate* unmanaged[Stdcall]<IntPtr, int>)Native.VTable(_writer, 11))(_writer), "Finalize");
        }

        public void Dispose()
        {
            Native.Release(_writer);
            _writer = IntPtr.Zero;
            Native.Release(_devMgr);
            _devMgr = IntPtr.Zero;
        }
    }
}
