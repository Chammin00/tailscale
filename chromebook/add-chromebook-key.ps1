<#
.SYNOPSIS
    Imports the Chromebook SSH public key into Windows OpenSSH administrators_authorized_keys.
.DESCRIPTION
    Run this script from an elevated (Administrator) PowerShell prompt on CHAMPC
    after running setup-chromebook.sh on ChromeOS. By default it reads chromebook.pub
    from the same directory, appends the key if not already present, and enforces
    strict ACLs required by Windows OpenSSH.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter()]
    [string]$KeyPath = 'chromebook.pub',

    [Parameter()]
    [string]$PublicKey
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

$currentPrincipal = New-Object Security.Principal.WindowsPrincipal(
    [Security.Principal.WindowsIdentity]::GetCurrent()
)
if (-not $currentPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Please run this script in an Administrator PowerShell window.'
}

if ([string]::IsNullOrWhiteSpace($PublicKey)) {
    if (-not (Test-Path -Path $KeyPath)) {
        throw "Public key file not found at '$KeyPath'. Run setup-chromebook.sh on ChromeOS first or pass -PublicKey."
    }
    $PublicKey = (Get-Content -Path $KeyPath -Raw).Trim()
} else {
    $PublicKey = $PublicKey.Trim()
}

if ($PublicKey -notmatch '^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+)\s+\S+') {
    throw 'Provided public key does not appear to be a valid OpenSSH public key.'
}

$adminKeysPath = 'C:\ProgramData\ssh\administrators_authorized_keys'
$sshDir = Split-Path -Parent $adminKeysPath
if (-not (Test-Path -Path $sshDir)) {
    New-Item -Path $sshDir -ItemType Directory -Force | Out-Null
}
if (-not (Test-Path -Path $adminKeysPath)) {
    New-Item -Path $adminKeysPath -ItemType File -Force | Out-Null
}

$existingKeys = @(Get-Content -Path $adminKeysPath -ErrorAction SilentlyContinue | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
$added = $false

if ($existingKeys -notcontains $PublicKey) {
    if ($PSCmdlet.ShouldProcess($adminKeysPath, 'Add Chromebook SSH public key')) {
        Add-Content -Path $adminKeysPath -Value $PublicKey -Encoding utf8
        $added = $true
    }
}

# Enforce strict ACLs required by Windows OpenSSH for administrators_authorized_keys
icacls.exe $adminKeysPath /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F' | Out-Null

$svc = Get-Service -Name 'sshd' -ErrorAction SilentlyContinue
$totalKeys = @(Get-Content -Path $adminKeysPath -ErrorAction SilentlyContinue | Where-Object { $_.Trim() -ne '' }).Count

[PSCustomObject]@{
    AuthKeysFile = $adminKeysPath
    KeyAdded     = $added
    TotalKeys    = $totalKeys
    SshdStatus   = if ($null -ne $svc) { $svc.Status.ToString() } else { 'Not Installed' }
}
