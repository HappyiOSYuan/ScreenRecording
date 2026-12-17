using System;
using System.Threading;

namespace WgcRecorder
{
    internal static class Program
    {
        [MTAThread]
        private static int Main(string[] args)
        {
            try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
            if (args.Length == 0)
            {
                Out.Log("用法: wgc-recorder list|permissions|record|selftest（协议见 native/recorder/PROTOCOL.md）");
                return 2;
            }
            string cmd = args[0];
            try
            {
                switch (cmd)
                {
                    case "list": return Commands.List(args);
                    case "permissions": return Commands.Permissions(args);
                    case "record": return Commands.Record(args);
                    case "selftest": return SelfTest.Run(args);
                    default:
                        Out.ErrorEvent("unknown command: " + cmd);
                        return 2;
                }
            }
            catch (Exception ex)
            {
                Out.ErrorEvent(Err.Describe(ex));
                return 1;
            }
        }
    }
}
