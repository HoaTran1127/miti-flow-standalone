# Exercise the real C# filter, renderer and native ULW resource path. No Show, input, clipboard or network.
$ErrorActionPreference = 'Stop'
$source = Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
$a = $source.IndexOf("`$src = @'") + 9
$b = $source.IndexOf("`n'@", $a)
Add-Type -TypeDefinition $source.Substring($a,$b-$a) -ReferencedAssemblies System.Windows.Forms,System.Drawing,UIAutomationClient,UIAutomationTypes,WindowsBase,System.Core
$w = [MitPin.W]
$flags = [Reflection.BindingFlags]'NonPublic,Public,Static,Instance'
function Call($type,$name,$obj,$values) { $type.GetMethod($name,$flags).Invoke($obj,$values) }
function NewPrivate($type) { [Activator]::CreateInstance($type,$true) }
function SetField($type,$obj,$name,$value) { $type.GetField($name,$flags).SetValue($obj,$value) }
$pass=0; $fail=0
function Check($name,$ok) { if($ok){$script:pass++;"OK $name"}else{$script:fail++;"FAIL $name"} }
function Rect($x,$y,$width,$height) { New-Object Windows.Rect($x,$y,$width,$height) }
function FilterRects($rects,$vp,$lh) { ,(Call $w 'ShimmerFilter' $null @([Windows.Rect[]]$rects,$vp,[double]$lh)) }
$vp=Rect 100 100 300 180
$good=[Windows.Rect[]]@((Rect 110 110 170 20),(Rect 110 134 95 20))
Check 'A: two actual lines, preserve end before caret' ((FilterRects $good $vp 20).Length -eq 2)
$clipped=FilterRects @((Rect 90 90 100 30)) $vp 20
Check 'clip all four edges to viewport' ($clipped.Length -eq 1 -and $clipped[0].Left -eq 100 -and $clipped[0].Top -eq 100 -and $clipped[0].Width -eq 90 -and $clipped[0].Height -eq 20)
Check 'B: empty list' ((FilterRects @() $vp 20).Length -eq 0)
Check 'B: fake full input rectangle' ((FilterRects @($vp) $vp 20).Length -eq 0)
Check 'B: provider also fakes caret/character height' ((FilterRects @($vp) $vp 180).Length -eq 0)
Check 'B: > 2.2 line heights (before clipping)' ((FilterRects @((Rect 110 80 100 45)) $vp 20).Length -eq 0)
Check 'B: offscreen / wrong DPI coordinate space' ((FilterRects @((Rect 900 500 100 20)) $vp 20).Length -eq 0)
Check 'B: invalid viewport' ((FilterRects $good ([Windows.Rect]::Empty) 20).Length -eq 0)
Check 'B: malformed member rejects whole list' ((FilterRects @($good[0],[Windows.Rect]::Empty) $vp 20).Length -eq 0)
Check 'B: unknown line height' ((FilterRects $good $vp 0).Length -eq 0)
Check 'boundary exactly 2.2 accepted' ((FilterRects @((Rect 110 110 100 44)) $vp 20).Length -eq 1)
foreach($tone in 'ice','champagne','aurora') {
  foreach($speed in .8,1.8,3.0) { Check "valid tone=$tone speed=$speed" (Call $w 'ShimmerOptions' $null @($true,$tone,[double]$speed)) }
}
foreach($speed in .7,3.1,1.85,([double]::NaN),([double]::PositiveInfinity)) {
  Check "invalid speed=$speed" (!(Call $w 'ShimmerOptions' $null @($true,'ice',[double]$speed)))
}
Check 'unknown tone rejected' (!(Call $w 'ShimmerOptions' $null @($true,'other',[double]1.8)))
Check 'stop at activation caret, exclude following text' ((Call $w 'ShimmerCaretLength' $null @(3,40,12)) -eq 9)
Check 'caret before segment => no request' ((Call $w 'ShimmerCaretLength' $null @(10,40,0)) -eq 0)
Check 'unknown caret preserves bounded text for B' ((Call $w 'ShimmerCaretLength' $null @(3,40,-1)) -eq 40)
Check 'password gate clippw precedes UI thread creation' ($source -match '(?s)static Dictionary<string, object> ShimmerStart.*?IsPasswordCls\(new IntPtr\(t.focus\), out late, ClipPasswordTag\).*?100, false, ClipPasswordTag.*?ShimmerPost')
Check 'rect capture hard deadline 100ms' ($source -match '100, fallback, "shimmerrect"')
Check 'no DWM blur behind' ($source -notmatch 'DwmEnableBlurBehindWindow')
# Real hidden native password field, using the same clippw overload as ShimmerStart.
$passwordForm=New-Object Windows.Forms.Form
$password=New-Object Windows.Forms.TextBox
try {
  $password.UseSystemPasswordChar=$true
  $passwordForm.Controls.Add($password)
  $pwMethod=@($w.GetMethods($flags) | Where-Object { $_.Name -eq 'IsPasswordCls' -and $_.GetParameters().Length -eq 3 })[0]
  $pwArgs=@($password.Handle,$false,'clippw')
  Check 'clippw rejects actual native password field without showing anything' ($pwMethod.Invoke($null,$pwArgs))
} finally { $password.Dispose(); $passwordForm.Dispose() }
# Execute the actual bounded UIA wrapper with a deliberately stalled rectangle provider.
Add-Type -TypeDefinition 'using System; using System.Windows; public static class ShimmerSlowProvider { public static Rect[] Rects(){ System.Threading.Thread.Sleep(450); return new[]{new Rect(1,1,20,20)}; } }' -ReferencedAssemblies WindowsBase
$provider=[Delegate]::CreateDelegate([Func[Windows.Rect[]]],[ShimmerSlowProvider].GetMethod('Rects'))
$bounded=$w.GetMethod('UiaCall',$flags).MakeGenericMethod([Windows.Rect[]])
$limit=[Diagnostics.Stopwatch]::StartNew()
$timeoutRects=$bounded.Invoke($null,@($provider,100,([Windows.Rect[]]@()),'shimmer-test-timeout'))
$limit.Stop()
Check '450ms rectangle provider yields empty fallback at ~100ms' ($timeoutRects.Length -eq 0 -and $limit.ElapsedMilliseconds -ge 90 -and $limit.ElapsedMilliseconds -lt 250)
"rectangle deadline elapsed=$($limit.ElapsedMilliseconds)ms"

