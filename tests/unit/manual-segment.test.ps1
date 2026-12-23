# [MUSE-LATENCY-SEGMENT] Space x2 chi gui doan moi quanh con tro (<= 1800 ky tu) + ngu canh <= 2 cau / 240 ky tu.
# Thuan chuoi: bien dich khoi MANUAL_SEGMENT + SegTrim/SegmentPlan/FindDraftSpan cua pin_worker.ps1.
# Khong UIA, khong cua so, khong phim, khong clipboard.
$ErrorActionPreference='Stop'
$text=Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
function Cut($from,$to){ $a=$text.IndexOf($from); $b=$text.IndexOf($to,$a+1); if($a -lt 0 -or $b -lt 0){ Write-Output "FAIL cannot find $from"; exit 1 }; $text.Substring($a,$b-$a) }
$anchor=Cut 'class ReviewAnchor {' "`n"
$span=Cut 'static int SpanEditDist(' 'static string ReviewValue(AutomationElement el)'
$plan=Cut 'static string SegTrim(' 'static bool WaitTypingIdle('
$block=Cut '// >>> MANUAL_SEGMENT' '// <<< MANUAL_SEGMENT'
$src="using System;`nusing System.Collections.Generic;`npublic class AutomationElement {}`npublic static class MS {`n" + $anchor + "`n" + $span + "`n" + $plan + "`n" + $block + @"
 public static string B(string v,int caret,int baseEnd){ int s,l; string b; string k=ManualSegmentBounds(v,caret,baseEnd,out s,out l,out b); return k+"|"+s+"|"+l+"|"+b; }
 public static string Seg(string v,int caret,int baseEnd){ int s,l; string b; string k=ManualSegmentBounds(v,caret,baseEnd,out s,out l,out b); return l>0?v.Substring(s,l):""; }
 public static string Ctx(string v,int caret,int baseEnd){ int s,l; string b; ManualSegmentBounds(v,caret,baseEnd,out s,out l,out b); return b; }
 public static string Kind(string v,int caret,int baseEnd){ int s,l; string b; return ManualSegmentBounds(v,caret,baseEnd,out s,out l,out b); }
 public static int Find(string v,int end,string ctx){ return ManualBaselineFind(v,end,ctx); }
 public static string BaseCtx(string v,int end){ return ManualBaseCtx(v,end); }
 public static string Plan(string cur,string seg,int segAt,string segCtx,string rep){ int cs,ol,f; string nc,exp,why; bool ok=ManualPlan(cur,seg,segAt,segCtx,rep,out cs,out ol,out nc,out exp,out why,out f); return ok?("ok|"+f+"|"+exp):(why+"|"+f); }
 public static int NewEnd(string cur,string seg,int segAt,string segCtx,string rep){ int cs,ol,f; string nc,exp,why; if(!ManualPlan(cur,seg,segAt,segCtx,rep,out cs,out ol,out nc,out exp,out why,out f)) return -1; return f+SegTrim(seg).Length-ol+nc.Length; }
 public static string Expected(string cur,string seg,int segAt,string segCtx,string rep){ int cs,ol,f; string nc,exp,why; return ManualPlan(cur,seg,segAt,segCtx,rep,out cs,out ol,out nc,out exp,out why,out f)?exp:null; }
 public static string VK(string actual,string expected,string before){ return VerifyKind(actual,expected,before); }
}
"@
Add-Type -TypeDefinition $src -IgnoreWarnings
$pass=0;$fail=0
function Check($name,$ok){ if($ok){$script:pass++;Write-Output "OK   $name"}else{$script:fail++;Write-Output "FAIL $name"} }

# Van ban cu dai ~10 000 ky tu, khong xuong dong.
$sb=New-Object Text.StringBuilder
$i=0; while($sb.Length -lt 10000){ $i++; [void]$sb.Append("Câu cũ số $i đã có sẵn trong ô từ trước. ") }
$old=$sb.ToString()+'Câu cuối cùng của phần cũ là duy nhất. '
$new='Đoạn mới gõ sau cùng chưa sửa dấu'
$v1=$old+$new

