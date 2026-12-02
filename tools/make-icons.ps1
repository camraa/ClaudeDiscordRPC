# Draws the Rich Presence images into assets/ (run: powershell -File tools/make-icons.ps1 assets)
param([string]$OutDir = 'assets')
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $OutDir | Out-Null

function New-Canvas($size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'; $g.Clear([System.Drawing.Color]::Transparent)
  return $bmp, $g
}
function Color($hex) { return [System.Drawing.ColorTranslator]::FromHtml($hex) }

# Status badges: gradient circle + Segoe MDL2 glyph
$badges = @(
  @{ name = 'working';    top = '#4ADE80'; bottom = '#16A34A'; glyph = [char]0xE943 },  # code
  @{ name = 'thinking';   top = '#A5B4FC'; bottom = '#6366F1'; glyph = [char]0xEA80 },  # lightbulb
  @{ name = 'idle';       top = '#A1A1AA'; bottom = '#52525B'; glyph = [char]0xE708 },  # moon
  @{ name = 'waiting';    top = '#FCD34D'; bottom = '#F59E0B'; glyph = [char]0xE7BA },  # warning
  @{ name = 'compacting'; top = '#F9A8D4'; bottom = '#DB2777'; glyph = [char]0xE73F },  # collapse
  @{ name = 'chatting';   top = '#7DD3FC'; bottom = '#0284C7'; glyph = [char]0xE8BD }   # message
)
foreach ($b in $badges) {
  $bmp, $g = New-Canvas 256
  $rect = New-Object System.Drawing.Rectangle 8, 8, 240, 240
  $br = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, (Color $b.top), (Color $b.bottom), 90
  $g.FillEllipse($br, $rect)
  $font = New-Object System.Drawing.Font 'Segoe MDL2 Assets', 104, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
  $sf = New-Object System.Drawing.StringFormat; $sf.Alignment = 'Center'; $sf.LineAlignment = 'Center'
  $g.DrawString([string]$b.glyph, $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0, 6, 256, 256), $sf)
  $bmp.Save((Join-Path $OutDir "$($b.name).png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

# Large image: dark rounded tile with the orange sparkle mark
$bmp, $g = New-Canvas 512
$p = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 110; $m = 0; $w = 512
$p.AddArc($m, $m, 2*$r, 2*$r, 180, 90); $p.AddArc($w-2*$r, $m, 2*$r, 2*$r, 270, 90)
$p.AddArc($w-2*$r, $w-2*$r, 2*$r, 2*$r, 0, 90); $p.AddArc($m, $w-2*$r, 2*$r, 2*$r, 90, 90); $p.CloseFigure()
$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Rectangle 0, 0, 512, 512), (Color '#2B2522'), (Color '#141211'), 90
$g.FillPath($bg, $p)
function Star($cx, $cy, $R, $ri, $brush) {
  $pts = @()
  for ($i = 0; $i -lt 8; $i++) {
    $a = [Math]::PI / 4 * $i - [Math]::PI / 2
    $rad = if ($i % 2 -eq 0) { $R } else { $ri }
    $pts += New-Object System.Drawing.PointF ([float]($cx + $rad * [Math]::Cos($a))), ([float]($cy + $rad * [Math]::Sin($a)))
  }
  $sp = New-Object System.Drawing.Drawing2D.GraphicsPath; $sp.AddClosedCurve($pts, 0.12); $g.FillPath($brush, $sp)
}
$or = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Rectangle 60, 60, 400, 400), (Color '#FFB080'), (Color '#D2643F'), 90
Star 236 276 178 36 $or
Star 386 134 64 14 $or
$bmp.Save((Join-Path $OutDir 'claude.png'), [System.Drawing.Imaging.ImageFormat]::Png)
