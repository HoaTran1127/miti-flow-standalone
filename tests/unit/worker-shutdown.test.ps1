$ErrorActionPreference='Stop'
$text=Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
$src=$text.Split([string[]]@("$([char]36)src = @'"),[StringSplitOptions]::None)[1].Split([string[]]@("'@"),[StringSplitOptions]::None)[0]
# Exercise real STA message loops without installing system hooks or sending input.
$src=$src.Replace('var hook = SetWindowsHookEx(13, TabHook, GetModuleHandle(null), 0);','var hook = new IntPtr(1);')
$src=$src.Replace('SetWindowsHookEx(14, LocalPointerHook, GetModuleHandle(null), 0)', 'new IntPtr(2)')
$src=$src.Replace('SetWinEventHook(0x8005, 0x8005, IntPtr.Zero, LocalFocusHook, 0, 0, 0)', 'new IntPtr(3)')
$src=$src.Replace('static void StartTabHook()', 'public static int removed; public static void StartTabHook()')
$src=$src.Replace('UnhookWindowsHookEx(hook);','removed |= 1;').Replace('UnhookWindowsHookEx(pointer);','removed |= 2;').Replace('UnhookWinEvent(focus);','removed |= 4;')
$start=$src.IndexOf('public static void StartTabHook()')
$end=$src.IndexOf('static Dictionary<string, object> InlineTabRaw', $start)
if($start -lt 0 -or $src.Substring($start,$end-$start) -match 'SetWindowsHookEx|SetWinEventHook|UnhookWindowsHookEx|UnhookWinEvent'){throw 'Hook isolation failed'}
Add-Type -TypeDefinition $src -ReferencedAssemblies 'System.Windows.Forms','UIAutomationClient','UIAutomationTypes','WindowsBase','System.Core','System.Drawing' -ErrorAction Stop
$b=[Reflection.BindingFlags]'Static,NonPublic'
$worker=[MitPin.W]
$worker::StartTabHook()
if(!$worker.GetField('tabReady',$b).GetValue($null).WaitOne(1500)){throw 'hook loop failed'}
# Message-only window, no clipboard reads/writes or listener registration.
if(!$worker.GetMethod('ClipStart',$b).Invoke($null,@())){throw 'clipboard host unavailable'}
Start-Sleep -Milliseconds 120
$timer=[Diagnostics.Stopwatch]::StartNew()
if(!$worker::ShutdownWorker(2600)){throw 'worker shutdown timed out'}
if($worker::removed -ne 7){throw 'hook cleanup skipped'}
foreach($name in 'tabThread','clipThread'){if($worker.GetField($name,$b).GetValue($null).IsAlive){throw "$name still active"}}
"PASS hooks released and STA loops ended in $($timer.ElapsedMilliseconds) ms"
