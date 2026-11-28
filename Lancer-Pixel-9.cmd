@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\start-letec-emulator.ps1"
set "launch_result=%ERRORLEVEL%"
if not "%launch_result%"=="0" pause
exit /b %launch_result%
