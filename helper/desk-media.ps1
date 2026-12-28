# TabletDock helper: the Windows media session reader.
# Run by the helper, once, as: powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File desk-media.ps1
# Windows PowerShell 5.1. Reads GlobalSystemMediaTransportControlsSessionManager through the AsTask pattern.
# Spotify only: it reads and commands the Spotify session picked from GetSessions() (the playing one,
# else the first; see Get-DockSpotifySession), never the session Windows calls current, so a browser tab is never read.
# stdout, one JSON line each:
#   { app, title, artist, album, durationMs, positionMs, playing, shuffle, repeat, can }  on every change, and every 1 s while playing
#     (repeat is the MediaPlaybackAutoRepeatMode name: None, Track or List; can: play, pause, next, prev, seek, shuffle, repeat)
#   { "art": "<base64 jpeg>" }   once per track (a second time if it changed by the third poll): the cover scaled to at most 300 px, JPEG quality 80, dropped if over 46 KB
#   { "none": true }             when there is no Spotify session
#   { "done": true|false }       the answer to each command line (false with no Spotify session)
# stdin, one line each, exactly: {"cmd":"play"|"pause"|"next"|"previous"}, {"cmd":"seek","ms":N},
#   {"cmd":"shuffle","on":B} or {"cmd":"repeat","mode":"off|all|one"}. Any other line is ignored (no answer).
# It exits when stdin closes (the helper is gone). Nothing is ever logged: track text only goes to stdout.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Media.MediaPlaybackAutoRepeatMode, Windows.Media, ContentType = WindowsRuntime]

$asTaskOp = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

# The result of a WinRT IAsyncOperation<type>, waiting at most $ms.
function Wait-DockOp($op, [Type]$type, [int]$ms = 2000) {
  $task = $asTaskOp.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait($ms)) { throw 'timed out' }
  $task.Result
}

function Write-DockLine($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 3))
  [Console]::Out.Flush()
}

$MaxArt = 46 * 1024
$MaxPx = 300
$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1

$null = [Windows.Storage.Streams.IInputStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$asStreamForRead = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [Type[]]@([Windows.Storage.Streams.IInputStream]))

# The cover as base64 JPEG, or $null when there is none or it is too big.
function Get-DockArt($ref) {
  $ras = Wait-DockOp ($ref.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType]) 3000
  $ms = New-Object System.IO.MemoryStream
  try {
    # Through reflection: PowerShell's binder can't match the WinRT stream to the IInputStream overload.
    $net = $asStreamForRead.Invoke($null, @($ras))
    try { $net.CopyTo($ms) } finally { $net.Dispose() }
  } finally { try { $ras.Dispose() } catch { } }
  if ($ms.Length -le 0 -or $ms.Length -gt 20MB) { $ms.Dispose(); return $null }
  $ms.Position = 0
  $bytes = $null
  $img = [System.Drawing.Image]::FromStream($ms)
  try {
    $scale = [Math]::Min(1.0, $MaxPx / [double][Math]::Max($img.Width, $img.Height))
    $w = [Math]::Max(1, [int][Math]::Round($img.Width * $scale))
    $h = [Math]::Max(1, [int][Math]::Round($img.Height * $scale))
    $bmp = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.DrawImage($img, 0, 0, $w, $h)
      } finally { $g.Dispose() }
      $params = New-Object System.Drawing.Imaging.EncoderParameters 1
      $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]80)
      $out = New-Object System.IO.MemoryStream
      try { $bmp.Save($out, $jpegCodec, $params); $bytes = $out.ToArray() } finally { $out.Dispose() }
    } finally { $bmp.Dispose() }
  } finally { $img.Dispose(); $ms.Dispose() }
  if ($null -eq $bytes -or $bytes.Length -gt $MaxArt) { return $null }
  [Convert]::ToBase64String($bytes)
}

# The Spotify media session ids: the desktop app's Spotify.exe, any path ending in \Spotify.exe, or
# the Microsoft Store build's SpotifyAB.SpotifyMusic_<id>!Spotify. -match is case-insensitive. The helper's
# isSpotifyApp uses the same rule.
$SpotifyIdPattern = '^(?:.*\\)?spotify\.exe$|^SpotifyAB\.SpotifyMusic_[a-z0-9]+!Spotify$'