# 1. Caret cuoi, khong moc: <= 1800 ky tu, bat dau o dau cau, ket thuc o doan moi.
$s=[MS]::Seg($v1,$v1.Length,-1)
Check 'o 10 000 ky tu, caret cuoi -> doan <= 1800' ($s.Length -le 1800 -and $s.Length -gt 0)
Check '  doan ket thuc bang chu moi go' ($s.EndsWith($new))
Check '  doan bat dau o dau cau (khong cat giua tu)' ($s.StartsWith('Câu cũ số'))
Check '  kind = caret' ([MS]::Kind($v1,$v1.Length,-1) -eq 'caret')

# 2. Co moc baseline (doan cu da sua): chi lay phan duoi moi.
$ctx=[MS]::BaseCtx($v1,$old.Length)
$be=[MS]::Find($v1,$old.Length,$ctx)
Check 'baseline khop dung vi tri' ($be -eq $old.Length)
Check 'co baseline -> chi doan moi, khong lan van cu' ([MS]::Seg($v1,$v1.Length,$be) -ceq $new)
Check '  kind = baseline' ([MS]::Kind($v1,$v1.Length,$be) -eq 'baseline')
# Nguoi dung chen chu o dau o: moc tim lai theo 16 ky tu ngu canh.
$v1b='Thêm một câu ở đầu. '+$v1
$be2=[MS]::Find($v1b,$old.Length,$ctx)
Check 'chen chu phia truoc -> moc doi theo' ($be2 -eq $old.Length+20 -and [MS]::Seg($v1b,$v1b.Length,$be2) -ceq $new)
# Ngu canh moc khong con -> khong dung moc.
Check 'moc khong con khop -> -1' ([MS]::Find('Hoàn toàn khác rồi, không còn câu cũ.',$old.Length,$ctx) -eq -1)

# 3. Caret giua o (doan dai > 1800 nho doan truoc).
$pre=('Đoạn trước rất dài. '*120)+"`n"
$line='Câu một xong rồi. Câu hai đang gõ dở ở giữa nhé. Câu ba phía sau.'
$v3=$pre+$line
$caret=$pre.Length+$line.IndexOf('đang')+2
Check 'caret giua dong -> lay tron dong' ([MS]::Seg($v3,$caret,-1) -ceq $line)
$caret2=$pre.Length+$line.IndexOf('Câu hai')-1
Check 'caret ngay sau cau da xong -> lay tron dong' ([MS]::Seg($v3,$caret2,-1) -ceq $line)

# 4. O nhieu dong, caret cuoi dong cuoi -> chi dong cuoi.
$v4=$pre+"Dòng hai đã có.`nDòng ba mới gõ chưa sửa"
Check 'nhieu dong -> chi dong chua caret' ([MS]::Seg($v4,$v4.Length,-1) -ceq 'Dòng ba mới gõ chưa sửa')
# Caret tren dong trong (vua Enter) -> dong khong trong ngay tren.
$v4b=$v4+"`n`n"
Check 'caret tren dong trong -> dong ngay tren' ([MS]::Seg($v4b,$v4b.Length,-1) -ceq 'Dòng ba mới gõ chưa sửa')

# 5. Khong doc duoc caret (R1): duoi o <= 1800, cat o dau cau, KHONG BAO GIO ca o dai.
$k5=[MS]::Kind($v1,-1,-1); $s5=[MS]::Seg($v1,-1,-1)
Check 'caret -1 -> tail-fallback' ($k5 -eq 'tail-fallback')
Check '  <= 1800, ket thuc o cuoi o, khong ca o' ($s5.Length -le 1800 -and $s5.EndsWith($new) -and $s5.Length -lt $v1.Length)
Check '  bat dau o dau cau' ($s5.StartsWith('Câu cũ số'))
Check 'caret -1 + baseline -> chi duoi sau moc' ([MS]::Seg($v1,-1,$be) -ceq $new -and [MS]::Kind($v1,-1,$be) -eq 'tail-fallback')
# Mot cau rat dai khong co dau cau: cat o dau tu.
$noPunct=('chữ '*800).Trim()
$s5b=[MS]::Seg($noPunct,-1,-1)
Check 'khong dau cau -> cat o dau tu, <= 1800' ($s5b.Length -le 1800 -and $s5b.StartsWith('chữ'))

