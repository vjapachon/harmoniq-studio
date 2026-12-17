@echo off
cd /d "C:\Users\Mega-PC\Desktop\essentia.js-0.1.3\harmoniq-studio"
set VITE_CONFIG_NATIVE_IGNORE_WARNING=true
echo.
echo === Harmoniq Studio - Démarrage du serveur ===
echo Port : 4545
echo.
node .\node_modules\.bin\..\tsx\dist\cli.mjs server.ts
echo.
echo Serveur arrêté.
pause