# The Spotify session: among all the sessions whose id is Spotify, the one that is playing, else the first; $null when
# there is none. Whatever Windows calls the current session (a browser tab, say) is never used.
function Get-DockSpotifySession {
  $first = $null
  foreach ($s in @($script:mgr.GetSessions())) {
    if ($null -eq $s -or [string]$s.SourceAppUserModelId -notmatch $script:SpotifyIdPattern) { continue }
    if ($null -eq $first) { $first = $s }
    try { if ([string]($s.GetPlaybackInfo().PlaybackStatus) -eq 'Playing') { return $s } } catch { }
  }
  return $first
}

# Runs one command line; answers { done } for a valid one, nothing for anything else.
function Invoke-DockCommand([string]$line) {
  $c = $null
  try { $c = $line | ConvertFrom-Json } catch { return }
  if ($c -isnot [System.Management.Automation.PSCustomObject]) { return }
  $names = @($c.PSObject.Properties | ForEach-Object { $_.Name })
  $cmd = $c.cmd
  $ok = $false
  if ($names.Count -eq 1 -and $cmd -in @('play', 'pause', 'next', 'previous')) {
  } elseif ($cmd -eq 'seek' -and $names.Count -eq 2 -and ($c.ms -is [int] -or $c.ms -is [long] -or $c.ms -is [double]) -and $c.ms -ge 0 -and $c.ms -le 86400000) {
  } elseif ($cmd -eq 'shuffle' -and $names.Count -eq 2 -and $c.on -is [bool]) {
  } elseif ($cmd -eq 'repeat' -and $names.Count -eq 2 -and $c.mode -in @('off', 'all', 'one')) {
  } else { return }
  try {
    $s = Get-DockSpotifySession
    if ($null -ne $s) {
      $op = switch ($cmd) {
        'play' { $s.TryPlayAsync() }
        'pause' { $s.TryPauseAsync() }
        'next' { $s.TrySkipNextAsync() }
        'previous' { $s.TrySkipPreviousAsync() }
        'seek' { $s.TryChangePlaybackPositionAsync([long]$s.GetTimelineProperties().StartTime.Ticks + [long][Math]::Round($c.ms) * 10000) }
        'shuffle' { $s.TryChangeShuffleActiveAsync([bool]$c.on) }
        'repeat' {
          $mode = switch ($c.mode) { 'off' { 'None' } 'one' { 'Track' } 'all' { 'List' } }
          $s.TryChangeAutoRepeatModeAsync([Windows.Media.MediaPlaybackAutoRepeatMode]$mode)
        }
      }
      $ok = [bool](Wait-DockOp $op ([bool]) 2500)
    }
  } catch { $ok = $false }
  Write-DockLine ([ordered]@{ done = $ok })
  $script:force = $true
}

try {
  $script:mgr = Wait-DockOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]) 10000
} catch { exit 1 }

# stdin is read on the thread pool (StreamReader.ReadLineAsync), so the loop never blocks on it.
$stdin = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), $utf8
$read = $stdin.ReadLineAsync()

$PollMs = 400
$script:force = $true
$lastKey = $null
$lastPos = -1
$lastEmit = [DateTime]::MinValue
$hadNone = $false
$trackKey = $null
$trackPolls = 0
$artTries = 0
$artSent = $false
$artLast = $null
$artPrev = $null
$artChecked = $false
$fails = 0

