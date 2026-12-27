# Loads ClearWrite's C# helpers. Installed copies ship them compiled (CLEARWRITE_COMPILE_NATIVE is
# set by scripts/build-distribution.js), which makes starting several times faster. A source
# checkout, or a copy whose compiled file Windows refuses to load, compiles them here instead.
# -Uia3 compiles the first source against the UIA3 types in the second (see input-helper-uia3.cs).
function Import-ClearWriteTypes([string]$Name, [string[]]$Sources, [object[]]$References, [switch]$Uia3) {
  $compiled = Join-Path $PSScriptRoot "compiled/$Name.dll"
  $paths = @($Sources | ForEach-Object { Join-Path $PSScriptRoot $_ })
  $options = @{ ErrorAction = 'Stop' }
  if ($Uia3) {
    $main = [IO.File]::ReadAllText($paths[0]) -replace '(?m)^using System\.Windows\.Automation\.Text;', '' -replace '(?m)^using System\.Windows\.Automation;', 'using ClearWriteUia3;'
    $options.TypeDefinition = $main + "`n" + [IO.File]::ReadAllText($paths[1])
  } else { $options.Path = $paths }
  if ($References.Count) { $options.ReferencedAssemblies = $References }
  if ($env:CLEARWRITE_COMPILE_NATIVE -eq '1') {
    $null = New-Item -ItemType Directory -Force (Split-Path $compiled -Parent)
    Add-Type @options -OutputAssembly $compiled -OutputType Library
  }
  if (Test-Path -LiteralPath $compiled) {
    try { Add-Type -LiteralPath $compiled -ErrorAction Stop; return } catch { }
  }
  Add-Type @options
}
