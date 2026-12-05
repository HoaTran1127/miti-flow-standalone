# Exercise the actual C# ImeChord state machine (modifier-only toggle like UniKey Ctrl+Shift).
# No hooks, windows, focus changes, keyboard or mouse.
$ErrorActionPreference='Stop'
$text=Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
$a=$text.IndexOf('public sealed class ImeChord'); $b=$text.IndexOf('public sealed class LocalTelex', $a)
if($a -lt 0 -or $b -lt 0){ Write-Output 'FAIL cannot find ImeChord in pin_worker.ps1'; exit 1 }
Add-Type -TypeDefinition ("using System;`n" + $text.Substring($a, $b-$a))
$LS=160;$RS=161;$LC=162;$RC=163;$LA=164;$T=0x54
$pass=0;$fail=0
function Check($name,$ok){ if($ok){$script:pass++;Write-Output "OK   $name"}else{$script:fail++;Write-Output "FAIL $name"} }
# steps: @(vk,'d'|'u'|'r', injected?) ; returns fire count
function Run($chord,$steps){
  $c=New-Object ImeChord; [void]$c.Configure($chord); $n=0
  foreach($s in $steps){ if($s[0] -eq 'click'){ $c.Cancel(); continue }
    $down=$s[1] -eq 'd' -or $s[1] -eq 'r'; $up=$s[1] -eq 'u'; $inj=$s.Count -gt 2 -and $s[2]
    if($c.Feed($s[0],$down,$up,[bool]$inj)){$n++} }
  return $n }
Check 'Ctrl down, Shift down, Shift up, Ctrl up fires once' ((Run '160+162' @(@($LC,'d'),@($LS,'d'),@($LS,'u'),@($LC,'u'))) -eq 1)
Check 'LCtrl + RShift fires (L/R same group)' ((Run '160+162' @(@($LC,'d'),@($RS,'d'),@($LC,'u'),@($RS,'u'))) -eq 1)
Check 'RCtrl + LShift fires' ((Run '160+162' @(@($RC,'d'),@($LS,'d'),@($RC,'u'),@($LS,'u'))) -eq 1)
Check 'Ctrl+Shift+T does not fire' ((Run '160+162' @(@($LC,'d'),@($LS,'d'),@($T,'d'),@($T,'u'),@($LS,'u'),@($LC,'u'))) -eq 0)
Check 'auto-repeat of held modifiers fires once' ((Run '160+162' @(@($LC,'d'),@($LS,'d'),@($LC,'r'),@($LS,'r'),@($LS,'r'),@($LS,'u'),@($LC,'u'))) -eq 1)
Check 'only Ctrl does not fire' ((Run '160+162' @(@($LC,'d'),@($LC,'u'))) -eq 0)
Check 'injected keys are ignored' ((Run '160+162' @(@($LC,'d',$true),@($LS,'d',$true),@($LS,'u',$true),@($LC,'u',$true))) -eq 0)
Check 'Ctrl+Alt+Shift does not fire a Ctrl+Shift chord' ((Run '160+162' @(@($LC,'d'),@($LA,'d'),@($LS,'d'),@($LS,'u'),@($LA,'u'),@($LC,'u'))) -eq 0)
Check 'mouse click while held cancels (Ctrl+Shift+click selection)' ((Run '160+162' @(@($LC,'d'),@($LS,'d'),@('click'),@($LS,'u'),@($LC,'u'))) -eq 0)
Check 'chord works again after a cancelled press' ((Run '160+162' @(@($LC,'d'),@($LS,'d'),@($T,'d'),@($T,'u'),@($LS,'u'),@($LC,'u'),@($LC,'d'),@($LS,'d'),@($LS,'u'),@($LC,'u'))) -eq 1)
Check 'Alt+Shift chord fires for Alt+Shift' ((Run '160+164' @(@($LA,'d'),@($LS,'d'),@($LS,'u'),@($LA,'u'))) -eq 1)
$c=New-Object ImeChord
Check 'Configure("162+65") rejected' (-not $c.Configure('162+65'))
Check 'Configure("162") rejected (one group)' (-not $c.Configure('162'))
Check 'Configure("162+163") rejected (same group twice)' (-not $c.Configure('162+163'))
Check 'Configure("160+162") accepted' ($c.Configure('160+162') -and $c.Enabled)
Check 'Configure("") turns the chord off' ($c.Configure('') -and -not $c.Enabled -and ((Run '' @(@($LC,'d'),@($LS,'d'),@($LS,'u'),@($LC,'u'))) -eq 0))
Write-Output "$pass/$($pass+$fail)"
if($fail){ exit 1 }
