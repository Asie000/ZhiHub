@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-zhivault.ps1" %*
if errorlevel 1 (
  echo.
  echo ZhiVault start failed.
  pause
)
endlocal