# 6. Khong co gi moi sau moc.
Check 'baseline o cuoi -> nothing-new' ([MS]::Kind($old,$old.Length,$old.TrimEnd().Length) -eq 'nothing-new')
Check 'baseline o cuoi, caret -1 -> nothing-new' ([MS]::Kind($old,-1,$old.TrimEnd().Length) -eq 'nothing-new')

# 7. Ranh cau tieng Viet (… ! ? ngoac kep) va ngu canh <= 2 cau / 240 ky tu, mot dong.
$v7=$pre+'Một câu rất cũ. Xong rồi… Giờ làm tiếp nhé! "Anh đến chưa?" Câu mới cần sửa'
$c7=[MS]::Ctx($v7,$v7.Length,$v7.IndexOf('Câu mới cần sửa'))
Check 'ngu canh = 2 cau ngay truoc' ($c7 -ceq 'Giờ làm tiếp nhé! "Anh đến chưa?"')
$be7=$v7.IndexOf('Câu mới cần sửa')
Check '  doan = cau moi' ([MS]::Seg($v7,$v7.Length,$be7) -ceq 'Câu mới cần sửa')
$c7b=[MS]::Ctx($v1,$v1.Length,$be)
Check 'ngu canh <= 240 ky tu, khong xuong dong' ($c7b.Length -le 240 -and $c7b.Length -gt 0 -and $c7b.IndexOf("`n") -lt 0)
Check 'ngu canh khong lan vao doan' (-not $c7b.Contains($new))

# 8. O ngan <= 1800: doan = ca o (giu hanh vi cu).
$v8="  Mình chua kiêm tra xogn  "
Check 'o ngan -> ca o (trim)' ([MS]::Seg($v8,$v8.Length,-1) -ceq 'Mình chua kiêm tra xogn')
Check 'o ngan, caret -1 -> ca o' ([MS]::Seg($v8,-1,-1) -ceq 'Mình chua kiêm tra xogn')
Check 'o trong -> empty' ([MS]::Kind("   ",-1,-1) -eq 'empty')
# NBSP / dong ao Chromium cuoi o.
$v8b=$pre+"Chữ mới`u{00a0}có NBSP`n"
Check 'NBSP + dong ao cuoi -> doan dung' ([MS]::Seg($v8b,$v8b.Length,-1) -ceq "Chữ mới`u{00a0}có NBSP")

# 8b. [MANUAL-TAIL-SPACES] O dai, con tro o CUOI sau khoang trang kep / dau cau: khong bao gio ra 0 ky tu.
$v8c=$pre+'Câu mới có lỗi chính tả sửa   .   '
$s8c=[MS]::Seg($v8c,$v8c.Length,-1)
Check 'duoi co khoang trang kep -> doan khac rong' ($s8c.Length -gt 0 -and $s8c.Length -le 1800)
Check '  doan giu chu truoc dau cham' ($s8c.EndsWith('sửa   .') -and $s8c.Contains('lỗi chính tả'))
$s8d=[MS]::Seg($v8c,-1,-1)
Check 'caret -1 + khoang trang kep -> van khac rong' ($s8d.Length -gt 0 -and $s8d.EndsWith('sửa   .'))
$v8e=$old+'Đoạn mới gõ sau cùng chưa sửa dấu   '
$s8e=[MS]::Seg($v8e,$v8e.Length,-1)
Check 'o ~10k ky tu, duoi chi toan khoang trang -> khong rong' ($s8e.Length -gt 0 -and $s8e.EndsWith('chưa sửa dấu'))
Check '  doan <= 1800 va khong nuot ca o' ($s8e.Length -le 1800 -and $s8e.Length -lt $v8e.Length)

