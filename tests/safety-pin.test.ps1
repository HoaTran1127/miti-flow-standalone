# Safety & C# verification gate for standalone src/workers/pin_worker.ps1
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$workerPath = Join-Path $root 'src\workers\pin_worker.ps1'

if (-not (Test-Path $workerPath)) {
  Write-Output "SKIP: $workerPath does not exist yet"
  exit 2
}

$text = Get-Content $workerPath -Raw -Encoding UTF8
$pass = 0
$fail = 0
function Check($name, $ok) {
  if ($ok) { $script:pass++; Write-Output "OK   $name" }
  else { $script:fail++; Write-Output "FAIL $name" }
}

# 1. Clean-room check inside pin_worker.ps1 (avoid literal forbidden words in this test script)
$forbidden = [regex]::new(('wi' + 'spr|' + 'wi' + 'sprflow|' + 'ult' + 'imate|' + 'sen' + 'try'), [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
$m = $forbidden.Match($text)
Check 'clean-room: 0 legacy brand/telemetry strings in pin_worker.ps1' (-not $m.Success)

# 2. WH_KEYBOARD_LL safety audit: OnTabKey & RunLocalKey & RetroApply/RetroLeft
function ExtractMethod($source, $sig) {
  $idx = $source.IndexOf($sig)
  if ($idx -lt 0) { return $null }
  $brace = $source.IndexOf('{', $idx)
  if ($brace -lt 0) { return $null }
  $depth = 0
  for ($i = $brace; $i -lt $source.Length; $i++) {
    $ch = $source[$i]
    if ($ch -eq '{') { $depth++ }
    elseif ($ch -eq '}') {
      $depth--
      if ($depth -eq 0) { return $source.Substring($idx, $i - $idx + 1) }
    }
  }
  return $null
}

$onTabKey = ExtractMethod $text 'static IntPtr OnTabKey('
$runLocalKey = ExtractMethod $text 'static bool RunLocalKey('
$retroApply = ExtractMethod $text 'static int RetroApply('
$retroLeft = ExtractMethod $text 'static string RetroLeft('
$handleManual = ExtractMethod $text 'static bool HandleManualKey('
$doubleSpace = ExtractMethod $text 'static bool DoubleSpace('

Check 'safety: OnTabKey found' ($null -ne $onTabKey)
Check 'safety: RunLocalKey found' ($null -ne $runLocalKey)

$hookMethods = @($onTabKey, $runLocalKey, $retroApply, $retroLeft, $handleManual, $doubleSpace) | Where-Object { $_ -ne $null }
$hookCode = $hookMethods -join "`n"

Check 'safety: WH_KEYBOARD_LL never acquires or touches inputGate' ($hookCode -notmatch '\binputGate\b')
Check 'safety: WH_KEYBOARD_LL never calls raw AutomationElement.*' ($hookCode -notmatch 'AutomationElement\.')
Check 'safety: WH_KEYBOARD_LL never uses 1000ms UiaCmdMs' ($hookCode -notmatch '\bUiaCmdMs\b')
Check 'safety: RunLocalKey never calls Wait() or Thread.Sleep()' ($runLocalKey -notmatch 'Thread\.Sleep|\.Wait\(')

# Check micwatch handler if present in pin_worker.ps1
if ($text -match 'micwatch') {
  $micMethod = ExtractMethod $text 'MicWatch'
  $micScope = if ($micMethod) { $micMethod } else { '' }
  Check 'safety: micwatch never uses inputGate or AutomationElement' ($micScope -notmatch '\binputGate\b' -and $micScope -notmatch 'AutomationElement\.')
}

# 3. C# compilation gate
$a = $text.IndexOf("`$src = @'") + 9
$b = $text.IndexOf("`n'@", $a)
Check 'compile: C# source block delimited' ($a -ge 9 -and $b -gt $a)
if ($a -ge 9 -and $b -gt $a) {
  $cs = $text.Substring($a, $b - $a)
  $out = Join-Path $env:TEMP ('mitpin-standalone-check-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.dll')
  try {
    Add-Type -TypeDefinition $cs -ReferencedAssemblies 'System.Windows.Forms', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase', 'System.Core', 'System.Drawing' -OutputAssembly $out -OutputType Library
    Check 'compile: C# MitPin.W builds cleanly' $true
  } catch {
    Write-Output ('COMPILE ERROR: ' + $_.Exception.Message)
    Check 'compile: C# MitPin.W builds cleanly' $false
  } finally {
    Remove-Item $out -ErrorAction SilentlyContinue
  }
}

# 4. Worker live smoke + ping latency under inputGate hold (no hooks/keys/UIA/clipboard)
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'powershell.exe'
$psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $workerPath + '"'
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
# ProcessStartInfo.EnvironmentVariables khong ghi duoc tren mot so build PowerShell 5.1
# ("Cannot index into a null array"), nen dat bien moi truong o tien trinh cha va de con ke thua.
$env:MITI_PIN_TEST = '1'
$env:MITI_PIN_TEST_HOLD_MS = '800'
$proc = [System.Diagnostics.Process]::Start($psi)
$stdin = New-Object System.IO.StreamWriter($proc.StandardInput.BaseStream, (New-Object System.Text.UTF8Encoding($false)))
$stdin.AutoFlush = $true
$clock = [Diagnostics.Stopwatch]::StartNew()
$script:pend = $null
$script:seen = @{}

function ReadOne($ms) {
  if ($null -eq $script:pend) { $script:pend = $proc.StandardOutput.ReadLineAsync() }
  if (-not $script:pend.Wait($ms)) { return $null }
  $line = $script:pend.Result
  $script:pend = $null
  $at = $clock.Elapsed.TotalMilliseconds
  if ($null -eq $line) { return $null }
  try { $o = $line | ConvertFrom-Json } catch { return $null }
  if ($null -ne $o.id) { $script:seen["$($o.id)"] = @{ o = $o; at = $at } }
  return $o
}

function WaitId($id, $ms) {
  $until = $clock.ElapsedMilliseconds + $ms
  while (-not $script:seen.ContainsKey("$id")) {
    $left = $until - $clock.ElapsedMilliseconds
    if ($left -le 0) { return $null }
    if ($null -eq (ReadOne $left) -and $proc.HasExited) { return $null }
  }
  return $script:seen["$id"]
}

try {
  $ready = ReadOne 45000
  Check 'smoke: pin_worker ready=true' ($null -ne $ready -and $ready.ready -eq $true)
  if ($null -ne $ready) {
    for ($i = 0; $i -lt 20; $i++) {
      $stdin.WriteLine(('{"id":"w' + $i + '","cmd":"ping"}'))
      $null = WaitId "w$i" 3000
    }
    $stdin.WriteLine('{"id":"s1","cmd":"sendtotarget","key":"miti-no-such-app","text":"","rid":"0|0"}')
    $lat = New-Object System.Collections.Generic.List[double]
    $t0 = $clock.ElapsedMilliseconds
    $k = 0
    while (($clock.ElapsedMilliseconds - $t0) -lt 650) {
      $p0 = $clock.Elapsed.TotalMilliseconds
      $stdin.WriteLine(('{"id":"p' + $k + '","cmd":"ping"}'))
      $r = WaitId "p$k" 3000
      $k++
      if ($null -ne $r -and $r.o.pong -eq $true) { $lat.Add(($r.at - $p0)) }
      Start-Sleep -Milliseconds 30
    }
    $max = if ($lat.Count) { ($lat | Sort-Object)[-1] } else { 9999 }
    Check ("latency: ping max < 50 ms during inputGate hold (n=$($lat.Count), max=$([math]::Round($max,1)) ms)") ($lat.Count -ge 5 -and $max -lt 50)
    $s1 = WaitId 's1' 5000
    Check 'smoke: sendtotarget non-existent returns ok=false not-found/locked' ($null -ne $s1 -and $s1.o.ok -eq $false)
  }
  $stdin.WriteLine('{"id":"bye","cmd":"bye"}')
  $exited = $proc.WaitForExit(8000)
  Check 'lifecycle: pin_worker exits cleanly after bye <= 8s' $exited
} finally {
  if (-not $proc.HasExited) { try { $proc.Kill() } catch {} }
  try { $stdin.Dispose() } catch {}
}

Write-Output "$pass/$($pass + $fail) passed"
if ($fail -gt 0) { exit 1 }
