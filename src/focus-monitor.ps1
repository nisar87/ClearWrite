$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$null = Add-Type -AssemblyName UIAutomationClient
$null = Add-Type -AssemblyName UIAutomationTypes
. (Join-Path $PSScriptRoot 'native-types.ps1')
Import-ClearWriteTypes 'focus-native' @('focus-native.cs') @()
$physicalPixels = [ClearWriteFocusNative]::UsePhysicalPixels()

$panelHandle = [long]0
try { $panelHandle = [long]$env:CLEARWRITE_PANEL_HWND } catch { $panelHandle = [long]0 }
$panelProbe = $panelHandle -ne 0
$lastPanelState = ''
$lastPayloadKey = ''
$lastPayloadText = $null
$lastHeartbeat = [DateTime]::MinValue
Add-Type -AssemblyName WindowsBase -ErrorAction Stop
Add-Type -AssemblyName Accessibility -ErrorAction Stop
$readerReferences = @(
  ([System.Windows.Automation.AutomationElement].Assembly.Location)
  ([System.Windows.Automation.AutomationIdentifier].Assembly.Location)
  ([System.Windows.Rect].Assembly.Location)
  ([Accessibility.IAccessible].Assembly.Location)
)
$nativeInterop = Join-Path (Split-Path $PSScriptRoot -Parent) 'assets/windows/Interop.UIAutomationClient.dll'
$nativeProcess = $null
if (Test-Path -LiteralPath $nativeInterop) {
  try {
    $interopManifest = Get-Content -Raw (Join-Path (Split-Path $PSScriptRoot -Parent) 'assets/windows/manifest.json') | ConvertFrom-Json
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { $digest = [BitConverter]::ToString($hasher.ComputeHash([IO.File]::ReadAllBytes($nativeInterop))).Replace('-', '').ToLowerInvariant() }
    finally { $hasher.Dispose() }
    if ($digest -ne $interopManifest.sha256) { throw 'Native interop checksum mismatch.' }
    # UIA2's provider registrations affect UIA3 in the same process. Keep the
    # modern client in its own persistent, hidden child with private stdio IPC.
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = Join-Path $PSHOME 'powershell.exe'
    $start.Arguments = '-NoLogo -NoProfile -NonInteractive -Mta -ExecutionPolicy Bypass -File "' + (Join-Path $PSScriptRoot 'native-focus-monitor.ps1') + '"'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $nativeProcess = New-Object Diagnostics.Process
    $nativeProcess.StartInfo = $start
    $null = $nativeProcess.Start()
    # Both processes get ready at the same time.
    Import-ClearWriteTypes 'editor-reader' @('editor-reader.cs') $readerReferences
    $ready = $nativeProcess.StandardOutput.ReadLine()
    if ($env:CLEARWRITE_READER_VALIDATE -eq '1') {
      if ($ready -ne 'ok') { throw 'Native reader validation failed.' }
    } else {
      if ($ready -ne 'ready') { throw 'Native reader did not become ready.' }
      $callback = {
        param([long]$window, [string]$appName, [string[]]$exclusions)
        try {
          if ($nativeProcess.HasExited) { return $null }
          $nativeProcess.StandardInput.WriteLine((@{ window = $window; appName = $appName; excluded = $exclusions } | ConvertTo-Json -Compress))
          $line = $nativeProcess.StandardOutput.ReadLine()
          if (-not $line -or $line -eq 'null') { return $null }
          $response = $line | ConvertFrom-Json
          $result = New-Object 'System.Collections.Generic.Dictionary[string,object]'
          foreach ($property in $response.PSObject.Properties) { $result[$property.Name] = $property.Value }
          return $result
        } catch { return $null }
      }.GetNewClosure()
      [ClearWriteEditorReader]::NativeFallback = [ClearWriteEditorReader+NativeReader]$callback
    }
  } catch {
    if ($env:CLEARWRITE_READER_VALIDATE -eq '1') { throw }
    if ($nativeProcess -and -not $nativeProcess.HasExited) { $nativeProcess.Kill() }
    $nativeProcess = $null
    [Console]::Error.WriteLine('Native accessibility fallback could not be loaded.')
  }
}
if (-not ('ClearWriteEditorReader' -as [type])) { Import-ClearWriteTypes 'editor-reader' @('editor-reader.cs') $readerReferences }
if ($env:CLEARWRITE_READER_VALIDATE -eq '1') { 'ok'; exit }
if ($env:CLEARWRITE_READER_IPC_VALIDATE -eq '1') {
  if ($null -eq [ClearWriteEditorReader]::NativeFallback) { throw 'Native IPC callback unavailable.' }
  $result = [ClearWriteEditorReader]::NativeFallback.Invoke(0, 'fixture', [string[]]@())
  if ($null -ne $result) { throw 'Invalid-window request returned content.' }
  $nativeProcess.StandardInput.Close()
  if (-not $nativeProcess.WaitForExit(3000)) { $nativeProcess.Kill(); throw 'Native worker did not exit on parent pipe closure.' }
  if ($nativeProcess.ExitCode -ne 0) { throw 'Native worker failed during IPC validation.' }
  'ok'
  exit
}
$excludedProcesses = @('cmd', 'powershell', 'pwsh', 'windowsterminal', 'wt', 'regedit')
$excludedProcesses += @('mstsc', 'msrdc', 'vmconnect', 'vmware', 'vmware-remotemks', 'virtualboxvm', 'wfica32', 'cdviewer', 'anydesk', 'teamviewer', 'vncviewer', 'tvnviewer')
try {
  $configuredExclusions = ConvertFrom-Json -InputObject $env:CLEARWRITE_EXCLUDED_PROCESSES
  if ($configuredExclusions -is [System.Array]) { $excludedProcesses += @($configuredExclusions | ForEach-Object { ([string]$_).ToLowerInvariant() }) }
} catch { }
$excludedProcesses = @($excludedProcesses | Select-Object -Unique)
$allowedProcesses = @()
$restrictToAllowed = $env:CLEARWRITE_RESTRICT_TO_ALLOWED -eq 'true'
try {
  $configuredAllowed = ConvertFrom-Json -InputObject $env:CLEARWRITE_ALLOWED_PROCESSES
  if ($configuredAllowed -is [System.Array]) { $allowedProcesses = @($configuredAllowed | ForEach-Object { ([string]$_).ToLowerInvariant() }) }
} catch { }

