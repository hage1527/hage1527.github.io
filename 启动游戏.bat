@echo off
chcp 65001 >nul
title 奶龙肉鸽 - 本地服务器
cd /d "%~dp0"
echo.
echo   🦖 奶龙肉鸽 · 正在启动本地服务器...
echo.
echo   服务器地址: http://127.0.0.1:8123/
echo   关闭此窗口即可停止游戏服务器
echo.
start "" "http://127.0.0.1:8123/"
python -m http.server 8123 --bind 127.0.0.1
pause
