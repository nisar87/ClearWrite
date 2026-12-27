$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName Accessibility
$references = @(
  ([System.Windows.Automation.AutomationElement].Assembly.Location)
  ([System.Windows.Automation.AutomationIdentifier].Assembly.Location)
  ([System.Windows.Rect].Assembly.Location)
  ([Accessibility.IAccessible].Assembly.Location)
)
Add-Type -Path (Join-Path (Split-Path $PSScriptRoot -Parent) 'src/editor-reader.cs') -ReferencedAssemblies $references
$edit = [System.Windows.Automation.ControlType]::Edit
$document = [System.Windows.Automation.ControlType]::Document
$label = [System.Windows.Automation.ControlType]::Text
$group = [System.Windows.Automation.ControlType]::Group
$cases = @(
  ,@($edit, $true, $false, $true, $true)
  ,@($document, $true, $false, $true, $true)
  ,@($document, $true, $true, $true, $false)
  ,@($document, $false, $false, $true, $false)
  ,@($label, $true, $false, $true, $false)
  ,@($edit, $true, [System.Windows.Automation.AutomationElement]::NotSupported, $true, $false)
  ,@($edit, $true, [System.Windows.Automation.TextPattern]::MixedAttributeValue, $true, $false)
  ,@($edit, $true, $null, $true, $false)
  # A web editor without a role is a group; only the focused, writable one counts.
  ,@($group, $true, $false, $true, $true)
  ,@($group, $true, $false, $false, $false)
  ,@($group, $true, $true, $true, $false)
  ,@($group, $false, $false, $true, $false)
)
foreach ($case in $cases) {
  $actual = [ClearWriteEditorReader]::CanReadTextRange($case[0], $case[1], $case[2], $case[3])
  if ($actual -ne $case[4]) { throw 'Editor safety policy failed.' }
}
if (-not [ClearWriteEditorReader]::IsConsole('ConsoleWindowClass') -or [ClearWriteEditorReader]::IsConsole('Notepad')) { throw 'Console windows must never be read.' }
foreach ($role in @(
  [System.Windows.Automation.ControlType]::Slider,
  [System.Windows.Automation.ControlType]::ProgressBar,
  [System.Windows.Automation.ControlType]::ScrollBar,
  [System.Windows.Automation.ControlType]::Spinner,
  [System.Windows.Automation.ControlType]::Button,
  [System.Windows.Automation.ControlType]::CheckBox,
  [System.Windows.Automation.ControlType]::Hyperlink
)) {
  if ([ClearWriteEditorReader]::CanReadValueRole($role)) { throw 'Non-text widget accepted as a value editor.' }
  if (-not [ClearWriteEditorReader]::IsNonTextInteraction($role)) { throw 'Non-text widget could fall through to its parent document.' }
}
foreach ($role in @($edit, $document, [System.Windows.Automation.ControlType]::ComboBox)) {
  if (-not [ClearWriteEditorReader]::CanReadValueRole($role)) { throw 'A genuine editor role was rejected.' }
  if ([ClearWriteEditorReader]::IsNonTextInteraction($role)) { throw 'A genuine editor was marked non-text.' }
}
if (-not [ClearWriteEditorReader]::IsFileNameBox('#32770', '1001')) { throw 'A save dialog file name was treated as writing.' }
if ([ClearWriteEditorReader]::IsFileNameBox('OpusApp', '1001') -or [ClearWriteEditorReader]::IsFileNameBox('#32770', 'Body')) { throw 'A writing field was treated as a file name.' }
# Hidden, test-owned HWNDs: no focus changes or other applications are involved.
Add-Type -AssemblyName System.Windows.Forms
$first = New-Object System.Windows.Forms.Form
$second = New-Object System.Windows.Forms.Form
$child = New-Object System.Windows.Forms.TextBox
$first.Controls.Add($child)
try {
  $parentHandle = $first.Handle.ToInt64()
  $childHandle = $child.Handle.ToInt64()
  $otherHandle = $second.Handle.ToInt64()
  if (-not [ClearWriteEditorReader]::NativeBelongsToWindow($parentHandle, $childHandle)) { throw 'A native editor child was rejected.' }
  if (-not [ClearWriteEditorReader]::NativeBelongsToWindow($parentHandle, $parentHandle)) { throw 'The foreground root was rejected.' }
  if ([ClearWriteEditorReader]::NativeBelongsToWindow($parentHandle, $otherHandle)) { throw 'A different window in the same process was accepted.' }
  if ([ClearWriteEditorReader]::NativeBelongsToWindow($parentHandle, 0)) { throw 'An unknown native handle was accepted.' }
} finally { $first.Dispose(); $second.Dispose() }
'ok'
