# Runs Eris.cmd without a window and puts an icon in the tray, next to the clock.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$first = $false
$mutex = New-Object Threading.Mutex($true, 'Local\ErisTray', [ref]$first)
if (-not $first) { Start-Process 'http://localhost:4777'; exit }

$data = if ($env:ERIS_DIR) { $env:ERIS_DIR } else { Join-Path $env:USERPROFILE '.eris' }
[void](New-Item -ItemType Directory -Force $data)
$log = Join-Path $data 'eris.log'
$script:eris = $null
$script:showCode = $false

function Start-Eris {
  $info = New-Object Diagnostics.ProcessStartInfo 'cmd.exe'
  $info.Arguments = "/d /c `"`"$PSScriptRoot\Eris.cmd`" > `"$log`" 2>&1 < nul`""
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $script:eris = [Diagnostics.Process]::Start($info)
}
function Stop-Eris {
  if ($script:eris -and -not $script:eris.HasExited) {
    taskkill.exe /PID $script:eris.Id /T /F | Out-Null
    [void]$script:eris.WaitForExit(5000)
  }
  $script:eris = $null
}

$tray = New-Object Windows.Forms.NotifyIcon
$tray.Icon = [Drawing.Icon]::FromHandle((New-Object Drawing.Bitmap "$PSScriptRoot\public\icon-192.png").GetHicon())
$tray.Text = 'Eris'
$tray.Visible = $true
$tray.add_MouseClick({ if ($_.Button -eq 'Left') { Start-Process 'http://localhost:4777' } })

$menu = New-Object Windows.Forms.ContextMenuStrip
[void]$menu.Items.Add('Open Eris', $null, { Start-Process 'http://localhost:4777' })
[void]$menu.Items.Add('Restart and show pairing code', $null, { Stop-Eris; $script:showCode = $true; Start-Eris })
[void]$menu.Items.Add('Show log', $null, { Start-Process notepad.exe "`"$log`"" })
[void]$menu.Items.Add('Quit Eris', $null, { Stop-Eris; $tray.Visible = $false; [Windows.Forms.Application]::Exit() })
$tray.ContextMenuStrip = $menu

$timer = New-Object Windows.Forms.Timer
$timer.Interval = 1000
$timer.add_Tick({
  if ($script:eris -and $script:eris.HasExited) {
    $script:eris = $null
    $script:showCode = $false
    $tray.ShowBalloonTip(10000, 'Eris stopped', 'Right-click the Eris icon to restart it or see the log.', 'Warning')
  }
  if ($script:showCode -and (Get-Content $log -Raw -ErrorAction SilentlyContinue) -match 'Pairing code:\s+(\d{4} \d{4})') {
    $script:showCode = $false
    [void][Windows.Forms.MessageBox]::Show("$($Matches[1])`n`nWorks once, for 10 minutes.", 'Eris pairing code')
  }
})
$timer.Start()
Start-Eris
[Windows.Forms.Application]::Run()
