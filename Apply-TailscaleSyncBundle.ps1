<#
.SYNOPSIS
    Applies the shared Antigravity config bundle from Google Drive / Tailscale sync to this local device.

.DESCRIPTION
    Run this script on secondary Windows devices (e.g. chamasus) to pull the latest portable
    Antigravity skills, rules, plugins, sidecars, and mcp_config.json from sync-bundle\antigravity-config.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$TargetConfigDir = (Join-Path -Path $env:USERPROFILE -ChildPath ".gemini\config")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

$BundleDir = Join-Path -Path $ScriptDir -ChildPath "sync-bundle\antigravity-config"
if (-not (Test-Path -LiteralPath $BundleDir)) {
    throw [System.IO.DirectoryNotFoundException] "Sync bundle not found at: $BundleDir. Run Sync-TailscaleDevices.ps1 on champc first."
}

if (-not (Test-Path -LiteralPath $TargetConfigDir)) {
    New-Item -ItemType Directory -Path $TargetConfigDir -Force | Out-Null
}

$results = New-Object System.Collections.Generic.List[object]

foreach ($folder in @("skills", "rules", "sidecars")) {
    $src = Join-Path -Path $BundleDir -ChildPath $folder
    $dst = Join-Path -Path $TargetConfigDir -ChildPath $folder
    if (-not (Test-Path -LiteralPath $src)) { continue }

    if ($PSCmdlet.ShouldProcess($dst, "Apply Antigravity folder $folder")) {
        & robocopy $src $dst /E /XD node_modules .git /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS /NP | Out-Null
        $statusText = if ($LASTEXITCODE -lt 8) { "Applied" } else { "Error (robocopy $LASTEXITCODE)" }
        $results.Add([PSCustomObject]@{ Item = $folder; Status = $statusText })
    }
}

$mcpSrc = Join-Path -Path $BundleDir -ChildPath "mcp_config.json"
$mcpDst = Join-Path -Path $TargetConfigDir -ChildPath "mcp_config.json"
if (Test-Path -LiteralPath $mcpSrc) {
    if ($PSCmdlet.ShouldProcess($mcpDst, "Apply mcp_config.json")) {
        Copy-Item -LiteralPath $mcpSrc -Destination $mcpDst -Force
        $results.Add([PSCustomObject]@{ Item = "mcp_config.json"; Status = "Applied" })
    }
}

return $results.ToArray()
