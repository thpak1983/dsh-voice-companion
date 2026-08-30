@echo off
rem XiaoYuan Qwen relay launcher (portable).
rem Why: browser WebSocket cannot set the Authorization header, so this
rem localhost helper adds it for DashScope. Keep ASCII only: cmd.exe parses
rem batch files in the ANSI codepage (CP950 here) and UTF-8 comments break it.
title XiaoYuan Qwen relay
cd /d "%~dp0"

rem Idempotent: if port 3081 is already listening, do not start a second one.
powershell -NoProfile -Command "$t=New-Object Net.Sockets.TcpClient; try{$t.Connect('127.0.0.1',3081);exit 1}catch{exit 0}finally{$t.Close()}" >nul 2>&1
if errorlevel 1 (
  echo [relay] already running on port 3081 - nothing to do.
  pause
  exit /b 0
)

rem First run: install the ws dependency into tools\node_modules if missing.
if not exist "node_modules\ws" (
  echo [relay] first run: installing ws dependency...
  call npm install --no-fund --no-audit
  if errorlevel 1 (
    echo [relay] npm install failed - check network / node installation.
    pause
    exit /b 1
  )
)

echo ==============================================
echo  XiaoYuan relay running - keep this window
echo  open (minimize is fine, do NOT close).
echo ==============================================
node relay.js
pause
