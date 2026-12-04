<#
  Taskoora printer helper (Windows PowerShell 5.1+, no other software needed).
  Prints receipts from the POS straight to this computer's printer, without the browser's print window.

  Setup (normally run by the setup file downloaded from Settings > Receipt printers):
    powershell -ExecutionPolicy Bypass -File pos-printer-helper.ps1 -Install -Server <POS API address> -Code <pairing code>
  Remove:
    powershell -ExecutionPolicy Bypass -File pos-printer-helper.ps1 -Uninstall
  Render a layout to an image (checking, no printer needed):
    powershell -ExecutionPolicy Bypass -File pos-printer-helper.ps1 -LayoutFile layout.json -PreviewFile receipt.png

  The helper keeps its key encrypted for this Windows user (DPAPI) in %LOCALAPPDATA%\TaskooraPrinter.
#>
param(
  [switch]$Install,
  [switch]$Uninstall,
  [string]$Server,
  [string]$Code,
  [string]$LayoutFile,
  [string]$PreviewFile,
  [string]$EscPosFile,
  [switch]$Once
)

$ErrorActionPreference = 'Stop'
$Version = '1.0.0'
$AppDir = Join-Path $env:LOCALAPPDATA 'TaskooraPrinter'
$ConfigPath = Join-Path $AppDir 'config.json'
$LogPath = Join-Path $AppDir 'helper.log'
$TaskName = 'Taskoora Printer Helper'
$ScriptTarget = Join-Path $AppDir 'pos-printer-helper.ps1'
$Rupee = [string][char]0x20B9
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Drawing

function Write-Log([string]$Message) {
  try {
    if (-not (Test-Path $AppDir)) { New-Item -ItemType Directory -Force -Path $AppDir | Out-Null }
    if ((Test-Path $LogPath) -and ((Get-Item $LogPath).Length -gt 1MB)) { Move-Item -Force $LogPath "$LogPath.1" }
    Add-Content -Path $LogPath -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
  } catch { }
}

function Get-PrinterReport {
  $names = @(); $default = ''
  try {
    $list = @(Get-CimInstance -ClassName Win32_Printer)
    $names = @($list | ForEach-Object { $_.Name })
    $match = $list | Where-Object { $_.Default } | Select-Object -First 1
    if ($match) { $default = $match.Name }
  } catch { }
  return @{ computer = $env:COMPUTERNAME; printers = $names; default_printer = $default; version = $Version }
}

function Save-Config($Config, [string]$Key) {
  if (-not (Test-Path $AppDir)) { New-Item -ItemType Directory -Force -Path $AppDir | Out-Null }
  $protected = ConvertTo-SecureString $Key -AsPlainText -Force | ConvertFrom-SecureString
  $data = @{ server = $Config.server; agent_id = $Config.agent_id; key_protected = $protected; name = $Config.name }
  $data | ConvertTo-Json | Set-Content -Path $ConfigPath -Encoding UTF8
}

function Read-Config {
  if (-not (Test-Path $ConfigPath)) { throw 'This helper is not set up yet. Run the setup file from Settings > Receipt printers.' }
  $config = Get-Content -Raw -Path $ConfigPath | ConvertFrom-Json
  $secure = ConvertTo-SecureString $config.key_protected
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
  return @{ server = $config.server; agent_id = $config.agent_id; key = $key; name = $config.name }
}

function Read-ErrorMessage($ErrorRecord) {
  try {
    $response = $ErrorRecord.Exception.Response
    if ($response) {
      $reader = New-Object IO.StreamReader($response.GetResponseStream())
      $body = $reader.ReadToEnd() | ConvertFrom-Json
      if ($body.error.message) { return $body.error.message }
      if ($body.message) { return $body.message }
    }
  } catch { }
  return $ErrorRecord.Exception.Message
}

