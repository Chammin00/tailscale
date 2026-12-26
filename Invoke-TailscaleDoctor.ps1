<#
.SYNOPSIS
    Runs a full health and configuration audit for the Tailscale, SSH, Sunshine/Apollo,
    Wake-on-LAN, Ollama, and Command Center stack on CHAMPC.
#>
[CmdletBinding()]
param(
    [switch]$AsJson
)

$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

function New-DoctorResult {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)] [string]$Id,
        [Parameter(Mandatory)] [string]$Category,
        [Parameter(Mandatory)] [string]$Title,
        [Parameter(Mandatory)] [ValidateSet('PASS', 'WARN', 'FAIL')] [string]$Status,
        [Parameter(Mandatory)] [string]$Detail,
        [string]$FixHint = ''
    )

    [PSCustomObject]@{
        Id       = $Id
        Category = $Category
        Title    = $Title
        Status   = $Status
        Detail   = $Detail
        FixHint  = $FixHint
    }
}

function Invoke-TailscaleDoctor {
    [CmdletBinding()]
    param()

    $results = New-Object System.Collections.Generic.List[object]

    # 1. Tailscale Daemon & Mesh
    try {
        $tsRaw = & tailscale status --json 2>$null
        if ($LASTEXITCODE -eq 0 -and $tsRaw) {
            $tsObj = $tsRaw | ConvertFrom-Json
            $selfIp = ''
            if ($null -ne $tsObj.Self -and @($tsObj.Self.TailscaleIPs).Count -gt 0) {
                $selfIp = $tsObj.Self.TailscaleIPs[0]
            }
            $peerProps = if ($null -ne $tsObj.Peer) { @($tsObj.Peer.PSObject.Properties) } else { @() }
            $onlineCount = @($peerProps | Where-Object { $_.Value.Online -eq $true }).Count
            $directCount = @($peerProps | Where-Object { $_.Value.Online -eq $true -and -not [string]::IsNullOrWhiteSpace($_.Value.CurAddr) }).Count
            $status = if ($selfIp) { 'PASS' } else { 'FAIL' }
            $results.Add((New-DoctorResult -Id 'tailscale-mesh' -Category 'Network' -Title 'Tailscale Daemon & Mesh' -Status $status -Detail "Host=$($tsObj.Self.HostName) IP=$selfIp Online=$onlineCount/$($peerProps.Count) Direct=$directCount" -FixHint $(if ($status -eq 'PASS') { '' } else { 'Run tailscale up' })))
        } else {
            $results.Add((New-DoctorResult -Id 'tailscale-mesh' -Category 'Network' -Title 'Tailscale Daemon & Mesh' -Status 'FAIL' -Detail 'tailscale status --json returned non-zero exit code.' -FixHint 'Start Tailscale service or run tailscale up.'))
        }
    } catch {
        $results.Add((New-DoctorResult -Id 'tailscale-mesh' -Category 'Network' -Title 'Tailscale Daemon & Mesh' -Status 'FAIL' -Detail $_.Exception.Message -FixHint 'Ensure tailscale CLI is installed and on PATH.'))
    }

    # 2. OpenSSH & Chromebook Key
    $sshd = Get-Service -Name 'sshd' -ErrorAction SilentlyContinue
    $sshListening = @(Get-NetTCPConnection -State Listen -LocalPort 22 -ErrorAction SilentlyContinue).Count -gt 0
    $pubPath = Join-Path $ScriptDir 'chromebook\chromebook.pub'
    $hasPub = Test-Path -LiteralPath $pubPath
    $sshdStatus = if ($null -ne $sshd) { "$($sshd.Status)" } else { 'Not Installed' }
    $sshCheckStatus = if ($sshdStatus -eq 'Running' -and $sshListening -and $hasPub) { 'PASS' } elseif ($sshdStatus -eq 'Running') { 'WARN' } else { 'FAIL' }
    $results.Add((New-DoctorResult -Id 'openssh-chromebook' -Category 'Remote Access' -Title 'OpenSSH & Chromebook Key' -Status $sshCheckStatus -Detail "sshd=$sshdStatus Port22=$sshListening ChromebookPub=$hasPub" -FixHint $(if ($sshCheckStatus -eq 'PASS') { '' } else { 'Run chromebook\setup-windows-ssh.ps1 and chromebook\add-chromebook-key.ps1 as Admin.' })))

    # 3. Sunshine / Apollo & Firewall
    $sunshineOnline = $false
    $sunshineState = 'OFFLINE'
    try {
        $rawInfo = (& curl.exe -s --max-time 2 'http://127.0.0.1:47989/serverinfo' 2>$null) -join "`n"
        if ($LASTEXITCODE -eq 0 -and $rawInfo -match 'status_code="200"') {
            $sunshineOnline = $true
            $sunshineState = 'ONLINE'
            if ($rawInfo -match '<state>([^<]+)</state>') {
                $sunshineState = $Matches[1]
            }
        }
    } catch {
        $sunshineOnline = $false
    }
    $streamPorts = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in @(47989, 38000, 38100, 38200) } | Select-Object -ExpandProperty LocalPort -Unique)
    $fwCount = @(Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'Sunshine|Apollo|Moonlight' -and $_.Enabled -eq 'True' }).Count
    $streamStatus = if ($sunshineOnline -and $fwCount -gt 0) { 'PASS' } elseif ($sunshineOnline) { 'WARN' } else { 'FAIL' }
    $results.Add((New-DoctorResult -Id 'sunshine-streaming' -Category 'Streaming' -Title 'Sunshine / Apollo & Firewall' -Status $streamStatus -Detail "State=$sunshineState Ports=[$($streamPorts -join ',')] FirewallRules=$fwCount" -FixHint $(if ($streamStatus -eq 'PASS') { '' } else { 'Start Sunshine/Apollo and run Enable-SunshineFirewall.ps1 as Admin.' })))

    # 4. Command Center Service
    $ccOnline = $false
    $ccDetail = 'Not reachable on http://127.0.0.1:8085/api/telemetry'
    try {
        $ccResp = Invoke-RestMethod -Uri 'http://127.0.0.1:8085/api/telemetry' -TimeoutSec 2 -ErrorAction Stop
        if ($null -ne $ccResp -and $ccResp.hostname) {
            $ccOnline = $true
            $ccDetail = "Online on :8085 (Host=$($ccResp.hostname), CPU=$($ccResp.cpu.utilPct)%, RAM=$($ccResp.memory.usedPct)%)"
        }
    } catch {
        $ccOnline = $false
    }
    $results.Add((New-DoctorResult -Id 'command-center' -Category 'Web UI' -Title 'Tailnet Command Center (:8085)' -Status $(if ($ccOnline) { 'PASS' } else { 'WARN' }) -Detail $ccDetail -FixHint $(if ($ccOnline) { '' } else { 'Run Start-CommandCenter.ps1 to launch the server.' })))

    # 5. Wake-on-LAN & Power Plan
    $adapter = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' -and $_.Name -notmatch 'VMware|Tailscale|vEthernet|Loopback' } | Select-Object -First 1
    $mac = if ($null -ne $adapter -and $adapter.MacAddress) { $adapter.MacAddress -replace '-', ':' } else { '' }
    $schemeOut = (& powercfg /getactivescheme) -join ' '
    $powerPlan = 'Unknown'
    if ($schemeOut -match '\((.+)\)') { $powerPlan = $Matches[1].Trim() }
    $wolStatus = if ($mac) { 'PASS' } else { 'WARN' }
    $results.Add((New-DoctorResult -Id 'wol-power' -Category 'Power' -Title 'Wake-on-LAN & Power Plan' -Status $wolStatus -Detail "MAC=$mac Adapter=$(if ($null -ne $adapter) { $adapter.Name } else { 'None' }) Plan=$powerPlan" -FixHint $(if ($wolStatus -eq 'PASS') { '' } else { 'Run Enable-WakeOnLan.ps1 to configure NIC Wake-on-LAN.' })))

    # 6. Ollama Local AI
    $ollamaOnline = $false
    $ollamaDetail = 'Not reachable on 127.0.0.1:11434'
    try {
        $olResp = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 -ErrorAction Stop
        $mCount = if ($null -ne $olResp.models) { @($olResp.models).Count } else { 0 }
        $ollamaOnline = $true
        $ollamaDetail = "Online on :11434 ($mCount local model(s))"
    } catch {
        $ollamaOnline = $false
    }
    $results.Add((New-DoctorResult -Id 'ollama-ai' -Category 'Local AI' -Title 'Ollama Inference Engine' -Status $(if ($ollamaOnline) { 'PASS' } else { 'WARN' }) -Detail $ollamaDetail -FixHint $(if ($ollamaOnline) { '' } else { 'Start Ollama to enable Local AI and Notes RAG.' })))

    # 7. Disk Free Space (C: / G:)
    $drives = @(Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue | Where-Object { $_.Name -in @('C', 'G') })
    $lowDrives = @($drives | Where-Object { $null -ne $_.Free -and ($_.Free / 1GB) -lt 25 })
    $driveParts = @($drives | ForEach-Object { "$($_.Name):$([Math]::Round($_.Free / 1GB, 1))GB free" })
    $diskStatus = if ($drives.Count -eq 0 -or $lowDrives.Count -gt 0) { 'WARN' } else { 'PASS' }
    $results.Add((New-DoctorResult -Id 'storage-health' -Category 'System' -Title 'Disk Free Space (C: / G:)' -Status $diskStatus -Detail ($driveParts -join ' | ') -FixHint $(if ($lowDrives.Count -gt 0) { 'Free up disk space on low volume (<25GB).' } else { '' })))

    # 8. Sync Bundle Freshness
    $syncLog = Join-Path $ScriptDir 'logs\sync-latest.md'
    if (Test-Path -LiteralPath $syncLog) {
        $item = Get-Item -LiteralPath $syncLog
        $ageHours = [Math]::Round(((Get-Date) - $item.LastWriteTime).TotalHours, 1)
        $syncStatus = if ($ageHours -le 168) { 'PASS' } else { 'WARN' }
        $results.Add((New-DoctorResult -Id 'sync-bundle' -Category 'Sync' -Title 'Tailscale Device & Config Sync' -Status $syncStatus -Detail "Last sync $ageHours hour(s) ago ($($item.LastWriteTime.ToString('yyyy-MM-dd HH:mm')))" -FixHint $(if ($syncStatus -eq 'PASS') { '' } else { 'Run Sync-TailscaleDevices.ps1 to refresh bundle.' })))
    } else {
        $results.Add((New-DoctorResult -Id 'sync-bundle' -Category 'Sync' -Title 'Tailscale Device & Config Sync' -Status 'WARN' -Detail 'logs\sync-latest.md not found.' -FixHint 'Run Sync-TailscaleDevices.ps1 to create initial sync snapshot.'))
    }

    return $results.ToArray()
}

$auditResults = Invoke-TailscaleDoctor

if ($AsJson) {
    $auditResults | ConvertTo-Json -Depth 4
} else {
    $passCount = @($auditResults | Where-Object { $_.Status -eq 'PASS' }).Count
    $warnCount = @($auditResults | Where-Object { $_.Status -eq 'WARN' }).Count
    $failCount = @($auditResults | Where-Object { $_.Status -eq 'FAIL' }).Count

    Write-Output "=== CHAMPC Tailscale Doctor ($passCount PASS / $warnCount WARN / $failCount FAIL) ==="
    foreach ($r in $auditResults) {
        Write-Output "[$($r.Status)] $($r.Title) ($($r.Category)) - $($r.Detail)"
        if ($r.FixHint) {
            Write-Output "       Fix: $($r.FixHint)"
        }
    }
}
