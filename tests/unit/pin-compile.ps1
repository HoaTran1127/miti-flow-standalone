# Compile the C# source of pin_worker.ps1 into a temp DLL (Windows PowerShell 5.1), like the worker does at start.
# Only checks that it builds; does not load UIA, windows, keys or the clipboard.
$ErrorActionPreference = 'Stop'
$t = Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw -Encoding UTF8
$a = $t.IndexOf("`$src = @'") + 9
$b = $t.IndexOf("`n'@", $a)
if ($a -lt 9 -or $b -lt 0) { Write-Output 'COMPILE FAIL cannot locate $src here-string'; exit 1 }
$src = $t.Substring($a, $b - $a)
$out = Join-Path $env:TEMP ('mitpin-check-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.dll')
try {
  Add-Type -TypeDefinition $src -ReferencedAssemblies 'System.Windows.Forms', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase', 'System.Core', 'System.Drawing' -OutputAssembly $out -OutputType Library
  Write-Output 'COMPILE OK'
} catch {
  Write-Output ('COMPILE FAIL ' + $_.Exception.Message)
  exit 1
} finally { Remove-Item $out -ErrorAction SilentlyContinue }
