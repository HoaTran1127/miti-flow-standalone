# [TELEX-SCOPE] Tái hiện "gõ Telex ra chữ thô" ở ô chat Electron/Chromium (Kiro, ChatGPT…) khi bật cùng lúc
# P2 (UIA có trần + RetroWord) và P5 (Radial Menu kiểm mật khẩu trên ThreadPool cho mỗi lần copy).
# Chạy mã C# thật cắt từ pin_worker.ps1. Không hook, không cửa sổ, không UIA thật, không phím, không clipboard.
$ErrorActionPreference='Stop'
$text=Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
$pass=0;$fail=0
function Check($name,$ok){ if($ok){$script:pass++;Write-Output "OK   $name"}else{$script:fail++;Write-Output "FAIL $name"} }

# (A) Câu mẫu người dùng báo, gõ từng phím qua LocalTelex.Push (bộ chuyển của MiTi).
$a=$text.IndexOf('public sealed class LocalTelex'); $b=$text.IndexOf('sealed class LocalTypingTarget', $a)
if($a -lt 0 -or $b -lt 0){ Check 'cannot find LocalTelex in pin_worker.ps1' $false }
else {
  Add-Type -TypeDefinition ("using System;`nusing System.Collections.Generic;`n" + $text.Substring($a, $b-$a))
  $words=[ordered]@{ owr='ở'; soos='số'; minhf='mình'; khoong='không'; ddanh='đanh'; tieeng='tiêng'; vieet='viêt'; dduoc='đuoc'; tieengs='tiếng'; vieetj='việt'; dduwowcj='được' }
  foreach($k in $words.Keys){
    $tx=New-Object LocalTelex; $out=''
    foreach($c in $k.ToCharArray()){ $out=$tx.Push($c) }
    Check "A Telex $k -> $($words[$k])" ($out -ceq $words[$k])
  }
}

# (B) Tag UIA theo PID: Radial (P5) kiểm mật khẩu khi copy, bộ gõ (P2) kiểm mật khẩu khi dựng ô Telex.
$a=$text.IndexOf('const int UiaCmdMs = 1000, UiaKeyMs = 35;'); $b=$text.IndexOf('// Het gio -> mang rong', $a)
$sa=$text.IndexOf('void Seen()'); $sb=$text.IndexOf('static void ClipEvent(', $sa)
if($a -lt 0 -or $b -lt 0 -or $sa -lt 0 -or $sb -lt 0){ Check 'cannot find UiaCallIn/ClipHost.Seen in pin_worker.ps1' $false }
else {
  $clipTag='password'
  if($text.Substring($sa,$sb-$sa).Contains('ClipPasswordTag')){
    $m=[regex]::Match($text,'const string ClipPasswordTag = "([^"]+)"')
    if($m.Success){ $clipTag=$m.Groups[1].Value }
  }
  Write-Output "     tag kiểm mật khẩu của Radial = '$clipTag'"
  $src=@"
using System; using System.Collections.Generic; using System.Threading.Tasks;
public static class TelexScopeUia {
  static IntPtr GetForegroundWindow(){return IntPtr.Zero;}
  static void GetWindowThreadProcessId(IntPtr h,out uint p){p=0;}
$($text.Substring($a,$b-$a))
  public static int Call(uint pid,int sleepMs,int ms,int value,string tag){
    return UiaCallIn(pid, () => { System.Threading.Thread.Sleep(sleepMs); return value; }, ms, -1, tag);
  }
}
"@
  Add-Type -TypeDefinition $src
  Check 'B Radial: kiểm mật khẩu khi copy treo -> hết giờ (-1)' ([TelexScopeUia]::Call(4242,1500,30,1,$clipTag) -eq -1)
  Check 'B bộ gõ dựng ô Telex cùng app ngay sau đó vẫn hỏi được UIA (0 = không phải mật khẩu)' ([TelexScopeUia]::Call(4242,0,1000,0,'password') -eq 0)
  Check 'B retro treo trên app' ([TelexScopeUia]::Call(4242,1500,30,1,'retro') -eq -1)
  Check 'B retro treo không chặn scope cùng app' ([TelexScopeUia]::Call(4242,0,1000,7,'scope') -eq 7)
  Check 'B app khác (PID khác) không bị ảnh hưởng' ([TelexScopeUia]::Call(4343,0,1000,0,'password') -eq 0)
  Check 'B cùng tag cùng app đang treo vẫn trả dự phòng (giữ hành vi P2)' ([TelexScopeUia]::Call(4242,0,1000,5,'retro') -eq -1)
}