$shotType=$w.GetNestedType('ShimmerShot',$flags); $prefsType=$w.GetNestedType('ShimmerPrefs',$flags); $formType=$w.GetNestedType('ShimmerForm',$flags)
$shot=NewPrivate $shotType; $prefs=NewPrivate $prefsType
$short=Call $w 'ShimmerLayout' $null @('Xin chào',[single]1,520,13)
$shortWidth=$short.GetType().GetField('width',$flags).GetValue($short)
Check 'short text never inflated to the old 240px minimum' ($shortWidth -gt 24 -and $shortWidth -lt 130)
$multiline=Call $w 'ShimmerLayout' $null @("Xin`nchào",[single]1,520,13)
Check 'explicit short lines shrink to longest visible line' ($multiline.GetType().GetField('width',$flags).GetValue($multiline) -lt $shortWidth)

foreach($dpi in 96,120,144,168,240) {
  $scale=Call $w 'ShimmerScale' $null @([uint32]$dpi)
  Check "DPI $dpi => scale $($dpi/96.0)" ([Math]::Abs($scale-$dpi/96.0) -lt .0001)
  $sample=('Chữ tiếng Việt rõ ràng, kính mờ và vệt sáng nhẹ nhàng. '*12)
  $layout=Call $w 'ShimmerLayout' $null @($sample,[single]$scale,[int][Math]::Ceiling(520*$scale),13)
  $lt=$layout.GetType(); $lines=$lt.GetField('lines',$flags).GetValue($layout)
  $lw=$lt.GetField('width',$flags).GetValue($layout); $lh=$lt.GetField('height',$flags).GetValue($layout)
  Check "DPI ${dpi}: width <= 520*scale, exactly 3 lines + ellipsis" ($lw -le [Math]::Ceiling(520*$scale) -and $lines.Length -eq 3 -and $lines[2].EndsWith('...'))
  $expectedHeight=3*[Math]::Round(1.3*13*[single]$scale)+2*[Math]::Ceiling(0.45*13*[single]$scale)
  Check "DPI ${dpi}: 13px pixel font, line-height 1.3, proportional padding" ($lh -eq $expectedHeight)
  SetField $shotType $shot 'scale' ([single]$scale)
  SetField $shotType $shot 'text' $sample
  SetField $shotType $shot 'displayLines' $lines
  $db=New-Object Drawing.Rectangle(0,0,($lw+8),($lh+8))
  $pic=Call $formType 'RenderFrame' $null @($shot,$prefs,$db,[double]0.7)
  try {
    Check "DPI ${dpi}: neutral glass remains translucent" ($pic.GetPixel(30,10).A -ge 145 -and $pic.GetPixel(30,10).A -lt 210)
    $pic.Save((Join-Path $env:TEMP ("miti-shimmer-dpi-$dpi.png")))
  } finally { $pic.Dispose() }
}
foreach($fontPx in 10..22) {
  foreach($scale in [single]1,[single]1.25,[single]1.5,[single]1.75,[single]2.5) {
    $actual=Call $w 'ShimmerPixelSize' $null @($fontPx,[single]$scale)
    Check "font $fontPx scale ${scale}: rounded physical pixels, one DPI multiplication" ($actual -eq [Math]::Round($fontPx*[single]$scale))
    $layout=Call $w 'ShimmerLayout' $null @('Xin chào',[single]$scale,20000,$fontPx)
    $lt=$layout.GetType();$width=$lt.GetField('width',$flags).GetValue($layout);$height=$lt.GetField('height',$flags).GetValue($layout)
    $font=New-Object Drawing.Font('Segoe UI',[single]$actual,[Drawing.FontStyle]::Regular,[Drawing.GraphicsUnit]::Pixel)
    $bmp=New-Object Drawing.Bitmap(1,1);$g=[Drawing.Graphics]::FromImage($bmp)
    $fmt=[Drawing.StringFormat]::GenericTypographic.Clone();$fmt.FormatFlags=$fmt.FormatFlags -bor [Drawing.StringFormatFlags]::MeasureTrailingSpaces
    $expectedWidth=[Math]::Ceiling($g.MeasureString('Xin chào',$font,[int]::MaxValue,$fmt).Width)+2*[Math]::Ceiling(0.85*$fontPx*[single]$scale)
    $expectedHeight=[Math]::Round(1.3*$fontPx*[single]$scale)+2*[Math]::Ceiling(0.45*$fontPx*[single]$scale)
    Check "font $fontPx scale ${scale}: measured width + exact scaled padding; no minimum width" ($width -eq $expectedWidth -and $height -eq $expectedHeight)
    $fmt.Dispose();$g.Dispose();$bmp.Dispose();$font.Dispose()
    $long=Call $w 'ShimmerLayout' $null @(('Câu dài tiếng Việt. '*80),[single]$scale,20000,$fontPx)
    $t=$long.GetType();Check "font $fontPx scale ${scale}: 38em max, three lines" ($t.GetField('width',$flags).GetValue($long) -le [Math]::Ceiling(38*$fontPx*[single]$scale) -and $t.GetField('lines',$flags).GetValue($long).Length -eq 3)
  }
}
foreach($pair in @(@(-10,10),@(9,10),@(23,22),@(500,22))) {
  $cfg=Call $w 'ShimmerConfigure' $null @("1|ice|1.8|$($pair[0])")
  Check "native font clamp $($pair[0]) -> $($pair[1])" ($cfg.fontPx -eq $pair[1])
}
$cfg=Call $w 'ShimmerConfigure' $null @('1|ice|1.8')
Check 'legacy three-field protocol defaults to 13px' ($cfg.fontPx -eq 13)
Check 'native malformed font rejected' (!(Call $w 'ShimmerConfigure' $null @('1|ice|1.8|oops')).ok)
SetField $shotType $shot 'scale' ([single]1)
SetField $shotType $shot 'displayLines' $null
SetField $shotType $shot 'scale' ([single]1.75)
SetField $shotType $shot 'lines' $good
SetField $shotType $shot 'text' 'Fixture text waiting for local review.'
$bounds=New-Object Drawing.Rectangle(106,106,178,52)
$bitmap=Call $formType 'RenderFrame' $null @($shot,$prefs,$bounds,[double]0.5)
try {
  Check 'buffer tightly bounds lines + 4px, not screen' ($bitmap.Width -eq 178 -and $bitmap.Height -eq 52)
  $outside=0; $inside=0
  for($y=0;$y -lt $bitmap.Height;$y++) {
    for($x=0;$x -lt $bitmap.Width;$x++) {
      $inLine=$false
      foreach($r in $good) { if($r.Contains([double]($x+$bounds.X),[double]($y+$bounds.Y))){$inLine=$true} }
      if(!$inLine -and $bitmap.GetPixel($x,$y).A -ne 0){$outside++}
      if($inLine -and $bitmap.GetPixel($x,$y).A -gt 0){$inside++}
    }
  }
  Check 'every pixel outside actual lines alpha=0, including gap and right of caret' ($outside -eq 0)
  Check 'frosted mask visible inside both lines' ($inside -gt 3000)
  SetField $prefsType $prefs 'fontPx' 22
  $fontA=Call $formType 'RenderFrame' $null @($shot,$prefs,$bounds,[double]0.5)
  try {
    $different=0
    for($ay=0;$ay -lt $bitmap.Height;$ay++){for($ax=0;$ax -lt $bitmap.Width;$ax++){if($bitmap.GetPixel($ax,$ay).ToArgb() -ne $fontA.GetPixel($ax,$ay).ToArgb()){$different++}}}
    Check 'font slider never changes A physical mask or sheen' ($different -eq 0)
  } finally {$fontA.Dispose(); SetField $prefsType $prefs 'fontPx' 13}

  $png=Join-Path $env:TEMP 'miti-shimmer-A.png'; $bitmap.Save($png); "preview-A=$png"
} finally { $bitmap.Dispose() }
SetField $shotType $shot 'scale' ([single]1)
SetField $shotType $shot 'lines' ([Windows.Rect[]]@())
$bb=New-Object Drawing.Rectangle(0,0,448,94)
$bitmap=Call $formType 'RenderFrame' $null @($shot,$prefs,$bb,[double]0.9)
try { $png=Join-Path $env:TEMP 'miti-shimmer-B.png'; $bitmap.Save($png); "preview-B=$png"; Check 'B paints compact text band' ($bitmap.GetPixel(20,20).A -gt 0) } finally { $bitmap.Dispose() }

