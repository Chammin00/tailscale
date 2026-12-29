#Requires -Version 5.1
<#
.SYNOPSIS
    Scans installed Steam games on CHAMPC, fetches official Steam box art PNGs, and syncs/updates 1-tap game tiles in Sunshine.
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

function Get-SteamCoverPng {
    param(
        [string]$AppId,
        [string]$GameName,
        [string]$OutDir
    )

    $pngPath = Join-Path $OutDir ("{0}.png" -f $AppId)
    if ((Test-Path $pngPath) -and ((Get-Item $pngPath).Length -gt 2048)) {
        return $pngPath
    }

    $localCacheCandidates = @(
        "C:\Program Files (x86)\Steam\appcache\librarycache\$AppId\library_600x900.jpg",
        "C:\Program Files (x86)\Steam\appcache\librarycache\$AppId\library_capsule.jpg",
        "C:\Program Files (x86)\Steam\appcache\librarycache\$($AppId)_library_600x900.jpg",
        "C:\Program Files (x86)\Steam\appcache\librarycache\$AppId\header.jpg",
        "C:\Program Files (x86)\Steam\appcache\librarycache\$($AppId)_header.jpg"
    )

    $srcJpg = $null
    foreach ($c in $localCacheCandidates) {
        if (Test-Path $c) {
            $srcJpg = $c
            break
        }
    }

    $tempJpg = $null
    if (-not $srcJpg) {
        $urls = @(
            "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/$AppId/library_600x900_2x.jpg",
            "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/$AppId/library_600x900.jpg",
            "https://cdn.cloudflare.steamstatic.com/steam/apps/$AppId/library_600x900.jpg",
            "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/$AppId/header.jpg"
        )
        $tempJpg = [System.IO.Path]::GetTempFileName()
        foreach ($u in $urls) {
            try {
                Invoke-WebRequest -Uri $u -OutFile $tempJpg -UseBasicParsing -TimeoutSec 10
                if ((Get-Item $tempJpg).Length -gt 2048) {
                    $srcJpg = $tempJpg
                    break
                }
            }
            catch {
                # Try next URL
            }
        }
    }

    if ($srcJpg) {
        try {
            $img = [System.Drawing.Image]::FromFile($srcJpg)
            try {
                $img.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
            }
            finally {
                $img.Dispose()
            }
            return $pngPath
        }
        catch {
            Write-Warning ("Could not convert cover for {0}: {1}" -f $GameName, $_.Exception.Message)
        }
        finally {
            if ($tempJpg -and (Test-Path $tempJpg)) {
                Remove-Item $tempJpg -Force -ErrorAction SilentlyContinue
            }
        }
    }
    elseif ($tempJpg -and (Test-Path $tempJpg)) {
        Remove-Item $tempJpg -Force -ErrorAction SilentlyContinue
    }

    # Fallback: generate a crisp labeled 600x900 PNG tile with the game title
    $bmp = New-Object System.Drawing.Bitmap(600, 900)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.Clear([System.Drawing.Color]::FromArgb(17, 21, 31))
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $font = New-Object System.Drawing.Font('Segoe UI', 34, [System.Drawing.FontStyle]::Bold)
        $brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(238, 242, 249))
        $fmt = New-Object System.Drawing.StringFormat
        $fmt.Alignment = [System.Drawing.StringAlignment]::Center
        $fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
        $rect = New-Object System.Drawing.RectangleF(36, 120, 528, 660)
        $g.DrawString($GameName, $font, $brush, $rect, $fmt)
        $bmp.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
        $font.Dispose()
        $brush.Dispose()
        $fmt.Dispose()
    }
    finally {
        $g.Dispose()
        $bmp.Dispose()
    }
    return $pngPath
}

$pair = '{0}:{1}' -f $Username, $Password
$b64 = [Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes($pair))

# Discover all Steam library folders
$vdf = 'C:\Program Files (x86)\Steam\steamapps\libraryfolders.vdf'
$libs = @('C:\Program Files (x86)\Steam')
if (Test-Path $vdf) {
    $content = Get-Content -Path $vdf -Raw
    $matches = [regex]::Matches($content, '"path"\s+"([^"]+)"')
    foreach ($m in $matches) {
        $p = $m.Groups[1].Value -replace '\\\\', '\'
        if ($libs -notcontains $p) {
            $libs += $p
        }
    }
}

$installedGames = @()
foreach ($lib in $libs) {
    $sa = Join-Path $lib 'steamapps'
    if (Test-Path $sa) {
        Get-ChildItem -Path $sa -Filter 'appmanifest_*.acf' -ErrorAction SilentlyContinue | ForEach-Object {
            $raw = Get-Content -Path $_.FullName -Raw
            $id = $null
            $name = $null
            if ($raw -match '"appid"\s+"(\d+)"') { $id = $Matches[1] }
            if ($raw -match '"name"\s+"([^"]+)"') { $name = $Matches[1] }
            if ($id -and $name -and $name -notmatch 'Steamworks|Proton|Runtime|Redistributable|Soundtrack|Dedicated Server') {
                $installedGames += [PSCustomObject]@{ AppId = $id; Name = $name }
            }
        }
    }
}

$installedGames = @($installedGames | Sort-Object Name -Unique)

# Fetch existing Sunshine apps with their indices
$existingJson = & curl.exe -sk -H "Authorization: Basic $b64" "$SunshineUrl/api/apps"
$existingObj = $existingJson | ConvertFrom-Json
$existingIndexByName = @{}
for ($i = 0; $i -lt @($existingObj.apps).Count; $i++) {
    $existingIndexByName[$existingObj.apps[$i].name] = $i
}

$updated = 0
$added = 0

foreach ($game in $installedGames) {
    $coverPng = Get-SteamCoverPng -AppId $game.AppId -GameName $game.Name -OutDir $CoversDir
    $idx = if ($existingIndexByName.ContainsKey($game.Name)) { $existingIndexByName[$game.Name] } else { -1 }

    $payload = @{
        name          = $game.Name
        cmd           = ''
        detached      = @(('cmd /c start "" "steam://rungameid/{0}"' -f $game.AppId))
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
                Write-Host ("Updated cover art: {0} -> {1}" -f $game.Name, (Split-Path $coverPng -Leaf)) -ForegroundColor Green
                $updated++
            }
            else {
                Write-Host ("Added with cover art: {0} -> {1}" -f $game.Name, (Split-Path $coverPng -Leaf)) -ForegroundColor Green
                $added++
            }
        }
        else {
            Write-Warning ("Failed for {0}: {1}" -f $game.Name, $resp)
        }
    }
    finally {
        Remove-Item -Path $tmp -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ""
Write-Host ("Done: {0} updated with box art, {1} newly added." -f $updated, $added) -ForegroundColor Cyan
