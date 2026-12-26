# Loads ClearWrite's C# helpers. Installed copies ship them compiled (CLEARWRITE_COMPILE_NATIVE is
# set by scripts/build-distribution.js), which makes starting several times faster. A source
# checkout, or a copy whose compiled file Windows refuses to load, compiles them here instead.
function Import-ClearWriteTypes([string]$Name, [string[]]$Sources, [object[]]$References) {
  $compiled = Join-Path $PSScriptRoot "compiled/$Name.dll"
  $paths = @($Sources | ForEach-Object { Join-Path $PSScriptRoot $_ })
  $options = @{ Path = $paths; ErrorAction = 'Stop' }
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
