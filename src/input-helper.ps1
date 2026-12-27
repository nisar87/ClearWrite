# Starts ClearWrite's long-running keyboard/clipboard helper (src/input-helper.cs). The C# is
# compiled once per app session instead of once per action. Runs in an MTA, like the focus reader.
# With -Uia3 it works on editors only Windows' newer UI Automation client can see.
param([switch]$Uia3)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName WindowsBase
. (Join-Path $PSScriptRoot 'native-types.ps1')
if ($Uia3) {
  $interop = Join-Path (Split-Path $PSScriptRoot -Parent) 'assets/windows/Interop.UIAutomationClient.dll'
  $manifest = Get-Content -Raw (Join-Path (Split-Path $interop -Parent) 'manifest.json') | ConvertFrom-Json
  $hasher = [Security.Cryptography.SHA256]::Create()
  try { $digest = [BitConverter]::ToString($hasher.ComputeHash([IO.File]::ReadAllBytes($interop))).Replace('-', '').ToLowerInvariant() } finally { $hasher.Dispose() }
  if ($digest -ne $manifest.sha256) { throw 'Native interop checksum mismatch.' }
  Add-Type -Path $interop
  Import-ClearWriteTypes 'input-helper-uia3' @('input-helper.cs', 'input-helper-uia3.cs') @(([System.Windows.Rect].Assembly.Location), $interop, 'System.dll') -Uia3
  if ($env:CLEARWRITE_COMPILE_NATIVE -eq '1') { 'ok'; exit }
  [ClearWriteInputHost]::Run()
  exit
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$references = @(
  ([System.Windows.Automation.AutomationElement].Assembly.Location)
  ([System.Windows.Automation.AutomationIdentifier].Assembly.Location)
  ([System.Windows.Rect].Assembly.Location)
  'System.dll'
)
Import-ClearWriteTypes 'input-helper' @('input-helper.cs') $references
if ($env:CLEARWRITE_COMPILE_NATIVE -eq '1') { 'ok'; exit }
[ClearWriteInputHost]::Run()
