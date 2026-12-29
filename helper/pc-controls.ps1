# The live PC data and controls the server needs beyond the helper's report: GPU, disk, network, ping, top apps, the app in
# front, volume, brightness and hotkeys. It runs until its input closes. One JSON line per second goes out; commands come in,
# one per line, already checked by server/pc.ts. The app in front is a program name only: window titles are never read.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -IgnoreWarnings -WarningAction SilentlyContinue -ReferencedAssemblies System, System.Core, System.Management, System.Windows.Forms -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.Globalization; using System.IO; using System.Linq;
using System.Management; using System.Net.NetworkInformation; using System.Runtime.InteropServices; using System.Text; using System.Threading;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int NotImpl1(); [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice dev); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { [PreserveSig] int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int a(); int b(); int c(); int d();
  [PreserveSig] int SetMasterVolumeLevelScalar(float v, ref Guid ctx); int e();
  [PreserveSig] int GetMasterVolumeLevelScalar(out float v); int f(); int g(); int h(); int i();
  [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid ctx);
  [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 { int a(); int b(); [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator e); }
[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator { [PreserveSig] int GetCount(out int n); [PreserveSig] int GetSession(int i, out IAudioSessionControl2 s); }
[Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 {
  [PreserveSig] int GetState(out int s); int b(); int c(); int d(); int e(); int f(); int g(); int h(); int i(); int j(); int k();
  [PreserveSig] int GetProcessId(out uint pid); [PreserveSig] int IsSystemSoundsSession();
}
[Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISimpleAudioVolume {
  [PreserveSig] int SetMasterVolume(float v, ref Guid ctx); [PreserveSig] int GetMasterVolume(out float v);
  [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid ctx); [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}

public static class Dock {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool LockWorkStation();
  [DllImport("user32.dll")] static extern IntPtr PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUT i);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] a, int size);
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUT { public uint size; public uint time; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBD { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSE { public int x, y; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSE m; [FieldOffset(0)] public KEYBD k; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

  static Guid none = Guid.Empty;
  static object Activate(int flow, Type t) {
    IMMDevice d; if (((IMMDeviceEnumerator)new MMDeviceEnumerator()).GetDefaultAudioEndpoint(flow, 1, out d) != 0 || d == null) return null;
    Guid id = t.GUID; object o; return d.Activate(ref id, 23, IntPtr.Zero, out o) == 0 ? o : null;
  }
  static IAudioEndpointVolume Vol(int flow) { try { return (IAudioEndpointVolume)Activate(flow, typeof(IAudioEndpointVolume)); } catch { return null; } }

  static string J(string s) {
    if (s == null) return "null"; var b = new StringBuilder("\"");
    foreach (char c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < 32) b.Append(' '); else b.Append(c); }
    return b.Append('"').ToString();
  }
  static string N(double? v) { return v.HasValue && !double.IsNaN(v.Value) && !double.IsInfinity(v.Value) ? Math.Round(v.Value, 2).ToString(CultureInfo.InvariantCulture) : "null"; }
  static string B(bool? v) { return v.HasValue ? (v.Value ? "true" : "false") : "null"; }

  static readonly Dictionary<string, string> nice = new Dictionary<string, string>();
  /** "chrome" -> "Google Chrome", from the program's own description. */
  static string Nice(Process p) {
    string n = p.ProcessName, v;
    if (nice.TryGetValue(n, out v)) return v;
    try { v = p.MainModule.FileVersionInfo.FileDescription; } catch { v = null; }
    if (string.IsNullOrWhiteSpace(v) || v.Length > 40) v = n;
    if (nice.Count > 500) nice.Clear();
    return nice[n] = v.Trim();
  }

  static List<KeyValuePair<string, ISimpleAudioVolume>> Sessions() {
    var res = new List<KeyValuePair<string, ISimpleAudioVolume>>();
    try {
      var m = (IAudioSessionManager2)Activate(0, typeof(IAudioSessionManager2)); if (m == null) return res;
      IAudioSessionEnumerator e; if (m.GetSessionEnumerator(out e) != 0) return res;
      int n; e.GetCount(out n);
      for (int i = 0; i < n; i++) {
        IAudioSessionControl2 s; if (e.GetSession(i, out s) != 0) continue;
        int st; s.GetState(out st); uint pid; s.GetProcessId(out pid);
        if (st == 2 || pid == 0 || s.IsSystemSoundsSession() == 0) continue; // gone, or Windows itself
        try { using (var p = Process.GetProcessById((int)pid)) if (p.ProcessName != "svchost") res.Add(new KeyValuePair<string, ISimpleAudioVolume>(Nice(p), (ISimpleAudioVolume)s)); } catch { }
      }
    } catch { }
    return res;
  }

  static double? gpu; static Dictionary<string, CounterSample> gpuPrev = new Dictionary<string, CounterSample>();
  static void Gpu() {
    try {
      var data = new PerformanceCounterCategory("GPU Engine").ReadCategory()["Utilization Percentage"];
      var now = new Dictionary<string, CounterSample>(); var sums = new Dictionary<string, double>();
      foreach (InstanceData d in data.Values) {
        now[d.InstanceName] = d.Sample; CounterSample was;
        if (!gpuPrev.TryGetValue(d.InstanceName, out was)) continue;
        int at = d.InstanceName.IndexOf("_luid_"); string engine = at < 0 ? d.InstanceName : d.InstanceName.Substring(at);
        double old; sums.TryGetValue(engine, out old); sums[engine] = old + CounterSample.Calculate(was, d.Sample);
      }
      // As Task Manager does it: the busiest engine, summed over programs.
      if (gpuPrev.Count > 0) gpu = sums.Count == 0 ? 0 : Math.Min(100, sums.Values.Max());
      gpuPrev = now;
    } catch { gpu = null; }
  }

  static Dictionary<int, TimeSpan> cpuPrev = new Dictionary<int, TimeSpan>(); static DateTime cpuAt; static string procs = "[]";
  static void Procs() {
    var now = new Dictionary<int, TimeSpan>(); var cpu = new Dictionary<string, double>(); var mem = new Dictionary<string, double>();
    DateTime t = DateTime.UtcNow; double span = (t - cpuAt).TotalMilliseconds * Environment.ProcessorCount;
    foreach (var p in Process.GetProcesses()) {
      using (p) {
        try {
          if (p.Id == 0) continue;
          string n = p.ProcessName; double m; mem.TryGetValue(n, out m); mem[n] = m + p.WorkingSet64 / 1048576.0;
          TimeSpan c = p.TotalProcessorTime, was; now[p.Id] = c;
          if (cpuPrev.TryGetValue(p.Id, out was) && span > 0) { double x; cpu.TryGetValue(n, out x); cpu[n] = x + (c - was).TotalMilliseconds / span * 100; }
        } catch { }
      }
    }
    cpuPrev = now; cpuAt = t;
    var skip = new HashSet<string> { "Memory Compression", "Registry", "Secure System", "vmmemWSL" };
    var top = mem.Keys.Where(k => !skip.Contains(k)).OrderByDescending(k => { double c; cpu.TryGetValue(k, out c); return c * 60 + mem[k] / 40; }).Take(12);
    procs = "[" + string.Join(",", top.Select(k => { double c; cpu.TryGetValue(k, out c); return "{\"name\":" + J(k) + ",\"cpu\":" + N(c) + ",\"mb\":" + N(Math.Round(mem[k])) + "}"; })) + "]";
  }

  static long rx = -1, tx; static DateTime netAt; static double? down, up;
  static void Net() {
    try {
      long r = 0, s = 0; DateTime t = DateTime.UtcNow;
      foreach (var n in NetworkInterface.GetAllNetworkInterfaces()) {
        // Only adapters with a gateway: virtual switches would count the same bytes twice.
        if (n.OperationalStatus != OperationalStatus.Up || n.NetworkInterfaceType == NetworkInterfaceType.Loopback || n.GetIPProperties().GatewayAddresses.Count == 0) continue;
        var i = n.GetIPStatistics(); r += i.BytesReceived; s += i.BytesSent;
      }
      double sec = (t - netAt).TotalSeconds;
      if (rx >= 0 && sec > 0 && r >= rx && s >= tx) { down = (r - rx) / sec; up = (s - tx) / sec; }
      rx = r; tx = s; netAt = t;
    } catch { down = up = null; }
  }

  static double? ping; static double? bright;
  static void Ping() { try { using (var p = new Ping()) { var r = p.Send("1.1.1.1", 1500); ping = r.Status == IPStatus.Success ? (double?)r.RoundtripTime : null; } } catch { ping = null; } }
  static void Bright() {
    try { using (var q = new ManagementObjectSearcher("root\\wmi", "SELECT CurrentBrightness FROM WmiMonitorBrightness")) foreach (ManagementObject o in q.Get()) { bright = Convert.ToDouble(o["CurrentBrightness"]); return; } } catch { }
    bright = null;
  }
  static void SetBright(int v) {
    try { using (var q = new ManagementObjectSearcher("root\\wmi", "SELECT * FROM WmiMonitorBrightnessMethods")) foreach (ManagementObject o in q.Get()) o.InvokeMethod("WmiSetBrightness", new object[] { 1u, (byte)v }); } catch { }
    Bright();
  }

  static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.k.vk = vk; i.u.k.scan = scan; i.u.k.flags = flags; return i; }
  static readonly HashSet<int> extended = new HashSet<int> { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, 0x5B, 0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB2, 0xB3 };
  static void Send(List<INPUT> l) { if (l.Count > 0) SendInput((uint)l.Count, l.ToArray(), Marshal.SizeOf(typeof(INPUT))); }
  static void Keys(string csv) {
    var vks = csv.Split(',').Select(int.Parse).ToList(); var l = new List<INPUT>();
    foreach (int v in vks) l.Add(Key((ushort)v, 0, extended.Contains(v) ? 1u : 0));
    vks.Reverse(); foreach (int v in vks) l.Add(Key((ushort)v, 0, (extended.Contains(v) ? 1u : 0) | 2));
    Send(l);
  }
  static void Text(string s) {
    var l = new List<INPUT>();
    foreach (char c in s) { if (c == '\r') continue; if (c == '\n') { l.Add(Key(0x0D, 0, 0)); l.Add(Key(0x0D, 0, 2)); } else { l.Add(Key(0, c, 4)); l.Add(Key(0, c, 6)); } }
    Send(l);
  }

  /** A command is `name` TAB `number` TAB `base64 text`. */
  static void Do(string line) {
    var a = line.Split('\t'); string text = a.Length > 2 ? Encoding.UTF8.GetString(Convert.FromBase64String(a[2])) : ""; int v = 0; if (a.Length > 1) int.TryParse(a[1], out v);
    IAudioEndpointVolume e;
    switch (a[0]) {
      case "volume": e = Vol(0); if (e != null) { e.SetMasterVolumeLevelScalar(v / 100f, ref none); if (v > 0) e.SetMute(false, ref none); } break;
      case "mute": e = Vol(0); if (e != null) e.SetMute(v == 1, ref none); break;
      case "mic": e = Vol(1); if (e != null) e.SetMute(v == 1, ref none); break;
      case "appVolume": foreach (var s in Sessions()) if (s.Key == text) s.Value.SetMasterVolume(v / 100f, ref none); break;
      case "appMute": foreach (var s in Sessions()) if (s.Key == text) s.Value.SetMute(v == 1, ref none); break;
      case "brightness": SetBright(v); break;
      case "keys": Keys(text); break;
      case "text": Text(text); break;
      case "lock": LockWorkStation(); break;
      case "displayOff": PostMessage(new IntPtr(0xffff), 0x0112, new IntPtr(0xF170), new IntPtr(2)); break;
      case "clip": var t = new Thread(() => { try { System.Windows.Forms.Clipboard.SetText(text); } catch { } }); t.SetApartmentState(ApartmentState.STA); t.Start(); t.Join(2000); break;
    }
  }

  static readonly AutoResetEvent wake = new AutoResetEvent(false); static readonly Queue<string> todo = new Queue<string>(); static volatile bool done;
  static void Slow() { int n = 0; while (!done) { try { if (n % 5 == 0) Ping(); if (n % 5 == 0) Bright(); Procs(); Gpu(); } catch { } n++; Thread.Sleep(3000); } }

  public static void Run() {
    var reader = new Thread(() => { string l; while ((l = Console.In.ReadLine()) != null) { lock (todo) todo.Enqueue(l); wake.Set(); } done = true; wake.Set(); });
    reader.IsBackground = true; reader.Start();
    var slow = new Thread(Slow); slow.IsBackground = true; slow.Start();
    PerformanceCounter dr = null, dw = null;
    try { dr = new PerformanceCounter("PhysicalDisk", "Disk Read Bytes/sec", "_Total"); dw = new PerformanceCounter("PhysicalDisk", "Disk Write Bytes/sec", "_Total"); } catch { }
    double? r = null, w = null; DateTime netNext = DateTime.MinValue;
    while (!done) {
      while (true) { string c = null; lock (todo) if (todo.Count > 0) c = todo.Dequeue(); if (c == null) break; try { Do(c); } catch { } }
      if (DateTime.UtcNow >= netNext) { netNext = DateTime.UtcNow.AddSeconds(2); Net(); try { r = dr.NextValue(); w = dw.NextValue(); } catch { r = w = null; } }
      float f; bool m; double? vol = null; bool? mute = null, mic = null;
      var e = Vol(0); if (e != null && e.GetMasterVolumeLevelScalar(out f) == 0) { vol = Math.Round(f * 100); if (e.GetMute(out m) == 0) mute = m; }
      e = Vol(1); if (e != null && e.GetMute(out m) == 0) mic = m;
      var seen = new HashSet<string>(); var apps = new List<string>();
      foreach (var s in Sessions()) { if (!seen.Add(s.Key) || apps.Count >= 8) continue; s.Value.GetMasterVolume(out f); s.Value.GetMute(out m); apps.Add("{\"name\":" + J(s.Key) + ",\"volume\":" + N(Math.Round(f * 100)) + ",\"muted\":" + B(m) + "}"); }
      string front = null; uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
      if (pid != 0) try { using (var p = Process.GetProcessById((int)pid)) front = Nice(p); } catch { }
      var li = new LASTINPUT(); li.size = 8; double idle = GetLastInputInfo(ref li) ? unchecked((uint)Environment.TickCount - li.time) / 1000.0 : 0;
      Console.Out.WriteLine("{\"volume\":" + N(vol) + ",\"muted\":" + B(mute) + ",\"mic\":" + B(mic) + ",\"apps\":[" + string.Join(",", apps) + "],\"front\":" + J(front) + ",\"idle\":" + N(Math.Round(idle))
        + ",\"gpu\":" + N(gpu) + ",\"readBps\":" + N(r) + ",\"writeBps\":" + N(w) + ",\"downBps\":" + N(down) + ",\"upBps\":" + N(up) + ",\"ping\":" + N(ping) + ",\"brightness\":" + N(bright)
        + ",\"uptime\":" + N(Math.Round(Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency)) + ",\"procs\":" + procs + "}");
      Console.Out.Flush();
      GC.Collect(0); wake.WaitOne(1000);
    }
  }
}
'@
[Dock]::Run()
