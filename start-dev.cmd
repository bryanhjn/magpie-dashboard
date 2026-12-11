@echo off
setlocal
cd /d "%~dp0"
title Magpie Dashboard Dev

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-dev.ps1"

if errorlevel 1 (
  echo.
  echo Startup failed. Check the messages above, then press any key to close.
  pause >nul
)

endlocal
