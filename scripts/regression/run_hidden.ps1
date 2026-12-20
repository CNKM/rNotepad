param(
  [Parameter(Mandatory=$true)][string]$DesktopName,
  [Parameter(Mandatory=$true)][string]$ExePath,
  [string]$ArgLine = "",
  [string]$WorkDir = ""
)
if (-not $ArgLine -and $env:HIDDEN_ARG_LINE) { $ArgLine = $env:HIDDEN_ARG_LINE }
$src = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class HiddenDesk {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb; public IntPtr lpReserved; public IntPtr lpDesktop; public IntPtr lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern IntPtr CreateDesktopW(string name, IntPtr dev, IntPtr dm, int flags, uint access, IntPtr sa);
  [DllImport("user32.dll", SetLastError=true)]
  public static extern bool CloseDesktop(IntPtr h);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool CloseHandle(IntPtr h);
  public static string Launch(string desktop, string exe, string args, string cwd, int holdMs) {
    IntPtr hd = CreateDesktopW(desktop, IntPtr.Zero, IntPtr.Zero, 0, 0x01FF, IntPtr.Zero);
    if (hd == IntPtr.Zero) return "ERR CreateDesktop " + Marshal.GetLastWin32Error();
    STARTUPINFO si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    si.lpDesktop = Marshal.StringToHGlobalUni(desktop);
    StringBuilder cmd = new StringBuilder("\"" + exe + "\" " + args);
    PROCESS_INFORMATION pi;
    bool ok = CreateProcessW(null, cmd, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, cwd, ref si, out pi);
    Marshal.FreeHGlobal(si.lpDesktop);
    if (!ok) { int e = Marshal.GetLastWin32Error(); CloseDesktop(hd); return "ERR CreateProcess " + e; }
    CloseHandle(pi.hThread);
    int pid = pi.dwProcessId;
    CloseHandle(pi.hProcess);
    if (holdMs > 0) System.Threading.Thread.Sleep(holdMs);
    CloseDesktop(hd);
    return "OK " + pid;
  }
}
"@
Add-Type -TypeDefinition $src
[HiddenDesk]::Launch($DesktopName, $ExePath, $ArgLine, $WorkDir, 3000)