function Invoke-Api([string]$Method, [string]$Path, $Body) {
  $parameters = @{
    Method = $Method; Uri = ($script:Config.server.TrimEnd('/') + '/api/printer' + $Path); UseBasicParsing = $true; TimeoutSec = 30
    Headers = @{ 'x-printer-agent-id' = $script:Config.agent_id; 'x-printer-agent-key' = $script:Config.key }
    ContentType = 'application/json; charset=utf-8'
  }
  if ($null -ne $Body) { $parameters.Body = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 8 -Compress)) }
  $response = Invoke-WebRequest @parameters
  if ($response.StatusCode -eq 204) { return $null }
  $text = [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray())
  if (-not $text) { return $null }
  return ($text | ConvertFrom-Json)
}

# ---------- Drawing (Windows printers and previews) ----------

function Get-LayoutFonts {
  $family = 'Segoe UI'
  return @{
    small = New-Object Drawing.Font($family, 7.5, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Point)
    normal = New-Object Drawing.Font($family, 9, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Point)
    large = New-Object Drawing.Font($family, 12, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Point)
    smallBold = New-Object Drawing.Font($family, 7.5, [Drawing.FontStyle]::Bold, [Drawing.GraphicsUnit]::Point)
    normalBold = New-Object Drawing.Font($family, 9, [Drawing.FontStyle]::Bold, [Drawing.GraphicsUnit]::Point)
    largeBold = New-Object Drawing.Font($family, 12, [Drawing.FontStyle]::Bold, [Drawing.GraphicsUnit]::Point)
  }
}

function Select-Font($Fonts, $Line) {
  $size = 'normal'
  if ($Line.size -eq 'small' -or $Line.size -eq 'large') { $size = $Line.size }
  if ($Line.bold) { return $Fonts[$size + 'Bold'] }
  return $Fonts[$size]
}

# Draws lines from $Start on a Graphics in millimetres. With $Measure only the height is worked out.
# Returns @{ Next = index after the last line drawn; Height = millimetres used }.
function Write-Layout($Graphics, $Layout, [double]$Width, [int]$Start, [double]$MaxHeight, [bool]$Measure) {
  $fonts = Get-LayoutFonts
  $brush = [Drawing.Brushes]::Black
  $y = 0.0
  $index = $Start
  $lines = @($Layout.lines)
  $left = New-Object Drawing.StringFormat
  $center = New-Object Drawing.StringFormat; $center.Alignment = [Drawing.StringAlignment]::Center
  $right = New-Object Drawing.StringFormat; $right.Alignment = [Drawing.StringAlignment]::Far
  $noWrap = New-Object Drawing.StringFormat; $noWrap.FormatFlags = [Drawing.StringFormatFlags]::NoWrap
  while ($index -lt $lines.Count) {
    $line = $lines[$index]
    $height = 0.0
    if ($line.t -eq 'text') {
      $font = Select-Font $fonts $line
      $format = $left
      if ($line.align -eq 'center') { $format = $center } elseif ($line.align -eq 'right') { $format = $right }
      $height = $Graphics.MeasureString([string]$line.text, $font, [int][Math]::Floor($Width * 100) / 100.0, $format).Height
      if (($y + $height) -gt $MaxHeight -and $index -gt $Start) { break }
      if (-not $Measure) { $Graphics.DrawString([string]$line.text, $font, $brush, ([Drawing.RectangleF]::new([single](0), [single]($y), [single]($Width), [single]($height + 1))), $format) }
    } elseif ($line.t -eq 'row') {
      $font = Select-Font $fonts $line
      $rightWidth = $Graphics.MeasureString([string]$line.right, $font, 1000, $noWrap).Width
      $rightHeight = $Graphics.MeasureString([string]$line.right, $font, 1000, $noWrap).Height
      $leftWidth = $Width - $rightWidth - 2
      if ($leftWidth -lt ($Width * 0.25)) {
        # A long value (e.g. an invoice number on 58 mm paper): label on one line, value right-aligned below.
        $leftHeight = $Graphics.MeasureString([string]$line.left, $font, [single]$Width, $left).Height
        $height = $leftHeight + $rightHeight
        if (($y + $height) -gt $MaxHeight -and $index -gt $Start) { break }
        if (-not $Measure) {
          $Graphics.DrawString([string]$line.left, $font, $brush, ([Drawing.RectangleF]::new([single](0), [single]($y), [single]($Width), [single]($leftHeight + 1))), $left)
          $Graphics.DrawString([string]$line.right, $font, $brush, ([Drawing.RectangleF]::new([single](0), [single]($y + $leftHeight), [single]($Width), [single]($rightHeight + 1))), $right)
        }
      } else {
        $leftHeight = $Graphics.MeasureString([string]$line.left, $font, [single]$leftWidth, $left).Height
        $height = [Math]::Max($leftHeight, $rightHeight)
        if (($y + $height) -gt $MaxHeight -and $index -gt $Start) { break }
        if (-not $Measure) {
          $Graphics.DrawString([string]$line.left, $font, $brush, ([Drawing.RectangleF]::new([single](0), [single]($y), [single]($leftWidth), [single]($height + 1))), $left)
          $Graphics.DrawString([string]$line.right, $font, $brush, ([Drawing.RectangleF]::new([single](0), [single]($y), [single]($Width), [single]($rightHeight + 1))), $right)
        }
      }
    } elseif ($line.t -eq 'rule') {
      $height = 2.5
      if (($y + $height) -gt $MaxHeight -and $index -gt $Start) { break }
      if (-not $Measure) {
        $pen = New-Object Drawing.Pen([Drawing.Color]::Black, 0.2)
        $pen.DashStyle = [Drawing.Drawing2D.DashStyle]::Dash
        $Graphics.DrawLine($pen, 0, $y + 1.25, $Width, $y + 1.25)
        $pen.Dispose()
      }
    } elseif ($line.t -eq 'qr') {
      $modules = [int]$line.modules
      $size = [Math]::Min(30.0, $Width * 0.5)
      $cell = $size / ($modules + 2)
      $height = $size + 2
      if (($y + $height) -gt $MaxHeight -and $index -gt $Start) { break }
      if (-not $Measure) {
        $x0 = ($Width - $size) / 2 + $cell
        $y0 = $y + 1 + $cell
        $bits = [string]$line.bits
        for ($row = 0; $row -lt $modules; $row++) {
          for ($col = 0; $col -lt $modules; $col++) {
            if ($bits[$row * $modules + $col] -eq '1') { $Graphics.FillRectangle($brush, [single]($x0 + $col * $cell), [single]($y0 + $row * $cell), [single]($cell + 0.02), [single]($cell + 0.02)) }
          }
        }
      }
    }
    $y += $height
    $index++
  }
  foreach ($font in $fonts.Values) { $font.Dispose() }
  return @{ Next = $index; Height = $y }
}

