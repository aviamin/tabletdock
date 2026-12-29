@echo off
rem Double-click this. It sets TabletDock up the first time and after an update, then starts it.
title TabletDock
cd /d "%~dp0"
call :checknode && goto ready
echo TabletDock needs Node.js 22.13 or newer, a free program that runs it. Installing it now...
winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
set "PATH=%ProgramFiles%\nodejs;%PATH%"
call :checknode && goto ready
echo.
echo Could not install Node.js. Get it from https://nodejs.org, then double-click this file again.
pause
exit /b 1
:ready
node bin\ready.mjs && goto start
echo Setting up TabletDock. This takes about a minute, only the first time and after an update.
call npm install --no-fund --no-audit
if errorlevel 1 goto failed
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
:checknode
where node >nul 2>nul || exit /b 1
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
exit /b %errorlevel%
