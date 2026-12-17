@echo off
chcp 65001 >nul
setlocal
title Harmoniq Studio - Setup

cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed or not in PATH.
    pause
    exit /b 1
)

echo ========================================================
echo   Harmoniq Studio - Configuration Setup (.env)
echo   Press Enter to keep the default or leave blank.
echo ========================================================
echo.

set "CFG_PORT=4545"
set "CFG_NAVI_URL="
set "CFG_NAVI_USER="
set "CFG_NAVI_PASS="
set "CFG_ROOTS="

set /p "IN_PORT=Server port [4545]: "
if not "%IN_PORT%"=="" set "CFG_PORT=%IN_PORT%"

set /p "CFG_NAVI_URL=Navidrome URL (e.g. http://192.168.1.50:4533): "
set /p "CFG_NAVI_USER=Navidrome Username: "
set /p "CFG_NAVI_PASS=Navidrome Password: "
set /p "CFG_ROOTS=Local/SSD Music Roots (comma-separated, e.g. D:\Music,E:\DJ): "

node -e "const fs=require('fs');const lines=['PORT='+(process.env.CFG_PORT||'4545'),'APP_URL=http://localhost:'+(process.env.CFG_PORT||'4545'),'NAVIDROME_URL='+(process.env.CFG_NAVI_URL||''),'NAVIDROME_USER='+(process.env.CFG_NAVI_USER||''),'NAVIDROME_PASSWORD='+(process.env.CFG_NAVI_PASS||''),'MUSIC_LIBRARY_ROOTS='+(process.env.CFG_ROOTS||'')];fs.writeFileSync('.env',lines.join('\n')+'\n','utf8');"
if errorlevel 1 (
    echo [ERROR] Failed to write .env file.
    pause
    exit /b 1
)

echo.
echo Configuration saved to .env (Port: %CFG_PORT%).
echo Next step: run launch.bat to start Harmoniq Studio.
pause