function Get-PrintWidth($Layout) {
  # Printable width: 80 mm paper prints about 72 mm, 58 mm paper about 48 mm.
  if ([int]$Layout.paper_mm -eq 58) { return 48.0 }
  return 72.0
}

function Save-Preview($Layout, [string]$Path) {
  $width = Get-PrintWidth $Layout
  $dpi = 203
  $probe = New-Object Drawing.Bitmap(10, 10)
  $probe.SetResolution($dpi, $dpi)
  $graphics = [Drawing.Graphics]::FromImage($probe)
  $graphics.PageUnit = [Drawing.GraphicsUnit]::Millimeter
  $measured = Write-Layout $graphics $Layout $width 0 100000 $true
  $graphics.Dispose(); $probe.Dispose()
  $pixelsWide = [int][Math]::Ceiling(($width + 4) / 25.4 * $dpi)
  $pixelsHigh = [int][Math]::Ceiling(($measured.Height + 6) / 25.4 * $dpi)
  $bitmap = New-Object Drawing.Bitmap($pixelsWide, $pixelsHigh)
  $bitmap.SetResolution($dpi, $dpi)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $graphics.Clear([Drawing.Color]::White)
  $graphics.PageUnit = [Drawing.GraphicsUnit]::Millimeter
  $graphics.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $graphics.TranslateTransform(2, 3)
  [void](Write-Layout $graphics $Layout $width 0 100000 $false)
  $graphics.Dispose()
  $bitmap.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
}

