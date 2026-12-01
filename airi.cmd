@echo off
setlocal
title AIRI Launcher
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Airi.ps1" %*
set "airi_result=%errorlevel%"
if not "%airi_result%"=="0" pause
endlocal
exit /b %airi_result%
