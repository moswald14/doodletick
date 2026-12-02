@echo off
setlocal
set "miner=doodleverse-core\windows\mine-scrypt-cli.mjs"
set "runtime=%~dp0runtime\deno.exe"
set "worker=./doodleverse-core/windows/scrypt-cpu-worker.mjs"
if not defined DENO_WEBGPU_BACKEND set "DENO_WEBGPU_BACKEND=dx12"
set "dxc=%SystemRoot%\System32\Microsoft-Edge-WebView"
if /I "%DENO_WEBGPU_BACKEND%"=="dx12" if not defined DENO_WEBGPU_DX12_COMPILER if exist "%dxc%\dxcompiler.dll" if exist "%dxc%\dxil.dll" (
  set "DENO_WEBGPU_DX12_COMPILER=dxc"
  set "PATH=%dxc%;%PATH%"
)
if not exist "%runtime%" (
  echo This command needs the Windows Doodleverse command-line miner folder.
  exit /b 1
)
pushd "%~dp0" || exit /b 1
if /I "%~1"=="--stratum" (
  "%runtime%" run --no-config --no-lock --no-prompt --cached-only --allow-run=./runtime/deno.exe doodleverse-core/windows/launch-dvc-stratum.mjs %*
) else if /I "%~1"=="--benchmark" (
  "%runtime%" run --unstable-webgpu --no-config --no-lock --no-prompt --cached-only --allow-read="%worker%" --allow-run=./Doodleverse-Gpu.exe "%miner%" %*
) else (
  "%runtime%" run --unstable-webgpu --no-config --no-lock --no-prompt --cached-only --allow-net=127.0.0.1 --allow-read="%worker%" --allow-run=./Doodleverse-Gpu.exe "%miner%" %*
)
set "result=%errorlevel%"
popd
exit /b %result%
