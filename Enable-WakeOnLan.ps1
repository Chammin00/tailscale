#Requires -Version 5.1
<#
.SYNOPSIS
    Configures Windows Wake-on-LAN (WoL) for Moonlight / Apollo / Sunshine on the active Ethernet adapter
    and records the host MAC address and LAN details to logs\wol-info.md.

.DESCRIPTION
    1. Auto-elevates to Administrator (UAC) if needed.
    2. Selects the active physical Ethernet (802.3) adapter (or -AdapterName if specified).
    3. Enables Wake on Magic Packet in NIC Power Management and driver Advanced Properties,
       disables Wake on Pattern Match to avoid phantom wakes, and arms the NIC via powercfg.
    4. Disables Windows Fast Startup (HiberbootEnabled = 0) so WoL works from Shutdown as well as Sleep.
    5. Verifies wake-armed status and writes a summary (including MAC address & LAN IP) to logs\wol-info.md.
#>

[CmdletBinding()]
param(
    [string]$AdapterName,
    [switch]$KeepFastStartup
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "Requesting Administrator privileges (UAC) to configure Wake-on-LAN..." -ForegroundColor Yellow
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"{0}"' -f $MyInvocation.MyCommand.Path))
    if ($AdapterName) { $argList += @('-AdapterName', ('"{0}"' -f $AdapterName)) }
    if ($KeepFastStartup) { $argList += '-KeepFastStartup' }
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs
    exit 0
}

function Get-BroadcastAddress {
    param(
        [string]$IPAddress,
        [int]$PrefixLength
    )
    if (-not $IPAddress -or $PrefixLength -lt 1 -or $PrefixLength -gt 32) {
        return '255.255.255.255'
    }
    try {
        $ipBytes = ([System.Net.IPAddress]::Parse($IPAddress)).GetAddressBytes()
        [Array]::Reverse($ipBytes)
        $ipInt = [uint64][System.BitConverter]::ToUInt32($ipBytes, 0)
        $hostMask = if ($PrefixLength -eq 32) { [uint64]0 } else { ([uint64]1 -shl (32 - $PrefixLength)) - 1 }
        $bcastInt = [uint32](($ipInt -bor $hostMask) -band [uint64]0xFFFFFFFF)
        $bcastBytes = [System.BitConverter]::GetBytes($bcastInt)
        [Array]::Reverse($bcastBytes)
        return ([System.Net.IPAddress]::new($bcastBytes)).IPAddressToString
    }
    catch {
        return '255.255.255.255'
    }
}