# 9. Thay doan (ManualPlan/SegmentPlan): chi doi doan, giu van cu + phan go them.
$seg=[MS]::Seg($v1,$v1.Length,$be)
$segAt=$v1.Length-$seg.Length
$segCtx=[MS]::BaseCtx($v1,$segAt)
$typed=$v1+' và gõ thêm'
$exp=[MS]::Expected($typed,$seg,$segAt,$segCtx,'Đoạn mới gõ sau cùng chưa sửa dấu.')
Check 'thay doan trong o dai -> giu van cu + phan go them' ($exp -ceq ($old+'Đoạn mới gõ sau cùng chưa sửa dấu. và gõ thêm'))
# Cau lap lai: phan biet bang 16 ky tu truoc doan.
$rep='Mở đầu A. Lặp lại câu này. Giữa B. Lặp lại câu này.'
$at2=$rep.LastIndexOf('Lặp lại câu này.')
$p=[MS]::Plan($rep,'Lặp lại câu này.',$at2,[MS]::BaseCtx($rep,$at2),'Lặp lại câu này nhé.')
Check 'doan lap lai -> chon dung lan xuat hien' ($p -ceq ('ok|'+$at2+'|Mở đầu A. Lặp lại câu này. Giữa B. Lặp lại câu này nhé.'))
Check 'doan lap lai, ngu canh khong khop -> tu choi' (([MS]::Plan($rep,'Lặp lại câu này.',$at2,'không khớp gì cả','Lặp lại câu này nhé.')) -like 'segment-ambiguous|*')
Check 'nguoi dung sua trong doan -> segment-edited' (([MS]::Plan(($old+'Đoạn mới gõ sau cũng chưa sửa dấu'),$seg,$segAt,$segCtx,'x')) -like 'segment-edited|*')

# 10. Moc sau khi thay: lan bam ke tiep khong gui lai doan da sua (R2 phia worker: chi khi backend commit).
$fixed='Đoạn mới gõ sau cùng chưa sửa dấu.'
$exp10=[MS]::Expected($v1,$seg,$segAt,$segCtx,$fixed)
$ne=[MS]::NewEnd($v1,$seg,$segAt,$segCtx,$fixed)
$ctx10=[MS]::BaseCtx($exp10,$ne)
Check 'moc sau khi thay = cuoi doan da sua' ($ne -eq $exp10.Length -and [MS]::Find($exp10,$ne,$ctx10) -eq $ne)
Check '  bam lai ngay -> nothing-new' ([MS]::Kind($exp10,$exp10.Length,[MS]::Find($exp10,$ne,$ctx10)) -eq 'nothing-new')
$more=$exp10+' Câu tiếp theo vừa gõ'
Check '  go them -> chi cau moi' ([MS]::Seg($more,$more.Length,[MS]::Find($more,$ne,$ctx10)) -ceq 'Câu tiếp theo vừa gõ')

# 11. [MUSE-STALL-FIX] Phan loai chu doc lai sau khi dan (VerifyKind): chi exact/loose moi la "da thay".
$want='Bản sửa đúng chính tả của đoạn này.'
$before='Bản sua dung chinh ta cua doan nay.'
$multi="Dòng một`nDòng hai."
Check 'VK: giong y nguyen -> exact' ([MS]::VK($want,$want,$before) -eq 'exact')
Check 'VK: CRLF <-> LF -> exact (chuan hoa xuong dong)' ([MS]::VK(($multi -replace "`n","`r`n"),$multi,$before) -eq 'exact')
Check 'VK: khoang trang thua -> loose' ([MS]::VK(($want -replace ' ','  '),$want,$before) -eq 'loose')
Check 'VK: o Electron doi " " <-> newline cung tung tu -> loose' ([MS]::VK(($want -replace ' ',"`n"),$want,$before) -eq 'loose')
Check 'VK: o van y nguyen ban truoc (paste chua toi) -> unchanged' ([MS]::VK($before,$want,$before) -eq 'unchanged')
Check 'VK: doi MOT chu that -> changed (khong bao gio nhan)' ([MS]::VK('Bản sửa sai chính tả của đoạn này.',$want,$before) -eq 'changed')
Check 'VK: doc lai ngan bat thuong 8/88 -> changed' ([MS]::VK('Bản sửa',$want,$before) -eq 'changed')
Check 'VK: null -> unknown' ([MS]::VK([NullString]::Value,$want,$before) -eq 'unknown')

Write-Output "$pass/$($pass+$fail)"
if($fail){ exit 1 }
