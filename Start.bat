@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
node manager.mjs
if errorlevel 1 pause
