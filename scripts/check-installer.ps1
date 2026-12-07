# Silent install and uninstall of the NSIS setup, the way winget runs it (`/S`), and upgrades from an earlier
# release, on a clean CI runner.
#
#   pwsh scripts/check-installer.ps1 -Setup <path to Kladde_x.y.z_x64-setup.exe> -Version x.y.z
#   pwsh scripts/check-installer.ps1 -Setup <new setup> -Version x.y.z -PreviousSetup <old setup> -PreviousVersion a.b.c
#
# Without -PreviousSetup: the install puts kladde.exe and the uninstaller into %LOCALAPPDATA%\Kladde, writes the
# per-user Apps & features entry (HKCU, key "Kladde": the ProductCode in the winget manifest) with the publisher of
# tauri.conf.json, makes the shortcuts, starts nothing, and the silent uninstall removes it all again, the registry
# keys of the installer included.
#
# With -PreviousSetup (an installer of the publisher before bundle.publisher was set, see installer-hooks.nsh): the
# old version is installed first, with the "Open with" registrations the app makes planted next to it, and then the new
# setup is run over it three ways: like the app's updater (`/P /UPDATE`), like winget (`/S`), and like the updater over
# an installation in a folder of the user's choice. Each time the install folder, the single Apps & features entry (with
# the new publisher and version), the shortcuts and the registrations must be as before, the registry key of the old
# publisher must be gone, and the uninstall afterwards must leave nothing at all.
#
# Never starts the app or opens a window. CI only: the installer writes into the real user profile and registry, so this
# refuses to run anywhere else (a developer's own installed copy would be overwritten and then removed).
param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $Version,
  [string] $PreviousSetup,
  [string] $PreviousVersion
)

$ErrorActionPreference = 'Stop'

if ($env:GITHUB_ACTIONS -ne 'true') {
  throw 'check-installer.ps1 installs and removes Kladde for the current user: it only runs on a GitHub Actions runner.'
}
if ($PreviousSetup -and -not $PreviousVersion) { throw 'FAILED: -PreviousSetup needs -PreviousVersion' }

