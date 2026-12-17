@echo off
chcp 65001 >nul
setlocal
title Harmoniq Studio - Launcher

cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed or not in PATH.
    echo Please run install.bat first.
    pause
    exit /b 1
)

if not exist "node_modules\tsx\dist\cli.mjs" (
    echo [ERROR] Dependencies are not installed yet.
    echo Please run install.bat first.
    pause
    exit /b 1
)

set "APP_PORT=4545"
if exist ".env" (
    for /f "tokens=1,* delims==" %%A in ('findstr /r /b /i "PORT=" ".env" 2^>nul') do (
        if not "%%~B"=="" set "APP_PORT=%%~B"
    )
)
set "APP_PORT=%APP_PORT: =%"

if not "%~1"=="" (
    if /i not "%~1"=="--prod" if /i not "%~1"=="--dev" set "APP_PORT=%~1"
)

set "PORT=%APP_PORT%"

for /f "tokens=5" %%P in ('netstat -aon 2^>nul ^| findstr ":%APP_PORT% " ^| findstr "LISTENING"') do (
    echo Stopping previous instance on port %APP_PORT%, PID %%P...
    taskkill /F /PID %%P >nul 2>nul
)
timeout /t 1 /nobreak >nul

echo Starting Harmoniq Studio on http://localhost:%APP_PORT% ...
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:%APP_PORT%"

if /i "%~1"=="--prod" (
    if exist "dist\index.html" set "NODE_ENV=production"
) else if /i not "%~1"=="--dev" (
    set "DISABLE_HMR=true"
)

node ".\node_modules\tsx\dist\cli.mjs" server.ts
if errorlevel 1 (
    echo.
    echo [ERROR] Harmoniq Studio exited with an error.
)
pause
