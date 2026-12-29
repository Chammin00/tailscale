#Requires -Version 5.1
<#
.SYNOPSIS
    One-click Admin upgrade runner for CHAMPC game streaming:
      1. Syncs & fixes all 11 Steam game auto-launch tiles in Sunshine (detached format)
      2. Creates Chandler, Chance, Cham accounts + DuoStream firewall + C:\Sync\Emulation ACLs
      3. Enables S0ix Modern Standby Wake-on-LAN on Built-in Killer Ethernet (74:D4:DD:23:49:EF)
      4. Optionally launches Apollo swap (Install-ApolloHost.ps1) for auto-resolution + RTX NVENC/AV1
#>

[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$SkipSteamSync,
    [switch]$SkipDuoAccounts,
    [switch]$SkipWolConfig
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

$TailscaleDir = 'G:\My Drive\Antigravity\Projects\Tailscale'
$RogAllyDir   = 'G:\My Drive\Antigravity\Projects\Rog Ally'

function Test-IsAdministrator {
    [CmdletBinding()]
    param()
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-IsAdministrator)) {
    throw 'Please run this script as Administrator (or double-click RUN-ALL-STREAMING-UPGRADES.bat).'
}

Write-Host ''
Write-Host '====================================================================' -ForegroundColor Cyan
Write-Host '  CHAMPC All-in-One Streaming Upgrade Runner' -ForegroundColor Cyan
Write-Host '  Steam Auto-Launch | DuoStream Accounts | Ethernet S0ix WoL | Apollo' -ForegroundColor Cyan
Write-Host '====================================================================' -ForegroundColor Cyan
Write-Host ''

# ------------------------------------------------------------------
# Step 1: Fix all Steam Game Auto-Launches in Sunshine
# ------------------------------------------------------------------
if (-not $SkipSteamSync) {
    Write-Host '=== Step 1: Fix Steam Game Auto-Launches in Sunshine ===' -ForegroundColor Cyan
    $syncScript = Join-Path $TailscaleDir 'Sync-SunshineSteamGames.ps1'
    if (Test-Path $syncScript) {
        $secPwd = Read-Host -Prompt 'Enter Sunshine Web UI password for chamcham00 (or press Enter to skip)' -AsSecureString
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPwd)
        try {
            $plainPwd = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
        }
        finally {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }

        if (-not [string]::IsNullOrWhiteSpace($plainPwd)) {
            & $syncScript -Username 'chamcham00' -Password $plainPwd
        }
        else {
            Write-Host '[*] Skipped Steam sync.' -ForegroundColor Yellow
        }
    }
    else {
        Write-Warning ("Sync-SunshineSteamGames.ps1 not found at {0}" -f $syncScript)
    }
    Write-Host ''
}

# ------------------------------------------------------------------
# Step 2: Create Chandler, Chance, Cham + DuoStream Firewall + Emulation ACLs
# ------------------------------------------------------------------
if (-not $SkipDuoAccounts) {
    Write-Host '=== Step 2: DuoStream Accounts (Chandler, Chance, Cham) & Shared Emulation ===' -ForegroundColor Cyan
    $duoScript = Join-Path $RogAllyDir 'Setup-DuoStreamAccounts.ps1'
    if (Test-Path $duoScript) {
        $runDuo = Read-Host -Prompt 'Create/verify Chandler, Chance, Cham accounts + DuoStream firewall? [Y/n]'
        if ($runDuo -ne 'n' -and $runDuo -ne 'N') {
            & $duoScript -OpenDuoReleases
        }
        else {
            Write-Host '[*] Skipped DuoStream accounts.' -ForegroundColor Yellow
        }
    }
    else {
        Write-Warning ("Setup-DuoStreamAccounts.ps1 not found at {0}" -f $duoScript)
    }
    Write-Host ''
}

# ------------------------------------------------------------------
# Step 3: Enable S0ix Modern Standby Wake-on-LAN on Built-in Ethernet
# ------------------------------------------------------------------
if (-not $SkipWolConfig) {
    Write-Host '=== Step 3: Enabling Wake-on-LAN (incl. S0ix Modern Standby) on Built-in Ethernet ===' -ForegroundColor Cyan
    $ethAdapter = Get-NetAdapter -Name 'Ethernet' -ErrorAction SilentlyContinue
    if ($null -ne $ethAdapter) {
        $wolProps = @(
            'Wake on Magic Packet',
            'Shutdown Wake-On-Lan',
            'Wake on magic packet when system is in the S0ix power state'
        )
        foreach ($propName in $wolProps) {
            $prop = Get-NetAdapterAdvancedProperty -Name 'Ethernet' -DisplayName $propName -ErrorAction SilentlyContinue
            if ($null -ne $prop) {
                if ($prop.DisplayValue -ne 'Enabled') {
                    if ($PSCmdlet.ShouldProcess('Ethernet', ("Enable '{0}'" -f $propName))) {
                        Set-NetAdapterAdvancedProperty -Name 'Ethernet' -DisplayName $propName -DisplayValue 'Enabled'
                        Write-Host ('[+] Enabled: ' + $propName) -ForegroundColor Green
                    }
                }
                else {
                    Write-Host ('[=] Already Enabled: ' + $propName) -ForegroundColor Gray
                }
            }
        }
        $mac = ($ethAdapter.MacAddress -replace '-', ':')
        Write-Host ('[+] Built-in Killer Ethernet MAC for Hardware WoL: ' + $mac) -ForegroundColor Green
        Write-Host '    Note: For hardware wake from full sleep, plug your Ethernet cable into the built-in port' -ForegroundColor Gray
        Write-Host '          and verify "Wake on LAN" is Enabled in BIOS.' -ForegroundColor Gray
    }
    else {
        Write-Host '[*] Built-in Ethernet adapter not found; skipped WoL config.' -ForegroundColor Yellow
    }
    Write-Host ''
}

# ------------------------------------------------------------------
# Step 4: Optional Apollo Switch (Auto-Resolution + RTX 4080 NVENC/AV1 + Lid-Closed)
# ------------------------------------------------------------------
Write-Host '=== Step 4 (Optional): Switch Sunshine -> Apollo ===' -ForegroundColor Cyan
Write-Host '  Apollo replaces Sunshine with built-in Virtual Display (zero black bars on Z Fold 6,' -ForegroundColor Gray
Write-Host '  auto-resolution per device, lid-closed streaming, and RTX 4080 NVENC/AV1).' -ForegroundColor Gray
Write-Host '  Note: Switching replaces Sunshine and requires 1-time Moonlight re-pairing.' -ForegroundColor Yellow
$swapApollo = Read-Host -Prompt 'Install Apollo now? [y/N]'
if ($swapApollo -eq 'y' -or $swapApollo -eq 'Y') {
    $apolloScript = Join-Path $TailscaleDir 'Install-ApolloHost.ps1'
    if (Test-Path $apolloScript) {
        & $apolloScript
    }
    else {
        Write-Warning ("Install-ApolloHost.ps1 not found at {0}" -f $apolloScript)
    }
}
else {
    Write-Host '[*] Kept existing Sunshine setup intact (zero re-pairing needed).' -ForegroundColor Green
}

Write-Host ''
Write-Host '====================================================================' -ForegroundColor Cyan
Write-Host '  All selected streaming upgrades completed!' -ForegroundColor Green
Write-Host '  Mobile Command Center: https://champc.tailf1fbcd.ts.net' -ForegroundColor Cyan
Write-Host '====================================================================' -ForegroundColor Cyan
