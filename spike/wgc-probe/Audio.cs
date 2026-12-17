using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace WgcProbe
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumeratorCom { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator
    {
        void EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        void GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDevice
    {
        void Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioClient
    {
        void Initialize(int shareMode, int streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
        void GetBufferSize(out uint frames);
        void GetStreamLatency(out long latency);
        void GetCurrentPadding(out uint padding);
        void IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
        void GetMixFormat(out IntPtr format);
        void GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle(IntPtr handle);
        void GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioCaptureClient
    {
        void GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        void ReleaseBuffer(uint frames);
        void GetNextPacketSize(out uint frames);
    }

    /// <summary>WASAPI 录音（系统声音 loopback 或麦克风），写成 WAV。</summary>
    internal sealed class AudioRecorder
    {
        private readonly bool _loopback;
        private readonly string _path;
        private Thread _thread;
        private volatile bool _stop;
        private readonly ManualResetEventSlim _started = new ManualResetEventSlim(false);

        public bool Ok;
        public string Error = "";
        public string Format = "";
        public double Peak;
        public long Frames;
        public double FirstQpcSeconds;

        public AudioRecorder(bool loopback, string path)
        {
            _loopback = loopback;
            _path = path;
        }

        public void Start()
        {
            _thread = new Thread(Run) { IsBackground = true, Name = _loopback ? "loopback" : "mic" };
            _thread.SetApartmentState(ApartmentState.MTA);
            _thread.Start();
            _started.Wait(5000);
        }

        public void Stop()
        {
            _stop = true;
            if (_thread != null && !_thread.Join(5000)) Error += " 线程未能及时结束";
        }

        private static string Describe(Exception ex)
        {
            var com = ex as COMException;
            if (com != null)
            {
                uint hr = unchecked((uint)com.HResult);
                string why = hr == 0x80070490 ? "没有找到录音设备" :
                             hr == 0x80070005 ? "被系统隐私设置或权限拦截（访问被拒绝）" :
                             hr == 0x8889000A ? "设备被其他程序独占" : "";
                return "HRESULT 0x" + hr.ToString("X8") + " " + why;
            }
            return ex.GetType().Name + ": " + ex.Message;
        }

        private void Run()
        {
            IntPtr fmt = IntPtr.Zero;
            FileStream fs = null;
            IAudioClient client = null;
            long dataBytes = 0;
            try
            {
                var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                IMMDevice dev;
                enumerator.GetDefaultAudioEndpoint(_loopback ? 0 : 1, 0, out dev);
                Guid iidClient = typeof(IAudioClient).GUID;
                object o;
                dev.Activate(ref iidClient, 23, IntPtr.Zero, out o);
                client = (IAudioClient)o;
                client.GetMixFormat(out fmt);

                ushort tag = (ushort)Marshal.ReadInt16(fmt, 0);
                ushort ch = (ushort)Marshal.ReadInt16(fmt, 2);
                uint rate = (uint)Marshal.ReadInt32(fmt, 4);
                ushort align = (ushort)Marshal.ReadInt16(fmt, 12);
                ushort bits = (ushort)Marshal.ReadInt16(fmt, 14);
                bool isFloat = tag == 3;
                if (tag == 0xFFFE) isFloat = Marshal.ReadInt32(fmt, 24) == 3; // 扩展格式的子类型 Data1
                Format = rate + "Hz/" + ch + "ch/" + bits + "bit" + (isFloat ? "/float" : "/int");

                client.Initialize(0, _loopback ? 0x00020000 : 0, 10000000, 0, fmt, IntPtr.Zero);
                Guid iidCap = typeof(IAudioCaptureClient).GUID;
                object so;
                client.GetService(ref iidCap, out so);
                var cap = (IAudioCaptureClient)so;

                fs = new FileStream(_path, FileMode.Create, FileAccess.Write);
                WriteHeader(fs, isFloat ? (ushort)3 : (ushort)1, ch, rate, align, bits, 0);
                client.Start();
                Ok = true;
                _started.Set();

                var buf = new byte[0];
                while (!_stop)
                {
                    uint pkt;
                    cap.GetNextPacketSize(out pkt);
                    while (pkt > 0)
                    {
                        IntPtr data;
                        uint frames, flags;
                        ulong dp, qp;
                        cap.GetBuffer(out data, out frames, out flags, out dp, out qp);
                        int bytes = (int)(frames * align);
                        if (buf.Length < bytes) buf = new byte[bytes];
                        if ((flags & 2) != 0) Array.Clear(buf, 0, bytes);
                        else Marshal.Copy(data, buf, 0, bytes);
                        cap.ReleaseBuffer(frames);
                        if (Frames == 0) FirstQpcSeconds = Native.QpcSeconds();
                        fs.Write(buf, 0, bytes);
                        dataBytes += bytes;
                        Frames += frames;
                        UpdatePeak(buf, bytes, isFloat, bits);
                        cap.GetNextPacketSize(out pkt);
                    }
                    Thread.Sleep(10);
                }
                client.Stop();
                fs.Flush();
                fs.Seek(0, SeekOrigin.Begin);
                WriteHeader(fs, isFloat ? (ushort)3 : (ushort)1, ch, rate, align, bits, dataBytes);
            }
            catch (Exception ex)
            {
                Ok = false;
                Error = Describe(ex);
            }
            finally
            {
                try { fs?.Dispose(); } catch (Exception) { }
                if (fmt != IntPtr.Zero) Marshal.FreeCoTaskMem(fmt);
                _started.Set();
            }
        }

        private void UpdatePeak(byte[] buf, int bytes, bool isFloat, int bits)
        {
            double peak = Peak;
            if (isFloat && bits == 32)
            {
                for (int i = 0; i + 4 <= bytes; i += 4)
                {
                    double v = Math.Abs(BitConverter.ToSingle(buf, i));
                    if (v > peak) peak = v;
                }
            }
            else if (bits == 16)
            {
                for (int i = 0; i + 2 <= bytes; i += 2)
                {
                    double v = Math.Abs(BitConverter.ToInt16(buf, i) / 32768.0);
                    if (v > peak) peak = v;
                }
            }
            else if (bits == 32)
            {
                for (int i = 0; i + 4 <= bytes; i += 4)
                {
                    double v = Math.Abs(BitConverter.ToInt32(buf, i) / 2147483648.0);
                    if (v > peak) peak = v;
                }
            }
            Peak = peak;
        }

        private static void WriteHeader(Stream s, ushort tag, ushort ch, uint rate, ushort align, ushort bits, long dataBytes)
        {
            var w = new BinaryWriter(s);
            w.Write(new[] { (byte)'R', (byte)'I', (byte)'F', (byte)'F' });
            w.Write((uint)(36 + dataBytes));
            w.Write(new[] { (byte)'W', (byte)'A', (byte)'V', (byte)'E', (byte)'f', (byte)'m', (byte)'t', (byte)' ' });
            w.Write((uint)16);
            w.Write(tag);
            w.Write(ch);
            w.Write(rate);
            w.Write(rate * align);
            w.Write(align);
            w.Write(bits);
            w.Write(new[] { (byte)'d', (byte)'a', (byte)'t', (byte)'a' });
            w.Write((uint)dataBytes);
            w.Flush();
        }
    }

    /// <summary>录制期间播放一段正弦波，保证系统声音有内容可录。</summary>
    internal static class SineTone
    {
        public static System.Media.SoundPlayer Create(double seconds)
        {
            int rate = 44100;
            int n = (int)(rate * seconds);
            var ms = new MemoryStream();
            var w = new BinaryWriter(ms);
            w.Write(new[] { (byte)'R', (byte)'I', (byte)'F', (byte)'F' });
            w.Write((uint)(36 + n * 2));
            w.Write(new[] { (byte)'W', (byte)'A', (byte)'V', (byte)'E', (byte)'f', (byte)'m', (byte)'t', (byte)' ' });
            w.Write((uint)16); w.Write((ushort)1); w.Write((ushort)1); w.Write((uint)rate); w.Write((uint)(rate * 2));
            w.Write((ushort)2); w.Write((ushort)16);
            w.Write(new[] { (byte)'d', (byte)'a', (byte)'t', (byte)'a' });
            w.Write((uint)(n * 2));
            for (int i = 0; i < n; i++)
                w.Write((short)(Math.Sin(2 * Math.PI * 440.0 * i / rate) * 12000));
            w.Flush();
            ms.Position = 0;
            return new System.Media.SoundPlayer(ms);
        }
    }
}