$setup = (Resolve-Path -LiteralPath $Setup).Path
$repo = Split-Path -Parent $PSScriptRoot
$conf = Get-Content -LiteralPath (Join-Path $repo 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json
$publisher = $conf.bundle.publisher
if (-not $publisher) { throw 'FAILED: tauri.conf.json has no bundle.publisher' }
# What the installers of the releases before the publisher was set wrote: the second part of the app identifier.
$oldPublisher = $conf.identifier.Split('.')[1]

$defaultDir = Join-Path $env:LOCALAPPDATA 'Kladde'
$customDir = Join-Path $env:USERPROFILE 'KladdeElsewhere'
$keyName = 'Kladde'
$uninstallRoot = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
$userKey = "HKCU:\$uninstallRoot\$keyName"
$machineKey = "HKLM:\$uninstallRoot\$keyName"
$publisherKey = "HKCU:\Software\$publisher\$keyName"
$oldPublisherKey = "HKCU:\Software\$oldPublisher\$keyName"
$startMenuLink = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Kladde.lnk'
$desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Kladde.lnk'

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

# Every Apps & features entry that says Kladde, wherever it is (a second entry would be a second install).
function Get-KladdeEntries {
  $found = @()
  foreach ($root in 'HKCU:', 'HKLM:') {
    foreach ($base in $uninstallRoot, "Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall") {
      $path = "$root\$base"
      if (-not (Test-Path $path)) { continue }
      foreach ($item in Get-ChildItem $path -ErrorAction SilentlyContinue) {
        $props = Get-ItemProperty -LiteralPath $item.PSPath -ErrorAction SilentlyContinue
        if ($props.DisplayName -eq 'Kladde') { $found += $item.PSPath }
      }
    }
  }
  return $found
}

function Get-LinkTarget([string] $Link) {
  return (New-Object -ComObject WScript.Shell).CreateShortcut($Link).TargetPath
}

function Get-DefaultValue([string] $Key) {
  return (Get-Item -LiteralPath $Key).GetValue('')
}

# A clean runner: nothing of Kladde may be there yet, or the checks would prove nothing.
function Assert-Clean([string] $Context) {
  Assert-That (-not (Test-Path $userKey)) "$Context`: no earlier install (registry)"
  Assert-That (-not (Test-Path $defaultDir)) "$Context`: no earlier install (files)"
  Assert-That (-not (Test-Path $customDir)) "$Context`: no earlier install (custom folder)"
  Assert-That ((Get-KladdeEntries).Count -eq 0) "$Context`: no Apps & features entry"
  Assert-That (-not (Test-Path $publisherKey)) "$Context`: no installer key of the publisher"
  Assert-That (-not (Test-Path $oldPublisherKey)) "$Context`: no installer key of the old publisher"
}

# The registrations the app writes from its settings page ("Open with", default apps); the installer must leave them
# alone when it updates and the uninstaller must have the app remove them. Values as integration.rs writes them.
function New-Registrations([string] $Exe) {
  New-Item -Path 'HKCU:\Software\Kladde' -Force | Out-Null
  Set-ItemProperty -LiteralPath 'HKCU:\Software\Kladde' -Name Exe -Value $Exe
  Set-ItemProperty -LiteralPath 'HKCU:\Software\Kladde' -Name Groups -Value 'text'
  Set-ItemProperty -LiteralPath 'HKCU:\Software\Kladde' -Name ListVersion -Value 1 -Type DWord
  New-Item -Path 'HKCU:\Software\Classes\Kladde.Document\shell\open\command' -Force | Out-Null
  Set-ItemProperty -LiteralPath 'HKCU:\Software\Classes\Kladde.Document\shell\open\command' -Name '(default)' -Value "`"$Exe`" `"%1`""
  New-Item -Path 'HKCU:\Software\RegisteredApplications' -Force | Out-Null
  Set-ItemProperty -LiteralPath 'HKCU:\Software\RegisteredApplications' -Name Kladde -Value 'Software\Kladde\Capabilities'
}

function Assert-Registrations([string] $Exe, [string] $Context) {
  Assert-That ((Get-ItemProperty -LiteralPath 'HKCU:\Software\Kladde').Exe -eq $Exe) "$Context`: the app's registration is still there"
  Assert-That ((Get-DefaultValue 'HKCU:\Software\Classes\Kladde.Document\shell\open\command') -eq "`"$Exe`" `"%1`"") "$Context`: the Open with command is still there"
  Assert-That ((Get-ItemProperty -LiteralPath 'HKCU:\Software\RegisteredApplications').Kladde -eq 'Software\Kladde\Capabilities') "$Context`: the default apps entry is still there"
}

function Assert-NoRegistrations([string] $Context) {
  Assert-That (-not (Test-Path 'HKCU:\Software\Kladde')) "$Context`: the app's registration is gone"
  Assert-That (-not (Test-Path 'HKCU:\Software\Classes\Kladde.Document')) "$Context`: the Open with entries are gone"
  $apps = Get-ItemProperty -LiteralPath 'HKCU:\Software\RegisteredApplications' -ErrorAction SilentlyContinue
  Assert-That ($null -eq $apps -or $null -eq $apps.Kladde) "$Context`: the default apps entry is gone"
}

# NSIS uninstallers copy themselves to %TEMP% and start that copy, so the first process returns at once and the
# real work goes on in the background: wait for the result instead of for the exit.
function Invoke-Uninstall([string] $Dir, [string] $Context) {
  $entry = Get-ItemProperty $userKey
  $code = Invoke-Silent ($entry.UninstallString.Trim('"')) @('/S')
  Write-Host "uninstall.exe exited with $code"

  $gone = Wait-Until { -not (Test-Path $userKey) -and -not (Test-Path (Join-Path $Dir 'kladde.exe')) -and -not (Test-Path $Dir) } 90
  if (-not $gone) {
    Write-Host 'Left behind:'
    Get-ChildItem $Dir -Recurse -ErrorAction SilentlyContinue | ForEach-Object FullName
    Get-Process -Name kladde, uninstall -ErrorAction SilentlyContinue | Format-Table Id, ProcessName | Out-String
  }
  Assert-That $gone "$Context`: the silent uninstall removes the files, the install folder and the Apps & features entry"
  # The uninstaller's second process may still be finishing the registry and the links.
  Wait-Until { -not (Test-Path $publisherKey) -and -not (Test-Path $startMenuLink) -and -not (Test-Path $desktopLink) } 30 | Out-Null
  Assert-That (-not (Get-Process -Name kladde -ErrorAction SilentlyContinue)) "$Context`: no Kladde process is left"
  Assert-That (-not (Test-Path $startMenuLink)) "$Context`: the Start menu shortcut is gone"
  Assert-That (-not (Test-Path $desktopLink)) "$Context`: the desktop shortcut is gone"
  Assert-That (-not (Test-Path $publisherKey)) "$Context`: nothing is left of the installer key of the publisher (HKCU\Software\$publisher\$keyName)"
  Assert-That (-not (Test-Path "HKCU:\Software\$publisher")) "$Context`: nothing is left of HKCU\Software\$publisher"
  Assert-That (-not (Test-Path $oldPublisherKey)) "$Context`: nothing is left of the installer key of the old publisher (HKCU\Software\$oldPublisher\$keyName)"
  Assert-That ((Get-KladdeEntries).Count -eq 0) "$Context`: no Apps & features entry is left"
  Assert-NoRegistrations $Context
}

# --- the new version on a clean machine ------------------------------------------------------------------------
Assert-Clean 'fresh install'

$code = Invoke-Silent $setup @('/S')
Assert-That ($code -eq 0) "silent install exits with 0 (got $code)"

$exe = Join-Path $defaultDir 'kladde.exe'
$uninstaller = Join-Path $defaultDir 'uninstall.exe'
Assert-That (Test-Path $exe) 'kladde.exe is installed for the current user'
Assert-That (Test-Path $uninstaller) 'uninstall.exe is installed'
Assert-That (Test-Path $userKey) 'Apps & features entry exists under HKCU (key "Kladde")'
Assert-That (-not (Test-Path $machineKey)) 'nothing was registered machine-wide (no admin rights used)'
Assert-That ((Get-KladdeEntries).Count -eq 1) 'exactly one Apps & features entry'

$entry = Get-ItemProperty $userKey
Assert-That ($entry.DisplayName -eq 'Kladde') "DisplayName is Kladde (got '$($entry.DisplayName)')"
Assert-That ($entry.DisplayVersion -eq $Version) "DisplayVersion is $Version (got '$($entry.DisplayVersion)')"
Assert-That ($entry.Publisher -eq $publisher) "Publisher is $publisher (got '$($entry.Publisher)')"
Assert-That ($entry.UninstallString.Trim('"') -eq $uninstaller) "UninstallString points at the uninstaller (got '$($entry.UninstallString)')"
Assert-That ($entry.InstallLocation.Trim('"') -eq $defaultDir) "InstallLocation is the install folder (got '$($entry.InstallLocation)')"
Assert-That ((Get-DefaultValue $publisherKey) -eq $defaultDir) "the installer remembers the install folder under HKCU\Software\$publisher\$keyName"
Assert-That (-not (Test-Path $oldPublisherKey)) "no key of the old publisher ($oldPublisher) is written"
Assert-That ((Test-Path $startMenuLink) -and (Get-LinkTarget $startMenuLink) -eq $exe) 'the Start menu shortcut points at kladde.exe'
Assert-That ((Test-Path $desktopLink) -and (Get-LinkTarget $desktopLink) -eq $exe) 'the desktop shortcut points at kladde.exe'

# The installer must not launch the app (that is what /R is for, and winget does not pass it).
Start-Sleep -Seconds 3
Assert-That (-not (Get-Process -Name kladde -ErrorAction SilentlyContinue)) 'the silent install did not start Kladde'

# The app's own registrations are removed by the uninstaller, which asks the installed exe to do it.
New-Registrations $exe
Invoke-Uninstall $defaultDir 'fresh install'

# --- upgrades from the release of the old publisher ------------------------------------------------------------
function Test-Upgrade([string] $Name, [string] $Dir, [string[]] $UpdateArguments) {
  Write-Host ""
  Write-Host "=== upgrade: $Name"
  Assert-Clean $Name
  $oldExe = Join-Path $Dir 'kladde.exe'
  $uninstallerPath = Join-Path $Dir 'uninstall.exe'

  # The old version, as winget or a user installs it (a folder of one's own through /D=, which must come last).
  $oldArguments = @('/S')
  if ($Dir -ne $defaultDir) { $oldArguments += "/D=$Dir" }
  $code = Invoke-Silent (Resolve-Path -LiteralPath $PreviousSetup).Path $oldArguments
  Assert-That ($code -eq 0) "$Name`: the old version installs (exit $code)"
  $before = Get-ItemProperty $userKey
  Assert-That ($before.DisplayVersion -eq $PreviousVersion) "$Name`: old DisplayVersion is $PreviousVersion (got '$($before.DisplayVersion)')"
  Assert-That ($before.Publisher -eq $oldPublisher) "$Name`: the old Publisher is $oldPublisher (got '$($before.Publisher)')"
  Assert-That ((Get-DefaultValue $oldPublisherKey) -eq $Dir) "$Name`: the old version remembered its folder under HKCU\Software\$oldPublisher\$keyName"
  Assert-That (Test-Path $oldExe) "$Name`: the old kladde.exe is in $Dir"
  Assert-That ((Test-Path $startMenuLink) -and (Test-Path $desktopLink)) "$Name`: the old install made both shortcuts"
  $oldHash = (Get-FileHash $oldExe).Hash
  New-Registrations $oldExe

  # The new version over it.
  $code = Invoke-Silent $setup $UpdateArguments
  Assert-That ($code -eq 0) "$Name`: the upgrade exits with 0 (got $code)"

  Assert-That (Test-Path $oldExe) "$Name`: kladde.exe is still in $Dir"
  Assert-That ((Get-FileHash $oldExe).Hash -ne $oldHash) "$Name`: kladde.exe was replaced by the new one"
  Assert-That (Test-Path $uninstallerPath) "$Name`: uninstall.exe is in $Dir"
  if ($Dir -ne $defaultDir) {
    Assert-That (-not (Test-Path $defaultDir)) "$Name`: nothing was installed into the default folder"
  }
  Assert-That ((Get-KladdeEntries).Count -eq 1) "$Name`: exactly one Apps & features entry"
  Assert-That (-not (Test-Path $machineKey)) "$Name`: nothing was registered machine-wide"
  $after = Get-ItemProperty $userKey
  Assert-That ($after.Publisher -eq $publisher) "$Name`: Publisher is now $publisher (got '$($after.Publisher)')"
  Assert-That ($after.DisplayVersion -eq $Version) "$Name`: DisplayVersion is now $Version (got '$($after.DisplayVersion)')"
  Assert-That ($after.DisplayName -eq 'Kladde') "$Name`: DisplayName is Kladde"
  Assert-That ($after.InstallLocation.Trim('"') -eq $Dir) "$Name`: InstallLocation is still $Dir (got '$($after.InstallLocation)')"
  Assert-That ($after.UninstallString.Trim('"') -eq $uninstallerPath) "$Name`: UninstallString points into $Dir (got '$($after.UninstallString)')"
  Assert-That ((Test-Path $startMenuLink) -and (Get-LinkTarget $startMenuLink) -eq $oldExe) "$Name`: the Start menu shortcut still points at kladde.exe"
  Assert-That ((Test-Path $desktopLink) -and (Get-LinkTarget $desktopLink) -eq $oldExe) "$Name`: the desktop shortcut still points at kladde.exe"
  Assert-Registrations $oldExe $Name
  Assert-That ((Get-DefaultValue $publisherKey) -eq $Dir) "$Name`: the installer remembers $Dir under HKCU\Software\$publisher\$keyName"
  Assert-That (-not (Test-Path $oldPublisherKey)) "$Name`: the key of the old publisher (HKCU\Software\$oldPublisher\$keyName) is gone"
  Assert-That (-not (Test-Path "HKCU:\Software\$oldPublisher")) "$Name`: HKCU\Software\$oldPublisher is gone with it"
  Start-Sleep -Seconds 2
  Assert-That (-not (Get-Process -Name kladde -ErrorAction SilentlyContinue)) "$Name`: the upgrade did not start Kladde"

  # And the uninstall of the upgraded installation leaves nothing.
  Invoke-Uninstall $Dir $Name
}

if ($PreviousSetup) {
  # The app's updater (tauri-plugin-updater, installMode passive) runs: <setup> /P /UPDATE [/R /ARGS ...]. /R would
  # start the app afterwards, which this script never does.
  Test-Upgrade 'like the updater' $defaultDir @('/P', '/UPDATE')
  # winget runs the new setup silently over the old version, with no /UPDATE.
  Test-Upgrade 'like winget' $defaultDir @('/S')
  # An installation in a folder of the user's own: the new version must find it through the old publisher's key.
  Test-Upgrade 'updater, custom folder' $customDir @('/P', '/UPDATE')
  # Not covered: the interactive reinstall page, whose default is to uninstall the old version first and which needs
  # a window. installer-hooks.nsh hands the old install folder over at the first page for it.
}

Write-Host 'Silent install, upgrade and uninstall work.'
