#Requires -Version 5.1
<#
.SYNOPSIS
    Replaces stock Sunshine with Apollo (ClassicOldSong.Apollo) on CHAMPC for Tailscale + Z Fold game streaming.
.DESCRIPTION
    Self-elevates via UAC if needed, stops and removes Sunshine (preventing port conflicts on 47984-47990),
    installs Apollo via winget, verifies the Apollo service and listening ports, and opens the Apollo Web UI.
#>

[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$SkipUninstallSunshine
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

function Test-IsAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-IsAdministrator)) {
    Write-Host "Requesting Administrator privileges (UAC) to swap Sunshine -> Apollo..." -ForegroundColor Yellow
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"{0}"' -f $MyInvocation.MyCommand.Path))
    if ($SkipUninstallSunshine) {
        $argList += '-SkipUninstallSunshine'
    }
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs
    exit 0
}

try {
    Write-Host "=== Step 1: Checking existing Sunshine service ===" -ForegroundColor Cyan
    $sunshineSvc = Get-Service -Name 'SunshineService' -ErrorAction SilentlyContinue
    if ($null -ne $sunshineSvc -and -not $SkipUninstallSunshine) {
        if ($sunshineSvc.Status -eq 'Running') {
            Write-Host "Stopping SunshineService..." -ForegroundColor Yellow
            Stop-Service -Name 'SunshineService' -Force
        }

        Write-Host "Uninstalling Sunshine via winget (if registered)..." -ForegroundColor Yellow
        $wingetList = & winget list --name Sunshine --accept-source-agreements 2>&1 | Out-String
        if ($wingetList -match 'LizardByte\.Sunshine') {
            & winget uninstall --id LizardByte.Sunshine --silent --accept-source-agreements
        }
        else {
            $uninstaller = Get-ChildItem -Path 'C:\Program Files\Sunshine' -Filter '*uninst*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($null -ne $uninstaller) {
                Write-Host ("Running Sunshine uninstaller: {0}" -f $uninstaller.FullName) -ForegroundColor Yellow
                Start-Process -FilePath $uninstaller.FullName -ArgumentList '/S' -Wait
            }
            else {
                Write-Host "No automatic uninstaller found; disabling SunshineService so it does not conflict with Apollo." -ForegroundColor Yellow
                Set-Service -Name 'SunshineService' -StartupType Disabled
            }
        }
    }
    else {
        Write-Host "SunshineService not active or skipped." -ForegroundColor Green
    }

    Write-Host ""
    Write-Host "=== Step 2: Installing Apollo (ClassicOldSong.Apollo) ===" -ForegroundColor Cyan
    & winget install --id ClassicOldSong.Apollo --exact --accept-package-agreements --accept-source-agreements

    Write-Host ""
    Write-Host "=== Step 3: Verifying Apollo Service and Ports ===" -ForegroundColor Cyan
    Start-Sleep -Seconds 3
    $apolloSvc = Get-Service -Name '*Apollo*','*Sunshine*' -ErrorAction SilentlyContinue
    if ($null -ne $apolloSvc) {
        $apolloSvc | Format-Table Name, Status, StartType -AutoSize
    }

    $ports = Get-NetTCPConnection -LocalPort 47984, 47989, 47990 -ErrorAction SilentlyContinue
    if (@($ports).Count -gt 0) {
        Write-Host "Streaming host is listening on required ports:" -ForegroundColor Green
        $ports | Select-Object LocalAddress, LocalPort, State | Format-Table -AutoSize
    }
    else {
        Write-Host "Ports 47984/47989/47990 are not listening yet. Launch Apollo from the Start Menu if it did not auto-start." -ForegroundColor Yellow
    }

    Write-Host ""
    Write-Host "=== Next Steps for Z Fold 6 (5G) & Z Fold 3 (Wi-Fi) ===" -ForegroundColor Cyan
    Write-Host "1. Open Apollo Web UI at: https://localhost:47990"
    Write-Host "2. Create your Apollo username/password."
    Write-Host "3. In Apollo -> Configuration -> Audio/Video, confirm NVENC (RTX 4080) is active."
    Write-Host "4. On your Z Fold, open Artemis (or Moonlight), add host: 100.82.93.43"
    Write-Host "5. Enter the 4-digit PIN in Apollo -> PIN page."
    Write-Host "   - Z Fold 6: Enable AV1 codec, 15-25 Mbps on 5G."
    Write-Host "   - Z Fold 3: Enable HEVC (H.265) codec, 40-80 Mbps on home Wi-Fi."

    Start-Process 'https://localhost:47990'
}
catch {
    Write-Error ("Apollo setup failed: {0}" -f $_.Exception.Message)
}
finally {
    Write-Host ""
    Read-Host "Press Enter to close this window"
}
