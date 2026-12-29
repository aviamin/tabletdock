@echo off
rem Double-click this. It sets TabletDock up the first time, then starts it.
title TabletDock
cd /d "%~dp0"
where node >nul 2>nul && goto ready
echo TabletDock needs Node.js, a free program that runs it. Installing it now...
winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
set "PATH=%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>nul && goto ready
echo.
echo Could not install Node.js. Get it from https://nodejs.org, then double-click this file again.
pause
exit /b 1
:ready
if exist "dist\server.mjs" goto start
echo Setting up TabletDock. This takes about a minute, only the first time.
call npm install --no-fund --no-audit
if not exist "dist\server.mjs" goto failed
:start
node bin\tabletdock.mjs %*
if errorlevel 1 goto failed
exit /b 0
:failed
echo.
echo TabletDock could not start. The lines above say why.
pause
exit /b 1