function Send-ToWindowsPrinter($Layout, [string]$PrinterName, [string]$Title) {
  $document = New-Object Drawing.Printing.PrintDocument
  if ($PrinterName) { $document.PrinterSettings.PrinterName = $PrinterName }
  if (-not $document.PrinterSettings.IsValid) { throw "Printer '$PrinterName' was not found on this computer. Choose another printer in Settings." }
  if ($env:TASKOORA_PRINT_TO_FILE) { $document.PrinterSettings.PrintToFile = $true; $document.PrinterSettings.PrintFileName = $env:TASKOORA_PRINT_TO_FILE }
  $document.DocumentName = $Title
  $document.PrintController = New-Object Drawing.Printing.StandardPrintController
  $width = Get-PrintWidth $Layout
  # Receipt paper is as long as the receipt: measure first, then ask the driver for that paper size.
  $probe = New-Object Drawing.Bitmap(10, 10)
  $graphics = [Drawing.Graphics]::FromImage($probe)
  $graphics.PageUnit = [Drawing.GraphicsUnit]::Millimeter
  $measured = Write-Layout $graphics $Layout $width 0 100000 $true
  $graphics.Dispose(); $probe.Dispose()
  $paperWidth = [int][Math]::Round([double]$Layout.paper_mm / 25.4 * 100)
  $paperHeight = [int][Math]::Round(($measured.Height + 12) / 25.4 * 100)
  $document.DefaultPageSettings.PaperSize = New-Object Drawing.Printing.PaperSize('Receipt', $paperWidth, [Math]::Max($paperHeight, 100))
  $document.DefaultPageSettings.Margins = New-Object Drawing.Printing.Margins(0, 0, 0, 0)
  $script:PrintState = @{ Index = 0; Layout = $Layout; Width = $width }
  $document.add_PrintPage({
    param($sender, $eventArgs)
    $state = $script:PrintState
    $graphics = $eventArgs.Graphics
    $graphics.PageUnit = [Drawing.GraphicsUnit]::Millimeter
    $printableWidth = $eventArgs.PageSettings.PrintableArea.Width * 0.254
    $useWidth = [Math]::Min($state.Width, [Math]::Max(30, $printableWidth - 2))
    $pageHeight = $eventArgs.PageSettings.PrintableArea.Height * 0.254 - 4
    $graphics.TranslateTransform(1, 2)
    $result = Write-Layout $graphics $state.Layout $useWidth $state.Index $pageHeight $false
    $state.Index = $result.Next
    $eventArgs.HasMorePages = $state.Index -lt @($state.Layout.lines).Count
  })
  try { $document.Print() } finally { $document.Dispose() }
}

# ---------- Network receipt printers (ESC/POS over TCP, port 9100) ----------

function ConvertTo-Ascii([string]$Text) {
  $value = $Text.Replace($Rupee, 'Rs.').Replace([string][char]0x00B7, '-')
  $builder = New-Object Text.StringBuilder
  foreach ($character in $value.ToCharArray()) { if ([int]$character -ge 32 -and [int]$character -le 126) { [void]$builder.Append($character) } else { [void]$builder.Append('?') } }
  return $builder.ToString()
}

function Split-Text([string]$Text, [int]$Columns) {
  $result = @(); $current = ''
  foreach ($word in ($Text -split ' ')) {
    while ($word.Length -gt $Columns) { if ($current) { $result += $current; $current = '' }; $result += $word.Substring(0, $Columns); $word = $word.Substring($Columns) }
    if (-not $current) { $current = $word } elseif (($current.Length + 1 + $word.Length) -le $Columns) { $current = "$current $word" } else { $result += $current; $current = $word }
  }
  if ($current -or -not $result.Count) { $result += $current }
  return $result
}

