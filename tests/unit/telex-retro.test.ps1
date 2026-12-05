# Exercise the actual C# LocalTelex.Retro ("Telex sửa dấu khi quay lại từ cũ") and Load.
# No hooks, windows, focus changes, keyboard, mouse or clipboard.
$ErrorActionPreference='Stop'
$text=Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
$a=$text.IndexOf('public sealed class LocalTelex'); $b=$text.IndexOf('sealed class LocalTypingTarget', $a)
if($a -lt 0 -or $b -lt 0){ Write-Output 'FAIL cannot find LocalTelex in pin_worker.ps1'; exit 1 }
Add-Type -TypeDefinition ("using System;`nusing System.Collections.Generic;`n" + $text.Substring($a, $b-$a))
$pass=0;$fail=0
function Check($name,$ok){ if($ok){$script:pass++;Write-Output "OK   $name"}else{$script:fail++;Write-Output "FAIL $name"} }
function Fix($left,$key,$want){
  $res=$null;$st=$null
  $ok=[LocalTelex]::Retro($left,[char]$key,[ref]$res,[ref]$st)
  Check "$left + $key -> $want" ($ok -and $res -ceq $want -and $null -ne $st -and $st.Word -ceq $want)
}
function NoFix($left,$key){
  $res=$null;$st=$null
  $ok=[LocalTelex]::Retro($left,[char]$key,[ref]$res,[ref]$st)
  Check "$left + $key khong sua" ((-not $ok) -and $null -eq $res)
}
Fix 'sô' 's' 'số'
Fix 'số' 's' 'sôs'
Fix 'tieeng' 's' 'tiếng'
Fix 'nha' 'f' 'nhà'
Fix 'duoc' 'w' 'dươc'
Fix 'đươc' 'j' 'được'
Fix 'SÔ' 's' 'SỐ'
Fix 'nhà' 'f' 'nhaf'
NoFix 'test' 's'
NoFix 'test' 'e'
NoFix 'class' 's'
NoFix 'mode' 's'
NoFix 'bus' 's'
NoFix 'ok' 's'
NoFix 'hello' 'w'
NoFix 'text' 'x'
NoFix 'khuyeenhh' 's'
NoFix 'iOS' 's'
NoFix 'macOS' 's'
NoFix 'sô' 'b'
NoFix 'a1' 's'
NoFix '' 's'
# Unchanged key (left + key) only seeds the buffer so the next key continues as Telex.
$res=$null;$st=$null
$ok=[LocalTelex]::Retro('class',[char]'s',[ref]$res,[ref]$st)
Check 'class + s nap bo dem classs' ((-not $ok) -and $null -ne $st -and $st.Word -ceq 'classs')
# After duoc + w the buffer keeps Telex state: Load + Push('j') -> dược.
$res=$null;$st=$null
[void][LocalTelex]::Retro('duoc',[char]'w',[ref]$res,[ref]$st)
$t=New-Object LocalTelex; $t.Load($st)
Check 'duoc + w, Load, Push j -> dược' ($t.Push([char]'j') -ceq 'dược')
$t.Load($null)
Check 'Load(null) xoa bo dem' ($t.Word -ceq '')
# [P2 review] Phan noi trong worker: W.RetroWord (tach tu ben trai con tro, ham thuan).
$c=$text.IndexOf('static string RetroWord('); $d=$text.IndexOf('// Chay trong UiaCall "retro"', $c)
if($c -lt 0 -or $d -lt 0){ Write-Output 'FAIL cannot find RetroWord in pin_worker.ps1'; exit 1 }
Add-Type -TypeDefinition ("using System;`npublic static class RetroWordT {`npublic " + $text.Substring($c, $d-$c) + "`n}")
function Word($left,$right,$atStart,$want){
  $got=[RetroWordT]::RetroWord($left,$right,$atStart)
  $shown=if($null -eq $want){'null'}else{$want}
  Check "RetroWord('$left','$right',$atStart) -> $shown" ($got -ceq $want)
}
Word 'sô' '' $true 'sô'
Word ' sô' '' $false 'sô'
Word 'abc sô' ' ' $false 'sô'
Word '(nha' ')' $false 'nha'
Word 'sô' 'a' $true $null
Word 'sô' '1' $true $null
Word 'sô' '_' $true $null
Word 'sô' ([string][char]0x0301) $true $null
Word 'xabcdefg' '' $false $null
Word 'xabcdefg' '' $true 'xabcdefg'
Word 'abcdefghi' '' $true $null
Word '1sô' '' $false $null
Word '_sô' '' $false $null
Word 'sô ' '' $false $null
Word '' '' $true $null
Word $null '' $true $null
# [P2 review] Co mo/dong doc tu cu (RetroGate) + luat cho 40 ms.
$g=New-Object RetroGate
Check 'gate: mac dinh dong' (-not $g.Take([char]'s',$true,$true,$false,1000))
$g.OnReset(1000)
Check 'gate: click/doi focus -> doc ngay (khong cho 40 ms)' ($g.Take([char]'s',$true,$true,$false,1000))
Check 'gate: Take dong co sau moi phim' (-not $g.Take([char]'s',$true,$true,$false,2000))
$g.OnOtherKey(0x25,1000)
Check 'gate: mui ten roi phim < 40 ms -> khong doc' (-not $g.Take([char]'s',$true,$true,$false,1039))
$g.OnOtherKey(0x25,1000)
Check 'gate: mui ten roi phim >= 40 ms -> doc' ($g.Take([char]'s',$true,$true,$false,1040))
$g.OnOtherKey(0x2E,1000); Check 'gate: Delete mo co' ($g.Take([char]'f',$true,$true,$false,1100))
$g.OnOtherKey(0x20,1000); Check 'gate: Space dong co' (-not $g.Take([char]'s',$true,$true,$false,1100))
$g.OnOtherKey(0xBE,1000); Check 'gate: dau cau dong co' (-not $g.Take([char]'s',$true,$true,$false,1100))
$g.OnOtherKey(0x31,1000); Check 'gate: so dong co' (-not $g.Take([char]'s',$true,$true,$false,1100))
$g.OnOtherKey(0x0D,1000); Check 'gate: Enter dong co' (-not $g.Take([char]'s',$true,$true,$false,1100))
$g.OnBlockedKey(0x27,1000); Check 'gate: Ctrl+mui ten van mo co' ($g.Take([char]'s',$true,$true,$false,1100))
$g.OnReset(1000); $g.OnBlockedKey(0xA2,1050); Check 'gate: modifier khong doi co' ($g.Take([char]'s',$true,$true,$false,1100))
$g.OnBlockedKey(0x41,1000); Check 'gate: Ctrl+A dong co' (-not $g.Take([char]'s',$true,$true,$false,1100))
$g.OnBackspace($true,1000); Check 'gate: Backspace lam bo dem rong mo co' ($g.Take([char]'s',$true,$true,$false,1100))
$g.OnBackspace($false,1000); Check 'gate: Backspace con chu dong co' (-not $g.Take([char]'s',$true,$true,$false,1100))
$g.OnReset(1000); Check 'gate: tinh nang tat -> khong doc' (-not $g.Take([char]'s',$false,$true,$false,1100))
$g.OnReset(1000); Check 'gate: bo dem khong rong -> khong doc' (-not $g.Take([char]'s',$true,$false,$false,1100))
$g.OnReset(1000); Check 'gate: JetBrains -> khong doc' (-not $g.Take([char]'s',$true,$true,$true,1100))
$g.OnReset(1000); Check 'gate: phim khong phai dau (b) -> khong doc' (-not $g.Take([char]'b',$true,$true,$false,1100))
$g.OnReset(1000); Check 'gate: phim dau viet hoa (S) -> doc' ($g.Take([char]'S',$true,$true,$false,1100))
$g.OnOtherKey(0x25,[int]::MaxValue-10); Check 'gate: TickCount tran so van dung 40 ms' ($g.Take([char]'s',$true,$true,$false,[int]::MinValue+30))
# [RETRO-GENERAL] Phủ quyết Retro khi chữ trước con trỏ không phải chữ thật (placeholder, ô trống, hình học lệch).
# Giá trị hình học lấy từ đo UIA thật (SURVEY mục 1). Lưu ý: $null vào tham số string của C# thành "" -> dùng [NullString]::Value.
$c=$text.IndexOf('// >>> RETRO_VERIFY'); $d=$text.IndexOf('// <<< RETRO_VERIFY', [Math]::Max($c,0))
if($c -lt 0 -or $d -lt 0){ Check 'cannot find RETRO_VERIFY' $false }
else {
  Add-Type -TypeDefinition ("using System;`npublic static class RetroVerifyT {`n" + $text.Substring($c, $d-$c) +
    "`n public static string Veto(bool w,double[] c,double[] l,string v,string d,string n,string h){ return RetroVeto(w,c,l,v,d,n,h); }`n public static string WebVeto(bool w,bool v,bool k){ return RetroWebVeto(w,v,k); }`n}")
  $N=[NullString]::Value
  function Veto($name,$w,$c,$l,$v,$d,$n,$h,$want){
    $got=[RetroVerifyT]::Veto($w,$c,$l,$v,$d,$n,$h)
    $shown=if($null -eq $want){'null'}else{$want}
    Check "Veto $name -> $shown" ((($null -eq $want) -and ($null -eq $got)) -or ($null -ne $want -and $got -ceq $want))
  }
  $caretG=[double[]]@(2082,1736,1,53); $lastG=[double[]]@(2289,1736,11,53)
  Veto 'Gemini ô trống đo thật (placeholder lệch 218 px)' $true $caretG $lastG "Ask Gemini`n" "Ask Gemini`n" 'Enter a prompt for Gemini' $N 'geometry'
  Veto 'chữ thật liền con trỏ' $true ([double[]]@(2300,1736,1,53)) $lastG "Ask Gemini`n" "Ask Gemini`n" 'Enter a prompt for Gemini' $N $null
  Veto 'chữ thật lệch 2 px' $true ([double[]]@(2302,1736,1,53)) $lastG "Ask Gemini`n" "Ask Gemini`n" 'Enter a prompt for Gemini' $N $null
  $zalo='Nhập @, tin nhắn tới Nhóm'
  Veto 'Zalo ô trống: chữ ô = Name (placeholder)' $true ([double[]]@(110,500,1,20)) ([double[]]@(100,500,10,20)) $N $zalo $zalo $N 'name'
  Veto 'chữ ô nằm trong Name' $true ([double[]]@(110,500,1,20)) ([double[]]@(100,500,10,20)) $N 'Nhóm' $zalo $N 'name'
  Veto 'chữ ô nằm trong HelpText' $true ([double[]]@(110,500,1,20)) ([double[]]@(100,500,10,20)) $N 'Search' $N 'Search messages' 'help'
  Veto 'Value rỗng, Text có chữ' $true $caretG $lastG '' 'Type a message' $N $N 'value-empty'
  Veto 'Value chỉ ZWSP' $true $caretG $lastG ([string][char]0x200B) 'Type a message' $N $N 'value-empty'
  Veto 'Value chỉ U+FFFC' $true $caretG $lastG ([string][char]0xFFFC) 'Type a message' $N $N 'value-empty'
  Veto 'web không có hình con trỏ' $true $null $lastG $N 'sô' $N $N 'no-geometry'
  Veto 'web không có hình ký tự trái' $true $caretG $null $N 'sô' $N $N 'no-geometry'
  Veto 'không phải web, không hình, chữ thật' $false $null $null $N 'sô' $N $N $null
  Veto 'khác dòng' $true ([double[]]@(10,100,1,20)) ([double[]]@(500,70,10,20)) $N 'sô' $N $N 'geometry'
  Veto 'chữ ô dài (doc null), hình liền' $true ([double[]]@(110,500,1,20)) ([double[]]@(100,500,10,20)) $N $N $N $N $null
  Veto 'doc null, hình lệch' $true $caretG $lastG $N $N $N $N 'geometry'
  # Đo live trên Edge (trang local): contenteditable trống, placeholder ::before, không aria-label -> hình học khớp (883+33=916),
  # Value không có/ = placeholder, Name rỗng -> RetroVeto cho qua. RetroWebVeto chặn mọi contenteditable web.
  Veto 'Edge contenteditable trống đo live (lọt RetroVeto)' $true ([double[]]@(916,440,1,44)) ([double[]]@(883,440,33,44)) $N 'Nhập tin nhắn tới Nhóm' '' $N $null
  function WebVeto($name,$w,$hv,$hk,$want){
    $got=[RetroVerifyT]::WebVeto($w,$hv,$hk); $shown=if($null -eq $want){'null'}else{$want}
    Check "WebVeto $name -> $shown" ((($null -eq $want) -and ($null -eq $got)) -or ($null -ne $want -and $got -ceq $want))
  }
  WebVeto 'contenteditable Group (không Value, có con)' $true $false $true 'web-rich'
  WebVeto 'contenteditable role=combobox/textbox (Value + con)' $true $true $true 'web-rich'
  WebVeto 'web không Value, không con' $true $false $false 'web-rich'
  WebVeto '<input>/<textarea> (Value, không con)' $true $true $false $null
  WebVeto 'không phải web (Win32/WPF), có con' $false $false $true $null
}
# Cơ chế lỗi "nhảy dấu đầu câu" (tài liệu hoá): đọc placeholder "...Nhóm" + x -> TelexBatch giữ tiền tố "Nh", ô trống nhận "õm".
Fix 'Nhóm' 'x' 'Nhõm'
Write-Output "$pass/$($pass+$fail)"
if($fail){ exit 1 }
