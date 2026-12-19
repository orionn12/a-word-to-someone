@echo off
cd /d "%~dp0.."
node scripts\launch-browser.mjs
if errorlevel 1 pause
