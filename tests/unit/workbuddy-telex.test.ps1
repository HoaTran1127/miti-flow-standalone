$ErrorActionPreference='Stop'
$text=Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
$src=$text.Split([string[]]@("$([char]36)src = @'"),[StringSplitOptions]::None)[1].Split([string[]]@("'@"),[StringSplitOptions]::None)[0]
Add-Type -TypeDefinition $src -ReferencedAssemblies 'System.Windows.Forms','UIAutomationClient','UIAutomationTypes','WindowsBase','System.Core','System.Drawing' -ErrorAction Stop
$method=[MitPin.W].GetMethod('WorkBuddyFieldOk',[Reflection.BindingFlags]'Static,NonPublic')
function Assert-Field($role,$state,$label,$helpText,$expected) {
    if($method.Invoke($null,@([int]$role,[int]$state,[string]$label,[string]$helpText)) -ne $expected){throw "Wrong field decision $role $state"}
}
Assert-Field 42 0x100004 'Message' '' $true
foreach($flag in 1,0x40,0x8000,0x10000,0x20000000){Assert-Field 42 (0x100004 -bor $flag) '' '' $false}
Assert-Field 42 4 '' '' $false
Assert-Field 42 0x100000 '' '' $false
Assert-Field 43 0x100004 '' '' $false
Assert-Field 42 0x100004 'Password' '' $false
Assert-Field 42 0x100004 '' 'OTP' $false
foreach($case in @(@('tieengs','tiếng'),@('Vieetj','Việt'),@('dduwowcj','được'))) {
    $engine=New-Object 'MitPin.W+LocalTelex'
    foreach($key in $case[0].ToCharArray()){ $null=$engine.Push($key) }
    if($engine.Word -cne $case[1]){throw "Telex: $($engine.Word)"}
}
'PASS WorkBuddy MSAA and Telex'
