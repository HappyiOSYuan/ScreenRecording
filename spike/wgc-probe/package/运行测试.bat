@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在运行测试，请按提示操作……
echo.
"%~dp0wgc-probe.exe"
echo.
set "LATEST="
for /f "delims=" %%d in ('dir /b /ad /o-n "结果-*" 2^>nul') do (
  set "LATEST=%%d"
  goto :found
)
:found
if defined LATEST (
  echo 正在用记事本打开报告……
  start notepad "%~dp0%LATEST%\report.txt"
) else (
  echo 没有找到结果文件夹。
)
echo.
pause
