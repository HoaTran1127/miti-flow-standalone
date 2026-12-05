# Compile the actual ReplaceRaw against fake controls. No native input or GUI calls.
$ErrorActionPreference = 'Stop'
$text = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw
$a = $text.IndexOf('static Dictionary<string, object> ReplaceRaw(')
$b = $text.IndexOf('static string Obj(', $a)
if ($a -lt 0 -or $b -lt $a) { throw 'Missing ReplaceRaw' }
$head = @'
using System;
using System.Text;
using System.Collections.Generic;
public static class FakePinAck {
  const int GWL_STYLE=-16, ES_PASSWORD=32;
  const uint WM_GETTEXTLENGTH=14, WM_GETTEXT=13, EM_GETSEL=176, EM_REPLACESEL=194;
  public static string Current="";
  public static bool ReadOnly=false, Selection=false, Ignore=false, Partial=false;
  public static int Writes=0;
  static string ClassName(IntPtr h) { return "Edit"; }
  static bool EditCls(string c) { return true; }
  static int GetWindowLong(IntPtr h,int n) { return ReadOnly?0x800:0; }
  static IntPtr SendMessage(IntPtr h,uint msg,IntPtr w,IntPtr l) { return new IntPtr(Current.Length); }
  static IntPtr SendMessage(IntPtr h,uint msg,IntPtr w,StringBuilder b) { b.Append(Current); return new IntPtr(Current.Length); }
  static IntPtr SendMessage(IntPtr h,uint msg,out int start,out int end) { start=Selection?0:Current.Length; end=Current.Length; return IntPtr.Zero; }
  static IntPtr SendMessage(IntPtr h,uint msg,IntPtr w,string text) {
    Writes++;
    if(!ReadOnly && !Ignore) Current=Selection?text:Current+(Partial?text.Substring(0,1):text);
    return IntPtr.Zero;
  }
'@
$tail = @'
  public static Dictionary<string,object> Run(string before,string insert,bool readOnly,bool selection,bool ignore,bool partial) {
    Current=before; ReadOnly=readOnly; Selection=selection; Ignore=ignore; Partial=partial; Writes=0;
    return ReplaceRaw(1,insert);
  }
}
'@
Add-Type -TypeDefinition ($head + $text.Substring($a, $b-$a) + $tail)
function Check($name,$result,$ok,$expected) {
  if ($result['ok'] -ne $ok -or [FakePinAck]::Current -cne $expected) { throw ($name+': '+($result|ConvertTo-Json -Compress)) }
  Write-Output ('PASS '+$name)
}
Check 'readonly unchanged' ([FakePinAck]::Run('abcd','XYZ',$true,$false,$false,$false)) $false 'abcd'
if ([FakePinAck]::Writes -ne 0) { throw 'readonly attempted write' }
Check 'shorter valid selection' ([FakePinAck]::Run('long selected text','X',$false,$true,$false,$false)) $true 'X'
Check 'same length replacement' ([FakePinAck]::Run('abcd','WXYZ',$false,$true,$false,$false)) $true 'WXYZ'
Check 'ignored write rejected' ([FakePinAck]::Run('abcd','XYZ',$false,$false,$true,$false)) $false 'abcd'
Check 'partial write rejected' ([FakePinAck]::Run('abcd','XYZ',$false,$false,$false,$true)) $false 'abcdX'
Check 'Vietnamese append' ([FakePinAck]::Run('abc',' Tiếng Việt.',$false,$false,$false,$false)) $true 'abc Tiếng Việt.'
Check 'selection deletion' ([FakePinAck]::Run('abcd','',$false,$true,$false,$false)) $true ''
