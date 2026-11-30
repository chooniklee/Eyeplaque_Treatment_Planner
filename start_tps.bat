@echo off
cd /d "%~dp0"
echo Starting COMS Eye Plaque 3D Web TPS (IsoAid IAI-125A) on http://127.0.0.1:8095 ...
where node >nul 2>nul
if %errorlevel%==0 (
  start "" "http://127.0.0.1:8095"
  node serve.mjs 8095
) else (
  echo Node.js not found - using built-in Windows PowerShell server...
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1" -Port 8095 -OpenBrowser
)
pause
