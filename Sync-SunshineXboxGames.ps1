#Requires -Version 5.1
<#
.SYNOPSIS
    Scans installed Xbox / Game Pass PC games on CHAMPC, extracts official cover/logo PNGs, and syncs 1-tap tiles into Sunshine.
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Username,
    [Parameter(Mandatory = $true)]
    [string]$Password,
    [string]$SunshineUrl = 'https://localhost:47990',
    [string]$CoversDir = 'C:\Users\Public\Pictures\SunshineCovers'
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

Add-Type -AssemblyName System.Drawing

if (-not (Test-Path $CoversDir)) {
    New-Item -ItemType Directory -Path $CoversDir -Force | Out-Null
}

function Get-XboxCoverPng {
    param(
        [string]$PackageFamilyName,
        [string]$XboxFolderPath,
        [string]$TileName,
        [string]$OutDir
    )

    $safe = ($TileName -replace '[^a-zA-Z0-9]+', '_').Trim('_')
    $pngPath = Join-Path $OutDir ("xbox_{0}.png" -f $safe)

    $bestImg = $null
    $searchRoots = @()
    if ($XboxFolderPath -and (Test-Path $XboxFolderPath)) {
        $searchRoots += $XboxFolderPath
        $searchRoots += (Join-Path $XboxFolderPath 'Content')
        $searchRoots += (Join-Path $XboxFolderPath 'Content\Assets')
    }
    $pkg = Get-AppxPackage | Where-Object { $_.PackageFamilyName -eq $PackageFamilyName } | Select-Object -First 1
    if ($null -ne $pkg -and $pkg.InstallLocation -and (Test-Path $pkg.InstallLocation)) {
        $searchRoots += $pkg.InstallLocation
        $searchRoots += (Join-Path $pkg.InstallLocation 'Assets')
    }

    $candidates = @()
    foreach ($r in ($searchRoots | Select-Object -Unique)) {
        if (Test-Path $r) {
            $candidates += Get-ChildItem -Path $r -File -Filter '*.png' -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match 'Logo|Splash|Tile|Cover|Box|Poster|Store|Square|Wide|KeyArt|Icon' -and $_.Length -gt 5000 }
        }
    }
    $bestImg = $candidates | Sort-Object Length -Descending | Select-Object -First 1

    # Compose a crisp 600x900 vertical Moonlight tile using the official game art + clean title bar
    $bmp = New-Object System.Drawing.Bitmap(600, 900)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.Clear([System.Drawing.Color]::FromArgb(14, 18, 26))

        # Subtle Xbox emerald top accent bar
        $accentBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(16, 124, 16))
        $g.FillRectangle($accentBrush, 0, 0, 600, 14)
        $accentBrush.Dispose()

        if ($null -ne $bestImg) {
            $src = [System.Drawing.Image]::FromFile($bestImg.FullName)
            try {
                $scale = [Math]::Min(540.0 / $src.Width, 560.0 / $src.Height)
                $dw = [int][Math]::Round($src.Width * $scale)
                $dh = [int][Math]::Round($src.Height * $scale)
                $dx = [int][Math]::Round((600 - $dw) / 2)
                $dy = [int][Math]::Round(70 + (560 - $dh) / 2)
                $g.DrawImage($src, $dx, $dy, $dw, $dh)
            }
            finally {
                $src.Dispose()
            }
        }

        # Bottom label strip with game name + XBOX badge
        $stripBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(22, 28, 40))
        $g.FillRectangle($stripBrush, 0, 680, 600, 220)
        $stripBrush.Dispose()

        $badgeFont = New-Object System.Drawing.Font('Segoe UI', 16, [System.Drawing.FontStyle]::Bold)
        $badgeBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(52, 211, 153))
        $titleFont = New-Object System.Drawing.Font('Segoe UI', 28, [System.Drawing.FontStyle]::Bold)
        $titleBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(240, 244, 250))
        $fmt = New-Object System.Drawing.StringFormat
        $fmt.Alignment = [System.Drawing.StringAlignment]::Center
        $fmt.LineAlignment = [System.Drawing.StringAlignment]::Center

        $g.DrawString('XBOX / GAME PASS', $badgeFont, $badgeBrush, (New-Object System.Drawing.RectangleF(24, 696, 552, 34)), $fmt)
        $g.DrawString($TileName, $titleFont, $titleBrush, (New-Object System.Drawing.RectangleF(24, 734, 552, 148)), $fmt)

        $badgeFont.Dispose()
        $badgeBrush.Dispose()
        $titleFont.Dispose()
        $titleBrush.Dispose()
        $fmt.Dispose()

        $bmp.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
    }
    finally {
        $g.Dispose()
        $bmp.Dispose()
    }

    return $pngPath
}

