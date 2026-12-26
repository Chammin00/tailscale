<#
.SYNOPSIS
    Synchronizes local Antigravity configuration and Git project repositories across Tailscale devices.

.DESCRIPTION
    1. Queries Tailscale peers via `tailscale status --json`.
    2. Mirrors portable Antigravity configuration (skills, rules, plugins, sidecars, mcp_config.json)
       into a shared sync bundle inside the Tailscale workspace (synced via Google Drive).
    3. Attempts non-interactive SSH sync to online Windows/Linux Tailscale peers (skips offline peers).
    4. Fetches and fast-forward pulls clean Git repositories under the Antigravity Projects root.
    5. Writes a Markdown summary report to logs\sync-latest.md.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$ProjectsRoot = "g:\My Drive\Antigravity\Projects",
    [string]$AntigravityConfigDir = (Join-Path -Path $env:USERPROFILE -ChildPath ".gemini\config"),
    [string]$SshUser = $env:USERNAME,
    [switch]$AutoPush
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = $PSScriptRoot }
Set-Location -Path $ScriptDir

$BundleDir = Join-Path -Path $ScriptDir -ChildPath "sync-bundle\antigravity-config"
$LogsDir = Join-Path -Path $ScriptDir -ChildPath "logs"
$LatestReportPath = Join-Path -Path $LogsDir -ChildPath "sync-latest.md"

function Invoke-NativeQuiet {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [string[]]$ArgumentList = @()
    )

    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $FilePath @ArgumentList 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevPref
    }

    return [PSCustomObject]@{
        ExitCode = $code
        Output   = @($output | ForEach-Object { $_.ToString() })
    }
}

function Get-TailscalePeerInventory {
    [CmdletBinding()]
    param()

    $rawJson = & tailscale status --json 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "tailscale status failed with exit code ${LASTEXITCODE}: $rawJson"
    }

    $status = ($rawJson -join "`n") | ConvertFrom-Json
    $peers = New-Object System.Collections.Generic.List[object]

    if ($null -ne $status.Peer) {
        foreach ($prop in $status.Peer.PSObject.Properties) {
            $peer = $prop.Value
            $ipv4 = $null
            if ($null -ne $peer.TailscaleIPs) {
                $ipv4 = @($peer.TailscaleIPs | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' }) | Select-Object -First 1
            }

            $lastSeen = $null
            if ($null -ne $peer.PSObject.Properties['LastSeen']) {
                $lastSeen = $peer.LastSeen
            }

            $peers.Add([PSCustomObject]@{
                HostName = $peer.HostName
                DNSName  = $peer.DNSName
                OS       = $peer.OS
                IP       = $ipv4
                Online   = [bool]$peer.Online
                LastSeen = $lastSeen
            })
        }
    }

    $selfHost = $env:COMPUTERNAME
    if ($null -ne $status.Self -and $null -ne $status.Self.PSObject.Properties['HostName']) {
        $selfHost = $status.Self.HostName
    }

    return [PSCustomObject]@{
        SelfHost = $selfHost
        Peers    = $peers.ToArray()
    }
}

