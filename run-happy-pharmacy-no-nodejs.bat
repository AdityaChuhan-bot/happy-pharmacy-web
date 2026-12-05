@echo off
setlocal EnableExtensions
title Happy Pharmacy Khata - Portable Local Server

rem ============================================================================
rem Happy Pharmacy Khata - Portable Windows Launcher (No Admin, No System Node)
rem ============================================================================
rem - Downloads official Node.js 22 LTS Windows x64 ZIP into .runtime\node-portable
rem - Uses process-local PATH only (never modifies Windows PATH or Registry)
rem - Preserves existing SQLite database in .\data\db\khata.sqlite
rem - Starts Desktop Web UI (http://127.0.0.1:3000) + Android HTTPS LAN (:8443)
rem ============================================================================

set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
cd /d "%APP_DIR%"

if not exist "%APP_DIR%\package.json" (
    echo [ERROR] package.json was not found in:
    echo         "%APP_DIR%"
    echo Please run this script from the extracted Happy Pharmacy Web root folder.
    echo.
    pause
    exit /b 1
)

set "NODE_VERSION=v22.23.5"
set "NODE_ARCHIVE_NAME=node-%NODE_VERSION%-win-x64"
set "NODE_URL=https://nodejs.org/dist/%NODE_VERSION%/%NODE_ARCHIVE_NAME%.zip"
set "NODE_EXPECTED_SHA256=4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3"

set "RUNTIME_DIR=%APP_DIR%\.runtime"
set "NODE_DIR=%RUNTIME_DIR%\node-portable"
set "NODE_EXE=%NODE_DIR%\node.exe"
set "NPM_CMD=%NODE_DIR%\npm.cmd"
set "ZIP_FILE=%RUNTIME_DIR%\%NODE_ARCHIVE_NAME%.zip"
set "STAGE_DIR=%RUNTIME_DIR%\_extract_tmp"

echo ============================================================================
echo   Happy Pharmacy Khata - Portable Windows Launcher
echo ============================================================================
echo   Folder : "%APP_DIR%"
echo.

rem ----------------------------------------------------------------------------
rem 1. Ensure portable Node.js 22 LTS runtime exists in .runtime\node-portable
rem ----------------------------------------------------------------------------
if not exist "%NODE_EXE%" (
    echo [1/4] Portable Node.js %NODE_VERSION% not found. Downloading official ZIP...
    echo       Source: %NODE_URL%
    echo       Target: "%NODE_DIR%"
    echo       ^(One-time download ~30 MB, no Administrator access required.^)
    echo.

    if not exist "%RUNTIME_DIR%" mkdir "%RUNTIME_DIR%"
    if exist "%ZIP_FILE%" del /f /q "%ZIP_FILE%" >nul 2>&1

    set "HPK_NODE_URL=%NODE_URL%"
    set "HPK_ZIP_FILE=%ZIP_FILE%"
    set "HPK_STAGE_DIR=%STAGE_DIR%"
    set "HPK_NODE_DIR=%NODE_DIR%"
    set "HPK_ARCHIVE_NAME=%NODE_ARCHIVE_NAME%"
    set "HPK_EXPECTED_SHA256=%NODE_EXPECTED_SHA256%"

    where curl.exe >nul 2>&1
    if not errorlevel 1 (
        curl.exe -fL --retry 3 --connect-timeout 20 -o "%ZIP_FILE%" "%NODE_URL%"
    ) else (
        powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri $env:HPK_NODE_URL -OutFile $env:HPK_ZIP_FILE -UseBasicParsing"
    )

    if errorlevel 1 (
        echo.
        echo [WARN] Primary download method failed. Retrying via PowerShell...
        powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri $env:HPK_NODE_URL -OutFile $env:HPK_ZIP_FILE -UseBasicParsing"
        if errorlevel 1 (
            echo.
            echo [ERROR] Could not download portable Node.js %NODE_VERSION%.
            echo         Check your internet connection or download the ZIP manually from:
            echo         %NODE_URL%
            echo         and extract its contents into "%NODE_DIR%".
            echo.
            pause
            exit /b 1
        )
    )

    if not exist "%ZIP_FILE%" (
        echo [ERROR] Downloaded ZIP file is missing: "%ZIP_FILE%"
        pause
        exit /b 1
    )

    echo [1/4] Verifying SHA-256 checksum of downloaded Node.js archive...
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$h = (Get-FileHash -Path $env:HPK_ZIP_FILE -Algorithm SHA256).Hash.ToLowerInvariant(); if ($h -ne $env:HPK_EXPECTED_SHA256.ToLowerInvariant()) { Write-Error ('SHA-256 mismatch: got ' + $h); exit 1 }"
    if errorlevel 1 (
        echo [ERROR] Downloaded Node.js ZIP failed integrity verification. Deleting corrupt file.
        del /f /q "%ZIP_FILE%" >nul 2>&1
        echo         Please re-run this script to try downloading again.
        echo.
        pause
        exit /b 1
    )

    echo [1/4] Extracting portable Node.js into .runtime\node-portable...
    if exist "%STAGE_DIR%" rmdir /s /q "%STAGE_DIR%" >nul 2>&1
    if exist "%NODE_DIR%" rmdir /s /q "%NODE_DIR%" >nul 2>&1
    mkdir "%STAGE_DIR%"

    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath $env:HPK_ZIP_FILE -DestinationPath $env:HPK_STAGE_DIR -Force"
    if errorlevel 1 (
        where tar.exe >nul 2>&1
        if not errorlevel 1 (
            tar.exe -xf "%ZIP_FILE%" -C "%STAGE_DIR%"
        )
    )

    if not exist "%STAGE_DIR%\%NODE_ARCHIVE_NAME%\node.exe" (
        echo [ERROR] Extraction did not produce "%STAGE_DIR%\%NODE_ARCHIVE_NAME%\node.exe".
        del /f /q "%ZIP_FILE%" >nul 2>&1
        rmdir /s /q "%STAGE_DIR%" >nul 2>&1
        pause
        exit /b 1
    )

    move /y "%STAGE_DIR%\%NODE_ARCHIVE_NAME%" "%NODE_DIR%" >nul
    if errorlevel 1 (
        xcopy /e /i /q /y "%STAGE_DIR%\%NODE_ARCHIVE_NAME%" "%NODE_DIR%" >nul
    )
    rmdir /s /q "%STAGE_DIR%" >nul 2>&1
    del /f /q "%ZIP_FILE%" >nul 2>&1

    if not exist "%NODE_EXE%" (
        echo [ERROR] Portable Node.js setup failed. "%NODE_EXE%" was not created.
        pause
        exit /b 1
    )
    echo [1/4] Portable Node.js %NODE_VERSION% is ready.
) else (
    echo [1/4] Using existing portable Node.js runtime in .runtime\node-portable
)

rem ----------------------------------------------------------------------------
rem 2. Activate process-local PATH and verify Node.js + npm versions
rem ----------------------------------------------------------------------------
set "PATH=%NODE_DIR%;%PATH%"

for /f "delims=" %%V in ('"%NODE_EXE%" -v 2^>nul') do set "DETECTED_NODE_VER=%%V"
if "%DETECTED_NODE_VER%"=="" (
    echo [ERROR] Portable node.exe failed to run. Try deleting ".runtime" and re-running.
    pause
    exit /b 1
)
echo [2/4] Active Runtime : Node %DETECTED_NODE_VER% ^(local process only^)

rem ----------------------------------------------------------------------------
rem 3. Install npm dependencies cleanly if missing or incomplete
rem ----------------------------------------------------------------------------
set "NEED_INSTALL=0"
if not exist "%APP_DIR%\node_modules\.hpk-install-ok" set "NEED_INSTALL=1"
if not exist "%APP_DIR%\node_modules\.bin\tsx.cmd" set "NEED_INSTALL=1"
if not exist "%APP_DIR%\node_modules\vite\package.json" set "NEED_INSTALL=1"
if not exist "%APP_DIR%\node_modules\express\package.json" set "NEED_INSTALL=1"
if not exist "%APP_DIR%\node_modules\node-forge\package.json" set "NEED_INSTALL=1"
if not exist "%APP_DIR%\node_modules\@rolldown\binding-win32-x64-msvc\package.json" set "NEED_INSTALL=1"
if not exist "%APP_DIR%\node_modules\@tailwindcss\oxide-win32-x64-msvc\package.json" set "NEED_INSTALL=1"
if not exist "%APP_DIR%\node_modules\@esbuild\win32-x64\package.json" set "NEED_INSTALL=1"

if "%NEED_INSTALL%"=="1" (
    echo [3/4] Installing project dependencies ^(first run or updated package.json^)...
    echo       Running: npm install --no-audit --no-fund --include=optional
    echo.
    call "%NPM_CMD%" install --no-audit --no-fund --include=optional
    if errorlevel 1 (
        echo.
        echo [ERROR] Dependency installation failed!
        echo         Common causes:
        echo         - Temporary internet drop ^(re-run this script^)
        echo         - Antivirus scanning node_modules ^(allow this folder in Windows Security^)
        echo         - Locked file from another running terminal ^(close other windows and retry^)
        echo.
        pause
        exit /b 1
    )
    if not exist "%APP_DIR%\node_modules\@rolldown\binding-win32-x64-msvc\package.json" (
        echo [3/4] Refreshing Windows optional bindings ^(npm optional-deps workaround^)...
        if exist "%APP_DIR%\package-lock.json" del /f /q "%APP_DIR%\package-lock.json" >nul 2>&1
        call "%NPM_CMD%" install --no-audit --no-fund --include=optional
        if errorlevel 1 (
            echo [ERROR] Could not install Windows optional bindings.
            pause
            exit /b 1
        )
    )
    >"%APP_DIR%\node_modules\.hpk-install-ok" echo installed
    echo [3/4] Dependencies installed cleanly.
) else (
    echo [3/4] Dependencies already installed in node_modules.
)

rem ----------------------------------------------------------------------------
rem 4. Start Happy Pharmacy Khata local server and open browser once ready
rem ----------------------------------------------------------------------------
set "PORT=3000"
set "HTTPS_PORT=8443"
set "ENABLE_LOCAL_HTTPS=true"
set "ENFORCE_LAN_ONLY=true"
set "DATA_DIR=%APP_DIR%\data"
set "NODE_OPTIONS=--no-warnings=ExperimentalWarning"
set "OPEN_BROWSER_ON_READY=true"

echo.
echo [4/4] Starting Happy Pharmacy Khata local server...
echo       Desktop Web UI  : http://127.0.0.1:%PORT%
echo       Android HTTPS   : https://^<Your-WiFi-IP^>:%HTTPS_PORT% ^(TLS + SPKI Pinning^)
echo       Database Folder : "%DATA_DIR%\db\khata.sqlite" ^(existing data preserved^)
echo.
echo       If Windows Defender Firewall asks for permission, allow PRIVATE NETWORKS
echo       so your Android phone on the same Wi-Fi can connect to this laptop.
echo       Keep this window open while using the app. Press Ctrl+C to stop safely.
echo ============================================================================
echo.

call "%NPM_CMD%" run dev
set "SERVER_EXIT=%ERRORLEVEL%"

echo.
if not "%SERVER_EXIT%"=="0" (
    echo [INFO] Server stopped with exit code %SERVER_EXIT%.
    pause
)
exit /b %SERVER_EXIT%
