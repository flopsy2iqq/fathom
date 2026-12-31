# Plays 32-bit stereo PCM from a file to the DAC in WASAPI exclusive mode, looping for the given time.
# The Windows default device and volume stay as they are.
param([string]$File, [int]$Rate = 48000, [double]$Seconds = 2, [string]$Match = 'TE-C', [switch]$List)
Add-Type -TypeDefinition @'
using System; using System.IO; using System.Runtime.InteropServices; using System.Threading;
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Enumerator {}
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IEnumerator_ {
  int EnumAudioEndpoints(int flow, int mask, out ICollection_ list); }
[Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ICollection_ {
  int GetCount(out int n); int Item(int i, out IDevice d); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDevice {
  int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  int OpenPropertyStore(int access, out IStore s); }
[Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IStore {
  int GetCount(out int n); int GetAt(int i, out Key k); int GetValue(ref Key k, out Variant v); }
[StructLayout(LayoutKind.Sequential, Pack = 4)] struct Key { public Guid id; public int pid; }
[StructLayout(LayoutKind.Explicit, Size = 24)] struct Variant { [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr p; }
[Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IClient {
  int Initialize(int mode, int flags, long dur, long period, IntPtr fmt, IntPtr session);
  int GetBufferSize(out int n); int GetStreamLatency(out long t); int GetCurrentPadding(out int n);
  int IsFormatSupported(int mode, IntPtr fmt, IntPtr closest); int GetMixFormat(out IntPtr f);
  int GetDevicePeriod(out long d, out long min); int Start(); int Stop(); int Reset(); int SetEventHandle(IntPtr h);
  int GetService(ref Guid id, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IRender {
  int GetBuffer(int n, out IntPtr p); int ReleaseBuffer(int n, int flags); }
public static class Player {
  static void Ok(int hr, string what) { if (hr < 0) throw new Exception(what + " failed: 0x" + hr.ToString("X8")); }
  static string Name(IDevice d) {
    IStore s; Ok(d.OpenPropertyStore(0, out s), "properties");
    var k = new Key { id = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 }; Variant v;
    Ok(s.GetValue(ref k, out v), "name"); return Marshal.PtrToStringUni(v.p); }
  public static void Run(string match, string file, int rate, double seconds) {
    ICollection_ list; Ok(((IEnumerator_)new Enumerator()).EnumAudioEndpoints(0, 1, out list), "enumerate");
    int n; list.GetCount(out n); IDevice found = null;
    for (int i = 0; i < n; i++) { IDevice d; list.Item(i, out d); var name = Name(d);
      if (file == "") Console.WriteLine(name); if (name.Contains(match)) found = d; }
    if (file == "") return;
    if (found == null) throw new Exception("no output device named " + match);
    var id = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"); object o;
    var data = File.ReadAllBytes(file); IntPtr fmt = Marshal.AllocHGlobal(40);
    var w = new BinaryWriter(new MemoryStream());
    w.Write((short)-2); w.Write((short)2); w.Write(rate); w.Write(rate * 8); w.Write((short)8); w.Write((short)32); w.Write((short)22);
    w.Write((short)32); w.Write(3); w.Write(new Guid("00000001-0000-0010-8000-00aa00389b71").ToByteArray());
    Marshal.Copy(((MemoryStream)w.BaseStream).ToArray(), 0, fmt, 40);
    long period = 200000; IClient c = null; int size = 0;
    for (int attempt = 0; ; attempt++) {
      Ok(found.Activate(ref id, 23, IntPtr.Zero, out o), "activate"); c = (IClient)o;
      int hr = c.Initialize(1, 0, period, period, fmt, IntPtr.Zero);
      if (hr == unchecked((int)0x88890019) && attempt == 0) { c.GetBufferSize(out size); period = (long)(1e7 * size / rate + .5); continue; }
      Ok(hr, "exclusive mode at " + rate + " Hz"); break; }
    Ok(c.GetBufferSize(out size), "buffer"); var rid = new Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"); Ok(c.GetService(ref rid, out o), "render");
    var r = (IRender)o; int at = 0; long left = (long)(seconds * rate); bool started = false; var part = new byte[size * 8];
    while (left > 0) {
      int busy = 0; if (started) c.GetCurrentPadding(out busy);
      int free = size - busy; if (free < size / 4) { Thread.Sleep(2); continue; }
      IntPtr p; Ok(r.GetBuffer(free, out p), "write");
      for (int i = 0; i < free * 8; i++) { part[i] = data[at++]; if (at == data.Length) at = 0; }
      Marshal.Copy(part, 0, p, free * 8); r.ReleaseBuffer(free, 0); left -= free;
      if (!started) { Ok(c.Start(), "start"); started = true; Console.WriteLine("playing"); } }
    Thread.Sleep((int)(1000.0 * size / rate)); c.Stop(); }
}
'@
[Console]::Out.Flush()
if ($List) { [Player]::Run($Match, '', 0, 0) } else { [Player]::Run($Match, $File, $Rate, $Seconds) }
