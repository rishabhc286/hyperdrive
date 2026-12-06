# Batch 18: installer smoke test (silent install -> launch -> upgrade -> uninstall), used by CI on a clean
# GitHub Windows runner and runnable on a developer PC. Prints PASS/FAIL lines; exit code 1 on any failure.
# It never reads cache contents, tokens or account files: only counts files and checks paths.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\installer\smoke.ps1 -Setup dist\HyperDrive-Setup-<v>.exe
#     [-KeepCache]   uninstall with --keep-cache (use on a PC whose cache you want to keep)
#     [-ExpectWinFspInstall]  fail unless WinFsp was missing before and is installed afterwards (clean machine)
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [switch]$KeepCache,
  [switch]$ExpectWinFspInstall
)
$ErrorActionPreference = 'Stop'
$failures = 0
function Check([bool]$ok, [string]$what) {
  if ($ok) { Write-Output "PASS $what" } else { Write-Output "FAIL $what"; $script:failures++ }
}
function WinFspVersion {
  $keys = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  $found = Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'WinFsp *' } | Select-Object -First 1
  if ($found) { return $found.DisplayVersion } else { return $null }
}
function HyperDriveProcesses([string]$dir) {
  Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, 'CurrentCultureIgnoreCase') }
}
function CountFiles([string]$dir) {
  if (Test-Path -LiteralPath $dir) { return @(Get-ChildItem -LiteralPath $dir -Recurse -File -Force -ErrorAction SilentlyContinue).Count }
  return 0
}
function WaitUntil([scriptblock]$condition, [int]$seconds) {
  for ($i = 0; $i -lt $seconds; $i++) { if (& $condition) { return $true }; Start-Sleep 1 }
  return [bool](& $condition)
}

$setupPath = (Resolve-Path -LiteralPath $Setup).Path
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\HyperDrive'
$exe = Join-Path $installDir 'HyperDrive.exe'
$userData = Join-Path $env:APPDATA 'HyperDrive'
$cacheDir = Join-Path $env:LOCALAPPDATA 'HyperDrive\cache'
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\HyperDrive.lnk'
$log = Join-Path $userData 'logs\hyperdrive.log'

$winfspBefore = WinFspVersion
Write-Output "INFO WinFsp before: $(if ($winfspBefore) { $winfspBefore } else { 'none' })"
Check (-not (Test-Path -LiteralPath $exe)) 'HyperDrive is not installed before the test'

# 1. Silent install.
$p = Start-Process -FilePath $setupPath -ArgumentList '/S' -Wait -PassThru
Check ($p.ExitCode -eq 0) "silent install exit code 0 (got $($p.ExitCode))"
Check (Test-Path -LiteralPath $exe) 'HyperDrive.exe installed per user'
Check (Test-Path -LiteralPath (Join-Path $installDir 'resources\runtime\bin\java.exe')) 'bundled Java runtime installed'
Check (Test-Path -LiteralPath (Join-Path $installDir 'resources\agent\hyperdrive-agent.jar')) 'agent jar installed'
Check (Test-Path -LiteralPath (Join-Path $installDir 'resources\vfs\hyperdrive-vfs.exe')) 'drive program installed'
Check (Test-Path -LiteralPath (Join-Path $installDir 'resources\licenses\WinFsp-License.txt')) 'licence notices installed'
Check (Test-Path -LiteralPath $startMenu) 'Start menu entry created'
Check (-not (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('Desktop')) 'HyperDrive.lnk'))) 'no desktop shortcut on a silent install'
$entry = Get-ItemProperty $uninstallKey -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'HyperDrive' } | Select-Object -First 1
Check ($null -ne $entry) 'listed in Installed apps (per user)'
if ($entry) { Check ($entry.Publisher -eq 'Rishabh Chaudhary') "publisher name ($($entry.Publisher))" }
$winfspAfter = WinFspVersion
Check ($null -ne $winfspAfter) "WinFsp present after install ($winfspAfter)"
Check (Test-Path -LiteralPath "${env:ProgramFiles(x86)}\WinFsp\bin\winfsp-x64.dll") 'WinFsp runtime DLL present'
if ($winfspBefore) { Check ($winfspAfter -eq $winfspBefore) "existing WinFsp kept, not downgraded or changed ($winfspBefore)" }
if ($ExpectWinFspInstall) { Check (-not $winfspBefore -and $winfspAfter) 'WinFsp was installed quietly by the installer' }

