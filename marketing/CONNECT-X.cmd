@echo off
cd /d "%~dp0.."
node scripts\connect-x.mjs
if errorlevel 1 pause
