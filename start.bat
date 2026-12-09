@echo off
rem Serves this folder on http://localhost:8765 and opens Pocket in your browser.
rem YouTube videos need the page to come from a web address, not straight from the file.
cd /d "%~dp0"
set PORT=8765
set URL=http://localhost:%PORT%/index.html

py -3 --version >nul 2>&1
if %errorlevel%==0 (
  start "" "%URL%"
  echo Pocket is running at %URL% - use this address, not 127.0.0.1
  echo Close this window to stop it.
  py -3 -m http.server %PORT% --bind 127.0.0.1
  goto :eof
)
python --version >nul 2>&1
if %errorlevel%==0 (
  start "" "%URL%"
  echo Pocket is running at %URL% - use this address, not 127.0.0.1
  echo Close this window to stop it.
  python -m http.server %PORT% --bind 127.0.0.1
  goto :eof
)
rem No Python: use the small PowerShell server instead.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1" -Port %PORT%
