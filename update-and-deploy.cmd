@echo off
rem Rain Moth portal: get the latest code from GitHub, update the live database, and deploy.
rem Double-click to run. It stops without changing anything if this PC has unsaved code changes.
cd /d "%~dp0"
echo Updating the Rain Moth portal. This takes a minute or two...
call :main > "%~dp0update-log.txt" 2>&1
set RESULT=%ERRORLEVEL%
type "%~dp0update-log.txt"
echo.
if "%RESULT%"=="0" (echo Done. The portal is live at https://portal.rainmoth.org) else (echo Something went wrong. Leave this window open and tell Claude.)
pause
exit /b %RESULT%

:main
for /f %%B in ('git rev-parse --abbrev-ref HEAD') do set BRANCH=%%B
if not "%BRANCH%"=="main" (echo This copy is on "%BRANCH%", not main. Stopping. & exit /b 1)
git status --porcelain --untracked-files=no > "%TEMP%\rainmoth-status.txt"
for %%A in ("%TEMP%\rainmoth-status.txt") do if %%~zA gtr 0 (echo This PC has unsaved code changes. Stopping so nothing is lost. & type "%TEMP%\rainmoth-status.txt" & exit /b 1)
echo --- Getting the latest code
git fetch origin main || exit /b 1
git merge --ff-only origin/main || exit /b 1
git log --oneline -1
echo --- Installing packages
call npm install --no-audit --no-fund || exit /b 1
echo --- Updating the live database
set CI=true
call npm run db:migrate:remote || exit /b 1
echo --- Deploying
call npm run deploy || exit /b 1
exit /b 0
