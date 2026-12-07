# Silent install and uninstall of the NSIS setup, the way winget runs it (`/S`), on a clean CI runner.
#
#   pwsh scripts/check-installer.ps1 -Setup <path to Kladde_x.y.z_x64-setup.exe> -Version x.y.z
#
# Checks that the install puts kladde.exe and the uninstaller into %LOCALAPPDATA%\Kladde and writes the per-user
# Apps & features entry (HKCU, key "Kladde": the ProductCode in the winget manifest), that nothing is started,
# and that the silent uninstall removes it all again. Never starts the app or opens a window.
#
# CI only: the installer writes into the real user profile and registry, so this refuses to run anywhere else
# (a developer's own installed copy would be overwritten and then removed).
param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $Version
)

$ErrorActionPreference = 'Stop'

if ($env:GITHUB_ACTIONS -ne 'true') {
  throw 'check-installer.ps1 installs and removes Kladde for the current user: it only runs on a GitHub Actions runner.'
}

$setup = (Resolve-Path -LiteralPath $Setup).Path
$installDir = Join-Path $env:LOCALAPPDATA 'Kladde'
$exe = Join-Path $installDir 'kladde.exe'
$uninstaller = Join-Path $installDir 'uninstall.exe'
$keyName = 'Kladde'
$userKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$keyName"
$machineKey = "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$keyName"

function Assert-That([bool] $Condition, [string] $Message) {
  if (-not $Condition) { throw "FAILED: $Message" }
  Write-Host "ok: $Message"
}

# Runs a process without a window or any input and fails when it does not end in time.
function Invoke-Silent([string] $File, [string[]] $Arguments, [int] $TimeoutSeconds = 180) {
  Write-Host "> $File $($Arguments -join ' ')"
  $p = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru -WindowStyle Hidden
  if (-not $p.WaitForExit($TimeoutSeconds * 1000)) {
    $p.Kill($true)
    throw "FAILED: $File did not finish within $TimeoutSeconds s"
  }
  return $p.ExitCode
}

function Wait-Until([scriptblock] $Condition, [int] $TimeoutSeconds) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (& $Condition) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return [bool](& $Condition)
}

# A clean runner: nothing of Kladde may be there yet, or the checks below would prove nothing.
Assert-That (-not (Test-Path $userKey)) 'no earlier install (registry)'
Assert-That (-not (Test-Path $installDir)) 'no earlier install (files)'

# --- install -------------------------------------------------------------------------------------------------
$code = Invoke-Silent $setup @('/S')
Assert-That ($code -eq 0) "silent install exits with 0 (got $code)"

Assert-That (Test-Path $exe) 'kladde.exe is installed for the current user'
Assert-That (Test-Path $uninstaller) 'uninstall.exe is installed'
Assert-That (Test-Path $userKey) 'Apps & features entry exists under HKCU (key "Kladde")'
Assert-That (-not (Test-Path $machineKey)) 'nothing was registered machine-wide (no admin rights used)'

$entry = Get-ItemProperty $userKey
Assert-That ($entry.DisplayName -eq 'Kladde') "DisplayName is Kladde (got '$($entry.DisplayName)')"
Assert-That ($entry.DisplayVersion -eq $Version) "DisplayVersion is $Version (got '$($entry.DisplayVersion)')"
Assert-That ($entry.UninstallString.Trim('"') -eq $uninstaller) "UninstallString points at the uninstaller (got '$($entry.UninstallString)')"
Assert-That ($entry.InstallLocation.Trim('"') -eq $installDir) "InstallLocation is the install folder (got '$($entry.InstallLocation)')"
Write-Host "Publisher: $($entry.Publisher)"

# The installer must not launch the app (that is what /R is for, and winget does not pass it).
Start-Sleep -Seconds 3
Assert-That (-not (Get-Process -Name kladde -ErrorAction SilentlyContinue)) 'the silent install did not start Kladde'

# --- uninstall -----------------------------------------------------------------------------------------------
# NSIS uninstallers copy themselves to %TEMP% and start that copy, so the first process returns at once and the
# real work goes on in the background: wait for the result instead of for the exit.
$uninstallCommand = $entry.UninstallString.Trim('"')
$code = Invoke-Silent $uninstallCommand @('/S')
Write-Host "uninstall.exe exited with $code"

$gone = Wait-Until { -not (Test-Path $userKey) -and -not (Test-Path $exe) -and -not (Test-Path $installDir) } 90
if (-not $gone) {
  Write-Host 'Left behind:'
  Get-ChildItem $installDir -Recurse -ErrorAction SilentlyContinue | ForEach-Object FullName
  Get-Process -Name kladde, uninstall -ErrorAction SilentlyContinue | Format-Table Id, ProcessName | Out-String
}
Assert-That $gone 'the silent uninstall removes the files, the install folder and the Apps & features entry'
Assert-That (-not (Get-Process -Name kladde -ErrorAction SilentlyContinue)) 'no Kladde process is left'

Write-Host 'Silent install and uninstall work.'
