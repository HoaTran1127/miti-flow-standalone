# Unit & smoke test for MicHotkeyWatcher and micwatch IPC in src/workers/pin_worker.ps1
$ErrorActionPreference = 'Stop'
$workerPath = (Resolve-Path (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1')).Path
$text = Get-Content $workerPath -Raw -Encoding UTF8

$a = $text.IndexOf('public sealed class MicHotkeyWatcher')
$b = $text.IndexOf('static readonly MicHotkeyWatcher micWatcher', $a)
if ($a -lt 0 -or $b -lt 0) { Write-Output 'FAIL cannot find MicHotkeyWatcher'; exit 1 }

Add-Type -TypeDefinition ("using System;`nusing System.Collections.Generic;`n" + $text.Substring($a, $b - $a))

$pass = 0; $fail = 0
function Check($name, $ok) {
  if ($ok) { $script:pass++; Write-Output "OK   $name" }
  else { $script:fail++; Write-Output "FAIL $name" }
}

# Hold mode: Ctrl + Win (17+91)
$w = New-Object MicHotkeyWatcher
Check 'configure hold Ctrl+Win' ($w.Configure('17+91', 'hold') -and $w.Enabled -and $w.Mode -eq 'hold')
$downSet = New-Object 'System.Collections.Generic.HashSet[int]'
$isDown = [Func[int, bool]]{ param($vk) $downSet.Contains($vk) }

$null = $downSet.Add(162) # LCtrl
Check 'ctrl alone does not trigger' ($null -eq $w.Feed(162, $true, $false, $false, $isDown))
$null = $downSet.Add(91)  # LWin
Check 'ctrl+win down emits mic-down' ($w.Feed(91, $true, $false, $false, $isDown) -eq 'mic-down')
Check 'key repeat while held emits null' ($null -eq $w.Feed(91, $true, $false, $false, $isDown))
$null = $downSet.Remove(91)
Check 'win up emits mic-up' ($w.Feed(91, $false, $true, $false, $isDown) -eq 'mic-up')
$null = $downSet.Remove(162)

# Extra modifier blocks trigger
$null = $downSet.Add(162); $null = $downSet.Add(160); $null = $downSet.Add(91)
Check 'extra Shift modifier blocks Ctrl+Win' ($null -eq $w.Feed(91, $true, $false, $false, $isDown))
$downSet.Clear()

# Injected keys ignored
$null = $downSet.Add(162); $null = $downSet.Add(91)
Check 'injected key ignored' ($null -eq $w.Feed(91, $true, $false, $true, $isDown))
$downSet.Clear()

# Toggle mode: Ctrl+Alt+Space (17+18+32)
Check 'configure toggle Ctrl+Alt+Space' ($w.Configure('17+18+32', 'toggle') -and $w.Mode -eq 'toggle')
$null = $downSet.Add(162); $null = $downSet.Add(164); $null = $downSet.Add(32)
Check 'toggle press 1 -> mic-down' ($w.Feed(32, $true, $false, $false, $isDown) -eq 'mic-down')
$null = $downSet.Remove(32)
Check 'toggle release 1 -> null' ($null -eq $w.Feed(32, $false, $true, $false, $isDown))
$null = $downSet.Add(32)
Check 'toggle press 2 -> mic-up' ($w.Feed(32, $true, $false, $false, $isDown) -eq 'mic-up')
$downSet.Clear()

# Disable & invalid combos
Check 'rejects >4 keys in combo' (-not $w.Configure('17+18+16+91+32', 'hold'))
Check 'disable via mode 0' ($w.Configure('17+91', '0') -and -not $w.Enabled -and $w.Mode -eq 'off')

# ---------- [FIX-MOUSE] Tổ hợp có phím bổ trợ + nút chuột ----------
# Bắt buộc: với cấu hình "17+5" (Ctrl + Mouse 4) bấm RIÊNG Mouse 4 KHÔNG được kích hoạt;
# chỉ khi đủ Ctrl (VK 17 hoặc 162/163) VÀ Mouse 4 (VK 5) mới bật micro.
Check 'mouse: configure hold Ctrl+Mouse4 (17+5)' ($w.Configure('17+5', 'hold') -and $w.Mode -eq 'hold')
$mouseVks = @($w.MouseWatchVks())
Check 'mouse: 17+5 -> worker polls VK 5 only' ($mouseVks.Count -eq 1 -and $mouseVks[0] -eq 5) ($mouseVks -join ',')
$null = $downSet.Add(5)
Check 'mouse: bare Mouse4 (VK5 only) does NOT trigger 17+5' ($null -eq $w.Feed(5, $true, $false, $false, $isDown))
$null = $downSet.Remove(5); $downSet.Clear()
$null = $downSet.Add(162); $null = $downSet.Add(5)
Check 'mouse: Ctrl(162)+Mouse4 triggers 17+5' ($w.Feed(5, $true, $false, $false, $isDown) -eq 'mic-down')
$null = $downSet.Remove(5)
Check 'mouse: Mouse4 release -> mic-up' ($w.Feed(5, $false, $true, $false, $isDown) -eq 'mic-up')
$downSet.Clear()
$null = $downSet.Add(17); $null = $downSet.Add(5)
Check 'mouse: generic Ctrl(17)+Mouse4 also triggers 17+5' ($w.Feed(5, $true, $false, $false, $isDown) -eq 'mic-down')
$null = $downSet.Remove(5)
$null = $w.Feed(5, $false, $true, $false, $isDown)
$downSet.Clear()

# Nút đơn (Mouse 4 / Mouse 5 / chuột giữa) phải kích hoạt NGAY, cả hold lẫn toggle.
foreach ($btn in @(
    @{ vk = 5; name = 'Mouse4' },
    @{ vk = 6; name = 'Mouse5' },
    @{ vk = 4; name = 'MouseMiddle' })) {
  $key = [string]$btn.vk
  Check ("mouse: configure hold single " + $btn.name + " (" + $key + ")") ($w.Configure($key, 'hold'))
  $vks = @($w.MouseWatchVks())
  Check ("mouse: " + $key + " -> worker polls VK " + $btn.vk) ($vks.Count -eq 1 -and $vks[0] -eq $btn.vk) ($vks -join ',')
  $null = $downSet.Add($btn.vk)
  Check ("mouse: single " + $btn.name + " down -> mic-down (hold)") ($w.Feed($btn.vk, $true, $false, $false, $isDown) -eq 'mic-down')
  $null = $downSet.Remove($btn.vk)
  Check ("mouse: single " + $btn.name + " up -> mic-up (hold)") ($w.Feed($btn.vk, $false, $true, $false, $isDown) -eq 'mic-up')
  $downSet.Clear()

  Check ("mouse: configure toggle single " + $btn.name + " (" + $key + ")") ($w.Configure($key, 'toggle'))
  $null = $downSet.Add($btn.vk)
  Check ("mouse: single " + $btn.name + " press 1 -> mic-down (toggle)") ($w.Feed($btn.vk, $true, $false, $false, $isDown) -eq 'mic-down')
  $null = $downSet.Remove($btn.vk)
  Check ("mouse: single " + $btn.name + " release -> null (toggle)") ($null -eq $w.Feed($btn.vk, $false, $true, $false, $isDown))
  $null = $downSet.Add($btn.vk)
  Check ("mouse: single " + $btn.name + " press 2 -> mic-up (toggle)") ($w.Feed($btn.vk, $true, $false, $false, $isDown) -eq 'mic-up')
  $downSet.Clear()
}

# Toggle "17+5": Mouse 4 trơn vẫn không kích hoạt; Ctrl+Mouse 4 bật, rồi Ctrl+Mouse 4 lần nữa tắt.
Check 'mouse: configure toggle Ctrl+Mouse4 (17+5)' ($w.Configure('17+5', 'toggle'))
$null = $downSet.Add(5)
Check 'mouse: toggle 17+5 bare Mouse4 -> null' ($null -eq $w.Feed(5, $true, $false, $false, $isDown))
$null = $downSet.Remove(5); $downSet.Clear()
$null = $downSet.Add(162); $null = $downSet.Add(5)
Check 'mouse: toggle 17+5 Ctrl+Mouse4 press 1 -> mic-down' ($w.Feed(5, $true, $false, $false, $isDown) -eq 'mic-down')
$null = $downSet.Remove(5)
$null = $w.Feed(5, $false, $true, $false, $isDown)
$null = $downSet.Add(5)
Check 'mouse: toggle 17+5 Ctrl+Mouse4 press 2 -> mic-up' ($w.Feed(5, $true, $false, $false, $isDown) -eq 'mic-up')
$downSet.Clear()

# Mã chuot chung "17+4"/"17+6" cung phai duoc poll.
Check 'mouse: Ctrl+Mouse5 (17+6) polls VK 6' ($w.Configure('17+6', 'hold') -and (@($w.MouseWatchVks()) -contains 6))
Check 'mouse: Ctrl+Middle (17+4) polls VK 4' ($w.Configure('17+4', 'hold') -and (@($w.MouseWatchVks()) -contains 4))

# Live worker micwatch IPC smoke
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'powershell.exe'
$psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $workerPath + '"'
$psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
$psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true
$psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
$proc = [System.Diagnostics.Process]::Start($psi)
$stdin = New-Object System.IO.StreamWriter($proc.StandardInput.BaseStream, (New-Object System.Text.UTF8Encoding($false)))
$stdin.AutoFlush = $true

function ReadJson($ms) {
  $t = $proc.StandardOutput.ReadLineAsync()
  if (-not $t.Wait($ms) -or $null -eq $t.Result) { return $null }
  try { return ($t.Result | ConvertFrom-Json) } catch { return $null }
}

try {
  $ready = ReadJson 30000
  Check 'ipc: worker ready' ($null -ne $ready -and $ready.ready -eq $true)
  if ($null -ne $ready) {
    $stdin.WriteLine('{"id":1,"cmd":"micwatch","key":"17+91","text":"hold"}')
    $r1 = ReadJson 5000
    Check 'ipc: micwatch hold enables' ($null -ne $r1 -and $r1.ok -eq $true -and $r1.on -eq $true -and $r1.mode -eq 'hold')
    # [FIX-MOUSE] To hop chuot di xuong worker that va worker bao ro VK dang poll.
    $stdin.WriteLine('{"id":3,"cmd":"micwatch","key":"17+5","text":"hold"}')
    $r4 = ReadJson 5000
    Check 'ipc: micwatch Ctrl+Mouse4 (17+5) enables and polls VK 5' ($null -ne $r4 -and $r4.ok -eq $true -and $r4.on -eq $true -and $r4.mode -eq 'hold' -and $r4.mouse -eq '5')
    $stdin.WriteLine('{"id":4,"cmd":"micwatch","key":"5","text":"toggle"}')
    $r5 = ReadJson 5000
    Check 'ipc: micwatch single Mouse4 (5) toggle enables and polls VK 5' ($null -ne $r5 -and $r5.ok -eq $true -and $r5.on -eq $true -and $r5.mode -eq 'toggle' -and $r5.mouse -eq '5')
    $stdin.WriteLine('{"id":2,"cmd":"micwatch","key":"","text":"0"}')
    $r2 = ReadJson 5000
    Check 'ipc: micwatch 0 disables' ($null -ne $r2 -and $r2.ok -eq $true -and $r2.on -eq $false -and $r2.mode -eq 'off' -and $r2.mouse -eq '')
  }
  $stdin.WriteLine('{"id":9,"cmd":"bye"}')
  Check 'ipc: bye exits cleanly' ($proc.WaitForExit(5000))
} finally {
  if (-not $proc.HasExited) { try { $proc.Kill() } catch {} }
  try { $stdin.Dispose() } catch {}
}

Write-Output "$pass/$($pass + $fail) passed"
if ($fail -gt 0) { exit 1 }