function Send-Payload($payload) {
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}
while ($true) {
  if ($nativeProcess -and $nativeProcess.HasExited) { exit 1 }
  if ($lastHeartbeat -eq [DateTime]::MinValue) { Send-Payload @{ reason = 'readerReady' } }
  if (([DateTime]::UtcNow - $lastHeartbeat).TotalSeconds -ge 1) {
    Send-Payload @{ reason = 'heartbeat' }
    $lastHeartbeat = [DateTime]::UtcNow
  }
  if ($panelProbe) {
    try {
      $panelState = [ClearWritePanelNative]::State($panelHandle)
      if ($panelState -ne $lastPanelState) {
        $lastPanelState = $panelState
        if ($panelState -eq 'gone') { Send-Payload @{ reason = 'panelZ'; gone = $true } }
        else {
          Send-Payload @{ reason = 'panelZ'; visible = ($panelState.Substring(0, 1) -eq '1'); topmost = ($panelState.Substring(1, 1) -eq '1'); foregroundTopmost = ($panelState.Substring(2, 1) -eq '1'); covered = ($panelState.Substring(3, 1) -eq '1') }
        }
      }
    } catch { }
  }
  try {
    $payload = [ClearWriteEditorReader]::Read([ClearWriteFocusNative]::ForegroundHandle(), [int]$env:CLEARWRITE_PID, [string[]]$excludedProcesses, [string[]]$allowedProcesses, $restrictToAllowed)
    if ($payload.reason -eq 'self') { $payload.reason = 'appDetected' }
    $payload.coords = $(if ($physicalPixels) { 'physical' } else { 'logical' })
    $payloadKey = "$($payload.active)|$($payload.key)|$($payload.reason)|$($payload.processName)|$($payload.x),$($payload.y),$($payload.width),$($payload.height)"
    if ($payloadKey -cne $lastPayloadKey -or $payload.text -cne $lastPayloadText) {
      Send-Payload $payload
      $lastPayloadKey = $payloadKey
      $lastPayloadText = $payload.text
    }
  } catch { Send-Payload @{ active = $false; reason = 'providerError' } }
  Start-Sleep -Milliseconds 150
}
