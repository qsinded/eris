@echo off
title Eris
cd /d "%~dp0"
rem Chats and notes belong to the folder Claude Code runs in. Set ERIS_CWD to use another one.
if not defined ERIS_CWD set "ERIS_CWD=C:\Windows\system32"
rem A new mp4 in this folder sends a notification to the phone.
if not defined ERIS_CLIPS set "ERIS_CLIPS=%USERPROFILE%\Videos\done clips(claude)"
if not exist node_modules call npm install --no-fund --no-audit
echo Connecting Tailscale...
"%ProgramFiles%\Tailscale\tailscale.exe" serve --bg 4777
if errorlevel 1 echo Tailscale is not ready, so only this PC can open Eris. Sign in to Tailscale, then start Eris again.
node server.js
pause
