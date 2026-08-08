@echo off
setlocal
cd /d "%~dp0"

echo Installing the local controller...
call npm.cmd install
if errorlevel 1 goto :failed

echo Installing the Playwright Chromium runtime...
call npx.cmd playwright install chromium
if errorlevel 1 goto :failed

echo.
echo Setup complete.
echo Run start_controller.cmd whenever you want to open the dashboard.
pause
exit /b 0

:failed
echo.
echo Setup did not complete. Check the error above and try again.
pause
exit /b 1