function Sync-AntigravityConfigBundle {
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory)][string]$SourceDir,
        [Parameter(Mandatory)][string]$TargetDir
    )

    if (-not (Test-Path -LiteralPath $SourceDir)) {
        throw [System.IO.DirectoryNotFoundException] "Antigravity config directory not found: $SourceDir"
    }

    if (-not (Test-Path -LiteralPath $TargetDir)) {
        New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
    }

    $portableFolders = @("skills", "rules", "sidecars")
    $portableFiles = @("mcp_config.json")
    $results = New-Object System.Collections.Generic.List[object]

    foreach ($folder in $portableFolders) {
        $src = Join-Path -Path $SourceDir -ChildPath $folder
        $dst = Join-Path -Path $TargetDir -ChildPath $folder

        if (-not (Test-Path -LiteralPath $src)) {
            $results.Add([PSCustomObject]@{ Item = $folder; Status = "Skipped (missing)" })
            continue
        }

        if ($PSCmdlet.ShouldProcess($dst, "Mirror Antigravity folder $folder")) {
            & robocopy $src $dst /MIR /XD node_modules .git __pycache__ .venv /XF *.log *.tmp *.lock /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS /NP | Out-Null
            $rc = $LASTEXITCODE
            if ($rc -lt 8) {
                $statusText = if ($rc -eq 0) { "Up to date" } else { "Synced" }
                $results.Add([PSCustomObject]@{ Item = $folder; Status = $statusText })
            } else {
                $results.Add([PSCustomObject]@{ Item = $folder; Status = "Error (robocopy $rc)" })
            }
        }
    }

    foreach ($file in $portableFiles) {
        $src = Join-Path -Path $SourceDir -ChildPath $file
        $dst = Join-Path -Path $TargetDir -ChildPath $file

        if (-not (Test-Path -LiteralPath $src)) {
            $results.Add([PSCustomObject]@{ Item = $file; Status = "Skipped (missing)" })
            continue
        }

        if ($PSCmdlet.ShouldProcess($dst, "Copy Antigravity file $file")) {
            Copy-Item -LiteralPath $src -Destination $dst -Force
            $results.Add([PSCustomObject]@{ Item = $file; Status = "Synced" })
        }
    }

    $pluginsDir = Join-Path -Path $SourceDir -ChildPath "plugins"
    if (Test-Path -LiteralPath $pluginsDir) {
        $pluginNames = @(Get-ChildItem -LiteralPath $pluginsDir -Directory -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name | Sort-Object)
        $manifestPath = Join-Path -Path $TargetDir -ChildPath "plugins-manifest.json"
        if ($PSCmdlet.ShouldProcess($manifestPath, "Write installed plugins manifest")) {
            $manifestObj = [PSCustomObject]@{
                GeneratedAt = (Get-Date -Format "o")
                SourceHost  = $env:COMPUTERNAME
                PluginCount = $pluginNames.Count
                Plugins     = $pluginNames
            }
            $manifestObj | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
            $results.Add([PSCustomObject]@{ Item = "plugins-manifest.json"; Status = "Synced ($($pluginNames.Count) plugins)" })
        }
    }

    return $results.ToArray()
}

function Invoke-TailscalePeerSshPush {
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory)][object[]]$Peers,
        [Parameter(Mandatory)][string]$LocalBundleDir,
        [Parameter(Mandatory)][string]$UserName
    )

    $results = New-Object System.Collections.Generic.List[object]
    $sshCmd = Get-Command -Name "ssh" -ErrorAction SilentlyContinue
    $scpCmd = Get-Command -Name "scp" -ErrorAction SilentlyContinue

    foreach ($peer in $Peers) {
        if (-not $peer.Online) {
            $results.Add([PSCustomObject]@{
                HostName = $peer.HostName
                OS       = $peer.OS
                IP       = $peer.IP
                Status   = "Offline (skipped)"
            })
            continue
        }

        if ($peer.OS -eq "android" -or $peer.OS -eq "iOS") {
            $results.Add([PSCustomObject]@{
                HostName = $peer.HostName
                OS       = $peer.OS
                IP       = $peer.IP
                Status   = "Mobile peer (uses Drive/Git)"
            })
            continue
        }

        if ($null -eq $sshCmd -or $null -eq $scpCmd -or [string]::IsNullOrWhiteSpace($peer.IP)) {
            $results.Add([PSCustomObject]@{
                HostName = $peer.HostName
                OS       = $peer.OS
                IP       = $peer.IP
                Status   = "SSH unavailable"
            })
            continue
        }

        $target = "${UserName}@$($peer.IP)"
        $probe = Invoke-NativeQuiet -FilePath "ssh" -ArgumentList @("-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "StrictHostKeyChecking=accept-new", $target, "echo ok")
        if ($probe.ExitCode -ne 0) {
            $results.Add([PSCustomObject]@{
                HostName = $peer.HostName
                OS       = $peer.OS
                IP       = $peer.IP
                Status   = "Online (SSH key/server not configured)"
            })
            continue
        }

        if ($PSCmdlet.ShouldProcess($target, "Push Antigravity config bundle over Tailscale SSH")) {
            if ($peer.OS -eq "windows") {
                $null = Invoke-NativeQuiet -FilePath "ssh" -ArgumentList @("-o", "BatchMode=yes", "-o", "ConnectTimeout=5", $target, "powershell -NoProfile -Command `"New-Item -ItemType Directory -Force -Path `$env:USERPROFILE\.gemini\config | Out-Null`"")
                $copyRes = Invoke-NativeQuiet -FilePath "scp" -ArgumentList @("-q", "-r", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "$LocalBundleDir\*", "${target}:.gemini/config/")
            } else {
                $null = Invoke-NativeQuiet -FilePath "ssh" -ArgumentList @("-o", "BatchMode=yes", "-o", "ConnectTimeout=5", $target, "mkdir -p ~/.gemini/config")
                $copyRes = Invoke-NativeQuiet -FilePath "scp" -ArgumentList @("-q", "-r", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "$LocalBundleDir\*", "${target}:~/.gemini/config/")
            }

            if ($copyRes.ExitCode -eq 0) {
                $results.Add([PSCustomObject]@{
                    HostName = $peer.HostName
                    OS       = $peer.OS
                    IP       = $peer.IP
                    Status   = "Synced via Tailscale SSH"
                })
            } else {
                $results.Add([PSCustomObject]@{
                    HostName = $peer.HostName
                    OS       = $peer.OS
                    IP       = $peer.IP
                    Status   = "SSH copy failed (exit $($copyRes.ExitCode))"
                })
            }
        }
    }

    return $results.ToArray()
}

