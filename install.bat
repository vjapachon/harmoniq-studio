@echo off
setlocal
title Harmoniq Studio - Install

cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed or not in PATH.
    echo Download Node.js LTS from https://nodejs.org/ and run install.bat again.
    pause
    exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] npm is not installed or not in PATH.
    pause
    exit /b 1
)

node -e "const v=parseInt(process.versions.node.split('.')[0],10); if(v<20){console.error('[ERROR] Node.js 20+ required. Found '+process.version); process.exit(1);}"
if errorlevel 1 (
    pause
    exit /b 1
)

echo [1/3] Installing npm dependencies...
call npm install
if errorlevel 1 (
    echo Retrying npm install with --legacy-peer-deps...
    call npm install --legacy-peer-deps
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
)

echo [2/3] Ensuring esbuild binaries are installed...
if exist ".\node_modules\esbuild\install.js" (
    node ".\node_modules\esbuild\install.js" >nul 2>nul
)
if exist ".\node_modules\tsx\node_modules\esbuild\install.js" (
    node ".\node_modules\tsx\node_modules\esbuild\install.js" >nul 2>nul
)

echo [3/3] Building production bundle...
node ".\node_modules\vite\bin\vite.js" build
if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
)

echo.
echo Installation complete!
echo Next step: run setup.bat to configure your port, Navidrome, and SSD paths (or run launch.bat directly).
pause
