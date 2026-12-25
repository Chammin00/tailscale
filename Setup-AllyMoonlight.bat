@echo off
title ROG Ally - Moonlight Setup for CHAMPC
echo ====================================================
echo  Installing Moonlight for Windows on ROG Ally...
echo ====================================================
winget install --id MoonlightGameStreamingProject.Moonlight --exact --accept-package-agreements --accept-source-agreements
echo.
echo ====================================================
echo  Launching Moonlight...
echo  1. Click Add PC (+) and enter: 100.82.93.43
echo  2. Click champc to get your 4-digit PIN
echo  3. Reply with the PIN in Antigravity to pair!
echo ====================================================
if exist "%ProgramFiles%\Moonlight Game Streaming\Moonlight.exe" (
    start "" "%ProgramFiles%\Moonlight Game Streaming\Moonlight.exe"
) else if exist "%LocalAppData%\Programs\Moonlight Game Streaming\Moonlight.exe" (
    start "" "%LocalAppData%\Programs\Moonlight Game Streaming\Moonlight.exe"
)
pause