$pair = '{0}:{1}' -f $Username, $Password
$b64 = [Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes($pair))

# Fetch existing Sunshine apps
$existingJson = & curl.exe -sk -H "Authorization: Basic $b64" "$SunshineUrl/api/apps"
$existingObj = $existingJson | ConvertFrom-Json
$existingIndexByName = @{}
for ($i = 0; $i -lt @($existingObj.apps).Count; $i++) {
    $existingIndexByName[$existingObj.apps[$i].name] = $i
}

# Discover installed XboxGames folders and match them to StartApps AppUserModelIDs
$xboxFolders = @()
Get-PSDrive -PSProvider FileSystem | ForEach-Object {
    $p = Join-Path $_.Root 'XboxGames'
    if (Test-Path $p) {
        $xboxFolders += Get-ChildItem -Path $p -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -notin @('GameSave', 'Minecraft Launcher') }
    }
}

$startApps = @(Get-StartApps | Where-Object { $_.AppID -match '!' })
$targets = @()

# Always include Xbox App
$xboxApp = $startApps | Where-Object { $_.AppID -eq 'Microsoft.GamingApp_8wekyb3d8bbwe!Microsoft.Xbox.App' } | Select-Object -First 1
if ($null -ne $xboxApp) {
    $targets += [PSCustomObject]@{ TileName = 'Xbox App'; AppID = $xboxApp.AppID; Pfn = 'Microsoft.GamingApp_8wekyb3d8bbwe'; FolderPath = '' }
}

foreach ($dir in $xboxFolders) {
    $normDir = ($dir.Name -replace '[^a-zA-Z0-9]', '').ToLower()
    $matched = $startApps | Where-Object {
        $normApp = ($_.Name -replace '[^a-zA-Z0-9]', '').ToLower()
        $normApp -eq $normDir -or $normApp.StartsWith($normDir) -or $normDir.StartsWith($normApp)
    } | Select-Object -First 1

    if ($null -ne $matched) {
        $pfn = ($matched.AppID -split '!')[0]
        $tileName = $matched.Name
        if ($existingIndexByName.ContainsKey($tileName) -and ($existingObj.apps[$existingIndexByName[$tileName]].cmd -like 'steam://*')) {
            $tileName = "$tileName (Xbox)"
        }
        $targets += [PSCustomObject]@{ TileName = $tileName; AppID = $matched.AppID; Pfn = $pfn; FolderPath = $dir.FullName }
    }
}

$targets = @($targets | Sort-Object TileName -Unique)

$added = 0
$updated = 0

foreach ($t in $targets) {
    $coverPng = Get-XboxCoverPng -PackageFamilyName $t.Pfn -XboxFolderPath $t.FolderPath -TileName $t.TileName -OutDir $CoversDir
    $idx = if ($existingIndexByName.ContainsKey($t.TileName)) { $existingIndexByName[$t.TileName] } else { -1 }

    $payload = @{
        name          = $t.TileName
        cmd           = ''
        detached      = @(('explorer.exe shell:AppsFolder\{0}' -f $t.AppID))
        'auto-detach' = $true
        'wait-all'    = $true
        'image-path'  = $coverPng
        index         = $idx
    } | ConvertTo-Json -Compress

    $tmp = [System.IO.Path]::GetTempFileName()
    try {
        Set-Content -Path $tmp -Value $payload -NoNewline -Encoding UTF8
        $resp = & curl.exe -sk -X POST `
            -H "Authorization: Basic $b64" `
            -H 'Content-Type: application/json' `
            --data-binary "@$tmp" `
            "$SunshineUrl/api/apps"
        $respObj = $resp | ConvertFrom-Json
        if ($respObj.status -eq $true) {
            if ($idx -ge 0) {
                Write-Host ("Updated: {0}" -f $t.TileName) -ForegroundColor Green
                $updated++
            }
            else {
                Write-Host ("Added: {0}" -f $t.TileName) -ForegroundColor Green
                $added++
            }
        }
        else {
            Write-Warning ("Failed for {0}: {1}" -f $t.TileName, $resp)
        }
    }
    finally {
        Remove-Item -Path $tmp -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ""
Write-Host ("Xbox Sync complete: {0} added, {1} updated." -f $added, $updated) -ForegroundColor Cyan
