#Requires -Version 5.1
<#
.SYNOPSIS
    Adds Windows Firewall inbound rules allowing Sunshine / Moonlight streaming over Tailscale.
#>

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "Requesting Administrator privileges (UAC) to add Sunshine Tailscale firewall rules..." -ForegroundColor Yellow
    Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"{0}"' -f $MyInvocation.MyCommand.Path)) -Verb RunAs
    exit 0
}

try {
    Write-Host "=== Adding Inbound Firewall Rules for Sunshine (Tailscale & LAN) ===" -ForegroundColor Cyan

    $tcpRuleName = 'Sunshine Tailscale Inbound TCP'
    $udpRuleName = 'Sunshine Tailscale Inbound UDP'

    Get-NetFirewallRule -DisplayName $tcpRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Get-NetFirewallRule -DisplayName $udpRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule

    New-NetFirewallRule `
        -DisplayName $tcpRuleName `
        -Direction Inbound `
        -Action Allow `
        -Protocol TCP `
        -LocalPort 47984, 47989, 47990, 48010 `
        -Profile Any `
        -Enabled True | Out-Null

    New-NetFirewallRule `
        -DisplayName $udpRuleName `
        -Direction Inbound `
        -Action Allow `
        -Protocol UDP `
        -LocalPort 47998-48000, 48002, 48010 `
        -Profile Any `
        -Enabled True | Out-Null

    Write-Host "Firewall rules created successfully:" -ForegroundColor Green
    Get-NetFirewallRule -DisplayName $tcpRuleName, $udpRuleName |
        Select-Object DisplayName, Enabled, Direction, Profile, Action |
        Format-Table -AutoSize
}
catch {
    Write-Error ("Failed to configure firewall rules: {0}" -f $_.Exception.Message)
}
finally {
    Write-Host ""
    Read-Host "Press Enter to close this window"
}