# Neutral background and changing glyph lighting are checked on rendered pixels.
SetField $shotType $shot 'text' 'Chữ tiếng Việt đang chờ AI sửa câu.'
$images=@()
try {
  foreach($tone in 'ice','gold','violet') {
    SetField $prefsType $prefs 'tone' $tone
    $images+=,(Call $formType 'RenderFrame' $null @($shot,$prefs,$bb,[double]0.7))
  }
  $neutral=@($images | ForEach-Object { $_.GetPixel(180,10).ToArgb() })
  Check 'all tones preserve identical neutral background away from glyphs and rim' (($neutral | Select-Object -Unique).Count -eq 1)
  Check 'rounded corner has only faint external shadow, no rectangular glass fill' ($images[0].GetPixel(4,4).A -lt 30 -and $images[0].GetPixel(180,10).A -gt 145)
  $other=Call $formType 'RenderFrame' $null @($shot,$prefs,$bb,[double]1.3)
  try {
    $changed=0
    for($y=15;$y -lt 40;$y++) {for($x=15;$x -lt 420;$x++) {if($images[2].GetPixel($x,$y).ToArgb() -ne $other.GetPixel($x,$y).ToArgb()){$changed++}}}
    Write-Output "sweep changed pixels=$changed"
    Check 'sweep visibly changes glyph pixels across frames' ($changed -gt 100)
  } finally {$other.Dispose()}
} finally {foreach($pic in $images){$pic.Dispose()}}
SetField $prefsType $prefs 'tone' 'ice'