function ConvertTo-EscPos($Layout) {
  $columns = 48
  if ([int]$Layout.paper_mm -eq 58) { $columns = 32 }
  $bytes = New-Object 'System.Collections.Generic.List[byte]'
  $add = { param([byte[]]$values) foreach ($value in $values) { $bytes.Add($value) } }
  $addText = { param([string]$value) foreach ($value in [Text.Encoding]::ASCII.GetBytes($value + "`n")) { $bytes.Add($value) } }
  & $add @(0x1B, 0x40, 0x1B, 0x74, 0x00)
  foreach ($line in @($Layout.lines)) {
    $large = $line.size -eq 'large'
    $width = $columns
    if ($large) { $width = [int]($columns / 2) }
    $alignment = 0
    if ($line.align -eq 'center') { $alignment = 1 } elseif ($line.align -eq 'right') { $alignment = 2 }
    if ($line.t -eq 'text') {
      & $add @(0x1B, 0x61, [byte]$alignment, 0x1B, 0x45, [byte]([int][bool]$line.bold), 0x1D, 0x21, [byte]$(if ($large) { 0x11 } else { 0x00 }))
      foreach ($part in (Split-Text (ConvertTo-Ascii ([string]$line.text)) $width)) { & $addText $part }
    } elseif ($line.t -eq 'row') {
      & $add @(0x1B, 0x61, 0x00, 0x1B, 0x45, [byte]([int][bool]$line.bold), 0x1D, 0x21, [byte]$(if ($large) { 0x11 } else { 0x00 }))
      $leftText = ConvertTo-Ascii ([string]$line.left); $rightText = ConvertTo-Ascii ([string]$line.right)
      if (($leftText.Length + 1 + $rightText.Length) -le $width) { & $addText ($leftText + (' ' * ($width - $leftText.Length - $rightText.Length)) + $rightText) }
      else { foreach ($part in (Split-Text $leftText $width)) { & $addText $part }; & $addText ((' ' * [Math]::Max(0, $width - $rightText.Length)) + $rightText) }
    } elseif ($line.t -eq 'rule') {
      & $add @(0x1B, 0x61, 0x00, 0x1B, 0x45, 0x00, 0x1D, 0x21, 0x00)
      & $addText ('-' * $columns)
    } elseif ($line.t -eq 'qr') {
      # The printer draws the QR code itself (GS ( k, model 2).
      $data = [Text.Encoding]::ASCII.GetBytes([string]$line.data)
      $length = $data.Length + 3
      & $add @(0x1B, 0x61, 0x01, 0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00, 0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, 0x06, 0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, 0x31)
      & $add @(0x1D, 0x28, 0x6B, [byte]($length % 256), [byte][Math]::Floor($length / 256), 0x31, 0x50, 0x30)
      & $add $data
      & $add @(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30, 0x0A)
    }
  }
  & $add @(0x1B, 0x61, 0x00, 0x1D, 0x21, 0x00, 0x1B, 0x64, 0x04, 0x1D, 0x56, 0x42, 0x00)
  return $bytes.ToArray()
}

function Send-ToNetworkPrinter($Layout, [string]$Address) {
  $hostName = $Address; $port = 9100
  if ($Address -match '^(.+):(\d+)$') { $hostName = $Matches[1]; $port = [int]$Matches[2] }
  $data = ConvertTo-EscPos $Layout
  $client = New-Object Net.Sockets.TcpClient
  try {
    $connect = $client.BeginConnect($hostName, $port, $null, $null)
    if (-not $connect.AsyncWaitHandle.WaitOne(5000)) { throw "The printer at $Address did not answer. Check that it is on and connected to the network." }
    $client.EndConnect($connect)
    $stream = $client.GetStream()
    $stream.Write($data, 0, $data.Length)
    $stream.Flush()
  } finally { $client.Close() }
}

function Invoke-Job($Job) {
  $settings = $script:Settings
  try {
    $layout = $Job.payload.layout
    $copies = [Math]::Max(1, [int]$Job.copies)
    for ($copy = 1; $copy -le $copies; $copy++) {
      if ($settings.mode -eq 'network') { Send-ToNetworkPrinter $layout $settings.network_address } else { Send-ToWindowsPrinter $layout $settings.printer_name ([string]$Job.title) }
    }
    [void](Invoke-Api 'POST' "/agent/jobs/$($Job.id)/complete" @{})
    Write-Log "Printed $($Job.title)"
  } catch {
    $message = $_.Exception.Message
    Write-Log "Could not print $($Job.title): $message"
    try { [void](Invoke-Api 'POST' "/agent/jobs/$($Job.id)/fail" @{ error = $message }) } catch { }
  }
}