# 2. Launch: the agent must start on the bundled Java (no Java on PATH or JAVA_HOME needed).
$logBefore = if (Test-Path -LiteralPath $log) { (Get-Item -LiteralPath $log).Length } else { 0 }
$psi = New-Object System.Diagnostics.ProcessStartInfo $exe
$psi.UseShellExecute = $false
foreach ($name in 'JAVA_HOME', 'HYPERDRIVE_AGENT_JAVA', 'HYPERDRIVE_AGENT_JAR', 'ELECTRON_RUN_AS_NODE') { [void]$psi.EnvironmentVariables.Remove($name) }
$psi.EnvironmentVariables['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot"
$app = [System.Diagnostics.Process]::Start($psi)
$ready = WaitUntil {
  if (-not (Test-Path -LiteralPath $log)) { return $false }
  $fs = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
  try { [void]$fs.Seek($logBefore, 'Begin'); $text = (New-Object IO.StreamReader($fs)).ReadToEnd() } finally { $fs.Close() }
  return $text -match 'background service: ready'
} 60
Check $ready 'app started and its background service is ready (log)'
$java = HyperDriveProcesses $installDir | Where-Object { $_.Name -eq 'java.exe' }
Check ($null -ne $java) 'the agent runs on the bundled Java runtime'

# 3. Upgrade in place while the app runs: the installer closes it, keeps data and cache.
$dataFiles = CountFiles $userData
$cacheFiles = CountFiles $cacheDir
$p = Start-Process -FilePath $setupPath -ArgumentList '/S' -Wait -PassThru
Check ($p.ExitCode -eq 0) "upgrade (reinstall over a running app) exit code 0 (got $($p.ExitCode))"
Check (Test-Path -LiteralPath $exe) 'app still installed after upgrade'
Check (WaitUntil { -not (HyperDriveProcesses $installDir) } 20) 'the running app, its agent and drive program were stopped for the upgrade'
Check ((CountFiles $cacheDir) -ge $cacheFiles) "cache kept on upgrade ($cacheFiles files before)"
Check ((CountFiles $userData) -ge ($dataFiles - 2)) "app data kept on upgrade ($dataFiles files before, $(CountFiles $userData) after)"

# 4. Silent uninstall (defaults: cache deleted unless -KeepCache, accounts/settings/logs kept, WinFsp kept).
$uninstaller = Join-Path $installDir 'Uninstall HyperDrive.exe'
Check (Test-Path -LiteralPath $uninstaller) 'uninstaller present'
$uninstallArgs = @('/S')
if ($KeepCache) { $uninstallArgs += '--keep-cache' }
$p = Start-Process -FilePath $uninstaller -ArgumentList $uninstallArgs -Wait -PassThru
# The NSIS uninstaller re-launches itself from %TEMP%: wait for the folder to go.
$gone = WaitUntil { -not (Test-Path -LiteralPath $exe) } 90
Check $gone 'app files removed'
Check (WaitUntil { -not (Test-Path -LiteralPath $installDir) } 30) 'installation folder removed'
Check (-not (Test-Path -LiteralPath $startMenu)) 'Start menu entry removed'
$entry = Get-ItemProperty $uninstallKey -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'HyperDrive' }
Check ($null -eq $entry) 'removed from Installed apps'
Check (-not (HyperDriveProcesses $installDir)) 'no HyperDrive process left'
if ($KeepCache) {
  Check ((CountFiles $cacheDir) -ge $cacheFiles) 'cache kept (--keep-cache)'
} else {
  Check ((CountFiles (Join-Path $cacheDir 'v1')) -eq 0) 'cache deleted (default)'
}
Check (Test-Path -LiteralPath $userData) 'accounts, settings and logs kept (default)'
Check ((WinFspVersion) -eq $winfspAfter) 'WinFsp kept (default)'

Write-Output "$failures failed"
if ($failures -gt 0) { exit 1 }
