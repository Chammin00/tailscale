<#
.SYNOPSIS
    Installs and configures OpenSSH Server on Windows (CHAMPC) scoped for Tailscale access.
.DESCRIPTION
    Run this script from an elevated (Administrator) PowerShell prompt.
    It installs OpenSSH.Server, enables the sshd service, adds a Tailscale-scoped
    firewall rule (100.64.0.0/10) on TCP 22, and sets PowerShell as the default SSH shell.
#>
[CmdletBinding(SupportsShouldProcess)]
param()

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

# Verify Administrator elevation
$currentPrincipal = New-Object Security.Principal.WindowsPrincipal(
    [Security.Principal.WindowsIdentity]::GetCurrent()
)
if (-not $currentPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Please run this script in an Administrator PowerShell window.'
}

Write-Output '1. Checking OpenSSH Server service...'
$sshdService = Get-Service -Name 'sshd' -ErrorAction SilentlyContinue
if ($null -eq $sshdService) {
    Write-Output 'Installing official Microsoft Win32-OpenSSH Server via winget...'
    & winget install --id 'Microsoft.OpenSSH.Preview' -e --silent --accept-package-agreements --accept-source-agreements --override 'ADDLOCAL=Server'
    if ($LASTEXITCODE -ne 0) {
        throw "winget install Microsoft.OpenSSH.Preview failed with exit code $LASTEXITCODE"
    }

    $sshdService = Get-Service -Name 'sshd' -ErrorAction SilentlyContinue
    if ($null -eq $sshdService) {
        $installScript = 'C:\Program Files\OpenSSH\install-sshd.ps1'
        if (Test-Path -Path $installScript) {
            Write-Output 'Registering sshd service via install-sshd.ps1...'
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installScript
        }
    }

    $sshdService = Get-Service -Name 'sshd' -ErrorAction SilentlyContinue
    if ($null -eq $sshdService) {
        throw 'sshd service still not found after installing Microsoft.OpenSSH.Preview.'
    }
} else {
    Write-Output 'OpenSSH Server (sshd) is already installed.'
}

Write-Output '2. Starting and enabling sshd service...'
Set-Service -Name 'sshd' -StartupType 'Automatic'
Start-Service -Name 'sshd'

Write-Output '3. Configuring Windows Firewall for Tailscale SSH (100.64.0.0/10 -> TCP 22)...'
$ruleName = 'OpenSSH-Server-Tailscale-In-TCP'
$existingRule = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
if ($null -eq $existingRule) {
    New-NetFirewallRule -Name $ruleName `
        -DisplayName 'OpenSSH Server (Tailscale Only)' `
        -Enabled True `
        -Direction Inbound `
        -Protocol TCP `
        -Action Allow `
        -LocalPort 22 `
        -RemoteAddress '100.64.0.0/10' | Out-Null
} else {
    Set-NetFirewallRule -Name $ruleName -Enabled True -RemoteAddress '100.64.0.0/10' | Out-Null
}

Write-Output '4. Setting PowerShell as the default OpenSSH shell...'
New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' `
    -Name 'DefaultShell' `
    -Value 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' `
    -PropertyType 'String' `
    -Force | Out-Null

Write-Output '5. Ensuring administrators_authorized_keys file exists with proper ACLs...'
$adminKeysPath = 'C:\ProgramData\ssh\administrators_authorized_keys'
if (-not (Test-Path -Path $adminKeysPath)) {
    New-Item -Path $adminKeysPath -ItemType File -Force | Out-Null
}
icacls.exe $adminKeysPath /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F' | Out-Null

$svc = Get-Service -Name 'sshd'
$tsIp = (& tailscale ip -4 2>$null)

[PSCustomObject]@{
    Service      = $svc.Name
    Status       = $svc.Status
    StartType    = $svc.StartType
    TailscaleIP  = $tsIp
    Username     = $env:USERNAME
    AuthKeysFile = $adminKeysPath
}
