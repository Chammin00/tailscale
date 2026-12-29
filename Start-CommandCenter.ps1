#Requires -Version 5.1
<#
.SYNOPSIS
    Starts the Tailnet Mobile Command Center server and exposes it privately over HTTPS via Tailscale Serve.
#>

[CmdletBinding()]
param(
    [int]$Port = 8085,
    [switch]$Stop
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

$serverScript = Join-Path $ScriptDir 'command-center\server.mjs'
$pidFile = Join-Path $ScriptDir 'command-center\data\server.pid'

if ($Stop) {
    if (Test-Path $pidFile) {
        $existingPid = Get-Content $pidFile -ErrorAction SilentlyContinue
        if ($existingPid) {
            Stop-Process -Id ([int]$existingPid) -Force -ErrorAction SilentlyContinue
        }
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    }
    & tailscale serve --https=443 off 2>$null | Out-Null
    Write-Host "Tailnet Command Center stopped." -ForegroundColor Yellow
    exit 0
}

if (-not (Test-Path $serverScript)) {
    throw "Server script not found at $serverScript"
}

$alreadyListening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -ne $alreadyListening) {
    Write-Host ("Command Center already listening on port {0} (PID {1})." -f $Port, $alreadyListening.OwningProcess) -ForegroundColor Green
    New-Item -ItemType Directory -Path (Split-Path $pidFile) -Force | Out-Null
    Set-Content -Path $pidFile -Value $alreadyListening.OwningProcess -Encoding Ascii
}
else {
    if (Test-Path $pidFile) {
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    }
    $env:PORT = "$Port"
    $env:HOST = '127.0.0.1'
    $proc = Start-Process -FilePath 'node.exe' -ArgumentList ('"{0}"' -f $serverScript) -WindowStyle Hidden -PassThru
    New-Item -ItemType Directory -Path (Split-Path $pidFile) -Force | Out-Null
    Set-Content -Path $pidFile -Value $proc.Id -Encoding Ascii
    Start-Sleep -Seconds 1
    Write-Host ("Started Tailnet Command Center (PID {0}) on http://127.0.0.1:{1}" -f $proc.Id, $Port) -ForegroundColor Green
}

& tailscale serve --bg $Port
$dnsName = ((& tailscale status --json | ConvertFrom-Json).Self.DNSName).TrimEnd('.')
Write-Host ("Private Tailnet HTTPS URL: https://{0}" -f $dnsName) -ForegroundColor Cyan