function Sync-GitProjects {
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory)][string]$RootPath,
        [switch]$AllowAutoPush
    )

    $results = New-Object System.Collections.Generic.List[object]
    if (-not (Test-Path -LiteralPath $RootPath)) {
        return $results.ToArray()
    }

    $env:GIT_TERMINAL_PROMPT = "0"
    $dirs = Get-ChildItem -LiteralPath $RootPath -Directory -ErrorAction SilentlyContinue
    foreach ($dir in $dirs) {
        $gitDir = Join-Path -Path $dir.FullName -ChildPath ".git"
        if (-not (Test-Path -LiteralPath $gitDir)) {
            continue
        }

        $repoName = $dir.Name
        $branch = (& git -C $dir.FullName rev-parse --abbrev-ref HEAD 2>$null) -join ""
        $remotes = @(& git -C $dir.FullName remote 2>$null)
        $dirtyLines = @(& git -C $dir.FullName status --porcelain 2>$null)
        $isDirty = ($dirtyLines.Count -gt 0)

        if ($remotes.Count -eq 0) {
            $results.Add([PSCustomObject]@{
                Repo   = $repoName
                Branch = $branch
                Dirty  = $isDirty
                Status = "Local-only (no remote)"
            })
            continue
        }

        $fetchRes = Invoke-NativeQuiet -FilePath "git" -ArgumentList @("-C", $dir.FullName, "fetch", "--prune")
        if ($fetchRes.ExitCode -ne 0) {
            $results.Add([PSCustomObject]@{
                Repo   = $repoName
                Branch = $branch
                Dirty  = $isDirty
                Status = "Fetch failed"
            })
            continue
        }

        $countsRes = Invoke-NativeQuiet -FilePath "git" -ArgumentList @("-C", $dir.FullName, "rev-list", "--left-right", "--count", "HEAD...@{u}")
        $countsRaw = if ($countsRes.ExitCode -eq 0) { ($countsRes.Output -join "").Trim() } else { "" }
        if ([string]::IsNullOrWhiteSpace($countsRaw)) {
            $results.Add([PSCustomObject]@{
                Repo   = $repoName
                Branch = $branch
                Dirty  = $isDirty
                Status = if ($isDirty) { "No upstream (dirty)" } else { "No upstream" }
            })
            continue
        }

        $parts = $countsRaw -split '\s+'
        $ahead = [int]$parts[0]
        $behind = [int]$parts[1]

        $statusMsg = "Up to date"
        if ($behind -gt 0 -and -not $isDirty) {
            if ($PSCmdlet.ShouldProcess($repoName, "git pull --ff-only")) {
                $pullRes = Invoke-NativeQuiet -FilePath "git" -ArgumentList @("-C", $dir.FullName, "pull", "--ff-only")
                if ($pullRes.ExitCode -eq 0) {
                    $statusMsg = "Pulled $behind commit(s)"
                    $behind = 0
                } else {
                    $statusMsg = "Pull failed (diverged)"
                }
            }
        } elseif ($behind -gt 0 -and $isDirty) {
            $statusMsg = "Behind $behind (dirty - skipped pull)"
        }

        if ($ahead -gt 0) {
            if ($AllowAutoPush -and -not $isDirty -and $behind -eq 0) {
                if ($PSCmdlet.ShouldProcess($repoName, "git push")) {
                    $pushRes = Invoke-NativeQuiet -FilePath "git" -ArgumentList @("-C", $dir.FullName, "push")
                    if ($pushRes.ExitCode -eq 0) {
                        $statusMsg = "Pushed $ahead commit(s)"
                    } else {
                        $statusMsg = "Push failed"
                    }
                }
            } else {
                $statusMsg = if ($statusMsg -eq "Up to date") {
                    "Ahead $ahead (unpushed)"
                } else {
                    "$statusMsg; ahead $ahead"
                }
            }
        } elseif ($isDirty -and $statusMsg -eq "Up to date") {
            $statusMsg = "Dirty ($($dirtyLines.Count) change(s))"
        }

        $results.Add([PSCustomObject]@{
            Repo   = $repoName
            Branch = $branch
            Dirty  = $isDirty
            Status = $statusMsg
        })
    }

    return $results.ToArray()
}