while ($true) {
  # Commands first: every line that has arrived.
  try {
    while ($read.IsCompleted) {
      if ($read.IsFaulted) { exit 0 }
      $line = $read.Result
      if ($null -eq $line) { exit 0 }  # stdin closed: the helper is gone
      Invoke-DockCommand $line
      $read = $stdin.ReadLineAsync()
    }
  } catch { exit 0 }

  try {
    $s = Get-DockSpotifySession
    if ($null -eq $s) {
      if (-not $hadNone -or $script:force) { Write-DockLine ([ordered]@{ none = $true }) }
      $hadNone = $true
      $script:force = $false
      $trackKey = $null
      $lastKey = $null
    } else {
      $hadNone = $false
      $props = Wait-DockOp ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]) 2000
      $info = $s.GetPlaybackInfo()
      $tl = $s.GetTimelineProperties()
      $ctl = $info.Controls
      $playing = [string]$info.PlaybackStatus -eq 'Playing'
      $start = $tl.StartTime.TotalMilliseconds
      $dur = [Math]::Max(0, [long][Math]::Round($tl.EndTime.TotalMilliseconds - $start))
      $pos = $tl.Position.TotalMilliseconds - $start
      if ($playing -and $tl.LastUpdatedTime.Year -gt 2000) {
        $pos += ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalMilliseconds
      }
      if ($dur -gt 0) { $pos = [Math]::Min($pos, $dur) }
      $pos = [Math]::Max(0, [long][Math]::Round($pos))
      $repeat = [string]$info.AutoRepeatMode
      if (-not $repeat) { $repeat = 'None' }
      $app = [string]$s.SourceAppUserModelId
      $title = [string]$props.Title
      $artist = [string]$props.Artist
      $album = [string]$props.AlbumTitle
      $can = [ordered]@{
        play = [bool]$ctl.IsPlayEnabled; pause = [bool]$ctl.IsPauseEnabled; next = [bool]$ctl.IsNextEnabled
        prev = [bool]$ctl.IsPreviousEnabled; seek = [bool]$ctl.IsPlaybackPositionEnabled
        shuffle = [bool]$ctl.IsShuffleEnabled; repeat = [bool]$ctl.IsRepeatEnabled
      }
      $shuffle = $info.IsShuffleActive -eq $true
      $key = (@($app, $title, $artist, $album, $dur, $playing, $shuffle, $repeat, ($can.Values -join ',')) -join "`n")
      $now = [DateTime]::UtcNow
      $due = $script:force -or $key -ne $lastKey -or
        ($playing -and ($now - $lastEmit).TotalMilliseconds -ge 1000) -or
        (-not $playing -and [Math]::Abs($pos - $lastPos) -ge 1000)
      if ($due) {
        Write-DockLine ([ordered]@{
          app = $app; title = $title; artist = $artist; album = $album; durationMs = $dur; positionMs = $pos
          playing = $playing; shuffle = $shuffle; repeat = $repeat; can = $can
        })
        $lastKey = $key
        $lastPos = $pos
        $lastEmit = $now
        $script:force = $false
      }

      # The cover, read on the first poll of a track so it shows at once, and tried a few times while the player has
      # none yet. Some players still hand out the last cover right at the change: a read that gives the previous
      # track's cover is not sent and is read again on the next poll, up to the sixth (after that it counts, since
      # songs on one album share a cover). A cover read before the third poll is also read once more there and sent
      # again only if it changed (the helper keeps the newer one).
      $tk = (@($app, $title, $artist, $album) -join "`n")
      if ($tk -ne $trackKey) {
        if ($null -ne $artLast) { $artPrev = $artLast }
        $trackKey = $tk; $trackPolls = 0; $artTries = 0; $artSent = $false; $artLast = $null; $artChecked = $false
      }
      $trackPolls++
      $recheck = $artSent -and -not $artChecked -and $trackPolls -ge 3 -and $trackPolls -le 8
      if ($recheck -or (-not $artSent -and $artTries -lt 10)) {
        if (-not $recheck) { $artTries++ }
        if ($null -ne $props.Thumbnail) {
          # A read that throws (the player not ready yet) is tried again on the next poll; a cover that is too big is not.
          try {
            $b64 = Get-DockArt $props.Thumbnail
            if ($b64 -and $b64 -eq $artPrev -and $trackPolls -lt 6) { throw 'still the last track''s cover' }
            if ($b64 -and $b64 -ne $artLast) { Write-DockLine ([ordered]@{ art = $b64 }); $artLast = $b64 }
            if ($trackPolls -ge 3 -and $b64 -ne $artPrev) { $artChecked = $true } # one accepted as the last track's is re-read on 7 and 8
            $artSent = $true
          } catch { }
        }
      }
    }
    $fails = 0
  } catch {
    $fails++
    if ($fails -ge 50) { exit 2 }  # the helper starts a fresh reader
  }

  # Wait for the next poll, or less when a command line arrives.
  try { [void]$read.Wait($PollMs) } catch { }
}
