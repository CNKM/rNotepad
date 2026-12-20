param(
  [switch]$Regression,
  [switch]$SkipCargo,
  [string]$BaseDir = ""
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

function Get-Python {
  if ($env:RN_PYTHON) { return $env:RN_PYTHON }
  $cmd = Get-Command python -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $cmd = Get-Command py -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw 'python not found (set RN_PYTHON)'
}
$python = Get-Python

function Invoke-Step([string]$name, [scriptblock]$body) {
  Write-Host "== $name =="
  & $body
  if ($LASTEXITCODE -ne 0) { throw "$name failed (exit $LASTEXITCODE)" }
}

Invoke-Step 'node --check app parts' {
  foreach ($f in Get-ChildItem ui\app\*.js | Sort-Object Name) {
    node --check $f.FullName
    if ($LASTEXITCODE -ne 0) { throw "node --check failed: $($f.Name)" }
  }
}
Invoke-Step 'node --check markdown.js' { node --check ui\markdown.js }
Invoke-Step 'node --check i18n.js' { node --check ui\i18n.js }
Invoke-Step 'i18n coverage' { & $python scripts\check_i18n.py }
Invoke-Step 'version sync' { & $python scripts\version_sync.py --check }
if (-not $SkipCargo) {
  Invoke-Step 'cargo test' { cargo test --bin rNotepad }
}
if ($Regression) {
  Write-Host "== hidden-desktop regression =="
  $regArgs = @()
  if ($BaseDir) { $regArgs += @('-BaseDir', $BaseDir) }
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot\regression\run_regression.ps1" @regArgs
  if ($LASTEXITCODE -ne 0) { throw "regression failed (exit $LASTEXITCODE)" }
}
Write-Host 'All checks passed.'
