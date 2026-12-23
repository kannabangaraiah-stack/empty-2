@echo off
rem Double-click this file to start my-editor.
setlocal
cd /d "%~dp0"
title my-editor (close this window to stop the editor)

set "PY="
py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if defined PY goto found
python -c "import sys" >nul 2>nul && set "PY=python"
if defined PY goto found

echo.
echo   Python is not installed, and my-editor needs it.
echo.
echo   1. Click the Windows Start button, type "Terminal" and press Enter.
echo   2. Paste this line and press Enter:
echo         winget install -e --id Python.Python.3.14
echo   3. When it finishes, close this window and double-click start.bat again.
echo.
pause
exit /b 1

:found
%PY% start.py %*
if errorlevel 1 pause
