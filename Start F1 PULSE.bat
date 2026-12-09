@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start F1 PULSE.ps1"
if errorlevel 1 pause
