using System;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32;

namespace WgcRecorder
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
        void OpenPropertyStore(int access, out IPropertyStore store);
    }

    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IPropertyStore
    {
        void GetCount(out uint count);
        void GetAt(uint index, IntPtr key);
        void GetValue(ref PropertyKey key, IntPtr value);
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct PropertyKey { public Guid fmtid; public uint pid; }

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

    internal static class AudioDevices
    {
        /// <summary>默认录音设备（麦克风）的名称；没有设备时返回 null。</summary>
        public static string DefaultMicName()
        {
            try
            {
                var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                IMMDevice dev;
                en.GetDefaultAudioEndpoint(1, 0, out dev);
                IPropertyStore store;
                dev.OpenPropertyStore(0, out store);
                var key = new PropertyKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
                IntPtr pv = Marshal.AllocCoTaskMem(24);
                try
                {
                    for (int i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
                    store.GetValue(ref key, pv);
                    ushort vt = (ushort)Marshal.ReadInt16(pv, 0);
                    string name = vt == 31 ? Marshal.PtrToStringUni(Marshal.ReadIntPtr(pv, 8)) : null;
                    Native.PropVariantClear(pv);
                    return string.IsNullOrEmpty(name) ? "麦克风" : name;
                }
                finally { Marshal.FreeCoTaskMem(pv); }
            }
            catch (Exception) { return null; }
        }

        /// <summary>系统隐私设置里麦克风是否被关掉（全局开关或「桌面应用」开关）。</summary>
        public static bool MicBlockedByPrivacy()
        {
            string[] subs = { "", "\\NonPackaged" };
            foreach (var root in new[] { Registry.CurrentUser, Registry.LocalMachine })
            {
                foreach (var s in subs)
                {
                    try
                    {
                        using (var k = root.OpenSubKey("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone" + s))
                        {
                            var v = k == null ? null : k.GetValue("Value") as string;
                            if (string.Equals(v, "Deny", StringComparison.OrdinalIgnoreCase)) return true;
                        }
                    }
                    catch (Exception) { }
                }
            }
            return false;
        }
    }

    /// <summary>WASAPI 录音（系统声音 loopback 或麦克风），输出 16 位 PCM：系统声音立体声，麦克风单声道，采样率 44100 或 48000。</summary>
    internal sealed class AudioCapture
    {
        public delegate void PcmHandler(double qpcSeconds, short[] pcm, int frames);

        private readonly bool _loopback;
        private Thread _thread;
        private volatile bool _stop;
        private IAudioClient _client;
        private IAudioCaptureClient _cap;
        private IntPtr _fmt = IntPtr.Zero;
        private ushort _srcCh, _srcBits, _align;
        private uint _srcRate;
        private bool _isFloat;

        public int OutRate;
        public int OutChannels;
        public string Format = "";
        public long SrcFrames;
        public PcmHandler OnPcm;
        public Action<double> OnLevel;   // dBFS，约每 100ms

        public AudioCapture(bool loopback)
        {
            _loopback = loopback;
            OutChannels = loopback ? 2 : 1;
        }

        public static string Describe(Exception ex)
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
            return Err.Describe(ex);
        }

        /// <summary>打开默认设备并初始化，失败会抛异常（调用方当作「没有这条音轨」）。</summary>
        public void Open()
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
            IMMDevice dev;
            enumerator.GetDefaultAudioEndpoint(_loopback ? 0 : 1, 0, out dev);
            Guid iidClient = typeof(IAudioClient).GUID;
            object o;
            dev.Activate(ref iidClient, 23, IntPtr.Zero, out o);
            _client = (IAudioClient)o;
            _client.GetMixFormat(out _fmt);
            ushort tag = (ushort)Marshal.ReadInt16(_fmt, 0);
            _srcCh = (ushort)Marshal.ReadInt16(_fmt, 2);
            _srcRate = (uint)Marshal.ReadInt32(_fmt, 4);
            _align = (ushort)Marshal.ReadInt16(_fmt, 12);
            _srcBits = (ushort)Marshal.ReadInt16(_fmt, 14);
            _isFloat = tag == 3;
            if (tag == 0xFFFE) _isFloat = Marshal.ReadInt32(_fmt, 24) == 3; // 扩展格式的子类型 Data1
            OutRate = _srcRate == 44100 ? 44100 : 48000;
            Format = _srcRate + "Hz/" + _srcCh + "ch/" + _srcBits + "bit" + (_isFloat ? "/float" : "/int");
            if (_srcCh == 0 || _align == 0) throw new InvalidOperationException("设备格式无效 " + Format);
            if (!(_isFloat && _srcBits == 32) && _srcBits != 16 && _srcBits != 24 && _srcBits != 32)
                throw new InvalidOperationException("不支持的音频格式 " + Format);
            _client.Initialize(0, _loopback ? 0x00020000 : 0, 10000000, 0, _fmt, IntPtr.Zero);
            Guid iidCap = typeof(IAudioCaptureClient).GUID;
            object so;
            _client.GetService(ref iidCap, out so);
            _cap = (IAudioCaptureClient)so;
        }

        public void Start()
        {
            _client.Start();
            _thread = new Thread(Run) { IsBackground = true, Name = _loopback ? "loopback" : "mic" };
            _thread.SetApartmentState(ApartmentState.MTA);
            _thread.Start();
        }

        public void Stop()
        {
            _stop = true;
            if (_thread != null && !_thread.Join(3000)) Out.Log("音频线程未能及时结束");
            try { _client?.Stop(); } catch (Exception) { }
            if (_fmt != IntPtr.Zero) { Marshal.FreeCoTaskMem(_fmt); _fmt = IntPtr.Zero; }
        }

        private void Run()
        {
            double sumSq = 0;
            long nSq = 0;
            double lastLevel = Native.QpcSeconds();
            var raw = new byte[0];
            while (!_stop)
            {
                try
                {
                    uint pkt;
                    _cap.GetNextPacketSize(out pkt);
                    while (pkt > 0)
                    {
                        IntPtr data;
                        uint frames, flags;
                        ulong dp, qp;
                        _cap.GetBuffer(out data, out frames, out flags, out dp, out qp);
                        int bytes = (int)(frames * _align);
                        if (raw.Length < bytes) raw = new byte[bytes];
                        if ((flags & 2) != 0) Array.Clear(raw, 0, bytes);
                        else Marshal.Copy(data, raw, 0, bytes);
                        _cap.ReleaseBuffer(frames);
                        double t = qp > 0 ? qp / 1e7 : Native.QpcSeconds();
                        SrcFrames += frames;
                        var pcm = Convert(raw, (int)frames, ref sumSq, ref nSq, out int outFrames);
                        if (outFrames > 0 && OnPcm != null) OnPcm(t, pcm, outFrames);
                        _cap.GetNextPacketSize(out pkt);
                    }
                }
                catch (Exception ex)
                {
                    Out.Log("音频读取失败: " + Describe(ex));
                    return;
                }
                double now = Native.QpcSeconds();
                if (OnLevel != null && now - lastLevel >= 0.1)
                {
                    double rms = nSq > 0 ? Math.Sqrt(sumSq / nSq) : 0;
                    double db = rms > 1e-6 ? 20 * Math.Log10(rms) : -120;
                    OnLevel(Math.Max(-120, db));
                    sumSq = 0; nSq = 0; lastLevel = now;
                }
                Thread.Sleep(10);
            }
        }

        private float Sample(byte[] raw, int offset)
        {
            if (_isFloat) return BitConverter.ToSingle(raw, offset);
            if (_srcBits == 16) return BitConverter.ToInt16(raw, offset) / 32768f;
            if (_srcBits == 24) return ((raw[offset] << 8 | raw[offset + 1] << 16 | raw[offset + 2] << 24) >> 8) / 8388608f;
            return BitConverter.ToInt32(raw, offset) / 2147483648f;
        }

        // 混成目标声道数，必要时线性重采样到 48000，再转 16 位
        private short[] Convert(byte[] raw, int frames, ref double sumSq, ref long nSq, out int outFrames)
        {
            int bytesPer = _srcBits / 8;
            var mix = new float[frames * OutChannels];
            for (int i = 0; i < frames; i++)
            {
                int b = i * _align;
                if (OutChannels == 2)
                {
                    float l = Sample(raw, b);
                    float r = _srcCh > 1 ? Sample(raw, b + bytesPer) : l;
                    mix[i * 2] = l; mix[i * 2 + 1] = r;
                }
                else
                {
                    float s = 0;
                    for (int c = 0; c < _srcCh; c++) s += Sample(raw, b + c * bytesPer);
                    s /= _srcCh;
                    mix[i] = s;
                    sumSq += (double)s * s;
                    nSq++;
                }
            }
            float[] res = mix;
            int n = frames;
            if (_srcRate != OutRate)
            {
                n = (int)((long)frames * OutRate / _srcRate);
                res = new float[n * OutChannels];
                for (int i = 0; i < n; i++)
                {
                    double pos = (double)i * _srcRate / OutRate;
                    int i0 = (int)pos;
                    int i1 = Math.Min(frames - 1, i0 + 1);
                    float f = (float)(pos - i0);
                    for (int c = 0; c < OutChannels; c++)
                        res[i * OutChannels + c] = mix[i0 * OutChannels + c] * (1 - f) + mix[i1 * OutChannels + c] * f;
                }
            }
            var pcm = new short[n * OutChannels];
            for (int i = 0; i < pcm.Length; i++)
            {
                float v = res[i] * 32767f;
                pcm[i] = (short)Math.Max(-32768, Math.Min(32767, v));
            }
            outFrames = n;
            return pcm;
        }
    }
}
