param(
  [string]$ExePath = "",
  [string]$BaseDir = "",
  [int]$Port = 9224,
  [string]$DesktopName = "",
  [switch]$KeepData
)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if (-not $ExePath) { $ExePath = Join-Path $root 'target\release\rNotepad.exe' }
$ExePath = [IO.Path]::GetFullPath($ExePath)
if (-not (Test-Path -LiteralPath $ExePath)) { throw "rNotepad executable not found: $ExePath" }
if (-not $BaseDir) { $BaseDir = Join-Path ([IO.Path]::GetTempPath()) 'rnotepad-regression' }
$BaseDir = [IO.Path]::GetFullPath($BaseDir)
$appDir = Join-Path $BaseDir 'app'
$iso = Join-Path $BaseDir 'iso'
New-Item -ItemType Directory -Path $appDir -Force | Out-Null
if (Test-Path -LiteralPath $iso) { Remove-Item -LiteralPath $iso -Recurse -Force }
$exeCopy = Join-Path $appDir 'rNotepad.exe'
Copy-Item -LiteralPath $ExePath -Destination $exeCopy -Force

$prep = Join-Path $PSScriptRoot 'prep_env.js'
& node $prep $BaseDir
if ($LASTEXITCODE -ne 0) { throw "prep_env failed (exit $LASTEXITCODE)" }

$old = @{
  APPDATA = $env:APPDATA
  LOCALAPPDATA = $env:LOCALAPPDATA
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
  HIDDEN_ARG_LINE = $env:HIDDEN_ARG_LINE
  RN_TEST_BASE = $env:RN_TEST_BASE
  RN_CDP_PORT = $env:RN_CDP_PORT
}
$env:APPDATA = Join-Path $iso 'appdata'
$env:LOCALAPPDATA = Join-Path $iso 'localappdata'
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port"
$env:HIDDEN_ARG_LINE = '--new-window'
$env:RN_TEST_BASE = $BaseDir
$env:RN_CDP_PORT = "$Port"
if (-not $DesktopName) { $DesktopName = "rNreg$PID" }

$pid2 = 0
$code = 1
try {
  $r = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'run_hidden.ps1') -DesktopName $DesktopName -ExePath $exeCopy -WorkDir $appDir
  if ("$r" -match '^OK\s+(\d+)') { $pid2 = [int]$Matches[1] } else { throw "hidden launch failed: $r" }
  Start-Sleep -Milliseconds 1200
  & node (Join-Path $PSScriptRoot 'regression.js')
  $code = $LASTEXITCODE
} finally {
  if ($pid2 -gt 0) { Stop-Process -Id $pid2 -Force -ErrorAction SilentlyContinue }
  $env:APPDATA = $old.APPDATA
  $env:LOCALAPPDATA = $old.LOCALAPPDATA
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $old.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
  $env:HIDDEN_ARG_LINE = $old.HIDDEN_ARG_LINE
  $env:RN_TEST_BASE = $old.RN_TEST_BASE
  $env:RN_CDP_PORT = $old.RN_CDP_PORT
}
if ($code -ne 0) { exit $code }
Write-Host 'Hidden-desktop regression passed.'