if (-not (Test-Path -LiteralPath $LogsDir)) {
    New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null
}

$timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz"
$inventory = Get-TailscalePeerInventory
$bundleResults = Sync-AntigravityConfigBundle -SourceDir $AntigravityConfigDir -TargetDir $BundleDir
$peerResults = Invoke-TailscalePeerSshPush -Peers $inventory.Peers -LocalBundleDir $BundleDir -UserName $SshUser
$gitResults = Sync-GitProjects -RootPath $ProjectsRoot -AllowAutoPush:$AutoPush

$reportLines = New-Object System.Collections.Generic.List[string]
$reportLines.Add("# Tailscale & Antigravity Sync Report")
$reportLines.Add("")
$reportLines.Add("- **Timestamp:** $timestamp")
$reportLines.Add("- **Hub Host:** $($inventory.SelfHost)")
$reportLines.Add("- **Bundle Path:** $BundleDir")
$reportLines.Add("")
$reportLines.Add("## Tailscale Peers")
$reportLines.Add("| Host | OS | Tailscale IP | Sync Status |")
$reportLines.Add("| :--- | :--- | :--- | :--- |")
foreach ($p in $peerResults) {
    $reportLines.Add("| $($p.HostName) | $($p.OS) | $($p.IP) | $($p.Status) |")
}
$reportLines.Add("")
$reportLines.Add("## Antigravity Config Bundle")
$reportLines.Add("| Item | Status |")
$reportLines.Add("| :--- | :--- |")
foreach ($b in $bundleResults) {
    $reportLines.Add("| $($b.Item) | $($b.Status) |")
}
$reportLines.Add("")
$reportLines.Add("## Git Projects ($($gitResults.Count) repos)")
$reportLines.Add("| Repository | Branch | Dirty | Status |")
$reportLines.Add("| :--- | :--- | :--- | :--- |")
foreach ($g in $gitResults) {
    $reportLines.Add("| $($g.Repo) | $($g.Branch) | $($g.Dirty) | $($g.Status) |")
}

Set-Content -LiteralPath $LatestReportPath -Value ($reportLines -join "`r`n") -Encoding UTF8

[PSCustomObject]@{
    Timestamp     = $timestamp
    HubHost       = $inventory.SelfHost
    ReportPath    = $LatestReportPath
    Peers         = $peerResults
    ConfigBundle  = $bundleResults
    GitReposCount = @($gitResults).Count
    GitRepos      = $gitResults
}
