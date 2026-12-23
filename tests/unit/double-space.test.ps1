# [SPACE-X2] Bắt 2 lần Space sau chữ tiếng Việt: biên dịch đúng đoạn gesture thật của pin_worker
# (DoubleSpace/HandleManualKey/ManualKeyScope) rồi chạy trên cửa sổ thật của tiến trình test.
# Không gắn hook, không gửi phím, không clipboard, không UIA ra ngoài.
$ErrorActionPreference = 'Stop'
$src = Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
function Slice($from, $to) {
  $a = $src.IndexOf($from)
  if ($a -lt 0) { throw "missing $from" }
  $b = $src.IndexOf($to, $a)
  if ($b -lt 0) { throw "missing end of $from" }
  return $src.Substring($a, $b - $a)
}
$prelude = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Diagnostics;
public class SpaceTestWindow : System.Windows.Forms.Form { }
public static class Win32Raw {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetFocus();
}
public static class SpaceX2Test {
    public class LocalTypingTarget { public long top; public long focus; public string rid; public bool java; public bool ide; public long keyAt; }
    public class ManualGesture { public LocalTypingTarget scope; public int code; public int[][] bindings; public long sequence; }
    static IntPtr GetFocus() { return Win32Raw.GetFocus(); }
    static long GetForegroundWindow() { return Win32Raw.GetForegroundWindow().ToInt64(); }
    public static short GetAsyncKeyState(int vk) { return Win32Raw.GetAsyncKeyState(vk); }
    static long FocusOf(long top) { return GetFocus().ToInt64(); }
    public static IntPtr FocusHandle() { return GetFocus(); }
    public static long NowTicks() { return Stopwatch.GetTimestamp(); }
    public static long Freq() { return Stopwatch.Frequency; }
    static bool ModsDown() { return (GetAsyncKeyState(0x11) & 0x8000) != 0 || (GetAsyncKeyState(0x12) & 0x8000) != 0; }
    public static List<string> Events = new List<string>();
    public static void StartTabHook() { }
    public static bool Tap(int code, bool down, bool up) { return DoubleSpace(code, down, up); }
    public static bool HandleKey(int code, bool down, bool up) { return HandleManualKey(code, down, up); }
    public static void Configure(string key, string interval) { ManualKeyScope(key, interval); }
    public class ManualResetEvent { public bool WaitOne(int ms) { return true; } }
    static readonly ManualResetEvent tabReady = new ManualResetEvent();
    public static volatile bool localHooksReady = true;
    static void RefreshLocalScope() { }
    public static void EmitLine(string line) { Events.Add(line); }
    static void SendTabEvent(string name, long revision) { SendTabEvent(name, revision, null, null); }
    static void SendTabEvent(string name, long revision, string shortcut, string reason) {
        Events.Add("{\"event\":\"" + name + "\",\"revision\":" + revision + (shortcut == null ? "" : ",\"shortcut\":\"" + shortcut + "\",\"reason\":\"" + reason + "\"") + "}");
    }
'@
$body = (Slice 'static LocalTypingTarget manualKeyScope;' '// [STANDALONE-MIC]') + (Slice 'static Dictionary<string, object> ManualKeyScope(string key, string interval)' 'static long lastTypingPulse;')
$cp = New-Object System.CodeDom.Compiler.CompilerParameters
$cp.ReferencedAssemblies.Add("System.dll") | Out-Null
$cp.ReferencedAssemblies.Add("System.Windows.Forms.dll") | Out-Null
$cp.CompilerOptions = "/nowarn:0169,0414,0649"
Add-Type -TypeDefinition ($prelude + $body + "}") -CompilerParameters $cp

$pass = 0; $fail = 0
function Check($name, $ok) { if ($ok) { $script:pass++ } else { $script:fail++; Write-Output "FAIL $name" } }
function Field($name) { [SpaceX2Test].GetField($name, [Reflection.BindingFlags]'NonPublic,Public,Static') }
function SetF($name, $value) { Field $name | ForEach-Object { $_.SetValue($null, $value) } }
function GetF($name) { (Field $name).GetValue($null) }
function Reset-Events { [SpaceX2Test]::Events.Clear() }
function Keys($sequence) { (Field 'manualKeys').SetValue($null, [int[][]]$sequence) }
function Tap($down, $up = $true) { [SpaceX2Test]::Tap([int]32, [bool]$down, [bool]$up) }

$form = New-Object SpaceTestWindow
try {
  $form.Show()
  $form.Activate()
  Start-Sleep -Milliseconds 120
  $top = $form.Handle
  $tb = New-Object System.Windows.Forms.TextBox
  $form.Controls.Add($tb)
  $form.Activate()
  $tb.Select()
  [Win32Raw]::SetFocus($tb.Handle) | Out-Null
  $focus = $tb.Handle
  Check 'window has a real focus handle' ($focus -ne [IntPtr]::Zero)
  $target = New-Object SpaceX2Test+LocalTypingTarget
  $target.top = $top.ToInt64(); $target.focus = $focus.ToInt64(); $target.rid = 'r1'; $target.java = $false
  SetF 'manualKeyScope' $target

  # 1) Chua day binding "32+32": Space x2 khong bao gio kich hoat.
  Keys @()
  Reset-Events; $null = Tap $true; $null = Tap $false; $null = Tap $true
  Check 'no binding -> no trigger' ([SpaceX2Test]::Events.Count -eq 0 -and -not (Tap $true))

  # 2) Binding "32+32" (dung thu tu backend gui `typingShortcuts.join(';')`) -> Space x2 sau chu = kich hoat.
  [SpaceX2Test]::Configure('32+32', '650')
  $bindings = GetF 'manualKeys'
  Check 'worker keeps one double-space binding' ($bindings -ne $null -and $bindings.Length -eq 1 -and $bindings[0].Length -eq 1 -and $bindings[0][0] -eq -32)
  Check 'doubleSpaceMs pushed (650)' ((GetF 'doubleSpaceMs') -eq 650)
  SetF 'lastNonSpaceVk' 65      # vừa gõ 'A' (chữ)
  SetF 'spaceAfterWordVk' 65
  SetF 'spaceAfterWord' $true
  Reset-Events
  $r1 = Tap $true            # Space 1 xuống
  $r2 = Tap $false           # Space 1 lên
  $r3 = Tap $true            # Space 2 xuống -> kích hoạt
  Check 'first Space is not a trigger' (-not $r1 -and -not $r2)
  Check 'second Space after a Vietnamese word triggers' ($r3 -eq $true)
  Check 'trigger event names double-space + word key' ([SpaceX2Test]::Events.Count -eq 1 -and [SpaceX2Test]::Events[0] -match '"event":"typing-proofread"' -and [SpaceX2Test]::Events[0] -match '"shortcut":"double-space"' -and [SpaceX2Test]::Events[0] -match '"reason":"word-65"')
  # HandleManualKey nhan phim len cua gesture va gui sequence thuc (revision > 0).
  Reset-Events
  $up = [SpaceX2Test]::HandleKey(32, $false, $true)
  Check 'gesture Space-up releases with a real sequence' ($up -eq $true -and [SpaceX2Test]::Events.Count -eq 1 -and [SpaceX2Test]::Events[0] -match '"event":"typing-proofread"' -and [SpaceX2Test]::Events[0] -match '"shortcut":"copilot"' -and [SpaceX2Test]::Events[0] -match '"revision":[1-9]')

  # 3) Hai Space qua xa hon doubleSpaceMs (650) -> khong kich hoat.
  Reset-Events; $null = Tap $true; $null = Tap $false
  (Field 'spaceReleasedAt').SetValue($null, [long]([SpaceX2Test]::NowTicks() - [long]([SpaceX2Test]::Freq() * 0.9)))
  $late = Tap $true
  Check 'spaces beyond doubleSpaceMs do not trigger' ($late -eq $false -and [SpaceX2Test]::Events.Count -eq 0)

  # 4) Binding da doi (dang ghi phim trong Key Recorder) -> khong kich hoat.
  Reset-Events; $null = Tap $true; $null = Tap $false
  Keys @()
  $stale = Tap $true
  Check 'binding cleared (key recorder) -> no trigger' ($stale -eq $false -and [SpaceX2Test]::Events.Count -eq 0)

  # 5) Focus roi khoi o -> khong kich hoat, khong log nham.
  Keys @(, [int[]](-32))
  $other = New-Object SpaceX2Test+LocalTypingTarget
  $other.top = $top.ToInt64(); $other.focus = 0x1234; $other.rid = 'r1'
  SetF 'manualKeyScope' $other
  Reset-Events; $null = Tap $true; $null = Tap $false; $lost = Tap $true
  Check 'focus elsewhere -> no trigger' ($lost -eq $false -and [SpaceX2Test]::Events.Count -eq 0)
} finally { $form.Dispose() }

"double-space $pass PASS $fail FAIL"
if ($fail) { exit 1 }