try {
    Write-Host "=== Configuring Wake-on-LAN (WoL) for Moonlight ===" -ForegroundColor Cyan

    # 1. Pick target physical adapter
    $nic = $null
    if ($AdapterName) {
        $nic = Get-NetAdapter -Name $AdapterName -ErrorAction Stop
    }
    else {
        $physicalUp = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' })
        $nic = $physicalUp | Where-Object { $_.PhysicalMediaType -like '*802.3*' -or $_.Name -like '*Ethernet*' } | Select-Object -First 1
        if (-not $nic) {
            $nic = $physicalUp | Select-Object -First 1
        }
    }

    if (-not $nic) {
        throw "No active physical network adapter found. Plug in Ethernet (or pass -AdapterName) and re-run."
    }

    $isWifi = ($nic.PhysicalMediaType -like '*802.11*' -or $nic.Name -like '*Wi-Fi*' -or $nic.InterfaceDescription -like '*Wi-Fi*' -or $nic.InterfaceDescription -like '*Wireless*')
    Write-Host ("Adapter     : {0} ({1})" -f $nic.Name, $nic.InterfaceDescription) -ForegroundColor White
    Write-Host ("Media Type  : {0}" -f $nic.PhysicalMediaType) -ForegroundColor White
    if ($isWifi) {
        Write-Host "WARNING: This looks like a Wi-Fi adapter. Most desktop PCs only support Wake-on-LAN reliably over wired Ethernet." -ForegroundColor Yellow
    }

    # 2. Configure Windows NIC Power Management
    $pmChanges = New-Object System.Collections.Generic.List[string]
    try {
        Set-NetAdapterPowerManagement -Name $nic.Name -WakeOnMagicPacket Enabled -WakeOnPattern Disabled -ErrorAction Stop
        $pmChanges.Add("PowerManagement: WakeOnMagicPacket=Enabled, WakeOnPattern=Disabled")
    }
    catch {
        try {
            Set-NetAdapterPowerManagement -Name $nic.Name -WakeOnMagicPacket Enabled -ErrorAction Stop
            $pmChanges.Add("PowerManagement: WakeOnMagicPacket=Enabled")
        }
        catch {
            $pmChanges.Add("PowerManagement: skipped ($($_.Exception.Message))")
        }
    }

    # 3. Configure driver Advanced Properties (covers Realtek, Intel, Killer, Marvell)
    $advProps = @(Get-NetAdapterAdvancedProperty -Name $nic.Name -ErrorAction SilentlyContinue)

    $magicProp = $advProps | Where-Object { $_.RegistryKeyword -eq '*WakeOnMagicPacket' } | Select-Object -First 1
    if ($magicProp) {
        Set-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword '*WakeOnMagicPacket' -RegistryValue 1 -ErrorAction SilentlyContinue
        $pmChanges.Add("Advanced: *WakeOnMagicPacket=1 ($($magicProp.DisplayName))")
    }

    $optionalDisplayNames = @(
        'Shutdown Wake-On-Lan',
        'Wake on Magic Packet from power off state',
        'Wake on Magic Packet when system is in the S0ix power state',
        'Wake on Magic Packet'
    )
    foreach ($dispName in $optionalDisplayNames) {
        $prop = $advProps | Where-Object { $_.DisplayName -eq $dispName } | Select-Object -First 1
        if ($prop) {
            try {
                Set-NetAdapterAdvancedProperty -Name $nic.Name -DisplayName $dispName -DisplayValue 'Enabled' -ErrorAction Stop
                $pmChanges.Add("Advanced: $dispName=Enabled")
            }
            catch {
                # Ignore if value label differs (e.g., already set via RegistryKeyword)
            }
        }
    }

    # 4. Arm the NIC with powercfg
    Write-Host "Enabling device wake via powercfg..." -ForegroundColor Cyan
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $enableWakeOut = & powercfg /deviceenablewake "$($nic.InterfaceDescription)" 2>&1
    $enableWakeCode = $LASTEXITCODE
    $wakeArmedList = @(& powercfg /devicequery wake_armed 2>&1 | ForEach-Object { $_.ToString().Trim() } | Where-Object { $_ })
    $ErrorActionPreference = $prevPref

    $isWakeArmed = ($wakeArmedList -contains $nic.InterfaceDescription)
    if ($enableWakeCode -eq 0 -or $isWakeArmed) {
        $pmChanges.Add("powercfg: wake_armed=$isWakeArmed")
    }
    else {
        $pmChanges.Add("powercfg: returned exit $enableWakeCode ($($enableWakeOut -join ' '))")
    }

    # 5. Disable Windows Fast Startup (recommended so WoL works from full Shutdown)
    $fastStartupStatus = 'Unchanged (-KeepFastStartup)'
    if (-not $KeepFastStartup) {
        $powerKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power'
        Set-ItemProperty -Path $powerKey -Name 'HiberbootEnabled' -Value 0 -Type DWord
        $fastStartupStatus = 'Disabled (HiberbootEnabled=0)'
        $pmChanges.Add("Fast Startup: Disabled")
    }

    # 6. Collect network identifiers for Moonlight / WoL
    $ipv4Obj = Get-NetIPAddress -InterfaceIndex $nic.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike '169.254.*' } |
        Select-Object -First 1
    $lanIp = if ($ipv4Obj) { $ipv4Obj.IPAddress } else { 'Unknown' }
    $prefix = if ($ipv4Obj) { [int]$ipv4Obj.PrefixLength } else { 24 }
    $broadcastIp = if ($ipv4Obj) { Get-BroadcastAddress -IPAddress $lanIp -PrefixLength $prefix } else { '255.255.255.255' }

    $macDash = $nic.MacAddress
    $macColon = if ($macDash) { $macDash -replace '-', ':' } else { 'Unknown' }

    $tailscaleIp = 'Not detected'
    if (Get-Command tailscale -ErrorAction SilentlyContinue) {
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $tsOut = & tailscale ip -4 2>&1 | Select-Object -First 1
        $ErrorActionPreference = $prevPref
        if ($tsOut -and $tsOut.ToString() -match '^\d+\.\d+\.\d+\.\d+$') {
            $tailscaleIp = $tsOut.ToString().Trim()
        }
    }

    # 7. Write logs\wol-info.md so MAC + LAN info syncs to Drive
    $logsDir = Join-Path -Path $ScriptDir -ChildPath 'logs'
    if (-not (Test-Path -LiteralPath $logsDir)) {
        New-Item -ItemType Directory -Path $logsDir -Force | Out-Null
    }
    $reportPath = Join-Path -Path $logsDir -ChildPath 'wol-info.md'
    $timestamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss K'

    $reportLines = @(
        "# Wake-on-LAN Info ($env:COMPUTERNAME)"
        ""
        "- **Timestamp:** $timestamp"
        "- **Host:** $env:COMPUTERNAME"
        "- **Adapter:** $($nic.Name) ($($nic.InterfaceDescription))"
        "- **Media Type:** $($nic.PhysicalMediaType)"
        "- **MAC Address:** ``$macColon`` (Windows format: ``$macDash``)"
        "- **LAN IPv4:** ``$lanIp/$prefix``"
        "- **LAN Broadcast:** ``$broadcastIp``"
        "- **Tailscale IPv4:** ``$tailscaleIp``"
        "- **Wake Armed (``powercfg``):** $isWakeArmed"
        "- **Fast Startup:** $fastStartupStatus"
        ""
        "## Changes Applied"
    )
    foreach ($item in $pmChanges) {
        $reportLines += "- $item"
    }
    $reportLines += @(
        ""
        "## BIOS / UEFI Checklist (Manual)"
        "- Enable **Wake on LAN** / **Power On By PCI-E** / **Resume by PCI-E Device**"
        "- Disable **ErP** / **ErP Ready** / **Deep Sleep**"
        ""
        "## Moonlight Tip"
        "- Connect to ``$env:COMPUTERNAME`` once while on the same home Wi-Fi so Moonlight caches the real LAN MAC address (``$macColon``) for **Wake PC**."
    )
    $reportLines -join "`r`n" | Set-Content -LiteralPath $reportPath -Encoding UTF8

    # 8. Display summary
    Write-Host ""
    Write-Host "=== Wake-on-LAN Setup Complete ===" -ForegroundColor Green
    Write-Host ("  Host          : {0}" -f $env:COMPUTERNAME)
    Write-Host ("  Adapter       : {0} ({1})" -f $nic.Name, $nic.InterfaceDescription)
    Write-Host ("  MAC Address   : {0}" -f $macColon) -ForegroundColor Yellow
    Write-Host ("  LAN IP        : {0}/{1} (Broadcast: {2})" -f $lanIp, $prefix, $broadcastIp)
    Write-Host ("  Tailscale IP  : {0}" -f $tailscaleIp)
    Write-Host ("  Wake Armed    : {0}" -f $isWakeArmed) -ForegroundColor $(if ($isWakeArmed) { 'Green' } else { 'Yellow' })
    Write-Host ("  Fast Startup  : {0}" -f $fastStartupStatus)
    Write-Host ("  Saved Report  : {0}" -f $reportPath)
    Write-Host ""
    Write-Host "Next steps:" -ForegroundColor Cyan
    Write-Host "  1. Confirm BIOS has 'Wake on LAN' / 'Power On By PCI-E' ENABLED and 'ErP / Deep Sleep' DISABLED."
    Write-Host "  2. On home Wi-Fi, open Moonlight on your phone/ROG Ally while $env:COMPUTERNAME is awake so it saves MAC $macColon."
    Write-Host "  3. Put $env:COMPUTERNAME to Sleep, then long-press $env:COMPUTERNAME in Moonlight -> Wake PC."
}
catch {
    Write-Error ("Failed to configure Wake-on-LAN: {0}" -f $_.Exception.Message)
}
finally {
    Write-Host ""
    Read-Host "Press Enter to close this window"
}
