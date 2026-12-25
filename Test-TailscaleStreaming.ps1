#Requires -Version 5.1
<#
.SYNOPSIS
    Tests Tailscale peer connectivity (Direct vs. DERP relay), latency, and local streaming host readiness.
#>

[CmdletBinding()]
param(
    [string[]]$Peers = @('chases-z-fold6', 'chases-z-fold3', 'chamasus'),
    [int]$PingCount = 4
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

function Test-TailscalePeer {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true, ValueFromPipeline = $true)]
        [string]$PeerName,
        [int]$Count = 4
    )

    process {
        $raw = & tailscale ping --c $Count $PeerName 2>&1
        $lines = @($raw | ForEach-Object { $_.ToString() })

        $routeType = 'NoReply'
        $latencies = @()
        $endpoint = 'N/A'

        foreach ($line in $lines) {
            if ($line -match 'via DERP\(([^)]+)\) in ([\d\.]+)ms') {
                $routeType = ('DERP ({0})' -f $Matches[1])
                $endpoint = $Matches[1]
                $latencies += [double]$Matches[2]
            }
            elseif ($line -match 'via ([0-9a-fA-F\.\:\[\]]+) in ([\d\.]+)ms') {
                $routeType = 'Direct'
                $endpoint = $Matches[1]
                $latencies += [double]$Matches[2]
            }
        }

        $avgMs = if (@($latencies).Count -gt 0) {
            [math]::Round((($latencies | Measure-Object -Average).Average), 1)
        }
        else {
            $null
        }

        $minMs = if (@($latencies).Count -gt 0) {
            [math]::Round((($latencies | Measure-Object -Minimum).Minimum), 1)
        }
        else {
            $null
        }

        $verdict = if ($routeType -eq 'NoReply') {
            'Unreachable (check Tailscale toggle & Battery -> Unrestricted)'
        }
        elseif ($routeType -eq 'Direct' -and $minMs -le 20) {
            'Excellent (LAN/Direct)'
        }
        elseif ($routeType -eq 'Direct' -and $minMs -le 60) {
            'Good for 5G/Remote Play'
        }
        elseif ($routeType -like 'DERP*') {
            'Relayed (higher lag expected)'
        }
        else {
            'High latency'
        }

        [PSCustomObject]@{
            Peer      = $PeerName
            Route     = $routeType
            Endpoint  = $endpoint
            MinMs     = $minMs
            AvgMs     = $avgMs
            Verdict   = $verdict
        }
    }
}

Write-Host "=== Host Streaming Service Check ===" -ForegroundColor Cyan
$services = Get-Service -Name '*Apollo*', '*Sunshine*' -ErrorAction SilentlyContinue
if (@($services).Count -gt 0) {
    $services | Select-Object Name, Status, StartType | Format-Table -AutoSize
}
else {
    Write-Host "No Apollo or Sunshine service found." -ForegroundColor Yellow
}

$listening = Get-NetTCPConnection -LocalPort 47984, 47989, 47990 -ErrorAction SilentlyContinue
Write-Host ("Streaming Ports Listening: {0}/3 (47984, 47989, 47990)" -f @($listening).Count) -ForegroundColor Cyan
Write-Host ""

Write-Host "=== Tailscale Peer Latency & Route Check ===" -ForegroundColor Cyan
$results = $Peers | Test-TailscalePeer -Count $PingCount
$results | Format-Table -AutoSize
