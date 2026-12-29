# Installs or updates TabletDock, for your user only. No administrator rights needed.
#   irm https://raw.githubusercontent.com/aviamin/tabletdock/main/setup.ps1 | iex
# It downloads TabletDock into %LOCALAPPDATA%\TabletDock, adds a shortcut to your desktop and Start menu, and starts it.
# Your settings and paired tablets live in %USERPROFILE%\.tabletdock and are never touched.
# For testing: TABLETDOCK_ZIP (another zip), TABLETDOCK_DIR (another folder), TABLETDOCK_FILES_ONLY=1 (no shortcuts, no start).
function Install-TabletDock {
  $ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
  $dir = if ($env:TABLETDOCK_DIR) { $env:TABLETDOCK_DIR } else { Join-Path $env:LOCALAPPDATA 'TabletDock' }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('tabletdock-' + [guid]::NewGuid().ToString('N'))
  $filesOnly = $env:TABLETDOCK_FILES_ONLY -eq '1'
  if (-not $filesOnly) {
    $running = $false
    try { $running = (Invoke-RestMethod 'http://127.0.0.1:8916/api/me' -TimeoutSec 2).ok -eq $true } catch { }
    if ($running) { Write-Host 'TabletDock is running. Close its window, then run this again.' -ForegroundColor Yellow; return }
  }
  if ((Test-Path $dir) -and -not (Test-Path (Join-Path $dir 'bin\tabletdock.mjs')) -and (Get-ChildItem $dir -Force | Select-Object -First 1)) {
    Write-Host "$dir already has other files in it, so nothing was changed." -ForegroundColor Yellow; return
  }
  New-Item -ItemType Directory -Force $tmp | Out-Null
  try {
    $zip = Join-Path $tmp 'tabletdock.zip'
    if ($env:TABLETDOCK_ZIP) { Copy-Item $env:TABLETDOCK_ZIP $zip }
    else {
      Write-Host 'Downloading TabletDock...'
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
      Invoke-WebRequest 'https://github.com/aviamin/tabletdock/archive/refs/heads/main.zip' -OutFile $zip -UseBasicParsing
    }
    Expand-Archive $zip (Join-Path $tmp 'x')
    $new = Get-ChildItem (Join-Path $tmp 'x') -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'bin\tabletdock.mjs') } | Select-Object -First 1
    if (-not $new) { throw 'The download did not contain TabletDock.' }
    if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
    New-Item -ItemType Directory -Force (Split-Path $dir) | Out-Null
    Move-Item $new.FullName $dir
  } finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
  Write-Host "TabletDock is in $dir"
  if ($filesOnly) { return }
  $start = Join-Path $dir 'Start TabletDock.cmd'
  $sh = New-Object -ComObject WScript.Shell
  foreach ($place in 'Desktop', 'Programs') {
    $s = $sh.CreateShortcut((Join-Path ([Environment]::GetFolderPath($place)) 'TabletDock.lnk'))
    $s.TargetPath = $start; $s.WorkingDirectory = $dir; $s.Description = 'TabletDock'; $s.Save()
  }
  Start-Process $start -WorkingDirectory $dir
}
Install-TabletDock
