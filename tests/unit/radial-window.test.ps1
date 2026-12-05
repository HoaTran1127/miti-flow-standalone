# [P5] Radial Menu: ham thuan khop cua so + loc clipboard (khoi RADIAL_MATCH trong pin_worker.ps1)
# va worker smoke (bien dich duoc, sendtotarget voi app khong ton tai -> not-found, khong cham phim/focus).
# Phan thuan: khong UIA, khong cua so, khong phim, khong clipboard. Smoke KHONG gui clipwatch 1.
$ErrorActionPreference='Stop'
$workerPath=(Resolve-Path (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1')).Path
$text=Get-Content $workerPath -Raw -Encoding UTF8
$a=$text.IndexOf('// >>> RADIAL_MATCH'); $b=$text.IndexOf('// <<< RADIAL_MATCH')
if($a -lt 0 -or $b -lt $a){ Write-Output 'FAIL cannot find RADIAL_MATCH block in pin_worker.ps1'; exit 1 }
$src="using System;`nusing System.Collections.Generic;`nusing System.Text;`npublic static class RW {`n" + $text.Substring($a,$b-$a) + @"
 // spec: cac cua so cach nhau ';', moi cua so 'pid|exe|title|flags' (flags: v=visible i=iconic c=cloaked t=tool o=owned)
 static List<RadialWin> Parse(string spec){ var l=new List<RadialWin>(); foreach(var e in spec.Split(';')){ var f=e.Split('|'); l.Add(new RadialWin{ h=l.Count+1, pid=uint.Parse(f[0]), exe=f[1], title=f[2], visible=f[3].Contains("v"), iconic=f[3].Contains("i"), cloaked=f[3].Contains("c"), tool=f[3].Contains("t"), owned=f[3].Contains("o") }); } return l; }
 public static int Pick(string spec,string proc,string title,uint own,uint worker){ return RadialPick(Parse(spec),proc,title,own,worker); }
 public static string Skip(bool ex,uint owner,uint worker,uint own,int sinceJava,bool hasText){ return ClipSkip(ex,owner,worker,own,sinceJava,hasText); }
 public static string Preview(string s,int max){ return ClipPreview(s,max); }
 public static int Len(string head,long total){ return ClipLen(head,total); }
 public static string Norm(string s){ return RadialNorm(s); }
 // [R2] o UIA: 'type^name^aid^cls^anc^flags^y' (anc noi bang ~, flags: k=kbd o=off v=value ghi duoc t=text)
 static ChatCand C(string spec){ if(string.IsNullOrEmpty(spec)) return null; var f=spec.Split('^'); return new ChatCand{ type=f[0], name=f[1], aid=f[2], cls=f[3], anc=f[4].Replace('~','|'), kbd=f[5].Contains("k"), off=f[5].Contains("o"), valueRw=f[5].Contains("v"), text=f[5].Contains("t"), y=double.Parse(f[6], System.Globalization.CultureInfo.InvariantCulture) }; }
 public static int Prof(string exe,string title){ return ChatProfile(exe,title); }
 public static string Ex(string spec){ return ChatExcluded(C(spec)); }
 public static bool Box(string spec,int profile){ return ChatIsBox(C(spec),profile); }
 public static int Best(string specs,int profile){ var l=new List<ChatCand>(); foreach(var s in specs.Split(';')) l.Add(C(s)); return ChatPick(l,profile); }
 public static string Decide(string focus,int profile,bool found,bool enter){ string why; string act=ChatDecide(C(focus),profile,found,enter,out why); return act+":"+why; }
 public static string PickAll(string spec,string proc,string title){ return string.Join(",", RadialPickAll(Parse(spec),proc,title,1,2,4)); }
 public static string Pt(int l,int t,int r,int b,int wl,int wt,int wr,int wb){ int x,y; bool ok=ChatClickPoint(l,t,r,b,wl,wt,wr,wb,out x,out y); return ok ? (x+","+y) : "no"; }
}
"@
Add-Type -TypeDefinition $src -IgnoreWarnings
$pass=0;$fail=0
function Check($name,$ok){ if($ok){$script:pass++;Write-Output "OK   $name"}else{$script:fail++;Write-Output "FAIL $name"} }

# --- khop cua so ---
$kiro='10|Kiro.exe|main.js - Kiro|v'
Check 'exe khong phan biet hoa thuong, proc khong .exe' ([RW]::Pick($kiro,'kiro','',1,2) -eq 0)
Check 'exe khong phan biet hoa thuong, proc co .exe' ([RW]::Pick($kiro,'KIRO.EXE','',1,2) -eq 0)
Check 'RadialNorm bo .exe + trim' ([RW]::Norm('  Antigravity.EXE ') -ceq 'antigravity')
Check 'proc khac -> khong khop' ([RW]::Pick($kiro,'Kiro2','',1,2) -eq -1)
Check 'chi titleContains, khong phan biet hoa thuong' ([RW]::Pick('11|chrome.exe|Gemini - Google Chrome|v','','gemini',1,2) -eq 0)
Check 'ca hai dien: phai cung khop (title dung, exe sai)' ([RW]::Pick('11|chrome.exe|ChatGPT - Google Chrome|v','Kiro','ChatGPT',1,2) -eq -1)
Check 'ca hai dien: cung khop -> chon' ([RW]::Pick('11|chrome.exe|ChatGPT - Google Chrome|v','chrome','chatgpt',1,2) -eq 0)
Check 'ca hai rong -> khong khop' ([RW]::Pick($kiro,'','  ',1,2) -eq -1)
Check 'loai tien trinh Electron main (ownPid)' ([RW]::Pick('7|Kiro.exe|Kiro|v;10|Kiro.exe|Kiro|v','Kiro','',7,2) -eq 1)
Check 'loai tien trinh worker' ([RW]::Pick('2|Kiro.exe|Kiro|v;10|Kiro.exe|Kiro|v','Kiro','',7,2) -eq 1)
Check 'loai WS_EX_TOOLWINDOW' ([RW]::Pick('10|Kiro.exe|Kiro|vt;11|Kiro.exe|Kiro|v','Kiro','',1,2) -eq 1)
Check 'loai cua so co owner' ([RW]::Pick('10|Kiro.exe|Kiro|vo;11|Kiro.exe|Kiro|v','Kiro','',1,2) -eq 1)
Check 'loai tieu de rong' ([RW]::Pick('10|Kiro.exe| |v;11|Kiro.exe|Kiro|v','Kiro','',1,2) -eq 1)
Check 'loai cua so khong hien, khong thu nho' ([RW]::Pick('10|Kiro.exe|Kiro|;11|Kiro.exe|Kiro|v','Kiro','',1,2) -eq 1)
Check 'thu nho (khong visible) van chon' ([RW]::Pick('10|Kiro.exe|Kiro|i','Kiro','',1,2) -eq 0)
Check 'cloaked khong thu nho bi loai' ([RW]::Pick('10|Kiro.exe|Kiro|vc;11|Kiro.exe|Kiro|v','Kiro','',1,2) -eq 1)
Check 'cloaked + thu nho van chon' ([RW]::Pick('10|Kiro.exe|Kiro|ic','Kiro','',1,2) -eq 0)
Check 'cua so dau Z-order thang' ([RW]::Pick('20|chrome.exe|Gemini A|v;21|chrome.exe|Gemini B|v','','Gemini',1,2) -eq 0)

# --- loc clipboard (thu tu: excluded -> self owner -> self java copy -> no-text -> null) ---
Check 'ClipSkip excluded truoc moi thu' ([RW]::Skip($true,2,2,7,100,$false) -ceq 'excluded')
Check 'ClipSkip self: chu la worker' ([RW]::Skip($false,2,2,7,-1,$true) -ceq 'self')
Check 'ClipSkip self: chu la Electron main' ([RW]::Skip($false,7,2,7,-1,$true) -ceq 'self')
Check 'ClipSkip self: trong 2000 ms sau Ctrl+C JetBrains cua MiTi (truoc no-text)' ([RW]::Skip($false,9,2,7,1999,$false) -ceq 'self')
Check 'ClipSkip 2000 ms tro di khong con self' ([RW]::Skip($false,9,2,7,2000,$true) -eq $null)
Check 'ClipSkip ownerPid 0 khong tinh la self' ([RW]::Skip($false,0,2,0,-1,$true) -eq $null)
Check 'ClipSkip no-text (anh/file)' ([RW]::Skip($false,9,2,7,-1,$false) -ceq 'no-text')
Check 'ClipSkip copy thuong -> null' ([RW]::Skip($false,9,2,7,-1,$true) -eq $null)

# --- preview / do dai ---
Check 'ClipPreview gop xuong dong + tab + trim' ([RW]::Preview("  Xin`r`n`tchào   bạn `n",80) -ceq 'Xin chào bạn')
$long=('ab ' * 40)
$p=[RW]::Preview($long,80)
Check "ClipPreview cat <= 80 co dau ba cham (len $($p.Length))" ($p.Length -le 80 -and $p.EndsWith([string][char]0x2026))
$emoji=('a'*78)+[char]::ConvertFromUtf32(0x1F600)+'bbbb'
$pe=[RW]::Preview($emoji,80)
Check 'ClipPreview khong tach cap surrogate o bien' ($pe.Length -le 80 -and -not [char]::IsHighSurrogate($pe[$pe.Length-2]) -and $pe.EndsWith([string][char]0x2026))
Check 'ClipPreview ngan khong them dau ba cham' ([RW]::Preview('ngắn',80) -ceq 'ngắn')
Check 'ClipLen chuoi toan khoang trang = 0' ([RW]::Len("  `r`n `t",5) -eq 0)
Check 'ClipLen dem sau trim' ([RW]::Len(' ab ',4) -eq 2)
Check 'ClipLen chuoi dai > 4096 dung tong so ky tu' ([RW]::Len(('x'*4096),10000) -eq 10000)

# --- [R2] chon o chat (dau hieu UIA do that 2026-11-29, .agents\tasks\radial-chat-target\UIA-FINDINGS.md) ---
$kiroChat='Group^^^tiptap ProseMirror chat-input-content ProseMirror-focused^chat-input-wrapper~^kt^0.89'
$kiroTerm='Edit^Terminal 1, pwsh Use Alt+F1^^xterm-helper-textarea^terminal xterm~^kvt^0.74'
$kiroPm='ComboBox^Permission mode^^kiro-pm-trigger^^kv^0.92'
$monaco='Edit^Editor content^^inputarea monaco-mouse-cursor-text^overflow-guard~monaco-editor no-user-select~editor-instance~^kvt^0.5'
$monacoEc='Group^main.js^^native-edit-context^monaco-editor~^kt^0.5'
$vsChat='Edit^Chat input^^native-edit-context^monaco-editor~interactive-input-part~^kt^0.9'
$agChat='ComboBox^Message input^^max-h-[300px] rounded-md cursor-text overflow-x-hidden^^kvt^0.87'
$agBtn='Button^Agent permissions preset selector^base-ui-:re0:^flex cursor-pointer^^k^0.92'
$gpt='Edit^Do anything^^ProseMirror^^kvt^0.89'
$gpt2='Edit^Do anything^prompt-textarea^ProseMirror^^kvt^0.9'
$gem='Edit^Enter a prompt for Gemini^^ql-editor textarea new-input-ui rich-query-formatting-enabled^^kvt^0.85'
$gemClip='Group^^^ql-clipboard^^kto^0.5'
$omni='Edit^Address and search bar^view_1012^OmniboxViewViews^^kvt^0.06'
$page='Document^ChatGPT^RootWebArea^^^kvt^0'
$search='Edit^Search^^search-box^^kv^0.1'
Check 'ChatProfile: exe Kiro/Antigravity/ChatGPT/Gemini' ([RW]::Prof('Kiro.exe','x') -eq 1 -and [RW]::Prof('Antigravity.exe','') -eq 2 -and [RW]::Prof('ChatGPT.exe','') -eq 3 -and [RW]::Prof('Gemini.exe','') -eq 4)
Check 'ChatProfile: trinh duyet theo tieu de' ([RW]::Prof('chrome.exe','ChatGPT - Google Chrome') -eq 3 -and [RW]::Prof('msedge.exe','Google Gemini - Edge') -eq 4 -and [RW]::Prof('chrome.exe','Google') -eq 0)
Check 'ChatProfile: app khac co chu Gemini trong tieu de van la app tu them' ([RW]::Prof('Code.exe','gemini.js - Code') -eq 0 -and [RW]::Prof('Kiro.exe','gemini.js - Kiro') -eq 1)
Check 'Kiro: o chat tiptap chat-input-content' ([RW]::Box($kiroChat,1))
Check 'Kiro: terminal bi loai (terminal)' ([RW]::Ex($kiroTerm) -ceq 'terminal' -and -not [RW]::Box($kiroTerm,1) -and -not [RW]::Box($kiroTerm,0))
Check 'Kiro: ComboBox Permission mode khong phai o chat' (-not [RW]::Box($kiroPm,1) -and -not [RW]::Box($kiroPm,0))
Check 'Monaco (inputarea / native-edit-context / to tien monaco-editor) bi loai (code)' ([RW]::Ex($monaco) -ceq 'code' -and [RW]::Ex($monacoEc) -ceq 'code' -and -not [RW]::Box($monaco,0) -and -not [RW]::Box($monacoEc,1))
Check 'O chat Monaco trong interactive-input-part khong bi coi la code' ($null -eq [RW]::Ex($vsChat) -and [RW]::Box($vsChat,0))
Check 'Antigravity: ComboBox Message input' ([RW]::Box($agChat,2) -and -not [RW]::Box($agChat.Replace('ComboBox^','Edit^'),2) -and -not [RW]::Box($agBtn,2))
Check 'ChatGPT: Edit ProseMirror / prompt-textarea' ([RW]::Box($gpt,3) -and [RW]::Box($gpt2,3) -and [RW]::Box($gpt,0))
Check 'Gemini: Edit ql-editor; ql-clipboard bi loai' ([RW]::Box($gem,4) -and [RW]::Ex($gemClip) -ceq 'clipbuf' -and -not [RW]::Box($gemClip,4))
Check 'Thanh dia chi bi loai (urlbar) ca khi ho so ChatGPT' ([RW]::Ex($omni) -ceq 'urlbar' -and -not [RW]::Box($omni,3) -and [RW]::Ex('Edit^Thanh địa chỉ và tìm kiếm^^x^^kv^0') -ceq 'urlbar')
Check 'RootWebArea / Document bi loai (page)' ([RW]::Ex($page) -ceq 'page' -and -not [RW]::Box($page,3))
Check 'Ho so rieng khong nhan o cua app khac' (-not [RW]::Box($gem,1) -and -not [RW]::Box($kiroChat,4) -and -not [RW]::Box($agChat,3))
Check 'Offscreen / khong nhan focus / chi doc -> khong phai o chat' (-not [RW]::Box($gpt.Replace('^kvt^','^kvto^'),3) -and -not [RW]::Box($gpt.Replace('^kvt^','^vt^'),3) -and -not [RW]::Box($gpt.Replace('^kvt^','^k^'),3))
Check 'O tim kiem thuong khong phai o chat (app tu them)' (-not [RW]::Box($search,0))
Check 'ChatPick chon o thap nhat' ([RW]::Best(($kiroChat.Replace('^0.89','^0.3') + ';' + $kiroTerm + ';' + $kiroChat),1) -eq 2 -and [RW]::Best(($kiroTerm + ';' + $kiroPm),1) -eq -1)
Check 'Decide: focus dung o chat -> dan' ([RW]::Decide($kiroChat,1,$false,$true) -ceq 'paste:focused')
Check 'Decide: focus o Monaco + tim thay o -> focus o chat' ([RW]::Decide($monaco,1,$true,$false) -ceq 'focus:found')
Check 'Decide: focus o Monaco, khong co o -> chan' ([RW]::Decide($monaco,1,$false,$false) -ceq 'block:excluded-code')
Check 'Decide: app tu them, focus terminal/URL -> luon chan' ([RW]::Decide($kiroTerm,0,$false,$false) -ceq 'block:excluded-terminal' -and [RW]::Decide($omni,0,$false,$false) -ceq 'block:excluded-urlbar')
Check 'Decide: app co ho so, khong co o -> chan' ([RW]::Decide('',2,$false,$false) -ceq 'block:known-no-focus' -and [RW]::Decide($search,3,$false,$false) -ceq 'block:known-no-box')
Check 'Decide: app tu them + tu Enter -> chan; khong Enter -> dan nhu cu' ([RW]::Decide($search,0,$false,$true) -ceq 'block:custom-enter' -and [RW]::Decide($search,0,$false,$false) -ceq 'paste:custom-legacy' -and [RW]::Decide('',0,$false,$false) -ceq 'paste:custom-legacy' -and [RW]::Decide('',0,$false,$true) -ceq 'block:custom-enter')
Check 'RadialPickAll: moi cua so khop theo Z-order, bo tool/owner' ([RW]::PickAll('10|Kiro.exe|A - Kiro|v;11|Kiro.exe|B - Kiro|vt;12|Kiro.exe|C - Kiro|i;13|Code.exe|D|v','Kiro','') -ceq '0,2')
Check 'ChatClickPoint: tam o trong cua so; ngoai cua so / o qua nho -> khong click' ([RW]::Pt(100,500,300,540,0,0,800,600) -ceq '200,520' -and [RW]::Pt(700,580,900,640,0,0,800,600) -ceq 'no' -and [RW]::Pt(10,10,12,12,0,0,800,600) -ceq 'no')
# --- worker smoke ---
$psi=New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName='powershell.exe'
$psi.Arguments='-NoProfile -ExecutionPolicy Bypass -File "' + $workerPath + '"'
$psi.UseShellExecute=$false; $psi.CreateNoWindow=$true
$psi.RedirectStandardInput=$true; $psi.RedirectStandardOutput=$true
$psi.StandardOutputEncoding=New-Object System.Text.UTF8Encoding($false)
$proc=[System.Diagnostics.Process]::Start($psi)
$stdin=New-Object System.IO.StreamWriter($proc.StandardInput.BaseStream, (New-Object System.Text.UTF8Encoding($false)))
$stdin.AutoFlush=$true
function ReadJson($ms){
  $t=$proc.StandardOutput.ReadLineAsync()
  if(-not $t.Wait($ms) -or $null -eq $t.Result){ return $null }
  try { return ($t.Result | ConvertFrom-Json) } catch { return $null }
}
function Call($id,$json){
  $stdin.WriteLine($json)
  for($i=0;$i -lt 5;$i++){ $o=ReadJson 5000; if($null -eq $o){ return $null }; if("$($o.id)" -eq "$id"){ return $o } }
  return $null
}
try {
  $ready=ReadJson 30000
  Check 'smoke: worker bien dich + ready <= 30 s' ($null -ne $ready -and $ready.ready -eq $true)
  if($null -ne $ready){
    $o=Call 1 '{"id":1,"cmd":"ping"}'
    Check 'smoke: ping -> pong' ($null -ne $o -and $o.pong -eq $true)
    $o=Call 2 '{"id":2,"cmd":"clipwatch","key":"0"}'
    Check 'smoke: clipwatch 0 -> ok, listening false' ($null -ne $o -and $o.ok -eq $true -and $o.listening -eq $false -and $null -ne $o.hook)
    $o=Call 3 '{"id":3,"cmd":"radialarm","key":"0"}'
    Check 'smoke: radialarm 0 -> ok' ($null -ne $o -and $o.ok -eq $true)
    $o=Call 4 '{"id":4,"cmd":"sendtotarget","key":"miti-no-such-app-p5","text":"","rid":"0|0"}'
    # May khoa (LogonUI) thi DesktopOk tra locked truoc buoc liet ke cua so; ca hai deu chua cham focus/phim.
    $why=if($null -ne $o){ "$($o.reason)" } else { 'no-reply' }
    Check "smoke: sendtotarget app khong ton tai -> not-found (got $why)" ($null -ne $o -and $o.ok -eq $false -and ($o.reason -ceq 'not-found' -or $o.reason -ceq 'locked') -and $null -ne $o.ms -and $null -eq $o.title)
    $o=Call 5 '{"id":5,"cmd":"sendtotarget","key":"x","text":"","rid":"bad"}'
    Check 'smoke: sendtotarget rid sai -> bad-args' ($null -ne $o -and $o.reason -ceq 'bad-args')
  }
  $stdin.WriteLine('{"id":6,"cmd":"bye"}')
  $exited=$proc.WaitForExit(5000)
  Check 'smoke: worker thoat sau bye <= 5 s' $exited
} finally {
  if(-not $proc.HasExited){ try { $proc.Kill() } catch { } }  # chi tien trinh con cua test nay
  try { $stdin.Dispose() } catch { }
}
Write-Output "$pass/$($pass+$fail)"
if($fail){ exit 1 }
