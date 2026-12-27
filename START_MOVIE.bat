@echo off
chcp 65001 >nul
title Pushinema - Home Cinema Server
color 0d
echo.
echo   =============================================
echo        PUSHINEMA - Starry Night Cinema
echo   =============================================
echo.

cd /d "%~dp0"

if not exist "server\node_modules" (
    echo   [*] Installing server dependencies...
    cd server
    call npm install
    cd ..
    echo.
)

if not exist "client\dist\index.html" (
    echo   [*] Building client for production...
    cd client
    call npm install
    call npm run build
    cd ..
    echo.
)

set "TS_EXE="
where tailscale >nul 2>&1
if %errorlevel%==0 set "TS_EXE=tailscale"
if not defined TS_EXE if exist "C:\Program Files\Tailscale\tailscale.exe" set "TS_EXE=C:\Program Files\Tailscale\tailscale.exe"

set "TS_IP="
if defined TS_EXE (
    for /f "delims=" %%i in ('"%TS_EXE%" ip -4 2^>nul') do set "TS_IP=%%i"
)

echo   [OK] Starting Pushinema production server on port 3001...
echo.
echo   Local:     http://localhost:3001
if defined TS_IP (
    echo   Tailscale: http://%TS_IP%:3001
    echo.
    echo   Tip: for HTTPS run in a new PowerShell window:
    echo        tailscale serve 3001
) else (
    echo   Tailscale: not detected
)
echo.
echo   Press Ctrl+C to stop.
echo   =============================================
echo.

cd server
node index.js
if errorlevel 1 (
    echo.
    echo   [ERROR] Server exited with an error.
    pause
)
