@echo off
setlocal
set "miner=%~dp0doodleverse-core\windows\mine-scrypt-cli.mjs"
set "runtime=%~dp0runtime\deno.exe"
if not exist "%runtime%" (
  echo This command needs the Windows Doodleverse command-line miner folder.
  exit /b 1
)
if /I "%~1"=="--benchmark" (
  "%runtime%" run --unstable-webgpu --no-config --no-lock --no-prompt --cached-only "%miner%" %*
) else (
  "%runtime%" run --unstable-webgpu --no-config --no-lock --no-prompt --cached-only --allow-net=127.0.0.1 "%miner%" %*
)
exit /b %errorlevel%
