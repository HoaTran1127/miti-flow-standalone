# Actual pure C# engine + real worker diagnostics. No installed hooks, UI, keys or clipboard.
$ErrorActionPreference='Stop'
$text=Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
$a=$text.IndexOf('public sealed class LocalTelex');$b=$text.IndexOf('sealed class LocalTypingTarget',$a)
$ia=$text.IndexOf('// >>> IDE_CONTEXT_RULE');$ib=$text.IndexOf('// <<< IDE_CONTEXT_RULE',$ia)
Add-Type ("using System;using System.Collections.Generic;"+$text.Substring($a,$b-$a)+"public class IdeTest {"+$text.Substring($ia,$ib-$ia).Replace('static bool IdeContextRule','public static bool IdeContextRule')+"}")
$script:pass=0;$script:fail=0;$seed=61202;$rng=New-Object Random($seed)
function Check($name,$ok){if($ok){$script:pass++}else{$script:fail++;Write-Output "FAIL seed=$seed $name"}}
function ShowTick($engine,$ctx,$snap){
  $r=$engine.Tick($ctx,$snap)
  if($r.Event){$ev=$r.Event|ConvertFrom-Json;$engine.AcknowledgeShown($ev.k,$ctx.Now);$null=$engine.Tick($ctx,$snap)}
  return $r
}
function Ctx($word,$now=1000,$ide=$false){$c=New-Object DictCtx;$c.InScope=$true;$c.Word=$word;$c.Now=$now;$c.Ide=$ide;return $c}
$snap=[TypingDictSnap]::Parse("v`t7`t1`na`tđuoc`tđược`na`tsuaw`tsửa`ns`tpomt`tprompt`ns`tuua`tUIA`ns`tsuaw`tsửa`nw`tMicrosoft`n")
Check 'parse table counts' ($snap.Version -eq 7 -and $snap.On -and $snap.AutoTo.Length -eq 2 -and $snap.SuggestTo.Length -eq 3 -and $snap.Words.Length -eq 1)
Check 'bad header off' (-not [TypingDictSnap]::Parse("v`tbad`t1").On)
Check 'off discards tables' ([TypingDictSnap]::Parse("v`t1`t0`na`tbad`tgood").AutoTo.Length -eq 0)
Check 'malformed row ignored' ([TypingDictSnap]::Parse("v`t1`t1`ns`tbad!`tgood`nw`tbad word").Words.Length -eq 0)
Check 'prefix unique' ([TypingDictText]::FindPrefixTarget($snap,'Micr') -eq 0)
Check 'prefix short/exact no match' ([TypingDictText]::FindPrefixTarget($snap,'Mi') -eq -1 -and [TypingDictText]::FindPrefixTarget($snap,'Microsoft') -eq -1)
$fx=Get-Content (Join-Path $PSScriptRoot 'typing-dict-syllables.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach($x in $fx.syllables){Check "syllable $($x.w)" ([TypingDictText]::IsInvalidVietnameseSyllable($x.w) -eq $x.invalid)}
foreach($x in $fx.rescue){Check "rescue $($x.raw)" ([TypingDictText]::IsRawRescue($x.raw,$x.word,$x.hasTarget,$x.ide) -eq $x.expect)}
foreach($x in @(@('Code.exe','','','',$true),@('kiro.EXE','','','',$true),@('Antigravity.exe','','','',$true),@('idea64.exe','','','',$true),@('WindowsTerminal.exe','','','',$true),@('cmd.exe','','','',$true),@('chrome.exe','','','xterm-helper-textarea',$true),@('notepad.exe','','','Edit',$false),@('chrome.exe','','','ProseMirror',$false))){Check "IDE $($x[0]) $($x[3])" ([IdeTest]::IdeContextRule($x[0],$x[1],$x[2],$x[3]) -eq $x[4])}
for($n=0;$n -lt 110;$n++){
  # (1) boundary correction, MatchCase and (3) immediate undo; random case, boundary and time.
  $case=$rng.Next(3);$from=@('đuoc','Đuoc','ĐUOC')[$case];$to=@('được','Được','ĐƯỢC')[$case]
  $vk=@(32,190,188)[$rng.Next(3)];$boundary=[TypingDictText]::BoundaryChar($vk,$false)
  $e=New-Object TypingDictEngine;$c=Ctx $from;$r=$e.OnKey($vk,$c,$snap)
  Check "boundary $n" ($r.Kind -eq 'Replace' -and $r.After -ceq ($to+$boundary) -and $r.Event.Contains('"k":"b"'))
  $u=$e.OnKey(8,(Ctx '' (1001+$rng.Next(2998))),$snap)
  Check "undo $n" ($u.Kind -eq 'Replace' -and $u.After -ceq ($from+$boundary) -and $u.Event.Contains('undo'))
  Check "undo once $n" ($e.OnKey(8,(Ctx '' 2000),$snap).Kind -eq 'Pass')
  $e=New-Object TypingDictEngine;$null=$e.OnKey(32,(Ctx 'đuoc'),$snap)
  Check "undo expired $n" ($e.OnKey(8,(Ctx '' 4001),$snap).Kind -eq 'Pass')
  # (2) actual Telex brow -> brơ -> raw Right, no events, then literal continuation.
  $empty=[TypingDictSnap]::Parse("v`t2`t1`n");$e=New-Object TypingDictEngine;$t=New-Object LocalTelex;$events=@()
  foreach($ch in 'brow'.ToCharArray()){$null=$e.OnKey([int][char]::ToUpperInvariant($ch),(Ctx $t.Word),$empty);$e.OnLetterRaw($ch);$null=$t.Push($ch);$r=$e.AfterLetter($t.Word,(Ctx $t.Word),$empty);if($r.Event){$events+=$r.Event}}
  Check "actual Telex $n" ($t.Word -ceq 'brơ')
  $r=$e.OnKey(39,(Ctx $t.Word),$empty);Check "raw right $n" ($r.After -ceq 'brow' -and -not $r.Event -and $events.Count -eq 0 -and $e.rawRescues -eq 1 -and $e.RawBypass)
  $null=$e.OnKey(83,(Ctx ''),$empty);Check "raw continuation $n" $e.RawBypass
  $null=$e.OnKey(32,(Ctx ''),$empty);Check "raw boundary $n" (-not $e.RawBypass)
  # (4) ignored contexts including Enter and Shift+Enter, no event.
  foreach($flag in @('Busy','Password','off')){foreach($key in @(32,13)){$e=New-Object TypingDictEngine;$c=Ctx 'đuoc';$c.Shift=($n%2 -eq 0);$s=$snap;if($flag -eq 'off'){$s=[TypingDictSnap]::Empty}else{$c.$flag=$true};$r=$e.OnKey($key,$c,$s);Check "blocked $flag $key $n" ($r.Kind -eq 'Pass' -and -not $r.Event)}}
  # (5) raw rescue disabled in IDE; real suggestions still accepted in IDE.
  $e=New-Object TypingDictEngine;$t=New-Object LocalTelex
  foreach($ch in 'brow'.ToCharArray()){$null=$e.OnKey([int][char]::ToUpperInvariant($ch),(Ctx $t.Word 1000 $true),$empty);$e.OnLetterRaw($ch);$null=$t.Push($ch);$r=$e.AfterLetter($t.Word,(Ctx $t.Word 1000 $true),$empty)}
  Check "IDE raw pass $n" ($e.OnKey(39,(Ctx 'brơ' 1000 $true),$empty).Kind -eq 'Pass' -and $e.ideRawSkips -gt 0)
  $e=New-Object TypingDictEngine;$null=$e.AfterLetter('pomt',(Ctx 'pomt' 1000 $true),$snap);$r=(ShowTick $e (Ctx 'pomt' 1300 $true) $snap);Check "IDE suggest $n" ($r.Event.Contains('suggest'))
  $r=$e.OnKey(32,(Ctx 'pomt' 1301 $true),$snap);Check "IDE accept $n" ($r.After -ceq 'prompt ' -and $r.Event.Contains('accept'))
  # raw suaw is a valid-looking Telex output, but the explicit typing seed can be suggested.
  $e=New-Object TypingDictEngine;foreach($ch in 'suaw'.ToCharArray()){$e.OnLetterRaw($ch)}
  $null=$e.AfterLetter('sưa',(Ctx 'sưa'),$snap);$r=(ShowTick $e (Ctx 'sưa' 1300) $snap);Check "raw seed suaw $n" ($r.Event.Contains('suggest'))
  # (6) Enter correction replays Enter after replacement, no undo; Ctrl/Alt pass.
  foreach($shift in @($false,$true)){$e=New-Object TypingDictEngine;$c=Ctx 'đuoc';$c.Shift=$shift;$r=$e.OnKey(13,$c,$snap);Check "enter $shift $n" ($r.After -ceq 'được' -and $r.ReplayEnter -and $r.Event.Contains('"k":"enter"'));Check "enter no undo $n" ($e.OnKey(8,(Ctx ''),$snap).Kind -eq 'Pass')}
  $e=New-Object TypingDictEngine;$c=Ctx 'đuoc';$c.CtrlAlt=$true;$r=$e.OnKey(13,$c,$snap);Check "CtrlAlt Enter $n" ($r.Kind -eq 'Pass' -and -not $r.Event)
  # (7) Esc alone dismisses once, all other cancellation paths silent.
  foreach($action in @('esc','expire','nav','click','focus','reset')){
    $e=New-Object TypingDictEngine;$null=$e.AfterLetter('pomt',(Ctx 'pomt'),$snap);$null=(ShowTick $e (Ctx 'pomt' 1300) $snap)
    switch($action){'esc'{$r=$e.OnKey(27,(Ctx 'pomt' 1400),$snap)} 'expire'{$r=$e.OnKey(27,(Ctx 'pomt' 5301),$snap)} 'nav'{$r=$e.OnKey(37,(Ctx 'pomt'),$snap)} 'click'{$e.OnPointer();$r=$e.OnKey(27,(Ctx 'pomt'),$snap)} 'focus'{$e.OnFocus();$r=$e.OnKey(27,(Ctx 'pomt'),$snap)} 'reset'{$e.OnReset();$r=$e.OnKey(27,(Ctx 'pomt'),$snap)}}
    Check "cancel $action $n" ($r.Kind -eq 'Pass' -and (($action -eq 'esc' -and $r.Event -like '*dismiss*') -or ($action -ne 'esc' -and -not $r.Event)))
    Check "dismiss once $n" (-not $e.OnKey(27,(Ctx 'pomt' 1101),$snap).Event)
  }
}

# Debounce and visible-only acceptance, actual core clock (no sleep / keyboard input).
foreach($table in @('s','w')){
  $word=if($table -eq 's'){'pomt'}else{'Micr'}
  $dest=if($table -eq 's'){'prompt'}else{'Microsoft'}
  $e=New-Object TypingDictEngine
  Check "$table no immediate event" (-not $e.AfterLetter($word,(Ctx $word 1000),$snap).Event)
  Check "$table no event 179ms" (-not (ShowTick $e (Ctx $word 1179) $snap).Event)
  Check "$table early Space passes" ($e.OnKey(32,(Ctx $word 1179),$snap).Kind -eq 'Pass')
  $e=New-Object TypingDictEngine;$null=$e.AfterLetter($word,(Ctx $word 1000),$snap)
  $r=(ShowTick $e (Ctx $word 1180) $snap);Check "$table event at 180ms" ($r.Event -like '*suggest*')
  Check "$table event once" (-not (ShowTick $e (Ctx $word 1400) $snap).Event)
  $r=$e.OnKey(32,(Ctx $word 5179),$snap)
  Check "$table deadline from display" ($r.After -ceq ($dest+' '))
  $u=$e.OnKey(8,(Ctx '' 8178),$snap)
  Check "$table undo restores suffix and table" ($u.Before -ceq ($dest+' ') -and $u.After -ceq ($word+' ') -and $u.Event.Contains('"t":"'+$table+'"'))
  $e=New-Object TypingDictEngine;$null=$e.AfterLetter($word,(Ctx $word 1000),$snap);$null=(ShowTick $e (Ctx $word 1300) $snap)
  Check "$table expires after 4000ms" ($e.OnKey(32,(Ctx $word 5301),$snap).Kind -eq 'Pass')
  $e=New-Object TypingDictEngine;$null=$e.AfterLetter($word,(Ctx $word 1000),$snap);$null=(ShowTick $e (Ctx $word 1300) $snap)
  Check "$table Tab native" ($e.OnKey(9,(Ctx $word 1400),$snap).Kind -eq 'Pass')
  $e=New-Object TypingDictEngine;$null=$e.AfterLetter($word,(Ctx $word 1000),$snap)
  $null=$e.OnKey(84,(Ctx $word 1200),$snap);$null=$e.AfterLetter($word,(Ctx $word 1200),$snap)
  Check "$table reset debounce" (-not (ShowTick $e (Ctx $word 1379) $snap).Event)
  Check "$table reset fires 180ms later" ((ShowTick $e (Ctx $word 1380) $snap).Event -like '*suggest*')
  $e=New-Object TypingDictEngine;$null=$e.AfterLetter($word,(Ctx $word 1000),$snap);$e.OnFocus()
  Check "$table focus cancels timer" (-not (ShowTick $e (Ctx $word 1300) $snap).Event)
}
$prefix=[TypingDictSnap]::Parse("v`t11`t1`nw`tAntigravity`nw`tBanana`nw`tMicrosoft`n")
Check 'valid short Vietnamese prefix ban blocked' ([TypingDictText]::FindPrefixTarget($prefix,'ban') -eq -1)
foreach($w in @('anti','antig','Micr')){Check "clear prefix $w" ([TypingDictText]::FindPrefixTarget($prefix,$w) -ge 0)}
foreach($vk in @(9,32)){
  $e=New-Object TypingDictEngine;foreach($ch in 'brow'.ToCharArray()){$e.OnLetterRaw($ch)}
  $null=$e.AfterLetter('brơ',(Ctx 'brơ'),$empty)
  Check "raw does not accept $vk" ($e.OnKey($vk,(Ctx 'brơ' 1400),$empty).Kind -eq 'Pass')
}

# Rendering acknowledgement, delayed paint, stale acknowledgement and version-safe undo.
$e=New-Object TypingDictEngine;$null=$e.AfterLetter('pomt',(Ctx 'pomt' 1000),$snap)
$ev=$e.Tick((Ctx 'pomt' 1300),$snap).Event|ConvertFrom-Json
Check 'no accept until real UI ack' ($e.OnKey(32,(Ctx 'pomt' 1301),$snap).Kind -eq 'Pass')
$e=New-Object TypingDictEngine;$null=$e.AfterLetter('pomt',(Ctx 'pomt' 1000),$snap)
$ev=$e.Tick((Ctx 'pomt' 1300),$snap).Event|ConvertFrom-Json
$e.AcknowledgeShown($ev.k,2000)
$r=$e.OnKey(32,(Ctx 'pomt' 5999),$snap)
Check 'deadline starts at delayed paint' ($r.After -ceq 'prompt ')
$newSnap=[TypingDictSnap]::Parse("v`t8`t1`n")
Check 'undo survives accept-triggered table sync' ($e.OnKey(8,(Ctx '' 6000),$newSnap).After -ceq 'pomt ')
$e=New-Object TypingDictEngine;$null=$e.AfterLetter('pomt',(Ctx 'pomt' 1000),$snap)
$ev=$e.Tick((Ctx 'pomt' 1300),$snap).Event|ConvertFrom-Json
$null=$e.OnKey(65,(Ctx 'pomt' 1301),$snap);$null=$e.AfterLetter('pomta',(Ctx 'pomta' 1301),$snap)
$e.AcknowledgeShown($ev.k,1400)
Check 'stale paint cannot arm Space' ($e.OnKey(32,(Ctx 'pomta' 1401),$snap).Kind -eq 'Pass')
# Field simulator: apply real actions against a string, checking their captured suffix.
function ApplyAction($field,$a){
  if($a.Kind -ne 'Replace'){return $field}
  if(-not $field.EndsWith($a.Before,[StringComparison]::Ordinal)){throw 'replacement lost its anchor'}
  $out=$field.Substring(0,$field.Length-$a.Before.Length)+$a.After
  if($a.ReplayEnter){$out+="`n"};return $out
}
for($n=0;$n -lt 110;$n++){
  $e=New-Object TypingDictEngine;$t=New-Object LocalTelex;$field=''
  foreach($ch in 'brow'.ToCharArray()){$e.OnLetterRaw($ch);$field=$t.Push($ch);$null=$e.AfterLetter($field,(Ctx $field),$empty)}
  $field=ApplyAction $field ($e.OnKey(39,(Ctx $field),$empty));$null=$e.OnKey(83,(Ctx ''),$empty)
  if($e.RawBypass){$field+='s'};Check "field raw continues brows $n" ($field -ceq 'brows')
  $null=$e.OnKey(32,(Ctx ''),$empty);Check "field bypass ends $n" (-not $e.RawBypass)
  $e=New-Object TypingDictEngine;$field=ApplyAction 'đuoc' ($e.OnKey(13,(Ctx 'đuoc'),$snap));Check "field corrected before newline $n" ($field -ceq "được`n")
  $e=New-Object TypingDictEngine;$null=$e.AfterLetter('uua',(Ctx 'uua'),$snap);$null=(ShowTick $e (Ctx 'uua' 1300) $snap);$field=ApplyAction 'uua' ($e.OnKey(32,(Ctx 'uua' 1301),$snap));Check "field uua UIA $n" ($field -ceq 'UIA ')
  # A fresh table invalidates pending suggestions even before their deadline.
  $e=New-Object TypingDictEngine;$null=$e.AfterLetter('pomt',(Ctx 'pomt'),$snap);$r=$e.OnKey(39,(Ctx 'pomt'),$empty);Check "table version invalidates pending $n" ($r.Kind -eq 'Pass' -and -not $r.Event)
}
# Static constraints apply to actual hook glue and engine, never inputGate/UIA/waits.
$hook=$text.Substring($text.IndexOf('// >>> TYPING_DICT_HOOK'),$text.IndexOf('// <<< TYPING_DICT_HOOK')-$text.IndexOf('// >>> TYPING_DICT_HOOK'))
$engine=$text.Substring($text.IndexOf('public sealed class TypingDictEngine'),$text.IndexOf('// <<< TYPING_DICT_CORE')-$text.IndexOf('public sealed class TypingDictEngine'))
Check 'hook has no gate, UIA or wait' (($hook+$engine) -notmatch 'lock\s*\(|Monitor.Enter|UiaCall|AutomationElement|Thread.Sleep|\.Wait\(')
$run=$text.Substring($text.IndexOf('static bool RunLocalKey'),$text.IndexOf('sealed class TabTarget')-$text.IndexOf('static bool RunLocalKey'))
Check 'accept Space precedes DoubleSpace' ($text.IndexOf('if(dictSpaceRan&&RunLocalKey') -lt $text.IndexOf('|| DoubleSpace((int)key.vk'))
Check 'accepted Space resets gesture' ($run.Contains('ResetSpaceTap();spaceAfterWord=false;lastNonSpaceVk=0;'))
Check 'message loop timer owns debounce' ($text.Contains('dictTimer.Tick+=') -and $text.Contains('typingDict.Tick(ctx,'))
Check 'Ctrl Alt Win checked before OnKey' ($run.IndexOf('GetAsyncKeyState(0x11)') -lt $run.IndexOf('typingDict.OnKey'))
$gated=$text.Substring($text.IndexOf('static bool InputGated'),$text.IndexOf('static bool InputBusy')-$text.IndexOf('static bool InputGated'))
Check 'dictionary commands never gated' ($gated -notmatch 'typingdictset|typingdictstat|typingdictbatch|typingdictshown')
$diag=$hook.Substring($hook.IndexOf('static string TypingDictBatchRaw'))
Check 'batch diagnostic environment gate and no input' ($diag.Contains('MITI_ENABLE_ACC_LAB') -and $diag -notmatch 'SendInput\(')
$ctx=$hook.Substring($hook.IndexOf('static DictCtx DictContext'),$hook.IndexOf('static void SendDictEvent')-$hook.IndexOf('static DictCtx DictContext'))
Check 'context uses cached IDE flag' ($ctx.Contains('target.ide') -and $ctx -notmatch 'ExeOf|ClassName')
Check 'Enter replay no Shift' ($hook.Substring(0,$hook.IndexOf('static DictCtx')) -notmatch 'wVk\s*=\s*(0x10|0xA0|0xA1|16|160|161)\b')
$learnSnap=[TypingDictSnap]::Parse("v`t20`t1`nlearn`nw`tBananas`nw`tApple`n")
Check 'long unique prefix at three' ([TypingDictText]::FindPrefixTarget($learnSnap,'ban') -ge 0)
Check 'one more letter at four' ([TypingDictText]::FindPrefixTarget($learnSnap,'appl') -ge 0)
foreach($mode in @('good','private','ide','focus','busy','password','expired','unrelated','valid','deleteAll','undo')){
  $e=New-Object TypingDictEngine
  $ss=if($mode -eq 'private'){$snap}else{$learnSnap}
  $ctx=Ctx 'bạnn' 1000
  if($mode -eq 'valid'){$ctx.Word='bàn'}
  $ctx.Password=$mode -eq 'password';$ctx.Ide=$mode -eq 'ide';$ctx.Busy=$mode -eq 'busy'
  $null=$e.OnKey(8,$ctx,$ss)
  if($mode -eq 'focus'){$e.OnFocus()}
  if($mode -eq 'deleteAll'){$null=$e.OnKey(8,(Ctx 'b' 1100),$ss)}
  if($mode -eq 'undo'){$null=$e.OnKey(27,(Ctx 'bạn' 1100),$ss)}
  $end=Ctx 'bạn' 1300
  if($mode -eq 'expired'){$end.Now=6000}
  if($mode -eq 'unrelated'){$end.Word='chào'}
  $ev=$e.OnKey(32,$end,$ss).Event
  if($mode -eq 'good'){$o=$ev|ConvertFrom-Json; Check 'manual correction' ($o.event -eq 'typing-dict-edit' -and $o.from -eq 'bạnn' -and $o.to -eq 'bạn')}
  else{Check "manual edit ignored $mode" (-not $ev)}
}
# Worker real stdin protocol; diagnostics only, no typinglocalvi command or input operation.
function Smoke($lab){
  $psi=New-Object Diagnostics.ProcessStartInfo;$psi.FileName='powershell.exe';$psi.Arguments='-NoProfile -ExecutionPolicy Bypass -File "'+(Resolve-Path (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1')).Path+'"'
  $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardInput=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $psi.StandardOutputEncoding=New-Object Text.UTF8Encoding($false)
  # ProcessStartInfo.EnvironmentVariables khong ghi duoc tren mot so build PowerShell 5.1
  # ("Cannot index into a null array") -> dat/xoa o tien trinh cha, con ke thua.
  if($lab){$env:MITI_ENABLE_ACC_LAB='1'}else{Remove-Item Env:MITI_ENABLE_ACC_LAB -ErrorAction SilentlyContinue}
  $p=[Diagnostics.Process]::Start($psi);$writer=New-Object IO.StreamWriter($p.StandardInput.BaseStream,(New-Object Text.UTF8Encoding($false)));$writer.AutoFlush=$true
  function ReadLineBounded { $task=$p.StandardOutput.ReadLineAsync();if(-not $task.Wait(20000)){throw 'worker timeout'};return $task.Result|ConvertFrom-Json }
  try {
    $r=ReadLineBounded;Check "worker ready lab=$lab" $r.ready
    $writer.WriteLine((@{id='1';cmd='typingdictset';text="v`t9`t1`na`tđuoc`tđược`ns`tpomt`tprompt`nw`tMuse`n"}|ConvertTo-Json -Compress));$r=ReadLineBounded
    Check "worker set lab=$lab" ($r.ok -and $r.v -eq 9 -and $r.auto -eq 1 -and $r.suggest -eq 1 -and $r.words -eq 1)
    $writer.WriteLine('{"id":"2","cmd":"typingdictstat"}');$r=ReadLineBounded;Check "worker stat lab=$lab" ($r.ok -and $r.v -eq 9 -and $r.rawRescues -eq 0)
    $writer.WriteLine((@{id='3';cmd='typingdictbatch';key='1';text="đuoc`tđược"}|ConvertTo-Json -Compress));$r=ReadLineBounded
    if($lab){$last=@($r.items)[-2..-1];Check 'batch final Enter ordered and marked' ($r.ok -and $last[0].vk -eq 13 -and -not $last[0].up -and $last[1].vk -eq 13 -and $last[1].up -and $last[0].marker -and $last[1].marker);Check 'batch contains no shift' (@($r.items|Where-Object {$_.vk -in @(16,160,161)}).Count -eq 0)}else{Check 'batch disabled outside lab' (-not $r.ok -and $r.error -eq 'disabled')}
    $writer.WriteLine('{"id":"shown","cmd":"typingdictshown","key":"42"}');$r=ReadLineBounded;Check "paint acknowledgement lab=$lab" $r.ok
    # Warm parsing/JIT before latency measurement.
    for($i=0;$i -lt 5;$i++){$writer.WriteLine('{"id":"w","cmd":"ping"}');$null=ReadLineBounded}
    $watch=[Diagnostics.Stopwatch]::StartNew();$writer.WriteLine('{"id":"4","cmd":"ping"}');$r=ReadLineBounded;$watch.Stop();Check "ping lab=$lab $($watch.ElapsedMilliseconds)ms" ($r.pong -and $watch.ElapsedMilliseconds -lt 50)
  } finally {$writer.WriteLine('{"cmd":"bye"}');$writer.Dispose();Check "worker exited lab=$lab" ($p.WaitForExit(10000));if(-not $p.HasExited){$p.Kill()};$p.Dispose()}
}
Smoke $true;Smoke $false

# [MANUAL-PAIR] Cap thu cong "flơ -> Flow" (tu "+ Them cum tu" => a<TAB>flơ<TAB>Flow): go f-l-o-w
# thi Telex ra "flơ", bam Space phai doi thanh "Flow " ngay (local, khong mang), Backspace hoan tac.
$manualSnap=[TypingDictSnap]::Parse("v`t21`t1`na`tflơ`tFlow`n")
Check 'manual pair parsed into auto' ($manualSnap.Auto.Count -eq 1 -and $manualSnap.AutoTo[0] -ceq 'Flow')
$e=New-Object TypingDictEngine;$t=New-Object LocalTelex
foreach($ch in 'flow'.ToCharArray()){$null=$e.OnKey([int][char]::ToUpperInvariant($ch),(Ctx $t.Word),$manualSnap);$e.OnLetterRaw($ch);$null=$t.Push($ch);$null=$e.AfterLetter($t.Word,(Ctx $t.Word),$manualSnap)}
Check 'telex f-l-o-w -> flơ' ($t.Word -ceq 'flơ')
$r=$e.OnKey(32,(Ctx $t.Word),$manualSnap)
Check 'Space flơ -> Flow ' ($r.Kind -eq 'Replace' -and $r.After -ceq 'Flow ' -and $r.Event -like '*applied*')
$u=$e.OnKey(8,(Ctx '' 1200),$manualSnap)
Check 'Backspace Flow -> flơ ' ($u.Kind -eq 'Replace' -and $u.After -ceq 'flơ ')
$e=New-Object TypingDictEngine
$r=$e.OnKey(32,(Ctx 'flơ'),$manualSnap)
Check 'Space (no prior letter event) still applies pair' ($r.Kind -eq 'Replace' -and $r.After -ceq 'Flow ')
$noPair=[TypingDictSnap]::Parse("v`t22`t1`n")
$e=New-Object TypingDictEngine
Check 'same word without pair stays as typed' ($e.OnKey(32,(Ctx 'flơ'),$noPair).Kind -eq 'Pass')

Write-Output "typing-dict $pass PASS $fail FAIL seed=$seed"
if($fail){exit 1}
