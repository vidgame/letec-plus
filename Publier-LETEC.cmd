@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0tools\LetecPublisher.ps1"
if errorlevel 1 pause
