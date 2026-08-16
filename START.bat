@echo off
title Pushinema
color 0d
echo.
echo   =============================================
echo        PUSHINEMA - Starry Night Cinema
echo   =============================================
echo.

cd /d "%~dp0"

:: Check if root node_modules exist
if not exist "node_modules" (
    echo   [*] Installing root dependencies...
    call npm install
    echo.
)

:: Check if client node_modules exist
if not exist "client\node_modules" (
    echo   [*] Installing client dependencies...
    cd client && call npm install && cd ..
    echo.
)

:: Check if server node_modules exist
if not exist "server\node_modules" (
    echo   [*] Installing server dependencies...
    cd server && call npm install && cd ..
    echo.
)

echo   [OK] All dependencies ready!
echo.
echo   Local:   http://localhost:5173
echo   Network: http://YOUR_IP:5173
echo.
echo   Press Ctrl+C to stop.
echo   =============================================
echo.

npm run dev