function Start-Helper {
  $mutex = New-Object Threading.Mutex($false, 'Local\TaskooraPrinterHelper')
  if (-not $mutex.WaitOne(0)) { Write-Log 'Another copy is already running.'; return }
  $script:Config = Read-Config
  $script:Settings = @{ printer_name = ''; mode = 'windows'; network_address = ''; paper_mm = 80 }
  $lastBeat = [DateTime]::MinValue
  Write-Log "Printer helper $Version started for $($script:Config.name)"
  while ($true) {
    try {
      if (((Get-Date) - $lastBeat).TotalSeconds -ge 30) {
        $beat = Invoke-Api 'POST' '/agent/heartbeat' (Get-PrinterReport)
        if ($beat.data.config) { $script:Settings = $beat.data.config }
        $lastBeat = Get-Date
      }
      $claim = Invoke-Api 'POST' '/agent/claim-next' @{}
      if ($claim -and $claim.data) { Invoke-Job $claim.data; continue }
    } catch {
      $status = 0
      try { $status = [int]$_.Exception.Response.StatusCode } catch { }
      if ($status -eq 401) { Write-Log 'This helper was removed or set up again in Settings. Run the setup file again.'; Start-Sleep -Seconds 60 }
      else { Write-Log ("Connection problem: " + (Read-ErrorMessage $_)); Start-Sleep -Seconds 5 }
    }
    if ($Once) { break }
    Start-Sleep -Seconds 2
  }
}

function Install-Helper {
  if (-not $Server -or -not $Code) { throw 'Setup needs -Server and -Code (download the setup file from Settings > Receipt printers).' }
  if (-not (Test-Path $AppDir)) { New-Item -ItemType Directory -Force -Path $AppDir | Out-Null }
  if ($PSCommandPath -and ((Resolve-Path $PSCommandPath).Path -ne $ScriptTarget)) { Copy-Item -Force $PSCommandPath $ScriptTarget }
  $report = Get-PrinterReport
  $body = @{ code = $Code; computer = $report.computer; printers = $report.printers; default_printer = $report.default_printer; version = $Version } | ConvertTo-Json -Compress
  try {
    $response = Invoke-WebRequest -Method Post -Uri ($Server.TrimEnd('/') + '/api/printer/agent/pair') -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -UseBasicParsing -TimeoutSec 60
  } catch { throw ('Pairing failed: ' + (Read-ErrorMessage $_)) }
  $paired = ([Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) | ConvertFrom-Json).data
  Save-Config @{ server = $Server.TrimEnd('/'); agent_id = $paired.agent_id; name = $paired.name } $paired.key
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($existing) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $ScriptTarget + '"')
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User ($env:USERDOMAIN + '\' + $env:USERNAME)
  $taskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $taskSettings -Description 'Prints Taskoora POS receipts on this computer.' | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  Write-Host ''
  Write-Host ("Connected as '" + $paired.name + "'.") -ForegroundColor Green
  $printer = $paired.config.printer_name
  if (-not $printer) { $printer = 'the Windows default printer' }
  Write-Host ("Receipts will print on " + $printer + ". Change the printer in Settings > Receipt printers.")
  Write-Host 'The helper starts by itself whenever this computer starts. You can close this window.'
  Write-Log ("Set up as " + $paired.name)
}

function Uninstall-Helper {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($existing) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
  if (Test-Path $ConfigPath) { Remove-Item -Force $ConfigPath }
  Write-Host 'The printer helper was removed from this computer. Remove it in Settings > Receipt printers too.'
}

if ($LayoutFile) {
  $layout = Get-Content -Raw -Encoding UTF8 -Path $LayoutFile | ConvertFrom-Json
  if ($PreviewFile) { Save-Preview $layout $PreviewFile; Write-Host "Preview saved to $PreviewFile" }
  if ($EscPosFile) { [IO.File]::WriteAllBytes($EscPosFile, (ConvertTo-EscPos $layout)); Write-Host "ESC/POS saved to $EscPosFile" }
  return
}
if ($Uninstall) { Uninstall-Helper; return }
if ($Install) {
  try { Install-Helper } catch { Write-Host $_.Exception.Message -ForegroundColor Red; Write-Log ("Setup failed: " + $_.Exception.Message); exit 1 }
  return
}
Start-Helper