# Hidden window: real GetHbitmap/SelectObject/UpdateLayeredWindow/DeleteObject/DeleteDC path each frame.
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class ShimmerResources { [DllImport("user32.dll")] public static extern uint GetGuiResources(IntPtr p,uint flags); }'
$form=NewPrivate $formType
try {
  SetField $shotType $shot 'viewport' (Rect 100 300 600 200)
  SetField $formType $form 'shot' $shot
  SetField $shotType $shot 'invalid' 0
  SetField $prefsType $prefs 'fontPx' 10
  Call $formType 'PositionShot' $form @($prefs)
  $small=$formType.GetField('bounds',$flags).GetValue($form)
  $null=Call $w 'ShimmerConfigure' $null @('1|ice|1.8|22')
  Call $formType 'PaintFrame' $form @()
  $large=$formType.GetField('bounds',$flags).GetValue($form)
  Check 'active B reflows larger without invalidating request or restarting timer' ($large.Width -gt $small.Width -and $large.Height -gt $small.Height -and $shotType.GetField('invalid',$flags).GetValue($shot) -eq 0 -and !$formType.GetField('timer',$flags).GetValue($form).Enabled)
  $null=Call $w 'ShimmerConfigure' $null @('1|ice|1.8|13')
  SetField $prefsType $prefs 'fontPx' 13
  SetField $shotType $shot 'displayLines' $null
  SetField $formType $form 'shot' $null
  SetField $formType $form 'bounds' $bb
  $handle=$form.Handle
  for($i=0;$i -lt 20;$i++) {
    $bitmap=Call $formType 'RenderFrame' $null @($shot,$prefs,$bb,[double]($i/32.0))
    try { $uploaded=Call $formType 'UploadFrame' $form @($bitmap); if(!$uploaded){throw 'UpdateLayeredWindow failed'} } finally { $bitmap.Dispose() }
  }
  $process=[Diagnostics.Process]::GetCurrentProcess()
  $before=[ShimmerResources]::GetGuiResources($process.Handle,0)
  $watch=[Diagnostics.Stopwatch]::StartNew()
  for($i=0;$i -lt 1000;$i++) {
    $bitmap=Call $formType 'RenderFrame' $null @($shot,$prefs,$bb,[double]($i/32.0))
    try { $uploaded=Call $formType 'UploadFrame' $form @($bitmap); if(!$uploaded){throw 'UpdateLayeredWindow failed'} } finally { $bitmap.Dispose() }
  }
  $after=[ShimmerResources]::GetGuiResources($process.Handle,0)
  Check '1000 rendered + ULW frames: zero GDI handle growth' ($after -eq $before)
  "GDI before=$before after=$after; 1000 frames=$($watch.ElapsedMilliseconds)ms"
  Check 'hidden rendering never activates a timer' (!(($formType.GetField('timer',$flags).GetValue($form)).Enabled))
  $cp=$formType.GetProperty('CreateParams',$flags).GetValue($form,$null)
  Check 'layered + transparent + noactivate + topmost styles' (($cp.ExStyle -band 0x8080028) -eq 0x8080028)
  Call $formType 'End' $form @()
  Check 'End stops timer completely' (!(($formType.GetField('timer',$flags).GetValue($form)).Enabled))
  $timer=$formType.GetField('timer',$flags).GetValue($form)
  SetField $shotType $shot 'top' ([long]-1)
  foreach($event in 3,0x8005,0x8015) {
    SetField $shotType $shot 'invalid' 0
    SetField $formType $form 'shot' $shot
    $timer.Start()
    Call $formType 'OnEvent' $form @([IntPtr]::Zero,[uint32]$event,[IntPtr](-1),0,0,[uint32]0,[uint32]0)
    if($event -eq 3 -or $event -eq 0x8005) {
      Check "notification $event alone does not cancel a newly shown no-activate overlay" $timer.Enabled
      Call $formType 'TickFrame' $form @()
    }
    Check "foreground/focus/scroll event=$event stops timer" (!$timer.Enabled)
  }
  SetField $shotType $shot 'invalid' 0
  SetField $shotType $shot 'top' ([long]-1)
  SetField $formType $form 'shot' $shot
  $timer.Start()
  Call $formType 'TickFrame' $form @()
  Check 'focus mismatch hides and stops on first tick' (!$timer.Enabled -and !$form.Visible)
  SetField $w $null 'shimmerPending' $shot
  $null=Call $w 'ShimmerConfigure' $null @('0|aurora|0.8')
  Check 'disable invalidates even a pending asynchronous start' ($shotType.GetField('invalid',$flags).GetValue($shot) -eq 1)
  $cfg=$w.GetField('shimmerPrefs',$flags).GetValue($null)
  Check 'tone/speed immediately replace worker prefs' ($prefsType.GetField('tone',$flags).GetValue($cfg) -eq 'violet' -and $prefsType.GetField('seconds',$flags).GetValue($cfg) -eq .8)
  $null=Call $w 'ShimmerConfigure' $null @('1|ice|1.8')
} finally { $form.Dispose() }

