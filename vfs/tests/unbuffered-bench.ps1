# SPDX-License-Identifier: GPL-3.0-only
# Performance helper (Batch 10.5): a series of NON-CACHED reads (FILE_FLAG_NO_BUFFERING) on one
# handle, timed inside this process, so each read reaches the drive with an exact size and per-call
# PowerShell start-up doesn't distort the numbers. Prints one JSON line:
#   {"ok":true,"openMs":..,"reads":[{"offset":..,"bytes":..,"ms":..},...]}
# Offsets/lengths must be multiples of 4096. Mode "seq": Count reads of Length from Offset onward;
# mode "scatter": Count reads of Length spread evenly over [Offset, Offset+Span).
param([Parameter(Mandatory)][string]$Path, [long]$Offset = 0, [int]$Length = 65536, [int]$Count = 16,
      [ValidateSet('seq','scatter')][string]$Mode = 'seq', [long]$Span = 0)

Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class HdBench {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr sa, uint d, uint f, IntPtr t);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadFile(IntPtr h, IntPtr b, uint l, out uint r, ref Ov o);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern IntPtr VirtualAlloc(IntPtr a, UIntPtr s, uint t, uint p);
    [DllImport("kernel32.dll")] static extern bool VirtualFree(IntPtr a, UIntPtr s, uint t);
    [StructLayout(LayoutKind.Sequential)] public struct Ov { public UIntPtr I; public UIntPtr IH; public uint Off; public uint OffHi; public IntPtr E; }
    public static string Run(string path, long offset, int length, int count, string mode, long span) {
        var sw = Stopwatch.StartNew();
        IntPtr h = CreateFileW(path, 0x80000000, 1, IntPtr.Zero, 3, 0x20000000, IntPtr.Zero);
        if (h == new IntPtr(-1)) return "{\"ok\":false,\"error\":" + Marshal.GetLastWin32Error() + "}";
        double openMs = sw.Elapsed.TotalMilliseconds;
        IntPtr buf = VirtualAlloc(IntPtr.Zero, (UIntPtr)(ulong)length, 0x3000, 0x04);
        var sb = new StringBuilder("{\"ok\":true,\"openMs\":" + openMs.ToString("F1") + ",\"reads\":[");
        try {
            for (int i = 0; i < count; i++) {
                long at = mode == "seq" ? offset + (long)i * length : offset + (span / count) * i / 4096 * 4096;
                var o = new Ov { Off = (uint)(at & 0xffffffffL), OffHi = (uint)((ulong)at >> 32) };
                uint read; var t = Stopwatch.StartNew();
                bool ok = ReadFile(h, buf, (uint)length, out read, ref o);
                double ms = t.Elapsed.TotalMilliseconds;
                if (i > 0) sb.Append(',');
                sb.Append("{\"offset\":" + at + ",\"bytes\":" + (ok ? read : 0) + ",\"ms\":" + ms.ToString("F1") + (ok ? "" : ",\"error\":" + Marshal.GetLastWin32Error()) + "}");
            }
        } finally { VirtualFree(buf, UIntPtr.Zero, 0x8000); CloseHandle(h); }
        return sb.Append("]}").ToString();
    }
}
"@
[HdBench]::Run($Path, $Offset, $Length, $Count, $Mode, $Span)
