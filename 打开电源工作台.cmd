@echo off
cd /d "%~dp0"
node bin/copperledger.js ui --power --open
if errorlevel 1 pause