# [AI-SHIMMER] Mot nhip 400 ms: vet sang quet mot luot roi dung (phase kep = 1).
$shotFlash=NewPrivate $shotType
$prefsFlash=NewPrivate $prefsType
SetField $shotType $shotFlash 'text' 'Câu đã được AI sửa xong.'
SetField $shotType $shotFlash 'scale' ([single]1)
SetField $shotType $shotFlash 'lines' ([Windows.Rect[]]@())
SetField $shotType $shotFlash 'oneShotMs' 400
$frames=@()
try {
  foreach($t in 0.1,0.2,0.5,0.9) { $frames+=,(Call $formType 'RenderFrame' $null @($shotFlash,$prefsFlash,$bb,[double]$t)) }
  $sweep=0
  for($y=0;$y -lt $bb.Height;$y++) {for($x=0;$x -lt $bb.Width;$x++) {if($frames[0].GetPixel($x,$y).ToArgb() -ne $frames[1].GetPixel($x,$y).ToArgb()){$sweep++}}}
  Check 'one-shot shimmer sweeps across its single beat' ($sweep -gt 100)
  $settled=0
  for($y=0;$y -lt $bb.Height;$y++) {for($x=0;$x -lt $bb.Width;$x++) {if($frames[2].GetPixel($x,$y).ToArgb() -ne $frames[3].GetPixel($x,$y).ToArgb()){$settled++}}}
  Check 'one-shot phase clamps after the beat (no wrap)' ($settled -eq 0)
} finally { foreach($pic in $frames){$pic.Dispose()} }
"RESULT $pass pass, $fail fail"
if($fail){exit 1}
