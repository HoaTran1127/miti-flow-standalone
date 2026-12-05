# [P3] FindDraftSpan chi tim quanh vi tri doan nhap luc ghim (DraftWindow/FindDraftNear trong pin_worker.ps1).
# Thuan chuoi: khong UIA, khong cua so, khong phim, khong clipboard.
$ErrorActionPreference='Stop'
$text=Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
$a=$text.IndexOf('class ReviewAnchor {'); $a2=$text.IndexOf("`n",$a)
$b=$text.IndexOf('static int SpanEditDist('); $c=$text.IndexOf('static string ReviewValue(AutomationElement el)',$b)
if($a -lt 0 -or $b -lt 0 -or $c -lt 0){ Write-Output 'FAIL cannot find FindDraftNear in pin_worker.ps1'; exit 1 }
$src="using System;`nusing System.Collections.Generic;`npublic class AutomationElement {}`npublic static class DW {`n" + $text.Substring($a,$a2-$a) + "`n" + $text.Substring($b,$c-$b) + @"
 public static string Near(string oldv,int pos,string draft,string cur){ var x=new ReviewAnchor{value=oldv,pos=pos,draft=draft}; int s,l; return FindDraftNear(x,cur,out s,out l,true)?cur.Substring(s,l)+"@"+s:null; }
 public static string NearExact(string oldv,int pos,string draft,string cur){ var x=new ReviewAnchor{value=oldv,pos=pos,draft=draft}; int s,l; return FindDraftNear(x,cur,out s,out l,true,true)?cur.Substring(s,l)+"@"+s:null; }
 public static string Full(string draft,string cur){ int s,l; return FindDraftSpan(cur,draft,out s,out l,true)?cur.Substring(s,l)+"@"+s:null; }
}
"@
Add-Type -TypeDefinition $src -IgnoreWarnings
$pass=0;$fail=0
function Check($name,$ok){ if($ok){$script:pass++;Write-Output "OK   $name"}else{$script:fail++;Write-Output "FAIL $name"} }
# Go them chu sau doan nhap (ke ca cau trung): van tim dung doan cu.
$d='Câu nháp cần thay.'; $old='Mở đầu. '+$d
$cur=$old+' Gõ tiếp: '+$d
Check 'go them cau trung phia sau -> dung doan cu' ((([DW]::Near($old,8,$d,$cur)) -ceq ($d+'@8')))
Check '  (ban cu quet ca o thi tu choi vi trung)' ($null -eq [DW]::Full($d,$cur))
# Go them chu truoc doan nhap: vi tri doi theo.
$cur2='Thêm chữ. '+$old
Check 'go them phia truoc -> doan doi vi tri' ([DW]::Near($old,8,$d,$cur2) -ceq ($d+'@18'))
# Nguoi dung xoa doan nhap, phia truoc con cau gan giong: khong duoc thay nham cau do.
$d3='Gửi báo cáo cho anh Nam nha.'; $old3='Gửi báo cáo cho anh Nam nhé. '+$d3
$cur3='Gửi báo cáo cho anh Nam nhé. '
Check 'xoa doan nhap, cau truoc gan giong -> KHONG thay nham' ($null -eq [DW]::Near($old3,29,$d3,$cur3))
Check '  (ban cu quet ca o se khop nham cau truoc)' ($null -ne [DW]::Full($d3,$cur3))
# Sua nhe ben trong doan nhap: khop mo trong vung van tim ra, ban exact thi khong.
$d4='Hôm nay mình đi họp lúc chín giờ sáng.'; $old4='Mở đầu. '+$d4+' Kết.'
$cur4='Mở đầu. Hôm nay mình đi họp lúc mười giờ sáng. Kết.'
Check 'sua nhe trong doan -> khop mo trong vung' ([DW]::Near($old4,8,$d4,$cur4) -ceq 'Hôm nay mình đi họp lúc mười giờ sáng.@8')
Check 'sua nhe trong doan -> exactOnly khong khop (= draft-edited)' ($null -eq [DW]::NearExact($old4,8,$d4,$cur4))
# Sua trong doan + cau gan giong o xa phia sau: chi xet vung quanh doan.
$cur5=$cur4+' Sau đó: Hôm nay mình đi họp lúc chín giờ sáng!'
Check 'cau gan giong o xa phia sau khong lam lech' ([DW]::Near($old4,8,$d4,$cur5) -ceq 'Hôm nay mình đi họp lúc mười giờ sáng.@8')
# Sua qua nhieu: khong khop (backend hien the review, khong tu thay).
$cur6='Mở đầu. Chiều mai họp online nhé. Kết.'
Check 'sua qua nhieu -> khong khop' ($null -eq [DW]::Near($old4,8,$d4,$cur6))
# Khong co vi tri ghim (ban cu): roi ve quet ca o nhu truoc.
Check 'pos=-1 -> nhu FindDraftSpan cu' ([DW]::Near($old,-1,$d,$old) -ceq ($d+'@8'))
# Vung cua DraftWindow.
$lo=0;$hi=0; [DW]::DraftWindow($old,8,$d.Length,$cur,[ref]$lo,[ref]$hi)
Check "DraftWindow go them phia sau -> [$lo,$hi] bao dung doan" ($lo -le 8 -and $hi -ge 8+$d.Length -and $hi -le 8+$d.Length+1)
Write-Output "$pass/$($pass+$fail)"
if($fail){ exit 1 }