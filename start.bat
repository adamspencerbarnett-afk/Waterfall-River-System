@echo off
rem Waterfall Lab launcher: starts the local server if needed, then opens the lab in its own window.
setlocal
cd /d "%~dp0"
set "PORT=5173"
set "URL=http://localhost:%PORT%/"
set "PROBE=powershell -NoProfile -Command "try{(New-Object Net.Sockets.TcpClient('127.0.0.1',%PORT%)).Close();exit 0}catch{exit 1}""

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

%PROBE%
if errorlevel 1 (
  echo Starting server on port %PORT%...
  start "Waterfall Lab server" /min node serve.mjs %PORT%
)

set /a TRIES=0
:wait
%PROBE%
if not errorlevel 1 goto open
set /a TRIES+=1
if %TRIES% geq 20 ( echo The server did not start. Run "node serve.mjs" here to see the error. & pause & exit /b 1 )
timeout /t 1 /nobreak >nul
goto wait

:open
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if exist "%EDGE%" (
  start "" "%EDGE%" --app=%URL% --window-size=1600,950
) else (
  start "" %URL%
)
echo Waterfall Lab is open. Close the minimized "Waterfall Lab server" window to stop the server.
endlocal
