#Requires -Version 5.1
<#
.SYNOPSIS
    Registers (or removes) a silent per-user Windows Startup launcher for the Tailnet Command Center.
#>

[CmdletBinding()]
param(
    [switch]$Unregister
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

$startupDir = [Environment]::GetFolderPath('Startup')
$vbsPath = Join-Path $startupDir 'TailnetCommandCenter.vbs'
$launcherPs1 = Join-Path $ScriptDir 'Start-CommandCenter.ps1'

if ($Unregister) {
    if (Test-Path $vbsPath) {
        Remove-Item -Path $vbsPath -Force
        Write-Host ("Removed Startup entry: {0}" -f $vbsPath) -ForegroundColor Yellow
    }
    else {
        Write-Host "No Startup entry found." -ForegroundColor Gray
    }
    exit 0
}

if (-not (Test-Path $launcherPs1)) {
    throw "Start-CommandCenter.ps1 not found at $launcherPs1"
}

$vbsContent = @"
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
target = "$launcherPs1"
For i = 1 To 20
    If fso.FileExists(target) Then Exit For
    WScript.Sleep 3000
Next
If fso.FileExists(target) Then
    shell.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & target & """ -Port 8085", 0, False
End If
"@

Set-Content -Path $vbsPath -Value $vbsContent -Encoding Ascii
Write-Host ("Registered silent Windows Startup launcher: {0}" -f $vbsPath) -ForegroundColor Green