# (C) Một lần UIA hết giờ/bị bỏ qua không được xoá ô Telex đã kiểm hợp lệ (cùng cửa sổ, cùng focus).
$a=$text.IndexOf('// >>> LOCAL_SCOPE_RULE'); $b=$text.IndexOf('// <<< LOCAL_SCOPE_RULE', [Math]::Max($a,0))
if($a -lt 0 -or $b -lt 0){ Check 'cannot find LOCAL_SCOPE_RULE in pin_worker.ps1' $false }
else {
  Add-Type -TypeDefinition ("using System;`npublic static class TelexScopeRule {`n" + $text.Substring($a,$b-$a) +
    "`n public static bool Keep(bool l,bool s,bool i,bool p,bool e){ return KeepScopeOnUiaMiss(l,s,i,p,e); }" +
    "`n public static bool Skip(bool l,bool s,string w,int c,int lc,int ms){ return SkipScopeRemeasure(l,s,w,c,lc,ms); }`n}")
  Check 'C VI + UIA hết giờ + ô cũ cùng cửa sổ/focus -> giữ ô' ([TelexScopeRule]::Keep($true,$true,$true,$false,$false))
  Check 'C không có ô cũ (vừa đổi focus) -> không giữ' (-not [TelexScopeRule]::Keep($true,$false,$true,$false,$false))
  Check 'C chắc chắn ô mật khẩu -> không giữ' (-not [TelexScopeRule]::Keep($true,$true,$true,$true,$false))
  Check 'C app quyền cao -> không giữ' (-not [TelexScopeRule]::Keep($true,$true,$true,$false,$true))
  Check 'C bàn phím EN -> không giữ' (-not [TelexScopeRule]::Keep($false,$true,$true,$false,$false))
  Check 'C UIA kết luận không phải ô gõ -> không giữ' (-not [TelexScopeRule]::Keep($true,$true,$false,$false,$false))
  # (D) [B4] Bỏ qua đo UIA lại chỉ khi đủ 4 điều kiện.
  Check 'D cùng ô, không click, 400 ms -> bỏ qua đo lại' ([TelexScopeRule]::Skip($true,$true,'ok',5,5,400))
  Check 'D khác cửa sổ/focus -> đo lại' (-not [TelexScopeRule]::Skip($true,$false,'ok',5,5,400))
  Check 'D lần trước kept-uia -> đo lại' (-not [TelexScopeRule]::Skip($true,$true,'kept-uia',5,5,400))
  Check 'D có click từ lần đo trước -> đo lại' (-not [TelexScopeRule]::Skip($true,$true,'ok',6,5,400))
  Check 'D đã 1500 ms -> đo lại' (-not [TelexScopeRule]::Skip($true,$true,'ok',5,5,1500))
  Check 'D bàn phím không còn EN/Telex -> đo lại' (-not [TelexScopeRule]::Skip($false,$true,'ok',5,5,400))
  # (E) [TELEX-ZALO] Ô chat Zalo Web trong Edge (đo thật 2026-12-01): Group aid richInput class "rich-input",
  # focus bàn phím, không ValuePattern, TextPattern IsReadOnly=false -> trước đây "not-field" (chỉ nhận Group của Kiro).
  if($text.Substring($a,$b-$a) -notmatch 'TypingKindOk'){ Check 'E cannot find TypingKindOk in LOCAL_SCOPE_RULE' $false }
  else {
    Add-Type -TypeDefinition ("using System;`npublic static class TelexKindRule {`n" + $text.Substring($a,$b-$a) +
      "`n public static bool Kind(string k,bool g){ return TypingKindOk(k,g); }" +
      "`n public static bool Writable(object v,object t){ return TypingPatternsWritable(v==null?(bool?)null:(bool)v,t); }`n}")
    $field={ param($k,$g,$v,$t) [TelexKindRule]::Kind($k,$g) -and [TelexKindRule]::Writable($v,$t) }
    Check 'E Zalo Web rich-input (Group, focus, Text ro=false) -> nhận ô' (& $field 'ControlType.Group' $true $null $false)
    Check 'E Kiro ProseMirror (Group, Text ro=false) -> vẫn nhận' (& $field 'ControlType.Group' $true $null $false)
    Check 'E Group không nhận focus bàn phím -> không nhận' (-not (& $field 'ControlType.Group' $false $null $false))
    Check 'E Group không có Value/TextPattern -> không nhận' (-not (& $field 'ControlType.Group' $true $null $null))
    Check 'E Group chữ chỉ đọc (Text ro=true) -> không nhận' (-not (& $field 'ControlType.Group' $true $null $true))
    Check 'E Group TextPattern thuộc tính lẫn/NotSupported -> không nhận' (-not (& $field 'ControlType.Group' $true $null ([object]::new())))
    Check 'E trang RootWebArea (Document, Value ro=true) -> không nhận' (-not (& $field 'ControlType.Document' $false $true $null))
    Check 'E Edit Value rw -> nhận như cũ' (& $field 'ControlType.Edit' $false $false $null)
    Check 'E Button/List -> không nhận' (-not [TelexKindRule]::Kind('ControlType.Button',$true) -and -not [TelexKindRule]::Kind('ControlType.List',$true))
  }
  # (F) [SCOPE-GENERAL] Quy tắc chung theo ControlType + pattern + Name/HelpText (không tên app/domain).
  # Giá trị lấy từ đo UIA thật (SURVEY mục 1, UIA-FINDINGS 2026-11-29).
  if($text.Substring($a,$b-$a) -notmatch 'TypingFieldOk'){ Check 'F cannot find TypingFieldOk in LOCAL_SCOPE_RULE' $false }
  else {
    Add-Type -TypeDefinition ("using System;`npublic static class TelexFieldRule {`n" + $text.Substring($a,$b-$a) +
      "`n public static bool Ok(string k,bool g,object v,object t){ return TypingFieldOk(k,g,v==null?(bool?)null:(bool)v,t); }" +
      "`n public static string Why(string k,bool g,object v,object t){ return TypingFieldWhy(k,g,v==null?(bool?)null:(bool)v,t); }" +
      "`n public static bool Unsafe(string n,string h){ return UnsafeFieldText(n,h); }`n}")
    function FieldIs($name,$k,$g,$v,$t,$want){
      $ok=[TelexFieldRule]::Ok($k,$g,$v,$t); $why=[TelexFieldRule]::Why($k,$g,$v,$t)
      Check "F $name -> $want" ($why -ceq $want -and $ok -eq ($want -eq 'ok'))
    }
    $mixed=[object]::new()
    FieldIs 'ComboBox ô chat role=combobox (focus, Value rw, Text ro=false)' 'ControlType.ComboBox' $true $false $false 'ok'
    FieldIs 'ComboBox nút chọn (focus, Value rw, không Text)' 'ControlType.ComboBox' $true $false $null 'no-pattern'
    FieldIs 'ComboBox không nhận focus' 'ControlType.ComboBox' $false $false $false 'not-field'
    FieldIs 'ComboBox Text ro=true' 'ControlType.ComboBox' $true $false $true 'read-only'
    FieldIs 'Document soạn được (Value URL ro=true, Text ro=false)' 'ControlType.Document' $false $true $false 'ok'
    FieldIs 'RootWebArea (Value ro=true, Text mixed)' 'ControlType.Document' $false $true $mixed 'read-only'
    FieldIs 'RootWebArea (Value ro=true, Text ro=true)' 'ControlType.Document' $false $true $true 'read-only'
    FieldIs 'Document không Text, Value rw (như cũ)' 'ControlType.Document' $false $false $null 'ok'
    FieldIs 'Edit Value rw' 'ControlType.Edit' $false $false $null 'ok'
    FieldIs 'Edit không Value, Text ro=false' 'ControlType.Edit' $false $null $false 'ok'
    FieldIs 'Edit Value ro=true' 'ControlType.Edit' $false $true $null 'read-only'
    FieldIs 'Edit không pattern' 'ControlType.Edit' $false $null $null 'no-pattern'
    FieldIs 'Group contenteditable (focus, không Value, Text ro=false)' 'ControlType.Group' $true $null $false 'ok'
    FieldIs 'Group Value rw không Text (như cũ)' 'ControlType.Group' $true $false $null 'ok'
    FieldIs 'Group không nhận focus' 'ControlType.Group' $false $null $false 'not-field'
    foreach($k in 'ControlType.Pane','ControlType.Button','ControlType.List','ControlType.Text'){
      FieldIs "$k" $k $true $false $false 'not-field'
    }
    Check 'F Unsafe Name "Address and search bar"' ([TelexFieldRule]::Unsafe('Address and search bar',$null))
    Check 'F Unsafe Name "Thanh địa chỉ và tìm kiếm"' ([TelexFieldRule]::Unsafe('Thanh địa chỉ và tìm kiếm',$null))
    Check 'F Unsafe HelpText "Nhập mã OTP" (Name rỗng)' ([TelexFieldRule]::Unsafe('','Nhập mã OTP'))
    Check 'F Unsafe HelpText "Enter one-time code"' ([TelexFieldRule]::Unsafe('','Enter one-time code'))
    Check 'F Unsafe Name "Password"' ([TelexFieldRule]::Unsafe('Password',$null))
    Check 'F Unsafe Name "Mật khẩu"' ([TelexFieldRule]::Unsafe('Mật khẩu',$null))
    Check 'F Unsafe HelpText "Verification code"' ([TelexFieldRule]::Unsafe('','Verification code'))
    Check 'F không chặn ô chat "Nhập @, tin nhắn tới Nhóm Gia đình"' (-not [TelexFieldRule]::Unsafe('Nhập @, tin nhắn tới Nhóm Gia đình',$null))
    Check 'F không chặn "Enter a prompt for Gemini"/"Ask Gemini"' (-not [TelexFieldRule]::Unsafe('Enter a prompt for Gemini','Ask Gemini'))
    Check 'F không chặn "Message input"' (-not [TelexFieldRule]::Unsafe('Message input',$null))
    Check 'F không chặn "Terminal 1, pwsh"' (-not [TelexFieldRule]::Unsafe('Terminal 1, pwsh',$null))
    Check 'F không chặn Name/HelpText rỗng' (-not [TelexFieldRule]::Unsafe($null,$null))
  }
}
Write-Output "$pass/$($pass+$fail) pass"
if($fail){ exit 1 }