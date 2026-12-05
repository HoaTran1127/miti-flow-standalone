# [B1] Do do tre ping khi luong phim dang ban + kiem Obj()/Done() an toan da luong.
# (A) Chay pin_worker.ps1 THAT (bien dich C#, vong stdin that) voi MITI_PIN_TEST=1 + MITI_PIN_TEST_HOLD_MS:
#     luong phim rieng giu moi viec them N ms (inputBusy=1) roi chay that SendToTargetRaw (app khong ton tai ->
#     not-found/locked, chua cham focus/phim) va TypeAllRaw nhanh dan nhanh voi top=0 (-> gone, chua vao FastPaste).
#     Khong hook, khong phim, khong chuot, khong clipboard, khong doi cua so.
# (B) Bien dich cung nguon C# trong tien trinh test (giong nhanh du phong Add-Type cua worker), goi Obj() (rieng)
#     va Exec("ping"/lenh la) (cong khai) dong thoi tu nhieu luong; moi dong JSON phai dung tung ky tu.
$ErrorActionPreference = 'Stop'
$workerPath = (Resolve-Path (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1')).Path
$pass = 0; $fail = 0
function Check($name, $ok) { if ($ok) { $script:pass++; Write-Output "OK   $name" } else { $script:fail++; Write-Output "FAIL $name" } }
$HoldMs = 1500

# ---------------- (A) worker that ----------------
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'powershell.exe'
$psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $workerPath + '"'
$psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
$psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true
$psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
# ProcessStartInfo.EnvironmentVariables khong ghi duoc tren mot so build PowerShell 5.1
# ("Cannot index into a null array") -> dat o tien trinh cha, con ke thua.
$env:MITI_PIN_TEST = '1'
$env:MITI_PIN_TEST_HOLD_MS = "$HoldMs"
$proc = [System.Diagnostics.Process]::Start($psi)
$stdin = New-Object System.IO.StreamWriter($proc.StandardInput.BaseStream, (New-Object System.Text.UTF8Encoding($false)))
$stdin.AutoFlush = $true
$clock = [Diagnostics.Stopwatch]::StartNew()
$script:pend = $null
$script:seen = @{}   # id -> @{o; at}
function ReadOne($ms) {
  if ($null -eq $script:pend) { $script:pend = $proc.StandardOutput.ReadLineAsync() }
  if (-not $script:pend.Wait($ms)) { return $null }
  $line = $script:pend.Result; $script:pend = $null
  $at = $clock.Elapsed.TotalMilliseconds   # moc den truoc khi parse JSON phia test (khong tinh chi phi cua test)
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
function Send($json) { $stdin.WriteLine($json) }
function Ping($id) {
  $t0 = $clock.Elapsed.TotalMilliseconds
  Send ('{"id":"' + $id + '","cmd":"ping"}')
  $r = WaitId $id 5000
  $ms = if ($null -ne $r) { $r.at - $t0 } else { $clock.Elapsed.TotalMilliseconds - $t0 }
  return @{ r = $r; ms = $ms }
}
$lat = New-Object System.Collections.Generic.List[double]
$busySeen = 0; $pingOk = $true
try {
  $ready = ReadOne 60000
  Check 'A worker bien dich + ready' ($null -ne $ready -and $ready.ready -eq $true)
  if ($null -ne $ready) {
    # Lam nong ~2 s (JIT/GC luc moi khoi dong cua ca worker va test): worker that chay lau, ping cua backend khong roi vao giay dau.
    for ($i = 0; $i -lt 50; $i++) { $null = Ping "w$i"; Start-Sleep -Milliseconds 40 }
    $idle = Ping 'idle'
    Check "A ping luc ranh -> pong, inputBusy false ($([math]::Round($idle.ms,1)) ms)" ($null -ne $idle.r -and $idle.r.o.pong -eq $true -and $idle.r.o.inputBusy -eq $false)

    # Hai viec xep hang: sendtotarget (not-found) roi typeall dan nhanh (top=0 -> gone). Moi viec giu HoldMs.
    $t0 = $clock.ElapsedMilliseconds
    Send '{"id":"s1","cmd":"sendtotarget","key":"miti-no-such-app-b1","text":"","rid":"0|0"}'
    Send '{"id":"p1","cmd":"typeall","top":0,"focus":0,"rid":"","text":"abc","key":"paste"}'
    $early = WaitId 's1' 100
    Check 'A sendtotarget xep hang: khong tra loi ngay (vong stdin khong bi chan)' ($null -eq $early)
    $k = 0
    while (($clock.ElapsedMilliseconds - $t0) -lt ($HoldMs * 2 - 200)) {
      $p = Ping "b$k"; $k++
      if ($null -eq $p.r -or $p.r.o.pong -ne $true) { $pingOk = $false; break }
      $lat.Add($p.ms)
      if ($p.r.o.inputBusy -eq $true) { $busySeen++ }
      Start-Sleep -Milliseconds 40
    }
    $obs = $null
    Send '{"id":"o1","cmd":"typingkeyboardobserve"}'
    $obs = WaitId 'o1' 2000
    Send '{"id":"r1","cmd":"radialarm","key":"0"}'
    $arm = WaitId 'r1' 2000
    Check 'A moi ping trong luc ban deu co pong' ($pingOk -and $lat.Count -ge 10)
    $sorted = @($lat | Sort-Object)
    $p50 = if ($sorted.Count) { $sorted[[int][math]::Floor(($sorted.Count - 1) / 2)] } else { -1 }
    $max = if ($sorted.Count) { $sorted[-1] } else { -1 }
    Write-Output ("INFO ping trong luc luong phim ban: n=$($lat.Count) p50=$([math]::Round($p50,1)) ms max=$([math]::Round($max,1)) ms (inputBusy=true $busySeen/$($lat.Count))")
    Check "A ping < 50 ms trong luc FastPaste/SendToTargetRaw dang chay (max $([math]::Round($max,1)) ms)" ($sorted.Count -ge 10 -and $max -lt 50)
    Check 'A ping thay inputBusy=true trong luc ban' ($busySeen -ge 5)
    Check 'A typingkeyboardobserve tra loi ngay, co inputBusy' ($null -ne $obs -and $null -ne $obs.o.inputBusy -and ($obs.at - $t0) -lt ($HoldMs * 2))
    Check 'A radialarm 0 tra loi ngay' ($null -ne $arm -and $arm.o.ok -eq $true -and ($arm.at - $t0) -lt ($HoldMs * 2))

    $s1 = WaitId 's1' 10000
    $p1 = WaitId 'p1' 10000
    $s1why = if ($null -ne $s1) { "$($s1.o.reason)" } else { 'no-reply' }
    Check "A sendtotarget tra ve sau khi giu, dung id, not-found/locked (got $s1why)" ($null -ne $s1 -and $s1.o.ok -eq $false -and ($s1.o.reason -ceq 'not-found' -or $s1.o.reason -ceq 'locked') -and ($s1.at - $t0) -ge ($HoldMs - 50))
    $p1why = if ($null -ne $p1) { "$($p1.o.reason)" } else { 'no-reply' }
    Check "A typeall dan nhanh tra ve dung id, gone, khong go chu nao (got $p1why)" ($null -ne $p1 -and $p1.o.reason -ceq 'gone' -and $p1.o.typed -eq 0)
    Check 'A hai viec chay tuan tu tren mot luong (viec 2 xong sau viec 1 them >= HoldMs)' ($null -ne $s1 -and $null -ne $p1 -and ($p1.at - $s1.at) -ge ($HoldMs - 50))
    $after = Ping 'after'
    Check 'A sau khi xong: inputBusy false, hang doi rong' ($null -ne $after.r -and $after.r.o.inputBusy -eq $false -and $after.r.o.inputQueued -eq 0)
    # Viec dang xep hang khi bye: worker cho xong (InputDrain) roi moi thoat.
    Send '{"id":"s2","cmd":"sendtotarget","key":"miti-no-such-app-b1","text":"","rid":"0|0"}'
    Send '{"id":"bye","cmd":"bye"}'
    $s2 = WaitId 's2' 8000
    Check 'A bye khi con viec: viec van tra loi truoc khi thoat' ($null -ne $s2)
  }
  $exited = $proc.WaitForExit(8000)
  Check 'A worker thoat sau bye' $exited
} finally {
  if (-not $proc.HasExited) { try { $proc.Kill() } catch { } }  # chi tien trinh con cua test nay
  try { $stdin.Dispose() } catch { }
}

# ---------------- (B) Obj()/Done() da luong ----------------
$t = Get-Content $workerPath -Raw -Encoding UTF8
$a = $t.IndexOf("`$src = @'") + 9
$b = $t.IndexOf("`n'@", $a)
$src = $t.Substring($a, $b - $a)
Add-Type -TypeDefinition $src -ReferencedAssemblies 'System.Windows.Forms', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase', 'System.Core', 'System.Drawing'
$race = @"
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Text;
using System.Threading;
public static class ObjRace {
  static string Exp(int t, int i) {
    var b = new StringBuilder();
    b.Append("{\"t\":").Append(t).Append(",\"i\":").Append(i).Append(",\"s\":\"x").Append(t).Append('-').Append(i).Append("\\\"q\\\\\"");
    b.Append(",\"b\":").Append(i % 2 == 0 ? "true" : "false").Append(",\"n\":null");
    for (int k = 0; k < 8; k++) b.Append(",\"k").Append(k).Append("\":").Append(t * 100000 + i * 10 + k);
    b.Append(",\"id\":\"").Append(t).Append('-').Append(i).Append("\"}");
    return b.ToString();
  }
  static Dictionary<string, object> Dict(int t, int i) {
    var d = new Dictionary<string, object>();
    d["t"] = t; d["i"] = i; d["s"] = "x" + t + "-" + i + "\"q\\"; d["b"] = i % 2 == 0; d["n"] = null;
    for (int k = 0; k < 8; k++) d["k" + k] = t * 100000 + i * 10 + k;
    return d;
  }
  // Ban sao logic CU (danh sach kv dung chung) chi de doi chung: chung minh bai do bat duoc hong du lieu.
  static List<string> shared = new List<string>();
  static string OldObj(string id, Dictionary<string, object> d) {
    shared.Clear();
    foreach (var p in d) {
      object v = p.Value; string k = p.Key;
      if (v == null) shared.Add("\"" + k + "\":null");
      else if (v is bool) shared.Add("\"" + k + "\":" + ((bool)v ? "true" : "false"));
      else if (v is string) shared.Add("\"" + k + "\":\"" + ((string)v).Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"");
      else shared.Add("\"" + k + "\":" + Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture));
    }
    shared.Add("\"id\":\"" + id + "\"");
    return "{" + string.Join(",", shared) + "}";
  }
  // mode: "obj" = W.Obj that, "exec" = W.Exec ping/unknown that, "old" = doi chung logic cu. Tra "bad/total/exceptions".
  public static string Run(Type w, string mode, int threads, int iters) {
    Func<string, Dictionary<string, object>, string> obj = null;
    MethodInfo exec = null;
    if (mode == "obj") obj = (Func<string, Dictionary<string, object>, string>)Delegate.CreateDelegate(
      typeof(Func<string, Dictionary<string, object>, string>), w.GetMethod("Obj", BindingFlags.NonPublic | BindingFlags.Static));
    else if (mode == "old") obj = OldObj;
    else exec = w.GetMethod("Exec", BindingFlags.Public | BindingFlags.Static);
    int bad = 0, total = 0, errs = 0;
    var go = new ManualResetEvent(false);
    var list = new List<Thread>();
    for (int t = 0; t < threads; t++) {
      int tt = t;
      var th = new Thread(() => {
        go.WaitOne();
        for (int i = 0; i < iters; i++) {
          try {
            string id = tt + "-" + i, got, want;
            if (obj != null) { got = obj(id, Dict(tt, i)); want = Exp(tt, i); }
            else if (i % 2 == 0) {
              got = (string)exec.Invoke(null, new object[] { id, "ping", 0L, 0L, null, null, null });
              want = null;
              bool ok = got.StartsWith("{\"pong\":true,\"uiaTimeouts\":") && got.EndsWith(",\"id\":\"" + id + "\"}") &&
                got.Contains(",\"uiaSkips\":") && got.Contains(",\"inputBusy\":false,\"inputQueued\":0,");
              if (!ok) Interlocked.Increment(ref bad);
              Interlocked.Increment(ref total);
              continue;
            }
            else { got = (string)exec.Invoke(null, new object[] { id, "nope" + tt, 0L, 0L, null, null, null }); want = "{\"err\":\"unknown-cmd\",\"cmd\":\"nope" + tt + "\",\"id\":\"" + id + "\"}"; }
            if (got != want) Interlocked.Increment(ref bad);
          } catch { Interlocked.Increment(ref errs); Interlocked.Increment(ref bad); }
          Interlocked.Increment(ref total);
        }
      });
      th.IsBackground = true; th.Start(); list.Add(th);
    }
    go.Set();
    foreach (var th in list) th.Join();
    return bad + "/" + total + "/" + errs;
  }
}
"@
Add-Type -TypeDefinition $race
$W = [MitPin.W]
foreach ($m in 'obj', 'exec') {
  $res = [ObjRace]::Run($W, $m, 8, 4000).Split('/')
  Write-Output "INFO $m 8 luong x 4000: hong $($res[0])/$($res[1]), ngoai le $($res[2])"
  Check "B $m dong thoi 8 luong: moi dong JSON dung tung ky tu" ($res[0] -eq '0' -and $res[1] -eq '32000')
}
$old = [ObjRace]::Run($W, 'old', 8, 4000).Split('/')
Write-Output "INFO doi chung logic cu (kv dung chung) 8 luong x 4000: hong $($old[0])/$($old[1]), ngoai le $($old[2]) (chi de chung minh bai do bat duoc loi; khong tinh diem)"

# ---------------- (C) lenh go/dan tren luong stdin giu inputGate ----------------
$gated = $W.GetMethod('InputGated', [Reflection.BindingFlags]'NonPublic, Static')
$queued = $W.GetMethod('InputQueued', [Reflection.BindingFlags]'NonPublic, Static')
$mustGate = 'type', 'typeall', 'replacesel', 'reviewreplace', 'reviewreplaceauto', 'typingapply', 'typingapplyauto', 'inlineapply', 'typingjavakeys', 'typingtabpass', 'typingapplyfield'
$miss = @($mustGate | Where-Object { -not $gated.Invoke($null, [object[]]@([string]$_)) })
Check "C moi lenh SendInput/SendUnicode/Select tren luong stdin deu InputGated (thieu: $($miss -join ','))" ($miss.Count -eq 0)
Check 'C InputGated(typingapplyfield) = true' ($gated.Invoke($null, @('typingapplyfield')) -eq $true)
$light = 'ping', 'state', 'snap', 'typingread', 'typingkeyboardobserve', 'radialarm', 'clipwatch', 'typingarmfield', 'typingcheckfield'
$heavy = @($light | Where-Object { $gated.Invoke($null, [object[]]@([string]$_)) })
Check "C lenh nhe khong lay inputGate (lay: $($heavy -join ','))" ($heavy.Count -eq 0)
Check 'C sendtotarget va typeall paste xep hang luong phim' ($queued.Invoke($null, @('sendtotarget', $null)) -and $queued.Invoke($null, @('typeall', 'paste')) -and -not $queued.Invoke($null, @('typeall', $null)))

Write-Output "$pass/$($pass+$fail)"
if ($fail) { exit 1 }
