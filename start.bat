@echo off
rem Serves this folder on http://localhost:8765 and opens Pocket in your browser.
rem YouTube videos need the page to come from a web address, not straight from the file.
cd /d "%~dp0"
set PORT=8765

py -3 --version >nul 2>&1
if %errorlevel%==0 (
  py -3 serve.py %PORT%
  goto :eof
)
python --version >nul 2>&1
if %errorlevel%==0 (
  python serve.py %PORT%
  goto :eof
)
rem No Python: use the small PowerShell server instead.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1" -Port %PORT%
