using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace WgcRecorder
{
    internal static class Err
    {
        public static string Describe(Exception ex)
        {
            string loc = "";
            try
            {
                var st = new StackTrace(ex, true);
                var parts = new List<string>();
                foreach (var f in st.GetFrames())
                {
                    if (parts.Count >= 3) break;
                    var m = f.GetMethod();
                    string mn = m != null ? (m.DeclaringType != null ? m.DeclaringType.Name + "." : "") + m.Name : "?";
                    string file = f.GetFileName();
                    if (file != null) parts.Add(Path.GetFileName(file) + ":" + f.GetFileLineNumber() + " " + mn);
                    else parts.Add(mn + " IL" + f.GetILOffset());
                }
                if (parts.Count > 0) loc = " @ " + string.Join(" < ", parts);
            }
            catch (Exception) { }
            return ex.GetType().Name + ": " + ex.Message + loc;
        }
    }

    /// <summary>标准输出（一行一个 JSON）和标准错误（日志）。</summary>
    internal static class Out
    {
        private static readonly object Lock = new object();
        private static readonly StreamWriter Stdout = MakeWriter(Console.OpenStandardOutput());
        private static readonly StreamWriter Stderr = MakeWriter(Console.OpenStandardError());
        public static readonly JsonSerializerOptions Options = new JsonSerializerOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

        private static StreamWriter MakeWriter(Stream s)
        {
            return new StreamWriter(s, new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
        }

        public static string Json(object o) { return JsonSerializer.Serialize(o, Options); }

        public static void Event(Dictionary<string, object> o)
        {
            string line = Json(o);
            lock (Lock) { try { Stdout.WriteLine(line); } catch (Exception) { } }
        }

        public static void Event(string name, params object[] kv)
        {
            var d = new Dictionary<string, object> { { "event", name } };
            for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
            Event(d);
        }

        public static void Warning(string message) { Event("warning", "message", message); }
        public static void ErrorEvent(string message) { Event("error", "message", message); }

        public static void Log(string s)
        {
            lock (Lock) { try { Stderr.WriteLine(s); } catch (Exception) { } }
        }
    }

    internal static class Args
    {
        public static bool Has(string[] a, string name) { return Array.IndexOf(a, name) >= 0; }

        public static string Value(string[] a, string name)
        {
            for (int i = 0; i + 1 < a.Length; i++) if (a[i] == name) return a[i + 1];
            return null;
        }
    }
}
