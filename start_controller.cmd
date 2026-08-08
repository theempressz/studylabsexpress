@echo off
setlocal
cd /d "%~dp0"
set "CONTROLLER_URL=http://127.0.0.1:4173"

if not exist "node_modules\playwright\package.json" (
  echo The controller needs its one-time setup first.
  call setup_controller.cmd
  if errorlevel 1 goto :failed
)

powershell.exe -NoProfile -Command "try { Invoke-RestMethod -Uri '%CONTROLLER_URL%/api/state' -TimeoutSec 1 | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 goto :open

echo Starting Multi-Session Test Controller...
powershell.exe -NoProfile -Command "$root = (Get-Location).Path; Start-Process -FilePath 'node.exe' -ArgumentList 'server.mjs' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $root 'controller.log') -RedirectStandardError (Join-Path $root 'controller-error.log')"
if errorlevel 1 goto :failed

powershell.exe -NoProfile -Command "$ready = $false; 1..60 | ForEach-Object { try { Invoke-RestMethod -Uri '%CONTROLLER_URL%/api/state' -TimeoutSec 1 | Out-Null; $ready = $true; break } catch { Start-Sleep -Milliseconds 200 } }; if ($ready) { exit 0 } else { exit 1 }"
if errorlevel 1 goto :failed

:open
echo Controller is ready. Opening the dashboard...
powershell.exe -NoProfile -Command "Start-Process '%CONTROLLER_URL%'"
if errorlevel 1 goto :failed
echo.
echo Dashboard opened successfully.
echo This launcher can close now; the controller keeps running in the background.
echo If you do not see it, open %CONTROLLER_URL% in any browser.
powershell.exe -NoProfile -Command "Start-Sleep -Seconds 4"
exit /b 0

:failed
echo.
echo The controller could not start or open.
echo.
if exist "controller-error.log" type "controller-error.log"
echo.
echo Send me a screenshot of this window if the message above is unclear.
pause
exit /b 1
