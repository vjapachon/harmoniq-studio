@echo off
title Harmoniq Studio Debug Mode
cd /d "%~dp0"

echo ==========================================
echo   Harmoniq Studio - Mode Débogage
echo ==========================================
echo.

:: Vérifier node.js
where node >nul 2>nul
if errorlevel 1 (
    echo [ERREUR] Node.js non trouvé dans PATH
    pause
    exit /b 1
)

:: Vérifier nodems
where tsx >nul 2>nul
if errorlevel 1 (
    echo [ERREUR] tsx non trouvé
    pause
    exit /b 1
)

echo [1/5] Vérification des dépendances...
node -e "const v=parseInt(process.versions.node.split('.')[0],10); if(v<20){console.error('[ERROR] Node.js 20+ requis. Found '+process.version); process.exit(1);}"
if errorlevel 1 (
    echo [ERREUR] Version Node.js trop ancienne
    pause
    exit /b 1
)

echo [2/5] Démarrage du serveur...
set "VITE_CONFIG_NATIVE_IGNORE_WARNING=true"

:: Lancer le serveur en gardant la fenêtre ouverte
call node .\node_modules\.bin\tsx server.ts

echo.
echo Serveur arrêté.
pause