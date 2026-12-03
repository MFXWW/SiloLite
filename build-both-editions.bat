@echo off
chcp 65001 >nul
title SiloLite 打包
setlocal
cd /d "%~dp0"

echo ============================================
echo   SiloLite 打包（免解压快速启动版）
echo ============================================
echo   1  Win10/11（Electron 45）
echo   2  Win7 SP1+（Electron 22）
echo   3  两个版本都打
echo.

rem 用法：双击运行，或 build-both-editions.bat [1|2|3|win10|win7|all]
set "PICK=%~1"
if "%PICK%"=="" set /p "PICK=请选择 [1/2/3，直接回车 = 3]: "
if "%PICK%"=="" set "PICK=3"
if /i "%PICK%"=="win10" set "PICK=1"
if /i "%PICK%"=="win7" set "PICK=2"
if /i "%PICK%"=="all" set "PICK=3"

set "BUILD10=0"
set "BUILD7=0"
if "%PICK%"=="1" set "BUILD10=1"
if "%PICK%"=="2" set "BUILD7=1"
if "%PICK%"=="3" (
  set "BUILD10=1"
  set "BUILD7=1"
)
if "%BUILD10%%BUILD7%"=="00" (
  echo [错误] 无效选项：%PICK%（可选 1 / 2 / 3 / win10 / win7 / all）
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装：https://nodejs.org/
  if "%~1"=="" pause
  exit /b 1
)
if not exist "node_modules\electron-builder\package.json" (
  echo [错误] 依赖不完整，请先运行「install-dependencies.bat」。
  if "%~1"=="" pause
  exit /b 1
)

set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
set "ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/"

echo.
echo [提示] 打包前请关闭所有 cwd 位于 release\ 或 release-win7\ 内的
echo        终端 / 资源管理器窗口，否则可能因目录被占用报 EBUSY。
echo.

set "FAIL=0"

if "%BUILD10%"=="1" (
  echo ============================================
  echo   打包 Win10/11 版（Electron 45）
  echo ============================================
  node "tools\build-fast.js"
  if errorlevel 1 (
    echo [失败] Win10/11 版打包失败。
    set "FAIL=1"
  )
)

if "%BUILD7%"=="1" (
  echo.
  echo ============================================
  echo   打包 Win7 版（Electron 22）
  echo ============================================
  node "tools\build-edition.js" win7
  if errorlevel 1 (
    echo [失败] Win7 版打包失败。
    set "FAIL=1"
  )
)

if exist "release\builder-debug.yml" del /q "release\builder-debug.yml" >nul 2>nul
if exist "release-win7\builder-debug.yml" del /q "release-win7\builder-debug.yml" >nul 2>nul

echo.
echo ============================================
echo   打包结果
echo ============================================
if "%BUILD10%"=="1" (
  if exist "release\SiloLite-*-quickstart.zip" (
    for %%F in ("release\SiloLite-*-quickstart.zip") do echo   %%~fF
  ) else (
    echo   [缺失] release\SiloLite-*-quickstart.zip
  )
)
if "%BUILD7%"=="1" (
  if exist "release-win7\SiloLite-*-quickstart.zip" (
    for %%F in ("release-win7\SiloLite-*-quickstart.zip") do echo   %%~fF
  ) else (
    echo   [缺失] release-win7\SiloLite-*-quickstart.zip
  )
)
echo ============================================

if "%FAIL%"=="1" (
  echo [结果] 有版本打包失败，请查看上方日志。
  if "%~1"=="" pause
  endlocal & exit /b 1
)

echo [结果] 打包完成。
if "%~1"=="" pause
endlocal & exit /b 0
